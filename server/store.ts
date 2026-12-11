import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { BridgeError, LIBRARIES_DIR, log, STORE_DIR } from "./config.js";
import {
  applyTransitionTable,
  collectUnresolvedStyles,
  loadLibraryIndex,
  loadTransitionTable,
  rewriteFrameStyles,
  writeLibraryHarvest,
  type HarvestedStyle,
  type HarvestedTransition,
} from "../lib/library-harvest.js";
import {
  parseFontMetricsTable,
  rewriteFontMetrics,
  type FontMetricsTable,
} from "../lib/font-metrics.js";
import {
  frameFileName,
  type StoredFrame,
  type StoredPage,
  type StoredPageIndex,
} from "../lib/stitch.js";

export interface FramePayload {
  id: string;
  name: string;
  document: Record<string, unknown>;
  components?: Record<string, unknown>;
  componentSets?: Record<string, unknown>;
  styles?: Record<string, unknown>;
  schemaVersion?: number;
  fileKey?: string;
  _figmaAgent?: Record<string, unknown>;
}

export interface PageIndexStyle {
  key: string;
  name: string;
  description?: string;
  remote?: boolean;
  styleType: string;
}

export interface PageIndexPayload {
  fileKey: string;
  pages: StoredPage[];
  styles?: Record<string, PageIndexStyle>;
  [key: string]: unknown;
}

export interface FrameMeta {
  id: string;
  name: string;
  receivedAt: string;
  mtimeMs: number;
  size: number;
}

export interface FrameSummary {
  id: string;
  name: string;
  fileKey: string;
  file: string;
  receivedAt: string;
}

export interface LatestPageIndexFile {
  key: string;
  file: string;
  mtimeMs: number;
}

export interface SaveFrameOptions {
  skipUnresolvedRefresh?: boolean;
}

const pageChildSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().default(""),
    type: z.string().default("FRAME"),
    absoluteBoundingBox: z.record(z.number()).optional(),
  })
  .passthrough();

const pageSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().default(""),
    type: z.literal("CANVAS").default("CANVAS"),
    backgroundColor: z.object({
      r: z.number(),
      g: z.number(),
      b: z.number(),
      a: z.number(),
    }),
    children: z.array(pageChildSchema).default([]),
  })
  .passthrough();

const pageIndexStyleSchema = z
  .object({
    key: z.string().min(1),
    name: z.string().default(""),
    description: z.string().optional(),
    remote: z.boolean().optional(),
    styleType: z.string().default(""),
  })
  .passthrough();

export const pageIndexSchema = z
  .object({
    fileKey: z.string().min(1),
    pages: z.array(pageSchema),
    styles: z.record(pageIndexStyleSchema).optional(),
  })
  .passthrough();

export const framePayloadSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().default(""),
    document: z.record(z.unknown()),
    components: z.record(z.unknown()).optional(),
    componentSets: z.record(z.unknown()).optional(),
    styles: z.record(z.unknown()).optional(),
    schemaVersion: z.number().optional(),
    fileKey: z.string().optional(),
    _figmaAgent: z.record(z.unknown()).optional(),
  })
  .passthrough();

export function parseFrame(value: unknown): FramePayload | null {
  const parsed = framePayloadSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function parseFrameList(value: unknown): FramePayload[] {
  const raw = Array.isArray(value) ? value : value ? [value] : [];
  const frames: FramePayload[] = [];
  for (const item of raw) {
    const frame = parseFrame(item);
    if (frame) frames.push(frame);
  }
  return frames;
}

export function parsePageIndex(value: unknown): PageIndexPayload | null {
  const parsed = pageIndexSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export const FONT_METRICS: FontMetricsTable | null = parseFontMetricsTable(
  (() => {
    try {
      return JSON.parse(fs.readFileSync(path.join(STORE_DIR, "font-metrics.json"), "utf8"));
    } catch {
      return null;
    }
  })(),
);

export let LIB_INDEX: Map<string, HarvestedStyle> = loadLibraryIndex(LIBRARIES_DIR);
let libIndexLoadedAt = Date.now();

export const TRANSITION_TABLES = new Map<string, Map<string, HarvestedTransition>>();

export function reloadLibraryIndex(): void {
  LIB_INDEX = loadLibraryIndex(LIBRARIES_DIR);
  TRANSITION_TABLES.clear();
  libIndexLoadedAt = Date.now();
}

export function refreshLibraryIndexIfStale(): void {
  try {
    const stale = fs
      .readdirSync(LIBRARIES_DIR)
      .some(
        (file) =>
          file.endsWith(".json") &&
          fs.statSync(path.join(LIBRARIES_DIR, file)).mtimeMs > libIndexLoadedAt,
      );
    if (stale) {
      LIB_INDEX = loadLibraryIndex(LIBRARIES_DIR);
      TRANSITION_TABLES.clear();
      libIndexLoadedAt = Date.now();
      log("[bridge] library index reloaded (harvest/bootstrap newer than the in-memory index)");
    }
  } catch {}
}

export function safeId(id: string): string {
  return String(id).replace(/[^a-zA-Z0-9_-]/g, "_");
}

export function storeDir(key: string): string {
  return path.join(STORE_DIR, safeId(key));
}

export function framesDirFor(key: string): string {
  return path.join(storeDir(key), "frames");
}

export function touchMeta(key: string): void {
  const dir = storeDir(key);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "meta.json");
  const meta = fs.existsSync(file)
    ? (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>)
    : {};
  meta.fileKey = key;
  meta.updatedAt = new Date().toISOString();
  fs.writeFileSync(file, JSON.stringify(meta, null, 2));
}

export function savePageIndex(payload: PageIndexPayload): void {
  if (!payload.fileKey) throw new BridgeError(400, "page-index payload missing fileKey");
  const dir = storeDir(payload.fileKey);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "pages.json"), JSON.stringify(payload, null, 2));
  if (payload.styles && typeof payload.styles === "object") {
    const harvest = writeLibraryHarvest(LIBRARIES_DIR, payload.fileKey, payload.styles);
    if (harvest) {
      LIB_INDEX = loadLibraryIndex(LIBRARIES_DIR);
      log(
        `[bridge] library harvest: ${payload.fileKey} — ${Object.keys(harvest.styles).length} styles`,
      );
    }
  }
  touchMeta(payload.fileKey);
}

export function applyFontMetrics(frame: FramePayload): void {
  if (FONT_METRICS) rewriteFontMetrics(frame, FONT_METRICS);
}

export function applyLibraryStyles(frame: FramePayload): void {
  rewriteFrameStyles(frame, LIB_INDEX);
}

export function applyPrototypeTransitions(storeKey: string, frame: FramePayload): void {
  let table = TRANSITION_TABLES.get(storeKey);
  if (!table) {
    const realKey = realFileKey(storeKey);
    table = realKey ? loadTransitionTable(LIBRARIES_DIR, realKey) : new Map();
    TRANSITION_TABLES.set(storeKey, table);
  }
  applyTransitionTable(frame, table);
}

export function refreshUnresolvedReport(key: string): void {
  const frames = listFramesForFile(key);
  const unresolved = collectUnresolvedStyles(frames, LIB_INDEX);
  const report = { fileKey: key, generatedAt: new Date().toISOString(), styles: unresolved };
  fs.writeFileSync(
    path.join(storeDir(key), "unresolved-library-styles.json"),
    JSON.stringify(report, null, 2),
  );
}

export const frameMetaCache = new Map<string, FrameMeta>();

export function saveFrame(
  frame: FramePayload,
  opts: SaveFrameOptions = {},
): { id: string; name: string; file: string } {
  const key = frame.fileKey ?? "default";
  const dir = framesDirFor(key);
  fs.mkdirSync(dir, { recursive: true });
  applyFontMetrics(frame);
  applyLibraryStyles(frame);
  applyPrototypeTransitions(key, frame);
  const file = path.join(dir, `${frameFileName(frame.id)}.json`);
  fs.writeFileSync(file, JSON.stringify(frame, null, 2));
  frameMetaCache.delete(file);
  touchMeta(key);
  if (!opts.skipUnresolvedRefresh) refreshUnresolvedReport(key);
  return { id: frame.id, name: frame.name, file: path.basename(file) };
}

export function getPages(key: string): PageIndexPayload | null {
  const file = path.join(storeDir(key), "pages.json");
  if (!fs.existsSync(file)) return null;
  return parsePageIndex(JSON.parse(fs.readFileSync(file, "utf8")));
}

export function listFramesForFile(key: string, only?: string[]): StoredFrame[] {
  const dir = framesDirFor(key);
  if (!fs.existsSync(dir)) return [];
  const wanted = only ? new Set(only) : null;
  const frames: StoredFrame[] = [];
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith(".json")) continue;
    const frame = parseFrame(JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")));
    if (frame && (!wanted || wanted.has(frame.id))) frames.push(frame);
  }
  return frames;
}

export function patchStoredNames(key: string, applied: Array<{ id: string; name: string }>): number {
  const byId = new Map(applied.map((row) => [row.id, row.name]));
  let patched = 0;
  for (const frame of listFramesForFile(key)) {
    let dirty = false;
    const frameName = byId.get(frame.id);
    if (frameName !== undefined) {
      frame.name = frameName;
      dirty = true;
    }
    const walk = (node: unknown): void => {
      if (node && typeof node === "object") {
        const entry = node as { id?: string; name?: string; children?: unknown[] };
        const name = typeof entry.id === "string" ? byId.get(entry.id) : undefined;
        if (name !== undefined) {
          entry.name = name;
          dirty = true;
          patched++;
        }
        if (Array.isArray(entry.children)) entry.children.forEach(walk);
      }
    };
    walk(frame.document);
    if (dirty) {
      const file = path.join(framesDirFor(key), `${frameFileName(frame.id)}.json`);
      fs.writeFileSync(file, JSON.stringify(frame, null, 2));
      frameMetaCache.delete(file);
    }
  }
  const pages = getPages(key);
  if (pages) {
    let dirty = false;
    for (const page of pages.pages) {
      for (const child of page.children) {
        const name = byId.get(child.id);
        if (name !== undefined) {
          child.name = name;
          dirty = true;
        }
      }
    }
    if (dirty) savePageIndex(pages);
  }
  return patched;
}

export function listAllFrames(): FrameSummary[] {
  if (!fs.existsSync(STORE_DIR)) {
    frameMetaCache.clear();
    return [];
  }
  const seen = new Set<string>();
  const out: FrameSummary[] = [];
  for (const key of fs.readdirSync(STORE_DIR)) {
    const dir = framesDirFor(key);
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith(".json")) continue;
      const full = path.join(dir, file);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      seen.add(full);
      let meta = frameMetaCache.get(full);
      if (!meta || meta.mtimeMs !== stat.mtimeMs || meta.size !== stat.size) {
        try {
          const raw = parseFrame(JSON.parse(fs.readFileSync(full, "utf8")));
          if (!raw) {
            frameMetaCache.delete(full);
            continue;
          }
          meta = {
            id: raw.id,
            name: raw.name,
            receivedAt: stat.mtime.toISOString(),
            mtimeMs: stat.mtimeMs,
            size: stat.size,
          };
          frameMetaCache.set(full, meta);
        } catch {
          frameMetaCache.delete(full);
          continue;
        }
      }
      out.push({ id: meta.id, name: meta.name, fileKey: key, file, receivedAt: meta.receivedAt });
    }
  }
  for (const cachedPath of frameMetaCache.keys()) {
    if (!seen.has(cachedPath)) frameMetaCache.delete(cachedPath);
  }
  out.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
  return out;
}

export function latestPageIndexFile(): LatestPageIndexFile | null {
  if (!fs.existsSync(STORE_DIR)) return null;
  let best: LatestPageIndexFile | null = null;
  for (const key of fs.readdirSync(STORE_DIR)) {
    const file = path.join(storeDir(key), "pages.json");
    if (!fs.existsSync(file)) continue;
    const mtimeMs = fs.statSync(file).mtimeMs;
    if (!best || mtimeMs > best.mtimeMs) best = { key, file, mtimeMs };
  }
  return best;
}

export function latestPageIndex(): StoredPageIndex | null {
  const best = latestPageIndexFile();
  if (!best) return null;
  return parsePageIndex(JSON.parse(fs.readFileSync(best.file, "utf8")));
}

const FILE_KEY_ALIASES_FILE = path.join(STORE_DIR, "file-key-aliases.json");
let aliasTableCache: { mtimeMs: number; aliases: Record<string, unknown> | null } | null = null;

function loadAliasTable(): Record<string, unknown> | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(FILE_KEY_ALIASES_FILE);
  } catch {
    aliasTableCache = null;
    return null;
  }
  if (aliasTableCache && aliasTableCache.mtimeMs === stat.mtimeMs) return aliasTableCache.aliases;
  let aliases: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(FILE_KEY_ALIASES_FILE, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      aliases = parsed as Record<string, unknown>;
    }
  } catch {
    aliases = null;
  }
  aliasTableCache = { mtimeMs: stat.mtimeMs, aliases };
  return aliases;
}

export function realFileKey(localKey: string): string | null {
  const aliases = loadAliasTable();
  const mapped = aliases?.[localKey];
  if (typeof mapped === "string" && mapped) return mapped;
  return localKey.startsWith("local-") ? null : localKey;
}
