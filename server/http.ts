import cors from "cors";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  BridgeError,
  HOST,
  PORT,
  STORE_DIR,
  errorMessage,
  isRecord,
  log,
  sleep,
} from "./config.js";
import {
  framePayloadSchema,
  getPages,
  latestPageIndex,
  listAllFrames,
  listFramesForFile,
  pageIndexSchema,
  refreshUnresolvedReport,
  saveFrame,
  savePageIndex,
  storeDir,
} from "./store.js";
import {
  collectSelections,
  commands,
  markPluginSeen,
  persistResult,
  pluginConnected,
  runCommand,
  setHttpPortOwned,
  sweepStale,
  windowRegistry,
} from "./queue.js";
import { freshPull } from "./pull.js";
import {
  CONTENT_TYPES,
  exportImagesForKey,
  renameSelectionOneClick,
  resolveFramesForIds,
} from "./queries.js";
import { buildFileEnvelope, buildNodesResponse } from "../lib/stitch.js";

const LONG_POLL_MS = 10_000;

function queryNumber(schema: z.ZodNumber) {
  return z.preprocess((value) => {
    if (value === undefined || value === null) return undefined;
    const raw = Array.isArray(value) ? value[0] : value;
    if (typeof raw !== "string" || raw.trim() === "") return undefined;
    return raw;
  }, schema.optional());
}

const depthQuery = queryNumber(z.coerce.number().finite().nonnegative());
const scaleQuery = queryNumber(z.coerce.number().finite().positive());

const singleQuery = z.preprocess((value) => {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === "string" ? raw : undefined;
}, z.string().optional());

const optionalIdsQuery = z.preprocess((value) => {
  if (typeof value !== "string") return undefined;
  return value.split(",").map((part) => part.trim());
}, z.array(z.string()).optional());

const requiredIdsQuery = z.preprocess((value) => {
  if (typeof value !== "string") return undefined;
  return value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}, z.array(z.string()).min(1));

const widQuery = z.preprocess((value) => {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === "string" ? raw : "";
}, z.string());

const agentRunSchema = z
  .object({
    type: z.string().min(1),
    params: z.record(z.unknown()).default({}),
    timeoutMs: z.number().finite().optional(),
  })
  .passthrough();

const commandResultSchema = z
  .object({
    error: z.unknown().optional(),
    payload: z.unknown().optional(),
  })
  .passthrough();

const designTreeSchema = z.preprocess((value) => {
  if (Array.isArray(value)) return value;
  if (isRecord(value) && Array.isArray(value.frames)) return value.frames;
  if (isRecord(value) && typeof value.id === "string") return [value];
  return [];
}, z.array(framePayloadSchema).min(1));

export const app = express();

export let server: ReturnType<typeof app.listen>;

const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`]);

app.use((req, res, next) => {
  const host = (req.headers.host ?? "").toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) {
    console.warn(`[security] rejected request with Host: ${req.headers.host ?? "<none>"}`);
    res.status(403).type("text/plain").send("Invalid Host header");
    return;
  }
  next();
});

app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin || origin === "null" || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
        cb(null, true);
      } else {
        cb(null, false);
      }
    },
  }),
);

app.use(express.json({ limit: "50mb" }));

app.use((req, res, next) => {
  const start = Date.now();
  res.on("finish", () => {
    if (req.path === "/api/agent/commands/pending") return;
    log(`[req] ${req.method} ${req.originalUrl} → ${res.statusCode} ${Date.now() - start}ms`);
  });
  next();
});

function restError(res: express.Response, status: number, message: string): void {
  res.status(status).json({ status, err: message });
}

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", frames: listAllFrames().length, pluginConnected: pluginConnected() });
});

app.get("/api/agent/commands/pending", async (req, res) => {
  markPluginSeen();
  windowRegistry.touch(widQuery.parse(req.query.wid));
  windowRegistry.prune();
  const deadline = Date.now() + LONG_POLL_MS;
  for (;;) {
    sweepStale();
    const next = [...commands.values()].find((command) => command.status === "pending");
    if (next) {
      next.status = "delivered";
      windowRegistry.deliveredTo(next.id, widQuery.parse(req.query.wid));
      res.json({ command: next });
      return;
    }
    if (Date.now() >= deadline) {
      res.json({ command: null });
      return;
    }
    markPluginSeen();
    await sleep(200);
  }
});

app.post("/api/agent/run", async (req, res) => {
  const parsed = agentRunSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    restError(res, 400, "type is required");
    return;
  }
  const body = parsed.data;
  try {
    const result = await runCommand(
      body.type,
      body.params,
      body.timeoutMs === undefined ? 25_000 : Math.max(1_000, Math.min(body.timeoutMs, 120_000)),
    );
    res.json({ result });
  } catch (error) {
    if (error instanceof BridgeError) {
      restError(res, error.status, error.message);
      return;
    }
    restError(res, 500, errorMessage(error));
  }
});

app.post("/api/agent/selections", async (_req, res) => {
  try {
    res.json(await collectSelections());
  } catch (error) {
    restError(res, error instanceof BridgeError ? error.status : 500, errorMessage(error));
  }
});

app.post("/api/agent/commands/:id/result", (req, res) => {
  const parsed = commandResultSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "invalid result payload" });
    return;
  }
  const body = parsed.data;
  const command = commands.get(req.params.id);
  if (!command) {
    res.status(404).json({ error: "unknown command" });
    return;
  }
  windowRegistry.heardResult(req.params.id);
  if (body.error) {
    command.status = "error";
    command.error = String(body.error);
    log(`[bridge] command failed: ${command.type} — ${command.error}`);
  } else if (body.payload === undefined || body.payload === null) {
    command.status = "error";
    command.error =
      "the plugin that answered returned an empty result — a stale Figma Agent plugin window " +
      "is likely intercepting commands. Reload the plugin (Plugins → Figma Agent) in every open " +
      "Figma window, then try again.";
    log(`[bridge] command ${command.type} (${command.id}) ack'd with an empty result — stale plugin window?`);
  } else {
    command.status = "success";
    command.result = body.payload;
    persistResult(command, command.result);
    log(`[bridge] command done: ${command.type} (${command.id})`);
  }
  res.json({ status: "ok" });
});

app.post("/api/design-tree", (req, res) => {
  const parsed = designTreeSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "no frames in payload" });
    return;
  }
  const keys = new Set<string>();
  const saved = parsed.data.map((frame) => {
    const result = saveFrame(frame, { skipUnresolvedRefresh: true });
    keys.add(frame.fileKey ?? "default");
    return result;
  });
  for (const key of keys) refreshUnresolvedReport(key);
  log(`[bridge] stored ${saved.length} frame(s): ${saved.map((row) => row.name).join(", ")}`);
  res.json({ status: "success", saved });
});

app.post("/api/page-index", (req, res) => {
  const parsed = pageIndexSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "payload must be {fileKey, pages: […]}" });
    return;
  }
  const body = parsed.data;
  savePageIndex(body);
  const count = body.pages.reduce((total, page) => total + page.children.length, 0);
  log(`[bridge] page index for ${body.fileKey}: ${body.pages.length} page(s), ${count} frame(s)`);
  res.json({ status: "success" });
});

app.post("/api/rename/selected", async (_req, res) => {
  try {
    const { status, body } = await renameSelectionOneClick();
    res.status(status).json(body);
  } catch (error) {
    res.status(500).json({ error: errorMessage(error) });
  }
});

app.get("/api/page-index", (_req, res) => {
  const idx = latestPageIndex();
  if (!idx) {
    res.status(404).json({ error: "no page index received yet" });
    return;
  }
  res.json(idx);
});

app.get("/v1/me", (_req, res) => {
  res.json({
    id: "figma-agent-local",
    handle: "figma-agent",
    img_url: "",
    email: "local@figma-agent",
  });
});

app.get("/v1/files/:key", async (req, res) => {
  const key = req.params.key;
  try {
    const parsedDepth = depthQuery.safeParse(req.query.depth);
    if (!parsedDepth.success) {
      restError(res, 400, "depth must be a non-negative number");
      return;
    }
    const parsedFresh = singleQuery.safeParse(req.query.fresh);
    if (parsedFresh.success && parsedFresh.data === "1") {
      await freshPull(key);
    }
    const pages = getPages(key);
    if (!pages) {
      restError(
        res,
        404,
        `file ${key} not found. No pages are stored. Open the Figma Agent plugin and pull with ?fresh=1 first.`,
      );
      return;
    }
    const parsedIds = optionalIdsQuery.safeParse(req.query.ids);
    const ids = parsedIds.success ? parsedIds.data : undefined;
    const frames = listFramesForFile(key, ids);
    res.json(buildFileEnvelope(pages, frames, { ids, depth: parsedDepth.data }));
  } catch (error) {
    if (error instanceof BridgeError) {
      restError(res, error.status, error.message);
      return;
    }
    restError(res, 500, errorMessage(error));
  }
});

app.get("/v1/files/:key/nodes", async (req, res) => {
  const key = req.params.key;
  const parsedIds = requiredIdsQuery.safeParse(req.query.ids);
  if (!parsedIds.success) {
    restError(res, 400, "ids query parameter required (comma-separated Figma node ids)");
    return;
  }
  const parsedDepth = depthQuery.safeParse(req.query.depth);
  if (!parsedDepth.success) {
    restError(res, 400, "depth must be a non-negative number");
    return;
  }
  try {
    const frames = await resolveFramesForIds(key, parsedIds.data);
    const pages = getPages(key);
    res.json(
      buildNodesResponse(frames, { depth: parsedDepth.data }, pages ? { fileKey: pages.fileKey } : undefined),
    );
  } catch (error) {
    if (error instanceof BridgeError) {
      restError(res, error.status, error.message);
      return;
    }
    restError(res, 500, errorMessage(error));
  }
});

app.get("/v1/images/:key", async (req, res) => {
  const key = req.params.key;
  const parsedIds = requiredIdsQuery.safeParse(req.query.ids);
  if (!parsedIds.success) {
    restError(res, 400, "ids query parameter required");
    return;
  }
  const parsedFormat = singleQuery.safeParse(req.query.format);
  const format = (parsedFormat.success && parsedFormat.data ? parsedFormat.data : "png").toLowerCase();
  if (!CONTENT_TYPES[format]) {
    restError(res, 400, `format must be one of ${Object.keys(CONTENT_TYPES).join(", ")}`);
    return;
  }
  const parsedScale = scaleQuery.safeParse(req.query.scale);
  if (!parsedScale.success) {
    restError(res, 400, "scale must be a positive number");
    return;
  }
  try {
    const images = await exportImagesForKey(key, parsedIds.data, format, parsedScale.data ?? 2);
    res.json({ images, err: null });
  } catch (error) {
    if (error instanceof BridgeError) {
      restError(res, error.status, error.message);
      return;
    }
    restError(res, 500, errorMessage(error));
  }
});

app.get("/assets/:key/:file", (req, res) => {
  const file = path.basename(req.params.file);
  const full = path.join(storeDir(req.params.key), "assets", file);
  if (!fs.existsSync(full)) {
    restError(res, 404, "asset not found");
    return;
  }
  const ext = file.split(".").pop() ?? "";
  res.type(CONTENT_TYPES[ext] ?? "application/octet-stream").send(fs.readFileSync(full));
});

app.get("/v1/files/:key/components", (req, res) => {
  const frames = listFramesForFile(req.params.key);
  const merged: Record<string, unknown> = {};
  for (const frame of frames) Object.assign(merged, frame.components ?? {});
  res.json({ meta: { components: Object.values(merged) }, status: 200, error: false });
});

app.get("/v1/files/:key/styles", (req, res) => {
  const frames = listFramesForFile(req.params.key);
  const merged: Record<string, unknown> = {};
  for (const frame of frames) Object.assign(merged, frame.styles ?? {});
  res.json({ meta: { styles: Object.values(merged) }, status: 200, error: false });
});

export function startHttpListener(): void {
  const srv = app.listen(PORT, HOST, () => {
    setHttpPortOwned(true);
    log(`Figma Agent bridge listening on http://${HOST}:${PORT} (store: ${STORE_DIR})`);
  });
  srv.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE") {
      setHttpPortOwned(false);
      log(
        `[bridge] port ${PORT} is owned by another bridge. Following it: REST/MCP serve ` +
          `from the shared store, live plugin commands are delegated to the owner. ` +
          `Retrying every 30s to take over if it exits.`,
      );
      setTimeout(startHttpListener, 30_000);
    } else {
      log(`[bridge] HTTP server error: ${error.code ?? "unknown"}: ${error.message}`);
    }
  });
  server = srv;
}
