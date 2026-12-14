// Compares the view states written in a content file with the states derived from a real run,
// and turns derived states into drafts for `bun run content:steps`.
// Only fields a binding reads from the run are compared. Labels, highlights, marks and notes are
// presentation and are left to the author.
import { z } from "zod";
import type { Binding, ViewState } from "../../src/content/schema";

const ErrorValue = z.object({ $error: z.string() });
const Loose = z.unknown();

/** A derived field: a value, or the error the expression raised. */
function failed(v: unknown): string | null {
  const parsed = ErrorValue.safeParse(v);
  return parsed.success ? parsed.data.$error : null;
}

/** JSON with object keys sorted, so two values that differ only in key order show the same. */
export function show(v: unknown): string {
  return (
    JSON.stringify(v, (_key, x: unknown) =>
      x !== null && typeof x === "object" && !Array.isArray(x)
        ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : x,
    ) ?? "undefined"
  );
}

/** Deep equality of JSON-like values, ignoring object key order. */
export function same(a: unknown, b: unknown): boolean {
  return show(a) === show(b);
}

function sameSet(a: readonly unknown[], b: readonly unknown[]): boolean {
  const key = (xs: readonly unknown[]) => xs.map(show).sort().join("\n");
  return a.length === b.length && key(a) === key(b);
}

type Report = (field: string, message: string) => void;

/** Reports a mismatch, or the evaluation error that stood in for the derived value. */
function expect(
  report: Report,
  field: string,
  derived: unknown,
  authored: unknown,
  equal: (a: unknown, b: unknown) => boolean = same,
): void {
  const error = failed(derived);
  if (error) report(field, `could not read it from the run: ${error}`);
  else if (!equal(derived, authored)) {
    report(field, `the run gives ${show(derived)}, the step has ${show(authored)}`);
  }
}

/** Pointers are compared by name: the step must list exactly the bound pointers. */
function expectNamed<T extends { name: string }>(
  report: Report,
  field: string,
  derived: Record<string, unknown>,
  authored: readonly T[],
  read: (item: T) => unknown,
): void {
  const names = Object.keys(derived);
  for (const item of authored) {
    if (!names.includes(item.name)) report(field, `"${item.name}" is not bound to the run`);
  }
  for (const name of names) {
    const item = authored.find((x) => x.name === name);
    if (!item) report(field, `"${name}" is bound but missing from the step`);
    else expect(report, `${field}.${name}`, derived[name], read(item));
  }
}

const DerivedSequence = z.object({
  arrays: z.array(
    z.object({ cells: Loose, pointers: z.record(z.string(), Loose), range: Loose.optional() }),
  ),
  vars: z.record(z.string(), Loose),
});
const DerivedMapping = z.object({ tables: z.array(z.record(z.string(), Loose)) });
const DerivedFrames = z.object({ frames: Loose, objects: Loose });
const DerivedLinked = z.object({
  nodes: z.array(z.record(z.string(), Loose)),
  pointers: z.record(z.string(), Loose),
});
const DerivedTree = z.object({
  root: Loose,
  nodes: z.array(z.record(z.string(), Loose)),
  pointers: z.record(z.string(), Loose),
  marks: Loose.optional(),
});
const DerivedGrid = z.object({
  rows: Loose,
  pointers: z.record(z.string(), Loose),
  marks: Loose.optional(),
});
const DerivedGraph = z.object({
  nodes: Loose,
  edges: z.array(z.record(z.string(), Loose)).optional(),
  values: Loose.optional(),
  marks: Loose.optional(),
});
const Marks = z.record(z.string(), z.string());

/** Checks bound marks: each node's mark against the run's, by node id. */
function expectMarks(
  report: Report,
  field: string,
  derived: unknown,
  nodes: readonly { id: string; mark?: string | undefined }[],
): void {
  const error = failed(derived);
  const marks = Marks.safeParse(derived);
  if (error || !marks.success) {
    report(field, `could not read the marks from the run: ${error ?? "no marks"}`);
    return;
  }
  for (const node of nodes) {
    if (marks.data[node.id] !== node.mark) {
      report(
        `${field}.${node.id}.mark`,
        `the run gives ${show(marks.data[node.id] ?? null)}, the step has ${show(node.mark ?? null)}`,
      );
    }
  }
}
const DerivedIntervals = z.object({ rows: z.array(Loose) });

/** Checks one authored view state against the state derived from the run. */
export function compareView(
  binding: Binding,
  state: ViewState,
  derivedRaw: unknown,
  field: string,
  report: Report,
): void {
  if (binding.type === "unbound") return;
  if (binding.type !== state.type) return;

  if (binding.type === "sequence" && state.type === "sequence") {
    const d = DerivedSequence.parse(derivedRaw);
    if (d.arrays.length !== state.arrays.length) {
      report(
        `${field}.arrays`,
        `${state.arrays.length} arrays, the binding reads ${d.arrays.length}`,
      );
      return;
    }
    d.arrays.forEach((array, i) => {
      const own = state.arrays[i];
      if (!own) return;
      expect(report, `${field}.arrays[${i}].cells`, array.cells, own.cells);
      expectNamed(
        report,
        `${field}.arrays[${i}].pointers`,
        array.pointers,
        own.pointers,
        (p) => p.index,
      );
      if (array.range !== undefined) {
        const range = own.range ? [own.range.from, own.range.to] : null;
        expect(report, `${field}.arrays[${i}].range`, array.range, range);
      }
    });
    expectNamed(report, `${field}.vars`, d.vars, state.vars, (v) => v.value);
  } else if (binding.type === "mapping" && state.type === "mapping") {
    const d = DerivedMapping.parse(derivedRaw);
    if (d.tables.length !== state.tables.length) {
      report(
        `${field}.tables`,
        `${state.tables.length} tables, the binding reads ${d.tables.length}`,
      );
      return;
    }
    d.tables.forEach((table, i) => {
      const own = state.tables[i];
      const kind = binding.tables[i]?.kind;
      if (!own) return;
      const path = `${field}.tables[${i}]`;
      const error = failed(table);
      if (error) {
        report(path, `could not read it from the run: ${error}`);
        return;
      }
      if (own.kind !== kind) {
        report(`${path}.kind`, `the binding reads a ${kind}`);
        return;
      }
      if (own.kind === "set") {
        expect(report, `${path}.items`, table.items, own.items, (a, b) =>
          Array.isArray(a) && Array.isArray(b) ? sameSet(a, b) : false,
        );
      } else if (own.kind === "dict") expect(report, `${path}.entries`, table.entries, own.entries);
      else expect(report, `${path}.rows`, table.rows, own.rows);
    });
  } else if (binding.type === "frames" && state.type === "frames") {
    const d = DerivedFrames.parse(derivedRaw);
    expect(report, `${field}.frames`, d.frames, state.frames);
    expect(report, `${field}.objects`, d.objects, state.objects);
  } else if (binding.type === "linked-list" && state.type === "linked-list") {
    const d = DerivedLinked.parse(derivedRaw);
    const nodes = state.nodes.map((n) =>
      binding.prev
        ? { id: n.id, value: n.value, next: n.next, prev: n.prev ?? null }
        : {
            id: n.id,
            value: n.value,
            next: n.next,
          },
    );
    expect(report, `${field}.nodes`, d.nodes, nodes);
    expectNamed(report, `${field}.pointers`, d.pointers, state.pointers, (p) => p.node);
  } else if (binding.type === "tree" && state.type === "tree") {
    const d = DerivedTree.parse(derivedRaw);
    expect(report, `${field}.root`, d.root, state.root);
    // The root could not be read, so the run gave no nodes or marks to compare.
    if (failed(d.root)) return;
    if (binding.shape === "calls") {
      // A call's note is the value it returned, so it is compared too; marks are the author's.
      const derived = d.nodes.map(({ mark: _mark, ...n }) => n);
      const nodes = state.nodes.map((n) =>
        n.note === undefined
          ? { id: n.id, value: n.value, children: n.children }
          : { id: n.id, value: n.value, children: n.children, note: n.note },
      );
      expect(report, `${field}.nodes`, derived, nodes);
      return;
    }
    const nodes = state.nodes.map((n) => ({ id: n.id, value: n.value, children: n.children }));
    expect(report, `${field}.nodes`, d.nodes, nodes);
    expectNamed(report, `${field}.pointers`, d.pointers, state.pointers, (p) => p.node);
    if (binding.marks) expectMarks(report, `${field}.nodes`, d.marks, state.nodes);
  } else if (binding.type === "grid" && state.type === "grid") {
    const d = DerivedGrid.parse(derivedRaw);
    expect(report, `${field}.rows`, d.rows, state.rows);
    expectNamed(report, `${field}.pointers`, d.pointers, state.pointers, (p) => p.cell);
    if (binding.marks) {
      const marks = [...state.marks].sort((a, b) => a.cell[0] - b.cell[0] || a.cell[1] - b.cell[1]);
      expect(report, `${field}.marks`, d.marks, marks);
    }
  } else if (binding.type === "graph" && state.type === "graph") {
    const d = DerivedGraph.parse(derivedRaw);
    const error = failed(d.nodes);
    if (error) {
      report(`${field}.edges`, `could not read it from the run: ${error}`);
      return;
    }
    if (state.directed !== binding.directed) {
      report(`${field}.directed`, `the binding says directed: ${binding.directed}`);
    }
    if (binding.marks) expectMarks(report, `${field}.nodes`, d.marks, state.nodes);
    const ids = state.nodes.map((n) => n.id);
    expect(report, `${field}.nodes`, d.nodes, ids, (a, b) =>
      Array.isArray(a) && Array.isArray(b) ? sameSet(a, b) : false,
    );
    // An undirected edge may be written either way round.
    const ends = (from: unknown, to: unknown) =>
      binding.directed || String(from) <= String(to) ? { from, to } : { from: to, to: from };
    const canonical = (edges: readonly Record<string, unknown>[]) =>
      edges.map((e) =>
        e.label === undefined ? ends(e.from, e.to) : { ...ends(e.from, e.to), label: e.label },
      );
    expect(report, `${field}.edges`, d.edges, state.edges, (a, b) =>
      Array.isArray(a) && Array.isArray(b)
        ? sameSet(canonical(z.array(z.record(z.string(), Loose)).parse(a)), canonical(b))
        : false,
    );
    if (d.values !== undefined) {
      const error = failed(d.values);
      if (error) report(`${field}.nodes`, `could not read the values from the run: ${error}`);
      else {
        const values = z.record(z.string(), Loose).parse(d.values);
        for (const node of state.nodes) {
          if (!same(values[node.id], node.value)) {
            report(
              `${field}.nodes.${node.id}.value`,
              `the run gives ${show(values[node.id])}, the step has ${show(node.value)}`,
            );
          }
        }
      }
    }
  } else if (binding.type === "intervals" && state.type === "intervals") {
    const d = DerivedIntervals.parse(derivedRaw);
    if (d.rows.length !== state.rows.length) {
      report(`${field}.rows`, `${state.rows.length} rows, the binding reads ${d.rows.length}`);
      return;
    }
    d.rows.forEach((row, i) => {
      const bars = state.rows[i]?.bars.map((b) => [b.start, b.end]);
      expect(report, `${field}.rows[${i}].bars`, row, bars);
    });
  }
}

/** A view state drafted from a run, for the author to paste and caption. Null when unbound. */
export function draftView(binding: Binding, derivedRaw: unknown): unknown {
  switch (binding.type) {
    case "unbound":
      return null;
    case "sequence": {
      const d = DerivedSequence.parse(derivedRaw);
      return {
        type: "sequence",
        arrays: d.arrays.map((a, i) => {
          const spec = binding.arrays[i];
          const range = Array.isArray(a.range) ? { from: a.range[0], to: a.range[1] } : undefined;
          return {
            name: spec?.expr ?? "",
            cells: a.cells,
            pointers: Object.entries(a.pointers).map(([name, index]) => ({ name, index })),
            ...(range ? { range } : {}),
          };
        }),
        ...(Object.keys(d.vars).length
          ? { vars: Object.entries(d.vars).map(([name, value]) => ({ name, value })) }
          : {}),
      };
    }
    case "mapping": {
      const d = DerivedMapping.parse(derivedRaw);
      return {
        type: "mapping",
        tables: d.tables.map((t, i) => {
          const spec = binding.tables[i];
          const name = spec?.expr ?? "";
          if (spec?.kind === "set") return { kind: "set", name, items: t.items };
          if (spec?.kind === "dict") return { kind: "dict", name, entries: t.entries };
          // Name the columns: the run only gives the rows.
          const width = Array.isArray(t.rows) && Array.isArray(t.rows[0]) ? t.rows[0].length : 1;
          const columns = Array.from({ length: width }, () => "TODO");
          return { kind: "table", name, columns, rows: t.rows };
        }),
      };
    }
    case "frames":
      return { type: "frames", ...DerivedFrames.parse(derivedRaw) };
    case "linked-list": {
      const d = DerivedLinked.parse(derivedRaw);
      return {
        type: "linked-list",
        nodes: d.nodes,
        pointers: Object.entries(d.pointers).map(([name, node]) => ({ name, node })),
      };
    }
    case "tree": {
      const d = DerivedTree.parse(derivedRaw);
      const marks = Marks.safeParse(d.marks);
      const nodes = d.nodes.map(({ mark, ...n }) => {
        const drafted =
          binding.shape === "calls" ? mark : marks.success && marks.data[String(n.id)];
        return drafted ? { ...n, mark: drafted } : n;
      });
      return {
        type: "tree",
        root: d.root,
        nodes,
        pointers: Object.entries(d.pointers).map(([name, node]) => ({ name, node })),
      };
    }
    case "grid": {
      const d = DerivedGrid.parse(derivedRaw);
      return {
        type: "grid",
        name: binding.expr,
        rows: d.rows,
        pointers: Object.entries(d.pointers).map(([name, cell]) => ({ name, cell })),
        ...(binding.marks && Array.isArray(d.marks) ? { marks: d.marks } : {}),
      };
    }
    case "graph": {
      const d = DerivedGraph.parse(derivedRaw);
      const values = z.record(z.string(), Loose).safeParse(d.values);
      const marks = Marks.safeParse(d.marks);
      const ids = z.array(z.string()).safeParse(d.nodes);
      return {
        type: "graph",
        directed: binding.directed,
        nodes: (ids.success ? ids.data : []).map((id) => ({
          id,
          ...(values.success && id in values.data ? { value: values.data[id] } : {}),
          ...(marks.success && marks.data[id] ? { mark: marks.data[id] } : {}),
        })),
        edges: d.edges ?? [],
      };
    }
    case "intervals": {
      const d = DerivedIntervals.parse(derivedRaw);
      return {
        type: "intervals",
        rows: d.rows.map((row, i) => ({
          name: binding.rows[i]?.name ?? "",
          bars: z
            .array(z.tuple([z.number(), z.number()]))
            .catch([])
            .parse(row)
            .map(([start, end]) => ({ start, end })),
        })),
      };
    }
  }
}
