import { count, eq, sql } from "drizzle-orm";
import { systems, vendors } from "../db/schema.ts";
import { CATALOG, CATALOG_CATEGORIES, CATALOG_VENDORS } from "../shared/catalog.ts";
import { vendorKey } from "../shared/vendor-match.ts";
import type { Ctx } from "./context.ts";

/**
 * The popular systems and vendors, merged with what this org already has, for
 * pickers: catalog systems say whether they're in Patch, and the org's own
 * vendors come first with how many systems each supplies.
 */
export async function getCatalog(ctx: Ctx) {
  const [existing, ownVendors] = await Promise.all([
    ctx.db.select({ name: systems.name }).from(systems).where(eq(systems.organizationId, ctx.orgId)),
    ctx.db
      .select({ id: vendors.id, name: vendors.name, systemCount: count(systems.id) })
      .from(vendors)
      .leftJoin(systems, eq(systems.vendorId, vendors.id))
      .where(eq(vendors.organizationId, ctx.orgId))
      .groupBy(vendors.id)
      .orderBy(sql`lower(${vendors.name})`),
  ]);
  const have = new Set(existing.map((s) => s.name.trim().toLowerCase()));
  const ownKeys = new Set(ownVendors.map((v) => vendorKey(v.name)));
  return {
    categories: CATALOG_CATEGORIES,
    systems: CATALOG.map((e) => ({ ...e, inPatch: have.has(e.name.toLowerCase()) })),
    vendors: [
      ...ownVendors.map((v) => ({ id: v.id, name: v.name, systemCount: v.systemCount, own: true as const })),
      ...CATALOG_VENDORS.filter((n) => !ownKeys.has(vendorKey(n))).map((name) => ({ id: null, name, systemCount: 0, own: false as const })),
    ],
  };
}
