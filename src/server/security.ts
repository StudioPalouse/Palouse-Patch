import { createHash } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { AppError } from "../core/errors.ts";
import { config } from "./config.ts";

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);
const allowedOrigins = new Set([new URL(config.baseUrl).origin, ...(config.adminHost ? [`https://${config.adminHost}`] : [])]);

/**
 * Refuse changes that another site's page sends with a signed-in browser's
 * cookie. SameSite=Lax already stops other domains, but not sibling subdomains.
 * Bearer tokens are never sent by a browser on its own, so they're exempt, and
 * so are scripts, which don't send Origin.
 */
export const sameOriginWrites: MiddlewareHandler = async (c, next) => {
  const origin = c.req.header("origin");
  const bearer = c.req.header("authorization")?.toLowerCase().startsWith("bearer ");
  if (origin && !bearer && !SAFE.has(c.req.method) && !allowedOrigins.has(origin)) {
    throw new AppError(403, "bad_origin", "This request came from another site");
  }
  await next();
};

/** Content-Security-Policy for the web app. Inline scripts in index.html (the theme) are allowed by hash. */
export function pageCsp(html: string) {
  const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash("sha256").update(m[1]!).digest("base64")}'`);
  return [
    "default-src 'self'",
    `script-src ${["'self'", ...hashes].join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
