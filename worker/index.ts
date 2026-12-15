/** Cloudflare Worker entry point for the vinext-starter template. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";
import { AsyncLocalStorage } from "node:async_hooks";
import { createAccessVerifier, isAdminPath, trustedSitesIdentity, type AuthenticatedUser } from "../lib/access-security";
import { accessFailureCode, adminUnauthorizedResponse } from "../lib/admin-auth-response";

// Defined by the build target, never inferred from a request header or hostname.
declare const __CLINORO_TRUSTED_SITES_AUTH__: boolean;
const trustedSitesBuild = typeof __CLINORO_TRUSTED_SITES_AUTH__ !== "undefined" && __CLINORO_TRUSTED_SITES_AUTH__;
const requestIdentity = new AsyncLocalStorage<{ user: AuthenticatedUser | null }>();
// eslint-disable-next-line react/display-name -- request-local identity accessor, not a React component
globalThis.__CLINORO_AUTHENTICATED_USER = () => requestIdentity.getStore()?.user ?? null;
let verifier: ReturnType<typeof createAccessVerifier> | null = null;
let verifierConfiguration = "";

// Share one D1 read/normalization across layout, metadata and page rendering.
// Each fetch gets its own store; edits are visible on the very next request.
const contentRequests = new AsyncLocalStorage<Map<string, Promise<unknown>>>();
globalThis.__CLINORO_REQUEST_CACHE = () => contentRequests.getStore();

interface Env {
  CLINORO_AUTH_MODE?: string;
  CLINORO_ACCESS_ISSUER?: string;
  CLINORO_ACCESS_AUDIENCE?: string;
  ASSETS: Fetcher;
  DB: D1Database;
  BUCKET: R2Bucket;
  IMAGES: {
    input(stream: ReadableStream): {
      transform(options: Record<string, unknown>): {
        output(options: { format: string; quality: number }): Promise<{ response(): Response }>;
      };
    };
  };
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

const PRIMARY_HOSTNAME = "clinoromedical.com";
const REDIRECT_HOSTNAMES = new Set([
  "www.clinoromedical.com",
  "clinoromedical.ir",
  "www.clinoromedical.ir",
]);

// Image security config. SVG sources with .svg extension auto-skip the
// optimization endpoint on the client side (served directly, no proxy).
// To route SVGs through the optimizer (with security headers), set
// dangerouslyAllowSVG: true in next.config.js and uncomment below:
// const imageConfig: ImageConfig = { dangerouslyAllowSVG: true };

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    globalThis.__CLINORO_RUNTIME_ENV = env;
    const url = new URL(request.url);

    if (REDIRECT_HOSTNAMES.has(url.hostname.toLowerCase()) || (url.hostname.toLowerCase() === PRIMARY_HOSTNAME && url.protocol === "http:")) {
      url.protocol = "https:";
      url.hostname = PRIMARY_HOSTNAME;
      url.port = "";
      return new Response(null, {
        status: 308,
        headers: {
          Location: url.toString(),
          "Cache-Control": "public, max-age=3600",
        },
      });
    }

    let user: AuthenticatedUser | null = null;
    if (trustedSitesBuild) {
      // Only Sites builds run behind the platform's authenticated dispatch boundary.
      user = trustedSitesIdentity(request.headers);
    } else if (isAdminPath(url.pathname)) {
      if (env.CLINORO_AUTH_MODE !== "cloudflare-access") {
        return withSecurityHeaders(Response.json({ error: "Admin authentication is unavailable" }, { status: 503 }), url);
      }
      const configurationKey = (env.CLINORO_ACCESS_ISSUER ?? "") + "\n" + (env.CLINORO_ACCESS_AUDIENCE ?? "");
      if (!verifier || verifierConfiguration !== configurationKey) {
        verifier = createAccessVerifier({ issuer: env.CLINORO_ACCESS_ISSUER, audience: env.CLINORO_ACCESS_AUDIENCE });
        verifierConfiguration = configurationKey;
      }
      try { user = await verifier(request.headers.get("cf-access-jwt-assertion")); }
      catch (error) {
        console.warn("clinoro_admin_auth_failed", { code: accessFailureCode(error) });
        return withSecurityHeaders(adminUnauthorizedResponse(request), url);
      }
    }
    const cleanHeaders = new Headers(request.headers);
    for (const name of ["oai-authenticated-user-email", "oai-authenticated-user-full-name", "oai-authenticated-user-full-name-encoding", "cf-access-authenticated-user-email"]) cleanHeaders.delete(name);
    request = new Request(request, { headers: cleanHeaders });

    if (url.pathname === "/_vinext/image") {
      const allowedWidths = [...DEFAULT_DEVICE_SIZES, ...DEFAULT_IMAGE_SIZES];
      const imageResponse=await handleImageOptimization(request, {
        fetchAsset: (path) => env.ASSETS.fetch(new Request(new URL(path, request.url))),
        transformImage: async (body, { width, format, quality }) => {
          const result = await env.IMAGES.input(body).transform(width > 0 ? { width } : {}).output({ format, quality });
          return result.response();
        },
      }, allowedWidths);
      return withSecurityHeaders(imageResponse,url);
    }

    const render = (req: Request) => requestIdentity.run({ user }, () => contentRequests.run(new Map(), () => handler.fetch(req, env, ctx)));
    const cacheKey = user ? null : publicPageCacheKey(request, url);
    if (cacheKey) {
      const generation = await contentGeneration(env);
      const key = pageCacheRequest(cacheKey, generation);
      const cached = await readPageCache(key);
      if (cached) {
        const age = Date.now() - Number(cached.headers.get(CACHED_AT_HEADER) || 0);
        if (age >= 0 && age < PAGE_CACHE_FRESH_SECONDS * 1000) return privateDocument(cached, "HIT");
        // Stale: answer from cache now and refresh once per isolate in the background.
        if (!revalidating.has(key.url)) {
          revalidating.add(key.url);
          ctx.waitUntil(
            Promise.resolve()
              .then(async () => {
                const fresh = withSecurityHeaders(await render(new Request(request)), url);
                if (isStorablePage(fresh)) await putPageCache(key, fresh);
              })
              .catch(() => undefined)
              .finally(() => revalidating.delete(key.url)),
          );
        }
        return privateDocument(cached, "STALE");
      }
      const secured = withSecurityHeaders(await render(request), url);
      if (isStorablePage(secured)) {
        ctx.waitUntil(putPageCache(key, secured.clone()).catch(() => undefined));
        return privateDocument(secured, "MISS");
      }
      return secured;
    }

    const isAdminWrite = isAdminPath(url.pathname) && request.method !== "GET" && request.method !== "HEAD";
    const response = await render(request);
    // An admin save changes site_content.updated_at; re-read it on the next public request here.
    if (isAdminWrite) generationMemo = null;
    return withSecurityHeaders(response, url);
  },
};

// Public HTML edge cache.
// Every public GET HTML page (not only catalog and blog) is served from the Cloudflare
// cache so a crawl burst does not re-render pages and hit Worker resource limits (1102).
// Freshness:
// - the key contains the build id, so every deploy starts a new cache generation;
// - the key contains MAX(site_content.updated_at), so an admin save changes the key and
//   the next public request renders the edited content (memoised per isolate for
//   CONTENT_GENERATION_MEMO_MS, and reset at once after an admin write in this isolate);
// - entries are fresh for PAGE_CACHE_FRESH_SECONDS, then served stale for up to
//   PAGE_CACHE_STALE_SECONDS while one background render refreshes them.
declare const __CLINORO_BUILD_ID__: string;
const BUILD_ID = typeof __CLINORO_BUILD_ID__ !== "undefined" && __CLINORO_BUILD_ID__ ? __CLINORO_BUILD_ID__ : "dev";
const PAGE_CACHE_FRESH_SECONDS = 60 * 60;
const PAGE_CACHE_STALE_SECONDS = 24 * 60 * 60;
const CONTENT_GENERATION_MEMO_MS = 5_000;
const CACHED_AT_HEADER = "X-Clinoro-Cached-At";
const TRACKING_PARAMETER = /^(?:utm_[a-z0-9_]+|fbclid|gclid|gbraid|wbraid|dclid|msclkid|igshid|mc_cid|mc_eid|_ga|_gl)$/i;
const revalidating = new Set<string>();
let generationMemo: { value: string; at: number } | null = null;

type EdgeCache = {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
};

function edgeCache() {
  const storage = (globalThis as { caches?: { default?: EdgeCache } }).caches;
  return storage?.default;
}

/** Returns the cache path for a cacheable public HTML request, or null to render normally. */
function publicPageCacheKey(request: Request, url: URL): string | null {
  if (request.method !== "GET") return null;
  const path = url.pathname;
  if (isAdminPath(path) || path === "/api" || path.startsWith("/api/") || path.startsWith("/_vinext/") || path.startsWith("/cdn-cgi/")) return null;
  // Files (sitemap.xml, robots.txt, images, scripts) keep their own handling.
  if (/\.[a-z0-9]+$/i.test(path)) return null;
  const headers = request.headers;
  if (headers.has("cookie") || headers.has("authorization") || headers.has("cf-access-jwt-assertion")) return null;
  if (headers.has("rsc") || headers.has("next-router-state-tree") || headers.has("next-router-prefetch") || headers.has("next-router-segment-prefetch") || headers.has("next-url")) return null;
  if (!acceptsPublicHtml(headers.get("accept"))) return null;
  // Tracking parameters do not change the page; any other query (e.g. ?q= search) renders live.
  for (const name of url.searchParams.keys()) if (!TRACKING_PARAMETER.test(name)) return null;
  return path;
}

// Missing Accept and wildcard media ranges allow HTML too (e.g. curl and
// crawlers). Do not force those anonymous document requests through SSR on
// every visit. An explicit, more-specific q=0 still excludes HTML.
function acceptsPublicHtml(accept: string | null): boolean {
  if (!accept?.trim()) return true;
  const ranges = accept.toLowerCase().split(",").map(part => {
    const [type, ...parameters] = part.trim().split(";");
    const quality = parameters.map(value => value.trim()).find(value => value.startsWith("q="));
    return { type: type.trim(), q: quality ? Number(quality.slice(2)) : 1 };
  });
  for (const type of ["text/html", "text/*", "*/*"]) {
    const matches = ranges.filter(range => range.type === type);
    if (matches.length) return matches.some(range => Number.isFinite(range.q) && range.q > 0 && range.q <= 1);
  }
  return false;
}

async function contentGeneration(env: Env): Promise<string> {
  const now = Date.now();
  if (generationMemo && now - generationMemo.at < CONTENT_GENERATION_MEMO_MS) return generationMemo.value;
  let value = "0";
  try {
    const row = await env.DB?.prepare("SELECT MAX(updated_at) AS generation FROM site_content").first<{ generation: number | null }>();
    value = String(row?.generation ?? 0);
  } catch {
    // Missing table or a D1 hiccup: keep the previous generation rather than failing the page.
    value = generationMemo?.value ?? "0";
  }
  generationMemo = { value, at: now };
  return value;
}

function pageCacheRequest(path: string, generation: string) {
  return new Request(`https://clinoro-page-cache.internal/${encodeURIComponent(BUILD_ID)}/${encodeURIComponent(generation)}${path}`);
}

async function readPageCache(key: Request) {
  try {
    return (await edgeCache()?.match(key)) ?? null;
  } catch {
    return null;
  }
}

function isStorablePage(response: Response) {
  return response.status === 200
    && Boolean(response.headers.get("content-type")?.includes("text/html"))
    && !response.headers.has("set-cookie");
}

async function putPageCache(key: Request, response: Response) {
  const cache = edgeCache();
  if (!cache) return;
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", `public, s-maxage=${PAGE_CACHE_FRESH_SECONDS + PAGE_CACHE_STALE_SECONDS}, max-age=0`);
  headers.set(CACHED_AT_HEADER, String(Date.now()));
  await cache.put(key, new Response(response.body, { status: response.status, headers }));
}

function privateDocument(response: Response, state: "HIT" | "STALE" | "MISS") {
  const headers = new Headers(response.headers);
  // Browsers and shared caches outside this Worker must not keep the document.
  headers.set("Cache-Control", "no-store, must-revalidate");
  headers.delete(CACHED_AT_HEADER);
  headers.set("X-Clinoro-Cache", state);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function withSecurityHeaders(response:Response,url:URL){
  const headers=new Headers(response.headers);
  headers.set("X-Content-Type-Options","nosniff");
  headers.set("X-Frame-Options","SAMEORIGIN");
  headers.set("Referrer-Policy","strict-origin-when-cross-origin");
  headers.set("Permissions-Policy","camera=(), microphone=(), geolocation=(), payment=()");
  if(url.protocol==="https:")headers.set("Strict-Transport-Security","max-age=31536000; includeSubDomains");
  if(headers.get("content-type")?.includes("text/html"))headers.set("Content-Security-Policy","default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'self'; form-action 'self'; script-src 'self' 'unsafe-inline' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; media-src 'self' blob: https:; font-src 'self' data:; connect-src 'self' https:; frame-src 'self'");
  if(isAdminPath(url.pathname))headers.set("Cache-Control","private, no-store");
  return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
}

export default worker;
