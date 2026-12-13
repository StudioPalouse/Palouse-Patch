import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Check, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { CatalogPicker, pickedSystems } from "../components/catalog-picker.tsx";
import { Button, Card, ErrorBanner, Field, PageHeader, Select, Switch, Textarea, TextLink } from "../components/ui.tsx";
import { useCatalog } from "../components/vendor-picker.tsx";
import { useIntegrations } from "../components/identity-import.tsx";
import { FEATURES, type Features } from "../../shared/features.ts";
import { api, type CatalogSystem } from "../lib/api.ts";
import { authClient } from "../lib/auth.ts";
import { useMe } from "../lib/org.ts";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** Payroll and benefits providers are services when the org tracks services. */
function toAdd(all: CatalogSystem[] | undefined, selected: Set<string>, services: boolean) {
  return pickedSystems(all, selected).map((s) => ({ ...s, kind: services && s.category === "Payroll and benefits" ? "service" : "system" }));
}

function useAddSystems(onDone: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (systems: ReturnType<typeof toAdd>) => api.post<{ created: unknown[]; skipped: string[] }>("/systems/bulk", { systems }),
    onSuccess: async () => {
      await qc.invalidateQueries();
      onDone();
    },
  });
}

/** A bar along the bottom of the page for a picker's main action. */
function StickyFooter({ children }: { children: ReactNode }) {
  return (
    <div className="sticky bottom-0 z-10 -mx-4 mt-6 flex flex-wrap items-center justify-end gap-3 border-t border-stone-200 bg-soil-50/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
      {children}
    </div>
  );
}

/** /catalog: tick popular systems and add them in one go. */
export function CatalogPage() {
  const me = useMe();
  const navigate = useNavigate();
  const catalog = useCatalog();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const add = useAddSystems(() => navigate({ to: "/systems" }));
  if (me.data && !me.data.isAdmin) return <ErrorBanner error={new Error("Only admins can add systems.")} />;
  return (
    <>
      <PageHeader
        title="Add from the catalog"
        subtitle={
          <>
            Tick the systems your organization uses; vendor, category and link are filled in for you. Not listed? <TextLink to="/systems/new">Add it by hand</TextLink>{" "}
            or <TextLink to="/settings/import-export">import a CSV</TextLink>.
          </>
        }
      />
      <CatalogPicker selected={selected} onChange={setSelected} />
      <StickyFooter>
        <ErrorBanner error={add.error} />
        <span className="mr-auto text-sm text-stone-600">{selected.size ? `${plural(selected.size, "system")} picked` : "Nothing picked yet"}</span>
        <Link to="/systems" className="text-sm text-stone-600 hover:underline">
          Cancel
        </Link>
        <Button disabled={!selected.size || add.isPending} onClick={() => add.mutate(toAdd(catalog.data?.systems, selected, !!me.data?.features.services))}>
          {add.isPending ? "Adding…" : selected.size ? `Add ${plural(selected.size, "system")}` : "Add systems"}
        </Button>
      </StickyFooter>
    </>
  );
}

const STEPS = ["Choose what to use", "Add your systems", "Invite your team"];

/** /setup: a new org's first steps, without the app around it. */
export function SetupPage() {
  const me = useMe();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const catalog = useCatalog();
  const integrations = useIntegrations();
  const [step, setStep] = useState(0);
  const [features, setFeatures] = useState<Features | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [emails, setEmails] = useState("");
  const [role, setRole] = useState<"member" | "admin">("member");
  const finish = () => navigate({ to: "/" });

  const saveFeatures = useMutation({
    mutationFn: (f: Features) => api.put<Features>("/settings/features", f),
    onSuccess: async () => {
      await qc.invalidateQueries();
      setStep(1);
    },
  });
  const add = useAddSystems(() => setStep(2));
  const addresses = [...new Set(emails.split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter((e) => e.includes("@")))];
  const invite = useMutation({
    mutationFn: async () => {
      const failed: string[] = [];
      for (const email of addresses) {
        const { error } = await authClient.organization.inviteMember({ email, role, organizationId: me.data?.org.id });
        if (error) failed.push(`${email}: ${error.message ?? "could not invite"}`);
      }
      if (failed.length) throw new Error(failed.join(". "));
    },
    onSuccess: finish,
  });

  if (!me.data) return null;
  if (!me.data.isAdmin) {
    finish();
    return null;
  }
  const draft = features ?? me.data.features;

  return (
    <div className="mx-auto max-w-4xl px-4 pt-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <img src="/favicon.svg" alt="" className="h-7 w-7" />
          <span className="font-semibold text-leaf-800">Patch</span>
          <span className="text-stone-400">·</span>
          <span className="text-sm text-stone-600">Set up {me.data.org.name}</span>
        </div>
        <Link to="/" className="inline-flex items-center gap-1 text-sm text-stone-500 hover:text-stone-800">
          <X className="h-4 w-4" aria-hidden />
          Skip setup
        </Link>
      </div>
      <ol className="my-8 flex flex-wrap gap-x-6 gap-y-2" aria-label="Setup steps">
        {STEPS.map((title, i) => (
          <li key={title} aria-current={i === step ? "step" : undefined} className="flex items-center gap-2 text-sm">
            <span
              className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold ${i < step ? "bg-accent text-on-accent" : i === step ? "border-2 border-leaf-600 text-leaf-800" : "border border-stone-300 text-stone-500"}`}
            >
              {i < step ? <Check className="h-3.5 w-3.5" aria-label="Done" /> : i + 1}
            </span>
            <span className={i === step ? "font-medium text-stone-900" : "text-stone-500"}>{title}</span>
          </li>
        ))}
      </ol>

      {step === 0 && (
        <>
          <h1 className="text-2xl font-semibold tracking-tight text-stone-900">What will {me.data.org.name} use Patch for?</h1>
          <p className="mt-1 mb-6 text-sm text-stone-600">Everything starts on. Turn off what you don't need; you can change this any time in Settings.</p>
          <Card>
            <ErrorBanner error={saveFeatures.error} />
            <ul className="divide-y divide-stone-100">
              <li className="pb-3 text-sm">
                <span className="font-medium text-stone-900">Systems, People and Teams</span>
                <span className="text-stone-500"> are always on.</span>
              </li>
              {FEATURES.map((f) => (
                <li key={f.key} className="py-3 last:pb-0">
                  <Switch label={f.label} description={f.description} checked={draft[f.key]} onChange={(on) => setFeatures((d) => ({ ...(d ?? me.data!.features), [f.key]: on }))} />
                </li>
              ))}
            </ul>
          </Card>
          <StickyFooter>
            <span className="mr-auto text-sm text-stone-500">Step 1 of 3</span>
            <Button disabled={saveFeatures.isPending} onClick={() => saveFeatures.mutate(draft)}>
              {saveFeatures.isPending ? "Saving…" : "Continue"}
            </Button>
          </StickyFooter>
        </>
      )}

      {step === 1 && (
        <>
          <h1 className="text-2xl font-semibold tracking-tight text-stone-900">Add the systems your teams rely on</h1>
          <p className="mt-1 mb-6 text-sm text-stone-600">
            Tick the ones you use; vendor, category and link come with them. Have a spreadsheet instead? <TextLink to="/settings/import-export">Import a CSV</TextLink>.
            {integrations.data?.available.some((a) => a.provider === "entra") && (
              <>
                {" "}
                Use Microsoft Entra ID? <TextLink to="/settings/import-export">Find the apps your people sign in to</TextLink>.
              </>
            )}
          </p>
          <CatalogPicker selected={selected} onChange={setSelected} />
          <StickyFooter>
            <ErrorBanner error={add.error} />
            <span className="mr-auto text-sm text-stone-500">Step 2 of 3</span>
            <Button variant="ghost" onClick={() => setStep(0)}>
              Back
            </Button>
            <Button variant="secondary" onClick={() => setStep(2)}>
              Skip this step
            </Button>
            <Button disabled={!selected.size || add.isPending} onClick={() => add.mutate(toAdd(catalog.data?.systems, selected, draft.services))}>
              {add.isPending ? "Adding…" : selected.size ? `Add ${plural(selected.size, "system")}` : "Add systems"}
            </Button>
          </StickyFooter>
        </>
      )}

      {step === 2 && (
        <>
          <h1 className="text-2xl font-semibold tracking-tight text-stone-900">Invite your team</h1>
          <p className="mt-1 mb-6 text-sm text-stone-600">They'll get an email to join {me.data.org.name}. Owners you name on systems are linked when they join.</p>
          <Card>
            <div className="space-y-4">
              <ErrorBanner error={invite.error} />
              <Field label="Email addresses" hint="One per line, or separated by commas">
                <Textarea rows={5} value={emails} onChange={(e) => setEmails(e.target.value)} placeholder={"ana@example.com\nsam@example.com"} />
              </Field>
              <Field label="Role" hint="Users can see everything and suggest changes; admins can change anything.">
                <Select value={role} onChange={(e) => setRole(e.target.value as "member" | "admin")} className="max-w-xs">
                  <option value="member">User</option>
                  <option value="admin">Admin</option>
                </Select>
              </Field>
            </div>
          </Card>
          <StickyFooter>
            <span className="mr-auto text-sm text-stone-500">Step 3 of 3</span>
            <Button variant="ghost" onClick={() => setStep(1)}>
              Back
            </Button>
            <Button variant="secondary" onClick={finish}>
              Skip and finish
            </Button>
            <Button disabled={!addresses.length || invite.isPending} onClick={() => invite.mutate()}>
              {invite.isPending ? "Sending…" : addresses.length ? `Send ${plural(addresses.length, "invitation")} and finish` : "Send invitations"}
            </Button>
          </StickyFooter>
        </>
      )}
    </div>
  );
}

type GettingStarted = { show: boolean; steps: { features: boolean; systems: boolean; owners: boolean; team: boolean }; unownedCount: number };

/** The Overview's checklist for admins, until every step is done or it's dismissed. */
export function GettingStartedCard() {
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ["getting-started"], queryFn: () => api.get<GettingStarted>("/getting-started") });
  const dismiss = useMutation({
    mutationFn: () => api.post("/getting-started/dismiss", {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["getting-started"] }),
  });
  const s = status.data;
  if (!s?.show) return null;
  const items: { done: boolean; title: string; action: ReactNode }[] = [
    { done: s.steps.features, title: "Choose what to use", action: <TextLink to="/settings/features">Choose features</TextLink> },
    { done: s.steps.systems, title: "Add your systems", action: <TextLink to="/catalog">Pick from the catalog</TextLink> },
    {
      done: s.steps.owners,
      title: "Name owners",
      action: s.steps.systems ? <TextLink to="/systems">{plural(s.unownedCount, "system")} without an owner</TextLink> : <span className="text-stone-500">After adding systems</span>,
    },
    { done: s.steps.team, title: "Invite your team", action: <TextLink to="/settings/members">Invite people</TextLink> },
  ];
  const done = items.filter((i) => i.done).length;
  return (
    <Card
      className="mb-6"
      title={`Getting started · ${done} of ${items.length} done`}
      actions={
        <Button variant="ghost" onClick={() => dismiss.mutate()} disabled={dismiss.isPending}>
          Dismiss
        </Button>
      }
    >
      <div className="mb-4 h-1.5 overflow-hidden rounded-full bg-stone-100" role="progressbar" aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={done} aria-label="Getting started">
        <div className="h-full rounded-full bg-accent" style={{ width: `${(done / items.length) * 100}%` }} />
      </div>
      <ul className="space-y-2.5">
        {items.map((i) => (
          <li key={i.title} className="flex items-center gap-3 text-sm">
            <span
              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${i.done ? "bg-accent text-on-accent" : "border border-stone-300"}`}
              aria-label={i.done ? "Done" : "Not done"}
            >
              {i.done && <Check className="h-3.5 w-3.5" aria-hidden />}
            </span>
            <span className={`flex-1 ${i.done ? "text-stone-500 line-through" : "font-medium text-stone-900"}`}>{i.title}</span>
            {!i.done && i.action}
          </li>
        ))}
      </ul>
    </Card>
  );
}
