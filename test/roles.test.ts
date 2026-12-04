import { afterEach, describe, expect, it } from "vitest";
import { createArtifact, getArtifact, listArtifacts, reviewArtifact, updateArtifact } from "../src/core/artifacts.ts";
import { setNotifier, type Notice } from "../src/core/notify.ts";
import { createPerson, updatePerson } from "../src/core/people.ts";
import { listAwaitingReview } from "../src/core/review.ts";
import { createSystem, deleteSystem, getSystem, updateSystem } from "../src/core/systems.ts";
import { createTeam } from "../src/core/teams.ts";
import { createUseCase, deleteUseCase, getUseCase, listUseCases, reviewUseCase, updateUseCase } from "../src/core/use-cases.ts";
import { joinOrg, makeOrg, makeSystemOwner } from "./helpers.ts";

const sent: (Omit<Notice, "to"> & { to: string })[] = [];
setNotifier(async (n) => void sent.push(n));
afterEach(() => void (sent.length = 0));

async function setup() {
  const admin = await makeOrg("admin");
  const owner = await joinOrg(admin);
  const user = await joinOrg(admin);
  const flowcraft = await createSystem(admin, { name: "Flowcraft", isPlatform: true });
  const ledger = await createSystem(admin, { name: "Ledgerline" });
  await makeSystemOwner(admin, flowcraft.id, owner);
  return { admin, owner, user, flowcraft, ledger };
}

describe("roles", () => {
  it("leaves creating systems, people and teams to admins", async () => {
    const { owner, user } = await setup();
    await expect(createSystem(owner, { name: "Shadow IT" })).rejects.toMatchObject({ status: 403 });
    await expect(createTeam(user, { name: "Rogue" })).rejects.toMatchObject({ status: 403 });
    await expect(createPerson(user, { name: "Someone" })).rejects.toMatchObject({ status: 403 });
    // Owners can add someone new while naming them as an owner, but not edit people.
    const p = await createPerson(owner, { name: "New Owner" });
    await expect(updatePerson(owner, p.id, { name: "Renamed" })).rejects.toMatchObject({ status: 403 });
  });

  it("lets owners change only the systems they own, and never delete them", async () => {
    const { admin, owner, user, flowcraft, ledger } = await setup();
    await updateSystem(owner, flowcraft.id, { name: "Flowcraft Cloud", isPlatform: true });
    await expect(updateSystem(owner, ledger.id, { name: "Mine now" })).rejects.toMatchObject({ status: 403 });
    await expect(updateSystem(user, flowcraft.id, { name: "Nope" })).rejects.toMatchObject({ status: 403 });
    await expect(deleteSystem(owner, flowcraft.id)).rejects.toMatchObject({ status: 403 });
    expect(await getSystem(owner, flowcraft.id)).toMatchObject({ canEdit: true, canDelete: false });
    expect(await getSystem(user, flowcraft.id)).toMatchObject({ canEdit: false, canDelete: false });
    expect(await getSystem(admin, ledger.id)).toMatchObject({ canEdit: true, canDelete: true });
  });

  it("sends a user's artifact to the platform's owners for review", async () => {
    const { owner, user, flowcraft } = await setup();
    const form = await createArtifact(user, { systemId: flowcraft.id, name: "Volunteer sign-up form", type: "form" });
    expect(form.reviewStatus).toBe("pending");
    expect(sent.map((n) => n.to)).toEqual([expect.stringContaining("joined-")]);
    expect(sent[0]!.subject).toBe("Review a new artifact: Volunteer sign-up form");

    expect(await getArtifact(user, form.id)).toMatchObject({ canEdit: true, canReview: false, submittedBy: user.actor.label });
    expect(await getArtifact(owner, form.id)).toMatchObject({ canReview: true });
    expect((await listAwaitingReview(owner)).artifacts.map((a) => a.name)).toEqual(["Volunteer sign-up form"]);
    expect((await listAwaitingReview(user)).artifacts).toEqual([]);

    await expect(reviewArtifact(user, form.id, { decision: "approve" })).rejects.toMatchObject({ status: 403 });
    sent.length = 0;
    await reviewArtifact(owner, form.id, { decision: "approve" });
    expect(sent[0]).toMatchObject({ to: expect.stringContaining("joined-"), subject: "Your artifact was approved: Volunteer sign-up form" });
    // Once approved, it's the owners' to change.
    await expect(updateArtifact(user, form.id, { systemId: flowcraft.id, name: "Renamed" })).rejects.toMatchObject({ status: 403 });
    await expect(reviewArtifact(owner, form.id, { decision: "approve" })).rejects.toMatchObject({ status: 409 });
  });

  it("approves an owner's or admin's own submission straight away", async () => {
    const { admin, owner, flowcraft, ledger } = await setup();
    expect((await createArtifact(owner, { systemId: flowcraft.id, name: "Invoice flow" })).reviewStatus).toBe("approved");
    expect((await createUseCase(owner, { title: "Month-end close", systemIds: [flowcraft.id, ledger.id] })).reviewStatus).toBe("approved");
    expect((await createUseCase(admin, { title: "Unlinked idea" })).reviewStatus).toBe("approved");
    expect(sent).toEqual([]);
  });

  it("lets the author fix and resubmit a declined use case, hidden from everyone else meanwhile", async () => {
    const { admin, owner, user, flowcraft } = await setup();
    const uc = await createUseCase(user, { title: "Expense receipts", systemIds: [flowcraft.id] });
    await reviewUseCase(owner, uc.id, { decision: "decline", note: "Use the finance form instead" });
    expect(await getUseCase(user, uc.id)).toMatchObject({ reviewStatus: "declined", reviewNote: "Use the finance form instead", canEdit: true });
    expect((await listUseCases(user)).map((u) => u.title)).toEqual(["Expense receipts"]);
    expect(await listUseCases(admin)).toEqual([]);

    sent.length = 0;
    await updateUseCase(user, uc.id, { title: "Expense receipts (finance form)", systemIds: [flowcraft.id] });
    expect(await getUseCase(owner, uc.id)).toMatchObject({ reviewStatus: "pending", reviewNote: null, canReview: true });
    expect(sent[0]!.subject).toBe("Review a new use case: Expense receipts (finance form)");
  });

  it("sends use cases with no owned systems to the admins", async () => {
    const { admin, owner, user, ledger } = await setup();
    const uc = await createUseCase(user, { title: "Board reports", systemIds: [ledger.id] });
    expect(uc.reviewStatus).toBe("pending");
    expect(sent[0]!.to).toMatch(/^user-/); // makeOrg's admin
    expect((await listAwaitingReview(owner)).useCases).toEqual([]);
    expect((await listAwaitingReview(admin)).useCases.map((u) => u.title)).toEqual(["Board reports"]);
    await expect(deleteUseCase(owner, uc.id)).rejects.toMatchObject({ status: 403 });
    await deleteUseCase(user, uc.id); // the author can withdraw it
  });

  it("shows pending artifacts in lists with their status", async () => {
    const { admin, user, flowcraft } = await setup();
    await createArtifact(user, { systemId: flowcraft.id, name: "Pending bot" });
    expect((await listArtifacts(admin)).map((a) => [a.name, a.reviewStatus])).toEqual([["Pending bot", "pending"]]);
  });
});
