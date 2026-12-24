import { afterEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "../src/db/client.ts";
import { auditEvents, identityConnections, platformAudit } from "../src/db/schema.ts";
import { configureEntra } from "../src/core/identity.ts";
import { createApp } from "../src/server/app.ts";
import { isPrivateAddress } from "../src/server/safe-fetch.ts";
import { pageCsp } from "../src/server/security.ts";

const app = createApp();
const BASE = "http://localhost:3000";
let n = 0;

function call(path: string, opts: { method?: string; cookie?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  return app.request(BASE + path, {
    method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
    headers: { origin: BASE, "content-type": "application/json", ...(opts.cookie ? { cookie: opts.cookie } : {}), ...opts.headers },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
}

async function signUp(name: string) {
  const email = `${name.toLowerCase()}-${Date.now()}-${++n}@example.com`;
  const res = await call("/api/auth/sign-up/email", { body: { name, email, password: "correct horse battery" } });
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return { id: ((await res.json()) as any).user.id as string, email, cookie };
}

async function newOrg(cookie: string) {
  const org = (await (await call("/api/auth/organization/create", { cookie, body: { name: `Sec ${++n}`, slug: "x" } })).json()) as any;
  return org.id as string;
}

async function join(ownerCookie: string, organizationId: string, name: string, role = "member") {
  const who = await signUp(name);
  const inv = (await (await call("/api/auth/organization/invite-member", { cookie: ownerCookie, body: { email: who.email, role, organizationId } })).json()) as any;
  expect((await call("/api/auth/organization/accept-invitation", { cookie: who.cookie, body: { invitationId: inv.id } })).status).toBe(200);
  return who;
}

const activity = async (orgId: string) => db.select().from(auditEvents).where(eq(auditEvents.organizationId, orgId));

describe("connecting Entra ID", () => {
  const TENANT = "99999999-8888-7777-6666-555555555555";
  const GLOBAL_ADMIN = "62e90394-69f5-4237-9190-012177145e10";
  afterEach(() => configureEntra(undefined));

  /** Goes through the callback up to the sign-in; `claims` is what Microsoft's id token says. */
  async function connect(claims: (nonce: string) => Record<string, unknown>) {
    let nonce = "";
    configureEntra({ clientId: "patch-app", clientSecret: "secret" }, async () =>
      Response.json({ id_token: `h.${Buffer.from(JSON.stringify({ aud: "patch-app", tid: TENANT, exp: Date.now() / 1000 + 600, wids: [GLOBAL_ADMIN], nonce, ...claims(nonce) })).toString("base64url")}.s` }),
    );
    const { cookie } = await signUp("Admin");
    const orgId = await newOrg(cookie);
    const { data } = (await (await call("/api/v1/integrations/entra/connect", { cookie, body: {} })).json()) as any;
    const state = new URL(data.url).searchParams.get("state")!;
    const first = await call(`/api/integrations/entra/callback?${new URLSearchParams({ admin_consent: "True", tenant: TENANT, state })}`, { cookie });
    const signIn = new URL(first.headers.get("location")!);
    const saved = () => db.select().from(identityConnections).where(eq(identityConnections.organizationId, orgId));
    expect(signIn.origin + signIn.pathname).toBe(`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/authorize`);
    expect(await saved()).toEqual([]); // the tenant in the URL alone connects nothing
    nonce = signIn.searchParams.get("nonce")!;
    const second = await call(`/api/integrations/entra/callback?${new URLSearchParams({ code: "abc", state: signIn.searchParams.get("state")! })}`, { cookie });
    return { location: second.headers.get("location")!, rows: await saved() };
  }

  it("saves the tenant once its admin has signed in to it", async () => {
    const { location, rows } = await connect(() => ({}));
    expect(location).toContain("connected=1");
    expect(rows[0]?.tenantId).toBe(TENANT);
  });

  it.each([
    ["another tenant", { tid: "11111111-2222-3333-4444-555555555555" }],
    ["a guest or ordinary user", { wids: ["b79fbf4d-3ef9-4689-8143-76b194e85509"] }],
    ["no role claims", { wids: undefined }],
    ["a replayed token", { nonce: "other" }],
    ["another app's token", { aud: "someone-else" }],
    ["an expired token", { exp: 1 }],
  ])("refuses %s", async (_name, claims) => {
    const { location, rows } = await connect(() => claims);
    expect(location).toContain("error=");
    expect(rows).toEqual([]);
  });
});

describe("account and access changes", () => {
  it("signs out existing sessions when a password is reset", async () => {
    const { email, cookie } = await signUp("Reset");
    await newOrg(cookie);
    expect((await call("/api/v1/me", { cookie })).status).toBe(200);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await call("/api/auth/request-password-reset", { body: { email, redirectTo: "/reset-password" } });
    const token = /reset-password\/([\w-]+)/.exec(log.mock.calls.flat().join("\n"))![1];
    log.mockRestore();
    expect((await call("/api/auth/reset-password", { body: { newPassword: "a brand new password", token } })).status).toBe(200);
    expect((await call("/api/v1/me", { cookie })).status).toBe(401);
  });

  it("logs invitations, joins, role changes, removals and leaving, with who did it", async () => {
    const owner = await signUp("Owner");
    const orgId = await newOrg(owner.cookie);
    const kim = await join(owner.cookie, orgId, "Kim");
    const lee = await join(owner.cookie, orgId, "Lee");
    const { members } = (await (await call(`/api/auth/organization/list-members?organizationId=${orgId}`, { cookie: owner.cookie })).json()) as any;
    const memberId = members.find((m: any) => m.userId === kim.id).id;
    expect((await call("/api/auth/organization/update-member-role", { cookie: owner.cookie, body: { memberId, role: "admin", organizationId: orgId } })).status).toBe(200);
    expect((await call("/api/auth/organization/remove-member", { cookie: owner.cookie, body: { memberIdOrEmail: memberId, organizationId: orgId } })).status).toBe(200);
    expect((await call("/api/auth/organization/leave", { cookie: lee.cookie, body: { organizationId: orgId } })).status).toBe(200);

    const rows = await activity(orgId);
    const by = (summary: string) => rows.find((r) => r.summary === summary)?.actorUserId;
    expect(by(`Invited ${kim.email} as User`)).toBe(owner.id);
    expect(by("Kim joined as User")).toBe(kim.id);
    expect(by("Changed Kim's role to Admin")).toBe(owner.id);
    expect(by("Removed Kim from the organization")).toBe(owner.id);
    expect(by("Lee left the organization")).toBe(lee.id);
  });

  it("doesn't log leaving when it was refused", async () => {
    const owner = await signUp("Sole");
    const orgId = await newOrg(owner.cookie);
    expect((await call("/api/auth/organization/leave", { cookie: owner.cookie, body: { organizationId: orgId } })).status).toBe(400);
    expect((await activity(orgId)).filter((r) => r.entityType === "member")).toEqual([]);
  });

  it("logs API tokens without their secret", async () => {
    const { cookie } = await signUp("Tokens");
    const orgId = await newOrg(cookie);
    const { data } = (await (await call("/api/v1/tokens", { cookie, body: { name: "CI", scope: "write" } })).json()) as any;
    await call(`/api/v1/tokens/${data.id}`, { method: "DELETE", cookie });
    const rows = (await activity(orgId)).filter((r) => r.entityType === "api_token");
    expect(rows.map((r) => r.summary).sort()).toEqual(['Created API token "CI" (read and write)', 'Revoked API token "CI"']);
    expect(JSON.stringify(rows)).not.toContain(data.token);
  });

  it("keeps a record when an owner deletes the organization", async () => {
    const { id, cookie } = await signUp("Closer");
    const orgId = await newOrg(cookie);
    expect((await call("/api/auth/organization/delete", { cookie, body: { organizationId: orgId } })).status).toBe(200);
    const [row] = await db.select().from(platformAudit).where(and(eq(platformAudit.organizationId, orgId), eq(platformAudit.action, "org.delete")));
    expect(row?.actorUserId).toBe(id);
  });
});

describe("requests", () => {
  it("refuses changes from another origin's page, but not from tokens or scripts", async () => {
    const { cookie } = await signUp("Origin");
    await newOrg(cookie);
    const foreign = { origin: "https://other.palouse.ai", "content-type": "text/plain" };
    expect((await call("/api/v1/teams", { cookie, body: { name: "A" }, headers: foreign })).status).toBe(403);
    expect((await call("/api/v1/teams", { cookie, body: { name: "B" } })).status).toBe(201);
    const { data } = (await (await call("/api/v1/tokens", { cookie, body: { name: "t", scope: "write" } })).json()) as any;
    expect((await call("/api/v1/teams", { body: { name: "C" }, headers: { ...foreign, authorization: `Bearer ${data.token}` } })).status).toBe(201);
  });

  it("refuses very large bodies", async () => {
    expect((await call("/api/v1/teams", { body: { name: "x".repeat(11 * 1024 * 1024) } })).status).toBe(413);
  });

  it("allows only the page's own inline script", () => {
    const csp = pageCsp("<script>a()</script><script type=\"module\" src=\"/x.js\"></script>");
    expect(csp).toMatch(/script-src 'self' 'sha256-[\w+/=]+';/);
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it.each(["::1", "::7f00:1", "::ffff:7f00:1", "::ffff:0:7f00:1", "64:ff9b:1::7f00:1", "2002:7f00:1::"])("treats %s as private", (a) => {
    expect(isPrivateAddress(a)).toBe(true);
  });
});
