import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../lib/api.ts";
import { timeAgo } from "../lib/format.ts";
import { UrlLogo } from "./logo.tsx";
import { Button, Card, ErrorBanner, Table, Td, TextLink } from "./ui.tsx";

type Integrations = {
  available: { provider: string; label: string }[];
  connections: { provider: string; label: string; tenantId: string; connectedAt: string; lastCheckedAt: string | null }[];
};
type FoundApp = {
  externalId: string;
  appName: string;
  name: string;
  vendor: string | null;
  category: string | null;
  url: string | null;
  matched: boolean;
  inPatch: boolean;
};

export const useIntegrations = () => useQuery({ queryKey: ["integrations"], queryFn: () => api.get<Integrations>("/integrations") });

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** Settings, Import and export: the catalog, and apps found in the org's identity provider. */
export function OtherWaysCard() {
  const integrations = useIntegrations();
  const params = new URLSearchParams(window.location.search);
  const returned = params.get("idp") ? { connected: params.get("connected") === "1", error: params.get("error") } : null;
  const connect = useMutation({
    mutationFn: () => api.post<{ url: string }>("/integrations/entra/connect", {}),
    onSuccess: ({ url }) => window.location.assign(url),
  });
  const entra = integrations.data?.connections.find((c) => c.provider === "entra");
  const entraAvailable = integrations.data?.available.some((a) => a.provider === "entra");

  return (
    <Card title="Other ways to add systems">
      <ul className="divide-y divide-stone-100">
        <li className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0">
          <div>
            <div className="text-sm font-medium text-stone-900">Pick from the catalog</div>
            <div className="text-sm text-stone-600">About 270 popular systems with their vendor, category and link filled in.</div>
          </div>
          <TextLink to="/catalog">Open the catalog</TextLink>
        </li>
        {entraAvailable && (
          <li className="py-3 last:pb-0">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-stone-900">Microsoft Entra ID</div>
                <div className="text-sm text-stone-600">
                  {entra
                    ? `Connected ${timeAgo(entra.connectedAt)}${entra.lastCheckedAt ? `, last checked ${timeAgo(entra.lastCheckedAt)}` : ""}. Patch can read your enterprise apps, nothing else.`
                    : "Find the apps people sign in to with single sign-on. An admin of your Microsoft tenant approves read-only access once."}
                </div>
              </div>
              {!entra && (
                <Button variant="secondary" disabled={connect.isPending} onClick={() => connect.mutate()}>
                  {connect.isPending ? "Opening Microsoft…" : "Connect"}
                </Button>
              )}
            </div>
            {returned?.connected && entra && <p className="mt-2 text-sm text-leaf-800" role="status">Connected. Check for apps to see what's there.</p>}
            {returned?.error && <ErrorBanner error={new Error(`Microsoft Entra ID wasn't connected: ${returned.error}`)} />}
            <ErrorBanner error={connect.error} />
            {entra && <EntraApps />}
          </li>
        )}
      </ul>
    </Card>
  );
}

function EntraApps() {
  const qc = useQueryClient();
  const [apps, setApps] = useState<FoundApp[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [added, setAdded] = useState<number | null>(null);
  const check = useMutation({
    mutationFn: () => api.get<FoundApp[]>("/integrations/entra/apps"),
    onSuccess: (found) => {
      setApps(found);
      setPicked(new Set(found.filter((a) => !a.inPatch).map((a) => a.externalId)));
      setAdded(null);
      qc.invalidateQueries({ queryKey: ["integrations"] });
    },
  });
  const add = useMutation({
    mutationFn: (list: FoundApp[]) =>
      api.post<{ created: unknown[] }>("/systems/bulk", { systems: list.map(({ name, vendor, category, url }) => ({ name, vendor, category, url })) }),
    onSuccess: async (r) => {
      setAdded(r.created.length);
      setApps(null);
      await qc.invalidateQueries();
    },
  });
  const disconnect = useMutation({
    mutationFn: () => api.del("/integrations/entra"),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["integrations"] }),
  });

  const fresh = apps?.filter((a) => !a.inPatch) ?? [];
  const chosen = fresh.filter((a) => picked.has(a.externalId));
  const toggle = (id: string) => setPicked((p) => (p.has(id) ? new Set([...p].filter((x) => x !== id)) : new Set([...p, id])));

  return (
    <div className="mt-3 space-y-3">
      <ErrorBanner error={check.error ?? add.error ?? disconnect.error} />
      {added !== null && (
        <p className="text-sm text-leaf-800" role="status">
          Added {plural(added, "system")}. <TextLink to="/systems">See your systems</TextLink>
        </p>
      )}
      {!apps && (
        <div className="flex flex-wrap gap-2">
          <Button disabled={check.isPending} onClick={() => check.mutate()}>
            {check.isPending ? "Checking…" : "Check for apps"}
          </Button>
          <Button variant="ghost" disabled={disconnect.isPending} onClick={() => disconnect.mutate()}>
            Disconnect
          </Button>
        </div>
      )}
      {apps && (
        <>
          <p className="text-sm text-stone-600">
            Found {plural(apps.length, "app")}: {fresh.filter((a) => a.matched).length} matched to the catalog, {fresh.filter((a) => !a.matched).length} not in the catalog,{" "}
            {apps.length - fresh.length} already in Patch. Untick any you don't want as systems.
          </p>
          {fresh.length > 0 && (
            <Table head={["Add", "App in Entra ID", "Adds as"]}>
              {fresh.map((a) => (
                <tr key={a.externalId}>
                  <Td className="w-8">
                    <input type="checkbox" checked={picked.has(a.externalId)} onChange={() => toggle(a.externalId)} aria-label={`Add ${a.appName}`} />
                  </Td>
                  <Td>
                    <span className="flex items-center gap-2">
                      <UrlLogo url={a.url} name={a.name} size="sm" />
                      {a.appName}
                    </span>
                  </Td>
                  <Td>
                    <span className="font-medium text-stone-900">{a.name}</span>
                    <span className="block text-xs text-stone-500">
                      {a.matched ? [a.vendor, a.category].filter(Boolean).join(" · ") : <span className="text-amber-700">Not in the catalog{a.vendor ? ` · ${a.vendor}` : ""}</span>}
                    </span>
                  </Td>
                </tr>
              ))}
            </Table>
          )}
          <div className="flex flex-wrap gap-2">
            <Button disabled={!chosen.length || add.isPending} onClick={() => add.mutate(chosen)}>
              {add.isPending ? "Adding…" : chosen.length ? `Add ${plural(chosen.length, "system")}` : "Add systems"}
            </Button>
            <Button variant="ghost" onClick={() => setApps(null)}>
              Cancel
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
