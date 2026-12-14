// The append-only attempt log: one JSON line per submitted attempt, never rewritten. RR and
// sync are derived from it later, so the rules can change without losing history. Records are
// written with the current, strict schema and read with a lenient one, so an answer shape that
// changes later does not hide older attempts. A line that does not parse (a write cut short by a
// crash) is skipped when reading, and the next write starts on a line of its own.
import { appendFile, mkdir, open, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { AnswerSchema, type ItemCompletion, type ItemRef, ItemRefSchema } from "./types";

/** What every record holds, as written today. */
export const AttemptRecordSchema = z.object({
  v: z.literal(1),
  id: z.string(),
  /** ISO 8601, UTC. */
  at: z.string(),
  subconceptId: z.string(),
  ref: ItemRefSchema,
  kind: z.string(),
  /** A hash of the item as the content file held it when marked. */
  contentVersion: z.string(),
  answer: AnswerSchema,
  score: z.object({ got: z.number(), of: z.number() }),
  correct: z.boolean(),
  complete: z.boolean(),
  parts: z.array(
    z.object({ id: z.string(), mark: z.enum(["right", "partial", "wrong", "unmarked"]) }),
  ),
  /** The player's time on the item, as the page measured it. */
  durationMs: z.number(),
  /** The engine's time to mark it. */
  markingMs: z.number(),
});

/** What reading needs of a record of any age: the answer and parts may have another shape. */
const StoredAttemptSchema = z.looseObject({
  v: z.literal(1),
  id: z.string(),
  at: z.string(),
  subconceptId: z.string(),
  ref: ItemRefSchema,
  score: z.object({ got: z.number(), of: z.number() }),
  correct: z.boolean(),
  complete: z.boolean(),
});

export type AttemptRecord = z.infer<typeof AttemptRecordSchema>;
type StoredAttempt = z.infer<typeof StoredAttemptSchema>;

const key = (ref: ItemRef) => `${ref.section}/${ref.id}`;

/** True when the file exists, is not empty and does not end with a newline. */
async function endsMidLine(path: string): Promise<boolean> {
  const file = await open(path, "r").catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  });
  if (!file) return false;
  try {
    const { size } = await file.stat();
    if (size === 0) return false;
    const last = Buffer.alloc(1);
    await file.read(last, 0, 1, size - 1);
    return last[0] !== 0x0a;
  } finally {
    await file.close();
  }
}

export class AttemptLog {
  private records: Promise<StoredAttempt[]> | null = null;
  private writes: Promise<void> = Promise.resolve();
  /** Records whose write failed, written again before the next one. */
  private unwritten: AttemptRecord[] = [];
  private tailChecked = false;

  constructor(readonly path: string) {}

  /** Every readable record, oldest first. Read from disk once, then kept up to date. */
  all(): Promise<StoredAttempt[]> {
    this.records ??= readFile(this.path, "utf8").then(
      (text) =>
        text.split("\n").flatMap((line) => {
          if (line.trim() === "") return [];
          try {
            const parsed = StoredAttemptSchema.safeParse(JSON.parse(line));
            return parsed.success ? [parsed.data] : [];
          } catch {
            return [];
          }
        }),
      (error: unknown) => {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
        throw error;
      },
    );
    return this.records;
  }

  /**
   * Appends one record, with any earlier record whose write failed. Writes are queued, so
   * concurrent attempts never interleave a line. Resolves false when the write failed; the
   * record is then kept and written with the next one.
   */
  append(record: AttemptRecord): Promise<boolean> {
    const parsed = AttemptRecordSchema.parse(record);
    const write = this.writes.then(async () => {
      const batch = [...this.unwritten, parsed];
      let records: StoredAttempt[];
      try {
        // Read the log before writing to it, so the new lines are not counted twice.
        records = await this.all();
        await mkdir(dirname(this.path), { recursive: true });
        // A line cut short by a crash would swallow the next record: end it first.
        const lead = !this.tailChecked && (await endsMidLine(this.path)) ? "\n" : "";
        this.tailChecked = true;
        const lines = batch.map((r) => `${JSON.stringify(r)}\n`).join("");
        await appendFile(this.path, lead + lines, { encoding: "utf8", flag: "a" });
      } catch {
        this.unwritten = batch;
        // A failed read is tried again next time.
        if (this.records && !(await this.records.then(() => true).catch(() => false))) {
          this.records = null;
        }
        return false;
      }
      this.unwritten = [];
      records.push(...batch);
      return true;
    });
    this.writes = write.then(
      () => {},
      () => {},
    );
    return write.catch(() => false);
  }

  /** True when the log holds an attempt at the item. */
  async attempted(subconceptId: string, ref: ItemRef): Promise<boolean> {
    await this.writes;
    return (await this.all()).some(
      (r) => r.subconceptId === subconceptId && key(r.ref) === key(ref),
    );
  }

  /** Per item of the subconcept: attempts, best complete score, and whether any was all right. */
  async completion(subconceptId: string, refs: readonly ItemRef[]): Promise<ItemCompletion[]> {
    await this.writes;
    const byItem = new Map<string, StoredAttempt[]>();
    for (const r of await this.all()) {
      if (r.subconceptId !== subconceptId) continue;
      const list = byItem.get(key(r.ref)) ?? [];
      list.push(r);
      byItem.set(key(r.ref), list);
    }
    return refs.map((ref) => {
      const attempts = byItem.get(key(ref)) ?? [];
      const complete = attempts.filter((a) => a.complete && a.score.of > 0);
      return {
        ref,
        attempts: attempts.length,
        best: Math.max(0, ...complete.map((a) => a.score.got / a.score.of)),
        completed: attempts.some((a) => a.correct),
        lastAt: attempts.at(-1)?.at ?? null,
      };
    });
  }
}
