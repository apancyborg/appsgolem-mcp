// Hosted (remote) server: per-request tool sets, the no-auth link tool, and the
// HTTP transport. Run with: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer, clipLink } from "../dist/hosted.js";
import { createHttpServer } from "../dist/http.js";

const BASE = "https://appsgolem.com";

async function toolNames(apiKey) {
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const srv = buildServer(apiKey, BASE);
  const client = new Client({ name: "t", version: "0" });
  await srv.connect(st);
  await client.connect(ct);
  try {
    return (await client.listTools()).tools.map((t) => t.name).sort();
  } finally {
    await client.close();
    await srv.close();
  }
}

test("no key → only the no-auth link tool (ChatGPT has no API-key auth)", async () => {
  assert.deepEqual(await toolNames(undefined), ["prepare_youtube_clip"]);
});

test("with a key → the same three API tools as the stdio server", async () => {
  assert.deepEqual(await toolNames("ag_live_x"),
    ["cut_youtube_video", "get_account_balance", "get_cut_status"]);
});

test("clipLink pre-fills video + times, localizes, and tags attribution", () => {
  const out = clipLink(BASE, {
    url: "https://youtu.be/dQw4w9WgXcQ", start: "1:02", end: "00:01:30.500", language: "zh-TW",
  });
  const u = new URL(out.cut_url);
  assert.equal(u.origin + u.pathname, "https://appsgolem.com/zh-tw/cut-youtube-video/");
  assert.equal(u.searchParams.get("url"), "https://youtu.be/dQw4w9WgXcQ");
  assert.equal(u.searchParams.get("start"), "1:02");
  assert.equal(u.searchParams.get("end"), "00:01:30.500");
  assert.equal(u.searchParams.get("utm_source"), "appsgolem_mcp");
});

test("clipLink falls back to English for an unknown language", () => {
  const out = clipLink(BASE, { url: "https://www.youtube.com/watch?v=abc", language: "xx" });
  assert.match(out.cut_url, /^https:\/\/appsgolem\.com\/en\/cut-youtube-video\//);
});

test("clipLink refuses non-YouTube links and malformed times", () => {
  assert.equal(clipLink(BASE, { url: "https://evil.example/watch?v=a" }).error, "invalid_url");
  assert.equal(clipLink(BASE, { url: "not a url" }).error, "invalid_url");
  assert.equal(clipLink(BASE, { url: "https://youtu.be/a", start: "1m30s" }).error, "invalid_timestamp");
});

test("HTTP: stateless POST round-trip, GET refused", async () => {
  const server = createHttpServer(BASE);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/mcp`;
  const post = (body) => fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify(body),
  });
  try {
    const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
      protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
    assert.equal(init.status, 200);
    assert.equal((await init.json()).result.serverInfo.name, "appsgolem");

    const call = await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: {
      name: "prepare_youtube_clip", arguments: { url: "https://youtu.be/a", start: "10", end: "20" } } });
    const res = (await call.json()).result;
    assert.match(res.structuredContent.cut_url, /start=10&end=20/);

    assert.equal((await fetch(url)).status, 405);
  } finally {
    server.close();
  }
});
