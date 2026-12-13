import { Link, useNavigate } from "@tanstack/react-router";
import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { label } from "../../shared/domain.ts";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

export function Button({
  variant = "primary",
  className,
  ...props
}: ComponentProps<"button"> & { variant?: "primary" | "secondary" | "danger" | "ghost" }) {
  return (
    <button
      {...props}
      className={cx(
        "inline-flex items-center justify-center gap-1.5 rounded-md px-3.5 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50",
        variant === "primary" && "bg-accent text-on-accent hover:bg-accent-hover",
        variant === "secondary" && "border border-control-border bg-white text-stone-700 hover:bg-stone-50",
        variant === "danger" && "border border-red-200 bg-white text-red-700 hover:bg-red-50",
        variant === "ghost" && "text-stone-600 hover:bg-stone-100",
        className,
      )}
    />
  );
}

/**
 * Keeps an inline form out of sight until someone chooses to use it: a button
 * ("Change password", "Invite a member") opens it, and focus moves to its first
 * field. `children` gets a `close` function for Cancel and for after a
 * successful save; Escape also closes it, and focus returns to the button.
 */
export function Reveal({
  label: text,
  variant = "secondary",
  className,
  children,
}: {
  label: ReactNode;
  variant?: "primary" | "secondary" | "ghost";
  /** Classes for the open panel, e.g. "basis-full" to give the form its own row in a flex layout. */
  className?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) panelRef.current?.querySelector<HTMLElement>("input:not([type=hidden]), select, textarea")?.focus();
    else if (wasOpen.current) buttonRef.current?.focus();
    wasOpen.current = open;
  }, [open]);
  if (!open)
    return (
      <Button ref={buttonRef} type="button" variant={variant} aria-expanded={false} onClick={() => setOpen(true)}>
        {text}
      </Button>
    );
  return (
    <div ref={panelRef} className={className} onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
      {children(() => setOpen(false))}
    </div>
  );
}

/** Save and Cancel for a revealed form. */
export function FormActions({ saving, label: text, onCancel }: { saving?: boolean; label: string; onCancel: () => void }) {
  return (
    <div className="flex gap-2">
      <Button type="submit" disabled={saving}>
        {saving ? "Saving…" : text}
      </Button>
      <Button type="button" variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}

export function LinkButton({ to, children, variant = "primary" }: { to: string; children: ReactNode; variant?: "primary" | "secondary" }) {
  return (
    <Link
      to={to}
      className={cx(
        "inline-flex items-center justify-center gap-1.5 rounded-md px-3.5 py-2 text-sm font-medium transition",
        variant === "primary" ? "bg-accent text-on-accent hover:bg-accent-hover" : "border border-control-border bg-white text-stone-700 hover:bg-stone-50",
      )}
    >
      {children}
    </Link>
  );
}

const fieldClass =
  "block w-full rounded-md border border-control-border bg-white px-3 py-2 text-sm shadow-xs placeholder:text-placeholder focus:border-leaf-500 focus:ring-2 focus:ring-leaf-200 focus:outline-none";

export const Input = (props: ComponentProps<"input">) => <input {...props} className={cx(fieldClass, props.className)} />;
export const Textarea = (props: TextareaHTMLAttributes<HTMLTextAreaElement>) => (
  <textarea rows={3} {...props} className={cx(fieldClass, props.className)} />
);
export const Select = (props: SelectHTMLAttributes<HTMLSelectElement>) => <select {...props} className={cx(fieldClass, "select-chevron pr-9", props.className)} />;

/**
 * A labelled control. The hint or error sits outside the label and is linked
 * with aria-describedby, so screen readers read the name, then the help; an
 * error also marks the control aria-invalid.
 */
export function Field({ label: text, error, hint, children }: { label: string; error?: string; hint?: string; children: ReactNode }) {
  const id = useId();
  const helpId = error || hint ? `${id}-help` : undefined;
  const control = isValidElement(children)
    ? cloneElement(children as ReactElement<Record<string, unknown>>, {
        "aria-describedby": helpId,
        "aria-invalid": error ? true : undefined,
      })
    : children;
  return (
    <div className="space-y-1.5">
      <label className="block space-y-1.5">
        <span className="text-sm font-medium text-stone-700">{text}</span>
        {control}
      </label>
      {error ? (
        <span id={helpId} className="block text-xs text-red-600">
          {error}
        </span>
      ) : hint ? (
        <span id={helpId} className="block text-xs text-stone-500">
          {hint}
        </span>
      ) : null}
    </div>
  );
}

/** A labelled group of checkboxes or radios: a fieldset, so each option keeps its own label. */
export function FieldGroup({ label: text, error, hint, children }: { label: string; error?: string; hint?: string; children: ReactNode }) {
  const id = useId();
  return (
    <fieldset className="space-y-1.5" aria-describedby={error || hint ? `${id}-help` : undefined}>
      <legend className="mb-1.5 text-sm font-medium text-stone-700">{text}</legend>
      {children}
      {error ? (
        <span id={`${id}-help`} className="block text-xs text-red-600">
          {error}
        </span>
      ) : hint ? (
        <span id={`${id}-help`} className="block text-xs text-stone-500">
          {hint}
        </span>
      ) : null}
    </fieldset>
  );
}

/** Select built from a list of enum values, using shared labels. */
export function EnumSelect({
  values,
  value,
  onChange,
  allowEmpty,
  emptyLabel = "None",
  ...aria
}: {
  values: readonly string[];
  value: string | null | undefined;
  onChange: (v: string) => void;
  allowEmpty?: boolean;
  emptyLabel?: string;
  /** Needed when the select isn't inside a Field, e.g. a filter above a table. */
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}) {
  return (
    <Select {...aria} value={value ?? ""} onChange={(e) => onChange(e.target.value)}>
      {allowEmpty && <option value="">{emptyLabel}</option>}
      {values.map((v) => (
        <option key={v} value={v}>
          {label(v)}
        </option>
      ))}
    </Select>
  );
}

const badgeTone: Record<string, string> = {
  active: "bg-leaf-100 text-leaf-800",
  production: "bg-leaf-100 text-leaf-800",
  pilot: "bg-sky-100 text-sky-800",
  evaluating: "bg-violet-100 text-violet-800",
  idea: "bg-violet-100 text-violet-800",
  draft: "bg-stone-100 text-stone-700",
  sunsetting: "bg-amber-100 text-amber-800",
  deprecated: "bg-amber-100 text-amber-800",
  retired: "bg-stone-200 text-stone-600",
  critical: "bg-red-100 text-red-800",
  high: "bg-orange-100 text-orange-800",
  in_review: "bg-sky-100 text-sky-800",
  changes_requested: "bg-amber-100 text-amber-800",
  approved: "bg-leaf-100 text-leaf-800",
  rejected: "bg-red-100 text-red-800",
  pending: "bg-sky-100 text-sky-800",
  declined: "bg-red-100 text-red-800",
  withdrawn: "bg-stone-200 text-stone-600",
  restricted: "bg-amber-100 text-amber-800",
  prohibited: "bg-red-100 text-red-800",
  adopted: "bg-leaf-100 text-leaf-800",
  piloting: "bg-sky-100 text-sky-800",
  paused: "bg-amber-100 text-amber-800",
  operational: "bg-leaf-100 text-leaf-800",
  degraded: "bg-amber-100 text-amber-800",
  outage: "bg-red-100 text-red-800",
  maintenance: "bg-sky-100 text-sky-800",
  investigating: "bg-amber-100 text-amber-800",
  monitoring: "bg-sky-100 text-sky-800",
  resolved: "bg-leaf-100 text-leaf-800",
  affected: "bg-red-100 text-red-800",
  mitigated: "bg-leaf-100 text-leaf-800",
  not_affected: "bg-leaf-100 text-leaf-800",
};

const ACCESS_TEXT = { member: "In Patch", invited: "Invited", none: "Not in Patch" } as const;
const ACCESS_TONE = { member: "bg-leaf-100 text-leaf-800", invited: "bg-sky-100 text-sky-800", none: "bg-stone-100 text-stone-600" } as const;

/** Whether a person in the directory can sign in to Patch. */
export function AccessBadge({ access }: { access?: keyof typeof ACCESS_TEXT }) {
  if (!access) return null;
  return (
    <span className={cx("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap", ACCESS_TONE[access])}>{ACCESS_TEXT[access]}</span>
  );
}

export function Badge({ value, children }: { value?: string; children?: ReactNode }) {
  return (
    <span className={cx("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium", (value && badgeTone[value]) || "bg-stone-100 text-stone-700")}>
      {children ?? (value ? label(value) : null)}
    </span>
  );
}

export function PageHeader({ title, subtitle, actions, icon }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; icon?: ReactNode }) {
  // Each page names the browser tab, which is also what screen readers announce on navigation.
  useEffect(() => {
    if (typeof title === "string") document.title = `${title} · Patch`;
  }, [title]);
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div className="flex min-w-0 items-center gap-4">
        {icon}
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-stone-900">{title}</h1>
          {subtitle && <div className="mt-1 text-sm text-stone-500">{subtitle}</div>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ title, actions, children, className }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx("rounded-lg border border-stone-200 bg-white", className)}>
      {(title || actions) && (
        <div className="flex items-center justify-between gap-3 border-b border-stone-100 px-4 py-3">
          <h2 className="text-sm font-semibold text-stone-800">{title}</h2>
          {actions}
        </div>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-stone-300 bg-white px-6 py-12 text-center">
      <p className="font-medium text-stone-800">{title}</p>
      {children && <p className="mx-auto mt-1 max-w-md text-sm text-stone-500">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-stone-200 bg-white">
      <table className="min-w-full divide-y divide-stone-200 text-sm">
        <thead className="bg-stone-50">
          <tr>
            {head.map((h) => (
              <th key={h} scope="col" className="px-4 py-2.5 text-left text-xs font-semibold tracking-wide text-stone-500 uppercase">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-100">{children}</tbody>
      </table>
    </div>
  );
}

/**
 * A table row that opens `to` when clicked anywhere. The name link inside stays
 * the keyboard and screen-reader target; clicks on inner controls, text
 * selections, and Cmd/Ctrl-click (new tab) behave as usual.
 */
export function Row({ to, children }: { to: string; children: ReactNode }) {
  const navigate = useNavigate();
  return (
    <tr
      className="cursor-pointer hover:bg-stone-50"
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("a, button, input, select, textarea, label, summary")) return;
        if (window.getSelection()?.toString()) return;
        if (e.metaKey || e.ctrlKey) window.open(to, "_blank", "noopener");
        else navigate({ to });
      }}
    >
      {children}
    </tr>
  );
}

export function Td({ children, className }: { children?: ReactNode; className?: string }) {
  return <td className={cx("px-4 py-3 align-top", className)}>{children}</td>;
}

export function DetailList({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(12rem,1fr))] gap-x-6 gap-y-4">
      {items.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className="text-xs font-medium tracking-wide text-stone-500 uppercase">{k}</dt>
          <dd className="mt-1 text-sm break-words text-stone-800">{v ?? <span className="text-stone-500">Not set</span>}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ErrorBanner({ error }: { error: unknown }) {
  if (!error) return null;
  const message = error instanceof Error ? error.message : String(error);
  return (
    <div role="alert" className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
      {message}
    </div>
  );
}

export function Loading() {
  return (
    <div role="status" className="py-12 text-center text-sm text-stone-500">
      Loading…
    </div>
  );
}

export function SearchInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  // The placeholder ("Filter systems…") doubles as the accessible name, since there's no visible label.
  return (
    <Input
      type="search"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      aria-label={placeholder.replace(/…$/, "")}
      className="max-w-xs"
    />
  );
}

export function ExternalLink({ href, children }: { href: string; children?: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" className="break-all text-leaf-700 underline-offset-2 hover:underline">
      {children ?? href}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

export function TextLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="font-medium text-stone-900 hover:text-leaf-700 hover:underline">
      {children}
    </Link>
  );
}

/** An on/off switch, labelled by `label` (shown) and described by `description`. */
export function Switch({
  checked,
  onChange,
  label: text,
  description,
  disabled,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <div id={`${id}-l`} className="text-sm font-medium text-stone-900">
          {text}
        </div>
        {description && (
          <div id={`${id}-d`} className="text-sm text-stone-600">
            {description}
          </div>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={`${id}-l`}
        aria-describedby={description ? `${id}-d` : undefined}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx(
          "relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition disabled:opacity-50",
          checked ? "bg-accent" : "bg-stone-300",
        )}
      >
        <span className={cx("inline-block h-4 w-4 rounded-full bg-white shadow-xs transition", checked ? "translate-x-4.5" : "translate-x-0.5")} />
      </button>
    </div>
  );
}
