import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LifeBuoy } from "lucide-react";
import { useParams } from "@tanstack/react-router";
import { useState } from "react";
import { CRITICALITIES, LIFECYCLES, OWNER_ROLES, label, supportHref, supportProvider, type SupportKind } from "../../shared/domain.ts";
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
import { ApiError, api, qs, type Person, type System, type SystemDetail, type Team } from "../lib/api.ts";
import { useDebounced, useDelete, useEntityForm } from "../lib/hooks.ts";

export function SystemsPage() {
  const [q, setQ] = useState("");
  const [lifecycle, setLifecycle] = useState("");
  const debounced = useDebounced(q);
  const isAdmin = !!useMe().data?.isAdmin;
  const systems = useQuery({
    queryKey: ["systems", debounced, lifecycle],
    queryFn: () => api.get<System[]>(`/systems${qs({ q: debounced, lifecycle })}`),
  });

  return (
    <>
      <PageHeader
        title="Systems"
        subtitle="The tools and applications your organization runs on."
        actions={isAdmin && <LinkButton to="/systems/new">Add system</LinkButton>}
      />
      <div className="mb-4 flex flex-wrap gap-2">
        <SearchInput value={q} onChange={setQ} placeholder="Filter systems…" />
        <div className="w-44">
          <EnumSelect aria-label="Lifecycle" values={LIFECYCLES} value={lifecycle} onChange={setLifecycle} allowEmpty emptyLabel="Any lifecycle" />
        </div>
      </div>
      {systems.isPending ? (
        <Loading />
      ) : systems.data?.length === 0 ? (
        <EmptyState
          title={q || lifecycle ? "No systems match" : "No systems yet"}
          action={isAdmin && !q && !lifecycle && <LinkButton to="/systems/new">Add your first system</LinkButton>}
        >
          {isAdmin
            ? "Start with the tools people ask about most: your CRM, ERP, collaboration suite and automation platforms."
            : "An admin adds systems to Patch."}
        </EmptyState>
      ) : (
        <Table head={["Name", "Owners", "Lifecycle", "Criticality", "Use cases", "Artifacts"]}>
          {systems.data?.map((s) => (
            <Row key={s.id} to={`/systems/${s.id}`}>
              <Td>
                <TextLink to={`/systems/${s.id}`}>{s.name}</TextLink>
                <div className="text-xs text-stone-500">
                  {[s.vendor, s.category].filter(Boolean).join(" · ")}
                  {s.isPlatform && <span className="ml-1 text-leaf-700">· Platform</span>}
                </div>
              </Td>
              <Td className="text-stone-600">
                {s.owners?.length ? [...new Set(s.owners.map((o) => o.name))].join(", ") : <span className="text-amber-700">No owner</span>}
              </Td>
              <Td>
                <Badge value={s.lifecycle} />
              </Td>
              <Td>
                <Badge value={s.criticality} />
              </Td>
              <Td className="text-stone-600">{s.useCaseCount}</Td>
              <Td className="text-stone-600">{s.artifactCount}</Td>
            </Row>
          ))}
        </Table>
      )}
    </>
  );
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
          Nobody owns this system yet.{" "}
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

export function SystemDetailPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const system = useQuery({ queryKey: ["system", id], queryFn: () => api.get<SystemDetail>(`/systems/${id}`) });
  const del = useDelete(`/systems/${id}`, "/systems");

  if (system.isPending) return <Loading />;
  if (system.error) return <ErrorBanner error={system.error} />;
  const s = system.data;

  return (
    <>
      <PageHeader
        title={s.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <Badge value={s.lifecycle} />
            <Badge value={s.criticality}>{label(s.criticality)} criticality</Badge>
            {s.isPlatform && <Badge>Creation platform</Badge>}
          </span>
        }
        actions={
          <>
            <GetHelpButton system={s} />
            {s.canEdit && (
              <LinkButton to={`/systems/${id}/edit`} variant="secondary">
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
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Details">
            <DetailList
              items={[
                ["Vendor", s.vendor],
                ["Category", s.category],
                ["Link", s.url && <ExternalLink href={s.url} />],
                ["Lifecycle", label(s.lifecycle)],
              ]}
            />
            {s.description && <p className="mt-5 text-sm whitespace-pre-wrap text-stone-700">{s.description}</p>}
          </Card>
          <AiSystemCard systemId={id} />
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
          {(s.isPlatform || s.artifacts.length > 0) && (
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
  const existing = useQuery({ queryKey: ["system", id], queryFn: () => api.get<SystemDetail>(`/systems/${id}`), enabled: !!id });
  if (id && existing.isPending) return <Loading />;
  return <SystemForm id={id} initial={existing.data} />;
}

function SystemForm({ id, initial }: { id?: string; initial?: System }) {
  const f = useEntityForm({
    path: "/systems",
    id,
    detailPath: (sid) => `/systems/${sid}`,
    initial: {
      name: initial?.name ?? "",
      vendor: initial?.vendor ?? "",
      category: initial?.category ?? "",
      description: initial?.description ?? "",
      url: initial?.url ?? "",
      lifecycle: initial?.lifecycle ?? "active",
      criticality: initial?.criticality ?? "medium",
      isPlatform: initial?.isPlatform ?? false,
    },
  });
  return (
    <>
      <PageHeader title={id ? `Edit ${initial?.name}` : "Add a system"} />
      <form onSubmit={f.submit} className="max-w-2xl space-y-5 rounded-lg border border-stone-200 bg-white p-6">
        <ErrorBanner error={f.error} />
        <Field label="Name" error={f.fieldErrors.name}>
          <Input required value={f.values.name} onChange={(e) => f.set("name", e.target.value)} placeholder="Salesforce" autoFocus />
        </Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Vendor" error={f.fieldErrors.vendor}>
            <Input value={f.values.vendor} onChange={(e) => f.set("vendor", e.target.value)} />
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
        <Field label="Link" error={f.fieldErrors.url} hint="Where people sign in or find documentation">
          <Input value={f.values.url} onChange={(e) => f.set("url", e.target.value)} placeholder="https://" />
        </Field>
        <Field label="Description" error={f.fieldErrors.description}>
          <Textarea value={f.values.description} onChange={(e) => f.set("description", e.target.value)} rows={4} />
        </Field>
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" checked={f.values.isPlatform} onChange={(e) => f.set("isPlatform", e.target.checked)} className="mt-0.5 h-4 w-4 accent-leaf-700" />
          <span>
            <span className="font-medium text-stone-800">This is a creation platform</span>
            <span className="block text-stone-500">Power Automate, Appian, Nintex and similar tools where people build their own flows, apps or agents.</span>
          </span>
        </label>
        <div className="flex gap-2 pt-2">
          <Button type="submit" disabled={f.saving}>
            {f.saving ? "Saving…" : id ? "Save changes" : "Add system"}
          </Button>
          <Button type="button" variant="ghost" onClick={() => history.back()}>
            Cancel
          </Button>
        </div>
      </form>
    </>
  );
}
