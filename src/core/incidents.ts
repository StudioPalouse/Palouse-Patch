import { and, asc, count, desc, eq, ne, sql } from "drizzle-orm";
import { incidentImpacts, securityIncidents, systems, vendors } from "../db/schema.ts";
import { incidentImpactInput, incidentInput, label, type IncidentImpactInput, type IncidentInput } from "../shared/domain.ts";
import { diff, recordAudit } from "./audit.ts";
import { canEditSystem, isAdmin, ownedSystemIds, requireAdmin } from "./authz.ts";
import type { Ctx, Tx } from "./context.ts";
import { badRequest, forbidden, notFound } from "./errors.ts";
import { textSearch } from "./util.ts";

/**
 * Security incidents: admins log them (often a public incident at a vendor),
 * then each affected system gets an impact row saying whether it's affected
 * and what the vendor said. Owners keep the impact on their own systems up to date.
 */

async function checkVendor(tx: Tx, ctx: Ctx, vendorId: string | null) {
  if (!vendorId) return null;
  const v = await tx.query.vendors.findFirst({ where: and(eq(vendors.id, vendorId), eq(vendors.organizationId, ctx.orgId)) });
  if (!v) throw badRequest("Choose a vendor from your organization", { fields: { vendorId: "Vendor not found" } });
  return v;
}

const newestFirst = [sql`${securityIncidents.occurredOn} desc nulls last`, desc(securityIncidents.createdAt)];

export async function listIncidents(ctx: Ctx, opts: { q?: string; status?: string; open?: boolean; vendorId?: string } = {}) {
  const counts = ctx.db
    .select({
      incidentId: incidentImpacts.incidentId,
      systemCount: count().as("system_count"),
      affectedCount: sql<number>`(count(*) filter (where ${incidentImpacts.impact} = 'affected'))::int`.as("affected_count"),
      unknownCount: sql<number>`(count(*) filter (where ${incidentImpacts.impact} = 'unknown'))::int`.as("unknown_count"),
    })
    .from(incidentImpacts)
    .where(eq(incidentImpacts.organizationId, ctx.orgId))
    .groupBy(incidentImpacts.incidentId)
    .as("ic");
  const rows = await ctx.db
    .select({ incident: securityIncidents, vendorName: vendors.name, systemCount: counts.systemCount, affectedCount: counts.affectedCount, unknownCount: counts.unknownCount })
    .from(securityIncidents)
    .leftJoin(vendors, eq(vendors.id, securityIncidents.vendorId))
    .leftJoin(counts, eq(counts.incidentId, securityIncidents.id))
    .where(
      and(
        eq(securityIncidents.organizationId, ctx.orgId),
        opts.status ? eq(securityIncidents.status, opts.status) : undefined,
        opts.open ? ne(securityIncidents.status, "resolved") : undefined,
        opts.vendorId ? eq(securityIncidents.vendorId, opts.vendorId) : undefined,
        textSearch(opts.q, securityIncidents.title, securityIncidents.description, securityIncidents.references),
      ),
    )
    .orderBy(...newestFirst);
  return rows.map((r) => ({
    ...r.incident,
    vendorName: r.vendorName,
    systemCount: r.systemCount ?? 0,
    affectedCount: r.affectedCount ?? 0,
    /** Systems nobody has assessed yet. */
    unknownCount: r.unknownCount ?? 0,
  }));
}

export async function getIncident(ctx: Ctx, id: string) {
  const [row] = await ctx.db
    .select({ incident: securityIncidents, vendor: { id: vendors.id, name: vendors.name, statusPageUrl: vendors.statusPageUrl, securityUrl: vendors.securityUrl } })
    .from(securityIncidents)
    .leftJoin(vendors, eq(vendors.id, securityIncidents.vendorId))
    .where(and(eq(securityIncidents.id, id), eq(securityIncidents.organizationId, ctx.orgId)));
  if (!row) throw notFound("Incident");
  const impacts = await ctx.db
    .select({
      impact: incidentImpacts,
      systemName: systems.name,
      systemKind: systems.kind,
      criticality: systems.criticality,
    })
    .from(incidentImpacts)
    .innerJoin(systems, eq(systems.id, incidentImpacts.systemId))
    .where(eq(incidentImpacts.incidentId, id))
    .orderBy(asc(systems.name));
  const admin = isAdmin(ctx);
  const owned = admin ? new Set<string>() : await ownedSystemIds(ctx);
  return {
    ...row.incident,
    vendor: row.vendor?.id ? row.vendor : null,
    /** Only admins change the incident itself. */
    canEdit: admin,
    /** Admins, and owners of any system, can add their systems to the incident. */
    canAddImpact: admin || owned.size > 0,
    impacts: impacts.map((r) => ({
      ...r.impact,
      systemName: r.systemName,
      systemKind: r.systemKind,
      criticality: r.criticality,
      canEdit: admin || owned.has(r.impact.systemId),
    })),
  };
}

/** Incidents touching one system, newest first, for its page. */
export async function incidentsForSystem(ctx: Ctx, systemId: string) {
  const rows = await ctx.db
    .select({
      id: securityIncidents.id,
      title: securityIncidents.title,
      severity: securityIncidents.severity,
      status: securityIncidents.status,
      occurredOn: securityIncidents.occurredOn,
      impact: incidentImpacts.impact,
      vendorResponse: incidentImpacts.vendorResponse,
    })
    .from(incidentImpacts)
    .innerJoin(securityIncidents, eq(securityIncidents.id, incidentImpacts.incidentId))
    .where(and(eq(incidentImpacts.systemId, systemId), eq(incidentImpacts.organizationId, ctx.orgId)))
    .orderBy(...newestFirst);
  return rows;
}

/**
 * Log an incident. When it names a vendor, each of that vendor's systems that
 * isn't retired is added with impact "unknown", ready for its owners to assess.
 */
export async function createIncident(ctx: Ctx, input: IncidentInput) {
  requireAdmin(ctx, "Only admins can log security incidents");
  const data = incidentInput.parse(input);
  return ctx.db.transaction(async (tx) => {
    await checkVendor(tx, ctx, data.vendorId);
    const [row] = await tx
      .insert(securityIncidents)
      .values({ ...data, organizationId: ctx.orgId, resolvedAt: data.status === "resolved" ? new Date() : null })
      .returning();
    let added = 0;
    if (data.vendorId) {
      const vendorSystems = await tx
        .select({ id: systems.id })
        .from(systems)
        .where(and(eq(systems.vendorId, data.vendorId), eq(systems.organizationId, ctx.orgId), ne(systems.lifecycle, "retired")));
      if (vendorSystems.length) {
        await tx.insert(incidentImpacts).values(vendorSystems.map((s) => ({ organizationId: ctx.orgId, incidentId: row!.id, systemId: s.id })));
        added = vendorSystems.length;
      }
    }
    await recordAudit(tx, ctx, {
      action: "create",
      entityType: "incident",
      entityId: row!.id,
      summary: `Logged security incident "${row!.title}"${added ? ` (${added} ${added === 1 ? "system" : "systems"} to assess)` : ""}`,
    });
    return row!;
  });
}

export async function updateIncident(ctx: Ctx, id: string, input: IncidentInput) {
  requireAdmin(ctx, "Only admins can change security incidents");
  const data = incidentInput.parse(input);
  return ctx.db.transaction(async (tx) => {
    const before = await tx.query.securityIncidents.findFirst({ where: and(eq(securityIncidents.id, id), eq(securityIncidents.organizationId, ctx.orgId)) });
    if (!before) throw notFound("Incident");
    await checkVendor(tx, ctx, data.vendorId);
    const resolvedAt = data.status === "resolved" ? (before.resolvedAt ?? new Date()) : null;
    const [row] = await tx.update(securityIncidents).set({ ...data, resolvedAt }).where(eq(securityIncidents.id, id)).returning();
    await recordAudit(tx, ctx, {
      action: "update",
      entityType: "incident",
      entityId: id,
      summary:
        before.status !== row!.status ? `Marked incident "${row!.title}" ${label(row!.status).toLowerCase()}` : `Updated incident "${row!.title}"`,
      changes: diff(before, row!),
    });
    return row!;
  });
}

export async function deleteIncident(ctx: Ctx, id: string) {
  requireAdmin(ctx, "Only admins can delete security incidents");
  await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .delete(securityIncidents)
      .where(and(eq(securityIncidents.id, id), eq(securityIncidents.organizationId, ctx.orgId)))
      .returning();
    if (!row) throw notFound("Incident");
    await recordAudit(tx, ctx, { action: "delete", entityType: "incident", entityId: id, summary: `Deleted security incident "${row.title}"` });
  });
}

/** Add a system to an incident, or update how it's affected. Admins and the system's owners can. */
export async function setIncidentImpact(ctx: Ctx, incidentId: string, systemId: string, input: IncidentImpactInput) {
  const data = incidentImpactInput.parse(input);
  return ctx.db.transaction(async (tx) => {
    const [incident, system] = await Promise.all([
      tx.query.securityIncidents.findFirst({ where: and(eq(securityIncidents.id, incidentId), eq(securityIncidents.organizationId, ctx.orgId)) }),
      tx.query.systems.findFirst({ where: and(eq(systems.id, systemId), eq(systems.organizationId, ctx.orgId)) }),
    ]);
    if (!incident) throw notFound("Incident");
    if (!system) throw notFound("System");
    if (!(await canEditSystem(ctx, systemId, tx))) throw forbidden(`Only admins and the owners of ${system.name} can record its impact`);
    const before = await tx.query.incidentImpacts.findFirst({
      where: and(eq(incidentImpacts.incidentId, incidentId), eq(incidentImpacts.systemId, systemId)),
    });
    const [row] = await tx
      .insert(incidentImpacts)
      .values({ organizationId: ctx.orgId, incidentId, systemId, ...data })
      .onConflictDoUpdate({ target: [incidentImpacts.incidentId, incidentImpacts.systemId], set: { ...data, updatedAt: new Date() } })
      .returning();
    const summary = `${system.name}: ${label(data.impact).toLowerCase()}`;
    await recordAudit(tx, ctx, {
      action: "update",
      entityType: "incident",
      entityId: incidentId,
      summary: before ? `Updated impact on "${incident.title}" (${summary})` : `Added ${system.name} to "${incident.title}" (${label(data.impact).toLowerCase()})`,
      changes: before ? { systemId, ...diff(before, row!) } : { systemId, impact: data.impact },
    });
    return row!;
  });
}

export async function removeIncidentImpact(ctx: Ctx, incidentId: string, systemId: string) {
  await ctx.db.transaction(async (tx) => {
    if (!(await canEditSystem(ctx, systemId, tx))) throw forbidden("Only admins and the system's owners can remove it from an incident");
    const [row] = await tx
      .delete(incidentImpacts)
      .where(
        and(eq(incidentImpacts.incidentId, incidentId), eq(incidentImpacts.systemId, systemId), eq(incidentImpacts.organizationId, ctx.orgId)),
      )
      .returning();
    if (!row) throw notFound("Impact");
    const [incident, system] = await Promise.all([
      tx.query.securityIncidents.findFirst({ where: eq(securityIncidents.id, incidentId), columns: { title: true } }),
      tx.query.systems.findFirst({ where: eq(systems.id, systemId), columns: { name: true } }),
    ]);
    await recordAudit(tx, ctx, {
      action: "update",
      entityType: "incident",
      entityId: incidentId,
      summary: `Removed ${system?.name} from "${incident?.title}"`,
      changes: { systemRemoved: systemId },
    });
  });
}
