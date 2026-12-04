import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "../src/db/client.ts";
import { member, organization, user } from "../src/db/schema.ts";
import { listAudit } from "../src/core/audit.ts";
import * as platform from "../src/core/platform.ts";
import { createSystem } from "../src/core/systems.ts";
import { createApiToken } from "../src/core/tokens.ts";
import { createApp } from "../src/server/app.ts";
import { joinOrg, makeOrg } from "./helpers.ts";

const BOOT = ["boss@palouse.example"];
let n = 0;
async function masterAdmin(): Promise<platform.PlatformCtx> {
  const id = `boss-${Date.now()}-${++n}`;
  await db.insert(user).values({ id, name: "Boss", email: `${id}@palouse.example`, emailVerified: true });
  return { db, userId: id, email: `${id}@palouse.example`, label: "Boss", bootstrapEmails: BOOT };
}

describe("admin center access", () => {
  it("needs a listed address and a verified email", async () => {
    expect(await platform.platformAccess(db, { email: "Boss@palouse.example", emailVerified: true }, BOOT)).toBe("ok");
    expect(await platform.platformAccess(db, { email: "boss@palouse.example", emailVerified: false }, BOOT)).toBe("unverified");
    expect(await platform.platformAccess(db, { email: "someone@palouse.example", emailVerified: true }, BOOT)).toBe("not_admin");

    const p = await masterAdmin();
    await platform.addAdmin(p, "Helper@Palouse.example");
    expect(await platform.platformAccess(db, { email: "helper@palouse.example", emailVerified: true }, BOOT)).toBe("ok");
    await expect(platform.addAdmin(p, "boss@palouse.example")).rejects.toMatchObject({ status: 409 });
    const { added, fromConfig } = await platform.listAdmins(p);
    expect(fromConfig).toEqual(BOOT);
    await platform.removeAdmin(p, added.find((a) => a.email === "helper@palouse.example")!.id);
    expect(await platform.platformAccess(db, { email: "helper@palouse.example", emailVerified: true }, BOOT)).toBe("not_admin");
  });

  it("is not served without PATCH_PLATFORM_ADMINS", async () => {
    const res = await createApp().request("http://localhost:3000/api/admin/orgs");
    expect(res.status).toBe(404);
  });
});

describe("managing organizations", () => {
  it("lists orgs with their counts", async () => {
    const p = await masterAdmin();
    const ctx = await makeOrg();
    await createSystem(ctx, { name: "Ledgerline" });
    const org = (await platform.listOrgs(p)).find((o) => o.id === ctx.orgId)!;
    expect(org).toMatchObject({ members: 1, systems: 1, useCases: 0, suspendedAt: null });
    expect(org.lastActivityAt).toBeTruthy();
  });

  it("suspends an org for browsers, tokens and MCP, then reactivates it", async () => {
    const p = await masterAdmin();
    const ctx = await makeOrg();
    const { token } = await createApiToken(ctx, { name: "ci" });
    const app = createApp();
    const call = () => app.request("http://localhost:3000/api/v1/systems", { headers: { authorization: `Bearer ${token}` } });
    expect((await call()).status).toBe(200);

    await platform.suspendOrg(p, ctx.orgId, "Unpaid invoice");
    const blocked = await call();
    expect(blocked.status).toBe(403);
    expect(((await blocked.json()) as any).error.code).toBe("org_suspended");
    const mcp = await app.request("http://localhost:3000/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(mcp.status).toBe(403);

    await platform.reactivateOrg(p, ctx.orgId);
    expect((await call()).status).toBe(200);
    const log = await platform.listPlatformAudit(p, { orgId: ctx.orgId });
    expect(log.map((e) => e.action)).toEqual(["org.reactivate", "org.suspend"]);
  });

  it("renames an org and shows it in the org's own activity", async () => {
    const p = await masterAdmin();
    const ctx = await makeOrg();
    await platform.updateOrg(p, ctx.orgId, { name: "Juniper Co-op", slug: `juniper-${ctx.orgId}`.toLowerCase() });
    const [event] = await listAudit(ctx, { limit: 1 });
    expect(event).toMatchObject({ summary: 'Renamed the organization to "Juniper Co-op"', actorLabel: "Boss (Patch admin)" });
    await expect(platform.updateOrg(p, ctx.orgId, { name: "x", slug: "Not A Slug" })).rejects.toThrow();
  });

  it("manages members but always keeps an admin", async () => {
    const p = await masterAdmin();
    const owner = await makeOrg("owner");
    const [ownerRow] = await db.select().from(member).where(eq(member.userId, owner.actor.userId));
    await expect(platform.setMemberRole(p, owner.orgId, ownerRow!.id, "member")).rejects.toMatchObject({ status: 409 });
    await expect(platform.removeMember(p, owner.orgId, ownerRow!.id)).rejects.toMatchObject({ status: 409 });

    const u = await joinOrg(owner);
    const [uRow] = await db.select().from(member).where(eq(member.userId, u.actor.userId));
    await platform.setMemberRole(p, owner.orgId, uRow!.id, "admin");
    await platform.setMemberRole(p, owner.orgId, ownerRow!.id, "member"); // fine now: u is an admin
    await platform.removeMember(p, owner.orgId, ownerRow!.id);
    expect((await platform.getOrg(p, owner.orgId)).members.map((m) => m.role)).toEqual(["admin"]);

    await expect(platform.addMember(p, owner.orgId, { email: "nobody@example.com", role: "member" })).rejects.toThrow(/sign up first/);
    const other = await makeOrg();
    const [otherUser] = await db.select().from(user).where(eq(user.id, other.actor.userId));
    await platform.addMember(p, owner.orgId, { email: otherUser!.email, role: "member" });
    expect((await platform.getOrg(p, owner.orgId)).members).toHaveLength(2);
  });

  it("shows the catalog read-only and logs the view", async () => {
    const p = await masterAdmin();
    const ctx = await makeOrg();
    await createSystem(ctx, { name: "Relay Chat" });
    const catalog = await platform.orgCatalog(p, ctx.orgId);
    expect(catalog.systems.map((s) => s.name)).toEqual(["Relay Chat"]);
    const [entry] = await platform.listPlatformAudit(p, { orgId: ctx.orgId });
    expect(entry).toMatchObject({ action: "org.view_catalog", actorLabel: "Boss" });
  });

  it("deletes an org only with its exact name", async () => {
    const p = await masterAdmin();
    const ctx = await makeOrg();
    const [org] = await db.select().from(organization).where(eq(organization.id, ctx.orgId));
    await expect(platform.deleteOrg(p, ctx.orgId, "wrong")).rejects.toMatchObject({ status: 400 });
    await platform.deleteOrg(p, ctx.orgId, org!.name);
    expect(await db.select().from(organization).where(eq(organization.id, ctx.orgId))).toEqual([]);
    expect((await platform.listPlatformAudit(p, { orgId: ctx.orgId }))[0]).toMatchObject({ action: "org.delete", organizationName: org!.name });
  });
});
