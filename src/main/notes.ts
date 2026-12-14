// The player's notes bundle on disk: generated on start where files are missing, then owned by
// the player. Main is the only process that touches it. Every path from the renderer or the
// assistant is resolved against the root and rejected if it leaves it, symlinks included.
import { randomUUID } from "node:crypto";
import { type FSWatcher, watch } from "node:fs";
import { link, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { app, BrowserWindow, ipcMain } from "electron";
import { z } from "zod";
import { CURRICULUM_MAP } from "../content/map";
import type { Subconcept } from "../content/schema";
import { subconceptContent } from "../shared/content";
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
  list(): Promise<NoteTree>;
  /** Every note's path, for the assistant's list tool. */
  paths(): Promise<string[]>;
  read(path: string): Promise<string | null>;
  write(path: string, content: string): Promise<void>;
  create(folder: string, name: string): Promise<{ path: string }>;
  /** The subconcept note's body for the examiner, or "" when the player has written nothing. */
  matchNotes(subconceptId: string): Promise<string>;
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

/** The v1 curriculum as the bundle lays it out: tracks, then concepts, then subconcepts. */
function plan(): Map<string, ConceptPlan[]> {
  const tracks = new Map<string, ConceptPlan[]>();
  for (const tiers of Object.values(CURRICULUM_MAP)) {
    for (const { patterns } of tiers) {
      for (const pattern of patterns) {
        for (const { id } of pattern.subconcepts) {
          const content = subconceptContent(id);
          if (!content) continue;
          const [track = "", slug = ""] = id.split(".");
          const concepts = tracks.get(track) ?? [];
          tracks.set(track, concepts);
          let concept = concepts.find((c) => c.slug === slug);
          if (!concept) {
            concept = { track, slug, name: pattern.name, subconcepts: [] };
            concepts.push(concept);
          }
          concept.subconcepts.push(content);
        }
      }
    }
  }
  return tracks;
}

/** Every generated file, by path. The body of a subconcept note is left for the player. */
function generatedFiles(now: string): Map<string, string> {
  const files = new Map<string, string>();
  const tracks = plan();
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
        const links = (ids: string[]) =>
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
 * Opens the bundle at root: creates the folder, writes every generated file that is missing
 * (never touching one that exists), and starts the watcher that sends notesChanged.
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

  /** Writes a file only if nothing is at its path: a temp file linked into place, never over. */
  async function writeNew(full: string, content: string): Promise<boolean> {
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

  async function walk(dir: string, rel: string): Promise<NoteEntry[]> {
    const entries = await readdir(dir, { withFileTypes: true });
    const out: NoteEntry[] = [];
    for (const entry of entries) {
      // Hidden files (.obsidian, temp files) and links are not part of the bundle.
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        const children = await walk(join(dir, entry.name), path);
        // An index.md is the folder's own page, not one of its notes.
        const notes = children.reduce(
          (n, c) => n + (c.kind === "folder" ? c.notes : c.name === "index.md" ? 0 : 1),
          0,
        );
        out.push({ kind: "folder", name: entry.name, path, notes, children });
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        const text = await readFile(join(dir, entry.name), "utf8");
        out.push({
          kind: "note",
          name: entry.name,
          path,
          words: playerWords(splitFrontmatter(text).body),
        });
      }
    }
    // index.md first, then folders, then notes, each by name.
    const rank = (e: NoteEntry) => (e.name === "index.md" ? 0 : e.kind === "folder" ? 1 : 2);
    return out.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  }

  const bundle: NotesBundle = {
    async list() {
      return { name: basename(root), children: await walk(root, "") };
    },
    async paths() {
      const flat = (entries: NoteEntry[]): string[] =>
        entries.flatMap((e) => (e.kind === "note" ? [e.path] : flat(e.children)));
      return flat((await bundle.list()).children);
    },
    async read(path) {
      const full = await notePath(path);
      try {
        return await readFile(full, "utf8");
      } catch (error) {
        if (errorCode(error) === "ENOENT") return null;
        throw error;
      }
    },
    async write(path, content) {
      const full = await notePath(path);
      const text = NoteContent.parse(content);
      await mkdir(dirname(full), { recursive: true });
      const temp = join(dirname(full), `.${basename(full)}.${randomUUID()}.tmp`);
      try {
        await writeFile(temp, text);
        await rename(temp, full);
      } finally {
        await rm(temp, { force: true });
      }
    },
    async create(folder, name) {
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
  };

  const now = timestamp();
  for (const [path, content] of generatedFiles(now)) {
    await writeNew(await resolvePath(path), content);
  }
  return bundle;
}

/** Sends notesChanged to every window, at most once per quiet period of changes on disk. */
export function watchNotes(root: string): FSWatcher {
  let timer: NodeJS.Timeout | undefined;
  const watcher = watch(root, { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send("notesChanged", null);
      }
    }, 120);
  });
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
