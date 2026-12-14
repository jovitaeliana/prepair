// The player's notes bundle on disk: generated on start where files are missing, then owned by
// the player. Main is the only process that touches it. Every path from the renderer or the
// assistant is resolved against the root and rejected if it leaves it, symlinks included.
import { randomUUID } from "node:crypto";
import { type FSWatcher, watch } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { app, BrowserWindow, ipcMain } from "electron";
import { z } from "zod";
import { CURRICULUM_MAP } from "../content/map";
import type { Subconcept } from "../content/schema";
import { hasContent, subconceptContent } from "../shared/content";
import { type IpcHandlers, SAVE_NOTE_NOW } from "../shared/ipc";
import {
  kebabCase,
  type NoteEntry,
  type NoteTree,
  notePathFor,
  playerText,
  playerWords,
  splitFrontmatter,
} from "../shared/notes";

/** The bundle's folder: ~/Documents/prepair, or PREPAIR_NOTES_DIR when set (the tests set it). */
export function notesRoot(): string {
  return resolve(process.env.PREPAIR_NOTES_DIR || join(app.getPath("documents"), "prepair"));
}

export interface NotesBundle {
  /** Resolves once missing starter notes have been written on start. */
  readonly ready: Promise<void>;
  list(): Promise<NoteTree>;
  /** Every note's path, for the assistant's list tool. */
  paths(): Promise<string[]>;
  read(path: string): Promise<string | null>;
  write(path: string, content: string): Promise<void>;
  create(folder: string, name: string): Promise<{ path: string }>;
  /** The subconcept note's body for the examiner, or "" when the player has written nothing. */
  matchNotes(subconceptId: string): Promise<string>;
  /** True when relPath still matches the file metadata of a recent write by this app. */
  isOwnWrite(relPath: string): Promise<boolean>;
}

function isInside(base: string, path: string): boolean {
  const rel = relative(base, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

/** A local timestamp with its UTC offset, such as 2026-12-14T09:30:00+01:00. */
function timestamp(date = new Date()): string {
  const pad = (n: number) => String(Math.abs(n)).padStart(2, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`;
}

/** A YAML scalar: plain where that is safe (timestamps included), else double-quoted. */
function scalar(value: string): string {
  const plain = /^[A-Za-z0-9][A-Za-z0-9 ,.()'?:+-]*$/.test(value) && !/:( |$)/.test(value);
  return plain ? value : JSON.stringify(value);
}

function frontmatter(fields: [string, string | number | string[]][]): string {
  const lines = fields.map(([key, value]) =>
    Array.isArray(value)
      ? `${key}: [${value.map(scalar).join(", ")}]`
      : `${key}: ${typeof value === "number" ? value : value === "" ? '""' : scalar(value)}`,
  );
  return `---\n${lines.join("\n")}\n---\n`;
}

/** A relative Markdown link from one note to another. */
function linkTo(from: string, to: string, title: string): string {
  return `[${title}](${posix.relative(posix.dirname(from), to)})`;
}

const TRACK_TITLES: Record<string, string> = { dsa: "DSA", "system-design": "System design" };

interface ConceptPlan {
  track: string;
  slug: string;
  name: string;
  subconcepts: Subconcept[];
}

/** The v1 subconcepts that have a content file, in curriculum order, each with its pattern's name. */
function seeded(): { id: string; pattern: string }[] {
  return Object.values(CURRICULUM_MAP).flatMap((tiers) =>
    tiers.flatMap(({ patterns }) =>
      patterns.flatMap((pattern) =>
        pattern.subconcepts
          .filter(({ id }) => hasContent(id))
          .map(({ id }) => ({ id, pattern: pattern.name })),
      ),
    ),
  );
}

/** A subconcept's track and concept folder, from its id. */
function folders(id: string): { track: string; slug: string } {
  const [track = "", slug = ""] = id.split(".");
  return { track, slug };
}

/**
 * The path of every generated file, from the curriculum map alone, so a complete bundle is
 * recognised on start without loading any content.
 */
function generatedPaths(): string[] {
  const paths = new Set(["index.md"]);
  for (const { id } of seeded()) {
    const { track, slug } = folders(id);
    paths.add(`${track}/index.md`).add(`${track}/${slug}/index.md`).add(notePathFor(id));
  }
  return [...paths];
}

/**
 * The v1 curriculum as the bundle lays it out: tracks, then concepts, then subconcepts. Loads
 * every subconcept's content, so it is called only when a generated file is missing.
 */
async function plan(): Promise<Map<string, ConceptPlan[]>> {
  const tracks = new Map<string, ConceptPlan[]>();
  const entries = seeded();
  const contents = await Promise.all(entries.map(({ id }) => subconceptContent(id)));
  entries.forEach(({ id, pattern }, i) => {
    const content = contents[i];
    if (!content) return;
    const { track, slug } = folders(id);
    const concepts = tracks.get(track) ?? [];
    tracks.set(track, concepts);
    let concept = concepts.find((c) => c.slug === slug);
    if (!concept) {
      concept = { track, slug, name: pattern, subconcepts: [] };
      concepts.push(concept);
    }
    concept.subconcepts.push(content);
  });
  return tracks;
}

/** Every generated file, by path. The body of a subconcept note is left for the player. */
async function generatedFiles(now: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const tracks = await plan();
  const titles = new Map<string, string>();
  for (const concepts of tracks.values()) {
    for (const concept of concepts) {
      for (const s of concept.subconcepts) titles.set(notePathFor(s.id), s.name);
    }
  }
  const index = (title: string, tags: string[], extra: [string, string][] = []) =>
    frontmatter([
      ["type", "Index"],
      ["title", title],
      ["description", ""],
      ["tags", tags],
      ["timestamp", now],
      ...extra,
    ]);

  files.set(
    "index.md",
    `${index("prepair", ["prepair"])}\n# prepair\n\n${[...tracks.keys()]
      .map((t) => `- ${linkTo("index.md", `${t}/index.md`, TRACK_TITLES[t] ?? t)}`)
      .join("\n")}\n`,
  );
  for (const [track, concepts] of tracks) {
    const trackTitle = TRACK_TITLES[track] ?? track;
    const trackIndex = `${track}/index.md`;
    files.set(
      trackIndex,
      `${index(trackTitle, ["prepair", track], [["track", track]])}\n# ${trackTitle}\n\nPart of ${linkTo(trackIndex, "index.md", "prepair")}.\n\n${concepts
        .map((c) => `- ${linkTo(trackIndex, `${track}/${c.slug}/index.md`, c.name)}`)
        .join("\n")}\n`,
    );
    for (const concept of concepts) {
      const conceptIndex = `${track}/${concept.slug}/index.md`;
      files.set(
        conceptIndex,
        `${index(concept.name, ["prepair", track, concept.slug], [["track", track]])}\n# ${concept.name}\n\nPart of ${linkTo(conceptIndex, trackIndex, trackTitle)}.\n\n${concept.subconcepts
          .map((s) => `- ${linkTo(conceptIndex, notePathFor(s.id), s.name)}`)
          .join("\n")}\n`,
      );
      for (const s of concept.subconcepts) {
        const path = notePathFor(s.id);
        const links = (ids: readonly string[]) =>
          ids.flatMap((id) => {
            const to = notePathFor(id);
            const title = titles.get(to);
            return title ? [linkTo(path, to, title)] : [];
          });
        const relationships = [
          ["Part of", [linkTo(path, conceptIndex, concept.name)]],
          ["Builds on", links(s.buildsOn)],
          ["Leads to", links(s.followedBy)],
        ] as const;
        const head = frontmatter([
          ["type", "Concept"],
          ["title", s.name],
          ["description", ""],
          ["tags", ["prepair", track, s.tier, concept.slug]],
          ["timestamp", now],
          ["track", track],
          ["tier", s.tier],
          ["subtier", s.subtier],
          ["prepair_id", s.code],
        ]);
        files.set(
          path,
          `${head}\n# ${s.name}\n\n\n## Relationships\n\n${relationships
            .filter(([, found]) => found.length > 0)
            .map(([label, found]) => `- ${label}: ${found.join(", ")}`)
            .join("\n")}\n`,
        );
      }
    }
  }
  return files;
}

const NotePath = z
  .string()
  .min(1)
  .max(1024)
  .refine((p) => p.toLowerCase().endsWith(".md"), "only .md notes");
const FolderPath = z.string().max(1024);
const NoteName = z.string().min(1).max(200);
const NoteContent = z.string().max(5_000_000);

/**
 * Opens the bundle at root: creates the folder and begins writing any missing generated files in
 * the background (never touching one that exists). Every bundle operation waits for seeding to
 * finish so the sidebar and assistant always see a complete folder.
 */
export async function openNotesBundle(root: string): Promise<NotesBundle> {
  await mkdir(root, { recursive: true });
  const realRoot = await realpath(root);

  /** The absolute path of a bundle path. Throws when it would leave the bundle. */
  async function resolvePath(path: string): Promise<string> {
    if (path.includes("\0") || isAbsolute(path) || /^[A-Za-z]:/.test(path)) {
      throw new Error(`Not a path inside the notes folder: ${path}`);
    }
    const full = resolve(root, path);
    if (!isInside(root, full)) throw new Error(`Not a path inside the notes folder: ${path}`);
    // The nearest part that exists must resolve inside the real root, so no symlink leads out.
    let probe = full;
    for (;;) {
      try {
        if (!isInside(realRoot, await realpath(probe))) {
          throw new Error(`Not a path inside the notes folder: ${path}`);
        }
        return full;
      } catch (error) {
        if (errorCode(error) !== "ENOENT" || probe === root) throw error;
        probe = dirname(probe);
      }
    }
  }

  async function notePath(path: string): Promise<string> {
    return resolvePath(NotePath.parse(path));
  }

  /** True when something is at the path, a link included. */
  async function exists(full: string): Promise<boolean> {
    try {
      await lstat(full);
      return true;
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
      return false;
    }
  }

  /** Writes a file only if nothing is at its path: a temp file linked into place. */
  async function writeNew(full: string, content: string): Promise<boolean> {
    if (await exists(full)) return false;
    await mkdir(dirname(full), { recursive: true });
    const temp = join(dirname(full), `.${basename(full)}.${randomUUID()}.tmp`);
    await writeFile(temp, content);
    try {
      await link(temp, full);
      return true;
    } catch (error) {
      if (errorCode(error) === "EEXIST") return false;
      throw error;
    } finally {
      await rm(temp, { force: true });
    }
  }

  const OWN_WRITE_TTL_MS = 5_000;
  const wordCache = new Map<string, { mtimeNs: bigint; size: bigint; words: number }>();
  const ownWrites = new Map<string, { ino: bigint; size: bigint; mtimeNs: bigint; at: number }>();

  // index.md first, then folders, then notes, each by name.
  const entryRank = (name: string, isFolder: boolean) =>
    name === "index.md" ? 0 : isFolder ? 1 : 2;

  async function walk(dir: string, rel: string, seen: Set<string>): Promise<NoteEntry[]> {
    const entries = await readdir(dir, { withFileTypes: true });
    const built = await Promise.all(
      entries.map(async (entry): Promise<NoteEntry | null> => {
        // Hidden files (.obsidian, temp files) and links are not part of the bundle.
        if (entry.name.startsWith(".") || entry.isSymbolicLink()) return null;
        const path = rel ? `${rel}/${entry.name}` : entry.name;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          const children = await walk(full, path, seen);
          // An index.md is the folder's own page, not one of its notes.
          const notes = children.reduce(
            (n, c) => n + (c.kind === "folder" ? c.notes : c.name === "index.md" ? 0 : 1),
            0,
          );
          return { kind: "folder", name: entry.name, path, notes, children };
        }
        if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
          try {
            const info = await stat(full, { bigint: true });
            seen.add(path);
            const cached = wordCache.get(path);
            let words: number;
            if (cached && cached.mtimeNs === info.mtimeNs && cached.size === info.size) {
              words = cached.words;
            } else {
              const text = await readFile(full, "utf8");
              words = playerWords(splitFrontmatter(text).body);
              wordCache.set(path, { mtimeNs: info.mtimeNs, size: info.size, words });
            }
            return { kind: "note", name: entry.name, path, words };
          } catch (error) {
            if (errorCode(error) === "ENOENT") return null;
            throw error;
          }
        }
        return null;
      }),
    );
    const out = built.filter((e): e is NoteEntry => e !== null);
    return out.sort(
      (a, b) =>
        entryRank(a.name, a.kind === "folder") - entryRank(b.name, b.kind === "folder") ||
        a.name.localeCompare(b.name),
    );
  }

  /** Collects every note path without reading or stating files. */
  async function walkPaths(dir: string, rel: string): Promise<string[]> {
    const entries = await readdir(dir, { withFileTypes: true });
    const visible = entries
      .filter(
        (e) =>
          !e.name.startsWith(".") &&
          !e.isSymbolicLink() &&
          (e.isDirectory() || (e.isFile() && e.name.toLowerCase().endsWith(".md"))),
      )
      .sort(
        (a, b) =>
          entryRank(a.name, a.isDirectory()) - entryRank(b.name, b.isDirectory()) ||
          a.name.localeCompare(b.name),
      );
    const nested = await Promise.all(
      visible.map((entry) => {
        const path = rel ? `${rel}/${entry.name}` : entry.name;
        return entry.isDirectory()
          ? walkPaths(join(dir, entry.name), path)
          : Promise.resolve([path]);
      }),
    );
    return nested.flat();
  }

  /** Writes the generated files that are missing. A complete bundle costs one lstat per file. */
  async function seedMissing(): Promise<void> {
    const present = await Promise.all(
      generatedPaths().map(async (path) => exists(await resolvePath(path))),
    );
    if (present.every(Boolean)) return;
    const files = [...(await generatedFiles(timestamp())).entries()];
    const dirs = new Set(
      files.map(([path]) => posix.dirname(path)).filter((dir) => dir !== "." && dir !== ""),
    );
    await Promise.all(
      [...dirs].map(async (dir) => {
        await mkdir(await resolvePath(dir), { recursive: true });
      }),
    );
    await Promise.all(
      files.map(async ([path, content]) => {
        await writeNew(await resolvePath(path), content);
      }),
    );
  }

  const ready = seedMissing();
  // Prevent an unhandled rejection if seeding fails before any caller reads the bundle.
  ready.catch(() => {});

  const bundle: NotesBundle = {
    ready,
    async list() {
      await ready;
      const seen = new Set<string>();
      const children = await walk(root, "", seen);
      for (const path of wordCache.keys()) {
        if (!seen.has(path)) wordCache.delete(path);
      }
      return { name: basename(root), children };
    },
    async paths() {
      await ready;
      return walkPaths(root, "");
    },
    async read(path) {
      await ready;
      const full = await notePath(path);
      try {
        return await readFile(full, "utf8");
      } catch (error) {
        if (errorCode(error) === "ENOENT") return null;
        throw error;
      }
    },
    async write(path, content) {
      await ready;
      const full = await notePath(path);
      const text = NoteContent.parse(content);
      const existed = await exists(full);
      await mkdir(dirname(full), { recursive: true });
      const temp = join(dirname(full), `.${basename(full)}.${randomUUID()}.tmp`);
      try {
        await writeFile(temp, text);
        await rename(temp, full);
      } finally {
        await rm(temp, { force: true });
      }
      const rel = relative(root, full).split(sep).join("/");
      try {
        const info = await stat(full, { bigint: true });
        wordCache.set(rel, {
          mtimeNs: info.mtimeNs,
          size: info.size,
          words: playerWords(splitFrontmatter(text).body),
        });
        // Only suppress watcher echoes for updates to existing files; new files still refresh the tree.
        if (existed) {
          ownWrites.set(rel, {
            ino: info.ino,
            size: info.size,
            mtimeNs: info.mtimeNs,
            at: Date.now(),
          });
        }
      } catch {
        wordCache.delete(rel);
      }
    },
    async create(folder, name) {
      await ready;
      const title = NoteName.parse(name).trim();
      const stem = kebabCase(title);
      if (!stem) throw new Error("The note name needs a letter or a digit");
      const dir = FolderPath.parse(folder).replace(/^\/+|\/+$/g, "");
      const path = dir ? `${dir}/${stem}.md` : `${stem}.md`;
      const head = frontmatter([
        ["type", "Concept"],
        ["title", title],
        ["tags", ["prepair"]],
        ["timestamp", timestamp()],
      ]);
      await writeNew(await notePath(path), `${head}\n# ${title}\n\n`);
      return { path };
    },
    async matchNotes(subconceptId) {
      const text = await bundle.read(notePathFor(subconceptId));
      if (text === null) return "";
      const { body } = splitFrontmatter(text);
      return playerText(body) ? body.trim() : "";
    },
    async isOwnWrite(relPath) {
      const recorded = ownWrites.get(relPath);
      if (!recorded) return false;
      if (Date.now() - recorded.at > OWN_WRITE_TTL_MS) {
        ownWrites.delete(relPath);
        return false;
      }
      try {
        const full = await resolvePath(relPath);
        const info = await stat(full, { bigint: true });
        if (
          info.ino === recorded.ino &&
          info.size === recorded.size &&
          info.mtimeNs === recorded.mtimeNs
        ) {
          return true;
        }
      } catch {
        // File vanished or moved; treat as external change.
      }
      ownWrites.delete(relPath);
      return false;
    },
  };

  return bundle;
}

/**
 * Sends notesChanged to every window, at most once per quiet period of changes on disk.
 * Ignores hidden temp files and suppresses echoes of the app's own writes when the file
 * metadata on disk still matches what the app wrote.
 */
export function watchNotes(root: string, bundle?: Pick<NotesBundle, "isOwnWrite">): FSWatcher {
  let timer: NodeJS.Timeout | undefined;
  const changed = new Set<string>();
  let sawUnknown = false;

  const flush = async () => {
    const paths = [...changed];
    const unknown = sawUnknown;
    changed.clear();
    sawUnknown = false;
    if (!unknown && bundle && paths.length > 0) {
      const own = await Promise.all(paths.map((p) => bundle.isOwnWrite(p)));
      if (own.every(Boolean)) return;
    }
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send("notesChanged", null);
    }
  };

  const watcher = watch(root, { recursive: true }, (_event, filename) => {
    if (!filename) {
      sawUnknown = true;
    } else {
      const rel = String(filename).split(sep).join("/");
      if (rel.split("/").some((part) => part.startsWith("."))) return;
      changed.add(rel);
    }
    clearTimeout(timer);
    timer = setTimeout(() => {
      void flush();
    }, 120);
  });
  watcher.on("close", () => clearTimeout(timer));
  watcher.on("error", (error) => console.error("Notes watcher failed:", error));
  return watcher;
}

/** The notes channels of the IPC contract. Arguments are checked here, not trusted. */
export function notesHandlers(
  bundle: NotesBundle,
): Pick<IpcHandlers, "listNotes" | "readNote" | "writeNote" | "createNote"> {
  // A save sent while the page unloads: synchronous, so it lands before the window goes.
  ipcMain.on(SAVE_NOTE_NOW, (event, path: unknown, content: unknown) => {
    bundle.write(NotePath.parse(path), NoteContent.parse(content)).then(
      () => {
        event.returnValue = true;
      },
      (error: unknown) => {
        console.error("Saving a note on unload failed:", error);
        event.returnValue = false;
      },
    );
  });
  return {
    listNotes: () => bundle.list(),
    readNote: (path) => bundle.read(NotePath.parse(path)),
    writeNote: (path, content) => bundle.write(NotePath.parse(path), NoteContent.parse(content)),
    createNote: (folder, name) => bundle.create(FolderPath.parse(folder), NoteName.parse(name)),
  };
}
