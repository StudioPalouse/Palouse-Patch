import { and, count, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { invitation, member, orgSettings, systemOwners, systems } from "../db/schema.ts";
import { isAdmin, requireAdmin } from "./authz.ts";
import type { Ctx } from "./context.ts";

/**
 * The Overview's getting-started checklist for admins: choose what to use,
 * add systems, name owners, invite the team. Each step is worked out from the
 * catalog itself, so it stays true however the work got done.
 */
export async function gettingStarted(ctx: Ctx) {
  const [[settings], [sys], [unowned], [people], [invited]] = await Promise.all([
    ctx.db.select({ dismissedAt: orgSettings.checklistDismissedAt }).from(orgSettings).where(eq(orgSettings.organizationId, ctx.orgId)),
    ctx.db.select({ n: count() }).from(systems).where(eq(systems.organizationId, ctx.orgId)),
    ctx.db
      .select({ n: count() })
      .from(systems)
      .where(
        and(
          eq(systems.organizationId, ctx.orgId),
          ne(systems.lifecycle, "retired"),
          sql`not exists (select 1 from ${systemOwners} where ${systemOwners.systemId} = ${systems.id})`,
        ),
      ),
    ctx.db.select({ n: count() }).from(member).where(eq(member.organizationId, ctx.orgId)),
    ctx.db
      .select({ n: count() })
      .from(invitation)
      .where(and(eq(invitation.organizationId, ctx.orgId), eq(invitation.status, "pending"), gt(invitation.expiresAt, new Date()))),
  ]);
  const steps = {
    features: !!settings,
    systems: sys!.n > 0,
    owners: sys!.n > 0 && unowned!.n === 0,
    team: people!.n > 1 || invited!.n > 0,
  };
  return {
    show: isAdmin(ctx) && !settings?.dismissedAt && !Object.values(steps).every(Boolean),
    steps,
    unownedCount: unowned!.n,
  };
}

export async function dismissGettingStarted(ctx: Ctx) {
  requireAdmin(ctx);
  await ctx.db
    .insert(orgSettings)
    .values({ organizationId: ctx.orgId, checklistDismissedAt: new Date() })
    .onConflictDoUpdate({ target: orgSettings.organizationId, set: { checklistDismissedAt: new Date() }, where: isNull(orgSettings.checklistDismissedAt) });
}
