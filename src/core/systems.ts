import { featureOff, featureOn, getFeatures, requireFeature } from "./features.ts";
import { and, asc, count, eq, inArray } from "drizzle-orm";
import { artifacts, people, systemOwners, systems, teams, useCaseSystems, useCases, vendors, systemLogos } from "../db/schema.ts";
import {
  label,
  systemInput,
  systemOwnerInput,
  systemSupportInput,
  type SystemInput,
  type SystemOwnerInput,
  type SystemSupportInput,
} from "../shared/domain.ts";
import { diff, recordAudit } from "./audit.ts";
import { canEditSystem, isAdmin, requireAdmin, requireSystemEditor } from "./authz.ts";
import type { Ctx } from "./context.ts";
import { badRequest, forbidden, mapDbError, notFound } from "./errors.ts";
import { personAccess } from "./people.ts";
import { textSearch } from "./util.ts";
import { visibleIn } from "./review.ts";
import { incidentsForSystem } from "./incidents.ts";
import { currentStatuses, listSystemUpdates } from "./status.ts";
import { resolveVendor } from "./vendors.ts";

const DUPLICATE = "A system with that name already exists";

async function ownersFor(ctx: Ctx, systemIds: string[]) {
  if (systemIds.length === 0) return [];
  return ctx.db
    .select({
      id: systemOwners.id,
      systemId: systemOwners.systemId,
      role: systemOwners.role,
      personId: people.id,
      name: people.name,
      email: people.email,
      access: personAccess,
    })
    .from(systemOwners)
    .innerJoin(people, eq(people.id, systemOwners.personId))
    .where(inArray(systemOwners.systemId, systemIds))
    .orderBy(asc(people.name));
}

export async function listSystems(
  ctx: Ctx,
  opts: { q?: string; lifecycle?: string; isPlatform?: boolean; kind?: string; vendorId?: string } = {},
) {
  const artifactCount = ctx.db
    .select({ systemId: artifacts.systemId, n: count().as("artifact_count") })
    .from(artifacts)
    .where(eq(artifacts.organizationId, ctx.orgId))
    .groupBy(artifacts.systemId)
    .as("ac");
  const useCaseCount = ctx.db
    .select({ systemId: useCaseSystems.systemId, n: count().as("use_case_count") })
    .from(useCaseSystems)
    .groupBy(useCaseSystems.systemId)
    .as("ucc");
  // With Services off, services stay in the database but out of sight.
  if (!(await featureOn(ctx, "services"))) {
    if (opts.kind === "service") throw featureOff("services");
    opts = { ...opts, kind: "system" };
  }
  const rows = await ctx.db
    .select({ system: systems, artifactCount: artifactCount.n, useCaseCount: useCaseCount.n })
    .from(systems)
    .leftJoin(artifactCount, eq(artifactCount.systemId, systems.id))
    .leftJoin(useCaseCount, eq(useCaseCount.systemId, systems.id))
    .where(
      and(
        eq(systems.organizationId, ctx.orgId),
        opts.lifecycle ? eq(systems.lifecycle, opts.lifecycle) : undefined,
        opts.isPlatform !== undefined ? eq(systems.isPlatform, opts.isPlatform) : undefined,
        opts.kind ? eq(systems.kind, opts.kind) : undefined,
        opts.vendorId ? eq(systems.vendorId, opts.vendorId) : undefined,
        textSearch(opts.q, systems.name, systems.vendor, systems.category, systems.description),
      ),
    )
    .orderBy(asc(systems.name));
  const ids = rows.map((r) => r.system.id);
  const [owners, statuses] = await Promise.all([ownersFor(ctx, ids), currentStatuses(ctx, ids)]);
  return rows.map((r) => ({
    ...r.system,
    artifactCount: r.artifactCount ?? 0,
    useCaseCount: r.useCaseCount ?? 0,
    owners: owners.filter((o) => o.systemId === r.system.id),
    /** The open status issue (degraded, outage, maintenance), or null when it's running normally. */
    currentStatus: statuses.get(r.system.id) ?? null,
  }));
}

export async function getSystem(ctx: Ctx, id: string) {
  const system = await ctx.db.query.systems.findFirst({
    where: and(eq(systems.id, id), eq(systems.organizationId, ctx.orgId)),
  });
  if (!system) throw notFound("System");
  const features = await getFeatures(ctx);
  if (system.kind === "service" && !features.services) throw featureOff("services");
  const [owners, linkedUseCases, systemArtifacts, updates, statuses, incidents, vendor] = await Promise.all([
    ownersFor(ctx, [id]),
    ctx.db
      .select({ useCase: useCases })
      .from(useCaseSystems)
      .innerJoin(useCases, eq(useCases.id, useCaseSystems.useCaseId))
      .where(and(eq(useCaseSystems.systemId, id), visibleIn(ctx, useCases)))
      .orderBy(asc(useCases.title)),
    ctx.db
      .select({ artifact: artifacts, ownerName: people.name })
      .from(artifacts)
      .leftJoin(people, eq(people.id, artifacts.ownerId))
      .where(and(eq(artifacts.systemId, id), visibleIn(ctx, artifacts)))
      .orderBy(asc(artifacts.name)),
    listSystemUpdates(ctx, id, 10),
    currentStatuses(ctx, [id]),
    incidentsForSystem(ctx, id),
    system.vendorId ? ctx.db.query.vendors.findFirst({ where: and(eq(vendors.id, system.vendorId), eq(vendors.organizationId, ctx.orgId)) }) : undefined,
  ]);
  const supportTeam = system.supportTeamId
    ? ((await ctx.db.query.teams.findFirst({ where: eq(teams.id, system.supportTeamId), columns: { id: true, name: true } })) ?? null)
    : null;
  return {
    ...system,
    supportTeam,
    /** The vendor, with its contact (someone at the vendor, like an account manager). */
    vendorRecord: vendor
      ? {
          id: vendor.id,
          name: vendor.name,
          website: vendor.website,
          statusPageUrl: vendor.statusPageUrl,
          securityUrl: vendor.securityUrl,
          contactName: vendor.contactName,
          contactEmail: vendor.contactEmail,
          contactPhone: vendor.contactPhone,
        }
      : null,
    /** The system's own status page, or its vendor's. */
    effectiveStatusPageUrl: system.statusPageUrl ?? vendor?.statusPageUrl ?? null,
    currentStatus: statuses.get(id) ?? null,
    updates,
    incidents: features.incidents ? incidents : [],
    /** Admins and this system's owners can change it; only admins can delete it. */
    canEdit: await canEditSystem(ctx, id),
    canDelete: isAdmin(ctx),
    hasUploadedLogo: !!(await ctx.db.select({ id: systemLogos.systemId }).from(systemLogos).where(eq(systemLogos.systemId, id)))[0],
    owners,
    useCases: features.use_cases ? linkedUseCases.map((r) => r.useCase) : [],
    artifacts: features.artifacts ? systemArtifacts.map((r) => ({ ...r.artifact, ownerName: r.ownerName })) : [],
  };
}

export async function createSystem(ctx: Ctx, input: SystemInput) {
  requireAdmin(ctx, "Only admins can add systems");
  const data = systemInput.parse(input);
  if (data.kind === "service") await requireFeature(ctx, "services");
  return ctx.db
    .transaction(async (tx) => {
      const vendor = await resolveVendor(tx, ctx, data);
      const [row] = await tx
        .insert(systems)
        .values({ ...data, ...vendor, kind: data.kind ?? "system", organizationId: ctx.orgId })
        .returning();
      await recordAudit(tx, ctx, {
        action: "create",
        entityType: "system",
        entityId: row!.id,
        summary: `Created ${row!.kind} "${row!.name}"`,
      });
      return row!;
    })
    .catch((e) => mapDbError(e, { unique: DUPLICATE }));
}

/**
 * Add many systems at once (picked from the catalog, or found in an identity
 * provider). Names already in Patch are skipped rather than failing the batch;
 * anything else invalid fails it all.
 */
export async function createSystems(ctx: Ctx, inputs: SystemInput[]) {
  requireAdmin(ctx, "Only admins can add systems");
  if (inputs.length > 500) throw badRequest("Add at most 500 systems at a time");
  const rows = inputs.map((i) => systemInput.parse(i));
  if (rows.some((r) => r.kind === "service")) await requireFeature(ctx, "services");
  return ctx.db.transaction(async (tx) => {
    const existing = await tx.select({ name: systems.name }).from(systems).where(eq(systems.organizationId, ctx.orgId));
    const taken = new Set(existing.map((r) => r.name.trim().toLowerCase()));
    const created: (typeof systems.$inferSelect)[] = [];
    const skipped: string[] = [];
    for (const data of rows) {
      const key = data.name.trim().toLowerCase();
      if (taken.has(key)) {
        skipped.push(data.name);
        continue;
      }
      taken.add(key);
      const vendor = await resolveVendor(tx, ctx, data);
      const [row] = await tx
        .insert(systems)
        .values({ ...data, ...vendor, kind: data.kind ?? "system", organizationId: ctx.orgId })
        .returning();
      await recordAudit(tx, ctx, { action: "create", entityType: "system", entityId: row!.id, summary: `Created ${row!.kind} "${row!.name}"` });
      created.push(row!);
    }
    return { created, skipped };
  });
}

export async function updateSystem(ctx: Ctx, id: string, input: SystemInput) {
  const data = systemInput.parse(input);
  return ctx.db
    .transaction(async (tx) => {
      const before = await tx.query.systems.findFirst({
        where: and(eq(systems.id, id), eq(systems.organizationId, ctx.orgId)),
      });
      if (!before) throw notFound("System");
      await requireSystemEditor(ctx, id, tx);
      const vendor = await resolveVendor(tx, ctx, data);
      const [row] = await tx
        .update(systems)
        .set({ ...data, ...vendor })
        .where(eq(systems.id, id))
        .returning();
      await recordAudit(tx, ctx, {
        action: "update",
        entityType: "system",
        entityId: id,
        summary: `Updated ${row!.kind} "${row!.name}"`,
        changes: diff(before, row!),
      });
      return row!;
    })
    .catch((e) => mapDbError(e, { unique: DUPLICATE }));
}

export async function deleteSystem(ctx: Ctx, id: string) {
  requireAdmin(ctx, "Only admins can delete systems");
  await ctx.db
    .transaction(async (tx) => {
      const [row] = await tx
        .delete(systems)
        .where(and(eq(systems.id, id), eq(systems.organizationId, ctx.orgId)))
        .returning();
      if (!row) throw notFound("System");
      await recordAudit(tx, ctx, {
        action: "delete",
        entityType: "system",
        entityId: id,
        summary: `Deleted ${row.kind} "${row.name}"`,
      });
    })
    .catch((e) =>
      mapDbError(e, {
        foreignKey: "This system still has artifacts. Move or delete them first.",
      }),
    );
}

export async function addSystemOwner(ctx: Ctx, systemId: string, input: SystemOwnerInput) {
  const data = systemOwnerInput.parse(input);
  return ctx.db
    .transaction(async (tx) => {
      const system = await tx.query.systems.findFirst({
        where: and(eq(systems.id, systemId), eq(systems.organizationId, ctx.orgId)),
      });
      if (!system) throw notFound("System");
      await requireSystemEditor(ctx, systemId, tx);
      const person = await tx.query.people.findFirst({
        where: and(eq(people.id, data.personId), eq(people.organizationId, ctx.orgId)),
      });
      if (!person) throw notFound("Person");
      const [row] = await tx
        .insert(systemOwners)
        .values({ organizationId: ctx.orgId, systemId, personId: person.id, role: data.role })
        .returning();
      await recordAudit(tx, ctx, {
        action: "update",
        entityType: "system",
        entityId: systemId,
        summary: `Added ${person.name} as ${label(data.role).toLowerCase()} of "${system.name}"`,
        changes: { owner: { personId: person.id, role: data.role } },
      });
      return row!;
    })
    .catch((e) => mapDbError(e, { unique: "That person already has that role on this system" }));
}

export async function removeSystemOwner(ctx: Ctx, systemId: string, ownershipId: string) {
  await ctx.db.transaction(async (tx) => {
    await requireSystemEditor(ctx, systemId, tx);
    const [row] = await tx
      .delete(systemOwners)
      .where(
        and(
          eq(systemOwners.id, ownershipId),
          eq(systemOwners.systemId, systemId),
          eq(systemOwners.organizationId, ctx.orgId),
        ),
      )
      .returning();
    if (!row) throw notFound("Owner");
    const [person, system] = await Promise.all([
      tx.query.people.findFirst({ where: eq(people.id, row.personId) }),
      tx.query.systems.findFirst({ where: eq(systems.id, systemId) }),
    ]);
    await recordAudit(tx, ctx, {
      action: "update",
      entityType: "system",
      entityId: systemId,
      summary: `Removed ${person?.name ?? "owner"} as ${label(row.role).toLowerCase()} of "${system?.name}"`,
      changes: { ownerRemoved: { personId: row.personId, role: row.role } },
    });
  });
}

/** Set or remove where people go for help with a system: an email address or a request form. */
export async function setSystemSupport(ctx: Ctx, id: string, input: SystemSupportInput) {
  const data = systemSupportInput.parse(input);
  return ctx.db.transaction(async (tx) => {
    const before = await tx.query.systems.findFirst({
      where: and(eq(systems.id, id), eq(systems.organizationId, ctx.orgId)),
    });
    if (!before) throw notFound("System");
    if (!(await canEditSystem(ctx, id, tx))) {
      throw forbidden("Only admins and this system's owners can change how people get help with it");
    }
    if (data.supportTeamId) {
      const team = await tx.query.teams.findFirst({
        where: and(eq(teams.id, data.supportTeamId), eq(teams.organizationId, ctx.orgId)),
      });
      if (!team) throw badRequest("Choose a team from your organization", { fields: { teamId: "Team not found" } });
    }
    const [row] = await tx.update(systems).set(data).where(eq(systems.id, id)).returning();
    await recordAudit(tx, ctx, {
      action: "update",
      entityType: "system",
      entityId: id,
      summary: data.supportKind
        ? `Set how to get help with "${row!.name}" (${data.supportKind === "email" ? "email" : "request form"})`
        : `Removed the support route for "${row!.name}"`,
      changes: diff(before, row!),
    });
    return row!;
  });
}
