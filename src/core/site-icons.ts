import { and, eq } from "drizzle-orm";
import type { DB } from "../db/client.ts";
import { siteIcons, systemLogos, systems, vendors } from "../db/schema.ts";
import { CATALOG } from "../shared/catalog.ts";
import { recordAudit } from "./audit.ts";
import { requireSystemEditor } from "./authz.ts";
import type { Ctx } from "./context.ts";
import { badRequest, notFound } from "./errors.ts";

/**
 * Logos for systems: one an admin or owner uploaded, else the icon of the
 * system's site (or its vendor's), which Patch's server fetches and caches by
 * domain. Browsers only ever load logos from Patch.
 */

export type Fetched = { status: number; url: string; contentType: string; body: Buffer };
type Fetcher = (url: string, opts: { maxBytes: number; accept: string }) => Promise<Fetched>;

/** Installed by the server (a fetcher that only reaches public addresses). Without one, Patch never fetches icons. */
let fetcher: Fetcher | undefined;
export function setIconFetcher(fn: Fetcher | undefined) {
  fetcher = fn;
}

const REFRESH_MS = 30 * 24 * 60 * 60_000;
const RETRY_MS = 24 * 60 * 60_000;
const MAX_ICON = 200 * 1024;
const MAX_UPLOAD = 256 * 1024;

export type Image = { contentType: string; data: Buffer };

/** The real type of an image from its first bytes (never trust the server's header), or null. */
export function sniffImage(b: Buffer): string | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.subarray(0, 4).toString("latin1") === "GIF8") return "image/gif";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (b.length >= 4 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return "image/x-icon";
  const head = b.subarray(0, 1024).toString("utf8").trimStart().toLowerCase();
  if ((head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) && !b.toString("utf8").toLowerCase().includes("<script")) return "image/svg+xml";
  return null;
}

/** Icons a page declares, best first, then /favicon.ico. */
export function iconCandidates(html: string, base: string): string[] {
  const found: { href: string; score: number }[] = [];
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const attr = (name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag)?.slice(1).find((v) => v !== undefined);
    const rel = (attr("rel") ?? "").toLowerCase().split(/\s+/);
    const href = attr("href");
    if (!href || !rel.some((r) => r === "icon" || r === "apple-touch-icon" || r === "apple-touch-icon-precomposed")) continue;
    const type = (attr("type") ?? "").toLowerCase();
    const sizes = (attr("sizes") ?? "").toLowerCase();
    const px = Math.max(0, ...[...sizes.matchAll(/(\d+)x\d+/g)].map((m) => Number(m[1])));
    let score = px || (rel.includes("icon") ? 32 : 180);
    if (type.includes("svg") || sizes === "any" || /\.svg(\?|$)/i.test(href)) score = 256;
    // Very large icons are often splash images; anything from 64 to 256 looks crisp.
    if (score > 256) score = 256 - score / 1000;
    try {
      found.push({ href: new URL(href.replace(/&amp;/g, "&"), base).toString(), score });
    } catch {
      // A malformed href; skip it.
    }
  }
  const out = found.sort((a, b) => b.score - a.score).map((f) => f.href);
  out.push(new URL("/favicon.ico", base).toString());
  return [...new Set(out)].filter((u) => u.startsWith("https://"));
}

export function domainOf(url: string | null | undefined) {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

async function fetchIcon(domain: string): Promise<{ image: Image; sourceUrl: string } | null> {
  if (!fetcher) return null;
  let candidates = [`https://${domain}/favicon.ico`];
  try {
    const page = await fetcher(`https://${domain}/`, { maxBytes: 512 * 1024, accept: "text/html" });
    if (page.status === 200 && page.contentType.includes("html")) candidates = iconCandidates(page.body.toString("utf8"), page.url);
  } catch {
    // No page; still try /favicon.ico.
  }
  for (const url of candidates.slice(0, 4)) {
    try {
      const res = await fetcher(url, { maxBytes: MAX_ICON, accept: "image/*" });
      const type = res.status === 200 ? sniffImage(res.body) : null;
      if (type && res.body.length > 0) return { image: { contentType: type, data: res.body }, sourceUrl: url };
    } catch {
      // Try the next one.
    }
  }
  return null;
}

const inFlight = new Map<string, Promise<Image | null>>();

/** A domain's icon from the cache, fetching it when missing or stale. Failures are remembered for a day. */
export async function siteIcon(db: DB, domain: string): Promise<Image | null> {
  const [row] = await db.select().from(siteIcons).where(eq(siteIcons.domain, domain));
  const age = row ? Date.now() - row.fetchedAt.getTime() : Infinity;
  const cached = row?.data && row.contentType ? { contentType: row.contentType, data: row.data } : null;
  if (row && age < (cached ? REFRESH_MS : RETRY_MS)) return cached;
  if (!fetcher) return cached;

  let p = inFlight.get(domain);
  if (!p) {
    p = (async () => {
      const got = await fetchIcon(domain);
      // A refresh that fails keeps the icon we had.
      const values = got
        ? { contentType: got.image.contentType, data: got.image.data, sourceUrl: got.sourceUrl, fetchedAt: new Date() }
        : cached
          ? { fetchedAt: new Date(Date.now() - REFRESH_MS + RETRY_MS) }
          : { contentType: null, data: null, sourceUrl: null, fetchedAt: new Date() };
      await db.insert(siteIcons).values({ domain, ...values }).onConflictDoUpdate({ target: siteIcons.domain, set: values });
      return got?.image ?? cached;
    })().finally(() => inFlight.delete(domain));
    inFlight.set(domain, p);
  }
  return p;
}

/** A system's logo: uploaded, else its link's site icon, else its vendor's. */
export async function systemLogo(ctx: Ctx, systemId: string): Promise<Image | null> {
  const [row] = await ctx.db
    .select({ url: systems.url, website: vendors.website, logoType: systemLogos.contentType, logo: systemLogos.data })
    .from(systems)
    .leftJoin(vendors, eq(vendors.id, systems.vendorId))
    .leftJoin(systemLogos, eq(systemLogos.systemId, systems.id))
    .where(and(eq(systems.id, systemId), eq(systems.organizationId, ctx.orgId)));
  if (!row) throw notFound("System");
  if (row.logo && row.logoType) return { contentType: row.logoType, data: row.logo };
  for (const domain of [domainOf(row.url), domainOf(row.website)]) {
    if (!domain) continue;
    const icon = await siteIcon(ctx.db, domain);
    if (icon) return icon;
  }
  return null;
}

const catalogDomains = new Set(CATALOG.map((e) => domainOf(e.url)!));

/**
 * The icon for a link that isn't a saved system yet (catalog tiles, apps found
 * in an identity provider). Only for catalog domains and domains this org
 * already uses, so Patch can't be asked to fetch from anywhere.
 */
export async function iconForUrl(ctx: Ctx, url: string): Promise<Image | null> {
  const domain = domainOf(url);
  if (!domain) return null;
  if (!catalogDomains.has(domain)) {
    const own = await ctx.db
      .select({ url: systems.url, website: vendors.website })
      .from(systems)
      .leftJoin(vendors, eq(vendors.id, systems.vendorId))
      .where(eq(systems.organizationId, ctx.orgId));
    if (!own.some((r) => domainOf(r.url) === domain || domainOf(r.website) === domain)) return null;
  }
  return siteIcon(ctx.db, domain);
}

const RASTER = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

/** Upload a logo (a data: URL). PNG, JPEG, WebP or GIF; SVG isn't accepted from uploads. */
export async function setSystemLogo(ctx: Ctx, systemId: string, input: { dataUrl?: unknown }) {
  await requireSystemEditor(ctx, systemId);
  const m = typeof input.dataUrl === "string" ? /^data:[^;,]*;base64,(.+)$/.exec(input.dataUrl) : null;
  if (!m) throw badRequest("Send the image as a base64 data URL in `dataUrl`");
  const data = Buffer.from(m[1]!, "base64");
  if (data.length > MAX_UPLOAD) throw badRequest("Logos can be up to 256 KB");
  const contentType = sniffImage(data);
  if (!contentType || !RASTER.has(contentType)) throw badRequest("Use a PNG, JPEG, WebP or GIF image");
  await ctx.db.transaction(async (tx) => {
    const [sys] = await tx.select({ name: systems.name }).from(systems).where(and(eq(systems.id, systemId), eq(systems.organizationId, ctx.orgId)));
    if (!sys) throw notFound("System");
    await tx
      .insert(systemLogos)
      .values({ systemId, organizationId: ctx.orgId, contentType, data })
      .onConflictDoUpdate({ target: systemLogos.systemId, set: { contentType, data, updatedAt: new Date() } });
    await tx.update(systems).set({ updatedAt: new Date() }).where(eq(systems.id, systemId));
    await recordAudit(tx, ctx, { action: "update", entityType: "system", entityId: systemId, summary: `Changed the logo of "${sys.name}"` });
  });
}

export async function removeSystemLogo(ctx: Ctx, systemId: string) {
  await requireSystemEditor(ctx, systemId);
  await ctx.db.transaction(async (tx) => {
    const [gone] = await tx
      .delete(systemLogos)
      .where(and(eq(systemLogos.systemId, systemId), eq(systemLogos.organizationId, ctx.orgId)))
      .returning({ id: systemLogos.systemId });
    if (!gone) throw notFound("Logo");
    await tx.update(systems).set({ updatedAt: new Date() }).where(eq(systems.id, systemId));
    await recordAudit(tx, ctx, { action: "update", entityType: "system", entityId: systemId, summary: "Removed an uploaded logo; the site's icon is used again" });
  });
}
