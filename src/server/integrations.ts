import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "../db/client.ts";
import { member, organization } from "../db/schema.ts";
import type { OrgRole } from "../core/context.ts";
import { AppError } from "../core/errors.ts";
import { entraConsentUrl, entraSignInUrl, saveConnection, verifyEntraAdmin } from "../core/identity.ts";
import { auth } from "./auth.ts";
import { config } from "./config.ts";

/**
 * Connecting an identity provider by admin consent: Patch sends the admin to
 * Microsoft with a signed state naming the org and admin, and Microsoft sends
 * them back here naming the tenant they approved. That name can be edited on
 * the way, so the admin then signs in to the tenant to prove it's theirs, and
 * comes back here a second time before anything is saved.
 */

export const ENTRA_CALLBACK_PATH = "/api/integrations/entra/callback";
const secret = () => config.authSecret ?? "dev-only-secret-change-me-dev-only-secret";
const STATE_TTL_MS = 15 * 60_000;

/** `tenant` and `nonce` are set for the second step, the sign-in. */
type State = { orgId: string; userId: string; exp: number; tenant?: string; nonce?: string };

export function signState(s: Omit<State, "exp">) {
  const body = Buffer.from(JSON.stringify({ ...s, exp: Date.now() + STATE_TTL_MS })).toString("base64url");
  return `${body}.${createHmac("sha256", secret()).update(body).digest("base64url")}`;
}

export function readState(value: string | undefined): State | null {
  const [body, sig] = (value ?? "").split(".");
  if (!body || !sig) return null;
  const want = Buffer.from(createHmac("sha256", secret()).update(body).digest("base64url"));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const state = JSON.parse(Buffer.from(body, "base64url").toString()) as State;
  return state.exp > Date.now() ? state : null;
}

const redirectUri = `${config.baseUrl}${ENTRA_CALLBACK_PATH}`;

export const entraConsent = (orgId: string, userId: string) => entraConsentUrl(redirectUri, signState({ orgId, userId }));

export const integrationCallbacks = new Hono().get("/entra/callback", async (c) => {
  const state = readState(c.req.query("state"));
  if (!state) throw new AppError(400, "bad_state", "This connection link expired. Start again from Settings.");
  const [org] = await db.select({ slug: organization.slug }).from(organization).where(eq(organization.id, state.orgId));
  const back = (q: Record<string, string>) => c.redirect(`/${org?.slug ?? ""}/settings/import-export?${new URLSearchParams(q)}`);

  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session || session.user.id !== state.userId) throw new AppError(403, "forbidden", "Sign in as the admin who started connecting, then try again.");
  const error = c.req.query("error");
  if (error) return back({ idp: "entra", error: c.req.query("error_description")?.split("\n")[0] ?? error });
  if (!state.tenant || !state.nonce) {
    const tenant = c.req.query("tenant");
    if (c.req.query("admin_consent")?.toLowerCase() !== "true" || !tenant) return back({ idp: "entra", error: "Microsoft didn't confirm the approval." });
    const nonce = randomBytes(16).toString("base64url");
    return c.redirect(entraSignInUrl(tenant, redirectUri, signState({ orgId: state.orgId, userId: state.userId, tenant, nonce }), nonce));
  }
  const code = c.req.query("code");
  if (!code) return back({ idp: "entra", error: "Microsoft didn't confirm the sign-in." });
  try {
    await verifyEntraAdmin({ tenantId: state.tenant, code, redirectUri, nonce: state.nonce });
  } catch (e) {
    if (e instanceof AppError) return back({ idp: "entra", error: e.message });
    throw e;
  }

  const [m] = await db
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, state.orgId), eq(member.userId, state.userId)));
  if (!m) throw new AppError(403, "forbidden", "You are not a member of this organization");
  await saveConnection(
    { db, orgId: state.orgId, role: m.role as OrgRole, actor: { type: "user", userId: session.user.id, label: session.user.name } },
    "entra",
    state.tenant,
  );
  return back({ idp: "entra", connected: "1" });
});
