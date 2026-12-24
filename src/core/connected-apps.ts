import { and, desc, eq, max } from "drizzle-orm";
import type { DB } from "../db/client.ts";
import { oauthAccessToken, oauthClient, oauthConsent, oauthRefreshToken } from "../db/schema.ts";
import { recordAudit } from "./audit.ts";
import type { Ctx } from "./context.ts";
import { forbidden, notFound } from "./errors.ts";

/**
 * Apps (MCP clients) the signed-in user connected to this org by signing in.
 * A connection is the user's consent for one client and one org; its refresh
 * tokens keep it alive.
 */

/** Clients that identify themselves with a metadata document use its HTTPS URL as their client id. */
function verifiedDomain(clientId: string) {
  if (!/^https:\/\//i.test(clientId)) return null;
  try {
    return new URL(clientId).hostname;
  } catch {
    return null;
  }
}

function requireSignedIn(ctx: Ctx) {
  // An app (or a token) must not be able to see or cut off other connections.
  if (ctx.actor.type !== "user") throw forbidden("Sign in to Patch to manage connected apps");
}

export async function listConnectedApps(ctx: Ctx) {
  requireSignedIn(ctx);
  const lastActive = ctx.db
    .select({ clientId: oauthRefreshToken.clientId, at: max(oauthRefreshToken.createdAt).as("last_active") })
    .from(oauthRefreshToken)
    .where(and(eq(oauthRefreshToken.userId, ctx.actor.userId), eq(oauthRefreshToken.referenceId, ctx.orgId)))
    .groupBy(oauthRefreshToken.clientId)
    .as("la");
  const rows = await ctx.db
    .select({
      id: oauthConsent.id,
      clientId: oauthConsent.clientId,
      scopes: oauthConsent.scopes,
      connectedAt: oauthConsent.createdAt,
      updatedAt: oauthConsent.updatedAt,
      name: oauthClient.name,
      uri: oauthClient.uri,
      lastActiveAt: lastActive.at,
    })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .leftJoin(lastActive, eq(lastActive.clientId, oauthConsent.clientId))
    .where(and(eq(oauthConsent.userId, ctx.actor.userId), eq(oauthConsent.referenceId, ctx.orgId)))
    .orderBy(desc(oauthConsent.createdAt));
  return rows.map((r) => ({
    id: r.id,
    name: r.name || "Unnamed app",
    uri: r.uri,
    verifiedDomain: verifiedDomain(r.clientId),
    access: r.scopes.includes("patch:write") ? ("write" as const) : ("read" as const),
    connectedAt: r.updatedAt ?? r.connectedAt,
    lastActiveAt: r.lastActiveAt,
  }));
}

/**
 * Disconnect an app: forget the consent and revoke its tokens for this org.
 * The MCP endpoint also checks the consent on every call (see
 * isConnectionActive), so the app is cut off at once, not when its current
 * access token expires.
 */
export async function disconnectApp(ctx: Ctx, consentId: string) {
  requireSignedIn(ctx);
  await ctx.db.transaction(async (tx) => {
    const [consent] = await tx
      .delete(oauthConsent)
      .where(
        and(
          eq(oauthConsent.id, consentId),
          eq(oauthConsent.userId, ctx.actor.userId),
          eq(oauthConsent.referenceId, ctx.orgId),
        ),
      )
      .returning();
    if (!consent) throw notFound("Connected app");
    const owned = (table: typeof oauthRefreshToken | typeof oauthAccessToken) =>
      and(eq(table.clientId, consent.clientId), eq(table.userId, ctx.actor.userId), eq(table.referenceId, ctx.orgId));
    await tx.delete(oauthAccessToken).where(owned(oauthAccessToken));
    await tx.delete(oauthRefreshToken).where(owned(oauthRefreshToken));
    const [client] = await tx.select({ name: oauthClient.name }).from(oauthClient).where(eq(oauthClient.clientId, consent.clientId));
    await recordAudit(tx, ctx, {
      action: "delete",
      entityType: "connected_app",
      entityId: consentId,
      summary: `Disconnected ${client?.name || "an app"}`,
      changes: { clientId: consent.clientId },
    });
  });
}

/** True while the user's consent for this client and org stands. Checked on every MCP call made with an OAuth token. */
export async function isConnectionActive(db: DB, grant: { userId: string; orgId: string; clientId: string }) {
  const [row] = await db
    .select({ id: oauthConsent.id })
    .from(oauthConsent)
    .where(
      and(
        eq(oauthConsent.userId, grant.userId),
        eq(oauthConsent.referenceId, grant.orgId),
        eq(oauthConsent.clientId, grant.clientId),
      ),
    )
    .limit(1);
  return !!row;
}
