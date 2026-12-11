import { describe, expect, it } from "vitest";
import { formatSelectionOptions, mergeSelectionLists, selectionFileCount } from "../lib/selection-merge.js";

const sel = (id: string, name: string, fileKey: string) => ({ id, name, fileKey, document: {} });

describe("mergeSelectionLists", () => {
  it("keeps distinct frames in order with the first answer winning", () => {
    const a = [sel("76:657", "Board Screen", "local-a"), sel("5:2", "Sidebar", "local-a")];
    const b = [sel("9:1", "Doomsroller", "local-b")];
    expect(mergeSelectionLists([a, b]).map((f) => f.id)).toEqual(["76:657", "5:2", "9:1"]);
    const merged = mergeSelectionLists([a, [sel("76:657", "Board Screen", "local-a"), sel("1:9", "Other", "local-a")], a]);
    expect(merged.map((f) => f.id)).toEqual(["76:657", "5:2", "1:9"]);
    expect(merged[0]).toBe(a[0]);
  });
  it("dedupes by file key and id and drops invalid entries", () => {
    const merged = mergeSelectionLists([[sel("5:2", "A", "local-a")], [sel("5:2", "B", "local-b")]]);
    expect(merged).toHaveLength(2);
    expect(selectionFileCount(merged)).toBe(2);
    expect(selectionFileCount([sel("1:1", "A", ""), sel("1:2", "B", "")])).toBe(1);
    expect(selectionFileCount([])).toBe(0);
    expect(mergeSelectionLists([[null, { name: "no id" }, sel("1:1", "Ok", "local-a"), { id: 42 }], "not an array" as unknown as unknown[]]).map((f) => f.id)).toEqual(["1:1"]);
  });
});

describe("formatSelectionOptions", () => {
  it("groups bullets by file and falls back to the id", () => {
    const out = formatSelectionOptions([sel("76:657", "Board Screen", "local-a"), sel("5:2", "Doomsroller", "local-b"), sel("5:3", "Icons", "local-a")]);
    expect(out.split("\n")).toEqual(['- "Board Screen" (76:657) — local-a', '- "Icons" (5:3) — local-a', '- "Doomsroller" (5:2) — local-b']);
    expect(formatSelectionOptions([{ id: "7:7" }])).toBe('- "7:7" (7:7) — (unknown file)');
  });
});
