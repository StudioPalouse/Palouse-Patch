import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.ts";
import * as aiInventory from "../src/core/ai-inventory.ts";
import * as artifacts from "../src/core/artifacts.ts";
import * as people from "../src/core/people.ts";
import * as incidents from "../src/core/incidents.ts";
import * as status from "../src/core/status.ts";
import * as systems from "../src/core/systems.ts";
import * as vendors from "../src/core/vendors.ts";
import * as teams from "../src/core/teams.ts";
import { listAudit } from "../src/core/audit.ts";
import { setNotifier } from "../src/core/notify.ts";
import { ctxFromOAuth } from "../src/core/tokens.ts";
import { createMcpServer } from "../src/server/mcp.ts";
import { FEATURE_KEYS, type Features } from "../src/shared/features.ts";

const allOn = Object.fromEntries(FEATURE_KEYS.map((k) => [k, true])) as Features;
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { db } from "../src/db/client.ts";
import * as useCases from "../src/core/use-cases.ts";
import { createApiToken } from "../src/core/tokens.ts";
import type { Ctx } from "../src/core/context.ts";
import { makeOrg } from "./helpers.ts";

const app = createApp();
let rpcId = 0;

async function rpc(token: string | undefined, method: string, params: Record<string, unknown> = {}) {
  const res = await app.request("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  return { status: res.status, headers: res.headers, body: (await res.json()) as any };
}

/** Call a tool and return its parsed JSON result plus the error flag. */
async function callTool(token: string, name: string, args: Record<string, unknown> = {}) {
  const { body } = await rpc(token, "tools/call", { name, arguments: args });
  if (body.error) throw new Error(`JSON-RPC error: ${body.error.message}`);
  const text: string = body.result.content[0].text;
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { isError: !!body.result.isError, data };
}

/** An org with a small catalog: Power Platform (owned by Ada), an artifact and a use case, plus ChatGPT in the AI inventory. */
async function seed(ctx: Ctx) {
  const ada = await people.createPerson(ctx, { name: "Ada Lovelace", email: "ada@example.com" });
  const power = await systems.createSystem(ctx, { name: "Power Platform", vendor: "Microsoft", isPlatform: true });
  await systems.createSystem(ctx, { name: "Power BI", vendor: "Microsoft" });
  await systems.addSystemOwner(ctx, power.id, { personId: ada.id, role: "technical" });
  const flow = await artifacts.createArtifact(ctx, { systemId: power.id, name: "Invoice approval flow", type: "flow", ownerId: ada.id });
  const uc = await useCases.createUseCase(ctx, { title: "Approve supplier invoices", systemIds: [power.id], artifactIds: [flow.id] });
  const chatgpt = await systems.createSystem(ctx, { name: "ChatGPT Enterprise", vendor: "OpenAI" });
  await aiInventory.saveAiProfile(ctx, chatgpt.id, { riskTier: "medium" });
  await aiInventory.addCapability(ctx, chatgpt.id, { name: "Summarise documents", status: "approved" });
  await aiInventory.addCapability(ctx, chatgpt.id, { name: "Customer data", status: "prohibited" });
  return { ada, power, flow, uc, chatgpt };
}

describe("MCP server", () => {
  it("requires a bearer API token and ignores everything else", async () => {
    const missing = await rpc(undefined, "tools/list");
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).toMatch(/^Bearer /);
    expect((await rpc("patch_nope", "tools/list")).status).toBe(401);
  });

  it("is stateless: GET and DELETE are not allowed", async () => {
    const ctx = await makeOrg();
    const { token } = await createApiToken(ctx, { name: "mcp" });
    for (const method of ["GET", "DELETE"]) {
      const res = await app.request("/mcp", { method, headers: { authorization: `Bearer ${token}` } });
      expect(res.status).toBe(405);
    }
  });

  it("initializes and lists read-only tools", async () => {
    const ctx = await makeOrg();
    const { token } = await createApiToken(ctx, { name: "mcp" });
    const init = await rpc(token, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(init.status).toBe(200);
    expect(init.body.result.serverInfo.name).toBe("patch");
    expect(init.body.result.instructions).toMatch(/catalog/);

    const { body } = await rpc(token, "tools/list");
    const names = body.result.tools.map((t: any) => t.name).sort();
    expect(names).toEqual([
      "find_artifacts",
      "find_owner",
      "get_system",
      "get_vendor",
      "list_ai_tools",
      "list_incidents",
      "list_systems",
      "list_use_cases",
      "search",
    ]);
    for (const t of body.result.tools) expect(t.annotations.readOnlyHint).toBe(true);
  });

  it("answers catalog questions by name, with links back to Patch", async () => {
    const ctx = await makeOrg();
    const s = await seed(ctx);
    const { token } = await createApiToken(ctx, { name: "mcp" });

    const hits = await callTool(token, "search", { query: "invoice" });
    expect(hits.data.map((h: any) => h.type).sort()).toEqual(["artifact", "use_case"]);
    expect(hits.data.find((h: any) => h.type === "artifact").url).toBe(`http://localhost:3000/${ctx.orgId}/artifacts/${s.flow.id}`);

    // "Power Platform" matches exactly even though "Power BI" also contains "Power".
    const sys = await callTool(token, "get_system", { system: "power platform" });
    expect(sys.isError).toBe(false);
    expect(sys.data).toMatchObject({ id: s.power.id, name: "Power Platform", url: `http://localhost:3000/${ctx.orgId}/systems/${s.power.id}` });
    expect(sys.data.organizationId).toBeUndefined();
    expect(sys.data.owners).toEqual([expect.objectContaining({ name: "Ada Lovelace", role: "technical" })]);
    expect(sys.data.artifacts[0]).toMatchObject({ name: "Invoice approval flow", owner: "Ada Lovelace" });
    expect(sys.data.useCases[0]).toMatchObject({ title: "Approve supplier invoices" });

    const byId = await callTool(token, "get_system", { system: s.power.id });
    expect(byId.data.name).toBe("Power Platform");

    const owners = await callTool(token, "find_owner", { system: "Power Platform" });
    expect(owners.data.owners).toEqual([expect.objectContaining({ name: "Ada Lovelace", email: "ada@example.com", role: "technical" })]);

    const owned = await callTool(token, "find_owner", { person: "ada" });
    expect(owned.data.systems).toEqual([expect.objectContaining({ name: "Power Platform", role: "technical" })]);
    expect(owned.data.artifacts).toEqual([expect.objectContaining({ name: "Invoice approval flow" })]);

    const ucs = await callTool(token, "list_use_cases", { system: "Power Platform" });
    expect(ucs.data.map((u: any) => u.title)).toEqual(["Approve supplier invoices"]);

    const arts = await callTool(token, "find_artifacts", { owner: "Ada Lovelace", type: "flow" });
    expect(arts.data.map((a: any) => a.name)).toEqual(["Invoice approval flow"]);

    const systemsList = await callTool(token, "list_systems", { isPlatform: true });
    expect(systemsList.data.map((x: any) => x.name)).toEqual(["Power Platform"]);
  });

  it("answers whether a service is down, who the vendor contact is, and incident impact", async () => {
    const ctx = await makeOrg();
    const principal = await vendors.createVendor(ctx, {
      name: "Principal",
      statusPageUrl: "https://status.principal.example",
      contactName: "Riley Rep",
      contactEmail: "riley@principal.example",
    });
    const k401 = await systems.createSystem(ctx, { name: "Principal 401(k)", kind: "service", vendorId: principal.id });
    await systems.createSystem(ctx, { name: "Salesforce" });
    await status.postSystemUpdate(ctx, k401.id, { status: "outage", message: "Down after a cyber attack" });
    const inc = await incidents.createIncident(ctx, { title: "Principal ransomware", vendorId: principal.id, severity: "critical" });
    await incidents.setIncidentImpact(ctx, inc.id, k401.id, { impact: "affected", vendorResponse: "Restoring from backups" });
    const { token } = await createApiToken(ctx, { name: "mcp" });

    const services = await callTool(token, "list_systems", { kind: "service" });
    expect(services.data).toEqual([expect.objectContaining({ name: "Principal 401(k)", kind: "service", currentStatus: expect.objectContaining({ status: "outage" }) })]);

    const sys = await callTool(token, "get_system", { system: "principal 401(k)" });
    expect(sys.data).toMatchObject({
      statusPageUrl: "https://status.principal.example",
      currentStatus: { status: "outage", message: "Down after a cyber attack" },
      vendor: { name: "Principal", contact: { name: "Riley Rep", email: "riley@principal.example" } },
      securityIncidents: [expect.objectContaining({ title: "Principal ransomware", impact: "affected" })],
    });

    const vendor = await callTool(token, "get_vendor", { vendor: "principal" });
    expect(vendor.data.systems).toEqual([expect.objectContaining({ name: "Principal 401(k)", currentStatus: expect.objectContaining({ status: "outage" }) })]);

    const open = await callTool(token, "list_incidents", { openOnly: true });
    expect(open.data).toEqual([expect.objectContaining({ title: "Principal ransomware", affectedCount: 1, url: `http://localhost:3000/${ctx.orgId}/incidents/${inc.id}` })]);
    const one = await callTool(token, "list_incidents", { incident: "ransomware" });
    expect(one.data.impacts).toEqual([expect.objectContaining({ system: "Principal 401(k)", impact: "affected", vendorResponse: "Restoring from backups" })]);

    const hits = await callTool(token, "search", { query: "principal" });
    expect(hits.data.map((h: any) => h.type).sort()).toEqual(["incident", "system", "vendor"]);
  });

  it("reports the AI inventory and a tool's capability rulings", async () => {
    const ctx = await makeOrg();
    const s = await seed(ctx);
    const { token } = await createApiToken(ctx, { name: "mcp" });

    const all = await callTool(token, "list_ai_tools");
    expect(all.data.tools).toEqual([
      expect.objectContaining({ name: "ChatGPT Enterprise", riskTier: "medium", capabilities: { approved: 1, restricted: 0, prohibited: 1 } }),
    ]);

    const one = await callTool(token, "list_ai_tools", { system: "ChatGPT" });
    expect(one.data.inInventory).toBe(true);
    expect(one.data.system.id).toBe(s.chatgpt.id);
    expect(one.data.capabilities.map((c: any) => [c.name, c.status]).sort()).toEqual([
      ["Customer data", "prohibited"],
      ["Summarise documents", "approved"],
    ]);
  });

  it("returns readable tool errors for ambiguous, unknown and invalid input", async () => {
    const ctx = await makeOrg();
    await seed(ctx);
    const { token } = await createApiToken(ctx, { name: "mcp" });

    const ambiguous = await callTool(token, "get_system", { system: "Power" });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.data.matches.map((m: any) => m.name).sort()).toEqual(["Power BI", "Power Platform"]);

    const unknown = await callTool(token, "get_system", { system: "Salesforce" });
    expect(unknown).toEqual({ isError: true, data: "System not found" });

    const both = await callTool(token, "find_owner", {});
    expect(both).toEqual({ isError: true, data: "Pass exactly one of system or person" });
  });

  it("only ever sees the token's own org", async () => {
    const a = await makeOrg();
    const b = await makeOrg();
    const s = await seed(a);
    const { token: tokenB } = await createApiToken(b, { name: "b" });

    expect((await callTool(tokenB, "search", { query: "Power" })).data).toEqual([]);
    expect(await callTool(tokenB, "get_system", { system: s.power.id })).toEqual({ isError: true, data: "System not found" });
    expect(await callTool(tokenB, "find_owner", { person: s.ada.id })).toEqual({ isError: true, data: "Person not found" });
    expect((await callTool(tokenB, "list_ai_tools")).data.tools).toEqual([]);
  });

  it("works with a read-only token", async () => {
    const ctx = await makeOrg();
    await seed(ctx);
    const { token } = await createApiToken(ctx, { name: "assistant", scope: "read" });
    expect((await callTool(token, "get_system", { system: "Power Platform" })).isError).toBe(false);
  });
});

/** A low-risk request: every risk question answered no, vendor doesn't train on our data. */
const noRisk = {
  personalData: false,
  confidentialData: false,
  writeAccess: false,
  autonomous: false,
  customerFacing: false,
  peopleDecisions: false,
  trainsOnData: "no",
};

describe("MCP write tools", () => {
  afterEach(() => setNotifier(async () => {}));

  it("offers request_ai_tool only to callers who can write", async () => {
    const ctx = await makeOrg();
    const { token: read } = await createApiToken(ctx, { name: "r", scope: "read" });
    const { token: write } = await createApiToken(ctx, { name: "w", scope: "write" });

    const readTools = (await rpc(read, "tools/list")).body.result.tools.map((t: any) => t.name);
    expect(readTools).not.toContain("request_ai_tool");
    expect((await callTool(read, "request_ai_tool", { title: "X" })).isError).toBe(true);

    const writeTools = (await rpc(write, "tools/list")).body.result.tools;
    const req = writeTools.find((t: any) => t.name === "request_ai_tool");
    expect(req.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    // Risk answers are required, so an assistant can't skip them and land in the low tier by default.
    expect(req.inputSchema.required).toEqual(
      expect.arrayContaining(["title", "capability", "businessCase", "personalData", "writeAccess", "peopleDecisions"]),
    );
  });

  it("submits a request into council review, logged against the caller", async () => {
    const ctx = await makeOrg();
    const s = await seed(ctx);
    const team = await teams.createTeam(ctx, { name: "Finance" });
    const { token } = await createApiToken(ctx, { name: "assistant", scope: "write" });
    const sent: string[] = [];
    setNotifier(async (n) => void sent.push(n.subject));

    const res = await callTool(token, "request_ai_tool", {
      title: "Invoice summariser",
      kind: "feature",
      system: "ChatGPT",
      team: "finance",
      capability: "Summarise supplier invoices",
      businessCase: "Saves the AP team an hour a day",
      ...noRisk,
      confidentialData: true,
    });
    expect(res.isError).toBe(false);
    expect(res.data).toMatchObject({
      title: "Invoice summariser",
      kind: "feature",
      status: "in_review",
      riskTier: "medium",
      riskReasons: ["Processes confidential data"],
      system: { id: s.chatgpt.id, name: "ChatGPT Enterprise" },
      team: { id: team.id, name: "Finance" },
      // No council stages configured, so it falls back to admin approval.
      waitingOn: { stage: "Admin approval" },
      url: `http://localhost:3000/${ctx.orgId}/ai/requests/${res.data.id}`,
    });
    expect(sent).toEqual(["AI tool review: Invoice summariser (Admin approval)"]);

    const events = await listAudit(ctx, { entityType: "ai_request", entityId: res.data.id });
    expect(events).toEqual([
      expect.objectContaining({ action: "create", actorType: "token", actorLabel: expect.stringContaining("(token: assistant)") }),
    ]);
  });

  it("returns readable errors for missing answers and invalid combinations", async () => {
    const ctx = await makeOrg();
    await seed(ctx);
    const { token } = await createApiToken(ctx, { name: "w", scope: "write" });
    const base = { title: "Copilot agent", capability: "Triage tickets", businessCase: "Faster triage" };

    const missing = await callTool(token, "request_ai_tool", base);
    expect(missing.isError).toBe(true);
    expect(missing.data).toMatch(/personalData/);

    const noSystem = await callTool(token, "request_ai_tool", { ...base, ...noRisk, kind: "agent" });
    expect(noSystem).toEqual({ isError: true, data: "systemId: Choose the system this runs in" });

    const ambiguous = await callTool(token, "request_ai_tool", { ...base, ...noRisk, kind: "agent", system: "Power" });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.data.matches).toHaveLength(2);
  });

  it("follows the OAuth grant: patch:write enables it, patch:read alone does not", async () => {
    const owner = await makeOrg();
    const connect = async (scopes: string[]) => {
      const ctx = await ctxFromOAuth(db, { userId: owner.actor.userId, orgId: owner.orgId, clientId: "test-client", scopes });
      const client = new Client({ name: "test", version: "1" });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([createMcpServer(ctx!, { orgSlug: "test", features: allOn }).connect(a), client.connect(b)]);
      return client;
    };

    const reader = await connect(["patch:read"]);
    expect((await reader.listTools()).tools.map((t) => t.name)).not.toContain("request_ai_tool");
    expect(reader.getInstructions()).toMatch(/read-only/);

    const writer = await connect(["patch:read", "patch:write"]);
    expect((await writer.listTools()).tools.map((t) => t.name)).toContain("request_ai_tool");
    const res = await writer.callTool({
      name: "request_ai_tool",
      arguments: { title: "Meeting notes bot", capability: "Take notes", businessCase: "Fewer missed actions", ...noRisk },
    });
    expect(res.isError).toBeFalsy();
    const data = JSON.parse((res.content as any)[0].text);
    expect(data.riskTier).toBe("low");
    const [event] = await listAudit(owner, { entityType: "ai_request", entityId: data.id });
    expect(event).toMatchObject({ actorType: "oauth", actorLabel: expect.stringMatching(/\(via .+\)$/) });
  });
});
