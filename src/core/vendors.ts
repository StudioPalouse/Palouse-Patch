import { CATALOG_VENDORS } from "../shared/catalog.ts";
import { matchVendor } from "../shared/vendor-match.ts";
import { and, asc, count, eq, ne, sql } from "drizzle-orm";
import { securityIncidents, systems, vendors } from "../db/schema.ts";
import { vendorInput, type VendorInput } from "../shared/domain.ts";
import { diff, recordAudit } from "./audit.ts";
import { isAdmin, requireAdmin } from "./authz.ts";
import type { Ctx, Tx } from "./context.ts";
import { badRequest, mapDbError, notFound } from "./errors.ts";
import { currentStatuses } from "./status.ts";
import { textSearch } from "./util.ts";

const DUPLICATE = "A vendor with that name already exists";

export async function listVendors(ctx: Ctx, opts: { q?: string } = {}) {
  const systemCount = ctx.db
    .select({ vendorId: systems.vendorId, n: count().as("system_count") })
    .from(systems)
    .where(eq(systems.organizationId, ctx.orgId))
    .groupBy(systems.vendorId)
    .as("sc");
  const openIncidents = ctx.db
    .select({ vendorId: securityIncidents.vendorId, n: count().as("open_incident_count") })
    .from(securityIncidents)
    .where(and(eq(securityIncidents.organizationId, ctx.orgId), ne(securityIncidents.status, "resolved")))
    .groupBy(securityIncidents.vendorId)
    .as("oi");
  const rows = await ctx.db
    .select({ vendor: vendors, systemCount: systemCount.n, openIncidentCount: openIncidents.n })
    .from(vendors)
    .leftJoin(systemCount, eq(systemCount.vendorId, vendors.id))
    .leftJoin(openIncidents, eq(openIncidents.vendorId, vendors.id))
    .where(and(eq(vendors.organizationId, ctx.orgId), textSearch(opts.q, vendors.name, vendors.contactName, vendors.notes)))
    .orderBy(asc(vendors.name));
  return rows.map((r) => ({ ...r.vendor, systemCount: r.systemCount ?? 0, openIncidentCount: r.openIncidentCount ?? 0 }));
}

export async function getVendor(ctx: Ctx, id: string) {
  const vendor = await ctx.db.query.vendors.findFirst({ where: and(eq(vendors.id, id), eq(vendors.organizationId, ctx.orgId)) });
  if (!vendor) throw notFound("Vendor");
  const [vendorSystems, incidents] = await Promise.all([
    ctx.db
      .select({ id: systems.id, name: systems.name, kind: systems.kind, lifecycle: systems.lifecycle, criticality: systems.criticality })
      .from(systems)
      .where(and(eq(systems.vendorId, id), eq(systems.organizationId, ctx.orgId)))
      .orderBy(asc(systems.name)),
    ctx.db
      .select({
        id: securityIncidents.id,
        title: securityIncidents.title,
        severity: securityIncidents.severity,
        status: securityIncidents.status,
        occurredOn: securityIncidents.occurredOn,
      })
      .from(securityIncidents)
      .where(and(eq(securityIncidents.vendorId, id), eq(securityIncidents.organizationId, ctx.orgId)))
      .orderBy(sql`${securityIncidents.occurredOn} desc nulls last`, sql`${securityIncidents.createdAt} desc`),
  ]);
  const statuses = await currentStatuses(
    ctx,
    vendorSystems.map((s) => s.id),
  );
  return {
    ...vendor,
    canEdit: isAdmin(ctx),
    systems: vendorSystems.map((s) => ({ ...s, currentStatus: statuses.get(s.id) ?? null })),
    incidents,
  };
}

export async function createVendor(ctx: Ctx, input: VendorInput) {
  requireAdmin(ctx, "Only admins can add vendors");
  const data = vendorInput.parse(input);
  return ctx.db
    .transaction(async (tx) => {
      const [row] = await tx.insert(vendors).values({ ...data, organizationId: ctx.orgId }).returning();
      await recordAudit(tx, ctx, { action: "create", entityType: "vendor", entityId: row!.id, summary: `Added vendor "${row!.name}"` });
      return row!;
    })
    .catch((e) => mapDbError(e, { unique: DUPLICATE }));
}

export async function updateVendor(ctx: Ctx, id: string, input: VendorInput) {
  requireAdmin(ctx, "Only admins can change vendors");
  const data = vendorInput.parse(input);
  return ctx.db
    .transaction(async (tx) => {
      const before = await tx.query.vendors.findFirst({ where: and(eq(vendors.id, id), eq(vendors.organizationId, ctx.orgId)) });
      if (!before) throw notFound("Vendor");
      const [row] = await tx.update(vendors).set(data).where(eq(vendors.id, id)).returning();
      // Systems keep a copy of the vendor's name for search and lists.
      if (before.name !== row!.name) await tx.update(systems).set({ vendor: row!.name }).where(eq(systems.vendorId, id));
      await recordAudit(tx, ctx, {
        action: "update",
        entityType: "vendor",
        entityId: id,
        summary: `Updated vendor "${row!.name}"`,
        changes: diff(before, row!),
      });
      return row!;
    })
    .catch((e) => mapDbError(e, { unique: DUPLICATE }));
}

/** Deleting a vendor keeps its systems and incidents; they just no longer name a vendor. */
export async function deleteVendor(ctx: Ctx, id: string) {
  requireAdmin(ctx, "Only admins can delete vendors");
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(systems)
      .set({ vendor: null, vendorId: null })
      .where(and(eq(systems.vendorId, id), eq(systems.organizationId, ctx.orgId)));
    const [row] = await tx.delete(vendors).where(and(eq(vendors.id, id), eq(vendors.organizationId, ctx.orgId))).returning();
    if (!row) throw notFound("Vendor");
    await recordAudit(tx, ctx, { action: "delete", entityType: "vendor", entityId: id, summary: `Deleted vendor "${row.name}"` });
  });
}

/**
 * Work out a system's vendor from what was sent: a vendor id, or a name. A name
 * Patch doesn't know yet adds the vendor, so naming "Microsoft" on a new system
 * just works and links it to the same record as Teams and Copilot. Only admins
 * add vendors, unless `allowCreate` says otherwise (a request the AI council approved).
 */
export async function resolveVendor(
  tx: Tx,
  ctx: Ctx,
  input: { vendorId: string | null; vendor: string | null },
  { allowCreate = isAdmin(ctx) }: { allowCreate?: boolean } = {},
): Promise<{ vendorId: string | null; vendor: string | null }> {
  if (input.vendorId) {
    const v = await tx.query.vendors.findFirst({ where: and(eq(vendors.id, input.vendorId), eq(vendors.organizationId, ctx.orgId)) });
    if (!v) throw badRequest("Choose a vendor from your organization", { fields: { vendorId: "Vendor not found" } });
    return { vendorId: v.id, vendor: v.name };
  }
  if (!input.vendor) return { vendorId: null, vendor: null };
  // "Microsoft Corporation" and "microsoft, inc." are the Microsoft already here.
  const known = await tx.select({ id: vendors.id, name: vendors.name }).from(vendors).where(eq(vendors.organizationId, ctx.orgId));
  const existing = matchVendor(input.vendor, known).exact;
  if (existing) return { vendorId: existing.id, vendor: existing.name };
  if (!allowCreate) {
    throw badRequest(`"${input.vendor}" isn't a vendor in Patch yet. Choose an existing vendor, or ask an admin to add it.`, {
      fields: { vendor: "Choose an existing vendor" },
    });
  }
  // A vendor from the catalog keeps the catalog's spelling ("microsoft" → Microsoft).
  const name = matchVendor(input.vendor, CATALOG_VENDORS.map((n) => ({ name: n }))).exact?.name ?? input.vendor;
  const [created] = await tx.insert(vendors).values({ organizationId: ctx.orgId, name }).returning();
  await recordAudit(tx, ctx, { action: "create", entityType: "vendor", entityId: created!.id, summary: `Added vendor "${created!.name}"` });
  return { vendorId: created!.id, vendor: created!.name };
}
