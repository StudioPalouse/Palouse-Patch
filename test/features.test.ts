import { describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.ts";
import { createApiToken } from "../src/core/tokens.ts";
import { getFeatures, setFeatures } from "../src/core/features.ts";
import { listAudit } from "../src/core/audit.ts";
import { search } from "../src/core/search.ts";
import * as systems from "../src/core/systems.ts";
import * as useCases from "../src/core/use-cases.ts";
import { joinOrg, makeOrg } from "./helpers.ts";

/** Orgs can switch parts of Patch off; the data stays, but the part is gone everywhere. */

const app = createApp();
const call = (path: string, token: string, init: RequestInit = {}) =>
  app.request(path, { ...init, headers: { "content-type": "application/json", authorization: `Bearer ${token}` } });

describe("features", () => {
  it("starts with everything on", async () => {
    const ctx = await makeOrg();
    expect(Object.values(await getFeatures(ctx)).every(Boolean)).toBe(true);
  });

  it("only lets admins switch parts off, and logs it", async () => {
    const admin = await makeOrg("owner");
    const member = await joinOrg(admin, "member");
    await expect(setFeatures(member, { incidents: false })).rejects.toMatchObject({ status: 403 });
    const after = await setFeatures(admin, { incidents: false, ai: false });
    expect(after).toMatchObject({ incidents: false, ai: false, services: true });
    const [event] = await listAudit(admin, { limit: 1 });
    expect(event!.summary).toBe("Turned off Security incidents, turned off AI governance");
  });

  it("answers 404 for a part that's off and brings it back with its data", async () => {
    const ctx = await makeOrg("owner");
    const sys = await systems.createSystem(ctx, { name: "Jira" });
    await useCases.createUseCase(ctx, { title: "Sprint planning", systemIds: [sys.id] });
    const { token } = await createApiToken(ctx, { name: "t", scope: "write" });

    await call("/api/v1/settings/features", token, { method: "PUT", body: JSON.stringify({ use_cases: false }) });
    const off = await call("/api/v1/use-cases", token);
    expect(off.status).toBe(404);
    expect((await off.json()).error.code).toBe("feature_off");
    expect((await systems.getSystem({ ...ctx }, sys.id)).useCases).toEqual([]);
    expect((await (await call("/api/v1/me", token)).json()).data.features.use_cases).toBe(false);

    await call("/api/v1/settings/features", token, { method: "PUT", body: JSON.stringify({ use_cases: true }) });
    const back = await (await call("/api/v1/use-cases", token)).json();
    expect(back.data.map((u: { title: string }) => u.title)).toEqual(["Sprint planning"]);
  });

  it("hides services from lists and search when Services is off", async () => {
    const ctx = await makeOrg("owner");
    await systems.createSystem(ctx, { name: "Payroll portal", kind: "service" });
    await systems.createSystem(ctx, { name: "Payroll app" });
    await setFeatures(ctx, { services: false });
    const fresh = { ...ctx };
    expect((await systems.listSystems(fresh)).map((s) => s.name)).toEqual(["Payroll app"]);
    expect((await search(fresh, "payroll")).map((h) => h.title)).toEqual(["Payroll app"]);
    await expect(systems.createSystem(fresh, { name: "Bank", kind: "service" })).rejects.toMatchObject({ status: 404 });
  });

  it("stops offering MCP tools for parts that are off", async () => {
    const ctx = await makeOrg("owner");
    await setFeatures(ctx, { ai: false, vendors: false });
    const { token } = await createApiToken(ctx, { name: "mcp", scope: "write" });
    const res = await app.request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const names = ((await res.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
    expect(names).toContain("list_systems");
    expect(names).not.toContain("list_ai_tools");
    expect(names).not.toContain("request_ai_tool");
    expect(names).not.toContain("get_vendor");
  });
});
