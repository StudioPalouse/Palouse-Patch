import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.ts";
import { db } from "../src/db/client.ts";
import { organization, session } from "../src/db/schema.ts";
import * as platform from "../src/core/platform.ts";
import { slugFromPath, slugify, slugProblem } from "../src/shared/org-slug.ts";

/** Organizations live at /{slug}/, and the web app tells the API which one it's showing. */

const app = createApp();
const BASE = "http://localhost:3000";
const req = (path: string, init: RequestInit = {}) => app.request(`${BASE}${path}`, init);
let n = 0;

async function signUp() {
  n++;
  const res = await req("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: `Slug User ${n}`, email: `slug-${Date.now()}-${n}@example.com`, password: "correct horse battery" }),
  });
  expect(res.status).toBe(200);
  return res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
}

async function createOrg(cookie: string, name: string) {
  const res = await req("/api/auth/organization/create", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name, slug: `new-${crypto.randomUUID()}` }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as { id: string; slug: string };
}

const me = (cookie: string, slug?: string) => req("/api/v1/me", { headers: { cookie, ...(slug ? { "x-patch-org": slug } : {}) } });

describe("org slugs", () => {
  it("turns names into URL slugs", () => {
    expect(slugify("Acme Corp")).toBe("acme-corp");
    expect(slugify("  Café & Co.  ")).toBe("cafe-and-co");
    expect(slugify("!!!")).toBe("");
  });

  it("refuses reserved and malformed slugs", () => {
    expect(slugProblem("acme")).toBeNull();
    expect(slugProblem("systems")).toMatch(/reserved/);
    expect(slugProblem("sign-in")).toMatch(/reserved/);
    expect(slugProblem("-acme")).not.toBeNull();
    expect(slugProblem("Acme")).not.toBeNull();
  });

  it("reads the org from a browser path, but not app sections or sign-in pages", () => {
    expect(slugFromPath("/acme/systems/1")).toBe("acme");
    expect(slugFromPath("/systems/1")).toBeUndefined();
    expect(slugFromPath("/sign-in")).toBeUndefined();
    expect(slugFromPath("/")).toBeUndefined();
  });

  it("picks the slug from the org's name, adding a number when it's taken", async () => {
    const cookie = await signUp();
    const name = `Juniper ${Date.now()}`;
    const first = await createOrg(cookie, name);
    const second = await createOrg(cookie, name);
    expect(first.slug).toBe(slugify(name));
    expect(second.slug).toBe(`${slugify(name)}-2`);
    // A reserved name still gets a usable slug.
    expect((await createOrg(cookie, "Settings")).slug).not.toBe("settings");
  });

  it("doesn't let org admins change the slug", async () => {
    const cookie = await signUp();
    const org = await createOrg(cookie, `Fixed ${Date.now()}`);
    const update = (data: Record<string, string>) =>
      req("/api/auth/organization/update", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ organizationId: org.id, data }),
      });
    expect((await update({ name: "Renamed", slug: "something-else" })).status).toBe(403);
    expect((await update({ name: "Renamed" })).status).toBe(200);
    const [row] = await db.select().from(organization).where(eq(organization.id, org.id));
    expect(row).toMatchObject({ name: "Renamed", slug: org.slug });
  });

  it("refuses a reserved slug in the admin center", async () => {
    const cookie = await signUp();
    const org = await createOrg(cookie, `Admin ${Date.now()}`);
    const p = { db, adminEmail: "root@example.com" } as unknown as Parameters<typeof platform.updateOrg>[0];
    await expect(platform.updateOrg(p, org.id, { name: "x", slug: "admin" })).rejects.toThrow();
  });
});

describe("choosing the org per request", () => {
  it("uses the org named in the header, remembers it, and refuses orgs you're not in", async () => {
    const cookie = await signUp();
    const a = await createOrg(cookie, `Alpha ${Date.now()}`);
    const b = await createOrg(cookie, `Beta ${Date.now()}`);

    const inA = await (await me(cookie, a.slug)).json();
    expect(inA.data.org).toMatchObject({ id: a.id, slug: a.slug });
    const inB = await (await me(cookie, b.slug)).json();
    expect(inB.data.org).toMatchObject({ id: b.id, slug: b.slug });

    // Without the header, the org last opened.
    expect((await (await me(cookie)).json()).data.org.id).toBe(b.id);
    const sessions = await db.select({ active: session.activeOrganizationId }).from(session);
    expect(sessions.some((s) => s.active === b.id)).toBe(true);

    const stranger = await signUp();
    const other = await createOrg(stranger, `Gamma ${Date.now()}`);
    const refused = await me(cookie, other.slug);
    expect(refused.status).toBe(403);
    expect((await refused.json()).error.code).toBe("not_a_member");

    const missing = await me(cookie, "no-such-org-here");
    expect(missing.status).toBe(404);
    expect((await missing.json()).error.code).toBe("org_not_found");
  });
});
