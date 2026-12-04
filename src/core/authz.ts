import { and, eq, inArray } from "drizzle-orm";
import { member, people, systemOwners, user } from "../db/schema.ts";
import { OAUTH_READ_ONLY_MESSAGE, READ_ONLY_MESSAGE, type Ctx, type OrgRole, type Tx } from "./context.ts";
import { forbidden } from "./errors.ts";

/**
 * Patch's roles:
 * - Admin (org role `owner` or `admin`): can do everything.
 * - Owner: anyone named in a system's Owners card who has a Patch login. They
 *   can change that system (details, support route, owners, AI governance
 *   data) and review use cases and artifacts submitted for it. Not an org
 *   role: it comes from the system's owners list.
 * - User (org role `member`): reads everything, requests AI tools, and
 *   submits use cases and artifacts for an owner or admin to review.
 */

const rank: Record<OrgRole, number> = { member: 1, admin: 2, owner: 3 };

export function requireRole(ctx: Ctx, role: OrgRole) {
  if (rank[ctx.role] < rank[role]) throw forbidden();
}

export const isAdmin = (ctx: Pick<Ctx, "role">) => ctx.role === "admin" || ctx.role === "owner";

export function requireAdmin(ctx: Ctx, message = "Only admins can do that") {
  if (!isAdmin(ctx)) throw forbidden(message);
}

type Db = Ctx["db"] | Tx;

/** Of these systems (or all, when omitted), the ones the caller is named an owner of. */
export async function ownedSystemIds(ctx: Ctx, systemIds?: string[], db: Db = ctx.db): Promise<Set<string>> {
  if (systemIds && systemIds.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ systemId: systemOwners.systemId })
    .from(systemOwners)
    .innerJoin(people, eq(people.id, systemOwners.personId))
    .where(
      and(
        eq(systemOwners.organizationId, ctx.orgId),
        eq(people.userId, ctx.actor.userId),
        systemIds ? inArray(systemOwners.systemId, systemIds) : undefined,
      ),
    );
  return new Set(rows.map((r) => r.systemId));
}

/** Admins, and the system's owners, can change a system and what hangs off it. */
export async function canEditSystem(ctx: Ctx, systemId: string, db: Db = ctx.db) {
  return isAdmin(ctx) || (await ownedSystemIds(ctx, [systemId], db)).size > 0;
}

export async function requireSystemEditor(ctx: Ctx, systemId: string, db: Db = ctx.db) {
  if (!(await canEditSystem(ctx, systemId, db))) throw forbidden("Only admins and this system's owners can change it");
}

/** Emails of the members who own any of these systems; falls back to the admins when nobody does. */
export async function reviewerEmails(db: Db, orgId: string, systemIds: string[]) {
  const owners = systemIds.length
    ? await db
        .selectDistinct({ email: user.email })
        .from(systemOwners)
        .innerJoin(people, eq(people.id, systemOwners.personId))
        .innerJoin(user, eq(user.id, people.userId))
        .innerJoin(member, and(eq(member.userId, user.id), eq(member.organizationId, orgId)))
        .where(and(eq(systemOwners.organizationId, orgId), inArray(systemOwners.systemId, systemIds)))
    : [];
  if (owners.length) return owners.map((o) => o.email);
  const admins = await db
    .select({ email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, orgId), inArray(member.role, ["owner", "admin"])));
  return admins.map((a) => a.email);
}

/**
 * Refuse read-only tokens up front. Database writes are already blocked by the
 * read-only `ctx.db`; call this before side effects that are not writes, such
 * as sending email, so they never happen for a read-only caller.
 */
export function requireWritable(ctx: Ctx) {
  if (ctx.readOnly) throw forbidden(ctx.actor.type === "oauth" ? OAUTH_READ_ONLY_MESSAGE : READ_ONLY_MESSAGE);
}
