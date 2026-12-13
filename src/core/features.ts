import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { orgSettings } from "../db/schema.ts";
import { FEATURE_KEYS, FEATURES, type Feature, type Features } from "../shared/features.ts";
import { recordAudit } from "./audit.ts";
import { requireAdmin } from "./authz.ts";
import type { Ctx } from "./context.ts";
import { AppError } from "./errors.ts";

/** Loaded once per request: every ctx is built for one request. */
const cache = new WeakMap<Ctx, Promise<Features>>();

async function load(ctx: Ctx): Promise<Features> {
  const [row] = await ctx.db.select({ off: orgSettings.disabledFeatures }).from(orgSettings).where(eq(orgSettings.organizationId, ctx.orgId));
  const off = new Set(row?.off ?? []);
  return Object.fromEntries(FEATURE_KEYS.map((k) => [k, !off.has(k)])) as Features;
}

export function getFeatures(ctx: Ctx): Promise<Features> {
  let p = cache.get(ctx);
  if (!p) cache.set(ctx, (p = load(ctx)));
  return p;
}

export const featureOn = async (ctx: Ctx, feature: Feature) => (await getFeatures(ctx))[feature];

export const featureOff = (feature: Feature) => {
  const label = FEATURES.find((f) => f.key === feature)!.label;
  return new AppError(404, "feature_off", `${label} is turned off for this organization`);
};

export async function requireFeature(ctx: Ctx, feature: Feature) {
  if (!(await featureOn(ctx, feature))) throw featureOff(feature);
}

const featuresInput = z.object(Object.fromEntries(FEATURE_KEYS.map((k) => [k, z.boolean().optional()])) as Record<Feature, z.ZodOptional<z.ZodBoolean>>);

/** Switch parts of Patch on or off. Keys left out keep their setting. */
export async function setFeatures(ctx: Ctx, input: Partial<Features>) {
  requireAdmin(ctx, "Only admins can turn parts of Patch on or off");
  const changes = featuresInput.parse(input);
  const before = await load(ctx);
  const after = { ...before, ...Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined)) } as Features;
  const off = FEATURE_KEYS.filter((k) => !after[k]);
  const changed = FEATURE_KEYS.filter((k) => before[k] !== after[k]);
  await ctx.db.transaction(async (tx) => {
    // Saved even when nothing changed: the getting-started checklist counts it as choosing.
    await tx
      .insert(orgSettings)
      .values({ organizationId: ctx.orgId, disabledFeatures: off })
      .onConflictDoUpdate({ target: orgSettings.organizationId, set: { disabledFeatures: off, updatedAt: sql`now()` } });
    if (!changed.length) return;
    const words = changed.map((k) => `${after[k] ? "turned on" : "turned off"} ${FEATURES.find((f) => f.key === k)!.label}`);
    await recordAudit(tx, ctx, {
      action: "update",
      entityType: "organization",
      entityId: ctx.orgId,
      summary: words.join(", ").replace(/^./, (c) => c.toUpperCase()),
      changes: Object.fromEntries(changed.map((k) => [k, { from: before[k], to: after[k] }])),
    });
  });
  cache.set(ctx, Promise.resolve(after));
  return after;
}
