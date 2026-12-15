// The partner's notes in a sidebar tab, read only: their synced tree, and one note rendered.
// Opened from the partner's standing in the left sidebar. The tree and the open note load again
// whenever the partner writes (partnerLatestChanged, watched while the tab is shown).
import { useCallback, useEffect, useState } from "react";
import { type NoteEntry, type NoteTree, splitFrontmatter } from "../../../shared/notes";
import { baseName, dirOf, findEntry, type NoteTarget } from "../notes";
import { type PartnerTab, updatePartnerTab } from "../sidebar";
import { Icon } from "./Icon";
import { Markdown } from "./Markdown";
import { Crumbs, Properties, TreeRows } from "./Note";

/** Ancestor folders of a path, nearest last: "a/b/c.md" gives "a" and "a/b". */
function ancestors(path: string): string[] {
  const parts = path.split("/");
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
}

/** The partner's tree, or null when there is none to show (signed out or unpaired). */
function usePartnerTree(): { tree: NoteTree | null | undefined; version: number } {
  const [tree, setTree] = useState<NoteTree | null | undefined>(undefined);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    const load = () =>
      window.prepair.listPartnerNotes().then(
        (next) => {
          if (!live) return;
          setTree(next);
          setVersion((v) => v + 1);
        },
        () => live && setTree(null),
      );
    void load();
    void window.prepair.watchPartnerLatest(true).catch(() => undefined);
    const off = window.prepair.on("partnerLatestChanged", () => void load());
    return () => {
      live = false;
      off();
      void window.prepair.watchPartnerLatest(false).catch(() => undefined);
    };
  }, []);
  return { tree, version };
}

function PartnerNote({
  path,
  version,
  onFolder,
  onLink,
  partner,
}: {
  path: string;
  version: number;
  onFolder(path: string): void;
  onLink(target: NoteTarget): void;
  partner: string;
}) {
  const [text, setText] = useState<string | null | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: version reloads the note
  useEffect(() => {
    let live = true;
    void window.prepair.readPartnerNote(path).then(
      (next) => live && setText(next),
      () => live && setText(null),
    );
    return () => {
      live = false;
    };
  }, [path, version]);
  const parts = text ? splitFrontmatter(text) : null;
  return (
    <>
      <div className="srow">
        <Crumbs bundle={partner} path={path} current={path.split("/").length} onFolder={onFolder} />
        <span className="end">
          <span className="muted">Read only</span>
        </span>
      </div>
      <div className="sbody note">
        {text === null && <p className="muted">This note is not synced any more.</p>}
        {parts && (
          <>
            <Properties frontmatter={parts.frontmatter} />
            <div className="md" data-testid="partner-note">
              <Markdown
                text={parts.body}
                base={dirOf(path)}
                lineOffset={parts.frontmatter ? parts.frontmatter.split("\n").length - 1 : 0}
                onOpenNote={onLink}
              />
            </div>
          </>
        )}
      </div>
    </>
  );
}

export function PartnerNotesView({
  pageKey,
  tab,
  partner,
}: {
  pageKey: string;
  tab: PartnerTab;
  /** The partner's name, the first crumb. */
  partner: string;
}) {
  const { tree, version } = usePartnerTree();
  const folder = tab.folder ?? "";
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(
    () =>
      new Set([...ancestors(tab.path ?? ""), ...(folder ? [...ancestors(folder), folder] : [])]),
  );
  const showFolder = useCallback(
    (to: string) => {
      setExpanded((set) => new Set([...set, ...ancestors(to), ...(to ? [to] : [])]));
      updatePartnerTab(pageKey, tab.id, { folder: to });
    },
    [pageKey, tab.id],
  );
  const openNote = useCallback(
    (path: string) => updatePartnerTab(pageKey, tab.id, { path, folder: null }),
    [pageKey, tab.id],
  );

  if (tree === undefined) return null;
  if (tree === null) {
    return (
      <div className="sbody folder">
        <p className="muted">{partner}'s notes show here while you are signed in and paired.</p>
      </div>
    );
  }

  if (tab.path && tab.folder === null) {
    return (
      <PartnerNote
        key={tab.path}
        path={tab.path}
        version={version}
        partner={partner}
        onFolder={showFolder}
        onLink={(target) => {
          // Links stay inside the partner's notes, and only to notes that exist there.
          if (findEntry(tree.children, target.path)) openNote(target.path);
        }}
      />
    );
  }

  const searching = query.trim().toLowerCase();
  const filter = (entries: NoteEntry[]): NoteEntry[] =>
    entries.flatMap((entry): NoteEntry[] => {
      if (entry.kind === "note") return entry.name.toLowerCase().includes(searching) ? [entry] : [];
      const children = filter(entry.children);
      return children.length ? [{ ...entry, children }] : [];
    });
  const shown = searching ? filter(tree.children) : tree.children;
  const below = tab.path && (folder === "" || tab.path.startsWith(`${folder}/`));
  return (
    <>
      <div className="srow">
        <Crumbs
          bundle={partner}
          path={below && tab.path ? tab.path : folder}
          current={folder ? folder.split("/").length : 0}
          onFolder={showFolder}
          onNote={tab.path ? () => updatePartnerTab(pageKey, tab.id, { folder: null }) : undefined}
        />
        <span className="end">
          <span className="muted">Read only</span>
        </span>
      </div>
      <div className="sbody folder" data-testid="partner-tree">
        <label className="search">
          <Icon name="search" />
          <input
            aria-label={`Search ${partner}'s notes`}
            placeholder={`Search ${partner}'s notes`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="tree">
          <TreeRows
            entries={shown}
            open={(path) => searching !== "" || expanded.has(path)}
            folder={folder}
            current={tab.path}
            onFolder={(entry) => {
              setExpanded((set) => {
                const next = new Set(set);
                if (next.has(entry.path) && entry.path === folder) next.delete(entry.path);
                else next.add(entry.path);
                return next;
              });
              updatePartnerTab(pageKey, tab.id, { folder: entry.path });
            }}
            onNote={openNote}
          />
          {shown.length === 0 && (
            <p className="muted">
              {searching ? "No note matches." : `${partner} has no notes yet.`}
            </p>
          )}
        </div>
      </div>
    </>
  );
}

/** The tab's label: the partner's tree, or the note open in it. */
export function partnerTabTitle(tab: PartnerTab, partner: string): string {
  return tab.path && tab.folder === null ? baseName(tab.path) : partner;
}
