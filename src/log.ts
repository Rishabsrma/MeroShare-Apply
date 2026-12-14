import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
const LOG_FILE = fileURLToPath(new URL("../meroshare.log", import.meta.url));

function stamp(): string {
  return new Date().toLocaleString("en-GB", { timeZone: "Asia/Kathmandu", hour12: false });
}

export function log(message: string): void {
  const line = `[${stamp()}] ${message}`;
  console.log(line);
  try {
    appendFileSync(LOG_FILE, line + "\n");
  } catch {}
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
