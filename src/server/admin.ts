import { Hono, type MiddlewareHandler } from "hono";
import { db } from "../db/client.ts";
import { AppError } from "../core/errors.ts";
import * as platform from "../core/platform.ts";
import { auth } from "./auth.ts";
import { config } from "./config.ts";

type AdminEnv = { Variables: { platform: platform.PlatformCtx } };

/** The admin center answers only on its own host when one is configured. */
export function isAdminHost(host: string | undefined) {
  if (!config.adminHost) return true;
  return (host ?? "").split(":")[0]!.toLowerCase() === config.adminHost;
}

const requirePlatformAdmin: MiddlewareHandler<AdminEnv> = async (c, next) => {
  // Off unless PATCH_PLATFORM_ADMINS names someone, and only on the admin host.
  if (config.platformAdminEmails.length === 0 || !isAdminHost(c.req.header("host"))) throw new AppError(404, "not_found", "Not found");
  const s = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!s) throw new AppError(401, "unauthorized", "Sign in required");
  const access = await platform.platformAccess(db, s.user, config.platformAdminEmails);
  if (access === "not_admin") throw new AppError(403, "not_platform_admin", "This account isn't a Patch master admin");
  if (access === "unverified") throw new AppError(403, "email_not_verified", "Verify your email address to use the admin center");
  c.set("platform", { db, userId: s.user.id, email: s.user.email, label: s.user.name, bootstrapEmails: config.platformAdminEmails });
  return next();
};

async function body(c: { req: { json: () => Promise<unknown> } }) {
  try {
    return (await c.req.json()) as any;
  } catch {
    throw new AppError(400, "bad_request", "Request body must be JSON");
  }
}

/** API for the admin center (/api/admin). Master admins only; see src/core/platform.ts. */
export const admin = new Hono<AdminEnv>()
  .use("*", requirePlatformAdmin)
  .get("/me", (c) => {
    const p = c.get("platform");
    return c.json({ data: { email: p.email, name: p.label } });
  })
  .get("/orgs", async (c) => c.json({ data: await platform.listOrgs(c.get("platform")) }))
  .get("/orgs/:id", async (c) => c.json({ data: await platform.getOrg(c.get("platform"), c.req.param("id")) }))
  .put("/orgs/:id", async (c) => {
    await platform.updateOrg(c.get("platform"), c.req.param("id"), await body(c));
    return c.body(null, 204);
  })
  .post("/orgs/:id/suspend", async (c) => {
    await platform.suspendOrg(c.get("platform"), c.req.param("id"), (await body(c))?.reason);
    return c.body(null, 204);
  })
  .post("/orgs/:id/reactivate", async (c) => {
    await platform.reactivateOrg(c.get("platform"), c.req.param("id"));
    return c.body(null, 204);
  })
  .post("/orgs/:id/delete", async (c) => {
    await platform.deleteOrg(c.get("platform"), c.req.param("id"), String((await body(c))?.confirmName ?? ""));
    return c.body(null, 204);
  })
  .get("/orgs/:id/catalog", async (c) => c.json({ data: await platform.orgCatalog(c.get("platform"), c.req.param("id")) }))
  .get("/orgs/:id/activity", async (c) =>
    c.json({ data: await platform.listPlatformAudit(c.get("platform"), { orgId: c.req.param("id"), limit: 50 }) }),
  )
  .post("/orgs/:id/members", async (c) => {
    await platform.addMember(c.get("platform"), c.req.param("id"), await body(c));
    return c.body(null, 204);
  })
  .put("/orgs/:id/members/:memberId", async (c) => {
    await platform.setMemberRole(c.get("platform"), c.req.param("id"), c.req.param("memberId"), (await body(c))?.role);
    return c.body(null, 204);
  })
  .delete("/orgs/:id/members/:memberId", async (c) => {
    await platform.removeMember(c.get("platform"), c.req.param("id"), c.req.param("memberId"));
    return c.body(null, 204);
  })
  .get("/admins", async (c) => c.json({ data: await platform.listAdmins(c.get("platform")) }))
  .post("/admins", async (c) => {
    await platform.addAdmin(c.get("platform"), String((await body(c))?.email ?? ""));
    return c.body(null, 204);
  })
  .delete("/admins/:id", async (c) => {
    await platform.removeAdmin(c.get("platform"), c.req.param("id"));
    return c.body(null, 204);
  })
  .get("/activity", async (c) => c.json({ data: await platform.listPlatformAudit(c.get("platform"), { limit: 200 }) }));
