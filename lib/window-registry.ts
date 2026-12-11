export const WINDOW_MEMORY_MS = 45_000;

export const ANONYMOUS_WINDOW = "(anonymous)";

export class WindowRegistry {
  private lastSeen = new Map<string, number>();
  private takenBy = new Map<string, string>();
  private heard = new Set<string>();

  touch(wid: string, now = Date.now()): void {
    this.lastSeen.set(wid || ANONYMOUS_WINDOW, now);
  }

  activeCount(now = Date.now()): number {
    let n = 0;
    for (const t of this.lastSeen.values()) if (now - t <= WINDOW_MEMORY_MS) n++;
    return n;
  }

  deliveredTo(commandId: string, wid: string): void {
    this.takenBy.set(commandId, wid || ANONYMOUS_WINDOW);
    while (this.takenBy.size > 256) {
      const oldest = this.takenBy.keys().next().value;
      if (oldest === undefined || oldest === commandId) break;
      this.takenBy.delete(oldest);
    }
  }

  heardResult(commandId: string): void {
    const wid = this.takenBy.get(commandId);
    if (wid) this.heard.add(wid);
  }

  unheard(now = Date.now()): string[] {
    const out: string[] = [];
    for (const [wid, t] of this.lastSeen) {
      if (now - t <= WINDOW_MEMORY_MS && !this.heard.has(wid)) out.push(wid);
    }
    return out;
  }

  prune(now = Date.now()): void {
    for (const [wid, t] of this.lastSeen) {
      if (now - t > WINDOW_MEMORY_MS) {
        this.lastSeen.delete(wid);
        this.heard.delete(wid);
      }
    }
  }
}
