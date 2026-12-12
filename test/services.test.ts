import { describe, expect, it } from "vitest";
import { listAudit } from "../src/core/audit.ts";
import {
  createIncident,
  getIncident,
  listIncidents,
  removeIncidentImpact,
  setIncidentImpact,
  updateIncident,
} from "../src/core/incidents.ts";
import { search } from "../src/core/search.ts";
import { deleteSystemUpdate, listSystemUpdates, postSystemUpdate } from "../src/core/status.ts";
import { createSystem, getSystem, listSystems, updateSystem } from "../src/core/systems.ts";
import { createVendor, deleteVendor, getVendor, listVendors, updateVendor } from "../src/core/vendors.ts";
import { joinOrg, makeOrg, makeSystemOwner } from "./helpers.ts";

describe("vendors", () => {
  it("links many systems to one vendor by name, ignoring case", async () => {
    const ctx = await makeOrg();
    const teams = await createSystem(ctx, { name: "Teams", vendor: "Microsoft" });
    const copilot = await createSystem(ctx, { name: "Microsoft Copilot", vendor: "microsoft" });
    const m365 = await createSystem(ctx, { name: "M365", vendorId: teams.vendorId });

    expect(teams.vendorId).toBeTruthy();
    expect(copilot.vendorId).toBe(teams.vendorId);
    expect(copilot.vendor).toBe("Microsoft");
    expect(m365.vendorId).toBe(teams.vendorId);

    const [ms] = await listVendors(ctx);
    expect(ms).toMatchObject({ name: "Microsoft", systemCount: 3 });
    const full = await getVendor(ctx, ms!.id);
    expect(full.systems.map((s) => s.name)).toEqual(["M365", "Microsoft Copilot", "Teams"]);
    expect((await listSystems(ctx, { vendorId: ms!.id })).length).toBe(3);
  });

  it("keeps systems' vendor names in step when a vendor is renamed or deleted", async () => {
    const ctx = await makeOrg();
    const sys = await createSystem(ctx, { name: "Slate", vendor: "Slate Inc" });
    await updateVendor(ctx, sys.vendorId!, { name: "Slate Software", contactName: "Avery Account", contactEmail: "Avery@Slate.example" });
    const renamed = await getSystem(ctx, sys.id);
    expect(renamed.vendor).toBe("Slate Software");
    expect(renamed.vendorRecord).toMatchObject({ contactName: "Avery Account", contactEmail: "avery@slate.example" });
    expect((await search(ctx, "Slate Software")).map((h) => h.type)).toEqual(expect.arrayContaining(["system", "vendor"]));

    await deleteVendor(ctx, sys.vendorId!);
    expect(await getSystem(ctx, sys.id)).toMatchObject({ vendor: null, vendorId: null, vendorRecord: null });
  });

  it("refuses a vendor id from another org and is admin-only to manage", async () => {
    const ctx = await makeOrg();
    const other = await makeOrg();
    const theirs = await createVendor(other, { name: "Elsewhere" });
    await expect(createSystem(ctx, { name: "Mine", vendorId: theirs.id })).rejects.toThrow(/vendor from your organization/);

    const member = await joinOrg(ctx);
    await expect(createVendor(member, { name: "Nope" })).rejects.toThrow(/Only admins/);

    // An owner can link their system to an existing vendor, but not add a new one by typing a name.
    const sys = await createSystem(ctx, { name: "Owned", vendor: "Known Vendor" });
    await makeSystemOwner(ctx, sys.id, member);
    await updateSystem(member, sys.id, { name: "Owned", vendor: "known vendor" });
    await expect(updateSystem(member, sys.id, { name: "Owned", vendor: "Brand New Co" })).rejects.toThrow(/ask an admin/);
    expect((await listVendors(ctx)).map((v) => v.name)).not.toContain("Brand New Co");
    await expect(createVendor(ctx, { name: "Dup" }).then(() => createVendor(ctx, { name: "dup" }))).rejects.toThrow(/already exists/);
  });

  it("uses the vendor's status page when the system doesn't name one", async () => {
    const ctx = await makeOrg();
    const v = await createVendor(ctx, { name: "Principal", statusPageUrl: "https://status.principal.example" });
    const sys = await createSystem(ctx, { name: "Principal 401(k)", kind: "service", vendorId: v.id });
    expect((await getSystem(ctx, sys.id)).effectiveStatusPageUrl).toBe("https://status.principal.example");

    await updateSystem(ctx, sys.id, { name: "Principal 401(k)", vendorId: v.id, statusPageUrl: "https://principal.example/status/401k" });
    expect((await getSystem(ctx, sys.id)).effectiveStatusPageUrl).toBe("https://principal.example/status/401k");
    await expect(updateSystem(ctx, sys.id, { name: "Principal 401(k)", statusPageUrl: "status.example" })).rejects.toThrow(/http/);
  });
});

describe("services", () => {
  it("are systems of kind service, listed apart and kept a service on update", async () => {
    const ctx = await makeOrg();
    const carta = await createSystem(ctx, { name: "Carta", kind: "service", vendor: "Carta" });
    await createSystem(ctx, { name: "Salesforce" });
    expect((await listSystems(ctx, { kind: "service" })).map((s) => s.name)).toEqual(["Carta"]);
    expect((await listSystems(ctx, { kind: "system" })).map((s) => s.name)).toEqual(["Salesforce"]);

    // An update that doesn't mention the kind (an older API client) leaves it alone.
    await updateSystem(ctx, carta.id, { name: "Carta", vendor: "Carta", description: "Cap table" });
    expect((await getSystem(ctx, carta.id)).kind).toBe("service");
    const [event] = await listAudit(ctx, { entityType: "system", entityId: carta.id, limit: 1 });
    expect(event!.summary).toBe('Updated service "Carta"');
  });
});

describe("status updates", () => {
  it("show the open issue until someone posts that it's operational", async () => {
    const ctx = await makeOrg();
    const sys = await createSystem(ctx, { name: "Payroll", kind: "service" });
    expect((await getSystem(ctx, sys.id)).currentStatus).toBeNull();

    await postSystemUpdate(ctx, sys.id, { status: "outage", message: "Principal is down after a cyber attack. Use the phone line." });
    const down = await getSystem(ctx, sys.id);
    expect(down.currentStatus).toMatchObject({ status: "outage" });
    expect((await listSystems(ctx)).find((s) => s.id === sys.id)?.currentStatus?.status).toBe("outage");

    await postSystemUpdate(ctx, sys.id, { status: "degraded", message: "Partly back" });
    const fixed = await postSystemUpdate(ctx, sys.id, { status: "operational", message: "All clear" });
    const up = await getSystem(ctx, sys.id);
    expect(up.currentStatus).toBeNull();
    expect(up.updates.map((u) => u.status)).toEqual(["operational", "degraded", "outage"]);

    // Taking back the all-clear reopens the issue.
    await deleteSystemUpdate(ctx, sys.id, fixed.id);
    expect((await getSystem(ctx, sys.id)).currentStatus?.status).toBe("degraded");
  });

  it("can be posted by admins and the system's owners only", async () => {
    const admin = await makeOrg();
    const sys = await createSystem(admin, { name: "Carta" });
    const member = await joinOrg(admin);
    const owner = await joinOrg(admin);
    await makeSystemOwner(admin, sys.id, owner);

    await expect(postSystemUpdate(member, sys.id, { status: "outage", message: "?" })).rejects.toThrow(/owners can post/);
    await postSystemUpdate(owner, sys.id, { status: "maintenance", message: "Upgrade tonight" });
    await expect(postSystemUpdate(owner, sys.id, { status: "outage", message: "  " })).rejects.toThrow(/Say what's happening/);

    // A bad limit from the query string falls back instead of failing the query.
    expect(await listSystemUpdates(member, sys.id, Number("abc"))).toHaveLength(1);
    expect(await listSystemUpdates(member, sys.id, -5)).toHaveLength(1);
  });
});

describe("security incidents", () => {
  it("adds a vendor's systems to assess, and owners record their impact", async () => {
    const admin = await makeOrg();
    const teams = await createSystem(admin, { name: "Teams", vendor: "Microsoft" });
    const m365 = await createSystem(admin, { name: "M365", vendor: "Microsoft" });
    await createSystem(admin, { name: "Old Lync", vendor: "Microsoft", lifecycle: "retired" });
    const other = await createSystem(admin, { name: "Slack" });
    const owner = await joinOrg(admin);
    await makeSystemOwner(admin, teams.id, owner);

    const incident = await createIncident(admin, {
      title: "Storm-0558 token forgery",
      severity: "high",
      vendorId: teams.vendorId,
      occurredOn: "2026-12-01",
      sourceUrl: "https://msrc.example/advisory",
    });
    let full = await getIncident(admin, incident.id);
    expect(full.impacts.map((i) => [i.systemName, i.impact])).toEqual([
      ["M365", "unknown"],
      ["Teams", "unknown"],
    ]);

    // The owner of Teams sees they can edit Teams' row but not M365's.
    const asOwner = await getIncident(owner, incident.id);
    expect(asOwner).toMatchObject({ canEdit: false, canAddImpact: true });
    expect(asOwner.impacts.map((i) => [i.systemName, i.canEdit])).toEqual([
      ["M365", false],
      ["Teams", true],
    ]);
    await setIncidentImpact(owner, incident.id, teams.id, { impact: "mitigated", vendorResponse: "Microsoft revoked the key and patched." });
    await expect(setIncidentImpact(owner, incident.id, m365.id, { impact: "affected" })).rejects.toThrow(/owners of M365/);
    await expect(setIncidentImpact(owner, incident.id, other.id, { impact: "affected" })).rejects.toThrow(/owners of Slack/);
    await expect(updateIncident(owner, incident.id, { title: "x" })).rejects.toThrow(/Only admins/);

    await setIncidentImpact(admin, incident.id, m365.id, { impact: "affected" });
    await setIncidentImpact(admin, incident.id, other.id, { impact: "not_affected" });
    const [listed] = await listIncidents(admin, { open: true });
    expect(listed).toMatchObject({ vendorName: "Microsoft", systemCount: 3, affectedCount: 1, unknownCount: 0 });

    const teamsPage = await getSystem(admin, teams.id);
    expect(teamsPage.incidents).toMatchObject([{ title: "Storm-0558 token forgery", impact: "mitigated" }]);

    await removeIncidentImpact(admin, incident.id, other.id);
    await updateIncident(admin, incident.id, { title: "Storm-0558 token forgery", severity: "high", status: "resolved", vendorId: teams.vendorId });
    full = await getIncident(admin, incident.id);
    expect(full.resolvedAt).toBeTruthy();
    expect(full.impacts).toHaveLength(2);
    expect(await listIncidents(admin, { open: true })).toHaveLength(0);
    const [event] = await listAudit(admin, { entityType: "incident", entityId: incident.id, limit: 1 });
    expect(event!.summary).toBe('Marked incident "Storm-0558 token forgery" resolved');
  });

  it("can only be logged by admins", async () => {
    const admin = await makeOrg();
    const member = await joinOrg(admin);
    await expect(createIncident(member, { title: "Something" })).rejects.toThrow(/Only admins/);
    await expect(createIncident(admin, { title: "Bad date", occurredOn: "12/01/2026" })).rejects.toThrow(/2026-12-01/);
  });
});
