import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { systems, systemUpdates } from "../db/schema.ts";
import { label, systemUpdateInput, type SystemStatus, type SystemUpdateInput } from "../shared/domain.ts";
import { recordAudit } from "./audit.ts";
import { canEditSystem } from "./authz.ts";
import type { Ctx } from "./context.ts";
import { forbidden, notFound } from "./errors.ts";

export type SystemUpdate = typeof systemUpdates.$inferSelect;
export type CurrentStatus = { id: string; status: SystemStatus; message: string; createdAt: Date; authorLabel: string };

/**
 * The open issue on each system: its latest status update, unless that update
 * says it's operational again. Systems with no open issue are left out.
 */
export async function currentStatuses(ctx: Ctx, systemIds?: string[]): Promise<Map<string, CurrentStatus>> {
  if (systemIds && systemIds.length === 0) return new Map();
  const rows = await ctx.db
    .selectDistinctOn([systemUpdates.systemId], {
      id: systemUpdates.id,
      systemId: systemUpdates.systemId,
      status: systemUpdates.status,
      message: systemUpdates.message,
      createdAt: systemUpdates.createdAt,
      authorLabel: systemUpdates.authorLabel,
    })
    .from(systemUpdates)
    .where(and(eq(systemUpdates.organizationId, ctx.orgId), systemIds ? inArray(systemUpdates.systemId, systemIds) : undefined))
    .orderBy(systemUpdates.systemId, desc(systemUpdates.createdAt), sql`${systemUpdates.id} desc`);
  return new Map(
    rows.filter((r) => r.status !== "operational").map(({ systemId, ...r }) => [systemId, { ...r, status: r.status as SystemStatus }]),
  );
}

export async function listSystemUpdates(ctx: Ctx, systemId: string, limit = 20) {
  return ctx.db
    .select()
    .from(systemUpdates)
    .where(and(eq(systemUpdates.systemId, systemId), eq(systemUpdates.organizationId, ctx.orgId)))
    .orderBy(desc(systemUpdates.createdAt))
    .limit(Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), 100) : 20);
}

/** Post a status update. Admins and the system's owners can; "operational" closes the open issue. */
export async function postSystemUpdate(ctx: Ctx, systemId: string, input: SystemUpdateInput) {
  const data = systemUpdateInput.parse(input);
  return ctx.db.transaction(async (tx) => {
    const system = await tx.query.systems.findFirst({ where: and(eq(systems.id, systemId), eq(systems.organizationId, ctx.orgId)) });
    if (!system) throw notFound("System");
    if (!(await canEditSystem(ctx, systemId, tx))) throw forbidden(`Only admins and this ${system.kind}'s owners can post status updates`);
    const [row] = await tx
      .insert(systemUpdates)
      .values({ organizationId: ctx.orgId, systemId, ...data, authorUserId: ctx.actor.userId, authorLabel: ctx.actor.label })
      .returning();
    await recordAudit(tx, ctx, {
      action: "update",
      entityType: "system",
      entityId: systemId,
      summary: `Posted a status update on "${system.name}": ${label(data.status)}`,
      changes: { statusUpdate: { id: row!.id, status: data.status } },
    });
    return row!;
  });
}

/** Take back an update posted by mistake. */
export async function deleteSystemUpdate(ctx: Ctx, systemId: string, updateId: string) {
  await ctx.db.transaction(async (tx) => {
    if (!(await canEditSystem(ctx, systemId, tx))) throw forbidden("Only admins and this system's owners can remove status updates");
    const [row] = await tx
      .delete(systemUpdates)
      .where(and(eq(systemUpdates.id, updateId), eq(systemUpdates.systemId, systemId), eq(systemUpdates.organizationId, ctx.orgId)))
      .returning();
    if (!row) throw notFound("Status update");
    const system = await tx.query.systems.findFirst({ where: eq(systems.id, systemId), columns: { name: true } });
    await recordAudit(tx, ctx, {
      action: "update",
      entityType: "system",
      entityId: systemId,
      summary: `Removed a status update from "${system?.name}"`,
      changes: { statusUpdateRemoved: { id: row.id, status: row.status, message: row.message } },
    });
  });
}
