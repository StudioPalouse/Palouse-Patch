import { and, asc, eq } from "drizzle-orm";
import { artifacts, people, systems, useCaseArtifacts, useCases } from "../db/schema.ts";
import { artifactInput, reviewDecisionInput, type ArtifactInput, type ReviewDecisionInput } from "../shared/domain.ts";
import { diff, recordAudit } from "./audit.ts";
import { canEditSystem } from "./authz.ts";
import type { Ctx } from "./context.ts";
import { conflict, forbidden, notFound } from "./errors.ts";
import { notify, type Notice } from "./notify.ts";
import { decisionNotice, initialStatus, reviewAccess, reviewRequestNotice, submitterName, visibleIn } from "./review.ts";
import { assertInOrg, textSearch } from "./util.ts";

export async function listArtifacts(
  ctx: Ctx,
  opts: { q?: string; systemId?: string; ownerId?: string; type?: string; status?: string } = {},
) {
  const rows = await ctx.db
    .select({ artifact: artifacts, systemName: systems.name, ownerName: people.name })
    .from(artifacts)
    .innerJoin(systems, eq(systems.id, artifacts.systemId))
    .leftJoin(people, eq(people.id, artifacts.ownerId))
    .where(
      and(
        eq(artifacts.organizationId, ctx.orgId),
        visibleIn(ctx, artifacts),
        opts.systemId ? eq(artifacts.systemId, opts.systemId) : undefined,
        opts.ownerId ? eq(artifacts.ownerId, opts.ownerId) : undefined,
        opts.type ? eq(artifacts.type, opts.type) : undefined,
        opts.status ? eq(artifacts.status, opts.status) : undefined,
        textSearch(opts.q, artifacts.name, artifacts.description, artifacts.externalId),
      ),
    )
    .orderBy(asc(artifacts.name));
  return rows.map((r) => ({ ...r.artifact, systemName: r.systemName, ownerName: r.ownerName }));
}

export async function getArtifact(ctx: Ctx, id: string) {
  const [row] = await ctx.db
    .select({ artifact: artifacts, systemName: systems.name, ownerName: people.name })
    .from(artifacts)
    .innerJoin(systems, eq(systems.id, artifacts.systemId))
    .leftJoin(people, eq(people.id, artifacts.ownerId))
    .where(and(eq(artifacts.id, id), eq(artifacts.organizationId, ctx.orgId)));
  if (!row) throw notFound("Artifact");
  const linked = await ctx.db
    .select({ id: useCases.id, title: useCases.title, status: useCases.status })
    .from(useCaseArtifacts)
    .innerJoin(useCases, eq(useCases.id, useCaseArtifacts.useCaseId))
    .where(eq(useCaseArtifacts.artifactId, id))
    .orderBy(asc(useCases.title));
  const access = await reviewAccess(ctx, row.artifact, [row.artifact.systemId]);
  return {
    ...row.artifact,
    systemName: row.systemName,
    ownerName: row.ownerName,
    submittedBy: await submitterName(ctx.db, row.artifact.submittedByUserId),
    canEdit: access.canEdit,
    canDelete: access.canDelete,
    canReview: access.canReview,
    isAuthor: access.author,
    useCases: linked,
  };
}

export async function createArtifact(ctx: Ctx, input: ArtifactInput) {
  const data = artifactInput.parse(input);
  const notices: Notice[] = [];
  const created = await ctx.db.transaction(async (tx) => {
    await assertInOrg(tx, systems, ctx.orgId, [data.systemId], "system");
    await assertInOrg(tx, people, ctx.orgId, [data.ownerId], "owner");
    const reviewStatus = await initialStatus(ctx, [data.systemId], tx);
    const [row] = await tx
      .insert(artifacts)
      .values({ ...data, organizationId: ctx.orgId, reviewStatus, submittedByUserId: ctx.actor.userId })
      .returning();
    await recordAudit(tx, ctx, {
      action: "create",
      entityType: "artifact",
      entityId: row!.id,
      summary: reviewStatus === "pending" ? `Submitted artifact "${row!.name}" for review` : `Created artifact "${row!.name}"`,
    });
    if (reviewStatus === "pending")
      notices.push(await reviewRequestNotice(tx, ctx, { kind: "artifact", title: row!.name, path: `/artifacts/${row!.id}`, systemIds: [data.systemId] }));
    return row!;
  });
  await notify(ctx.orgId, notices);
  return created;
}

export async function updateArtifact(ctx: Ctx, id: string, input: ArtifactInput) {
  const data = artifactInput.parse(input);
  const notices: Notice[] = [];
  const updated = await ctx.db.transaction(async (tx) => {
    const before = await tx.query.artifacts.findFirst({
      where: and(eq(artifacts.id, id), eq(artifacts.organizationId, ctx.orgId)),
    });
    if (!before) throw notFound("Artifact");
    await assertInOrg(tx, systems, ctx.orgId, [data.systemId], "system");
    await assertInOrg(tx, people, ctx.orgId, [data.ownerId], "owner");
    const access = await reviewAccess(ctx, before, [before.systemId], tx);
    if (!access.canEdit) throw forbidden("Only admins and the platform's owners can change this artifact");
    if (access.approver && data.systemId !== before.systemId && !(await canEditSystem(ctx, data.systemId, tx)))
      throw forbidden("You can only move an artifact to a platform you own");
    const resubmit = !access.approver && before.reviewStatus === "declined";
    const review = !access.approver ? { reviewStatus: "pending", reviewNote: null } : {};
    const [row] = await tx.update(artifacts).set({ ...data, ...review }).where(eq(artifacts.id, id)).returning();
    await recordAudit(tx, ctx, {
      action: "update",
      entityType: "artifact",
      entityId: id,
      summary: resubmit ? `Resubmitted artifact "${row!.name}" for review` : `Updated artifact "${row!.name}"`,
      changes: diff(before, row!),
    });
    if (resubmit)
      notices.push(await reviewRequestNotice(tx, ctx, { kind: "artifact", title: row!.name, path: `/artifacts/${id}`, systemIds: [data.systemId] }));
    return row!;
  });
  await notify(ctx.orgId, notices);
  return updated;
}

export async function deleteArtifact(ctx: Ctx, id: string) {
  await ctx.db.transaction(async (tx) => {
    const existing = await tx.query.artifacts.findFirst({
      where: and(eq(artifacts.id, id), eq(artifacts.organizationId, ctx.orgId)),
    });
    if (!existing) throw notFound("Artifact");
    if (!(await reviewAccess(ctx, existing, [existing.systemId], tx)).canDelete)
      throw forbidden("Only admins and the platform's owners can delete this artifact");
    const [row] = await tx
      .delete(artifacts)
      .where(and(eq(artifacts.id, id), eq(artifacts.organizationId, ctx.orgId)))
      .returning();
    if (!row) throw notFound("Artifact");
    await recordAudit(tx, ctx, {
      action: "delete",
      entityType: "artifact",
      entityId: id,
      summary: `Deleted artifact "${row.name}"`,
    });
  });
}

/** Approve a pending artifact, or decline it with a reason for its author. */
export async function reviewArtifact(ctx: Ctx, id: string, input: ReviewDecisionInput) {
  const { decision, note } = reviewDecisionInput.parse(input);
  const notices: Notice[] = [];
  const reviewed = await ctx.db.transaction(async (tx) => {
    const before = await tx.query.artifacts.findFirst({
      where: and(eq(artifacts.id, id), eq(artifacts.organizationId, ctx.orgId)),
    });
    if (!before) throw notFound("Artifact");
    if (before.reviewStatus !== "pending") throw conflict("This artifact isn't waiting for review");
    if (!(await reviewAccess(ctx, before, [before.systemId], tx)).canReview)
      throw forbidden("Only admins and the platform's owners can review this artifact");
    const approved = decision === "approve";
    const [row] = await tx
      .update(artifacts)
      .set({ reviewStatus: approved ? "approved" : "declined", reviewNote: approved ? null : note })
      .where(eq(artifacts.id, id))
      .returning();
    await recordAudit(tx, ctx, {
      action: "update",
      entityType: "artifact",
      entityId: id,
      summary: approved ? `Approved artifact "${row!.name}"` : `Declined artifact "${row!.name}"`,
      changes: { reviewStatus: { from: "pending", to: row!.reviewStatus }, ...(note && !approved ? { reviewNote: note } : {}) },
    });
    notices.push(await decisionNotice(tx, ctx, before, { kind: "artifact", title: row!.name, path: `/artifacts/${id}`, approved, note }));
    return row!;
  });
  await notify(ctx.orgId, notices);
  return reviewed;
}
