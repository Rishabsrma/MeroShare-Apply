import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig } from "./config.ts";
import { ROOT, errorText, log } from "./log.ts";
import { applyAll, checkAll, selectAccounts } from "./runner.ts";

const PORT = Number(process.env.PORT) || 3000;
const HOST = "127.0.0.1";
const allowedHosts = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);

let applying = false;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

function startStream(res: ServerResponse): (event: object) => void {
  res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" });
  return (event) => res.write(JSON.stringify(event) + "\n");
}

async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64_000) throw new Error("Request body too large.");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

function isTrusted(req: IncomingMessage): boolean {
  if (!allowedHosts.has(req.headers.host ?? "")) return false;
  if (req.method === "GET") return true;
  if (!req.headers["content-type"]?.startsWith("application/json")) return false;
  try {
    return allowedHosts.has(new URL(req.headers.origin ?? "").host);
  } catch {
    return false;
  }
}

function accountNames(body: any): string[] | undefined {
  return Array.isArray(body.accounts) ? body.accounts.map(String) : undefined;
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!isTrusted(req)) return sendJson(res, 403, { error: "Forbidden" });

  const { pathname } = new URL(req.url ?? "/", `http://${req.headers.host}`);
  const route = `${req.method} ${pathname}`;

  if (route === "GET /") {
    const html = await readFile(join(ROOT, "public", "index.html"));
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(html);
    return;
  }

  if (route === "GET /api/accounts") {
    const config = loadConfig();
    return sendJson(res, 200, {
      accounts: config.accounts.map((a) => ({ name: a.name, enabled: a.enabled })),
    });
  }

  if (route === "POST /api/check") {
    const body = await readJson(req);
    const config = loadConfig();
    const accounts = selectAccounts(config, accountNames(body));
    const emit = startStream(res);
    await checkAll(config, accounts, {
      onStart: (account) => emit({ type: "start", account }),
      onDone: (result) => emit({ type: "result", result }),
    });
    emit({ type: "done" });
    res.end();
    return;
  }

  if (route === "POST /api/apply") {
    if (applying) return sendJson(res, 409, { error: "An apply is already running." });
    applying = true;
    try {
      const body = await readJson(req);
      const issueIds = Array.isArray(body.issueIds) ? body.issueIds.map(Number) : undefined;
      if (issueIds && !issueIds.length) return sendJson(res, 400, { error: "No issues selected." });
      const config = loadConfig();
      const accounts = selectAccounts(config, accountNames(body));
      const emit = startStream(res);
      const { summary } = await applyAll(
        config,
        accounts,
        { dryRun: body.dryRun === true, issueIds },
        {
          onStart: (account) => emit({ type: "start", account }),
          onDone: (result) => emit({ type: "result", result }),
        },
      );
      emit({ type: "done", summary });
      res.end();
    } finally {
      applying = false;
    }
    return;
  }

  sendJson(res, 404, { error: "Not found" });
}

createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (res.headersSent) res.end(JSON.stringify({ type: "error", error: errorText(e) }) + "\n");
    else sendJson(res, 500, { error: errorText(e) });
  });
}).listen(PORT, HOST, () => {
  log(`Web UI running at http://127.0.0.1:${PORT}`);
});
