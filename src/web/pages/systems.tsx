import { SystemLogo } from "../components/logo.tsx";
import { useCatalog, VendorPicker } from "../components/vendor-picker.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, LifeBuoy } from "lucide-react";
import { useParams, useRouterState } from "@tanstack/react-router";
import { useId, useState } from "react";
import {
  CRITICALITIES,
  LIFECYCLES,
  OWNER_ROLES,
  SYSTEM_STATUSES,
  label,
  supportHref,
  supportProvider,
  type SupportKind,
  type SystemKind,
} from "../../shared/domain.ts";
import {
  Row,
  AccessBadge,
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
  SearchInput,
  Select,
  Table,
  Td,
  TextLink,
  Textarea,
} from "../components/ui.tsx";
import { ActivityFeed } from "./activity.tsx";
import { AiSystemCard } from "../components/ai-cards.tsx";
import { useMe } from "./ai.tsx";
import { ApiError, api, qs, type CurrentStatus, type Person, type System, type SystemDetail, type Team, type Vendor } from "../lib/api.ts";
import { timeAgo } from "../lib/format.ts";
import { useDebounced, useDelete, useEntityForm } from "../lib/hooks.ts";

/** Systems and services share pages; the kind decides the words and the base path. */
export const KIND_COPY = {
  system: {
    title: "Systems",
    one: "system",
    base: "/systems",
    subtitle: "The tools and applications your organization runs on.",
    add: "Add system",
    first: "Add your first system",
    empty: "Start with the tools people ask about most: your CRM, ERP, collaboration suite and automation platforms.",
  },
  service: {
    title: "Services",
    one: "service",
    base: "/services",
    subtitle: "Outside services your organization relies on, like retirement plans, payroll and equity management.",
    add: "Add service",
    first: "Add your first service",
    empty: "Add the providers people need during an outage: your 401(k) or pension provider, payroll, benefits and cap table.",
  },
} as const;

export const pathOf = (s: { id: string; kind?: string }) => `${s.kind === "service" ? "/services" : "/systems"}/${s.id}`;

/** A small badge for an open status issue (outage, degraded, maintenance). */
export function StatusBadge({ status }: { status: CurrentStatus | null | undefined }) {
  if (!status) return null;
  return <Badge value={status.status} />;
}

export function SystemsPage({ kind = "system" }: { kind?: SystemKind }) {
  const copy = KIND_COPY[kind];
  const [q, setQ] = useState("");
  const [lifecycle, setLifecycle] = useState("");
  const debounced = useDebounced(q);
  const me = useMe();
  const isAdmin = !!me.data?.isAdmin;
  const on = me.data?.features;
  const systems = useQuery({
    queryKey: ["systems", debounced, lifecycle, kind],
    queryFn: () => api.get<System[]>(`/systems${qs({ q: debounced, lifecycle, kind })}`),
  });

  return (
    <>
      <PageHeader title={copy.title} subtitle={copy.subtitle} actions={
          isAdmin && (
            <>
              {kind === "system" && (
                <LinkButton to="/catalog" variant="secondary">
                  Add from catalog
                </LinkButton>
              )}
              <LinkButton to={`${copy.base}/new`}>{copy.add}</LinkButton>
            </>
          )
        }
      />
      <div className="mb-4 flex flex-wrap gap-2">
        <SearchInput value={q} onChange={setQ} placeholder={`Filter ${copy.title.toLowerCase()}…`} />
        <div className="w-44">
          <EnumSelect aria-label="Lifecycle" values={LIFECYCLES} value={lifecycle} onChange={setLifecycle} allowEmpty emptyLabel="Any lifecycle" />
        </div>
      </div>
      {systems.isPending ? (
        <Loading />
      ) : systems.data?.length === 0 ? (
        <EmptyState
          title={q || lifecycle ? `No ${copy.title.toLowerCase()} match` : `No ${copy.title.toLowerCase()} yet`}
          action={
            isAdmin &&
            !q &&
            !lifecycle && (
              <div className="flex flex-wrap justify-center gap-2">
                {kind === "system" && <LinkButton to="/catalog">Pick from the catalog</LinkButton>}
                <LinkButton to={`${copy.base}/new`} variant={kind === "system" ? "secondary" : "primary"}>
                  {copy.first}
                </LinkButton>
              </div>
            )
          }
        >
          {isAdmin ? copy.empty : `An admin adds ${copy.title.toLowerCase()} to Patch.`}
        </EmptyState>
      ) : (
        <Table
          head={[
            "Name",
            "Owners",
            "Status",
            "Lifecycle",
            "Criticality",
            ...(kind === "system" && on?.use_cases ? ["Use cases"] : []),
            ...(kind === "system" && on?.artifacts ? ["Artifacts"] : []),
          ]}
        >
          {systems.data?.map((s) => (
            <Row key={s.id} to={pathOf(s)}>
              <Td>
                <div className="flex items-center gap-3">
                  <SystemLogo system={s} />
                  <div className="min-w-0">
                    <TextLink to={pathOf(s)}>{s.name}</TextLink>
                    <div className="text-xs text-stone-500">
                      {[s.vendor, s.category].filter(Boolean).join(" · ")}
                      {s.isPlatform && <span className="ml-1 text-leaf-700">· Platform</span>}
                    </div>
                  </div>
                </div>
              </Td>
              <Td className="text-stone-600">
                {s.owners?.length ? [...new Set(s.owners.map((o) => o.name))].join(", ") : <span className="text-amber-700">No owner</span>}
              </Td>
              <Td>{s.currentStatus ? <StatusBadge status={s.currentStatus} /> : <Badge value="operational" />}</Td>
              <Td>
                <Badge value={s.lifecycle} />
              </Td>
              <Td>
                <Badge value={s.criticality} />
              </Td>
              {kind === "system" && on?.use_cases && <Td className="text-stone-600">{s.useCaseCount}</Td>}
              {kind === "system" && on?.artifacts && <Td className="text-stone-600">{s.artifactCount}</Td>}
            </Row>
          ))}
        </Table>
      )}
    </>
  );
}

export function ServicesPage() {
  return <SystemsPage kind="service" />;
}

const NEW_PERSON = "__new__";

function OwnersCard({ system }: { system: SystemDetail }) {
  const qc = useQueryClient();
  const [personId, setPersonId] = useState("");
  const [role, setRole] = useState<string>("business");
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const people = useQuery({ queryKey: ["people", ""], queryFn: () => api.get<Person[]>("/people"), enabled: system.canEdit });
  const creating = personId === NEW_PERSON;
  const clear = () => {
    setPersonId("");
    setRole("business");
    setNewName("");
    setNewEmail("");
  };
  const add = useMutation({
    mutationFn: async () => {
      // Someone who isn't in Patch yet can be named as an owner straight away.
      const id = creating ? (await api.post<Person>("/people", { name: newName, email: newEmail || null })).id : personId;
      await api.post(`/systems/${system.id}/owners`, { personId: id, role });
    },
    onSuccess: () => {
      clear();
      qc.invalidateQueries();
    },
  });
  const remove = useMutation({
    mutationFn: (ownershipId: string) => api.del(`/systems/${system.id}/owners/${ownershipId}`),
    onSuccess: () => qc.invalidateQueries(),
  });

  return (
    <Card title="Owners">
      <ErrorBanner error={add.error ?? remove.error} />
      {system.owners.length === 0 ? (
        <p className="mb-4 text-sm text-amber-700">
          Nobody owns this {system.kind} yet.{" "}
          {system.canEdit ? "Add a business and a technical owner so people know who to ask." : "An admin can name its owners."}
        </p>
      ) : (
        <ul className="mb-4 divide-y divide-stone-100">
          {system.owners.map((o) => (
            <li key={o.id} className="flex items-center justify-between gap-3 py-2">
              <div>
                <div className="flex items-center gap-2">
                  <TextLink to={`/people/${o.personId}`}>{o.name}</TextLink>
                  {o.access !== "member" && <AccessBadge access={o.access} />}
                </div>
                <div className="text-xs text-stone-500">{label(o.role)}</div>
              </div>
              {system.canEdit && (
                <Button variant="ghost" onClick={() => remove.mutate(o.id)} disabled={remove.isPending}>
                  Remove
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {system.canEdit && <Reveal label="Add an owner">
        {(close) => (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (creating ? newName.trim() : personId) add.mutate(undefined, { onSuccess: close });
            }}
          >
            <div className="grid gap-3 sm:grid-cols-[1fr_11rem]">
              <Field label="Person">
                <Select required value={personId} onChange={(e) => setPersonId(e.target.value)}>
                  <option value="">Choose a person…</option>
                  {people.data?.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.access === "member" ? "" : " (not in Patch)"}
                    </option>
                  ))}
                  <option value={NEW_PERSON}>+ Someone new…</option>
                </Select>
              </Field>
              <Field label="Role">
                <EnumSelect values={OWNER_ROLES} value={role} onChange={setRole} />
              </Field>
            </div>
            {creating && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Name" hint="They'll be added to People. They don't need to join Patch to be an owner.">
                  <Input autoFocus required value={newName} onChange={(e) => setNewName(e.target.value)} />
                </Field>
                <Field label="Email (optional)">
                  <Input type="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} />
                </Field>
              </div>
            )}
            <FormActions
              label="Add owner"
              saving={add.isPending}
              onCancel={() => {
                clear();
                add.reset();
                close();
              }}
            />
          </form>
        )}
      </Reveal>}
    </Card>
  );
}

/** "Get help" for a system: opens an email to its help address or its request form in a new tab. */
function GetHelpButton({ system }: { system: SystemDetail }) {
  const href = supportHref(system);
  if (!href) return null;
  const isForm = system.supportKind === "form";
  return (
    <a
      href={href}
      {...(isForm ? { target: "_blank", rel: "noreferrer noopener" } : {})}
      className="inline-flex items-center justify-center gap-1.5 rounded-md border border-control-border bg-white px-3.5 py-2 text-sm font-medium text-stone-700 transition hover:bg-stone-50"
    >
      <LifeBuoy size={16} strokeWidth={1.75} aria-hidden />
      Get help
      {isForm && <span className="sr-only"> (opens in a new tab)</span>}
    </a>
  );
}

function SupportCard({ system }: { system: SystemDetail }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<SupportKind>(system.supportKind ?? "email");
  const [contact, setContact] = useState(system.supportContact ?? "");
  const [teamId, setTeamId] = useState(system.supportTeamId ?? "");
  const teams = useQuery({ queryKey: ["teams", ""], queryFn: () => api.get<Team[]>("/teams"), enabled: system.canEdit });
  const reset = () => {
    setKind(system.supportKind ?? "email");
    setContact(system.supportContact ?? "");
    setTeamId(system.supportTeamId ?? "");
  };
  const save = useMutation({
    mutationFn: (body: { kind: SupportKind | null; contact?: string; teamId?: string }) => api.put(`/systems/${system.id}/support`, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["system", system.id] }),
  });
  const fieldErrors = save.error instanceof ApiError ? (save.error.fields ?? {}) : {};
  const provider = system.supportKind === "form" ? supportProvider(system.supportContact) : null;
  const configured = !!system.supportKind && !!system.supportContact;

  const form = (close: () => void) => (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate({ kind, contact, teamId }, { onSuccess: close });
      }}
    >
      <Field label="People ask for help by">
        <Select value={kind} onChange={(e) => setKind(e.target.value as SupportKind)}>
          <option value="email">Emailing a help address</option>
          <option value="form">Filling in a request form</option>
        </Select>
      </Field>
      {kind === "email" ? (
        <Field label="Help address" error={fieldErrors.contact} hint="The supporting team's shared inbox, not one person">
          <Input type="email" required value={contact} onChange={(e) => setContact(e.target.value)} placeholder="help@example.com" />
        </Field>
      ) : (
        <Field label="Request form link" error={fieldErrors.contact} hint="A Zendesk, ServiceNow, Jira Service Management or other request form">
          <Input type="url" required value={contact} onChange={(e) => setContact(e.target.value)} placeholder="https://" />
        </Field>
      )}
      <Field label="Supporting team (optional)">
        <Select value={teamId} onChange={(e) => setTeamId(e.target.value)}>
          <option value="">No team named</option>
          {teams.data?.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </Select>
      </Field>
      <FormActions
        label="Save"
        saving={save.isPending}
        onCancel={() => {
          reset();
          save.reset();
          close();
        }}
      />
      {configured && (
        <div className="border-t border-stone-100 pt-3">
          <Button
            type="button"
            variant="ghost"
            disabled={save.isPending}
            onClick={() => confirm(`Remove the support route for ${system.name}?`) && save.mutate({ kind: null }, { onSuccess: close })}
          >
            Remove support route
          </Button>
        </div>
      )}
    </form>
  );

  return (
    <Card title="Get help">
      <ErrorBanner error={Object.keys(fieldErrors).length ? null : save.error} />
      {configured ? (
        <div className="mb-4 space-y-1 text-sm">
          {system.supportKind === "email" ? (
            <p className="text-stone-700">
              Email{" "}
              <a href={supportHref(system)!} className="break-all text-leaf-700 underline-offset-2 hover:underline">
                {system.supportContact}
              </a>
            </p>
          ) : (
            <p className="text-stone-700">
              <ExternalLink href={system.supportContact!}>{provider ? `${provider} request form` : "Request form"}</ExternalLink>
            </p>
          )}
          <p className="text-xs text-stone-500">
            {system.supportTeam ? (
              <>
                Supported by <TextLink to={`/teams/${system.supportTeam.id}`}>{system.supportTeam.name}</TextLink>
              </>
            ) : (
              "No supporting team named"
            )}
          </p>
        </div>
      ) : (
        <p className="mb-4 text-sm text-amber-700">
          No support route yet.{" "}
          {system.canEdit
            ? "Add a help address or a request form so people know where to go when something breaks."
            : "An admin or one of this system's owners can add one."}
        </p>
      )}
      {system.canEdit && <Reveal label={configured ? "Change" : "Set up support"}>{form}</Reveal>}
    </Card>
  );
}

const STATUS_HINT: Record<string, string> = {
  outage: "It's down or unusable",
  degraded: "It works, but slowly or with parts missing",
  maintenance: "Planned work, it may be unavailable",
  operational: "It's back to normal (closes the open issue)",
};

/** The open issue, at the top of the page, so people sent here during an outage see it first. */
function StatusBanner({ system }: { system: SystemDetail }) {
  const st = system.currentStatus;
  if (!st) return null;
  const tone =
    st.status === "outage"
      ? "border-red-200 bg-red-50 text-red-800"
      : st.status === "degraded"
        ? "border-amber-200 bg-amber-50 text-amber-800"
        : "border-sky-200 bg-sky-50 text-sky-800";
  return (
    <div role="status" className={`mb-6 rounded-lg border px-4 py-3 ${tone}`}>
      <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">
        <Activity size={16} strokeWidth={1.75} aria-hidden />
        {label(st.status)}
        <span className="font-normal opacity-80">
          · posted {timeAgo(st.createdAt)} by {st.authorLabel}
        </span>
      </div>
      <p className="mt-1 text-sm whitespace-pre-wrap">{st.message}</p>
      {system.effectiveStatusPageUrl && (
        <p className="mt-2 text-sm">
          <ExternalLink href={system.effectiveStatusPageUrl}>Check the vendor's status page</ExternalLink>
        </p>
      )}
    </div>
  );
}

function StatusUpdatesCard({ system }: { system: SystemDetail }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<string>(system.currentStatus ? "operational" : "outage");
  const [message, setMessage] = useState("");
  const post = useMutation({
    mutationFn: () => api.post(`/systems/${system.id}/updates`, { status, message }),
    onSuccess: () => {
      setMessage("");
      qc.invalidateQueries();
    },
  });
  const remove = useMutation({
    mutationFn: (updateId: string) => api.del(`/systems/${system.id}/updates/${updateId}`),
    onSuccess: () => qc.invalidateQueries(),
  });
  const fieldErrors = post.error instanceof ApiError ? (post.error.fields ?? {}) : {};

  return (
    <Card title="Status updates">
      <ErrorBanner error={Object.keys(fieldErrors).length ? remove.error : (post.error ?? remove.error)} />
      {system.updates.length === 0 ? (
        <p className="mb-4 text-sm text-stone-500">
          No updates yet. {system.canEdit ? `When ${system.name} has an outage, post what's happening and what people should do meanwhile.` : "Its owners post here during outages."}
        </p>
      ) : (
        <ol className="mb-4 divide-y divide-stone-100">
          {system.updates.map((u) => (
            <li key={u.id} className="py-3 first:pt-0">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs text-stone-500">
                  <Badge value={u.status} />
                  <span>
                    {timeAgo(u.createdAt)} · {u.authorLabel}
                  </span>
                </div>
                {system.canEdit && (
                  <Button
                    variant="ghost"
                    className="px-2 py-1 text-xs"
                    disabled={remove.isPending}
                    onClick={() => confirm("Remove this status update?") && remove.mutate(u.id)}
                  >
                    Remove
                  </Button>
                )}
              </div>
              <p className="mt-1 text-sm whitespace-pre-wrap text-stone-800">{u.message}</p>
            </li>
          ))}
        </ol>
      )}
      {system.canEdit && (
        <Reveal label="Post an update">
          {(close) => (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                post.mutate(undefined, { onSuccess: close });
              }}
            >
              <Field label="Status" hint={STATUS_HINT[status]}>
                <EnumSelect values={SYSTEM_STATUSES} value={status} onChange={setStatus} />
              </Field>
              <Field label="What's happening" error={fieldErrors.message} hint="What people should do meanwhile, and when you'll update next">
                <Textarea required rows={4} value={message} onChange={(e) => setMessage(e.target.value)} />
              </Field>
              <FormActions
                label="Post update"
                saving={post.isPending}
                onCancel={() => {
                  post.reset();
                  close();
                }}
              />
            </form>
          )}
        </Reveal>
      )}
    </Card>
  );
}

function VendorCard({ system }: { system: SystemDetail }) {
  const v = system.vendorRecord;
  if (!v) return null;
  const hasContact = v.contactName || v.contactEmail || v.contactPhone;
  return (
    <Card title="Vendor">
      <div className="space-y-2 text-sm">
        <TextLink to={`/vendors/${v.id}`}>{v.name}</TextLink>
        {hasContact ? (
          <div className="text-stone-700">
            {v.contactName && <div>{v.contactName}</div>}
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
          <p className="text-xs text-stone-500">No vendor contact yet.</p>
        )}
        {v.website && (
          <p>
            <ExternalLink href={v.website}>Website</ExternalLink>
          </p>
        )}
      </div>
    </Card>
  );
}

function SystemIncidentsCard({ system }: { system: SystemDetail }) {
  if (system.incidents.length === 0) return null;
  return (
    <Card title="Security incidents">
      <ul className="divide-y divide-stone-100">
        {system.incidents.map((i) => (
          <li key={i.id} className="py-2">
            <div className="flex items-center justify-between gap-3">
              <TextLink to={`/incidents/${i.id}`}>{i.title}</TextLink>
              <Badge value={i.impact} />
            </div>
            <div className="text-xs text-stone-500">
              {[i.occurredOn, `${label(i.severity)} severity`, label(i.status)].filter(Boolean).join(" · ")}
            </div>
            {i.vendorResponse && <p className="mt-1 text-sm text-stone-700">Vendor: {i.vendorResponse}</p>}
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function SystemDetailPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const system = useQuery({ queryKey: ["system", id], queryFn: () => api.get<SystemDetail>(`/systems/${id}`) });
  const kind: SystemKind = system.data?.kind ?? "system";
  const del = useDelete(`/systems/${id}`, KIND_COPY[kind].base);
  const on = useMe().data?.features;

  if (system.isPending) return <Loading />;
  if (system.error) return <ErrorBanner error={system.error} />;
  const s = system.data;
  const isService = s.kind === "service";

  return (
    <>
      <PageHeader
        title={s.name}
        icon={<SystemLogo system={s} size="lg" />}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            {isService && <Badge>Service</Badge>}
            <Badge value={s.lifecycle} />
            <Badge value={s.criticality}>{label(s.criticality)} criticality</Badge>
            {s.isPlatform && <Badge>Creation platform</Badge>}
          </span>
        }
        actions={
          <>
            {s.effectiveStatusPageUrl && (
              <a
                href={s.effectiveStatusPageUrl}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-control-border bg-white px-3.5 py-2 text-sm font-medium text-stone-700 transition hover:bg-stone-50"
              >
                <Activity size={16} strokeWidth={1.75} aria-hidden />
                Status page
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            )}
            <GetHelpButton system={s} />
            {s.canEdit && (
              <LinkButton to={`${pathOf(s)}/edit`} variant="secondary">
                Edit
              </LinkButton>
            )}
            {s.canDelete && (
              <Button variant="danger" onClick={() => confirm(`Delete ${s.name}?`) && del.mutate()}>
                Delete
              </Button>
            )}
          </>
        }
      />
      <ErrorBanner error={del.error} />
      <StatusBanner system={s} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Details">
            <DetailList
              items={[
                ["Vendor", s.vendorRecord && (on?.vendors ? <TextLink to={`/vendors/${s.vendorRecord.id}`}>{s.vendorRecord.name}</TextLink> : s.vendorRecord.name)],
                ["Category", s.category],
                ["Link", s.url && <ExternalLink href={s.url} />],
                [
                  "Status page",
                  s.effectiveStatusPageUrl && (
                    <>
                      <ExternalLink href={s.effectiveStatusPageUrl} />
                      {!s.statusPageUrl && <span className="block text-xs text-stone-500">The vendor's status page</span>}
                    </>
                  ),
                ],
                ["Lifecycle", label(s.lifecycle)],
              ]}
            />
            {s.description && <p className="mt-5 text-sm whitespace-pre-wrap text-stone-700">{s.description}</p>}
          </Card>
          <StatusUpdatesCard key={s.currentStatus?.id ?? "none"} system={s} />
          <SystemIncidentsCard system={s} />
          {!isService && on?.ai && <AiSystemCard systemId={id} />}
          {on?.use_cases && (
          <Card title="Use cases" actions={<LinkButton to={`/use-cases/new?systemId=${id}`} variant="secondary">Add</LinkButton>}>
            {s.useCases.length === 0 ? (
              <p className="text-sm text-stone-500">No use cases linked yet. What is this system used for?</p>
            ) : (
              <ul className="divide-y divide-stone-100">
                {s.useCases.map((u) => (
                  <li key={u.id} className="flex items-center justify-between py-2">
                    <TextLink to={`/use-cases/${u.id}`}>{u.title}</TextLink>
                    <Badge value={u.reviewStatus === "approved" ? u.status : u.reviewStatus} />
                  </li>
                ))}
              </ul>
            )}
          </Card>
          )}
          {on?.artifacts && (s.isPlatform || s.artifacts.length > 0) && (
            <Card title="Artifacts built here" actions={<LinkButton to={`/artifacts/new?systemId=${id}`} variant="secondary">Add</LinkButton>}>
              {s.artifacts.length === 0 ? (
                <p className="text-sm text-stone-500">No artifacts yet. Register the flows, apps and forms built on {s.name}.</p>
              ) : (
                <ul className="divide-y divide-stone-100">
                  {s.artifacts.map((a) => (
                    <li key={a.id} className="flex items-center justify-between gap-3 py-2">
                      <div>
                        <TextLink to={`/artifacts/${a.id}`}>{a.name}</TextLink>
                        <div className="text-xs text-stone-500">
                          {label(a.type)}
                          {a.ownerName ? ` · ${a.ownerName}` : ""}
                        </div>
                      </div>
                      <Badge value={a.reviewStatus === "approved" ? a.status : a.reviewStatus} />
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}
        </div>
        <div className="space-y-6">
          <SupportCard key={`${s.supportKind}:${s.supportContact}:${s.supportTeamId}`} system={s} />
          <OwnersCard system={s} />
          {on?.vendors && <VendorCard system={s} />}
          <Card title="Recent activity">
            <ActivityFeed entityType="system" entityId={id} limit={8} compact />
          </Card>
        </div>
      </div>
    </>
  );
}

export function SystemFormPage() {
  const { id } = useParams({ strict: false }) as { id?: string };
  const pathname = useRouterState({ select: (r) => r.location.pathname });
  const existing = useQuery({ queryKey: ["system", id], queryFn: () => api.get<SystemDetail>(`/systems/${id}`), enabled: !!id });
  if (id && existing.isPending) return <Loading />;
  const kind: SystemKind = existing.data?.kind ?? (pathname.startsWith("/services") ? "service" : "system");
  return <SystemForm id={id} initial={existing.data} kind={kind} />;
}

/** Upload a logo, or go back to the site's icon. Changes apply straight away, apart from the form's Save. */
function LogoField({ system }: { system: SystemDetail }) {
  const qc = useQueryClient();
  const inputId = useId();
  const refresh = () => qc.invalidateQueries({ queryKey: ["system", system.id] });
  const upload = useMutation({
    mutationFn: async (file: File) => {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(new Error("Couldn't read that file"));
        r.readAsDataURL(file);
      });
      await api.put(`/systems/${system.id}/logo`, { dataUrl });
    },
    onSuccess: refresh,
  });
  const remove = useMutation({ mutationFn: () => api.del(`/systems/${system.id}/logo`), onSuccess: refresh });
  return (
    <div className="space-y-1.5">
      <span className="text-sm font-medium text-stone-700">Logo</span>
      <div className="flex flex-wrap items-center gap-3">
        <SystemLogo system={system} size="lg" />
        <label
          htmlFor={inputId}
          className="inline-flex cursor-pointer items-center rounded-md border border-control-border bg-white px-3.5 py-2 text-sm font-medium text-stone-700 hover:bg-stone-50 focus-within:ring-2 focus-within:ring-leaf-200"
        >
          {upload.isPending ? "Uploading…" : system.hasUploadedLogo ? "Upload a different logo" : "Upload a logo"}
          <input
            id={inputId}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="sr-only"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) upload.mutate(file);
              e.target.value = "";
            }}
          />
        </label>
        {system.hasUploadedLogo && (
          <Button type="button" variant="ghost" disabled={remove.isPending} onClick={() => remove.mutate()}>
            Use the site's icon
          </Button>
        )}
      </div>
      <ErrorBanner error={upload.error ?? remove.error} />
      <span className="block text-xs text-stone-500">PNG, JPEG, WebP or GIF, up to 256 KB. Square images look best.</span>
    </div>
  );
}

function SystemForm({ id, initial, kind: initialKind }: { id?: string; initial?: System; kind: SystemKind }) {
  const isAdmin = !!useMe().data?.isAdmin;
  const catalog = useCatalog();
  const f = useEntityForm({
    path: "/systems",
    id,
    detailPath: (sid, row) => pathOf({ id: sid, kind: row.kind as string }),
    initial: {
      name: initial?.name ?? "",
      kind: initialKind as SystemKind,
      vendor: initial?.vendor ?? "",
      statusPageUrl: initial?.statusPageUrl ?? "",
      category: initial?.category ?? "",
      description: initial?.description ?? "",
      url: initial?.url ?? "",
      lifecycle: initial?.lifecycle ?? "active",
      criticality: initial?.criticality ?? "medium",
      isPlatform: initial?.isPlatform ?? false,
    },
  });
  // Typing a well-known system's name offers to fill in its vendor, category and link.
  const known = id ? undefined : catalog.data?.systems.find((e) => e.name.toLowerCase() === f.values.name.trim().toLowerCase());
  const fillable = known && (!f.values.vendor || !f.values.category || !f.values.url);
  return (
    <>
      <PageHeader
        title={id ? `Edit ${initial?.name}` : `Add a ${KIND_COPY[f.values.kind].one}`}
        subtitle={!id && isAdmin && <>Adding several? <TextLink to="/catalog">Pick them from the catalog</TextLink>.</>}
      />
      <form onSubmit={f.submit} className="max-w-2xl space-y-5 rounded-lg border border-stone-200 bg-white p-6">
        <ErrorBanner error={f.error} />
        <Field label="Name" error={f.fieldErrors.name}>
          <Input
            required
            value={f.values.name}
            onChange={(e) => f.set("name", e.target.value)}
            placeholder={f.values.kind === "service" ? "Principal 401(k)" : "Salesforce"}
            list={id ? undefined : "catalog-names"}
            autoComplete="off"
            autoFocus
          />
        </Field>
        {!id && (
          <datalist id="catalog-names">
            {catalog.data?.systems.filter((e) => !e.inPatch).map((e) => (
              <option key={e.name} value={e.name} />
            ))}
          </datalist>
        )}
        {fillable && (
          <div className="-mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-stone-600" role="status">
            <span>
              Found in the catalog: {known.vendor} · {known.category}.
            </span>
            <button
              type="button"
              className="font-medium text-leaf-700 hover:underline"
              onClick={() =>
                f.setValues((v) => ({ ...v, vendor: v.vendor || known.vendor, category: v.category || known.category, url: v.url || known.url }))
              }
            >
              Fill in the rest
            </button>
          </div>
        )}
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Type" hint={f.values.kind === "service" ? "An outside provider, like a 401(k), payroll or cap table" : "A tool or application your organization runs"}>
            <Select value={f.values.kind} onChange={(e) => f.set("kind", e.target.value as SystemKind)}>
              <option value="system">System</option>
              <option value="service">Service</option>
            </Select>
          </Field>
          <Field label="Vendor" error={f.fieldErrors.vendor ?? f.fieldErrors.vendorId} hint={isAdmin ? "Pick one or type a new name. One vendor can supply many systems." : "Pick an existing vendor. An admin adds new ones."}>
            <VendorPicker value={f.values.vendor} onChange={(v) => f.set("vendor", v)} canCreate={isAdmin} placeholder="Microsoft" />
          </Field>
          <Field label="Category" error={f.fieldErrors.category} hint="e.g. CRM, HR, Automation, AI assistant">
            <Input value={f.values.category} onChange={(e) => f.set("category", e.target.value)} />
          </Field>
          <Field label="Lifecycle">
            <EnumSelect values={LIFECYCLES} value={f.values.lifecycle} onChange={(v) => f.set("lifecycle", v)} />
          </Field>
          <Field label="Criticality">
            <EnumSelect values={CRITICALITIES} value={f.values.criticality} onChange={(v) => f.set("criticality", v)} />
          </Field>
        </div>
        {id && initial && <LogoField system={initial as SystemDetail} />}
        <Field label="Link" error={f.fieldErrors.url} hint="Where people sign in or find documentation. Its site's icon becomes the logo, unless you upload one.">
          <Input value={f.values.url} onChange={(e) => f.set("url", e.target.value)} placeholder="https://" />
        </Field>
        <Field
          label="Status page"
          error={f.fieldErrors.statusPageUrl}
          hint="Where the vendor posts outages for this one. Leave empty to use the vendor's status page."
        >
          <Input value={f.values.statusPageUrl} onChange={(e) => f.set("statusPageUrl", e.target.value)} placeholder="https://status.example.com" />
        </Field>
        <Field label="Description" error={f.fieldErrors.description}>
          <Textarea value={f.values.description} onChange={(e) => f.set("description", e.target.value)} rows={4} />
        </Field>
        {f.values.kind === "system" && <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" checked={f.values.isPlatform} onChange={(e) => f.set("isPlatform", e.target.checked)} className="mt-0.5 h-4 w-4 accent-leaf-700" />
          <span>
            <span className="font-medium text-stone-800">This is a creation platform</span>
            <span className="block text-stone-500">Power Automate, Appian, Nintex and similar tools where people build their own flows, apps or agents.</span>
          </span>
        </label>}
        <div className="flex gap-2 pt-2">
          <Button type="submit" disabled={f.saving}>
            {f.saving ? "Saving…" : id ? "Save changes" : KIND_COPY[f.values.kind].add}
          </Button>
          <Button type="button" variant="ghost" onClick={() => history.back()}>
            Cancel
          </Button>
        </div>
      </form>
    </>
  );
}
