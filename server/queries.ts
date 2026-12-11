import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { BASE, BridgeError, VISION_LOG, errorMessage } from "./config.js";
import {
  latestPageIndexFile,
  listFramesForFile,
  parseFrame,
  parseFrameList,
  patchStoredNames,
  refreshUnresolvedReport,
  safeId,
  saveFrame,
  storeDir,
} from "./store.js";
import { isHttpPortOwned, pluginConnected, runCommand } from "./queue.js";
import { findNodeDocument, frameFileName, type StoredFrame } from "../lib/stitch.js";
import {
  collectRenameTargets,
  computeRenderScale,
  resolveVisionConfig,
  suggestNames,
  suggestionsToRenames,
  type VisionConfig,
} from "../lib/vision-rename.js";

export const CONTENT_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  svg: "image/svg+xml",
  pdf: "application/pdf",
};

const exportResultSchema = z
  .object({
    images: z.record(z.union([z.string(), z.null()])).optional(),
  })
  .passthrough();

const boundingBoxSchema = z
  .object({
    width: z.number().optional(),
    height: z.number().optional(),
  })
  .passthrough();

const renameResultSchema = z
  .object({
    applied: z.array(z.object({ id: z.string(), name: z.string() })).default([]),
    notFound: z.array(z.string()).default([]),
  })
  .passthrough();

export async function resolveFramesForIds(key: string, ids: string[]): Promise<StoredFrame[]> {
  const frames: StoredFrame[] = [];
  for (const id of ids) {
    let frame: StoredFrame | null = listFramesForFile(key, [id])[0] ?? null;
    if (!frame) {
      const hit = findNodeDocument(listFramesForFile(key), id);
      if (hit) {
        frames.push({
          id,
          name: String(hit.node.name ?? id),
          document: hit.node,
          components: hit.frame.components,
          componentSets: hit.frame.componentSets,
          styles: hit.frame.styles,
          fileKey: key,
        });
        continue;
      }
    }
    if (!frame && (pluginConnected() || !isHttpPortOwned())) {
      const payload = await runCommand("frame", { id });
      const remote = parseFrame(payload);
      if (remote) {
        saveFrame(remote);
        frame = remote;
      }
    }
    if (!frame) {
      throw new BridgeError(
        404,
        `node ${id} not found in file ${key}. It is not stored and no stored frame contains it. ` +
          `Select its frame in Figma and call prepare_build, or get the parent frame pulled, then try again.`,
      );
    }
    frames.push(frame);
  }
  return frames;
}

export function defaultFileKey(): string | null {
  return latestPageIndexFile()?.key ?? null;
}

export function assetPath(key: string, id: string, format: string): string {
  return path.join(storeDir(key), "assets", `${frameFileName(id)}.${format}`);
}

export function assetUrl(key: string, id: string, format: string): string {
  return `${BASE}/assets/${safeId(key)}/${frameFileName(id)}.${format}`;
}

export async function exportImagesForKey(
  key: string,
  ids: string[],
  format: string,
  scale: number,
): Promise<Record<string, string | null>> {
  const images: Record<string, string | null> = {};
  for (const id of ids) {
    const cached = assetPath(key, id, format);
    if (fs.existsSync(cached)) {
      images[id] = assetUrl(key, id, format);
      continue;
    }
    if (pluginConnected() || !isHttpPortOwned()) {
      try {
        const result = await runCommand("export", {
          ids: [id],
          format: format.toUpperCase(),
          scale,
        });
        const parsed = exportResultSchema.safeParse(result);
        const base64 = parsed.success ? parsed.data.images?.[id] : undefined;
        if (typeof base64 === "string" && base64) {
          fs.mkdirSync(path.dirname(cached), { recursive: true });
          fs.writeFileSync(cached, Buffer.from(base64, "base64"));
          images[id] = assetUrl(key, id, format);
          continue;
        }
      } catch (error) {
        console.warn(`[bridge] export failed for ${id}: ${errorMessage(error)}`);
      }
    }
    images[id] = null;
  }
  return images;
}

export async function renderFramePng(key: string, frame: StoredFrame): Promise<string | null> {
  const box = boundingBoxSchema.safeParse(frame.document.absoluteBoundingBox);
  const width = box.success ? Number(box.data.width) || 0 : 0;
  const height = box.success ? Number(box.data.height) || 0 : 0;
  const scale = computeRenderScale(width, height);
  const images = await exportImagesForKey(key, [frame.id], "png", scale);
  const asset = assetPath(key, frame.id, "png");
  if (!images[frame.id] || !fs.existsSync(asset)) return null;
  return fs.readFileSync(asset).toString("base64");
}

export async function suggestRenamesForFrames(
  cfg: VisionConfig,
  frames: StoredFrame[],
  key: string,
): Promise<{
  suggestions: Array<Record<string, unknown>>;
  withNames: number;
  renderError?: string;
}> {
  const suggestions: Array<Record<string, unknown>> = [];
  let withNames = 0;
  for (const frame of frames) {
    const targets = collectRenameTargets(frame.document);
    if (!targets.length) continue;
    const base64 = await renderFramePng(key, frame);
    if (!base64) {
      return {
        suggestions: [],
        withNames: 0,
        renderError: `could not render frame ${frame.id} ("${frame.name}") — is the plugin connected?`,
      };
    }
    const names = await suggestNames(cfg, base64, targets, fetch, VISION_LOG);
    for (const target of targets) {
      const suggestedName = names[target.id] ?? null;
      if (suggestedName) withNames++;
      suggestions.push({
        id: target.id,
        currentName: target.currentName,
        suggestedName,
        type: target.type,
        size: `${target.width}x${target.height}`,
        textInside: target.textInside,
      });
    }
  }
  return { suggestions, withNames };
}

export async function renameSelectionOneClick(): Promise<{
  status: number;
  body: Record<string, unknown>;
}> {
  const cfg = resolveVisionConfig();
  if (!cfg) {
    return {
      status: 503,
      body: {
        error:
          "no vision endpoint configured — set VISION_BASE_URL + VISION_MODEL + VISION_API_KEY, or configure a provider in ~/.config/opencode/opencode.json",
      },
    };
  }
  if (!pluginConnected() && isHttpPortOwned()) {
    return { status: 503, body: { error: "the Figma plugin is not connected — reopen the Figma Agent panel" } };
  }
  const frames = parseFrameList(await runCommand("selection", {}));
  if (!frames.length) {
    return { status: 400, body: { error: "nothing is selected in Figma — select the frames to rename" } };
  }
  const savedKeys = new Set<string>();
  for (const frame of frames) {
    saveFrame(frame, { skipUnresolvedRefresh: true });
    savedKeys.add(frame.fileKey ?? "default");
  }
  for (const savedKey of savedKeys) refreshUnresolvedReport(savedKey);
  const key = String(frames[0]?.fileKey ?? defaultFileKey() ?? "");
  const { suggestions, renderError } = await suggestRenamesForFrames(cfg, frames, key);
  if (renderError) return { status: 502, body: { error: renderError } };
  if (!suggestions.length) {
    return {
      status: 200,
      body: {
        applied: [],
        count: 0,
        message:
          'nothing to rename — every node in the selection has a deliberate name (only default names like "Frame 336" are candidates)',
      },
    };
  }
  const renames = suggestionsToRenames(
    suggestions.map((suggestion) => ({
      id: suggestion.id,
      suggestedName: suggestion.suggestedName,
    })),
  );
  if (!renames.length) {
    return { status: 502, body: { error: "vision model returned no usable names", suggestions } };
  }
  const result = await runCommand("rename", { renames });
  const parsed = renameResultSchema.safeParse(result);
  const applied = parsed.success ? parsed.data.applied : [];
  const notFound = parsed.success ? parsed.data.notFound : [];
  const patched = patchStoredNames(key, applied);
  return {
    status: 200,
    body: { applied, notFound, storePatched: patched, model: cfg.model },
  };
}
