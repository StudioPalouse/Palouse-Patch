import { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ZodError } from "zod";
import { eq } from "drizzle-orm";
import { db, sql } from "../db/client.ts";
import { organization } from "../db/schema.ts";
import { AppError } from "../core/errors.ts";
import { api } from "./api.ts";
import { integrationCallbacks } from "./integrations.ts";
import { configureEntra } from "../core/identity.ts";
import { setIconFetcher } from "../core/site-icons.ts";
import { safeGet } from "./safe-fetch.ts";
import { admin, isAdminHost } from "./admin.ts";
import { auth, authRequest, mcpOAuthEnabled } from "./auth.ts";
import { config } from "./config.ts";
import { pageCsp, sameOriginWrites } from "./security.ts";
import { handleMcp } from "./mcp.ts";
import { oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import { setNotifier } from "../core/notify.ts";
import { actionEmail, sendMail } from "./mail.ts";

/** Room for the largest CSV import (2 million characters) once it is encoded as JSON. */
const MAX_BODY = 10 * 1024 * 1024;

const webRoot = fileURLToPath(new URL("../../dist/web", import.meta.url));

export function createApp() {
  const app = new Hono();

  // Core services raise notifications (AI council reviews); deliver them by email.
  configureEntra(config.entraClientId && config.entraClientSecret ? { clientId: config.entraClientId, clientSecret: config.entraClientSecret } : undefined);

  setIconFetcher(config.siteIcons ? (url, opts) => safeGet(url, opts) : undefined);

  setNotifier(async ({ path, orgId, ...n }) => {
    const [org] = await db.select({ slug: organization.slug }).from(organization).where(eq(organization.id, orgId));
    await sendMail(actionEmail({ ...n, url: `${config.baseUrl}${org ? `/${org.slug}` : ""}${path}` }));
  });

  app.use("*", secureHeaders());
  app.use("*", bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.json({ error: { code: "too_large", message: "That request is too large" } }, 413) }));
  app.use("/api/v1/*", sameOriginWrites);
  app.use("/api/admin/*", sameOriginWrites);

  app.get("/healthz", async (c) => {
    await sql`select 1`;
    return c.json({ ok: true });
  });

  app.get("/api/config", (c) => c.json({ allowSignup: config.allowSignup, mailEnabled: !!config.resendApiKey, requireWorkEmail: config.requireWorkEmail, adminHost: config.adminHost ?? null }));
  app.on(["GET", "POST"], "/api/auth/*", (c) => authRequest.run(c.req.raw.headers, () => auth.handler(c.req.raw)));
  // OAuth discovery for MCP clients. Better Auth serves the protected resource
  // metadata (/.well-known/oauth-protected-resource[/mcp]) and the
  // authorization server metadata at its path-inserted URL
  // (/.well-known/oauth-authorization-server/api/auth); the path-inserted
  // OpenID configuration needs its own route. Public documents, so any origin
  // may read them (browser-based MCP clients fetch them cross-origin).
  if (mcpOAuthEnabled) {
    const openIdConfig = oauthProviderOpenIdConfigMetadata(auth, { headers: { "access-control-allow-origin": "*" } });
    app.get("/.well-known/openid-configuration/api/auth", (c) => openIdConfig(c.req.raw));
    app.get("/.well-known/*", async (c) => {
      const res = await auth.handler(c.req.raw);
      const out = new Response(res.body, res);
      out.headers.set("access-control-allow-origin", "*");
      return out;
    });
  }
  app.get("/.well-known/*", (c) => c.json({ error: { code: "not_found", message: "Not found" } }, 404));
  app.route("/api/v1", api);
  app.route("/api/admin", admin);
  app.route("/api/integrations", integrationCallbacks);
  app.all("/mcp", handleMcp);
  app.all("/api/*", (c) => c.json({ error: { code: "not_found", message: "Not found" } }, 404));

  // Single page app: static assets, then index.html for client-side routes.
  if (existsSync(webRoot)) {
    const indexHtml = readFileSync(`${webRoot}/index.html`, "utf8");
    const csp = pageCsp(indexHtml);
    app.use("*", async (c, next) => {
      await next();
      if (c.res.headers.get("content-type")?.startsWith("text/html")) c.header("content-security-policy", csp);
    });
    // The admin host opens on the admin center.
    app.get("/", async (c, next) => {
      if (config.adminHost && isAdminHost(c.req.header("host"))) return c.redirect("/admin");
      await next();
    });
    app.use("/assets/*", serveStatic({ root: webRoot }));
    app.use("*", serveStatic({ root: webRoot }));
    app.get("*", (c) => c.html(indexHtml));
  }

  app.onError((err, c) => {
    if (err instanceof AppError) {
      return c.json({ error: { code: err.code, message: err.message, details: err.details } }, err.status as 400);
    }
    if (err instanceof ZodError) {
      const fields: Record<string, string> = {};
      for (const issue of err.issues) fields[issue.path.join(".") || "_"] ??= issue.message;
      return c.json({ error: { code: "validation_error", message: "Please check the highlighted fields", fields } }, 422);
    }
    console.error(err);
    return c.json({ error: { code: "internal_error", message: "Something went wrong" } }, 500);
  });

  return app;
}
