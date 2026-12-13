import { eq, like, or } from "drizzle-orm";
import type { DB } from "../db/client.ts";
import { organization } from "../db/schema.ts";
import { RESERVED_SLUGS, SLUG_MAX, slugify } from "../shared/org-slug.ts";

/**
 * The slug a new organization gets: its name in URL form ("Acme Corp" → acme-corp),
 * with a number added when that's taken or reserved (acme-corp-2). Slugs are fixed
 * after this; only the admin center changes them.
 */
export async function uniqueOrgSlug(db: DB, name: string) {
  const base = slugify(name).slice(0, SLUG_MAX - 4).replace(/-+$/g, "") || "org";
  const rows = await db
    .select({ slug: organization.slug })
    .from(organization)
    .where(or(eq(organization.slug, base), like(organization.slug, `${base}-%`)));
  const taken = new Set(rows.map((r) => r.slug));
  const free = (s: string) => !taken.has(s) && !RESERVED_SLUGS.has(s);
  if (free(base)) return base;
  for (let n = 2; ; n++) if (free(`${base}-${n}`)) return `${base}-${n}`;
}

export async function orgBySlug(db: DB, slug: string) {
  const [row] = await db.select({ id: organization.id, name: organization.name, slug: organization.slug }).from(organization).where(eq(organization.slug, slug));
  return row;
}

/** The caller's org, for the app header and links. */
export async function orgSummary(ctx: { db: DB; orgId: string }) {
  const [row] = await ctx.db.select({ id: organization.id, name: organization.name, slug: organization.slug }).from(organization).where(eq(organization.id, ctx.orgId));
  return row!;
}
