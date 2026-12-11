import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { collectRenameTargets, extractJson, isLazyName, resolveVisionConfig, salvagePairs, sanitizeName, suggestNames, suggestionsToRenames, type RenameTarget, type VisionConfig } from "../lib/vision-rename.js";

const doc = () => ({
  id: "1:1",
  name: "Read View",
  type: "FRAME",
  absoluteBoundingBox: { width: 1200, height: 800 },
  children: [
    { id: "1:2", name: "Top Nav", type: "FRAME", children: [{ id: "1:3", name: "Logo", type: "TEXT", characters: "Pohodlnë" }] },
    { id: "1:4", name: "Frame 337", type: "FRAME", absoluteBoundingBox: { width: 537, height: 700 }, children: [{ id: "1:5", name: "Headline", type: "TEXT", characters: "Truth score: 82%" }, { id: "1:6", name: "Body", type: "TEXT", characters: `First line\nsecond line with ${"x".repeat(100)}` }] },
    { id: "1:7", name: "Rectangle 9", type: "RECTANGLE" },
  ],
});
const targets: RenameTarget[] = [
  { id: "1:1", currentName: "Frame 336", type: "FRAME", width: 100, height: 100, textInside: [] },
  { id: "1:4", currentName: "Frame 337", type: "FRAME", width: 100, height: 100, textInside: [] },
];
const cfg: VisionConfig = { baseUrl: "https://llm.example/v1", model: "test-model", apiKey: "secret", source: "test" };
const ok = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });

describe("name heuristics", () => {
  it("detects Figma default names", () => {
    for (const n of ["Frame 336", "group 5", "Component 1", "Instance 42", "Rectangle 9", "Star 8"]) expect(isLazyName(n)).toBe(true);
    for (const n of ["Frame", "NavBar", "Frame A", "Frame 336 copy", "", undefined, 42]) expect(isLazyName(n)).toBe(false);
  });
  it("sanitizes names and extracts JSON", () => {
    expect(sanitizeName('  "Top\n Nav"  ')).toBe("Top Nav");
    expect(sanitizeName("x".repeat(80))).toHaveLength(48);
    expect(sanitizeName(42)).toBe("");
    expect(extractJson('Here:\n```json\n{"1:1": "Top Nav"}\n```')).toEqual({ "1:1": "Top Nav" });
    expect(extractJson("no json here")).toBeNull();
  });
});

describe("resolveVisionConfig", () => {
  it("prefers VISION_* env vars", () => {
    expect(resolveVisionConfig({ VISION_BASE_URL: "https://x/v1", VISION_MODEL: "m", VISION_API_KEY: "k" }, () => null)).toMatchObject({ baseUrl: "https://x/v1", model: "m", apiKey: "k", source: "env VISION_*" });
  });
  it("falls back to an OpenCode provider, preferring gemma then qwen", () => {
    const config = JSON.stringify({ provider: { p: { options: { baseURL: "https://llm/v1", apiKey: "k" }, models: { glm: {}, qwen3: {} } } } });
    expect(resolveVisionConfig({}, () => config)).toMatchObject({ baseUrl: "https://llm/v1", model: "qwen3", source: "opencode provider p" });
    expect(resolveVisionConfig({}, () => config.replace('"glm"', '"gemma4"'))).toMatchObject({ model: "gemma4" });
    expect(resolveVisionConfig({}, () => null)).toBeNull();
    expect(resolveVisionConfig({}, () => "not json")).toBeNull();
  });
});

describe("collectRenameTargets", () => {
  it("collects lazy structural nodes with normalized text inside", () => {
    const found = collectRenameTargets(doc());
    expect(found.map((t) => t.id)).toEqual(["1:4"]);
    expect(found[0]).toMatchObject({ currentName: "Frame 337", type: "FRAME", width: 537, height: 700 });
    expect(found[0].textInside).toEqual(["Truth score: 82%", `First line second line with ${"x".repeat(100)}`.slice(0, 60)]);
    expect(collectRenameTargets({ ...doc(), name: "Frame 336" }).map((t) => t.id)).toEqual(["1:1", "1:4"]);
    expect(collectRenameTargets({ ...doc(), children: [doc().children[0]] })).toEqual([]);
  });
});

describe("suggestNames", () => {
  it("sends an OpenAI-compatible image request and filters names", async () => {
    let captured: { url: string; body: any } | null = null;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      captured = { url, body: JSON.parse(String(init.body)) };
      return ok('{"1:1": "Top Nav", "9:9": "Unknown", "1:4": "  "}');
    }) as unknown as typeof fetch;
    expect(await suggestNames(cfg, "aGVsbG8=", targets, fetchImpl)).toEqual({ "1:1": "Top Nav" });
    expect(captured!.url).toBe("https://llm.example/v1/chat/completions");
    expect(captured!.body.messages[0].content[1].image_url.url).toBe("data:image/png;base64,aGVsbG8=");
  });
  it("chunks large target batches", async () => {
    const calls: number[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const facts = JSON.parse(JSON.parse(String(init.body)).messages[0].content[0].text.split("\n\n")[1]);
      calls.push(facts.length);
      return ok(JSON.stringify(Object.fromEntries(facts.map((t: any) => [t.id, `Named ${t.id}`]))));
    }) as unknown as typeof fetch;
    const many = Array.from({ length: 95 }, (_, i) => ({ ...targets[0], id: `1:${i + 1}` }));
    expect(Object.keys(await suggestNames(cfg, "aGVsbG8=", many, fetchImpl))).toHaveLength(95);
    expect(calls).toEqual([40, 40, 15]);
  });
  it("retries once without JSON but not on auth errors", async () => {
    let n = 0;
    const retry = (async () => ok(++n === 1 ? "I cannot see images" : '{"1:1": "Top Nav"}')) as unknown as typeof fetch;
    expect(await suggestNames(cfg, "aGVsbG8=", targets, retry)).toEqual({ "1:1": "Top Nav" });
    expect(n).toBe(2);
    let deniedCount = 0;
    const denied = (async () => (deniedCount++, new Response("denied", { status: 401 }))) as unknown as typeof fetch;
    await expect(suggestNames(cfg, "aGVsbG8=", targets, denied)).rejects.toThrow(/401/);
    expect(deniedCount).toBe(1);
  });
  it("salvages truncated replies and logs without the API key", async () => {
    const truncated = (async () => ok('{"1:1": "Top Nav", "1:4": "Summ')) as unknown as typeof fetch;
    expect(await suggestNames(cfg, "aGVsbG8=", targets, truncated)).toEqual({ "1:1": "Top Nav" });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-log-"));
    const logPath = path.join(dir, "vision.jsonl");
    const fetchImpl = (async () => ok('{"1:1": "Top Nav"}')) as unknown as typeof fetch;
    await suggestNames({ ...cfg, apiKey: "sk-secret-abc" }, "aGVsbG8=", targets, fetchImpl, logPath);
    const raw = fs.readFileSync(logPath, "utf8");
    expect(JSON.parse(raw.trim())).toMatchObject({ model: "test-model", ok: true, parsedCount: 1, chunkIndex: 0, chunkCount: 1 });
    expect(raw).not.toContain("sk-secret-abc");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("salvage and renames", () => {
  it("keeps known complete pairs and sanitizes suggestions", () => {
    expect(salvagePairs('```json\n{"1:1": "Top Nav", "1:4": "Half", "2:2": "Ignored"', new Set(["1:1", "1:4"]))).toEqual({ "1:1": "Top Nav", "1:4": "Half" });
    expect(salvagePairs("no pairs", new Set(["1:1"]))).toEqual({});
    expect(suggestionsToRenames([{ id: "1:1", suggestedName: '  "Top Nav"  ' }, { id: "1:4", suggestedName: null }, { id: "", suggestedName: "no id" }])).toEqual([{ id: "1:1", name: "Top Nav" }]);
    expect(suggestionsToRenames(undefined as unknown as [])).toEqual([]);
  });
});
