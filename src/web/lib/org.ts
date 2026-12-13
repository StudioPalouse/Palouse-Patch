import { useQuery } from "@tanstack/react-query";
import type { LocationRewrite } from "@tanstack/react-router";
import { NON_ORG_ROOTS, slugFromPath } from "../../shared/org-slug.ts";
import { api, type Me } from "./api.ts";
import { authClient } from "./auth.ts";

/**
 * Every org page lives under the org's slug: /acme/systems/123. The router
 * works with paths without it (/systems/123), and this rewrite adds and strips
 * the slug at the edges, so links inside the app never mention the org.
 */
let current: string | undefined = slugFromPath(window.location.pathname);

/** The org slug the app is showing (from the URL), if any yet. */
export const currentOrgSlug = () => current;
export const setCurrentOrgSlug = (slug: string) => {
  current = slug;
};

const nonOrg = new Set<string>(NON_ORG_ROOTS);

export const orgRewrite: LocationRewrite = {
  input: ({ url }) => {
    const slug = slugFromPath(url.pathname);
    if (!slug) return undefined;
    current = slug;
    const raw = url.pathname.split("/")[1]!;
    url.pathname = url.pathname.slice(raw.length + 1) || "/";
    return url;
  },
  output: ({ url }) => {
    if (!current || nonOrg.has(url.pathname.split("/")[1] ?? "")) return undefined;
    url.pathname = url.pathname === "/" ? `/${current}` : `/${current}${url.pathname}`;
    return url;
  },
};

/** Open another org (a full load, so nothing from this org's pages carries over). */
export function openOrg(slug: string) {
  window.location.assign(`/${slug}`);
}

export const useMe = () => useQuery({ queryKey: ["me"], queryFn: () => api.get<Me>("/me"), retry: false });

/** The orgs the signed-in person belongs to, for the org menu. */
export const useMyOrgs = () =>
  useQuery({
    queryKey: ["my-orgs"],
    queryFn: async () => {
      const { data, error } = await authClient.organization.list();
      if (error) throw new Error(error.message ?? "Could not load your organizations");
      return data ?? [];
    },
  });

/** This org with its members and invitations (Better Auth's view), by id so it never follows another tab. */
export function useFullOrg() {
  const me = useMe();
  const organizationId = me.data?.org.id;
  return useQuery({
    queryKey: ["full-org", organizationId],
    enabled: !!organizationId,
    queryFn: async () => {
      const { data, error } = await authClient.organization.getFullOrganization({ query: { organizationId } });
      if (error) throw new Error(error.message ?? "Could not load the organization");
      return data!;
    },
  });
}
