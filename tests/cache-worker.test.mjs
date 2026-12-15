// Run after build:cloudflare. Exercises the public HTML edge cache with an in-memory Cache API.
import assert from "node:assert/strict";
import { test } from "node:test";
const store = new Map();
globalThis.caches = { default: {
  async match(req) { const r = store.get(req.url); return r ? r.clone() : undefined; },
  async put(req, res) { store.set(req.url, res.clone()); await res.arrayBuffer(); },
} };
const { default: worker } = await import(new URL("../dist/server/index.js", import.meta.url));
let generation = 100;
const db = { prepare(sql) { return { bind() { return this; }, async first() { if (sql.includes("MAX(updated_at)")) return { generation }; return null; }, async all() { return { results: [] }; }, async run() { return { meta: { changes: 1 } }; } }; }, async batch() { return []; } };
const env = { CLINORO_AUTH_MODE: "cloudflare-access", CLINORO_ACCESS_ISSUER: "https://x.cloudflareaccess.com", CLINORO_ACCESS_AUDIENCE: "aud", DB: db, ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } };
const pending = [];
const ctx = { waitUntil(p) { pending.push(p); }, passThroughOnException() {} };
const call = (path, headers = { accept: "text/html" }, init = {}) => worker.fetch(new Request("https://clinoromedical.com" + path, { ...init, headers }), env, ctx);
const flush = async () => { await Promise.all(pending.splice(0)); };
test("public HTML: MISS then HIT, browser never caches", async () => {
  const a = await call("/contact"); assert.equal(a.status, 200); assert.equal(a.headers.get("x-clinoro-cache"), "MISS"); await a.text(); await flush();
  const b = await call("/contact"); assert.equal(b.headers.get("x-clinoro-cache"), "HIT");
  assert.match(b.headers.get("cache-control"), /no-store/); assert.equal(b.headers.get("x-clinoro-cached-at"), null);
  assert.ok(b.headers.get("content-security-policy")); await b.text();
});
test("tracking params share the cache; other queries render live", async () => {
  const a = await call("/contact?utm_source=wa&fbclid=1"); assert.equal(a.headers.get("x-clinoro-cache"), "HIT"); await a.text();
  const q = await call("/products?q=monitor"); assert.equal(q.headers.get("x-clinoro-cache"), null); await q.text();
});
test("anonymous crawlers with wildcard or absent Accept reuse the HTML cache", async () => {
  const path = "/blog/medical-device-adverse-event-file";
  const first = await call(path, { accept: "*/*" });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("x-clinoro-cache"), "MISS");
  const html = await first.text();
  await flush();
  for (const headers of [{}, { accept: "*/*" }, { accept: "text/*" }, { accept: "text/html" }, { accept: "application/json, */*;q=0.5" }]) {
    const response = await call(path, headers);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-clinoro-cache"), "HIT");
    assert.equal(await response.text(), html);
  }
});
test("explicit HTML exclusions and RSC never receive cached HTML", async () => {
  for (const headers of [
    { accept: "text/html;q=0, */*;q=1" },
    { accept: "text/*;q=0, */*" },
    { accept: "*/*;q=0" },
    { accept: "application/json" },
    { accept: "text/x-component" },
    { accept: "*/*", rsc: "1" },
    { accept: "*/*", cookie: "CF_Authorization=x" },
    { accept: "*/*", authorization: "Bearer x" },
  ]) {
    const response = await call("/contact", headers);
    assert.equal(response.headers.get("x-clinoro-cache"), null, JSON.stringify(headers));
    await response.arrayBuffer();
  }
});
test("bypass: cookie, authorization, RSC, non-HTML accept, POST, admin, api, files, 404", async () => {
  for (const [p, h, init] of [["/contact", { accept: "text/html", cookie: "CF_Authorization=x" }], ["/contact", { accept: "text/html", authorization: "Bearer x" }], ["/contact", { accept: "text/html", rsc: "1" }], ["/contact", { accept: "application/json" }], ["/admin", { accept: "text/html" }], ["/api/rfq", { accept: "text/html" }], ["/sitemap.xml", { accept: "text/html" }], ["/no-such-page-xyz", { accept: "text/html" }]]) {
    const r = await call(p, h, init); assert.equal(r.headers.get("x-clinoro-cache"), null, p + JSON.stringify(h)); await r.arrayBuffer();
  }
  const nf = await call("/no-such-page-xyz"); assert.equal(nf.status, 404); await nf.arrayBuffer(); await flush();
  const nf2 = await call("/no-such-page-xyz"); assert.equal(nf2.headers.get("x-clinoro-cache"), null); await nf2.arrayBuffer();
});
test("admin save (new updated_at) produces a fresh render", async () => {
  generation = 200; await new Promise(r => setTimeout(r, 5100));
  const a = await call("/contact"); assert.equal(a.headers.get("x-clinoro-cache"), "MISS"); await a.text(); await flush();
  const b = await call("/contact"); assert.equal(b.headers.get("x-clinoro-cache"), "HIT"); await b.text();
});
test("stale entry is served and refreshed in background", async () => {
  const realNow = Date.now; Date.now = () => realNow() + 2 * 3600 * 1000;
  try {
    const a = await call("/contact"); assert.equal(a.headers.get("x-clinoro-cache"), "STALE"); await a.text(); await flush();
    const b = await call("/contact"); assert.equal(b.headers.get("x-clinoro-cache"), "HIT"); await b.text();
  } finally { Date.now = realNow; }
});
test("parallel burst of 24 requests to one page: all 200", async () => {
  const rs = await Promise.all(Array.from({ length: 24 }, () => call("/about")));
  for (const r of rs) { assert.equal(r.status, 200); await r.text(); } await flush();
});
