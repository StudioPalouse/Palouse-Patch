import { IfFeature } from "../components/feature.tsx";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { useState } from "react";
import { label } from "../../shared/domain.ts";
import {
  Badge,
  Button,
  Card,
  DetailList,
  EmptyState,
  ErrorBanner,
  ExternalLink,
  Field,
  Input,
  LinkButton,
  Loading,
  PageHeader,
  Row,
  SearchInput,
  Table,
  Td,
  TextLink,
  Textarea,
} from "../components/ui.tsx";
import { api, qs, type Vendor, type VendorDetail } from "../lib/api.ts";
import { useDebounced, useDelete, useEntityForm } from "../lib/hooks.ts";
import { ActivityFeed } from "./activity.tsx";
import { useMe } from "./ai.tsx";
import { pathOf, StatusBadge } from "./systems.tsx";

export function VendorsPage() {
  const [q, setQ] = useState("");
  const debounced = useDebounced(q);
  const isAdmin = !!useMe().data?.isAdmin;
  const vendors = useQuery({ queryKey: ["vendors", debounced], queryFn: () => api.get<Vendor[]>(`/vendors${qs({ q: debounced })}`) });

  return (
    <>
      <PageHeader
        title="Vendors"
        subtitle="The companies behind your systems and services, and who to contact there."
        actions={isAdmin && <LinkButton to="/vendors/new">Add vendor</LinkButton>}
      />
      <div className="mb-4">
        <SearchInput value={q} onChange={setQ} placeholder="Filter vendors…" />
      </div>
      {vendors.isPending ? (
        <Loading />
      ) : vendors.data?.length === 0 ? (
        <EmptyState
          title={q ? "No vendors match" : "No vendors yet"}
          action={isAdmin && !q && <LinkButton to="/vendors/new">Add your first vendor</LinkButton>}
        >
          Vendors are added when you name one on a system or service. Add contacts and status pages here so people know where to look during an outage.
        </EmptyState>
      ) : (
        <Table head={["Name", "Contact", "Systems and services", "Open incidents"]}>
          {vendors.data?.map((v) => (
            <Row key={v.id} to={`/vendors/${v.id}`}>
              <Td>
                <TextLink to={`/vendors/${v.id}`}>{v.name}</TextLink>
              </Td>
              <Td className="text-stone-600">
                {v.contactName || v.contactEmail ? (
                  [v.contactName, v.contactEmail].filter(Boolean).join(" · ")
                ) : (
                  <span className="text-amber-700">No contact</span>
                )}
              </Td>
              <Td className="text-stone-600 tabular-nums">{v.systemCount}</Td>
              <Td className="tabular-nums">{v.openIncidentCount ? <Badge value="investigating">{v.openIncidentCount}</Badge> : <span className="text-stone-600">0</span>}</Td>
            </Row>
          ))}
        </Table>
      )}
    </>
  );
}

export function VendorDetailPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const vendor = useQuery({ queryKey: ["vendor", id], queryFn: () => api.get<VendorDetail>(`/vendors/${id}`) });
  const del = useDelete(`/vendors/${id}`, "/vendors");

  if (vendor.isPending) return <Loading />;
  if (vendor.error) return <ErrorBanner error={vendor.error} />;
  const v = vendor.data;

  return (
    <>
      <PageHeader
        title={v.name}
        subtitle="Vendor"
        actions={
          v.canEdit && (
            <>
              <LinkButton to={`/vendors/${id}/edit`} variant="secondary">
                Edit
              </LinkButton>
              <Button
                variant="danger"
                onClick={() => confirm(`Delete ${v.name}? Its systems and services stay, without a vendor.`) && del.mutate()}
              >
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
                ["Website", v.website && <ExternalLink href={v.website} />],
                ["Status page", v.statusPageUrl && <ExternalLink href={v.statusPageUrl} />],
                ["Security advisories", v.securityUrl && <ExternalLink href={v.securityUrl} />],
              ]}
            />
            {v.notes && <p className="mt-5 text-sm whitespace-pre-wrap text-stone-700">{v.notes}</p>}
          </Card>
          <Card title="Systems and services">
            {v.systems.length === 0 ? (
              <p className="text-sm text-stone-500">Nothing in the catalog names {v.name} as its vendor yet.</p>
            ) : (
              <ul className="divide-y divide-stone-100">
                {v.systems.map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-3 py-2">
                    <div>
                      <TextLink to={pathOf(s)}>{s.name}</TextLink>
                      <div className="text-xs text-stone-500">
                        {label(s.kind)} · {label(s.lifecycle)}
                      </div>
                    </div>
                    <StatusBadge status={s.currentStatus} />
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <IfFeature feature="incidents">
          <Card title="Security incidents" actions={v.canEdit && <LinkButton to={`/incidents/new?vendorId=${id}`} variant="secondary">Log incident</LinkButton>}>
            {v.incidents.length === 0 ? (
              <p className="text-sm text-stone-500">No incidents logged for {v.name}.</p>
            ) : (
              <ul className="divide-y divide-stone-100">
                {v.incidents.map((i) => (
                  <li key={i.id} className="flex items-center justify-between gap-3 py-2">
                    <div>
                      <TextLink to={`/incidents/${i.id}`}>{i.title}</TextLink>
                      <div className="text-xs text-stone-500">{[i.occurredOn, `${label(i.severity)} severity`].filter(Boolean).join(" · ")}</div>
                    </div>
                    <Badge value={i.status} />
                  </li>
                ))}
              </ul>
            )}
          </Card>
          </IfFeature>
        </div>
        <div className="space-y-6">
          <Card title="Contact">
            {v.contactName || v.contactEmail || v.contactPhone ? (
              <div className="space-y-1 text-sm text-stone-700">
                {v.contactName && <div className="font-medium text-stone-900">{v.contactName}</div>}
                {v.contactEmail && (
                  <a href={`mailto:${v.contactEmail}`} className="block break-all text-leaf-700 underline-offset-2 hover:underline">
                    {v.contactEmail}
                  </a>
                )}
                {v.contactPhone && (
                  <a href={`tel:${v.contactPhone}`} className="block text-leaf-700 underline-offset-2 hover:underline">
                    {v.contactPhone}
                  </a>
                )}
              </div>
            ) : (
              <p className="text-sm text-amber-700">
                No contact yet. {v.canEdit ? "Add your account manager so people know who to call." : "An admin can add one."}
              </p>
            )}
          </Card>
          <Card title="Recent activity">
            <ActivityFeed entityType="vendor" entityId={id} limit={8} compact />
          </Card>
        </div>
      </div>
    </>
  );
}

export function VendorFormPage() {
  const { id } = useParams({ strict: false }) as { id?: string };
  const existing = useQuery({ queryKey: ["vendor", id], queryFn: () => api.get<VendorDetail>(`/vendors/${id}`), enabled: !!id });
  if (id && existing.isPending) return <Loading />;
  return <VendorForm id={id} initial={existing.data} />;
}

function VendorForm({ id, initial }: { id?: string; initial?: Vendor }) {
  const f = useEntityForm({
    path: "/vendors",
    id,
    detailPath: (vid) => `/vendors/${vid}`,
    initial: {
      name: initial?.name ?? "",
      website: initial?.website ?? "",
      statusPageUrl: initial?.statusPageUrl ?? "",
      securityUrl: initial?.securityUrl ?? "",
      contactName: initial?.contactName ?? "",
      contactEmail: initial?.contactEmail ?? "",
      contactPhone: initial?.contactPhone ?? "",
      notes: initial?.notes ?? "",
    },
  });
  const text = (key: keyof typeof f.values) => ({ value: f.values[key], onChange: (e: { target: { value: string } }) => f.set(key, e.target.value) });
  return (
    <>
      <PageHeader title={id ? `Edit ${initial?.name}` : "Add a vendor"} />
      <form onSubmit={f.submit} className="max-w-2xl space-y-5 rounded-lg border border-stone-200 bg-white p-6">
        <ErrorBanner error={f.error} />
        <Field label="Name" error={f.fieldErrors.name}>
          <Input required autoFocus placeholder="Microsoft" {...text("name")} />
        </Field>
        <Field label="Website" error={f.fieldErrors.website}>
          <Input placeholder="https://" {...text("website")} />
        </Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Status page" error={f.fieldErrors.statusPageUrl} hint="Used by its systems that don't name their own">
            <Input placeholder="https://status.example.com" {...text("statusPageUrl")} />
          </Field>
          <Field label="Security advisories" error={f.fieldErrors.securityUrl} hint="Its trust center or advisories page">
            <Input placeholder="https://" {...text("securityUrl")} />
          </Field>
        </div>
        <fieldset className="space-y-4">
          <legend className="text-sm font-semibold text-stone-800">Contact at the vendor</legend>
          <p className="text-xs text-stone-500">Someone there, like your account manager. People at your organization go in each system's Owners.</p>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Name" error={f.fieldErrors.contactName}>
              <Input {...text("contactName")} />
            </Field>
            <Field label="Phone" error={f.fieldErrors.contactPhone}>
              <Input type="tel" {...text("contactPhone")} />
            </Field>
          </div>
          <Field label="Email" error={f.fieldErrors.contactEmail}>
            <Input type="email" {...text("contactEmail")} />
          </Field>
        </fieldset>
        <Field label="Notes" error={f.fieldErrors.notes} hint="Contract or support details, escalation paths">
          <Textarea rows={3} {...text("notes")} />
        </Field>
        <div className="flex gap-2 pt-2">
          <Button type="submit" disabled={f.saving}>
            {f.saving ? "Saving…" : id ? "Save changes" : "Add vendor"}
          </Button>
          <Button type="button" variant="ghost" onClick={() => history.back()}>
            Cancel
          </Button>
        </div>
      </form>
    </>
  );
}
