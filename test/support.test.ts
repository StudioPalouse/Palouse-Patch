import { describe, expect, it } from "vitest";
import { db } from "../src/db/client.ts";
import { member, user } from "../src/db/schema.ts";
import type { Ctx, OrgRole } from "../src/core/context.ts";
import { listAudit } from "../src/core/audit.ts";
import { createPerson, linkMemberToPerson, listPeople } from "../src/core/people.ts";
import { addSystemOwner, createSystem, getSystem, setSystemSupport, updateSystem } from "../src/core/systems.ts";
import { createTeam } from "../src/core/teams.ts";
import { supportHref, supportProvider } from "../src/shared/domain.ts";
import { makeOrg } from "./helpers.ts";

let n = 0;
/** Another user in the same org, linked to a People record like a real member. */
async function joinOrg(owner: Ctx, role: OrgRole = "member"): Promise<Ctx> {
  const id = `support-user-${Date.now()}-${++n}`;
  const [u] = await db.insert(user).values({ id, name: `Member ${n}`, email: `${id}@example.com` }).returning();
  await db.insert(member).values({ id: `mem-${id}`, organizationId: owner.orgId, userId: id, role });
  await linkMemberToPerson(db, owner.orgId, u!);
  return { db, orgId: owner.orgId, role, actor: { type: "user", userId: id, label: u!.name } };
}

describe("system support route", () => {
  it("lets an admin point people at a help address and a supporting team", async () => {
    const ctx = await makeOrg("admin");
    const team = await createTeam(ctx, { name: "IT Service Desk" });
    const sys = await createSystem(ctx, { name: "Ledgerline" });
    await setSystemSupport(ctx, sys.id, { kind: "email", contact: " Help@Example.com ", teamId: team.id });

    const full = await getSystem(ctx, sys.id);
    expect(full).toMatchObject({ supportKind: "email", supportContact: "help@example.com", supportTeam: { id: team.id, name: "IT Service Desk" }, canManageSupport: true });
    expect(supportHref(full)).toBe("mailto:help@example.com?subject=Help%20with%20Ledgerline");
    const [event] = await listAudit(ctx, { entityType: "system", entityId: sys.id, limit: 1 });
    expect(event!.summary).toBe('Set how to get help with "Ledgerline" (email)');

    // Editing the system's details leaves the support route alone.
    await updateSystem(ctx, sys.id, { name: "Ledgerline ERP" });
    expect((await getSystem(ctx, sys.id)).supportContact).toBe("help@example.com");
  });

  it("supports an external request form and recognises the helpdesk", async () => {
    const ctx = await makeOrg();
    const sys = await createSystem(ctx, { name: "Flowcraft" });
    const url = "https://acme.service-now.com/sp?id=sc_cat_item&sys_id=123";
    await setSystemSupport(ctx, sys.id, { kind: "form", contact: url });
    const full = await getSystem(ctx, sys.id);
    expect(supportHref(full)).toBe(url);
    expect(supportProvider(full.supportContact)).toBe("ServiceNow");
    expect(supportProvider("https://acme.zendesk.com/hc/requests/new")).toBe("Zendesk");
    expect(supportProvider("https://forms.example.org/help")).toBeNull();

    await setSystemSupport(ctx, sys.id, { kind: null });
    expect(await getSystem(ctx, sys.id)).toMatchObject({ supportKind: null, supportContact: null, supportTeamId: null });
  });

  it("checks the address or link matches the kind", async () => {
    const ctx = await makeOrg();
    const sys = await createSystem(ctx, { name: "Relay" });
    await expect(setSystemSupport(ctx, sys.id, { kind: "email", contact: "https://help.example.com" })).rejects.toThrow(/email address/);
    await expect(setSystemSupport(ctx, sys.id, { kind: "form", contact: "help@example.com" })).rejects.toThrow(/http/);
    await expect(setSystemSupport(ctx, sys.id, { kind: "email", contact: "" })).rejects.toThrow(/Required/);
  });

  it("refuses a team from another org", async () => {
    const ctx = await makeOrg();
    const other = await makeOrg();
    const theirs = await createTeam(other, { name: "Their desk" });
    const sys = await createSystem(ctx, { name: "Harbor HR" });
    await expect(setSystemSupport(ctx, sys.id, { kind: "email", contact: "hr@example.com", teamId: theirs.id })).rejects.toThrow(/team/);
  });

  it("is limited to admins, owners and the system's own owners", async () => {
    const owner = await makeOrg("owner");
    const sys = await createSystem(owner, { name: "Quillmate" });
    const someone = await joinOrg(owner);
    const systemOwner = await joinOrg(owner);

    expect((await getSystem(someone, sys.id)).canManageSupport).toBe(false);
    await expect(setSystemSupport(someone, sys.id, { kind: "email", contact: "a@example.com" })).rejects.toThrow(/admins and this system's owners/);

    const [linked] = await listPeople(owner, { q: systemOwner.actor.label });
    await addSystemOwner(owner, sys.id, { personId: linked!.id, role: "technical" });
    expect((await getSystem(systemOwner, sys.id)).canManageSupport).toBe(true);
    await setSystemSupport(systemOwner, sys.id, { kind: "email", contact: "quill@example.com" });

    // Someone named as an owner who isn't a Patch member grants nobody anything.
    const outsider = await createPerson(owner, { name: "Outside Owner" });
    await addSystemOwner(owner, sys.id, { personId: outsider.id, role: "business" });
    expect((await getSystem(someone, sys.id)).canManageSupport).toBe(false);
  });
});
