import { slugProblem } from "../shared/org-slug.ts";
import { and, asc, count, desc, eq, inArray, max, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "../db/client.ts";
import {
  aiRequests,
  artifacts,
  auditEvents,
  invitation,
  member,
  oauthAccessToken,
  oauthConsent,
  oauthRefreshToken,
  organization,
  organizationSuspensions,
  people,
  platformAdmins,
  platformAudit,
  session,
  systems,
  useCases,
  user,
} from "../db/schema.ts";
import * as aiRequestsCore from "./ai-requests.ts";
import * as artifactsCore from "./artifacts.ts";
import { recordAudit } from "./audit.ts";
import { readOnlyDb, type Ctx, type OrgRole } from "./context.ts";
import { badRequest, conflict, forbidden, notFound } from "./errors.ts";
import * as peopleCore from "./people.ts";
import * as systemsCore from "./systems.ts";
import * as useCasesCore from "./use-cases.ts";

/**
 * The admin center: master admins see every organization on this Patch
 * install and manage them. Master admins are the addresses in
 * PATCH_PLATFORM_ADMINS plus those added in the admin center, and must have a
 * verified email address. Everything they do (and every catalog they look at)
 * goes into platform_audit; changes to an org also show in its own activity.
 */

export type PlatformCtx = { db: DB; userId: string; email: string; label: string; bootstrapEmails: string[] };

export const SUSPENDED_MESSAGE = "This organization is suspended. Contact Patch support.";

/** Whether this user may use the admin center. */
export async function platformAccess(
  db: DB,
  u: { email: string; emailVerified: boolean },
  bootstrapEmails: string[],
): Promise<"ok" | "unverified" | "not_admin"> {
  const email = u.email.toLowerCase();
  let listed = bootstrapEmails.includes(email);
  if (!listed) {
    const [row] = await db
      .select({ id: platformAdmins.id })
      .from(platformAdmins)
      .where(eq(sql`lower(${platformAdmins.email})`, email));
    listed = !!row;
  }
  if (!listed) return "not_admin";
  // Without a verified address, anyone could sign up with an admin's email.
  return u.emailVerified ? "ok" : "unverified";
}

export async function isOrgSuspended(db: DB, orgId: string) {
  const [row] = await db
    .select({ id: organizationSuspensions.organizationId })
    .from(organizationSuspensions)
    .where(eq(organizationSuspensions.organizationId, orgId));
  return !!row;
}

async function log(
  p: PlatformCtx,
  action: string,
  summary: string,
  org?: { id: string; name: string } | null,
  details?: Record<string, unknown>,
) {
  await p.db.insert(platformAudit).values({
    actorUserId: p.userId,
    actorLabel: p.label,
    action,
    organizationId: org?.id ?? null,
    organizationName: org?.name ?? null,
    summary,
    details: details ?? null,
  });
}

/** A core context for acting inside an org as a master admin; its activity shows "(Patch admin)". */
function orgCtx(p: PlatformCtx, orgId: string, readOnly = false): Ctx {
  return {
    db: readOnly ? readOnlyDb(p.db, "The admin center's catalog view is read-only") : p.db,
    orgId,
    role: readOnly ? "member" : "owner",
    actor: { type: "user", userId: p.userId, label: `${p.label} (Patch admin)` },
    ...(readOnly ? { readOnly } : {}),
  };
}

async function loadOrg(p: PlatformCtx, id: string) {
  const [org] = await p.db.select().from(organization).where(eq(organization.id, id));
  if (!org) throw notFound("Organization");
  return org;
}

const countBy = async (p: PlatformCtx, table: typeof systems | typeof useCases | typeof artifacts | typeof aiRequests | typeof people) => {
  const rows = await p.db.select({ orgId: table.organizationId, n: count() }).from(table).groupBy(table.organizationId);
  return new Map(rows.map((r) => [r.orgId, r.n]));
};

export async function listOrgs(p: PlatformCtx) {
  const orgs = await p.db.select().from(organization).orderBy(desc(organization.createdAt));
  const [members, sys, ucs, arts, reqs, activity, suspended] = await Promise.all([
    p.db.select({ orgId: member.organizationId, n: count() }).from(member).groupBy(member.organizationId),
    countBy(p, systems),
    countBy(p, useCases),
    countBy(p, artifacts),
    countBy(p, aiRequests),
    p.db.select({ orgId: auditEvents.organizationId, at: max(auditEvents.createdAt) }).from(auditEvents).groupBy(auditEvents.organizationId),
    p.db.select().from(organizationSuspensions),
  ]);
  const memberCount = new Map(members.map((r) => [r.orgId, r.n]));
  const lastActivity = new Map(activity.map((r) => [r.orgId, r.at]));
  const suspension = new Map(suspended.map((s) => [s.organizationId, s]));
  return orgs.map((o) => ({
    id: o.id,
    name: o.name,
    slug: o.slug,
    createdAt: o.createdAt,
    members: memberCount.get(o.id) ?? 0,
    systems: sys.get(o.id) ?? 0,
    useCases: ucs.get(o.id) ?? 0,
    artifacts: arts.get(o.id) ?? 0,
    aiRequests: reqs.get(o.id) ?? 0,
    lastActivityAt: lastActivity.get(o.id) ?? null,
    suspendedAt: suspension.get(o.id)?.createdAt ?? null,
  }));
}

export async function getOrg(p: PlatformCtx, id: string) {
  const org = await loadOrg(p, id);
  const [members, invitations, [suspension]] = await Promise.all([
    p.db
      .select({ id: member.id, userId: user.id, name: user.name, email: user.email, role: member.role, joinedAt: member.createdAt })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(eq(member.organizationId, id))
      .orderBy(asc(user.name)),
    p.db
      .select({ id: invitation.id, email: invitation.email, role: invitation.role, expiresAt: invitation.expiresAt })
      .from(invitation)
      .where(and(eq(invitation.organizationId, id), eq(invitation.status, "pending")))
      .orderBy(asc(invitation.email)),
    p.db.select().from(organizationSuspensions).where(eq(organizationSuspensions.organizationId, id)),
  ]);
  const summary = (await listOrgs(p)).find((o) => o.id === id)!;
  return { ...summary, members, invitations, suspension: suspension ?? null, metadata: org.metadata };
}

const orgEditInput = z.object({
  name: z.string().trim().min(1, "Required").max(200),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(1, "Required")
    .superRefine((slug, ctx) => {
      const problem = slugProblem(slug);
      if (problem) ctx.addIssue({ code: "custom", message: problem });
    }),
});

export async function updateOrg(p: PlatformCtx, id: string, input: z.input<typeof orgEditInput>) {
  const data = orgEditInput.parse(input);
  const before = await loadOrg(p, id);
  const [taken] = await p.db
    .select({ id: organization.id })
    .from(organization)
    .where(and(eq(organization.slug, data.slug), sql`${organization.id} <> ${id}`));
  if (taken) throw conflict("Another organization already uses that slug");
  await p.db.transaction(async (tx) => {
    await tx.update(organization).set(data).where(eq(organization.id, id));
    await recordAudit(tx, orgCtx(p, id), {
      action: "update",
      entityType: "organization",
      entityId: id,
      summary: `Renamed the organization to "${data.name}"`,
      changes: { name: { from: before.name, to: data.name }, slug: { from: before.slug, to: data.slug } },
    });
  });
  await log(p, "org.update", `Changed "${before.name}" to "${data.name}" (${data.slug})`, { id, name: data.name });
}

export async function suspendOrg(p: PlatformCtx, id: string, reason?: string | null) {
  const org = await loadOrg(p, id);
  if (await isOrgSuspended(p.db, id)) throw conflict("This organization is already suspended");
  const note = reason?.trim() || null;
  await p.db.insert(organizationSuspensions).values({ organizationId: id, reason: note, suspendedByUserId: p.userId });
  await log(p, "org.suspend", `Suspended "${org.name}"${note ? `: ${note}` : ""}`, org);
}

export async function reactivateOrg(p: PlatformCtx, id: string) {
  const org = await loadOrg(p, id);
  const deleted = await p.db.delete(organizationSuspensions).where(eq(organizationSuspensions.organizationId, id)).returning();
  if (deleted.length === 0) throw conflict("This organization isn't suspended");
  await log(p, "org.reactivate", `Reactivated "${org.name}"`, org);
}

/** Permanently delete an org and everything in it. The caller must type its exact name. */
export async function deleteOrg(p: PlatformCtx, id: string, confirmName: string) {
  const org = await loadOrg(p, id);
  if (confirmName !== org.name) throw badRequest(`Type the organization's name, "${org.name}", to confirm`);
  await p.db.transaction(async (tx) => {
    // OAuth grants reference the org by id only (no foreign key).
    await tx.delete(oauthAccessToken).where(eq(oauthAccessToken.referenceId, id));
    await tx.delete(oauthRefreshToken).where(eq(oauthRefreshToken.referenceId, id));
    await tx.delete(oauthConsent).where(eq(oauthConsent.referenceId, id));
    await tx.update(session).set({ activeOrganizationId: null }).where(eq(session.activeOrganizationId, id));
    // Patch's tables and Better Auth's member/invitation rows cascade from the org.
    await tx.delete(organization).where(eq(organization.id, id));
  });
  await log(p, "org.delete", `Deleted "${org.name}" and all its data`, org);
}

const ROLES = ["owner", "admin", "member"] as const;
const ROLE_LABEL: Record<OrgRole, string> = { owner: "Owner", admin: "Admin", member: "User" };

async function adminCount(p: PlatformCtx, orgId: string) {
  const [row] = await p.db
    .select({ n: count() })
    .from(member)
    .where(and(eq(member.organizationId, orgId), inArray(member.role, ["owner", "admin"])));
  return row?.n ?? 0;
}

async function loadMember(p: PlatformCtx, orgId: string, memberId: string) {
  const [row] = await p.db
    .select({ id: member.id, role: member.role, userId: user.id, name: user.name, email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.id, memberId), eq(member.organizationId, orgId)));
  if (!row) throw notFound("Member");
  return row;
}

export async function setMemberRole(p: PlatformCtx, orgId: string, memberId: string, role: string) {
  const next = z.enum(ROLES).parse(role);
  const org = await loadOrg(p, orgId);
  const m = await loadMember(p, orgId, memberId);
  if (m.role === next) return;
  if (next === "member" && m.role !== "member" && (await adminCount(p, orgId)) <= 1)
    throw conflict("An organization needs at least one admin. Make someone else an admin first.");
  await p.db.transaction(async (tx) => {
    await tx.update(member).set({ role: next }).where(eq(member.id, memberId));
    await recordAudit(tx, orgCtx(p, orgId), {
      action: "update",
      entityType: "member",
      entityId: m.userId,
      summary: `Changed ${m.name}'s role to ${ROLE_LABEL[next]}`,
      changes: { role: { from: m.role, to: next } },
    });
  });
  await log(p, "member.role", `Changed ${m.name} (${m.email}) to ${ROLE_LABEL[next]} in "${org.name}"`, org);
}

export async function removeMember(p: PlatformCtx, orgId: string, memberId: string) {
  const org = await loadOrg(p, orgId);
  const m = await loadMember(p, orgId, memberId);
  if (m.role !== "member" && (await adminCount(p, orgId)) <= 1)
    throw conflict("This is the organization's only admin. Make someone else an admin first.");
  await p.db.transaction(async (tx) => {
    await tx.delete(member).where(eq(member.id, memberId));
    // Their apps lose access to this org too.
    await tx.delete(oauthConsent).where(and(eq(oauthConsent.userId, m.userId), eq(oauthConsent.referenceId, orgId)));
    await recordAudit(tx, orgCtx(p, orgId), {
      action: "delete",
      entityType: "member",
      entityId: m.userId,
      summary: `Removed ${m.name} from the organization`,
    });
  });
  await log(p, "member.remove", `Removed ${m.name} (${m.email}) from "${org.name}"`, org);
}

/** Add someone who already has a Patch account. (People without one are invited from the org's own Settings.) */
export async function addMember(p: PlatformCtx, orgId: string, input: { email: string; role: string }) {
  const email = z.string().trim().toLowerCase().email("Enter an email address").parse(input.email);
  const role = z.enum(ROLES).parse(input.role);
  const org = await loadOrg(p, orgId);
  const [u] = await p.db.select().from(user).where(eq(sql`lower(${user.email})`, email));
  if (!u) throw badRequest("Nobody has a Patch account with that email yet. Ask them to sign up first, or invite them from the organization's Settings.");
  const [existing] = await p.db.select({ id: member.id }).from(member).where(and(eq(member.organizationId, orgId), eq(member.userId, u.id)));
  if (existing) throw conflict(`${u.name} is already a member`);
  await p.db.transaction(async (tx) => {
    await tx.insert(member).values({ id: crypto.randomUUID(), organizationId: orgId, userId: u.id, role, createdAt: new Date() });
    await peopleCore.linkMemberToPerson(tx, orgId, u);
    await recordAudit(tx, orgCtx(p, orgId), {
      action: "create",
      entityType: "member",
      entityId: u.id,
      summary: `Added ${u.name} as ${ROLE_LABEL[role]}`,
    });
  });
  await log(p, "member.add", `Added ${u.name} (${u.email}) to "${org.name}" as ${ROLE_LABEL[role]}`, org);
}

/** A read-only look at an org's catalog. Every view is logged. */
export async function orgCatalog(p: PlatformCtx, orgId: string) {
  const org = await loadOrg(p, orgId);
  const ctx = orgCtx(p, orgId, true);
  const [sys, ucs, arts, ppl, reqs] = await Promise.all([
    systemsCore.listSystems(ctx),
    useCasesCore.listUseCases(ctx),
    artifactsCore.listArtifacts(ctx),
    peopleCore.listPeople(ctx),
    aiRequestsCore.listRequests(ctx),
  ]);
  await log(p, "org.view_catalog", `Viewed the catalog of "${org.name}"`, org);
  return {
    systems: sys.map((s) => ({ id: s.id, name: s.name, vendor: s.vendor, lifecycle: s.lifecycle, criticality: s.criticality, owners: s.owners.map((o) => o.name) })),
    useCases: ucs.map((u) => ({ id: u.id, title: u.title, status: u.status, reviewStatus: u.reviewStatus, systems: u.systems.map((s) => s.name) })),
    artifacts: arts.map((a) => ({ id: a.id, name: a.name, type: a.type, status: a.status, reviewStatus: a.reviewStatus, systemName: a.systemName })),
    people: ppl.map((x) => ({ id: x.id, name: x.name, email: x.email, title: x.title, teamName: x.teamName, access: x.access })),
    aiRequests: reqs.map((r) => ({ id: r.id, title: r.title, status: r.status, riskTier: r.riskTier })),
  };
}

export async function listAdmins(p: PlatformCtx) {
  const added = await p.db
    .select({ id: platformAdmins.id, email: platformAdmins.email, createdAt: platformAdmins.createdAt, addedBy: user.name })
    .from(platformAdmins)
    .leftJoin(user, eq(user.id, platformAdmins.addedByUserId))
    .orderBy(asc(platformAdmins.email));
  return {
    // Set on the server; can't be removed here.
    fromConfig: p.bootstrapEmails,
    added: added.filter((a) => !p.bootstrapEmails.includes(a.email.toLowerCase())),
  };
}

export async function addAdmin(p: PlatformCtx, emailInput: string) {
  const email = z.string().trim().toLowerCase().email("Enter an email address").parse(emailInput);
  if (p.bootstrapEmails.includes(email)) throw conflict("That address is already a master admin");
  const [existing] = await p.db.select({ id: platformAdmins.id }).from(platformAdmins).where(eq(sql`lower(${platformAdmins.email})`, email));
  if (existing) throw conflict("That address is already a master admin");
  await p.db.insert(platformAdmins).values({ email, addedByUserId: p.userId });
  await log(p, "admin.add", `Added ${email} as a master admin`);
}

export async function removeAdmin(p: PlatformCtx, id: string) {
  const [row] = await p.db.select().from(platformAdmins).where(eq(platformAdmins.id, id));
  if (!row) throw notFound("Admin");
  if (row.email.toLowerCase() === p.email.toLowerCase()) throw forbidden("You can't remove yourself");
  await p.db.delete(platformAdmins).where(eq(platformAdmins.id, id));
  await log(p, "admin.remove", `Removed ${row.email} as a master admin`);
}

export async function listPlatformAudit(p: PlatformCtx, opts: { orgId?: string; limit?: number } = {}) {
  return p.db
    .select()
    .from(platformAudit)
    .where(opts.orgId ? eq(platformAudit.organizationId, opts.orgId) : undefined)
    .orderBy(desc(platformAudit.createdAt))
    .limit(Math.min(opts.limit ?? 100, 500));
}
