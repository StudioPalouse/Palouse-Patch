function bool(value: string | undefined, fallback: boolean) {
  if (value === undefined || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

const env = process.env;

export const config = {
  port: Number(env.PORT ?? 3000),
  databaseUrl: env.DATABASE_URL ?? "postgres://patch:patch@localhost:5432/patch",
  databasePoolSize: Number(env.DATABASE_POOL_SIZE ?? 5),
  baseUrl: env.PATCH_BASE_URL ?? `http://localhost:${env.PORT ?? 3000}`,
  authSecret: env.BETTER_AUTH_SECRET,
  allowSignup: bool(env.PATCH_ALLOW_SIGNUP, true),
  autoMigrate: bool(env.PATCH_AUTO_MIGRATE, true),
  requireWorkEmail: bool(env.PATCH_REQUIRE_WORK_EMAIL, false),
  blockedEmailDomains: (env.PATCH_BLOCKED_EMAIL_DOMAINS ?? "").split(",").map((d) => d.trim()).filter(Boolean),
  resendApiKey: env.RESEND_API_KEY || undefined,
  mailFrom: env.MAIL_FROM || "Patch <patch@palouse.ai>",
  isProduction: env.NODE_ENV === "production",
  /** Master admins who can always reach the admin center (comma-separated emails). More can be added there. */
  platformAdminEmails: (env.PATCH_PLATFORM_ADMINS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean),
  /**
   * Microsoft app used to read an org's Entra ID app list after its admin consents
   * (multi-tenant, application permission Application.Read.All). Unset: the
   * Entra ID import is hidden.
   */
  entraClientId: env.PATCH_ENTRA_CLIENT_ID || undefined,
  entraClientSecret: env.PATCH_ENTRA_CLIENT_SECRET || undefined,
  /** Fetch site icons for systems' logos. Turn off on installs without internet access. */
  siteIcons: bool(env.PATCH_SITE_ICONS, true),
  /**
   * Header that holds the visitor's IP, for sign-in rate limits, e.g. fly-client-ip.
   * Only set one that your proxy always overwrites: otherwise visitors can fake it.
   * Unset: x-forwarded-for, used only when it holds a single address.
   */
  clientIpHeader: env.PATCH_CLIENT_IP_HEADER?.trim().toLowerCase() || undefined,
  /** Host that serves the admin center, e.g. admin.patch.example.com. Unset: the admin center is at /admin on any host (development). */
  adminHost: env.PATCH_ADMIN_HOST?.trim().toLowerCase() || undefined,
};

if (config.isProduction && (!config.authSecret || config.authSecret.length < 32)) {
  throw new Error("BETTER_AUTH_SECRET must be set to at least 32 characters in production");
}
