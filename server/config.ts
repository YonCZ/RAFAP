import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const envSchema = z.object({
  BRIDGE_HOST: z.string().default("127.0.0.1"),
  BRIDGE_PORT: z.coerce.number().int().min(0).max(65535).default(3002),
  RAFAP_STORE_DIR: z.string().optional(),
  FIGMA_TOKEN: z.string().optional(),
});

const env = envSchema.parse(process.env);

export const HOST = env.BRIDGE_HOST;
export const PORT = env.BRIDGE_PORT;
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const STORE_DIR = env.RAFAP_STORE_DIR ?? path.join(ROOT, "store");
export const LIBRARIES_DIR = path.join(STORE_DIR, "libraries");
export const BASE = `http://127.0.0.1:${PORT}`;
export const VISION_LOG = path.join(STORE_DIR, "logs", "vision-rename.jsonl");
export const FIGMA_TOKEN = env.FIGMA_TOKEN;

export const log = (...args: unknown[]): void => console.error(...args);

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export class BridgeError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
