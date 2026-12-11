import { describe, expect, it } from "vitest";
import { ANONYMOUS_WINDOW, WINDOW_MEMORY_MS, WindowRegistry } from "../lib/window-registry.js";

describe("WindowRegistry", () => {
  it("counts live windows and forgets stale ones", () => {
    const r = new WindowRegistry();
    expect(r.activeCount()).toBe(0);
    r.touch("aaa", 1000);
    r.touch("bbb", 1000);
    expect(r.activeCount(1000)).toBe(2);
    r.touch("bbb", 1000 + WINDOW_MEMORY_MS - 1);
    expect(r.activeCount(1000 + WINDOW_MEMORY_MS)).toBe(2);
    expect(r.activeCount(1000 + WINDOW_MEMORY_MS + 1)).toBe(1);
    expect(r.activeCount(1000 + 2 * WINDOW_MEMORY_MS)).toBe(0);
  });
  it("collapses missing wids into one anonymous window", () => {
    const r = new WindowRegistry();
    r.touch("");
    r.touch(undefined as unknown as string);
    expect(r.activeCount()).toBe(1);
    expect(ANONYMOUS_WINDOW).toBe("(anonymous)");
    r.deliveredTo("cmd_1", "");
    expect(r.unheard()).toEqual([ANONYMOUS_WINDOW]);
    r.heardResult("cmd_1");
    expect(r.unheard()).toEqual([]);
  });
  it("lists active windows without a delivered result", () => {
    const r = new WindowRegistry();
    r.touch("aaa", 1000);
    r.touch("bbb", 1000);
    r.deliveredTo("cmd_1", "aaa");
    r.heardResult("cmd_1");
    expect(r.unheard(1000)).toEqual(["bbb"]);
    expect(r.unheard(1000 + WINDOW_MEMORY_MS + 1)).toEqual([]);
  });
  it("prunes stale windows and survives many commands", () => {
    const r = new WindowRegistry();
    r.touch("aaa", 1000);
    r.touch("bbb", 1000);
    r.deliveredTo("cmd_1", "bbb");
    r.heardResult("cmd_1");
    r.prune(1000 + WINDOW_MEMORY_MS + 1);
    expect(r.activeCount(1000 + WINDOW_MEMORY_MS + 1)).toBe(0);
    r.touch("aaa");
    for (let i = 0; i < 500; i++) {
      r.deliveredTo(`cmd_${i}`, "aaa");
      r.heardResult(`cmd_${i}`);
    }
    expect(r.unheard()).toEqual([]);
    expect(r.activeCount()).toBe(1);
  });
});
