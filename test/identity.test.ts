import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.ts";
import { configureEntra, discoverApps, disconnect, listConnections, matchApp, saveConnection } from "../src/core/identity.ts";
import { readState, signState } from "../src/server/integrations.ts";
import * as systems from "../src/core/systems.ts";
import { joinOrg, makeOrg } from "./helpers.ts";

const TENANT = "11111111-2222-3333-4444-555555555555";
const MICROSOFT = "f8cdef31-a31e-4b4a-93e4-5f571e91255a";

/** Microsoft's token endpoint and Graph, enough for the app list (two pages). */
const graph: typeof fetch = async (input) => {
  const url = String(input);
  if (url.includes("/oauth2/v2.0/token")) return Response.json({ access_token: "token" });
  if (url.includes("page=2")) {
    return Response.json({ value: [{ id: "sp-4", displayName: "Salesforce - Production", homepage: "https://acme.my.salesforce.com" }] });
  }
  return Response.json({
    value: [
      { id: "sp-1", displayName: "Slack SSO", homepage: "https://acme.slack.com" },
      { id: "sp-2", displayName: "Office 365 Exchange Online", appOwnerOrganizationId: MICROSOFT },
      { id: "sp-3", displayName: "Acme Timesheets", homepage: "http://intranet/timesheets" },
      { id: "sp-5", displayName: "Zoom", accountEnabled: false },
      { id: "sp-6", displayName: "Slack (sandbox)" },
    ],
    "@odata.nextLink": "https://graph.microsoft.com/v1.0/servicePrincipals?page=2",
  });
};

describe("identity provider import", () => {
  beforeEach(() => configureEntra({ clientId: "patch-app", clientSecret: "secret" }, graph));
  afterEach(() => configureEntra(undefined));

  it("matches tenant app names to the catalog or a vendor", () => {
    expect(matchApp("Slack SSO").entry?.name).toBe("Slack");
    expect(matchApp("Zoom (Production)").entry?.name).toBe("Zoom");
    expect(matchApp("Salesforce - Production")).toEqual({ vendor: "Salesforce" });
    expect(matchApp("Acme Timesheets")).toEqual({});
  });

  it("lists enabled, non-Microsoft apps across pages, matched and deduplicated", async () => {
    const ctx = await makeOrg("owner");
    await systems.createSystem(ctx, { name: "Slack" });
    await saveConnection(ctx, "entra", TENANT);
    const apps = await discoverApps(ctx, "entra");
    expect(apps.map((a) => [a.name, a.vendor, a.matched, a.inPatch])).toEqual([
      ["Acme Timesheets", null, false, false],
      ["Salesforce - Production", "Salesforce", false, false],
      ["Slack", "Salesforce", true, true],
    ]);
    // Only https homepages become links.
    expect(apps[0]!.url).toBeNull();
    expect((await listConnections(ctx)).connections[0]).toMatchObject({ provider: "entra", tenantId: TENANT });
    expect((await listConnections(ctx)).connections[0]!.lastCheckedAt).not.toBeNull();
  });

  it("is for admins only, and forgets the tenant on disconnect", async () => {
    const admin = await makeOrg("owner");
    const member = await joinOrg(admin, "member");
    await expect(saveConnection(member, "entra", TENANT)).rejects.toMatchObject({ status: 403 });
    await expect(saveConnection(admin, "entra", "not-a-tenant")).rejects.toMatchObject({ status: 400 });
    await saveConnection(admin, "entra", TENANT);
    await expect(discoverApps(member, "entra")).rejects.toMatchObject({ status: 403 });
    await disconnect(admin, "entra");
    expect((await listConnections(admin)).connections).toEqual([]);
  });

  it("explains when Microsoft refuses the tenant", async () => {
    configureEntra({ clientId: "patch-app", clientSecret: "secret" }, async () => new Response("{}", { status: 401 }));
    const ctx = await makeOrg("owner");
    await saveConnection(ctx, "entra", TENANT);
    await expect(discoverApps(ctx, "entra")).rejects.toMatchObject({ status: 502, code: "idp_unavailable" });
  });

  it("signs the consent state and refuses tampering", () => {
    const state = signState({ orgId: "o", userId: "u" });
    expect(readState(state)).toMatchObject({ orgId: "o", userId: "u" });
    const [body, sig] = state.split(".");
    const forged = Buffer.from(JSON.stringify({ orgId: "other", userId: "u", exp: Date.now() + 60_000 })).toString("base64url");
    expect(readState(`${forged}.${sig}`)).toBeNull();
    expect(readState(`${body}.nope`)).toBeNull();
    expect(readState(undefined)).toBeNull();
  });

  it("hides Entra ID when the install has no Microsoft app", async () => {
    createApp();
    configureEntra(undefined);
    expect((await listConnections(await makeOrg())).available).toEqual([]);
  });
});
