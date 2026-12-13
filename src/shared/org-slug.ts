/**
 * Every organization lives at /{slug}/ (patch.palouse.ai/acme/systems/123).
 * Shared by the server (which picks and checks slugs) and the web app (which
 * reads the slug from the URL).
 */

/** Top-level paths that aren't organizations: sign-in and other pages outside any org, and server routes. */
export const NON_ORG_ROOTS = [
  "sign-in",
  "sign-up",
  "onboarding",
  "forgot-password",
  "reset-password",
  "accept-invitation",
  "oauth",
  "admin",
  "api",
  "mcp",
  "assets",
  "healthz",
  ".well-known",
] as const;

/**
 * The app's own sections. Links from before org URLs (/systems/123) start with
 * one of these; they're sent on to the same page in your current organization.
 */
export const APP_SECTIONS = [
  "systems",
  "services",
  "vendors",
  "incidents",
  "use-cases",
  "artifacts",
  "people",
  "teams",
  "ai",
  "import-export",
  "activity",
  "settings",
  "setup",
  "catalog",
] as const;

/** Words held back so a future page never collides with an organization. */
const HELD_BACK = ["app", "www", "help", "docs", "status", "login", "logout", "signup", "new", "org", "orgs", "me", "static", "favicon.svg", "robots.txt"];

export const RESERVED_SLUGS = new Set<string>([...NON_ORG_ROOTS, ...APP_SECTIONS, ...HELD_BACK]);

export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
export const SLUG_MAX = 48;

export function slugify(name: string) {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX)
    .replace(/-+$/g, "");
}

/** Why a slug can't be used, or null when it can. */
export function slugProblem(slug: string): string | null {
  if (!slug) return "Required";
  if (slug.length > SLUG_MAX) return `At most ${SLUG_MAX} characters`;
  if (!SLUG_PATTERN.test(slug)) return "Lowercase letters, numbers and dashes only, starting and ending with a letter or number";
  if (RESERVED_SLUGS.has(slug)) return `"${slug}" is reserved; choose another`;
  return null;
}

/** The org slug a browser path starts with, if any. */
export function slugFromPath(pathname: string): string | undefined {
  const first = pathname.split("/")[1];
  if (!first) return undefined;
  const decoded = decodeURIComponent(first).toLowerCase();
  return RESERVED_SLUGS.has(decoded) ? undefined : decoded;
}
