import { and, asc, eq, inArray, ne, or } from "drizzle-orm";
import { artifacts, systems, useCaseSystems, useCases, user } from "../db/schema.ts";
import type { ReviewStatus } from "../shared/domain.ts";
import { isAdmin, ownedSystemIds, reviewerEmails } from "./authz.ts";
import type { Ctx, Tx } from "./context.ts";
import type { Notice } from "./notify.ts";
import { getFeatures } from "./features.ts";

/**
 * Review of use cases and artifacts submitted by people who can't approve
 * them. A submission is approved straight away when its author is an admin or
 * owns one of the systems it belongs to (an artifact's platform, a use case's
 * linked systems); otherwise it waits as `pending` for one of those owners
 * (or an admin, when the systems have no owners in Patch). A declined
 * submission stays visible to its author, who can change and resubmit it.
 */

type Reviewable = { reviewStatus: string; submittedByUserId: string | null };
type Db = Ctx["db"] | Tx;

/** Status for a new submission touching these systems. */
export async function initialStatus(ctx: Ctx, systemIds: string[], db: Db = ctx.db): Promise<ReviewStatus> {
  if (isAdmin(ctx)) return "approved";
  return (await ownedSystemIds(ctx, systemIds, db)).size > 0 ? "approved" : "pending";
}

/** What the caller may do with a reviewable record that belongs to these systems. */
export async function reviewAccess(ctx: Ctx, row: Reviewable, systemIds: string[], db: Db = ctx.db) {
  const approver = isAdmin(ctx) || (await ownedSystemIds(ctx, systemIds, db)).size > 0;
  const author = !!row.submittedByUserId && row.submittedByUserId === ctx.actor.userId;
  // Authors keep control of their own submission until it's approved.
  const canEdit = approver || (author && row.reviewStatus !== "approved");
  return { approver, author, canEdit, canDelete: canEdit, canReview: approver && row.reviewStatus === "pending" };
}

/** Lists hide declined submissions from everyone but their author. */
export const visibleIn = (ctx: Ctx, table: typeof useCases | typeof artifacts) =>
  or(ne(table.reviewStatus, "declined"), eq(table.submittedByUserId, ctx.actor.userId));

export async function userEmail(db: Db, userId: string | null) {
  if (!userId) return [];
  const [row] = await db.select({ email: user.email }).from(user).where(eq(user.id, userId));
  return row ? [row.email] : [];
}

export async function submitterName(db: Db, userId: string | null) {
  if (!userId) return null;
  const [row] = await db.select({ name: user.name }).from(user).where(eq(user.id, userId));
  return row?.name ?? null;
}

export async function reviewRequestNotice(
  db: Db,
  ctx: Ctx,
  what: { kind: "use case" | "artifact"; title: string; path: string; systemIds: string[] },
): Promise<Notice> {
  return {
    to: await reviewerEmails(db, ctx.orgId, what.systemIds),
    subject: `Review a new ${what.kind}: ${what.title}`,
    intro: `${ctx.actor.label} submitted the ${what.kind} "${what.title}" to Patch. As an owner of a system it belongs to, you can approve it or decline it with a reason.`,
    action: `Review the ${what.kind}`,
    path: what.path,
  };
}

export async function decisionNotice(
  db: Db,
  ctx: Ctx,
  row: Reviewable,
  what: { kind: "use case" | "artifact"; title: string; path: string; approved: boolean; note: string | null },
): Promise<Notice> {
  return {
    to: await userEmail(db, row.submittedByUserId),
    subject: what.approved ? `Your ${what.kind} was approved: ${what.title}` : `Your ${what.kind} was declined: ${what.title}`,
    intro: what.approved
      ? `${ctx.actor.label} approved "${what.title}". It's now part of your organization's catalog in Patch.`
      : `${ctx.actor.label} declined "${what.title}"${what.note ? `: ${what.note}` : "."} You can change it and submit it again.`,
    action: `View the ${what.kind}`,
    path: what.path,
  };
}

/** Pending submissions the caller can approve, newest first. */
export async function listAwaitingReview(ctx: Ctx) {
  const admin = isAdmin(ctx);
  const owned = admin ? null : [...(await ownedSystemIds(ctx))];
  if (owned && owned.length === 0) return { useCases: [], artifacts: [] };
  const [pendingArtifacts, pendingUseCases] = await Promise.all([
    ctx.db
      .select({ id: artifacts.id, name: artifacts.name, type: artifacts.type, systemName: systems.name, submittedByUserId: artifacts.submittedByUserId, createdAt: artifacts.createdAt })
      .from(artifacts)
      .innerJoin(systems, eq(systems.id, artifacts.systemId))
      .where(
        and(
          eq(artifacts.organizationId, ctx.orgId),
          eq(artifacts.reviewStatus, "pending"),
          owned ? inArray(artifacts.systemId, owned) : undefined,
        ),
      )
      .orderBy(asc(artifacts.createdAt)),
    ctx.db
      .selectDistinct({ id: useCases.id, title: useCases.title, submittedByUserId: useCases.submittedByUserId, createdAt: useCases.createdAt })
      .from(useCases)
      .leftJoin(useCaseSystems, eq(useCaseSystems.useCaseId, useCases.id))
      .where(
        and(
          eq(useCases.organizationId, ctx.orgId),
          eq(useCases.reviewStatus, "pending"),
          owned ? inArray(useCaseSystems.systemId, owned) : undefined,
        ),
      )
      .orderBy(asc(useCases.createdAt)),
  ]);
  const names = new Map<string, string | null>();
  for (const id of new Set([...pendingArtifacts, ...pendingUseCases].map((r) => r.submittedByUserId).filter(Boolean) as string[])) {
    names.set(id, await submitterName(ctx.db, id));
  }
  const by = (id: string | null) => (id ? (names.get(id) ?? null) : null);
  const on = await getFeatures(ctx);
  return {
    useCases: on.use_cases ? pendingUseCases.map(({ submittedByUserId, ...r }) => ({ ...r, submittedBy: by(submittedByUserId) })) : [],
    artifacts: on.artifacts ? pendingArtifacts.map(({ submittedByUserId, ...r }) => ({ ...r, submittedBy: by(submittedByUserId) })) : [],
  };
}
