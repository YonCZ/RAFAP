import { z } from "zod";
import {
  BASE,
  BridgeError,
  PORT,
  errorMessage,
  isRecord,
  log,
  sleep,
} from "./config.js";
import {
  framePayloadSchema,
  pageIndexSchema,
  parseFrameList,
  refreshUnresolvedReport,
  saveFrame,
  savePageIndex,
} from "./store.js";
import { mergeSelectionLists } from "../lib/selection-merge.js";
import type { StoredFrame } from "../lib/stitch.js";
import { WindowRegistry } from "../lib/window-registry.js";

export const commandTypeSchema = z.enum(["page-index", "frame", "selection", "export", "rename"]);
export type CommandType = z.infer<typeof commandTypeSchema>;

export interface AgentCommand {
  id: string;
  type: CommandType;
  params: Record<string, unknown>;
  status: "pending" | "delivered" | "success" | "error" | "timeout";
  result?: unknown;
  error?: string;
  createdAt: number;
}

export interface SelectionBundle {
  frames: StoredFrame[];
  windows: number;
  unheardCount?: number;
}

export const commands = new Map<string, AgentCommand>();
export const windowRegistry = new WindowRegistry();

let cmdCounter = 0;
let lastPluginSeen = 0;
let httpPortOwned = false;

const COMMAND_TIMEOUT_MS = 20_000;
const COMMAND_RETENTION_MS = 10 * 60_000;
const COMMAND_MAX_ENTRIES = 500;

export function isHttpPortOwned(): boolean {
  return httpPortOwned;
}

export function setHttpPortOwned(value: boolean): void {
  httpPortOwned = value;
}

export function markPluginSeen(): void {
  lastPluginSeen = Date.now();
}

export function pluginConnected(): boolean {
  return Date.now() - lastPluginSeen < 5000;
}

export function sweepStale(): void {
  const now = Date.now();
  for (const [id, command] of commands) {
    if (command.status === "pending" || command.status === "delivered") {
      if (now - command.createdAt > COMMAND_TIMEOUT_MS) {
        command.status = "timeout";
        command.error =
          "plugin did not respond in time. Is the Figma Agent panel open and the Figma window visible? A minimized or backgrounded window throttles the plugin.";
      }
      continue;
    }
    if (now - command.createdAt > COMMAND_RETENTION_MS) commands.delete(id);
  }
  if (commands.size <= COMMAND_MAX_ENTRIES) return;
  const terminal = [...commands.values()]
    .filter((command) => command.status !== "pending" && command.status !== "delivered")
    .sort((a, b) => a.createdAt - b.createdAt);
  for (const command of terminal) {
    if (commands.size <= COMMAND_MAX_ENTRIES) break;
    commands.delete(command.id);
  }
}

export function createCommand(
  type: string,
  params: Record<string, unknown>,
): AgentCommand | null {
  const parsedType = commandTypeSchema.safeParse(type);
  if (!parsedType.success) return null;
  if (parsedType.data === "frame" && !params.id) return null;
  if (parsedType.data === "export" && !Array.isArray(params.ids)) return null;
  if (parsedType.data === "rename" && !Array.isArray(params.renames)) return null;
  const id = `cmd_${Date.now()}_${++cmdCounter}`;
  const command: AgentCommand = {
    id,
    type: parsedType.data,
    params,
    status: "pending",
    createdAt: Date.now(),
  };
  commands.set(id, command);
  log(`[bridge] command queued: ${type}${params.id ? ` ${String(params.id)}` : ""} (${id})`);
  return command;
}

export function persistResult(command: AgentCommand, payload: unknown): void {
  if (command.type === "page-index") {
    const parsed = pageIndexSchema.safeParse(payload);
    if (parsed.success) savePageIndex(parsed.data);
    return;
  }
  if (command.type === "export") return;
  if (command.type === "rename") return;
  const keys = new Set<string>();
  for (const frame of parseFrameList(payload)) {
    saveFrame(frame, { skipUnresolvedRefresh: true });
    keys.add(frame.fileKey ?? "default");
  }
  for (const key of keys) refreshUnresolvedReport(key);
}

function remoteMessage(data: unknown): string | undefined {
  if (!isRecord(data)) return undefined;
  if (typeof data.err === "string") return data.err;
  if (typeof data.error === "string") return data.error;
  return undefined;
}

export async function runCommand(
  type: string,
  params: Record<string, unknown>,
  timeoutMs = 25_000,
): Promise<unknown> {
  if (!httpPortOwned) {
    let res: Response;
    try {
      res = await fetch(`${BASE}/api/agent/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type, params, timeoutMs }),
        signal: AbortSignal.timeout(timeoutMs + 10_000),
      });
    } catch (error) {
      throw new BridgeError(
        502,
        `the bridge owning port ${PORT} is unreachable (${errorMessage(error)}). Is it still running?`,
      );
    }
    const data: unknown = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 404) {
        throw new BridgeError(
          502,
          `the process on port ${PORT} is not a RAFAP bridge (404 on /api/agent/run)`,
        );
      }
      throw new BridgeError(
        res.status,
        remoteMessage(data) ?? "the port-owning bridge rejected the command",
      );
    }
    return isRecord(data) ? data.result : undefined;
  }
  if (!pluginConnected()) {
    throw new BridgeError(503, "plugin not connected. Open the Figma Agent plugin in Figma.");
  }
  const command = createCommand(type, params);
  if (!command) throw new BridgeError(400, `invalid command: ${type}`);
  const start = Date.now();
  for (;;) {
    const current = commands.get(command.id);
    if (!current) throw new BridgeError(500, `command lost: ${command.id}`);
    if (current.status === "success") return current.result;
    if (current.status === "error" || current.status === "timeout") {
      throw new BridgeError(502, `plugin command failed: ${current.error}`);
    }
    if (Date.now() - start > timeoutMs) {
      current.status = "timeout";
      current.error =
        "plugin did not respond in time. Is the Figma Agent panel open and the Figma window visible? " +
        "A minimized or backgrounded window throttles the plugin.";
      throw new BridgeError(504, `command timed out: ${current.error}`);
    }
    await sleep(150);
  }
}

export async function collectSelections(): Promise<SelectionBundle> {
  const windows = Math.max(1, windowRegistry.activeCount());
  if (windows <= 1) {
    const picked = await runCommand("selection", {});
    return { frames: parseFrameList(picked), windows: 1 };
  }
  const deadline = Date.now() + 30_000;
  const maxShots = 12;
  const lists: unknown[][] = [];
  let shots = 0;
  while (shots < maxShots) {
    const remaining = deadline - Date.now();
    if (remaining <= 2_000) break;
    if (windowRegistry.unheard().length === 0) break;
    const volley = Math.min(3, maxShots - shots);
    const per = Math.max(5_000, Math.min(20_000, remaining));
    const settled = await Promise.allSettled(
      Array.from({ length: volley }, () => runCommand("selection", {}, per)),
    );
    shots += volley;
    for (const result of settled) {
      if (result.status === "fulfilled" && Array.isArray(result.value)) lists.push(result.value);
    }
  }
  const unheardCount = windowRegistry.unheard().length;
  const frames = mergeSelectionLists<StoredFrame>(lists);
  log(
    `[bridge] selection fan-out: ${windows} window(s), ${shots} shots, ${frames.length} unique frame(s), ${unheardCount} unheard`,
  );
  return { frames, windows, ...(unheardCount ? { unheardCount } : {}) };
}

const selectionResponseSchema = z
  .object({
    frames: z.array(framePayloadSchema),
    windows: z.number(),
    unheardCount: z.number().optional(),
  })
  .passthrough();

export async function gatherSelection(): Promise<SelectionBundle> {
  if (!httpPortOwned) {
    try {
      const res = await fetch(`${BASE}/api/agent/selections`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        signal: AbortSignal.timeout(45_000),
      });
      if (res.ok) {
        const parsed = selectionResponseSchema.safeParse(await res.json());
        if (parsed.success) {
          const { frames, windows, unheardCount } = parsed.data;
          return { frames, windows, ...(unheardCount ? { unheardCount } : {}) };
        }
      }
    } catch {}
  }
  return collectSelections();
}
