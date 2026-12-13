import { describe, expect, it } from "vitest";
import { getCatalog } from "../src/core/catalog.ts";
import * as systems from "../src/core/systems.ts";
import * as vendors from "../src/core/vendors.ts";
import { CATALOG } from "../src/shared/catalog.ts";
import { matchVendor, vendorKey } from "../src/shared/vendor-match.ts";
import { joinOrg, makeOrg } from "./helpers.ts";
import * as people from "../src/core/people.ts";
import { setFeatures } from "../src/core/features.ts";
import { dismissGettingStarted, gettingStarted } from "../src/core/getting-started.ts";

describe("vendor matching", () => {
  it("treats legal suffixes, case and punctuation as the same vendor", () => {
    expect(vendorKey("Microsoft Corporation")).toBe("microsoft");
    expect(vendorKey("microsoft, inc.")).toBe("microsoft");
    expect(vendorKey("AT&T")).toBe("at and t");
    // A name that is only a suffix stays a name.
    expect(vendorKey("Co")).toBe("co");
  });

  it("flags likely typos but not different vendors", () => {
    const known = [{ name: "Microsoft" }, { name: "Salesforce" }, { name: "Atlassian" }, { name: "Box" }];
    expect(matchVendor("Microsft", known).similar.map((v) => v.name)).toEqual(["Microsoft"]);
    expect(matchVendor("Salesfroce", known).similar.map((v) => v.name)).toEqual(["Salesforce"]);
    expect(matchVendor("Microsoft Corp", known).exact?.name).toBe("Microsoft");
    expect(matchVendor("Zendesk", known)).toEqual({ similar: [] });
  });
});

describe("catalog", () => {
  it("has unique names, a vendor, a category and an https link for every entry", () => {
    const names = CATALOG.map((e) => e.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
    for (const e of CATALOG) {
      expect(e.vendor && e.category).toBeTruthy();
      expect(e.url).toMatch(/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}/);
    }
  });

  it("marks systems already in Patch and lists the org's own vendors first", async () => {
    const ctx = await makeOrg();
    await systems.createSystem(ctx, { name: "slack", vendor: "Salesforce" });
    const cat = await getCatalog(ctx);
    expect(cat.systems.find((s) => s.name === "Slack")?.inPatch).toBe(true);
    expect(cat.systems.find((s) => s.name === "Zoom")?.inPatch).toBe(false);
    expect(cat.vendors[0]).toMatchObject({ name: "Salesforce", own: true, systemCount: 1 });
    expect(cat.vendors.filter((v) => v.name === "Salesforce")).toHaveLength(1);
  });

  it("links a differently written vendor name to the vendor already in Patch", async () => {
    const ctx = await makeOrg();
    const a = await systems.createSystem(ctx, { name: "Teams", vendor: "Microsoft" });
    const b = await systems.createSystem(ctx, { name: "Copilot", vendor: "Microsoft Corporation" });
    expect(b.vendorId).toBe(a.vendorId);
    expect(await vendors.listVendors(ctx)).toHaveLength(1);
  });

  it("uses the catalog's spelling for a new vendor", async () => {
    const ctx = await makeOrg();
    const s = await systems.createSystem(ctx, { name: "Laptops", vendor: "crowdstrike, inc." });
    expect(s.vendor).toBe("CrowdStrike");
  });
});

describe("adding many systems and getting started", () => {
  it("adds picked systems in one go, skipping names already in Patch", async () => {
    const ctx = await makeOrg();
    await systems.createSystem(ctx, { name: "Slack" });
    const res = await systems.createSystems(ctx, [
      { name: "slack", vendor: "Salesforce" },
      { name: "Zoom", vendor: "Zoom", category: "Communication", url: "https://zoom.com" },
      { name: "Microsoft Teams", vendor: "Microsoft" },
      { name: "Zoom", vendor: "Zoom" },
    ]);
    expect(res.created.map((s) => s.name)).toEqual(["Zoom", "Microsoft Teams"]);
    expect(res.skipped).toEqual(["slack", "Zoom"]);
    expect(res.created[0]).toMatchObject({ category: "Communication", url: "https://zoom.com" });
  });

  it("only lets admins add systems in bulk, and refuses the whole batch on a bad row", async () => {
    const admin = await makeOrg("owner");
    const member = await joinOrg(admin, "member");
    await expect(systems.createSystems(member, [{ name: "Zoom" }])).rejects.toMatchObject({ status: 403 });
    await expect(systems.createSystems(admin, [{ name: "Zoom" }, { name: "" }])).rejects.toThrow();
    expect(await systems.listSystems(admin)).toEqual([]);
  });

  it("works out the checklist from the catalog, and hides it once dismissed", async () => {
    const ctx = await makeOrg("owner");
    expect(await gettingStarted(ctx)).toMatchObject({ show: true, steps: { features: false, systems: false, owners: false, team: false } });
    await setFeatures(ctx, {});
    const [sys] = (await systems.createSystems(ctx, [{ name: "Zoom" }])).created;
    expect((await gettingStarted({ ...ctx })).steps).toEqual({ features: true, systems: true, owners: false, team: false });
    const person = await people.createPerson(ctx, { name: "Ada" });
    await systems.addSystemOwner(ctx, sys!.id, { personId: person.id, role: "business" });
    await joinOrg(ctx, "member");
    expect(await gettingStarted(ctx)).toMatchObject({ show: false, steps: { owners: true, team: true } });

    const other = await makeOrg("owner");
    await dismissGettingStarted(other);
    expect((await gettingStarted(other)).show).toBe(false);
    expect((await gettingStarted(await joinOrg(other, "member"))).show).toBe(false);
  });
});
