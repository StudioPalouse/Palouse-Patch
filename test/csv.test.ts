import { describe, expect, it } from "vitest";
import { getAiDetails, saveAiProfile } from "../src/core/ai-inventory.ts";
import { listAudit } from "../src/core/audit.ts";
import { exportCsv, importCsv, templateCsv } from "../src/core/csv-transfer.ts";
import { createPerson, listPeople } from "../src/core/people.ts";
import { createSystem, getSystem, listSystems } from "../src/core/systems.ts";
import { listTeams } from "../src/core/teams.ts";
import { listVendors } from "../src/core/vendors.ts";
import { parseCsv, toCsv } from "../src/shared/csv.ts";
import { joinOrg, makeOrg } from "./helpers.ts";

describe("csv format", () => {
  it("reads quotes, commas, newlines, CRLF and a byte order mark", () => {
    const text = '\uFEFFName,Notes\r\n"Acme, Inc","Said ""hi""\nthen left"\r\nSolo,\r\n\r\n';
    expect(parseCsv(text)).toEqual([
      ["Name", "Notes"],
      ["Acme, Inc", 'Said "hi"\nthen left'],
      ["Solo", ""],
    ]);
  });

  it("writes cells that would run as formulas as text, and reads them back unchanged", async () => {
    const out = toCsv(["A", "B"], [["=HYPERLINK(1)", 'x"y']]);
    expect(out).toBe('A,B\r\n\'=HYPERLINK(1),"x""y"\r\n');

    const ctx = await makeOrg();
    await importCsv(ctx, "vendors", "Name,Contact phone\nAcme,+1 555 0100\n", { dryRun: false });
    const exported = await exportCsv(ctx, "vendors");
    expect(exported).toContain("'+1 555 0100");
    const again = await importCsv(ctx, "vendors", exported, { dryRun: true });
    expect(again.counts).toMatchObject({ unchanged: 1, error: 0 });
  });
});

describe("importing systems", () => {
  const file = [
    "Name,Kind,Vendor,Lifecycle,Criticality,Platform,Status page,Owners,Seat count",
    "Teams,System,Microsoft,Active,High,No,,Jane Doe <jane@example.com> (Business owner); sam@example.com,300",
    "Microsoft Copilot,system,microsoft,pilot,medium,yes,,,",
    'Principal 401(k),Service,Principal,,critical,,https://status.principal.example,"Jane Doe <jane@example.com> (Technical)",',
  ].join("\n");

  it("previews without saving, then applies, linking vendors and adding owners", async () => {
    const ctx = await makeOrg();
    const preview = await importCsv(ctx, "systems", file, { dryRun: true });
    expect(preview).toMatchObject({ applied: false, counts: { create: 3, error: 0 }, ignoredColumns: ["Seat count"] });
    expect(await listSystems(ctx)).toHaveLength(0);
    expect(await listVendors(ctx)).toHaveLength(0);

    const done = await importCsv(ctx, "systems", file, { dryRun: false });
    expect(done.applied).toBe(true);
    const all = await listSystems(ctx);
    expect(all.map((s) => [s.name, s.kind, s.vendor, s.lifecycle, s.criticality, s.isPlatform])).toEqual([
      ["Microsoft Copilot", "system", "Microsoft", "pilot", "medium", true],
      ["Principal 401(k)", "service", "Principal", "active", "critical", false],
      ["Teams", "system", "Microsoft", "active", "high", false],
    ]);
    expect((await listVendors(ctx)).map((v) => [v.name, v.systemCount])).toEqual([
      ["Microsoft", 2],
      ["Principal", 1],
    ]);
    const teams = all.find((s) => s.name === "Teams")!;
    expect(teams.owners.map((o) => [o.name, o.email, o.role])).toEqual([
      ["Jane Doe", "jane@example.com", "business"],
      ["sam", "sam@example.com", "technical"],
    ]);
    // Jane is one person, named on two systems.
    expect((await listPeople(ctx)).filter((p) => p.email === "jane@example.com")).toHaveLength(1);
    expect((await getSystem(ctx, all.find((s) => s.kind === "service")!.id)).effectiveStatusPageUrl).toBe("https://status.principal.example");
  });

  it("updates matches by name, leaves blank cells alone and skips unchanged rows", async () => {
    const ctx = await makeOrg();
    const sys = await createSystem(ctx, { name: "Salesforce", vendor: "Salesforce", category: "CRM", description: "Sales pipeline", lifecycle: "active" });
    const result = await importCsv(ctx, "systems", "Name,Category,Description,Lifecycle\nsalesforce,,,Sunsetting\nSALESFORCE,CRM,,\n", { dryRun: false });
    expect(result.rows.map((r) => [r.action, r.changes])).toEqual([
      ["update", ["Lifecycle"]],
      ["unchanged", []],
    ]);
    expect(await getSystem(ctx, sys.id)).toMatchObject({ name: "Salesforce", category: "CRM", description: "Sales pipeline", lifecycle: "sunsetting", vendor: "Salesforce" });
    const events = await listAudit(ctx, { entityType: "system", entityId: sys.id });
    expect(events.filter((e) => e.action === "update")).toHaveLength(1);
  });

  it("applies nothing when any row has a problem, and says which and why", async () => {
    const ctx = await makeOrg();
    const result = await importCsv(ctx, "systems", "Name,Lifecycle,URL\nGood,active,\nBad,someday,\nWorse,,example.com\n,active,\n", { dryRun: false });
    expect(result.applied).toBe(false);
    expect(result.rows.map((r) => [r.line, r.action, r.error])).toEqual([
      [2, "create", undefined],
      [3, "error", expect.stringMatching(/^Lifecycle: "someday" isn't one of Evaluating, Pilot/)],
      [4, "error", "URL: Must start with http:// or https://"],
      [5, "error", "Name is required"],
    ]);
    expect(await listSystems(ctx)).toHaveLength(0);
  });

  it("round-trips an export", async () => {
    const ctx = await makeOrg();
    await importCsv(ctx, "systems", file, { dryRun: false });
    const exported = await exportCsv(ctx, "systems");
    expect(exported.split("\r\n")[0]).toBe("Name,Kind,Vendor,Category,Description,URL,Status page,Lifecycle,Criticality,Platform,Owners,Open status");
    const again = await importCsv(ctx, "systems", exported, { dryRun: true });
    expect(again.counts).toEqual({ create: 0, update: 0, unchanged: 3, error: 0 });
    expect(again.ignoredColumns).toEqual(["Open status"]);
  });

  it("is for admins only, and needs a name column", async () => {
    const admin = await makeOrg();
    const member = await joinOrg(admin);
    await expect(importCsv(member, "systems", "Name\nX\n", { dryRun: true })).rejects.toThrow(/Only admins/);
    await expect(importCsv(admin, "systems", "Title\nX\n", { dryRun: true })).rejects.toThrow(/needs a "Name" column/);
    // Members can still export.
    expect(await exportCsv(member, "systems")).toMatch(/^Name,/);
    expect(templateCsv("people")).toBe("Name,Email,Title,Team\r\n");
  });
});

describe("importing people, vendors and the AI inventory", () => {
  it("matches people by email and adds teams by name", async () => {
    const ctx = await makeOrg();
    await createPerson(ctx, { name: "Avery", email: "avery@example.com" });
    const result = await importCsv(ctx, "people", "Name,Email,Title,Team\nAvery Smith,AVERY@example.com,CFO,Finance\nBo,bo@example.com,,finance\n", {
      dryRun: false,
    });
    expect(result.counts).toMatchObject({ update: 1, create: 1, error: 0 });
    expect((await listTeams(ctx)).map((t) => [t.name, t.peopleCount])).toEqual([["Finance", 2]]);
    const avery = (await listPeople(ctx)).find((p) => p.email === "avery@example.com")!;
    expect(avery).toMatchObject({ name: "Avery Smith", title: "CFO", teamName: "Finance" });
  });

  it("adds vendor contacts and keeps what the file leaves blank", async () => {
    const ctx = await makeOrg();
    await importCsv(ctx, "vendors", "Name,Status page,Contact name\nCarta,https://status.carta.example,Robin\n", { dryRun: false });
    await importCsv(ctx, "vendors", "Vendor,Contact email\ncarta,Robin@Carta.example\n", { dryRun: false });
    expect((await listVendors(ctx))[0]).toMatchObject({
      name: "Carta",
      statusPageUrl: "https://status.carta.example",
      contactName: "Robin",
      contactEmail: "robin@carta.example",
    });
  });

  it("adds existing systems to the AI inventory and refuses unknown ones", async () => {
    const ctx = await makeOrg();
    const copilot = await createSystem(ctx, { name: "Copilot" });
    const chat = await createSystem(ctx, { name: "ChatGPT" });
    await saveAiProfile(ctx, chat.id, { riskTier: "high", notes: "Enterprise only" });

    const file = "System,Risk tier,Review due,Expected users\nCopilot,Low,2027-03-31,\"1,200\"\nChatGPT,,,50\nGhost,low,,\n";
    const preview = await importCsv(ctx, "ai-inventory", file, { dryRun: true });
    expect(preview.rows.map((r) => [r.name, r.action])).toEqual([
      ["Copilot", "create"],
      ["ChatGPT", "update"],
      ["Ghost", "error"],
    ]);
    expect(preview.rows[2]!.error).toMatch(/no system called "Ghost"/);

    await importCsv(ctx, "ai-inventory", file.split("\n").slice(0, 3).join("\n"), { dryRun: false });
    expect((await getAiDetails(ctx, copilot.id)).profile).toMatchObject({ riskTier: "low", reviewDueAt: "2027-03-31", targetUsers: 1200 });
    expect((await getAiDetails(ctx, chat.id)).profile).toMatchObject({ riskTier: "high", notes: "Enterprise only", targetUsers: 50 });
    expect(await exportCsv(ctx, "ai-inventory")).toContain("Copilot,,Low,2027-03-31,1200");
  });
});

describe("csv over the REST API", () => {
  it("downloads a CSV, previews an import, then applies it", async () => {
    const { createApp } = await import("../src/server/app.ts");
    const { createApiToken } = await import("../src/core/tokens.ts");
    const app = createApp();
    const ctx = await makeOrg();
    const { token } = await createApiToken(ctx, { name: "csv", scope: "write" });
    const { token: readOnly } = await createApiToken(ctx, { name: "ro" });
    const call = (path: string, t: string, body?: unknown) =>
      app.request(path, {
        method: body ? "POST" : "GET",
        headers: { "content-type": "application/json", authorization: `Bearer ${t}` },
        body: body ? JSON.stringify(body) : undefined,
      });

    const post = (t: string, apply?: boolean) => call("/api/v1/import/vendors", t, { csv: "Name\nCarta\n", apply });
    expect((await (await post(token)).json()).data).toMatchObject({ applied: false, counts: { create: 1 } });
    expect((await (await post(readOnly, true)).json()).data.rows[0].error).toMatch(/read-only/);
    expect((await (await post(token, true)).json()).data.applied).toBe(true);

    const res = await call("/api/v1/export/vendors.csv", readOnly);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="patch-vendors-\d{4}-\d{2}-\d{2}\.csv"$/);
    // Starts with a UTF-8 byte order mark (which text() strips) so Excel reads accents correctly.
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder().decode(bytes)).toMatch(/^Name,Website,.*\r\nCarta,/s);
    expect(await (await call("/api/v1/export/people-template.csv", readOnly)).text()).toBe("Name,Email,Title,Team\r\n");
    expect((await call("/api/v1/export/secrets.csv", readOnly)).status).toBe(404);
  });
});
