import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Badge, Button, Card, ErrorBanner, Field, FormActions, Input, PageHeader, Reveal, Select } from "../components/ui.tsx";
import { api, type ApiToken, type ConnectedApp } from "../lib/api.ts";
import { authClient } from "../lib/auth.ts";
import { AiCouncilCard } from "../components/ai-cards.tsx";
import { useNewPassword } from "../components/new-password.tsx";
import { timeAgo } from "../lib/format.ts";

function ConnectedAppsCard() {
  const qc = useQueryClient();
  const apps = useQuery({ queryKey: ["connected-apps"], queryFn: () => api.get<ConnectedApp[]>("/connected-apps") });
  const disconnect = useMutation({
    mutationFn: (id: string) => api.del(`/connected-apps/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["connected-apps"] }),
  });

  return (
    <Card title="Connected apps">
      <p className="mb-4 text-sm text-stone-500">
        AI assistants and other apps you've allowed to use Patch as you, in this organization. Disconnect an app to stop it at once; it will have to ask again.
      </p>
      <ErrorBanner error={apps.error ?? disconnect.error} />
      {apps.data?.length === 0 ? (
        <p className="text-sm text-stone-500">
          No apps are connected. To connect an AI assistant, add <code className="text-xs">/mcp</code> as a remote MCP server in the assistant and sign in when it asks.
        </p>
      ) : (
        <>
          <ul className="divide-y divide-stone-100">
            {apps.data?.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-stone-800">{a.name}</span>
                    <Badge value={a.access === "write" ? "restricted" : undefined}>{a.access === "write" ? "Read and write" : "Read only"}</Badge>
                  </div>
                  <div className="text-xs text-stone-500">
                    {a.verifiedDomain ? `Identified by ${a.verifiedDomain}` : "Named itself; not verified by a domain"} · connected {timeAgo(a.connectedAt)}
                    {a.lastActiveAt ? ` · last signed in ${timeAgo(a.lastActiveAt)}` : ""}
                  </div>
                </div>
                <Button
                  variant="ghost"
                  disabled={disconnect.isPending}
                  onClick={() => confirm(`Disconnect ${a.name}? It will stop working with Patch until you connect it again.`) && disconnect.mutate(a.id)}
                >
                  Disconnect
                </Button>
              </li>
            ))}
          </ul>
          {!!apps.data?.length && (
            <p className="mt-3 text-xs text-stone-500">Disconnecting doesn't undo changes an app already made; those stay in Activity under your name.</p>
          )}
        </>
      )}
    </Card>
  );
}

function TokensCard() {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"read" | "write">("read");
  const [created, setCreated] = useState<string | null>(null);
  const tokens = useQuery({ queryKey: ["tokens"], queryFn: () => api.get<ApiToken[]>("/tokens") });
  const create = useMutation({
    mutationFn: () => api.post<ApiToken>("/tokens", { name, scope }),
    onSuccess: (t) => {
      setCreated(t.token ?? null);
      setName("");
      setScope("read");
      qc.invalidateQueries({ queryKey: ["tokens"] });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.del(`/tokens/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["tokens"] }),
  });
  const active = tokens.data?.filter((t) => !t.revokedAt) ?? [];

  return (
    <Card title="API tokens">
      <p className="mb-4 text-sm text-stone-500">
        Tokens let scripts and integrations use Patch as you, through the REST API or the MCP server at <code className="text-xs">/mcp</code>. Send them as{" "}
        <code className="text-xs">Authorization: Bearer &lt;token&gt;</code>. Read-only tokens can look things up but never change anything. Most AI assistants
        don't need a token: add <code className="text-xs">/mcp</code> as a remote MCP server and sign in when they ask.
      </p>
      <ErrorBanner error={create.error ?? revoke.error} />
      {created && (
        <div className="mb-4 rounded-md border border-leaf-200 bg-leaf-50 p-3 text-sm">
          <div className="font-medium text-leaf-800">Copy your new token now. It will not be shown again.</div>
          <code className="mt-2 block break-all rounded bg-white px-2 py-1 text-xs">{created}</code>
        </div>
      )}
      {active.length > 0 && (
        <ul className="mb-4 divide-y divide-stone-100">
          {active.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <div>
                <div className="font-medium text-stone-800">{t.name}</div>
                <div className="text-xs text-stone-500">
                  <code>{t.prefix}…</code> · {t.scope === "read" ? "read only" : "read and write"} · created {timeAgo(t.createdAt)}
                  {t.lastUsedAt ? ` · last used ${timeAgo(t.lastUsedAt)}` : " · never used"}
                </div>
              </div>
              <Button variant="ghost" onClick={() => confirm(`Revoke ${t.name}?`) && revoke.mutate(t.id)}>
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Reveal label="Create a token">
        {(close) => (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) create.mutate(undefined, { onSuccess: close });
            }}
          >
            <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
              <Field label="Name" hint="What will use it, e.g. CMDB sync">
                <Input required value={name} onChange={(e) => setName(e.target.value)} />
              </Field>
              <Field label="Access">
                <Select value={scope} onChange={(e) => setScope(e.target.value as "read" | "write")}>
                  <option value="read">Read only</option>
                  <option value="write">Read and write</option>
                </Select>
              </Field>
            </div>
            <FormActions
              label="Create token"
              saving={create.isPending}
              onCancel={() => {
                setName("");
                setScope("read");
                close();
              }}
            />
          </form>
        )}
      </Reveal>
    </Card>
  );
}

function AccountCard() {
  const session = authClient.useSession();
  const config = useQuery({ queryKey: ["config"], queryFn: () => fetch("/api/config").then((r) => r.json()) });
  const [current, setCurrent] = useState("");
  const newPassword = useNewPassword();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"change" | "reset" | null>(null);
  const email = session.data?.user.email;

  async function changePassword(e: React.FormEvent, close: () => void) {
    e.preventDefault();
    if (!newPassword.check()) return;
    setBusy("change");
    setError(null);
    setMessage(null);
    const { error } = await authClient.changePassword({
      currentPassword: current,
      newPassword: newPassword.password,
      revokeOtherSessions: true,
    });
    setBusy(null);
    if (error) return setError(error.message ?? "Could not change password");
    setCurrent("");
    newPassword.reset();
    close();
    setMessage("Password changed. You've been signed out on other devices.");
  }

  async function sendResetLink() {
    if (!email) return;
    setBusy("reset");
    setError(null);
    setMessage(null);
    const { error } = await authClient.requestPasswordReset({ email, redirectTo: "/reset-password" });
    setBusy(null);
    if (error) return setError(error.message ?? "Could not send reset email");
    setMessage(`We've emailed a password reset link to ${email}.`);
  }

  return (
    <Card title="Your account" className="lg:col-span-2">
      <div id="account" className="grid gap-6 md:grid-cols-2">
        <dl className="space-y-3 text-sm">
          <div>
            <dt className="text-xs text-stone-500">Name</dt>
            <dd className="font-medium text-stone-800">{session.data?.user.name}</dd>
          </div>
          <div>
            <dt className="text-xs text-stone-500">Email</dt>
            <dd className="font-medium text-stone-800">{email}</dd>
          </div>
        </dl>
        <div>
          <ErrorBanner error={error} />
          {message && <p className="mb-3 text-sm text-leaf-800">{message}</p>}
          <Reveal label="Change password">
            {(close) => (
              <form onSubmit={(e) => changePassword(e, close)} className="space-y-3">
                <Field label="Current password">
                  <Input type="password" required autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
                </Field>
                {newPassword.fields("New password")}
                <FormActions
                  label="Change password"
                  saving={busy === "change"}
                  onCancel={() => {
                    setCurrent("");
                    newPassword.reset();
                    setError(null);
                    close();
                  }}
                />
              </form>
            )}
          </Reveal>
          {config.data?.mailEnabled && (
            <p className="mt-4 border-t border-stone-100 pt-4 text-sm text-stone-500">
              Don't know your current password?{" "}
              <button
                type="button"
                disabled={busy !== null}
                onClick={sendResetLink}
                className="font-medium text-leaf-700 hover:underline disabled:opacity-50"
              >
                {busy === "reset" ? "Sending…" : "Email me a reset link"}
              </button>
            </p>
          )}
        </div>
      </div>
    </Card>
  );
}

function MembersCard() {
  const org = authClient.useActiveOrganization();
  const config = useQuery({ queryKey: ["config"], queryFn: () => fetch("/api/config").then((r) => r.json()) });
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const session = authClient.useSession();
  const me = useQuery({ queryKey: ["me"], queryFn: () => api.get<{ role: string }>("/me") });
  const isAdmin = me.data?.role === "admin" || me.data?.role === "owner";
  const sendReset = useMutation({
    mutationFn: (userId: string) => api.post<{ email: string }>(`/members/${userId}/password-reset`, {}),
    onMutate: () => {
      setError(null);
      setMessage(null);
    },
    onSuccess: (data) => setMessage(`Password reset email sent to ${data.email}.`),
    onError: (e) => setError(e.message),
  });

  async function invite(e: React.FormEvent, close: () => void) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    const { error } = await authClient.organization.inviteMember({ email, role: "member" });
    if (error) return setError(error.message ?? "Could not invite");
    setMessage(
      config.data?.mailEnabled
        ? `Invitation sent to ${email}.`
        : `Invitation created for ${email}. Email delivery is not configured; ask them to sign up with this address and open /accept-invitation from the server log.`,
    );
    setEmail("");
    close();
    org.refetch();
  }

  return (
    <Card title="Members">
      <ul className="mb-4 divide-y divide-stone-100">
        {org.data?.members.map((m) => (
          <li key={m.id} className="flex items-center justify-between py-2 text-sm">
            <div>
              <div className="font-medium text-stone-800">{m.user.name}</div>
              <div className="text-xs text-stone-500">{m.user.email}</div>
            </div>
            <div className="flex items-center gap-3">
              <span className="text-xs text-stone-500 capitalize">{m.role}</span>
              {isAdmin && config.data?.mailEnabled && m.userId !== session.data?.user.id && (
                <Button
                  variant="ghost"
                  disabled={sendReset.isPending}
                  onClick={() =>
                    confirm(`Email ${m.user.name} a link to reset their password?`) &&
                    sendReset.mutate(m.userId)
                  }
                >
                  Send password reset
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      <ErrorBanner error={error} />
      {message && <p className="mb-3 text-sm text-leaf-800">{message}</p>}
      <Reveal label="Invite a member">
        {(close) => (
          <form onSubmit={(e) => invite(e, close)} className="space-y-3">
            <Field label="Email" hint={config.data?.mailEnabled ? "They'll get an email with a link to join." : undefined}>
              <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
            </Field>
            <FormActions
              label="Send invitation"
              onCancel={() => {
                setEmail("");
                setError(null);
                close();
              }}
            />
          </form>
        )}
      </Reveal>
    </Card>
  );
}

export function SettingsPage() {
  return (
    <>
      <PageHeader title="Settings" />
      <div className="grid gap-6 lg:grid-cols-2">
        <AccountCard />
        <MembersCard />
        <ConnectedAppsCard />
        <TokensCard />
        <AiCouncilCard />
      </div>
    </>
  );
}
