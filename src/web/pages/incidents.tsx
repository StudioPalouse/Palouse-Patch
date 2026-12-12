import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { INCIDENT_IMPACTS, INCIDENT_SEVERITIES, INCIDENT_STATUSES, label } from "../../shared/domain.ts";
import {
  Badge,
  Button,
  Card,
  DetailList,
  EmptyState,
  EnumSelect,
  ErrorBanner,
  ExternalLink,
  Field,
  FormActions,
  Input,
  LinkButton,
  Loading,
  PageHeader,
  Reveal,
  Row,
  SearchInput,
  Select,
  Table,
  Td,
  TextLink,
  Textarea,
} from "../components/ui.tsx";
import { ApiError, api, qs, type Incident, type IncidentDetail, type IncidentImpact, type System, type Vendor } from "../lib/api.ts";
import { timeAgo } from "../lib/format.ts";
import { useDebounced, useDelete, useEntityForm } from "../lib/hooks.ts";
import { ActivityFeed } from "./activity.tsx";
import { useMe } from "./ai.tsx";
import { pathOf } from "./systems.tsx";

export function IncidentsPage() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const debounced = useDebounced(q);
  const isAdmin = !!useMe().data?.isAdmin;
  const incidents = useQuery({
    queryKey: ["incidents", debounced, status],
    queryFn: () => api.get<Incident[]>(`/incidents${qs({ q: debounced, status })}`),
  });

  return (
    <>
      <PageHeader
        title="Security incidents"
        subtitle="Security incidents at your vendors and how they affect your systems and services."
        actions={isAdmin && <LinkButton to="/incidents/new">Log incident</LinkButton>}
      />
      <div className="mb-4 flex flex-wrap gap-2">
        <SearchInput value={q} onChange={setQ} placeholder="Filter incidents…" />
        <div className="w-44">
          <EnumSelect aria-label="Status" values={INCIDENT_STATUSES} value={status} onChange={setStatus} allowEmpty emptyLabel="Any status" />
        </div>
      </div>
      {incidents.isPending ? (
        <Loading />
      ) : incidents.data?.length === 0 ? (
        <EmptyState
          title={q || status ? "No incidents match" : "No security incidents logged"}
          action={isAdmin && !q && !status && <LinkButton to="/incidents/new">Log your first incident</LinkButton>}
        >
          When a vendor has a breach or a serious vulnerability, log it here and record whether each of your systems is affected and what the
          vendor said.
        </EmptyState>
      ) : (
        <Table head={["Incident", "Vendor", "Severity", "Status", "Systems affected"]}>
          {incidents.data?.map((i) => (
            <Row key={i.id} to={`/incidents/${i.id}`}>
              <Td>
                <TextLink to={`/incidents/${i.id}`}>{i.title}</TextLink>
                {i.occurredOn && <div className="text-xs text-stone-500">{i.occurredOn}</div>}
              </Td>
              <Td className="text-stone-600">{i.vendorName ?? <span className="text-stone-500">Not set</span>}</Td>
              <Td>
                <Badge value={i.severity} />
              </Td>
              <Td>
                <Badge value={i.status} />
              </Td>
              <Td className="text-stone-600 tabular-nums">
                {i.affectedCount} of {i.systemCount}
                {!!i.unknownCount && <span className="block text-xs text-amber-700">{i.unknownCount} not assessed</span>}
              </Td>
            </Row>
          ))}
        </Table>
      )}
    </>
  );
}

function ImpactForm({
  incidentId,
  systemId,
  initial,
  onDone,
  systems,
}: {
  incidentId: string;
  systemId?: string;
  initial?: IncidentImpact;
  onDone: () => void;
  /** Systems to choose from when adding one; leave out when updating a row. */
  systems?: { id: string; name: string }[];
}) {
  const qc = useQueryClient();
  const [chosen, setChosen] = useState(systemId ?? "");
  const [impact, setImpact] = useState(initial?.impact ?? "unknown");
  const [vendorResponse, setVendorResponse] = useState(initial?.vendorResponse ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const save = useMutation({
    mutationFn: () => api.put(`/incidents/${incidentId}/impacts/${chosen}`, { impact, vendorResponse, notes }),
    onSuccess: () => {
      qc.invalidateQueries();
      onDone();
    },
  });
  const fieldErrors = save.error instanceof ApiError ? (save.error.fields ?? {}) : {};
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (chosen) save.mutate();
      }}
    >
      <ErrorBanner error={Object.keys(fieldErrors).length ? null : save.error} />
      <div className="grid gap-3 sm:grid-cols-2">
        {systems && (
          <Field label="System or service">
            <Select required value={chosen} onChange={(e) => setChosen(e.target.value)}>
              <option value="">Choose one…</option>
              {systems.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Impact">
          <EnumSelect values={INCIDENT_IMPACTS} value={impact} onChange={setImpact} />
        </Field>
      </div>
      <Field label="Vendor's response" error={fieldErrors.vendorResponse} hint="What the vendor said or did: patched, keys rotated, no customer data involved…">
        <Textarea rows={3} value={vendorResponse} onChange={(e) => setVendorResponse(e.target.value)} />
      </Field>
      <Field label="Our notes" error={fieldErrors.notes} hint="What you did: passwords reset, integration paused, users told…">
        <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <FormActions label={systems ? "Add" : "Save"} saving={save.isPending} onCancel={onDone} />
    </form>
  );
}

function ImpactRow({ incidentId, impact }: { incidentId: string; impact: IncidentImpact }) {
  const qc = useQueryClient();
  const remove = useMutation({
    mutationFn: () => api.del(`/incidents/${incidentId}/impacts/${impact.systemId}`),
    onSuccess: () => qc.invalidateQueries(),
  });
  return (
    <li className="py-3 first:pt-0">
      <ErrorBanner error={remove.error} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <TextLink to={pathOf({ id: impact.systemId, kind: impact.systemKind })}>{impact.systemName}</TextLink>
          <div className="text-xs text-stone-500">
            {label(impact.systemKind)} · {label(impact.criticality)} criticality · updated {timeAgo(impact.updatedAt)}
          </div>
        </div>
        <Badge value={impact.impact} />
      </div>
      {(impact.vendorResponse || impact.notes) && (
        <dl className="mt-2 space-y-1 text-sm">
          {impact.vendorResponse && (
            <div>
              <dt className="inline font-medium text-stone-700">Vendor: </dt>
              <dd className="inline whitespace-pre-wrap text-stone-800">{impact.vendorResponse}</dd>
            </div>
          )}
          {impact.notes && (
            <div>
              <dt className="inline font-medium text-stone-700">Our notes: </dt>
              <dd className="inline whitespace-pre-wrap text-stone-800">{impact.notes}</dd>
            </div>
          )}
        </dl>
      )}
      {impact.canEdit && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Reveal label="Update" variant="ghost" className="basis-full">
            {(close) => <ImpactForm incidentId={incidentId} systemId={impact.systemId} initial={impact} onDone={close} />}
          </Reveal>
          <Button
            variant="ghost"
            disabled={remove.isPending}
            onClick={() => confirm(`Remove ${impact.systemName} from this incident?`) && remove.mutate()}
          >
            Remove
          </Button>
        </div>
      )}
    </li>
  );
}

export function IncidentDetailPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const incident = useQuery({ queryKey: ["incident", id], queryFn: () => api.get<IncidentDetail>(`/incidents/${id}`) });
  const me = useMe().data;
  const systems = useQuery({
    queryKey: ["systems", "", "", "all"],
    queryFn: () => api.get<System[]>("/systems"),
    enabled: !!incident.data?.canAddImpact,
  });
  const del = useDelete(`/incidents/${id}`, "/incidents");

  if (incident.isPending) return <Loading />;
  if (incident.error) return <ErrorBanner error={incident.error} />;
  const i = incident.data;
  const listed = new Set(i.impacts.map((x) => x.systemId));
  const owned = new Set(me?.ownedSystemIds ?? []);
  const addable = (systems.data ?? []).filter((s) => !listed.has(s.id) && (me?.isAdmin || owned.has(s.id)));
  const counts = INCIDENT_IMPACTS.map((k) => [k, i.impacts.filter((x) => x.impact === k).length] as const).filter(([, n]) => n > 0);

  return (
    <>
      <PageHeader
        title={i.title}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <Badge value={i.status} />
            <Badge value={i.severity}>{label(i.severity)} severity</Badge>
            {i.occurredOn && <span>{i.occurredOn}</span>}
          </span>
        }
        actions={
          i.canEdit && (
            <>
              <LinkButton to={`/incidents/${id}/edit`} variant="secondary">
                Edit
              </LinkButton>
              <Button variant="danger" onClick={() => confirm(`Delete "${i.title}"?`) && del.mutate()}>
                Delete
              </Button>
            </>
          )
        }
      />
      <ErrorBanner error={del.error} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Details">
            <DetailList
              items={[
                ["Vendor", i.vendor && <TextLink to={`/vendors/${i.vendor.id}`}>{i.vendor.name}</TextLink>],
                ["Source", i.sourceUrl && <ExternalLink href={i.sourceUrl} />],
                ["CVE or advisory", i.references],
                ["Resolved", i.resolvedAt && new Date(i.resolvedAt).toLocaleDateString()],
              ]}
            />
            {i.description && <p className="mt-5 text-sm whitespace-pre-wrap text-stone-700">{i.description}</p>}
          </Card>
          <Card title="Impact on your systems">
            {counts.length > 0 && (
              <div className="mb-4 flex flex-wrap gap-2">
                {counts.map(([k, n]) => (
                  <Badge key={k} value={k}>
                    {label(k)}: {n}
                  </Badge>
                ))}
              </div>
            )}
            {i.impacts.length === 0 ? (
              <p className="mb-4 text-sm text-stone-500">No systems added yet. Add each system or service this could touch, then record whether it's affected.</p>
            ) : (
              <ul className="mb-4 divide-y divide-stone-100">
                {i.impacts.map((x) => (
                  <ImpactRow key={`${x.id}:${x.updatedAt}`} incidentId={id} impact={x} />
                ))}
              </ul>
            )}
            {i.canAddImpact && addable.length > 0 && (
              <Reveal label="Add a system">{(close) => <ImpactForm incidentId={id} systems={addable} onDone={close} />}</Reveal>
            )}
          </Card>
        </div>
        <div className="space-y-6">
          {i.vendor && (i.vendor.statusPageUrl || i.vendor.securityUrl) && (
            <Card title={`${i.vendor.name} pages`}>
              <ul className="space-y-1 text-sm">
                {i.vendor.statusPageUrl && (
                  <li>
                    <ExternalLink href={i.vendor.statusPageUrl}>Status page</ExternalLink>
                  </li>
                )}
                {i.vendor.securityUrl && (
                  <li>
                    <ExternalLink href={i.vendor.securityUrl}>Security advisories</ExternalLink>
                  </li>
                )}
              </ul>
            </Card>
          )}
          <Card title="Recent activity">
            <ActivityFeed entityType="incident" entityId={id} limit={10} compact />
          </Card>
        </div>
      </div>
    </>
  );
}

export function IncidentFormPage() {
  const { id } = useParams({ strict: false }) as { id?: string };
  const search = useSearch({ strict: false }) as { vendorId?: string };
  const existing = useQuery({ queryKey: ["incident", id], queryFn: () => api.get<IncidentDetail>(`/incidents/${id}`), enabled: !!id });
  if (id && existing.isPending) return <Loading />;
  return <IncidentForm id={id} initial={existing.data} vendorId={search.vendorId} />;
}

function IncidentForm({ id, initial, vendorId }: { id?: string; initial?: Incident; vendorId?: string }) {
  const vendors = useQuery({ queryKey: ["vendors", ""], queryFn: () => api.get<Vendor[]>("/vendors") });
  const f = useEntityForm({
    path: "/incidents",
    id,
    detailPath: (iid) => `/incidents/${iid}`,
    initial: {
      title: initial?.title ?? "",
      description: initial?.description ?? "",
      severity: initial?.severity ?? "medium",
      status: initial?.status ?? "investigating",
      occurredOn: initial?.occurredOn ?? "",
      vendorId: initial?.vendorId ?? vendorId ?? "",
      sourceUrl: initial?.sourceUrl ?? "",
      references: initial?.references ?? "",
    },
  });
  return (
    <>
      <PageHeader title={id ? `Edit ${initial?.title}` : "Log a security incident"} />
      <form onSubmit={f.submit} className="max-w-2xl space-y-5 rounded-lg border border-stone-200 bg-white p-6">
        <ErrorBanner error={f.error} />
        <Field label="Title" error={f.fieldErrors.title}>
          <Input required autoFocus value={f.values.title} onChange={(e) => f.set("title", e.target.value)} placeholder="Vendor breach exposes customer data" />
        </Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field
            label="Vendor"
            error={f.fieldErrors.vendorId}
            hint={id ? undefined : "Its systems and services are added for you to assess"}
          >
            <Select value={f.values.vendorId} onChange={(e) => f.set("vendorId", e.target.value)}>
              <option value="">No vendor</option>
              {vendors.data?.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Date" error={f.fieldErrors.occurredOn} hint="When it happened or was disclosed">
            <Input type="date" value={f.values.occurredOn} onChange={(e) => f.set("occurredOn", e.target.value)} />
          </Field>
          <Field label="Severity">
            <EnumSelect values={INCIDENT_SEVERITIES} value={f.values.severity} onChange={(v) => f.set("severity", v)} />
          </Field>
          <Field label="Status">
            <EnumSelect values={INCIDENT_STATUSES} value={f.values.status} onChange={(v) => f.set("status", v)} />
          </Field>
        </div>
        <Field label="Source" error={f.fieldErrors.sourceUrl} hint="The vendor's advisory, a CISA alert or a news article">
          <Input value={f.values.sourceUrl} onChange={(e) => f.set("sourceUrl", e.target.value)} placeholder="https://" />
        </Field>
        <Field label="CVE or advisory IDs" error={f.fieldErrors.references}>
          <Input value={f.values.references} onChange={(e) => f.set("references", e.target.value)} placeholder="CVE-2026-12345" />
        </Field>
        <Field label="What happened" error={f.fieldErrors.description}>
          <Textarea rows={5} value={f.values.description} onChange={(e) => f.set("description", e.target.value)} />
        </Field>
        <div className="flex gap-2 pt-2">
          <Button type="submit" disabled={f.saving}>
            {f.saving ? "Saving…" : id ? "Save changes" : "Log incident"}
          </Button>
          <Button type="button" variant="ghost" onClick={() => history.back()}>
            Cancel
          </Button>
        </div>
      </form>
    </>
  );
}
