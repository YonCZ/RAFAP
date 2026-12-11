export interface SelectionLike {
  id?: string;
  name?: string;
  fileKey?: string;
}

export function mergeSelectionLists<T extends SelectionLike>(lists: unknown[][]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const f of list) {
      if (!f || typeof f !== "object") continue;
      const s = f as SelectionLike;
      if (typeof s.id !== "string" || !s.id) continue;
      const key = `${typeof s.fileKey === "string" ? s.fileKey : ""}\u0000${s.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(f as T);
    }
  }
  return out;
}

export function selectionFileCount(frames: SelectionLike[]): number {
  return new Set(frames.map((f) => (typeof f.fileKey === "string" ? f.fileKey : ""))).size;
}

export function formatSelectionOptions(frames: SelectionLike[]): string {
  const byFile = new Map<string, SelectionLike[]>();
  for (const f of frames) {
    const fk = typeof f.fileKey === "string" ? f.fileKey : "";
    if (!byFile.has(fk)) byFile.set(fk, []);
    byFile.get(fk)!.push(f);
  }
  const lines: string[] = [];
  for (const [fk, list] of byFile) {
    for (const f of list) {
      const name = typeof f.name === "string" && f.name ? f.name : f.id;
      lines.push(`- "${name}" (${f.id}) — ${fk || "(unknown file)"}`);
    }
  }
  return lines.join("\n");
}
