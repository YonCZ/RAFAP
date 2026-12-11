import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  BridgeError,
  FIGMA_TOKEN,
  LIBRARIES_DIR,
  errorMessage,
  log,
} from "./config.js";
import {
  parseFrameList,
  parsePageIndex,
  realFileKey,
  refreshLibraryIndexIfStale,
  refreshUnresolvedReport,
  reloadLibraryIndex,
  safeId,
  saveFrame,
  savePageIndex,
} from "./store.js";
import { runCommand } from "./queue.js";
import { hasRestBootstrap, writeRestBootstrap } from "../lib/library-harvest.js";

const figmaFileSchema = z
  .object({
    styles: z.record(z.unknown()).optional(),
    document: z.unknown().optional(),
  })
  .passthrough();

export async function autoBootstrapLibraryStyles(localKey: string): Promise<void> {
  const realKey = realFileKey(localKey);
  if (!realKey) return;
  if (hasRestBootstrap(LIBRARIES_DIR, realKey)) {
    refreshLibraryIndexIfStale();
    return;
  }
  let token = FIGMA_TOKEN;
  if (!token) {
    try {
      token = fs.readFileSync(path.join(os.homedir(), ".figma-token"), "utf8").trim();
    } catch {}
  }
  if (!token) return;
  try {
    const res = await fetch(`https://api.figma.com/v1/files/${realKey}`, {
      headers: { "X-Figma-Token": token },
    });
    if (res.status === 429) {
      log("[bridge] rest-bootstrap skipped: rate-limited (429) — harvest/unresolved path stays active");
      return;
    }
    if (!res.ok) {
      log(`[bridge] rest-bootstrap skipped: Figma API ${res.status}`);
      return;
    }
    const parsed = figmaFileSchema.safeParse(await res.json());
    if (!parsed.success) {
      log("[bridge] rest-bootstrap skipped: Figma API returned an unexpected body");
      return;
    }
    const harvest = writeRestBootstrap(LIBRARIES_DIR, realKey, parsed.data);
    if (harvest) {
      reloadLibraryIndex();
      log(
        `[bridge] rest-bootstrap: ${realKey} — ${Object.keys(harvest.styles).length} style ids` +
          (harvest.transitions ? `, ${Object.keys(harvest.transitions).length} transitions` : "") +
          " joined",
      );
    }
  } catch (error) {
    log(`[bridge] rest-bootstrap failed (offline?): ${errorMessage(error)}`);
  }
}

export async function freshPull(fileKey: string): Promise<void> {
  await autoBootstrapLibraryStyles(fileKey);
  const idx = parsePageIndex(await runCommand("page-index", {}));
  if (!idx) throw new BridgeError(400, "plugin returned no page index");
  if (safeId(idx.fileKey) !== safeId(fileKey)) {
    throw new BridgeError(
      409,
      `plugin is in a different file (${idx.fileKey}) than requested (${fileKey})`,
    );
  }
  savePageIndex(idx);
  const ids = idx.pages.flatMap((page) => page.children.map((child) => child.id));
  let next = 0;
  const keys = new Set<string>();
  const worker = async (): Promise<void> => {
    while (next < ids.length) {
      const id = ids[next++];
      try {
        const payload = await runCommand("frame", { id });
        for (const frame of parseFrameList(payload)) {
          saveFrame(frame, { skipUnresolvedRefresh: true });
          keys.add(frame.fileKey ?? "default");
        }
      } catch (error) {
        console.warn(`[bridge] fresh pull skipped ${id}: ${errorMessage(error)}`);
      }
    }
  };
  const concurrency = Math.min(3, Math.max(1, ids.length));
  await Promise.all(Array.from({ length: concurrency }, worker));
  for (const key of keys) refreshUnresolvedReport(key);
}
