import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Outlet, useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ApiError } from "../lib/api.ts";
import { authClient } from "../lib/auth.ts";
import { timeAgo } from "../lib/format.ts";
import {
  Badge,
  Button,
  Card,
  DetailList,
  EmptyState,
  ErrorBanner,
  Field,
  FormActions,
  Input,
  Loading,
  PageHeader,
  Reveal,
  SearchInput,
  Select,
  Table,
  Td,
  Textarea,
} from "../components/ui.tsx";

// The admin center (admin.patch.palouse.ai): every organization on this Patch
// install, for master admins only. Its API is /api/admin (src/server/admin.ts).

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/admin${path}`, {
    method,
    credentials: "include",
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return undefined as T;
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = json.error ?? {};
    throw new ApiError(res.status, e.code ?? "error", e.message ?? res.statusText, e.fields);
  }
  return json.data as T;
}
const adminApi = {
  get: <T,>(path: string) => request<T>("GET", path),
  post: <T,>(path: string, body: unknown = {}) => request<T>("POST", path, body),
  put: <T,>(path: string, body: unknown) => request<T>("PUT", path, body),
  del: (path: string) => request<void>("DELETE", path),
};

type OrgSummary = {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
  members: number;
  systems: number;
  useCases: number;
  artifacts: number;
  aiRequests: number;
  lastActivityAt: string | null;
  suspendedAt: string | null;
};
type OrgDetail = OrgSummary & {
  members: { id: string; userId: string; name: string; email: string; role: string; joinedAt: string }[];
  invitations: { id: string; email: string; role: string | null; expiresAt: string }[];
  suspension: { reason: string | null; createdAt: string } | null;
};
type AuditEntry = { id: string; actorLabel: string; action: string; organizationId: string | null; organizationName: string | null; summary: string; createdAt: string };
type Catalog = {
  systems: { id: string; name: string; vendor: string | null; lifecycle: string; criticality: string; owners: string[] }[];
  useCases: { id: string; title: string; status: string; reviewStatus: string; systems: string[] }[];
  artifacts: { id: string; name: string; type: string; status: string; reviewStatus: string; systemName: string }[];
  people: { id: string; name: string; email: string | null; title: string | null; teamName: string | null; access: string }[];
  aiRequests: { id: string; title: string; status: string; riskTier: string }[];
};

const ROLE_LABEL: Record<string, string> = { owner: "Owner", admin: "Admin", member: "User" };
const date = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

function StatusBadge({ suspendedAt }: { suspendedAt: string | null }) {
  return suspendedAt ? <Badge value="rejected">Suspended</Badge> : <Badge value="active">Active</Badge>;
}

/** Sign-in, verification and access checks around every admin page. */
export function AdminLayout() {
  const navigate = useNavigate();
  const session = authClient.useSession();
  const me = useQuery({ queryKey: ["admin-me"], queryFn: () => adminApi.get<{ email: string; name: string }>("/me"), retry: false });
  const code = me.error instanceof ApiError ? me.error.code : null;

  useEffect(() => {
    document.title = "Admin center · Patch";
    if (code === "unauthorized") navigate({ to: "/sign-in", search: { redirect: window.location.pathname } as never });
  }, [code, navigate]);

  const signOut = async () => {
    await authClient.signOut();
    window.location.href = "/sign-in?redirect=/admin";
  };

  let body: React.ReactNode;
  if (me.isPending || code === "unauthorized") body = <Loading />;
  else if (code === "not_found") body = <EmptyState title="Page not found" />;
  else if (code === "email_not_verified") body = <VerifyEmail email={session.data?.user.email} />;
  else if (code === "not_platform_admin")
    body = (
      <EmptyState title="This account can't use the admin center" action={<Button variant="secondary" onClick={signOut}>Sign in with another account</Button>}>
        {session.data?.user.email} isn't a Patch master admin.
      </EmptyState>
    );
  else if (me.error) body = <ErrorBanner error={me.error} />;
  else body = <Outlet />;

  return (
    <div className="min-h-screen bg-soil-50">
      <header className="border-b border-stone-200 bg-soil-100">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 sm:px-6">
          <Link to="/admin" className="flex items-center gap-2">
            <img src="/favicon.svg" alt="" className="h-7 w-7" />
            <span className="text-base font-semibold text-leaf-800">Patch</span>
            <span className="text-sm text-stone-500">Admin center</span>
          </Link>
          {me.data && (
            <nav aria-label="Admin center" className="flex gap-1 text-sm">
              {[
                ["/admin", "Organizations"],
                ["/admin/admins", "Master admins"],
                ["/admin/activity", "Activity"],
              ].map(([to, text]) => (
                <Link
                  key={to}
                  to={to}
                  activeOptions={{ exact: to === "/admin" }}
                  className="rounded-md px-2.5 py-1.5 text-stone-600 hover:bg-stone-100"
                  activeProps={{ className: "bg-white font-medium text-leaf-800 shadow-xs" }}
                >
                  {text}
                </Link>
              ))}
            </nav>
          )}
          <div className="ml-auto flex items-center gap-3 text-sm">
            {session.data && <span className="text-stone-600">{session.data.user.name}</span>}
            {session.data && (
              <button type="button" onClick={signOut} className="text-stone-600 hover:text-stone-900">
                Sign out
              </button>
            )}
          </div>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto max-w-6xl px-4 py-8 outline-none sm:px-6">
        {body}
      </main>
    </div>
  );
}

function VerifyEmail({ email }: { email?: string }) {
  const send = useMutation({
    mutationFn: async () => {
      const { error } = await authClient.sendVerificationEmail({ email: email!, callbackURL: `${window.location.origin}/admin` });
      if (error) throw new Error(error.message ?? "Could not send the email");
    },
  });
  return (
    <div className="mx-auto max-w-md rounded-lg border border-stone-200 bg-white p-6">
      <h1 className="text-lg font-semibold text-stone-900">Verify your email address</h1>
      <p className="mt-2 text-sm text-stone-600">
        The admin center needs a verified address, so nobody can get in by signing up with yours. We'll email a link to {email}.
      </p>
      <ErrorBanner error={send.error} />
      {send.isSuccess ? (
        <p className="mt-4 text-sm text-leaf-800">Check your inbox and open the link. It brings you back here.</p>
      ) : (
        <Button className="mt-4" disabled={send.isPending || !email} onClick={() => send.mutate()}>
          {send.isPending ? "Sending…" : "Send verification email"}
        </Button>
      )}
    </div>
  );
}

export function AdminOrgsPage() {
  const [q, setQ] = useState("");
  const orgs = useQuery({ queryKey: ["admin-orgs"], queryFn: () => adminApi.get<OrgSummary[]>("/orgs") });
  const shown = orgs.data?.filter((o) => !q || `${o.name} ${o.slug}`.toLowerCase().includes(q.toLowerCase())) ?? [];
  const suspended = orgs.data?.filter((o) => o.suspendedAt).length ?? 0;
  return (
    <>
      <PageHeader
        title="Organizations"
        subtitle={orgs.data ? `${orgs.data.length} organizations have signed up for Patch${suspended ? `, ${suspended} suspended` : ""}.` : "Every organization that has signed up for Patch."}
      />
      <div className="mb-4">
        <SearchInput value={q} onChange={setQ} placeholder="Filter organizations…" />
      </div>
      <ErrorBanner error={orgs.error} />
      {orgs.isPending ? (
        <Loading />
      ) : shown.length === 0 ? (
        <EmptyState title={q ? "No organizations match" : "No organizations yet"} />
      ) : (
        <Table head={["Organization", "Members", "Systems", "Use cases", "AI requests", "Last activity", "Signed up", "Status"]}>
          {shown.map((o) => (
            <tr key={o.id} className="hover:bg-stone-50">
              <Td>
                <Link to="/admin/orgs/$id" params={{ id: o.id }} className="font-medium text-stone-900 hover:text-leaf-700 hover:underline">
                  {o.name}
                </Link>
                <div className="text-xs text-stone-500">{o.slug}</div>
              </Td>
              <Td className="text-stone-600 tabular-nums">{o.members}</Td>
              <Td className="text-stone-600 tabular-nums">{o.systems}</Td>
              <Td className="text-stone-600 tabular-nums">{o.useCases}</Td>
              <Td className="text-stone-600 tabular-nums">{o.aiRequests}</Td>
              <Td className="text-stone-600">{o.lastActivityAt ? timeAgo(o.lastActivityAt) : <span className="text-stone-400">None</span>}</Td>
              <Td className="text-stone-600">{date(o.createdAt)}</Td>
              <Td>
                <StatusBadge suspendedAt={o.suspendedAt} />
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}

export function AdminOrgPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const qc = useQueryClient();
  const navigate = useNavigate();
  const org = useQuery({ queryKey: ["admin-org", id], queryFn: () => adminApi.get<OrgDetail>(`/orgs/${id}`) });
  const refresh = () => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("admin-") });
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [reason, setReason] = useState("");
  const [confirmName, setConfirmName] = useState("");

  const rename = useMutation({ mutationFn: () => adminApi.put(`/orgs/${id}`, { name, slug }), onSuccess: refresh });
  const suspend = useMutation({ mutationFn: () => adminApi.post(`/orgs/${id}/suspend`, { reason }), onSuccess: refresh });
  const reactivate = useMutation({ mutationFn: () => adminApi.post(`/orgs/${id}/reactivate`), onSuccess: refresh });
  const remove = useMutation({
    mutationFn: () => adminApi.post(`/orgs/${id}/delete`, { confirmName }),
    onSuccess: async () => {
      await refresh();
      navigate({ to: "/admin" });
    },
  });

  // Start the rename form from the current values.
  useEffect(() => {
    if (org.data) {
      setName(org.data.name);
      setSlug(org.data.slug);
    }
  }, [org.data?.name, org.data?.slug]);

  if (org.isPending) return <Loading />;
  if (org.error) return <ErrorBanner error={org.error} />;
  const o = org.data;

  return (
    <>
      <p className="mb-2 text-sm">
        <Link to="/admin" className="text-leaf-700 hover:underline">
          Organizations
        </Link>
      </p>
      <PageHeader
        title={o.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge suspendedAt={o.suspendedAt} />
            <span className="text-stone-500">{o.slug}</span>
          </span>
        }
      />
      {o.suspension && (
        <section aria-label="Suspension" className="mb-6 rounded-lg border border-red-200 bg-red-50 p-4 text-sm">
          <h2 className="font-medium text-red-800">Suspended {timeAgo(o.suspension.createdAt)}</h2>
          <p className="mt-1 text-stone-700">
            {o.suspension.reason ? `Reason: ${o.suspension.reason}. ` : ""}Nobody can use this organization, including its API tokens and connected apps, until it's
            reactivated.
          </p>
          <ErrorBanner error={reactivate.error} />
          <Button className="mt-3" variant="secondary" disabled={reactivate.isPending} onClick={() => reactivate.mutate()}>
            Reactivate
          </Button>
        </section>
      )}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Details">
            <DetailList
              items={[
                ["Signed up", date(o.createdAt)],
                ["Last activity", o.lastActivityAt ? timeAgo(o.lastActivityAt) : null],
                ["Systems", String(o.systems)],
                ["Use cases", String(o.useCases)],
                ["Artifacts", String(o.artifacts)],
                ["AI requests", String(o.aiRequests)],
              ]}
            />
            <div className="mt-5">
              <ErrorBanner error={rename.error} />
              <Reveal label="Rename">
                {(close) => (
                  <form
                    className="space-y-3"
                    onSubmit={(e) => {
                      e.preventDefault();
                      rename.mutate(undefined, { onSuccess: close });
                    }}
                  >
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field label="Name">
                        <Input required value={name} onChange={(e) => setName(e.target.value)} />
                      </Field>
                      <Field label="Slug" hint="Lowercase letters, numbers and dashes">
                        <Input required value={slug} onChange={(e) => setSlug(e.target.value)} />
                      </Field>
                    </div>
                    <FormActions label="Save" saving={rename.isPending} onCancel={() => (rename.reset(), setName(o.name), setSlug(o.slug), close())} />
                  </form>
                )}
              </Reveal>
            </div>
          </Card>
          <MembersCard org={o} onChange={refresh} />
          <CatalogCard orgId={id} />
        </div>
        <div className="space-y-6">
          <Card title="Admin activity">
            <OrgActivity orgId={id} />
          </Card>
          <Card title="Suspend or delete">
            <div className="space-y-4">
              {!o.suspension && (
                <div>
                  <p className="mb-2 text-sm text-stone-600">Suspending stops everyone using this organization. Nothing is deleted, and you can reactivate it.</p>
                  <ErrorBanner error={suspend.error} />
                  <Reveal label="Suspend organization">
                    {(close) => (
                      <form
                        className="space-y-3"
                        onSubmit={(e) => {
                          e.preventDefault();
                          suspend.mutate(undefined, { onSuccess: () => (setReason(""), close()) });
                        }}
                      >
                        <Field label="Reason (optional)" hint="Kept in the admin activity log">
                          <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
                        </Field>
                        <FormActions label="Suspend" saving={suspend.isPending} onCancel={() => (setReason(""), close())} />
                      </form>
                    )}
                  </Reveal>
                </div>
              )}
              <div className="border-t border-stone-100 pt-4">
                <p className="mb-2 text-sm text-stone-600">Deleting removes the organization and all its data for good.</p>
                <ErrorBanner error={remove.error} />
                <Reveal label="Delete organization">
                  {(close) => (
                    <form
                      className="space-y-3"
                      onSubmit={(e) => {
                        e.preventDefault();
                        remove.mutate();
                      }}
                    >
                      <Field label={`Type "${o.name}" to confirm`}>
                        <Input required value={confirmName} onChange={(e) => setConfirmName(e.target.value)} autoComplete="off" />
                      </Field>
                      <div className="flex gap-2">
                        <Button type="submit" variant="danger" disabled={remove.isPending || confirmName !== o.name}>
                          {remove.isPending ? "Deleting…" : "Delete for good"}
                        </Button>
                        <Button type="button" variant="ghost" onClick={() => (setConfirmName(""), close())}>
                          Cancel
                        </Button>
                      </div>
                    </form>
                  )}
                </Reveal>
              </div>
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}

function MembersCard({ org, onChange }: { org: OrgDetail; onChange: () => void }) {
  const [editing, setEditing] = useState(false);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("member");
  const setMemberRole = useMutation({
    mutationFn: (v: { memberId: string; role: string }) => adminApi.put(`/orgs/${org.id}/members/${v.memberId}`, { role: v.role }),
    onSuccess: onChange,
  });
  const removeMember = useMutation({ mutationFn: (memberId: string) => adminApi.del(`/orgs/${org.id}/members/${memberId}`), onSuccess: onChange });
  const add = useMutation({ mutationFn: () => adminApi.post(`/orgs/${org.id}/members`, { email, role }), onSuccess: onChange });

  return (
    <Card
      title={`Members (${org.members.length})`}
      actions={
        org.members.length > 0 && (
          <Button variant="ghost" aria-pressed={editing} onClick={() => setEditing(!editing)}>
            {editing ? "Done" : "Edit"}
          </Button>
        )
      }
    >
      <ErrorBanner error={setMemberRole.error ?? removeMember.error} />
      <ul className="mb-4 divide-y divide-stone-100">
        {org.members.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <div>
              <div className="font-medium text-stone-800">{m.name}</div>
              <div className="text-xs text-stone-500">
                {m.email} · joined {date(m.joinedAt)}
              </div>
            </div>
            {editing ? (
              <div className="flex items-center gap-2">
                <Select
                  aria-label={`Role for ${m.name}`}
                  value={m.role}
                  disabled={setMemberRole.isPending}
                  onChange={(e) => setMemberRole.mutate({ memberId: m.id, role: e.target.value })}
                  className="w-32"
                >
                  <option value="owner">Owner</option>
                  <option value="admin">Admin</option>
                  <option value="member">User</option>
                </Select>
                <Button
                  variant="ghost"
                  disabled={removeMember.isPending}
                  onClick={() => confirm(`Remove ${m.name} from ${org.name}?`) && removeMember.mutate(m.id)}
                >
                  Remove
                </Button>
              </div>
            ) : (
              <span className="text-xs text-stone-500">{ROLE_LABEL[m.role] ?? m.role}</span>
            )}
          </li>
        ))}
      </ul>
      {org.invitations.length > 0 && (
        <div className="mb-4">
          <div className="mb-1 text-xs font-medium tracking-wide text-stone-500 uppercase">Pending invitations</div>
          <ul className="text-sm text-stone-600">
            {org.invitations.map((i) => (
              <li key={i.id}>
                {i.email} · {ROLE_LABEL[i.role ?? "member"] ?? i.role} · expires {date(i.expiresAt)}
              </li>
            ))}
          </ul>
        </div>
      )}
      <ErrorBanner error={add.error} />
      <Reveal label="Add a member">
        {(close) => (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              add.mutate(undefined, { onSuccess: () => (setEmail(""), setRole("member"), close()) });
            }}
          >
            <div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
              <Field label="Email" hint="They need a Patch account already">
                <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
              </Field>
              <Field label="Role">
                <Select value={role} onChange={(e) => setRole(e.target.value)}>
                  <option value="member">User</option>
                  <option value="admin">Admin</option>
                  <option value="owner">Owner</option>
                </Select>
              </Field>
            </div>
            <FormActions label="Add member" saving={add.isPending} onCancel={() => (setEmail(""), add.reset(), close())} />
          </form>
        )}
      </Reveal>
    </Card>
  );
}

/** The org's records, read-only. Loading them is a deliberate, logged action. */
function CatalogCard({ orgId }: { orgId: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const catalog = useQuery({
    queryKey: ["admin-catalog", orgId],
    queryFn: async () => {
      const data = await adminApi.get<Catalog>(`/orgs/${orgId}/catalog`);
      qc.invalidateQueries({ queryKey: ["admin-activity"] });
      return data;
    },
    enabled: open,
    staleTime: Infinity,
  });
  return (
    <Card title="Catalog">
      {!open ? (
        <>
          <p className="mb-3 text-sm text-stone-500">Look at this organization's systems, use cases, artifacts, people and AI requests, read-only. Each view is recorded in the admin activity log.</p>
          <Button variant="secondary" onClick={() => setOpen(true)}>
            View catalog
          </Button>
        </>
      ) : catalog.isPending ? (
        <Loading />
      ) : catalog.error ? (
        <ErrorBanner error={catalog.error} />
      ) : (
        <div className="space-y-6">
          <CatalogList title="Systems" rows={catalog.data.systems.map((s) => [s.name, [s.vendor, s.owners.join(", ") || "No owner"].filter(Boolean).join(" · "), s.lifecycle])} />
          <CatalogList title="Use cases" rows={catalog.data.useCases.map((u) => [u.title, u.systems.join(", "), u.reviewStatus === "approved" ? u.status : u.reviewStatus])} />
          <CatalogList title="Artifacts" rows={catalog.data.artifacts.map((a) => [a.name, `${a.type} on ${a.systemName}`, a.reviewStatus === "approved" ? a.status : a.reviewStatus])} />
          <CatalogList title="People" rows={catalog.data.people.map((p) => [p.name, [p.title, p.teamName, p.email].filter(Boolean).join(" · "), undefined])} />
          <CatalogList title="AI requests" rows={catalog.data.aiRequests.map((r) => [r.title, `${r.riskTier} risk`, r.status])} />
        </div>
      )}
    </Card>
  );
}

function CatalogList({ title, rows }: { title: string; rows: [string, string, string | undefined][] }) {
  return (
    <section>
      <h3 className="mb-1 text-xs font-medium tracking-wide text-stone-500 uppercase">
        {title} ({rows.length})
      </h3>
      {rows.length === 0 ? (
        <p className="text-sm text-stone-500">None</p>
      ) : (
        <ul className="divide-y divide-stone-100 text-sm">
          {rows.map(([main, sub, status], i) => (
            <li key={i} className="flex items-center justify-between gap-3 py-1.5">
              <div>
                <div className="text-stone-800">{main}</div>
                {sub && <div className="text-xs text-stone-500">{sub}</div>}
              </div>
              {status && <Badge value={status} />}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function AuditList({ entries, showOrg }: { entries: AuditEntry[]; showOrg?: boolean }) {
  if (entries.length === 0) return <p className="text-sm text-stone-500">Nothing yet.</p>;
  return (
    <ul className="space-y-3 text-sm">
      {entries.map((e) => (
        <li key={e.id}>
          <div className="text-stone-700">
            {e.summary}
            {showOrg && e.organizationId && e.organizationName && !e.summary.includes(e.organizationName) ? ` (${e.organizationName})` : ""}
          </div>
          <div className="text-xs text-stone-500">
            {e.actorLabel} · {timeAgo(e.createdAt)}
          </div>
        </li>
      ))}
    </ul>
  );
}

function OrgActivity({ orgId }: { orgId: string }) {
  const log = useQuery({ queryKey: ["admin-activity", orgId], queryFn: () => adminApi.get<AuditEntry[]>(`/orgs/${orgId}/activity`) });
  if (log.isPending) return <Loading />;
  return <AuditList entries={log.data ?? []} />;
}

export function AdminActivityPage() {
  const log = useQuery({ queryKey: ["admin-activity"], queryFn: () => adminApi.get<AuditEntry[]>("/activity") });
  return (
    <>
      <PageHeader title="Activity" subtitle="Everything master admins have done or looked at, newest first." />
      <ErrorBanner error={log.error} />
      {log.isPending ? (
        <Loading />
      ) : (
        <Card>
          <AuditList entries={log.data ?? []} showOrg />
        </Card>
      )}
    </>
  );
}

export function AdminAdminsPage() {
  const qc = useQueryClient();
  const [email, setEmail] = useState("");
  const admins = useQuery({
    queryKey: ["admin-admins"],
    queryFn: () => adminApi.get<{ fromConfig: string[]; added: { id: string; email: string; createdAt: string; addedBy: string | null }[] }>("/admins"),
  });
  const refresh = () => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("admin-") });
  const add = useMutation({ mutationFn: () => adminApi.post("/admins", { email }), onSuccess: refresh });
  const remove = useMutation({ mutationFn: (id: string) => adminApi.del(`/admins/${id}`), onSuccess: refresh });

  return (
    <>
      <PageHeader title="Master admins" subtitle="People who can use the admin center. They sign in with their Patch account and must verify their email address." />
      <ErrorBanner error={admins.error ?? remove.error} />
      {admins.isPending ? (
        <Loading />
      ) : (
        <Card>
          <ul className="mb-4 divide-y divide-stone-100">
            {admins.data?.fromConfig.map((e) => (
              <li key={e} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span className="font-medium text-stone-800">{e}</span>
                <span className="text-xs text-stone-500">Set on the server</span>
              </li>
            ))}
            {admins.data?.added.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <div>
                  <div className="font-medium text-stone-800">{a.email}</div>
                  <div className="text-xs text-stone-500">
                    Added {timeAgo(a.createdAt)}
                    {a.addedBy ? ` by ${a.addedBy}` : ""}
                  </div>
                </div>
                <Button variant="ghost" disabled={remove.isPending} onClick={() => confirm(`Remove ${a.email} as a master admin?`) && remove.mutate(a.id)}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
          <ErrorBanner error={add.error} />
          <Reveal label="Add a master admin">
            {(close) => (
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  add.mutate(undefined, { onSuccess: () => (setEmail(""), close()) });
                }}
              >
                <Field label="Email" hint="They'll sign in with a Patch account using this address">
                  <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
                </Field>
                <FormActions label="Add admin" saving={add.isPending} onCancel={() => (setEmail(""), add.reset(), close())} />
              </form>
            )}
          </Reveal>
        </Card>
      )}
    </>
  );
}
