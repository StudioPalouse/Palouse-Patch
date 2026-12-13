import type { Context, MiddlewareHandler } from "hono";
import { and, eq } from "drizzle-orm";
import { db } from "../db/client.ts";
import { member, session as sessionTable } from "../db/schema.ts";
import { orgBySlug } from "../core/org-slugs.ts";
import type { Ctx, OrgRole } from "../core/context.ts";
import { AppError } from "../core/errors.ts";
import { ctxFromApiToken } from "../core/tokens.ts";
import { isOrgSuspended, SUSPENDED_MESSAGE } from "../core/platform.ts";

async function refuseSuspended(orgId: string) {
  if (await isOrgSuspended(db, orgId)) throw new AppError(403, "org_suspended", SUSPENDED_MESSAGE);
}
import { auth } from "./auth.ts";

/** Header the web app uses to say which org (by slug) a request is for. */
export const ORG_HEADER = "x-patch-org";

export type Env = { Variables: { ctx: Ctx } };

/**
 * Resolve the caller to an org context, from either a bearer API token or a
 * browser session. Every /api/v1 route runs behind this.
 */
export const requireOrg: MiddlewareHandler<Env> = async (c, next) => {
  const header = c.req.header("authorization");
  if (header?.toLowerCase().startsWith("bearer ")) {
    const ctx = await ctxFromApiToken(db, header.slice(7).trim());
    if (!ctx) throw new AppError(401, "unauthorized", "Invalid or expired API token");
    await refuseSuspended(ctx.orgId);
    c.set("ctx", ctx);
    return next();
  }

  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) throw new AppError(401, "unauthorized", "Sign in required");
  // The web app sends the org from its URL (/acme/...), so each tab works on
  // its own org. Without it (scripts using a session), the active org.
  // Plain links (CSV downloads) can't send a header, so ?org= works too.
  const slug = (c.req.header(ORG_HEADER) ?? c.req.query("org"))?.trim().toLowerCase();
  let orgId = session.session.activeOrganizationId;
  if (slug) {
    const org = await orgBySlug(db, slug);
    if (!org) throw new AppError(404, "org_not_found", "There's no organization at that address");
    orgId = org.id;
  }
  if (!orgId) throw new AppError(403, "no_organization", "Create or join an organization first");
  const [membership] = await db
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, orgId), eq(member.userId, session.user.id)));
  if (!membership) throw new AppError(403, "not_a_member", "You are not a member of this organization");
  await refuseSuspended(orgId);
  // Remember the org last opened: "/" and links without an org go there, and
  // Better Auth's own organization calls (invitations, member roles) act on it.
  if (orgId !== session.session.activeOrganizationId) {
    await db.update(sessionTable).set({ activeOrganizationId: orgId }).where(eq(sessionTable.id, session.session.id));
  }
  c.set("ctx", {
    db,
    orgId,
    role: membership.role as OrgRole,
    actor: { type: "user", userId: session.user.id, label: session.user.name },
  });
  return next();
};

export const ctxOf = (c: Context<Env>) => c.get("ctx");
