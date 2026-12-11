import assert from "node:assert/strict";
import { test } from "node:test";
import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

// Exercise native workerd fetch, including its RequestInit validation. Node fetch
// mocks cannot detect unsupported redirect modes in the production runtime.
const source = await readFile(new URL("../lib/access-security.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const issuer = "https://runtime-fixture.cloudflareaccess.com";
const audience = "runtime-fixture-audience";
const pair = await webcrypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = { ...await webcrypto.subtle.exportKey("jwk", pair.publicKey), kid: "runtime-fixture", alg: "RS256", use: "sig" };
async function token() {
  const b64 = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = b64({ alg: "RS256", kid: jwk.kid }) + "." + b64({ iss: issuer, aud: [audience], exp: Math.floor(Date.now() / 1000) + 300, email: "fixture@example.test" });
  return input + "." + Buffer.from(await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(input))).toString("base64url");
}

test("native Workers fetch verifies Access signatures and refuses JWKS redirects", async () => {
  let redirect = false;
  let requests = 0;
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    compatibilityDate: "2026-08-13",
    script: compiled + `\nexport default { async fetch(request) {
      const verify = createAccessVerifier(${JSON.stringify({ issuer, audience })});
      try { return Response.json(await verify(await request.text())); }
      catch (error) { return Response.json({ error: error.message }, { status: 401 }); }
    }};`,
    outboundService(request) {
      requests++;
      assert.equal(request.url, issuer + "/cdn-cgi/access/certs", "Never follow a key-server redirect");
      return redirect
        ? new Response(null, { status: 302, headers: { location: "https://untrusted.example.test/keys" } })
        : Response.json({ keys: [jwk] });
    },
  }));
  try {
    const jwt = await token();
    const valid = await mf.dispatchFetch("https://fixture.test/", { method: "POST", body: jwt });
    const identity = await valid.json();
    assert.equal(valid.status, 200, JSON.stringify(identity));
    assert.equal(identity.email, "fixture@example.test");
    assert.equal(requests, 1);
    redirect = true;
    const rejected = await mf.dispatchFetch("https://fixture.test/", { method: "POST", body: jwt });
    assert.equal(rejected.status, 401);
    assert.deepEqual(await rejected.json(), { error: "Identity keys unavailable" });
    assert.equal(requests, 2);
  } finally { await mf.dispose(); }
});
