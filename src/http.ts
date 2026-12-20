// Minimal HTTP framework: routing, cookies, JSON helpers, static files, security headers, rate limits.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, normalize, resolve, extname } from "node:path";
import { config } from "./config.ts";
import { getUserBySession, type User } from "./services/auth.ts";

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

export function fail(status: number, message: string): Response {
  return json({ error: message }, status);
}

export interface Ctx {
  req: Request;
  url: URL;
  params: Record<string, string>;
  query: URLSearchParams;
  user: User | null;
  cookies: Record<string, string>;
  ip: string;
}

export type Handler = (ctx: Ctx) => Response | Promise<Response>;

interface Route {
  method: string;
  re: RegExp;
  keys: string[];
  handler: Handler;
}

export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

export function cookieHeader(name: string, value: string, opts: { maxAge?: number; secure?: boolean; clear?: boolean } = {}): string {
  const parts = [`${name}=${opts.clear ? "" : encodeURIComponent(value)}`, "Path=/", "HttpOnly", "SameSite=Lax"];
  if (opts.clear) parts.push("Max-Age=0");
  else if (opts.maxAge !== undefined) parts.push(`Max-Age=${opts.maxAge}`);
  if (opts.secure) parts.push("Secure");
  return parts.join("; ");
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
};

// In-memory rate limiter (per process). Good enough for a single-instance MVP.
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(key: string, limit: number, windowMs: number): void {
  const now = Date.now();
  let b = rateBuckets.get(key);
  if (!b || b.resetAt <= now) {
    b = { count: 0, resetAt: now + windowMs };
    rateBuckets.set(key, b);
  }
  b.count += 1;
  if (b.count > limit) throw new HttpError(429, "Too many requests. Please wait and try again.");
  if (rateBuckets.size > 10000) {
    for (const [k, v] of rateBuckets) if (v.resetAt <= now) rateBuckets.delete(k);
  }
}

export async function readJson<T = Record<string, unknown>>(req: Request, maxBytes = 100_000): Promise<T> {
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > maxBytes) throw new HttpError(413, "Request body too large.");
  const text = await req.text();
  if (text.length > maxBytes) throw new HttpError(413, "Request body too large.");
  if (text.trim() === "") return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HttpError(400, "Request body is not valid JSON.");
  }
}

export function securityHeaders(init: Record<string, string> = {}, secure = false): Record<string, string> {
  return {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Content-Security-Policy":
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    ...(secure ? { "Strict-Transport-Security": "max-age=31536000; includeSubDomains" } : {}),
    ...init,
  };
}

export class Router {
  private routes: Route[] = [];

  add(method: string, pattern: string, handler: Handler): void {
    const keys: string[] = [];
    const re = new RegExp(
      "^" +
        pattern
          .split("/")
          .map((seg) => {
            if (seg.startsWith(":")) {
              keys.push(seg.slice(1));
              return "([^/]+)";
            }
            return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          })
          .join("/") +
        "$",
    );
    this.routes.push({ method, re, keys, handler });
  }

  async handle(req: Request, ip: string, secure = false): Promise<Response> {
    const url = new URL(req.url);
    const cookies = parseCookies(req.headers.get("cookie"));
    let res: Response;
    try {
      if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
        // Same-origin check for state-changing requests (CSRF defence in addition to SameSite cookies)
        const origin = req.headers.get("origin");
        const site = req.headers.get("sec-fetch-site");
        if (origin && origin !== url.origin) throw new HttpError(403, "Cross-origin requests are not allowed.");
        if (site && site === "cross-site") throw new HttpError(403, "Cross-site requests are not allowed.");
      }
      if (url.pathname.startsWith("/api/")) {
        const route = this.routes.find((r) => r.method === req.method && r.re.test(url.pathname));
        if (!route) {
          const pathExists = this.routes.some((r) => r.re.test(url.pathname));
          res = fail(pathExists ? 405 : 404, pathExists ? "Method not allowed." : "Not found.");
        } else {
          const m = route.re.exec(url.pathname)!;
          const params: Record<string, string> = {};
          route.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
          const ctx: Ctx = { req, url, params, query: url.searchParams, user: null, cookies, ip };
          ctx.user = getUserBySession(cookies.sid);
          res = await route.handler(ctx);
        }
      } else {
        res = this.serveStatic(url.pathname);
      }
    } catch (err) {
      if (err instanceof HttpError) res = fail(err.status, err.message);
      else {
        console.error("[error]", err);
        res = fail(500, "Internal server error.");
      }
    }
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(securityHeaders({}, secure))) {
      if (!headers.has(k)) headers.set(k, v);
    }
    return new Response(res.body, { status: res.status, headers });
  }

  private serveStatic(pathname: string): Response {
    if (!["GET", "HEAD"].includes(pathname === "" ? "GET" : "GET")) return fail(405, "Method not allowed.");
    const pub = resolve(config.publicDir);
    let rel = decodeURIComponent(pathname);
    if (rel === "/" || rel === "") rel = "/index.html";
    let file = resolve(join(pub, normalize(rel)));
    if (!file.startsWith(pub)) return fail(403, "Forbidden.");
    if (!existsSync(file) || !statSync(file).isFile()) {
      // SPA fallback for extension-less paths
      if (!extname(rel)) file = join(pub, "index.html");
      else return fail(404, "Not found.");
    }
    if (!existsSync(file)) return fail(404, "Not found.");
    const data = readFileSync(file);
    const type = MIME[extname(file).toLowerCase()] ?? "application/octet-stream";
    return new Response(data, {
      status: 200,
      headers: {
        "Content-Type": type,
        "Cache-Control": [".html", ".js", ".css"].includes(extname(file).toLowerCase()) ? "no-cache" : "public, max-age=300",
      },
    });
  }
}
