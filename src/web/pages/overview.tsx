import { useQuery } from "@tanstack/react-query";
import { Badge, Card, LinkButton, PageHeader, TextLink } from "../components/ui.tsx";
import { api, type Artifact, type Incident, type Person, type System, type UseCase } from "../lib/api.ts";
import { timeAgo } from "../lib/format.ts";
import { pathOf } from "./systems.tsx";
import { authClient } from "../lib/auth.ts";
import { ActivityFeed } from "./activity.tsx";
import { useMe } from "./ai.tsx";
import { label } from "../../shared/domain.ts";

type AwaitingReview = {
  useCases: { id: string; title: string; submittedBy: string | null }[];
  artifacts: { id: string; name: string; type: string; systemName: string; submittedBy: string | null }[];
};

/** Submitted use cases and artifacts the viewer can approve. Hidden when there are none. */
function ReviewQueue() {
  const queue = useQuery({ queryKey: ["review"], queryFn: () => api.get<AwaitingReview>("/review") });
  const items = [
    ...(queue.data?.useCases.map((u) => ({ key: u.id, to: `/use-cases/${u.id}`, title: u.title, what: "Use case", by: u.submittedBy })) ?? []),
    ...(queue.data?.artifacts.map((a) => ({ key: a.id, to: `/artifacts/${a.id}`, title: a.name, what: `${label(a.type)} on ${a.systemName}`, by: a.submittedBy })) ?? []),
  ];
  if (items.length === 0) return null;
  return (
    <Card title={`Waiting for your review (${items.length})`}>
      <ul className="divide-y divide-stone-100 text-sm">
        {items.map((i) => (
          <li key={i.key} className="py-2">
            <TextLink to={i.to}>{i.title}</TextLink>
            <div className="text-xs text-stone-500">
              {i.what}
              {i.by ? ` · submitted by ${i.by}` : ""}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Systems and services with an open status issue. Hidden when everything is running normally. */
function ActiveIssues({ systems }: { systems: System[] | undefined }) {
  const down = (systems ?? []).filter((s) => s.currentStatus);
  if (down.length === 0) return null;
  return (
    <Card title={`Active issues (${down.length})`}>
      <ul className="divide-y divide-stone-100 text-sm">
        {down.map((s) => (
          <li key={s.id} className="py-2">
            <div className="flex items-center justify-between gap-3">
              <TextLink to={pathOf(s)}>{s.name}</TextLink>
              <Badge value={s.currentStatus!.status} />
            </div>
            <p className="mt-0.5 line-clamp-2 text-stone-700">{s.currentStatus!.message}</p>
            <div className="text-xs text-stone-500">Updated {timeAgo(s.currentStatus!.createdAt)}</div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Security incidents that aren't resolved yet. Hidden when there are none. */
function OpenIncidents() {
  const open = useQuery({ queryKey: ["incidents", "open"], queryFn: () => api.get<Incident[]>("/incidents?open=true") });
  if (!open.data?.length) return null;
  return (
    <Card title={`Open security incidents (${open.data.length})`} actions={<TextLink to="/incidents">All incidents</TextLink>}>
      <ul className="divide-y divide-stone-100 text-sm">
        {open.data.map((i) => (
          <li key={i.id} className="flex items-center justify-between gap-3 py-2">
            <div>
              <TextLink to={`/incidents/${i.id}`}>{i.title}</TextLink>
              <div className="text-xs text-stone-500">
                {[i.vendorName, `${i.affectedCount} affected`, i.unknownCount ? `${i.unknownCount} not assessed` : null].filter(Boolean).join(" · ")}
              </div>
            </div>
            <Badge value={i.severity} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Stat({ label, value, to }: { label: string; value: number | undefined; to: string }) {
  return (
    <TextLink to={to}>
      <div className="rounded-lg border border-stone-200 bg-white p-4 transition hover:border-leaf-500">
        <div className="text-xs font-medium tracking-wide text-stone-500 uppercase">{label}</div>
        <div className="mt-1 text-3xl font-semibold text-stone-900 tabular-nums">{value ?? "–"}</div>
      </div>
    </TextLink>
  );
}

export function OverviewPage() {
  const org = useMe();
  const on = org.data?.features;
  const systems = useQuery({ queryKey: ["systems", "", ""], queryFn: () => api.get<System[]>("/systems") });
  const useCases = useQuery({ queryKey: ["use-cases", "", ""], queryFn: () => api.get<UseCase[]>("/use-cases"), enabled: !!on?.use_cases });
  const artifacts = useQuery({ queryKey: ["artifacts", "", ""], queryFn: () => api.get<Artifact[]>("/artifacts"), enabled: !!on?.artifacts });
  const people = useQuery({ queryKey: ["people", ""], queryFn: () => api.get<Person[]>("/people") });

  const unowned = systems.data?.filter((s) => !s.owners?.length && s.lifecycle !== "retired") ?? [];
  const orphanArtifacts = (on?.artifacts ? artifacts.data : [])?.filter((a) => !a.ownerId && a.status !== "retired") ?? [];
  const isEmpty = systems.data?.length === 0;
  const isAdmin = !!useMe().data?.isAdmin;

  return (
    <>
      <PageHeader title={org.data?.org.name ?? "Overview"} subtitle="Your organization's systems at a glance." />
      {isEmpty && isAdmin && (
        <div className="mb-6 rounded-lg border border-leaf-200 bg-leaf-50 p-5">
          <h2 className="font-semibold text-leaf-800">Plant your first seeds</h2>
          <ol className="mt-2 list-inside list-decimal space-y-1 text-sm text-stone-700">
            <li>Add the systems your teams rely on most.</li>
            <li>Add the people who own them and assign business and technical owners.</li>
            {on?.use_cases && <li>Describe the use cases each system supports.</li>}
            {on?.artifacts && <li>Register artifacts built on platforms like Power Automate, Appian or Nintex.</li>}
          </ol>
          <div className="mt-4">
            <LinkButton to="/systems/new">Add a system</LinkButton>
          </div>
        </div>
      )}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Systems" value={systems.data?.length} to="/systems" />
        {on?.use_cases && <Stat label="Use cases" value={useCases.data?.length} to="/use-cases" />}
        {on?.artifacts && <Stat label="Artifacts" value={artifacts.data?.length} to="/artifacts" />}
        <Stat label="People" value={people.data?.length} to="/people" />
      </div>
      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <ActiveIssues systems={systems.data} />
          {on?.incidents && <OpenIncidents />}
          <ReviewQueue />
          <Card title="Needs attention">
            {unowned.length === 0 && orphanArtifacts.length === 0 ? (
              <p className="text-sm text-stone-500">Everything active has an owner. Nice.</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {unowned.map((s) => (
                  <li key={s.id}>
                    <TextLink to={`/systems/${s.id}`}>{s.name}</TextLink> <span className="text-stone-500">has no owner</span>
                  </li>
                ))}
                {orphanArtifacts.map((a) => (
                  <li key={a.id}>
                    <TextLink to={`/artifacts/${a.id}`}>{a.name}</TextLink> <span className="text-stone-500">({a.systemName}) has no owner</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
        <Card title="Recent activity">
          <ActivityFeed limit={10} />
        </Card>
      </div>
    </>
  );
}
