import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { errorMessage } from "./config.js";
import {
  getPages,
  listAllFrames,
  listFramesForFile,
  refreshUnresolvedReport,
  saveFrame,
} from "./store.js";
import { gatherSelection, isHttpPortOwned, pluginConnected } from "./queue.js";
import {
  CONTENT_TYPES,
  defaultFileKey,
  exportImagesForKey,
  resolveFramesForIds,
} from "./queries.js";
import { buildFlexLayout } from "../lib/flex-layout.js";
import { formatSelectionOptions, selectionFileCount } from "../lib/selection-merge.js";
import { buildOutline } from "../lib/outline.js";
import { searchNodes } from "../lib/search.js";
import { buildNodesResponse, type StoredFrame } from "../lib/stitch.js";

const optionalString = z.preprocess((value) => {
  if (value === undefined || value === null) return undefined;
  return String(value);
}, z.string().optional());

const optionalIdList = z.preprocess((value) => {
  if (value === undefined || value === null) return undefined;
  return Array.isArray(value) ? value.map(String) : [];
}, z.array(z.string()).optional());

const requiredIdList = z.preprocess(
  (value) => (Array.isArray(value) ? value.map(String) : []),
  z.array(z.string()),
);

const optionalNumber = z.coerce.number().finite().optional();

const formatArg = z.preprocess(
  (value) => (value === undefined || value === null ? "png" : String(value).toLowerCase()),
  z.string(),
);

const prepareBuildArgs = z
  .object({ frameIds: optionalIdList, fileKey: optionalString })
  .passthrough();

const getNodesArgs = z
  .object({ fileKey: optionalString, ids: requiredIdList, depth: optionalNumber })
  .passthrough();

const getImagesArgs = z
  .object({
    fileKey: optionalString,
    ids: requiredIdList,
    format: formatArg,
    scale: optionalNumber,
  })
  .passthrough();

const fileArgs = z.object({ fileKey: optionalString }).passthrough();

const searchArgs = z
  .object({
    fileKey: optionalString,
    query: optionalString,
    type: optionalString,
    limit: optionalNumber,
  })
  .passthrough();

const frameDigestArgs = z
  .object({ fileKey: optionalString, frameIds: optionalIdList, maxNodes: optionalNumber })
  .passthrough();

function parseToolArgs<T extends z.ZodTypeAny>(
  schema: T,
  raw: Record<string, unknown> | undefined,
): { ok: true; value: z.infer<T> } | { ok: false; message: string } {
  const parsed = schema.safeParse(raw ?? {});
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues.map((issue) => issue.message).join("; ") };
  }
  return { ok: true, value: parsed.data };
}

function errorContent(text: string) {
  return { content: [{ type: "text" as const, text }], isError: true };
}

function textContent(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

export const mcpServer = new Server(
  { name: "figma-agent-bridge", version: "4.0.3" },
  { capabilities: { tools: {} } },
);

mcpServer.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "list_figma_frames",
      description: "All frames stored from the Figma plugin so far (id, name, file key, when).",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "prepare_build",
      description:
        "The build kit for what you are about to implement — call this FIRST when the user says 'build this, I selected it in Figma'. One response, two sections per frame: the outline (structure + ALL text content) and the flexbox translation of the auto-layout (layout intent: fixed → px, hug → fit-content, fill → flex-grow/align-self:stretch). Scope defaults to the current Figma selection (live-pulled and stored); pass frameIds to target stored frames instead. Then: get_nodes on specific ids for fills/effects/radii, get_images for assets.",
      inputSchema: {
        type: "object",
        properties: {
          frameIds: {
            type: "array",
            items: { type: "string" },
            description: "Figma frame ids — defaults to the current Figma selection",
          },
          fileKey: {
            type: "string",
            description: "File key (defaults to the selection's / most recently pulled file)",
          },
        },
      },
    },
    {
      name: "get_nodes",
      description:
        "GET /v1/files/:key/nodes?ids= — REST-shaped subtrees by node id, nested under nodes[id].document. Unstored ids are live-pulled from the plugin when connected. Defaults to the most recently pulled file. Prefer prepare_build / get_outline for structural understanding (a compact digest of the whole tree) — get_nodes returns full REST payloads that can be very large. Caution: depth prunes children — a frame that looks empty at low depth may just be pruned; use get_outline when you need the whole picture.",
      inputSchema: {
        type: "object",
        properties: {
          fileKey: {
            type: "string",
            description: "File key (defaults to the most recently pulled file)",
          },
          ids: {
            type: "array",
            items: { type: "string" },
            description: "Figma node ids, e.g. ['247:448']",
          },
          depth: {
            type: "number",
            description: "Prune each subtree below this depth (counts from the node) — children below it are omitted",
          },
        },
        required: ["ids"],
      },
    },
    {
      name: "get_images",
      description:
        "GET /v1/images/:key — render nodes to images (PNG/JPG/SVG/PDF; SVG and PDF supersede REST here) and return {images: {id: url|null}, err: null}. URLs are served by the local bridge and never expire. Cached renders return instantly.",
      inputSchema: {
        type: "object",
        properties: {
          fileKey: {
            type: "string",
            description: "File key (defaults to the most recently pulled file)",
          },
          ids: {
            type: "array",
            items: { type: "string" },
            description: "Figma node ids to render",
          },
          format: {
            type: "string",
            enum: ["png", "jpg", "svg", "pdf"],
            description: "Defaults to png",
          },
          scale: { type: "number", description: "Raster scale factor, defaults to 2" },
        },
        required: ["ids"],
      },
    },
    {
      name: "get_metadata",
      description:
        "The file's design tokens: the REST-shaped maps of local components, component sets, and paint/text styles (keyed by node id, exactly as in GET /v1/files). Defaults to the most recently pulled file.",
      inputSchema: {
        type: "object",
        properties: {
          fileKey: {
            type: "string",
            description: "File key (defaults to the most recently pulled file)",
          },
        },
      },
    },
    {
      name: "get_selection",
      description:
        "Whatever is selected in Figma right now, as a REST-shaped nodes response (the differentiator — 'grab what I selected'). Selected subtrees are also stored, so follow-up get_nodes sees them. Requires the plugin open in Figma. When several Figma windows run the plugin at once, selections from every window are collected — if they span multiple files, labeled options are returned instead: ask the user which one to build (never guess), then re-run with explicit frameIds.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "search_nodes",
      description:
        "Search the stored design by node name, TEXT content, and/or node type (REST has no equivalent). Returns matching node ids with their frame and a text preview — feed the ids to get_nodes/get_images.",
      inputSchema: {
        type: "object",
        properties: {
          fileKey: {
            type: "string",
            description: "File key (defaults to the most recently pulled file)",
          },
          query: {
            type: "string",
            description: "Case-insensitive substring matched against node names and text content",
          },
          type: { type: "string", description: "Node type filter, e.g. 'TEXT', 'INSTANCE', 'frame'" },
          limit: { type: "number", description: "Match cap (default 50)" },
        },
      },
    },
    {
      name: "get_outline",
      description:
        "Compact whole-tree digest of frames — one indented line per node with id, name, type, size, child count, auto-layout summary (direction/gap/padding), and the FULL text content of TEXT nodes. No paints/fills/effects JSON, no depth pruning: this is the tool for UNDERSTANDING a design (structure + intent) before building or reviewing it, at a fraction of get_nodes token cost. Unstored frame ids are live-pulled from the plugin when connected. Follow up with get_nodes/get_images on specific ids for implementation detail.",
      inputSchema: {
        type: "object",
        properties: {
          fileKey: {
            type: "string",
            description: "File key (defaults to the most recently pulled file)",
          },
          frameIds: {
            type: "array",
            items: { type: "string" },
            description: "Figma frame ids — defaults to all stored frames of the file",
          },
          maxNodes: {
            type: "number",
            description: "Per-frame node cap before the outline truncates (default 400)",
          },
        },
      },
    },
    {
      name: "get_flex_layout",
      description:
        "CSS flexbox translation of the design's auto-layout — the layout INTENT, not bounding boxes. Per node: display/flex-direction/gap/padding/justify-content/align-items declarations, plus each child's sizing semantics (fixed → px, hug → fit-content, fill → flex-grow on the main axis / align-self:stretch on the cross axis, layoutGrow → flex-grow). Build layout CSS from this so it inherits the design's intent — pixel dimensions describe the result, not the rule. Scope: frameIds or all stored frames of the file (defaults to the most recently pulled file).",
      inputSchema: {
        type: "object",
        properties: {
          fileKey: {
            type: "string",
            description: "File key (defaults to the most recently pulled file)",
          },
          frameIds: {
            type: "array",
            items: { type: "string" },
            description: "Figma frame ids — defaults to all stored frames of the file",
          },
          maxNodes: {
            type: "number",
            description: "Per-frame node cap before the flex digest truncates (default 400)",
          },
        },
      },
    },
  ],
}));

async function resolveToolFrames(args: {
  frameIds?: string[];
  fileKey?: string;
}): Promise<{ frames: StoredFrame[]; key: string; error?: string; note?: string }> {
  const frameIds = args.frameIds ?? [];
  if (frameIds.length) {
    const key = String(args.fileKey ?? defaultFileKey() ?? "");
    try {
      return { frames: await resolveFramesForIds(key, frameIds), key };
    } catch (error) {
      return { frames: [], key, error: errorMessage(error) };
    }
  }
  if (!pluginConnected() && isHttpPortOwned()) {
    return {
      frames: [],
      key: "",
      error:
        "the Figma plugin is not connected — open the Figma Agent panel in Figma, or pass frameIds.",
    };
  }
  const { frames, unheardCount } = await gatherSelection();
  if (!frames.length) {
    return { frames: [], key: "", error: "nothing is selected in Figma — select frames, or pass frameIds." };
  }
  const savedKeys = new Set<string>();
  for (const frame of frames) {
    saveFrame(frame, { skipUnresolvedRefresh: true });
    savedKeys.add(frame.fileKey ?? "default");
  }
  for (const key of savedKeys) refreshUnresolvedReport(key);
  if (selectionFileCount(frames) > 1) {
    return {
      frames: [],
      key: "",
      error:
        `selections arrived from more than one Figma file (multiple plugin windows are open). ` +
        `Ask the user which one to build, then pass its frameIds (+ fileKey):\n` +
        formatSelectionOptions(frames),
    };
  }
  if (unheardCount) {
    return {
      frames,
      key: String(args.fileKey ?? frames[0]?.fileKey ?? defaultFileKey() ?? ""),
      note:
        `${unheardCount} other open Figma window(s) did not respond — if this is not the frame ` +
        `the user meant, bring that window to the front (or build by naming the frame) and try again.`,
    };
  }
  return {
    frames,
    key: String(args.fileKey ?? frames[0]?.fileKey ?? defaultFileKey() ?? ""),
  };
}

mcpServer.setRequestHandler(CallToolRequestSchema, async (request) => {
  if (request.params.name === "list_figma_frames") {
    return textContent(JSON.stringify(listAllFrames(), null, 2));
  }
  if (request.params.name === "prepare_build") {
    const args = parseToolArgs(prepareBuildArgs, request.params.arguments);
    if (!args.ok) return errorContent(`Error: invalid arguments (${args.message})`);
    try {
      const { frames, key, error, note } = await resolveToolFrames(args.value);
      if (error) {
        return errorContent(`Error: ${error}`);
      }
      const outline = buildOutline(frames, {});
      const flex = buildFlexLayout(frames, {});
      return textContent(
        `fileKey: ${key} · ${frames.length} frame(s) · BUILD KIT — structure + text + layout intent\n\n` +
          `=== OUTLINE — structure & text ===\n\n${outline}\n\n` +
          `=== FLEX LAYOUT — intent as CSS ===\n\n${flex}\n\n` +
          `Next: get_nodes on ids for fills/effects/radii/fonts, get_images for assets.` +
          (note ? `\n\nNote: ${note}` : ""),
      );
    } catch (error) {
      return errorContent(`Error: ${errorMessage(error)}`);
    }
  }
  if (request.params.name === "get_nodes") {
    const args = parseToolArgs(getNodesArgs, request.params.arguments);
    if (!args.ok) return errorContent(`Error: invalid arguments (${args.message})`);
    if (!args.value.ids.length) {
      return errorContent("Error: ids is required (array of Figma node ids)");
    }
    const key = String(args.value.fileKey ?? defaultFileKey() ?? "");
    const depth = args.value.depth;
    try {
      const frames = await resolveFramesForIds(key, args.value.ids);
      const pages = getPages(key);
      return textContent(
        JSON.stringify(
          buildNodesResponse(frames, { depth }, pages ? { fileKey: pages.fileKey } : undefined),
        ),
      );
    } catch (error) {
      return errorContent(`Error: ${errorMessage(error)}`);
    }
  }
  if (request.params.name === "get_images") {
    const args = parseToolArgs(getImagesArgs, request.params.arguments);
    if (!args.ok) return errorContent(`Error: invalid arguments (${args.message})`);
    if (!args.value.ids.length) {
      return errorContent("Error: ids is required (array of Figma node ids)");
    }
    const format = args.value.format;
    if (!CONTENT_TYPES[format]) {
      return errorContent(`Error: format must be one of ${Object.keys(CONTENT_TYPES).join(", ")}`);
    }
    const key = String(args.value.fileKey ?? defaultFileKey() ?? "");
    const images = await exportImagesForKey(key, args.value.ids, format, args.value.scale ?? 2);
    return textContent(JSON.stringify({ images, err: null }));
  }
  if (request.params.name === "get_metadata") {
    const args = parseToolArgs(fileArgs, request.params.arguments);
    if (!args.ok) return errorContent(`Error: invalid arguments (${args.message})`);
    const key = String(args.value.fileKey ?? defaultFileKey() ?? "");
    const frames = listFramesForFile(key);
    if (!frames.length) {
      return errorContent(
        `no stored frames for ${key || "(no file)"} — select the frames in Figma and call prepare_build (or pass frameIds)`,
      );
    }
    const components: Record<string, unknown> = {};
    const componentSets: Record<string, unknown> = {};
    const styles: Record<string, unknown> = {};
    for (const frame of frames) {
      Object.assign(components, frame.components ?? {});
      Object.assign(componentSets, frame.componentSets ?? {});
      Object.assign(styles, frame.styles ?? {});
    }
    return textContent(JSON.stringify({ components, componentSets, styles }));
  }
  if (request.params.name === "get_selection") {
    if (!pluginConnected() && isHttpPortOwned()) {
      return errorContent(
        "Error: the Figma plugin is not connected — open the Figma Agent panel in Figma.",
      );
    }
    try {
      const { frames, windows, unheardCount } = await gatherSelection();
      if (!frames.length) {
        return errorContent("Error: nothing is selected in Figma.");
      }
      const savedKeys = new Set<string>();
      for (const frame of frames) {
        saveFrame(frame, { skipUnresolvedRefresh: true });
        savedKeys.add(frame.fileKey ?? "default");
      }
      for (const savedKey of savedKeys) refreshUnresolvedReport(savedKey);
      if (selectionFileCount(frames) > 1) {
        return errorContent(
          `${windows} Figma window(s) answered — selections span multiple files. ` +
            `Ask the user which one to build, then pass its frameIds (+ fileKey):\n` +
            formatSelectionOptions(frames),
        );
      }
      const caveat = unheardCount
        ? `Note: ${unheardCount} other open Figma window(s) did not respond — if this is not the selection the user meant, bring that window to the front (or select by naming the frame).\n`
        : "";
      return textContent(
        caveat +
          JSON.stringify(
            buildNodesResponse(frames, {}, { fileKey: frames[0]?.fileKey ?? "selection" }),
          ),
      );
    } catch (error) {
      return errorContent(`Error: ${errorMessage(error)}`);
    }
  }
  if (request.params.name === "search_nodes") {
    const args = parseToolArgs(searchArgs, request.params.arguments);
    if (!args.ok) return errorContent(`Error: invalid arguments (${args.message})`);
    const key = String(args.value.fileKey ?? defaultFileKey() ?? "");
    const frames = listFramesForFile(key);
    if (!frames.length) {
      return errorContent(
        `no stored frames for ${key || "(no file)"} — select the frames in Figma and call prepare_build (or pass frameIds)`,
      );
    }
    try {
      const hits = searchNodes(frames, {
        query: args.value.query,
        type: args.value.type,
        limit: args.value.limit,
      });
      return textContent(JSON.stringify({ fileKey: key, count: hits.length, nodes: hits }));
    } catch (error) {
      return errorContent(`Error: ${errorMessage(error)}`);
    }
  }
  if (request.params.name === "get_outline") {
    const args = parseToolArgs(frameDigestArgs, request.params.arguments);
    if (!args.ok) return errorContent(`Error: invalid arguments (${args.message})`);
    const key = String(args.value.fileKey ?? defaultFileKey() ?? "");
    const frameIds = args.value.frameIds ?? [];
    try {
      const frames = frameIds.length
        ? await resolveFramesForIds(key, frameIds)
        : listFramesForFile(key);
      if (!frames.length) {
        return errorContent(
          `no stored frames for ${key || "(no file)"} — select the frames in Figma and call prepare_build (or pass frameIds)`,
        );
      }
      const outline = buildOutline(frames, { maxNodes: args.value.maxNodes });
      return textContent(`fileKey: ${key} · ${frames.length} frame(s)\n\n${outline}`);
    } catch (error) {
      return errorContent(`Error: ${errorMessage(error)}`);
    }
  }
  if (request.params.name === "get_flex_layout") {
    const args = parseToolArgs(frameDigestArgs, request.params.arguments);
    if (!args.ok) return errorContent(`Error: invalid arguments (${args.message})`);
    const key = String(args.value.fileKey ?? defaultFileKey() ?? "");
    const frameIds = args.value.frameIds ?? [];
    try {
      const frames = frameIds.length
        ? await resolveFramesForIds(key, frameIds)
        : listFramesForFile(key);
      if (!frames.length) {
        return errorContent(
          `no stored frames for ${key || "(no file)"} — select the frames in Figma and call prepare_build (or pass frameIds)`,
        );
      }
      const digest = buildFlexLayout(frames, { maxNodes: args.value.maxNodes });
      return textContent(`fileKey: ${key} · ${frames.length} frame(s)\n\n${digest}`);
    } catch (error) {
      return errorContent(`Error: ${errorMessage(error)}`);
    }
  }
  throw new Error("Tool not found");
});

export function startMcpServer(): void {
  const transport = new StdioServerTransport();
  mcpServer.connect(transport).catch((error: unknown) => console.error("[mcp]", error));
}
