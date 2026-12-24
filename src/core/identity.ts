import { and, eq } from "drizzle-orm";
import { identityConnections, systems } from "../db/schema.ts";
import { CATALOG, CATALOG_VENDORS, type CatalogEntry } from "../shared/catalog.ts";
import { vendorKey } from "../shared/vendor-match.ts";
import { recordAudit } from "./audit.ts";
import { requireAdmin } from "./authz.ts";
import type { Ctx } from "./context.ts";
import { AppError, badRequest, notFound } from "./errors.ts";

/**
 * Finding the apps an org's people sign in to through its identity provider,
 * so admins can add them as systems instead of typing hundreds by hand.
 * Read-only. Microsoft Entra ID first; Okta and Google Workspace follow the
 * same shape (a connection per org and provider, and a list of apps).
 */

export const PROVIDERS = ["entra"] as const;
export type Provider = (typeof PROVIDERS)[number];
export const PROVIDER_LABEL: Record<Provider, string> = { entra: "Microsoft Entra ID" };
export const isProvider = (v: unknown): v is Provider => PROVIDERS.includes(v as Provider);

type EntraApp = { clientId: string; clientSecret: string };
let entra: EntraApp | undefined;
let http: typeof fetch = (...a) => fetch(...a);

/** The server installs Patch's own Microsoft app here at startup (tests install a fake `fetch` too). */
export function configureEntra(app: EntraApp | undefined, fetchImpl?: typeof fetch) {
  entra = app;
  if (fetchImpl) http = fetchImpl;
}

export const availableProviders = (): Provider[] => (entra ? ["entra"] : []);

/** Microsoft's own tenant: its first-party apps (Exchange Online, Teams services…) aren't things people pick. */
const MICROSOFT_TENANT = "f8cdef31-a31e-4b4a-93e4-5f571e91255a";

/** Where an org's admin approves Patch's read-only access to their tenant. */
export function entraConsentUrl(redirectUri: string, state: string) {
  if (!entra) throw new AppError(404, "not_configured", "Microsoft Entra ID isn't set up on this Patch install");
  const q = new URLSearchParams({ client_id: entra.clientId, redirect_uri: redirectUri, state });
  return `https://login.microsoftonline.com/organizations/adminconsent?${q}`;
}

/**
 * After consent, the admin signs in to the tenant they named. The `tenant` in
 * Microsoft's consent redirect is only a query parameter anyone can edit, so it
 * can't be trusted by itself: without this step an admin of one org could type
 * in another customer's tenant and read its app list.
 */
export function entraSignInUrl(tenantId: string, redirectUri: string, state: string, nonce: string) {
  if (!entra) throw new AppError(404, "not_configured", "Microsoft Entra ID isn't set up on this Patch install");
  if (!TENANT.test(tenantId)) throw badRequest("That doesn't look like a Microsoft tenant id");
  const q = new URLSearchParams({ client_id: entra.clientId, response_type: "code", response_mode: "query", scope: "openid", redirect_uri: redirectUri, state, nonce });
  return `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/authorize?${q}`;
}

/** Directory roles that can approve application permissions: Global Administrator and Privileged Role Administrator. */
const CONSENT_ROLES = new Set(["62e90394-69f5-4237-9190-012177145e10", "e8611ab8-c189-46e8-94e1-60213ab1f814"]);

/**
 * Exchange the sign-in code and confirm it was one of that tenant's admins (a
 * guest or an ordinary user of the tenant isn't enough). The id token comes
 * straight from Microsoft over TLS, so its claims can be read without checking
 * the signature (OpenID Connect Core 3.1.3.7).
 */
export async function verifyEntraAdmin(input: { tenantId: string; code: string; redirectUri: string; nonce: string }) {
  if (!entra) throw new AppError(404, "not_configured", "Microsoft Entra ID isn't set up on this Patch install");
  const refused = () => new AppError(403, "tenant_not_verified", "Microsoft couldn't confirm that you administer this tenant.");
  if (!TENANT.test(input.tenantId)) throw refused();
  const res = await http(`https://login.microsoftonline.com/${input.tenantId}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: entra.clientId,
      client_secret: entra.clientSecret,
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: input.redirectUri,
      scope: "openid",
    }),
  });
  if (!res.ok) throw refused();
  let claims: { aud?: unknown; tid?: unknown; nonce?: unknown; exp?: unknown; wids?: unknown };
  try {
    const { id_token } = (await res.json()) as { id_token: string };
    claims = JSON.parse(Buffer.from(id_token.split(".")[1]!, "base64url").toString());
  } catch {
    throw refused();
  }
  const sameTenant = typeof claims.tid === "string" && claims.tid.toLowerCase() === input.tenantId.toLowerCase();
  const current = typeof claims.exp === "number" && claims.exp * 1000 > Date.now();
  if (!sameTenant || !current || claims.aud !== entra.clientId || claims.nonce !== input.nonce) throw refused();
  const roles = Array.isArray(claims.wids) ? claims.wids : [];
  if (!roles.some((r) => CONSENT_ROLES.has(String(r).toLowerCase()))) {
    throw new AppError(403, "not_tenant_admin", "Sign in as a Global Administrator or Privileged Role Administrator of this tenant to connect it.");
  }
}

export async function listConnections(ctx: Ctx) {
  const rows = await ctx.db.select().from(identityConnections).where(eq(identityConnections.organizationId, ctx.orgId));
  return {
    available: availableProviders().map((p) => ({ provider: p, label: PROVIDER_LABEL[p] })),
    connections: rows.map((r) => ({
      provider: r.provider as Provider,
      label: PROVIDER_LABEL[r.provider as Provider] ?? r.provider,
      tenantId: r.tenantId,
      connectedAt: r.createdAt,
      lastCheckedAt: r.lastCheckedAt,
    })),
  };
}

const TENANT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function saveConnection(ctx: Ctx, provider: Provider, tenantId: string) {
  requireAdmin(ctx, "Only admins can connect an identity provider");
  if (!TENANT.test(tenantId)) throw badRequest("That doesn't look like a Microsoft tenant id");
  await ctx.db.transaction(async (tx) => {
    await tx
      .insert(identityConnections)
      .values({ organizationId: ctx.orgId, provider, tenantId, connectedByUserId: ctx.actor.userId })
      .onConflictDoUpdate({
        target: [identityConnections.organizationId, identityConnections.provider],
        set: { tenantId, connectedByUserId: ctx.actor.userId, createdAt: new Date(), lastCheckedAt: null },
      });
    await recordAudit(tx, ctx, { action: "update", entityType: "organization", entityId: ctx.orgId, summary: `Connected ${PROVIDER_LABEL[provider]}` });
  });
}

export async function disconnect(ctx: Ctx, provider: Provider) {
  requireAdmin(ctx, "Only admins can disconnect an identity provider");
  await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .delete(identityConnections)
      .where(and(eq(identityConnections.organizationId, ctx.orgId), eq(identityConnections.provider, provider)))
      .returning();
    if (!row) throw notFound("Connection");
    await recordAudit(tx, ctx, {
      action: "update",
      entityType: "organization",
      entityId: ctx.orgId,
      summary: `Disconnected ${PROVIDER_LABEL[provider]}. Remove Patch from the tenant's Enterprise applications to revoke its access there.`,
    });
  });
}

type FoundApp = { externalId: string; displayName: string; homepage: string | null; publisher: string | null };

async function entraApps(tenantId: string): Promise<FoundApp[]> {
  if (!entra) throw new AppError(404, "not_configured", "Microsoft Entra ID isn't set up on this Patch install");
  const tokenRes = await http(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: entra.clientId,
      client_secret: entra.clientSecret,
      scope: "https://graph.microsoft.com/.default",
      grant_type: "client_credentials",
    }),
  });
  if (!tokenRes.ok) {
    throw new AppError(502, "idp_unavailable", "Microsoft refused Patch's sign-in to your tenant. An admin may need to connect Entra ID again.");
  }
  const { access_token } = (await tokenRes.json()) as { access_token: string };
  // Enterprise apps people sign in to (the ones shown in My Apps).
  const q = new URLSearchParams({
    $filter: "tags/any(t:t eq 'WindowsAzureActiveDirectoryIntegratedApp')",
    $select: "id,displayName,homepage,publisherName,appOwnerOrganizationId,accountEnabled",
    $top: "999",
  });
  let url: string | undefined = `https://graph.microsoft.com/v1.0/servicePrincipals?${q}`;
  const apps: FoundApp[] = [];
  for (let page = 0; url && page < 20; page++) {
    const res = await http(url, { headers: { authorization: `Bearer ${access_token}` } });
    if (!res.ok) throw new AppError(502, "idp_unavailable", "Couldn't read the app list from Microsoft Entra ID. Try again in a minute.");
    const body = (await res.json()) as {
      value: { id: string; displayName: string; homepage?: string | null; publisherName?: string | null; appOwnerOrganizationId?: string | null; accountEnabled?: boolean }[];
      "@odata.nextLink"?: string;
    };
    for (const sp of body.value) {
      if (sp.accountEnabled === false || sp.appOwnerOrganizationId === MICROSOFT_TENANT) continue;
      apps.push({ externalId: sp.id, displayName: sp.displayName, homepage: sp.homepage ?? null, publisher: sp.publisherName ?? null });
    }
    url = body["@odata.nextLink"];
  }
  return apps;
}

/** Words admins add to app names in their tenant that aren't part of the product's name. */
const NOISE = new Set(["sso", "saml", "oidc", "oauth", "scim", "prod", "production", "sandbox", "test", "uat", "dev", "app", "login", "portal", "the"]);
const appKey = (name: string) =>
  vendorKey(name.replace(/\([^)]*\)/g, " "))
    .split(" ")
    .filter((w) => !NOISE.has(w))
    .join(" ");

const catalogByKey = new Map(CATALOG.map((e) => [appKey(e.name), e]));
const vendorByKey = new Map(CATALOG_VENDORS.map((v) => [vendorKey(v), v]));

/**
 * What a tenant's app most likely is: a catalog system ("Slack SSO" → Slack),
 * or just its vendor ("Salesforce - Production" → vendor Salesforce).
 */
export function matchApp(displayName: string): { entry?: CatalogEntry; vendor?: string } {
  const key = appKey(displayName);
  if (!key) return {};
  const exact = catalogByKey.get(key);
  if (exact) return { entry: exact, vendor: exact.vendor };
  // The longest catalog name the app's name starts with: "Zoom Video" → Zoom.
  const words = key.split(" ");
  for (let n = words.length - 1; n > 0; n--) {
    const e = catalogByKey.get(words.slice(0, n).join(" "));
    if (e) return { entry: e, vendor: e.vendor };
  }
  for (let n = words.length; n > 0; n--) {
    const v = vendorByKey.get(words.slice(0, n).join(" "));
    if (v) return { vendor: v };
  }
  return {};
}

/** The apps in the org's identity provider, each with what it would be added as and whether it's already in Patch. */
export async function discoverApps(ctx: Ctx, provider: Provider) {
  requireAdmin(ctx, "Only admins can check for apps");
  const [conn] = await ctx.db
    .select()
    .from(identityConnections)
    .where(and(eq(identityConnections.organizationId, ctx.orgId), eq(identityConnections.provider, provider)));
  if (!conn) throw notFound("Connection");
  const apps = await entraApps(conn.tenantId);
  const existing = await ctx.db.select({ name: systems.name }).from(systems).where(eq(systems.organizationId, ctx.orgId));
  const have = new Set(existing.map((s) => s.name.trim().toLowerCase()));
  await ctx.db
    .update(identityConnections)
    .set({ lastCheckedAt: new Date() })
    .where(and(eq(identityConnections.organizationId, ctx.orgId), eq(identityConnections.provider, provider)));

  const seen = new Set<string>();
  return apps
    .map((a) => {
      const { entry, vendor } = matchApp(a.displayName);
      const name = entry?.name ?? a.displayName.trim();
      return {
        externalId: a.externalId,
        appName: a.displayName,
        name,
        vendor: vendor ?? null,
        category: entry?.category ?? null,
        url: entry?.url ?? (a.homepage?.startsWith("https://") ? a.homepage : null),
        matched: !!entry,
        inPatch: have.has(name.toLowerCase()) || have.has(a.displayName.trim().toLowerCase()),
      };
    })
    .filter((a) => {
      // Several tenant apps for one product (prod and sandbox) become one system.
      const k = a.name.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) => Number(a.inPatch) - Number(b.inPatch) || a.name.localeCompare(b.name));
}
