// Synced Markdown notes: metadata (`noteMeta`) split from bodies (`noteBodies`), with optimistic
// revision checks (`expectedRev`), idempotent retries, commit-timestamp delta pulls and on-demand
// read-only partner queries. Every write goes through `requirePlayer`, never a player argument.
import { v } from "convex/values";
import { MAX_NOTE_BYTES } from "../src/shared/notes";
import type { Id } from "./_generated/dataModel";
import { mutation, type QueryCtx, query } from "./_generated/server";
import { fail, getPlayer, membershipOf, membersOf, requirePlayer, syncHeadOf } from "./model";

/** Maximum notes in one upsert batch. */
const MAX_UPSERT_BATCH = 20;
/** Maximum total UTF-8 bytes when a batch holds more than one note (a single note may reach 512 KiB). */
const MAX_MULTI_BATCH_BYTES = 512 * 1024;
/** Maximum body ids fetched in one getBodies call. */
const MAX_GET_BODIES = 25;
/** Default and max page size for commitTs delta pulls. */
const DEFAULT_CHANGES_LIMIT = 100;
const MAX_CHANGES_LIMIT = 200;

const encoder = new TextEncoder();

function utf8Bytes(text: string): number {
  return encoder.encode(text).byteLength;
}

function validateNotePath(path: string): string {
  if (
    !path ||
    path.length > 1024 ||
    path.includes("\0") ||
    path.includes("\\") ||
    path.startsWith("/") ||
    /^[A-Za-z]:/.test(path) ||
    !path.toLowerCase().endsWith(".md")
  ) {
    fail("bad-input", `Invalid note path: ${path}`);
  }
  const parts = path.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === ".." || part.startsWith(".")) {
      fail("bad-input", `Invalid note path segment in: ${path}`);
    }
  }
  return path.toLowerCase();
}

const HASH_RE = /^[0-9a-f]{64}$/;

const upsertItem = v.object({
  path: v.string(),
  expectedRev: v.number(),
  deleted: v.boolean(),
  hash: v.string(),
  words: v.number(),
  title: v.string(),
  subconceptId: v.optional(v.string()),
  updatedAt: v.number(),
  content: v.optional(v.string()),
});

const upsertItemResult = v.union(
  v.object({
    path: v.string(),
    status: v.union(v.literal("ok"), v.literal("noop")),
    rev: v.number(),
    bodyId: v.optional(v.id("noteBodies")),
  }),
  v.object({
    path: v.string(),
    status: v.literal("conflict"),
    rev: v.number(),
    serverPath: v.string(),
    serverHash: v.string(),
    serverDeleted: v.boolean(),
    serverBodyId: v.optional(v.id("noteBodies")),
  }),
);

const noteMetaChange = v.object({
  path: v.string(),
  bodyId: v.optional(v.id("noteBodies")),
  hash: v.string(),
  words: v.number(),
  title: v.string(),
  subconceptId: v.optional(v.string()),
  deleted: v.boolean(),
  rev: v.number(),
  updatedBy: v.string(),
  updatedAt: v.number(),
  updatedTs: v.commitTs(),
});

/**
 * Upserts or soft-deletes up to 20 notes in one atomic transaction.
 * Checks idempotent retry (matching hash, deleted flag and exact path) before `expectedRev` so a
 * dropped response never causes a false conflict. Updates `syncHeads.notesTs` only when at least
 * one row changes, and returns `{ prevNotesTs, notesTs }` for the caller's zero-pull fast path.
 */
export const upsertBatch = mutation({
  args: {
    deviceId: v.string(),
    items: v.array(upsertItem),
  },
  returns: v.object({
    prevNotesTs: v.commitTs(),
    notesTs: v.commitTs(),
    results: v.array(upsertItemResult),
  }),
  handler: async (ctx, args) => {
    const player = await requirePlayer(ctx);
    const deviceId = args.deviceId.trim();
    if (!deviceId || deviceId.length > 128) fail("bad-input", "Invalid device id");
    if (args.items.length > MAX_UPSERT_BATCH) {
      fail("bad-input", `At most ${MAX_UPSERT_BATCH} notes per batch`);
    }

    // Validate shapes, paths, sizes and case-insensitive uniqueness before touching the DB.
    const seenLower = new Set<string>();
    let totalBytes = 0;
    const prepared = args.items.map((item) => {
      const pathLower = validateNotePath(item.path);
      if (seenLower.has(pathLower)) fail("bad-input", `Duplicate note path in batch: ${item.path}`);
      seenLower.add(pathLower);
      if (!Number.isInteger(item.expectedRev) || item.expectedRev < 0) {
        fail("bad-input", `Invalid expectedRev for ${item.path}`);
      }
      if (!Number.isInteger(item.words) || item.words < 0) {
        fail("bad-input", `Invalid word count for ${item.path}`);
      }
      if (!Number.isFinite(item.updatedAt)) {
        fail("bad-input", `Invalid updatedAt for ${item.path}`);
      }
      if (item.title.length > 300) fail("bad-input", `Title too long for ${item.path}`);
      if (item.deleted) {
        if (item.hash !== "") fail("bad-input", `Deleted note ${item.path} must have empty hash`);
      } else {
        if (!HASH_RE.test(item.hash)) fail("bad-input", `Invalid hash for ${item.path}`);
        if (item.content === undefined) fail("bad-input", `Missing content for ${item.path}`);
        const bytes = utf8Bytes(item.content);
        if (bytes > MAX_NOTE_BYTES) {
          fail(
            "note-too-large",
            `${item.path} is ${bytes} bytes, over the ${MAX_NOTE_BYTES}-byte sync limit`,
          );
        }
        totalBytes += bytes;
      }
      return { item, pathLower };
    });
    if (prepared.length > 1 && totalBytes > MAX_MULTI_BATCH_BYTES) {
      fail("bad-input", `Batch exceeds ${MAX_MULTI_BATCH_BYTES} bytes`);
    }

    const [head, existingList] = await Promise.all([
      syncHeadOf(ctx, player._id),
      Promise.all(
        prepared.map(({ pathLower }) =>
          ctx.db
            .query("noteMeta")
            .withIndex("by_player_path_lower", (q) =>
              q.eq("player", player._id).eq("pathLower", pathLower),
            )
            .unique(),
        ),
      ),
    ]);
    if (!head) fail("no-player", "Sync head is missing for this player");
    const prevNotesTs = head.notesTs;
    const now = Date.now();
    let wrote = false;

    const results: Array<
      | { path: string; status: "ok" | "noop"; rev: number; bodyId?: Id<"noteBodies"> }
      | {
          path: string;
          status: "conflict";
          rev: number;
          serverPath: string;
          serverHash: string;
          serverDeleted: boolean;
          serverBodyId?: Id<"noteBodies">;
        }
    > = [];

    for (let i = 0; i < prepared.length; i++) {
      const entry = prepared[i];
      if (!entry) continue;
      const { item, pathLower } = entry;
      const existing = existingList[i] ?? null;
      const updatedAt = Math.min(item.updatedAt, now);

      if (!existing) {
        if (item.deleted) {
          results.push({ path: item.path, status: "noop", rev: 0 });
          continue;
        }
        if (item.expectedRev !== 0) {
          results.push({
            path: item.path,
            status: "conflict",
            rev: 0,
            serverPath: item.path,
            serverHash: "",
            serverDeleted: true,
          });
          continue;
        }
        const bodyId = await ctx.db.insert("noteBodies", {
          player: player._id,
          content: item.content ?? "",
        });
        await ctx.db.insert("noteMeta", {
          player: player._id,
          path: item.path,
          pathLower,
          bodyId,
          hash: item.hash,
          words: item.words,
          title: item.title,
          ...(item.subconceptId !== undefined ? { subconceptId: item.subconceptId } : {}),
          deleted: false,
          rev: 1,
          updatedBy: deviceId,
          updatedAt,
          updatedTs: ctx.db.vars.commitTs,
        });
        wrote = true;
        results.push({ path: item.path, status: "ok", rev: 1, bodyId });
        continue;
      }

      // Idempotent retry check first: matching content & state never conflicts even after a dropped reply.
      if (
        existing.deleted === item.deleted &&
        existing.hash === item.hash &&
        existing.path === item.path
      ) {
        results.push({
          path: item.path,
          status: "noop",
          rev: existing.rev,
          ...(existing.bodyId !== undefined ? { bodyId: existing.bodyId } : {}),
        });
        continue;
      }

      // Optimistic concurrency check: stale writer never overwrites a newer revision.
      if (existing.rev !== item.expectedRev) {
        results.push({
          path: item.path,
          status: "conflict",
          rev: existing.rev,
          serverPath: existing.path,
          serverHash: existing.hash,
          serverDeleted: existing.deleted,
          ...(existing.bodyId !== undefined ? { serverBodyId: existing.bodyId } : {}),
        });
        continue;
      }

      const nextRev = existing.rev + 1;
      if (item.deleted) {
        if (existing.bodyId !== undefined) await ctx.db.delete("noteBodies", existing.bodyId);
        await ctx.db.patch("noteMeta", existing._id, {
          path: item.path,
          pathLower,
          bodyId: undefined,
          hash: "",
          words: 0,
          title: item.title,
          subconceptId: item.subconceptId,
          deleted: true,
          rev: nextRev,
          updatedBy: deviceId,
          updatedAt,
          updatedTs: ctx.db.vars.commitTs,
        });
        wrote = true;
        results.push({ path: item.path, status: "ok", rev: nextRev });
      } else {
        let bodyId: Id<"noteBodies">;
        if (existing.bodyId !== undefined) {
          await ctx.db.patch("noteBodies", existing.bodyId, { content: item.content ?? "" });
          bodyId = existing.bodyId;
        } else {
          bodyId = await ctx.db.insert("noteBodies", {
            player: player._id,
            content: item.content ?? "",
          });
        }
        await ctx.db.patch("noteMeta", existing._id, {
          path: item.path,
          pathLower,
          bodyId,
          hash: item.hash,
          words: item.words,
          title: item.title,
          subconceptId: item.subconceptId,
          deleted: false,
          rev: nextRev,
          updatedBy: deviceId,
          updatedAt,
          updatedTs: ctx.db.vars.commitTs,
        });
        wrote = true;
        results.push({ path: item.path, status: "ok", rev: nextRev, bodyId });
      }
    }

    if (wrote) {
      await ctx.db.patch("syncHeads", head._id, { notesTs: ctx.db.vars.commitTs });
    }
    return {
      prevNotesTs,
      notesTs: wrote ? ctx.db.vars.commitTs : prevNotesTs,
      results,
    };
  },
});

/**
 * Delta pull of the caller's `noteMeta` strictly after `afterTs`, ordered by `updatedTs`.
 * Because all writes in one batch share a commit timestamp, a full page also includes any remaining
 * rows at the page's final `updatedTs` so pagination never skips a sibling from the same batch.
 */
export const changes = query({
  args: {
    afterTs: v.int64(),
    limit: v.optional(v.number()),
  },
  returns: v.object({
    items: v.array(noteMetaChange),
    nextTs: v.commitTs(),
    done: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const player = await requirePlayer(ctx);
    const limit = Math.max(
      1,
      Math.min(MAX_CHANGES_LIMIT, Math.floor(args.limit ?? DEFAULT_CHANGES_LIMIT)),
    );
    const [head, rows] = await Promise.all([
      syncHeadOf(ctx, player._id),
      ctx.db
        .query("noteMeta")
        .withIndex("by_player_updated", (q) =>
          q.eq("player", player._id).gt("updatedTs", args.afterTs),
        )
        .order("asc")
        .take(limit + 1),
    ]);

    const toChange = (row: (typeof rows)[number]) => ({
      path: row.path,
      ...(row.bodyId !== undefined ? { bodyId: row.bodyId } : {}),
      hash: row.hash,
      words: row.words,
      title: row.title,
      ...(row.subconceptId !== undefined ? { subconceptId: row.subconceptId } : {}),
      deleted: row.deleted,
      rev: row.rev,
      updatedBy: row.updatedBy,
      updatedAt: row.updatedAt,
      updatedTs: row.updatedTs,
    });

    if (rows.length <= limit) {
      const lastItemTs = rows.at(-1)?.updatedTs ?? args.afterTs;
      // Advance to the current syncHead when caught up so empty accounts stop pulling.
      const nextTs = head && head.notesTs > lastItemTs ? head.notesTs : lastItemTs;
      return { items: rows.map(toChange), nextTs, done: true };
    }

    const page = rows.slice(0, limit);
    const cutoffTs = page[page.length - 1]?.updatedTs ?? args.afterTs;
    const overflow = rows[limit];
    if (overflow && overflow.updatedTs === cutoffTs) {
      const sameTs = await ctx.db
        .query("noteMeta")
        .withIndex("by_player_updated", (q) => q.eq("player", player._id).eq("updatedTs", cutoffTs))
        .collect();
      const seenIds = new Set(page.map((r) => r._id));
      for (const extra of sameTs) {
        if (!seenIds.has(extra._id)) page.push(extra);
      }
    }
    const more = await ctx.db
      .query("noteMeta")
      .withIndex("by_player_updated", (q) => q.eq("player", player._id).gt("updatedTs", cutoffTs))
      .first();
    const done = !more;
    const nextTs = done && head && head.notesTs > cutoffTs ? head.notesTs : cutoffTs;
    return { items: page.map(toChange), nextTs, done };
  },
});

/** Fetches up to 25 `noteBodies` owned by the caller. Foreign body ids are silently omitted. */
export const getBodies = query({
  args: { ids: v.array(v.id("noteBodies")) },
  returns: v.array(v.object({ id: v.id("noteBodies"), content: v.string() })),
  handler: async (ctx, args) => {
    const player = await requirePlayer(ctx);
    if (args.ids.length > MAX_GET_BODIES) {
      fail("bad-input", `At most ${MAX_GET_BODIES} bodies per query`);
    }
    const unique = [...new Set(args.ids)];
    const docs = await Promise.all(unique.map((id) => ctx.db.get("noteBodies", id)));
    return docs.flatMap((doc) =>
      doc && doc.player === player._id ? [{ id: doc._id, content: doc.content }] : [],
    );
  },
});

/** The caller's partner id, or null when signed out or unpaired. */
async function partnerIdOf(ctx: QueryCtx): Promise<Id<"players"> | null> {
  const me = await getPlayer(ctx);
  if (!me) return null;
  const membership = await membershipOf(ctx, me._id);
  if (!membership) return null;
  const members = await membersOf(ctx, membership.group);
  return members.find((m) => m.player !== me._id)?.player ?? null;
}

/**
 * The partner's most recently updated non-empty synced note, for the Pair screen card.
 * Subscribed on demand only while the Pair screen is open. Signed-out or unpaired callers get null.
 */
export const partnerLatest = query({
  args: {},
  returns: v.union(
    v.object({
      path: v.string(),
      title: v.string(),
      subconceptId: v.union(v.string(), v.null()),
      words: v.number(),
      updatedAt: v.number(),
      content: v.string(),
    }),
    v.null(),
  ),
  handler: async (ctx) => {
    const partnerId = await partnerIdOf(ctx);
    if (!partnerId) return null;
    const recent = await ctx.db
      .query("noteMeta")
      .withIndex("by_player_updated", (q) => q.eq("player", partnerId))
      .order("desc")
      .take(20);
    const picked = recent.find((row) => !row.deleted && row.words > 0 && row.bodyId !== undefined);
    if (!picked || picked.bodyId === undefined) return null;
    const body = await ctx.db.get("noteBodies", picked.bodyId);
    if (!body) return null;
    return {
      path: picked.path,
      title: picked.title,
      subconceptId: picked.subconceptId ?? null,
      words: picked.words,
      updatedAt: picked.updatedAt,
      content: body.content,
    };
  },
});

/**
 * Every live synced note of the caller's partner (metadata only, zero `noteBodies` reads).
 * Signed-out or unpaired callers get an empty list.
 */
export const partnerList = query({
  args: {},
  returns: v.array(
    v.object({
      path: v.string(),
      title: v.string(),
      words: v.number(),
      subconceptId: v.union(v.string(), v.null()),
      updatedAt: v.number(),
    }),
  ),
  handler: async (ctx) => {
    const partnerId = await partnerIdOf(ctx);
    if (!partnerId) return [];
    const rows = await ctx.db
      .query("noteMeta")
      .withIndex("by_player_path", (q) => q.eq("player", partnerId))
      .collect();
    return rows
      .filter((row) => !row.deleted)
      .map((row) => ({
        path: row.path,
        title: row.title,
        words: row.words,
        subconceptId: row.subconceptId ?? null,
        updatedAt: row.updatedAt,
      }));
  },
});

/**
 * Reads one synced note of the caller's partner (1 `noteMeta` + 1 `noteBodies`).
 * Signed-out, unpaired, deleted or missing notes return null.
 */
export const partnerRead = query({
  args: { path: v.string() },
  returns: v.union(
    v.object({
      path: v.string(),
      title: v.string(),
      words: v.number(),
      updatedAt: v.number(),
      content: v.string(),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const partnerId = await partnerIdOf(ctx);
    if (!partnerId) return null;
    const pathLower = args.path.toLowerCase();
    const meta = await ctx.db
      .query("noteMeta")
      .withIndex("by_player_path_lower", (q) =>
        q.eq("player", partnerId).eq("pathLower", pathLower),
      )
      .unique();
    if (!meta || meta.deleted || meta.bodyId === undefined) return null;
    const body = await ctx.db.get("noteBodies", meta.bodyId);
    if (!body) return null;
    return {
      path: meta.path,
      title: meta.title,
      words: meta.words,
      updatedAt: meta.updatedAt,
      content: body.content,
    };
  },
});
