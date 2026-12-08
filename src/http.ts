#!/usr/bin/env node
/**
 * Hosted MCP endpoint over Streamable HTTP (stateless, JSON responses).
 * Production runs this behind nginx at https://appsgolem.com/mcp.
 *
 *   PORT                listen port            [default 8787]
 *   HOST                listen address         [default 127.0.0.1]
 *   APPSGOLEM_API_BASE  API base for tool calls [default https://appsgolem.com]
 *
 * Clients send their own key as `Authorization: Bearer ag_live_…`; no key means
 * the no-auth link tool only (see hosted.ts).
 */
import { webcrypto } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";

// Node 18 has no global Web Crypto, which the SDK's HTTP transport uses (engines: >=18).
if (!globalThis.crypto) (globalThis as { crypto?: unknown }).crypto = webcrypto;
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { buildServer } from "./hosted.js";

const MAX_BODY_BYTES = 1_000_000;
// A long 4K cut with wait=true can hold the request for up to 2h; keep in step with
// nginx proxy_read_timeout. (Node's default requestTimeout would cut it at 5 min.)
const LONG_REQUEST_MS = 2 * 60 * 60 * 1000;

function bearer(req: IncomingMessage): string | undefined {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "");
  return m?.[1];
}

function jsonRpcError(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}) {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error("Request body too large"), { status: 413 });
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("Parse error: body must be JSON"), { status: 400 });
  }
}

export function createHttpServer(base = process.env.APPSGOLEM_API_BASE ?? "https://appsgolem.com") {
  const server = createServer(async (req, res) => {
    if ((req.url ?? "").split("?")[0] !== "/mcp") return jsonRpcError(res, 404, "Not found");
    // Stateless server: no SSE stream (GET) and no sessions to end (DELETE).
    if (req.method !== "POST") return jsonRpcError(res, 405, "Method not allowed", { Allow: "POST" });
    let body: unknown;
    try {
      body = await readJson(req);
    } catch (e) {
      const err = e as Error & { status?: number };
      return jsonRpcError(res, err.status ?? 400, err.message);
    }
    const mcp = buildServer(bearer(req), base);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void mcp.close();
    });
    try {
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch {
      if (!res.headersSent) jsonRpcError(res, 500, "Internal error");
    }
  });
  server.requestTimeout = LONG_REQUEST_MS + 60_000;
  server.timeout = 0;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 8787);
  const host = process.env.HOST ?? "127.0.0.1";
  createHttpServer().listen(port, host, () => {
    process.stderr.write(`appsgolem-mcp http listening on http://${host}:${port}/mcp\n`);
  });
}
