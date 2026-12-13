import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  Building2,
  Check,
  ChevronDown,
  ChevronsUpDown,
  Plus,
  ClipboardCheck,
  History,
  LayoutDashboard,
  LogOut,
  type LucideIcon,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Server,
  Settings,
  ShieldAlert,
  Handshake,
  Sparkles,
  Sun,
  SunMoon,
  Target,
  User,
  Users,
  Workflow,
  X,
} from "lucide-react";
import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { api, ApiError, type AiRequest, type SearchHit } from "../lib/api.ts";
import { authClient } from "../lib/auth.ts";
import { entityPath } from "../lib/format.ts";
import { useDebounced } from "../lib/hooks.ts";
import { SystemLogo } from "./logo.tsx";
import { currentOrgSlug, openOrg, setCurrentOrgSlug, useMe, useMyOrgs } from "../lib/org.ts";
import { useTheme, type Theme } from "../lib/theme.ts";
import { label } from "../../shared/domain.ts";
import type { Feature, Features } from "../../shared/features.ts";

type NavItem = { to: string; label: string; icon: LucideIcon; exact?: boolean; badge?: "awaiting"; feature?: Feature };
type NavGroup = { id: string; title?: string; items: NavItem[] };

const NAV: NavGroup[] = [
  { id: "home", items: [{ to: "/", label: "Overview", icon: LayoutDashboard, exact: true }] },
  {
    id: "catalog",
    title: "Catalog",
    items: [
      { to: "/systems", label: "Systems", icon: Server },
      { to: "/services", label: "Services", icon: Handshake, feature: "services" },
      { to: "/vendors", label: "Vendors", icon: Building2, feature: "vendors" },
      { to: "/use-cases", label: "Use cases", icon: Target, feature: "use_cases" },
      { to: "/artifacts", label: "Artifacts", icon: Workflow, feature: "artifacts" },
    ],
  },
  {
    id: "security",
    title: "Security",
    items: [{ to: "/incidents", label: "Incidents", icon: ShieldAlert, feature: "incidents" }],
  },
  {
    id: "ai",
    title: "AI governance",
    items: [
      { to: "/ai", label: "AI tools", icon: Sparkles, exact: true, feature: "ai" },
      { to: "/ai/requests", label: "AI requests", icon: ClipboardCheck, badge: "awaiting", feature: "ai" },
    ],
  },
  {
    id: "org",
    title: "Organization",
    items: [
      { to: "/people", label: "People", icon: User },
      { to: "/teams", label: "Teams", icon: Users },
    ],
  },
];
const FOOTER_NAV: NavItem[] = [
  { to: "/activity", label: "Activity", icon: History },
  { to: "/settings", label: "Settings", icon: Settings },
];

const isActive = (item: NavItem, path: string) => (item.exact ? path === item.to : path === item.to || path.startsWith(`${item.to}/`));

/** A boolean or string set remembered in this browser (storage may be blocked). */
function useStored<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Not persisted; fine for this page view.
    }
  }, [key, value]);
  return [value, setValue] as const;
}

function NavLink({ item, rail, badge, onNavigate }: { item: NavItem; rail: boolean; badge?: number; onNavigate?: () => void }) {
  const Icon = item.icon;
  return (
    <Link
      to={item.to}
      activeOptions={{ exact: !!item.exact }}
      onClick={onNavigate}
      title={rail ? (badge ? `${item.label} (${badge} waiting for your review)` : item.label) : undefined}
      aria-label={rail ? (badge ? `${item.label}, ${badge} waiting for your review` : item.label) : undefined}
      className={`relative flex items-center gap-3 rounded-md py-2 text-sm font-medium text-stone-600 hover:bg-white/70 hover:text-stone-900 ${rail ? "justify-center px-0" : "px-3"}`}
      activeProps={{ className: "bg-white text-leaf-800! shadow-xs" }}
    >
      <Icon className="h-4.5 w-4.5 shrink-0" strokeWidth={1.75} aria-hidden />
      {!rail && <span className="flex-1 truncate">{item.label}</span>}
      {!!badge &&
        (rail ? (
          <span className="absolute top-1 right-2 h-2 w-2 rounded-full bg-accent ring-2 ring-soil-100" aria-hidden />
        ) : (
          <span className="rounded-full bg-accent px-1.5 text-xs text-on-accent tabular-nums" title="Waiting for your review">
            {badge}
            <span className="sr-only"> waiting for your review</span>
          </span>
        ))}
    </Link>
  );
}

/** Shared by the desktop sidebar (optionally as an icon rail) and the mobile drawer. */
function Sidebar({
  rail,
  orgName,
  features,
  awaiting,
  onNavigate,
  onToggleRail,
  onClose,
  footer,
}: {
  rail: boolean;
  footer?: ReactNode;
  orgName?: string;
  features: Features;
  awaiting: number;
  onNavigate?: () => void;
  onToggleRail?: () => void;
  onClose?: () => void;
}) {
  const path = useRouterState({ select: (s) => s.location.pathname });
  const [closed, setClosed] = useStored<string[]>("patch-nav-closed-groups", []);
  const badgeFor = (item: NavItem) => (item.badge === "awaiting" ? awaiting : undefined);

  return (
    <div className="flex h-full flex-col">
      <div className={`flex items-center gap-2 py-5 ${rail ? "justify-center px-2" : "pr-3 pl-5"}`}>
        {rail && onToggleRail ? (
          // Collapsed: the logo is the expand button (shows the expand icon on hover).
          <button
            type="button"
            onClick={onToggleRail}
            title="Expand sidebar"
            aria-label="Expand sidebar"
            className="group relative flex h-9 w-9 items-center justify-center rounded-md hover:bg-white/70"
          >
            <img src="/favicon.svg" alt="" className="h-7 w-7 transition-opacity group-hover:opacity-0 group-focus-visible:opacity-0" />
            <PanelLeftOpen
              className="absolute h-4.5 w-4.5 text-stone-600 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
              strokeWidth={1.75}
              aria-hidden
            />
          </button>
        ) : (
          <img src="/favicon.svg" alt="Patch" className="h-7 w-7 shrink-0" />
        )}
        {!rail && (
          <div className="min-w-0 flex-1">
            <div className="text-lg leading-tight font-semibold text-leaf-800">Patch</div>
            <OrgMenu orgName={orgName} />
          </div>
        )}
        {!rail && onToggleRail && (
          <button
            type="button"
            onClick={onToggleRail}
            title="Collapse sidebar"
            aria-label="Collapse sidebar"
            className="rounded-md p-1.5 text-stone-500 hover:bg-white/70 hover:text-stone-800"
          >
            <PanelLeftClose className="h-4.5 w-4.5" strokeWidth={1.75} aria-hidden />
          </button>
        )}
        {onClose && (
          <button type="button" className="rounded-md p-1.5 text-stone-500 hover:bg-stone-100 hover:text-stone-800" onClick={onClose} aria-label="Close menu">
            <X className="h-5 w-5" aria-hidden />
          </button>
        )}
      </div>
      <nav aria-label="Main" className={`flex-1 overflow-y-auto pb-4 ${rail ? "px-2" : "px-3"}`}>
        {NAV.map((g) => ({ ...g, items: g.items.filter((i) => !i.feature || features[i.feature]) }))
          .filter((g) => g.items.length > 0)
          .map((group, gi) => {
          // A group with the current page in it stays open so you can see where you are.
          const open = rail || !group.title || !closed.includes(group.id) || group.items.some((i) => isActive(i, path));
          return (
            <div key={group.id} className={gi > 0 ? "mt-4" : ""}>
              {group.title &&
                (rail ? (
                  <div className="mx-2 mb-2 border-t border-stone-200" aria-hidden />
                ) : (
                  <button
                    type="button"
                    className="group flex w-full items-center justify-between rounded px-3 py-1 text-xs font-semibold tracking-wide text-stone-500 uppercase hover:text-stone-600"
                    aria-expanded={open}
                    onClick={() => setClosed(open ? [...closed, group.id] : closed.filter((id) => id !== group.id))}
                  >
                    {group.title}
                    <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? "" : "-rotate-90"}`} aria-hidden />
                  </button>
                ))}
              {open && (
                <div className="mt-1 space-y-0.5">
                  {group.items.map((item) => (
                    <NavLink key={item.to} item={item} rail={rail} badge={badgeFor(item)} onNavigate={onNavigate} />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </nav>
      <div className={`space-y-0.5 border-t border-stone-200 py-3 ${rail ? "px-2" : "px-3"}`}>
        {FOOTER_NAV.map((item) => (
          <NavLink key={item.to} item={item} rail={rail} onNavigate={onNavigate} />
        ))}
        {footer}
      </div>
    </div>
  );
}

function GlobalSearch() {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const debounced = useDebounced(q);
  const navigate = useNavigate();
  const ref = useRef<HTMLDivElement>(null);
  const results = useQuery({
    queryKey: ["search", debounced],
    queryFn: () => api.get<SearchHit[]>(`/search?q=${encodeURIComponent(debounced)}`),
    enabled: debounced.trim().length > 1,
  });

  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  const showing = open && debounced.trim().length > 1 && !!results.data;
  const items = () => [...(ref.current?.querySelectorAll<HTMLButtonElement>("[data-search-hit]") ?? [])];
  // Arrow keys move between the box and the results; Escape closes the list and returns to the box.
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === "Escape") {
      setOpen(false);
      ref.current?.querySelector("input")?.focus();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const list = items();
    if (!list.length) return;
    e.preventDefault();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === "ArrowDown" ? Math.min(at + 1, list.length - 1) : at - 1;
    if (next < 0) ref.current?.querySelector("input")?.focus();
    else list[next]!.focus();
  };

  return (
    <div ref={ref} className="relative w-full max-w-md" role="search" onKeyDown={onKeyDown}>
      <input
        type="search"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        aria-label="Search Patch"
        aria-controls="global-search-results"
        aria-expanded={showing}
        placeholder="Search systems, use cases, artifacts, people…"
        className="w-full rounded-md border border-control-border bg-white px-3 py-1.5 text-sm placeholder:text-placeholder focus:border-leaf-500 focus:ring-2 focus:ring-leaf-200 focus:outline-none"
      />
      <span className="sr-only" aria-live="polite">
        {showing ? (results.data!.length ? `${results.data!.length} results. Use the down arrow to reach them.` : "No matches") : ""}
      </span>
      {showing && (
        <div
          id="global-search-results"
          className="absolute z-20 mt-1 max-h-96 w-full overflow-auto rounded-md border border-stone-200 bg-white py-1 shadow-lg"
        >
          {results.data!.length === 0 && <div className="px-3 py-2 text-sm text-stone-500">No matches</div>}
          {results.data!.map((hit) => (
            <button
              type="button"
              data-search-hit
              key={`${hit.type}-${hit.id}`}
              onClick={() => {
                setOpen(false);
                setQ("");
                navigate({ to: entityPath(hit.type, hit.id) });
              }}
              className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-leaf-50 focus:bg-leaf-50"
            >
              <span className="flex min-w-0 items-center gap-2">
                {hit.type === "system" && <SystemLogo system={{ id: hit.id, name: hit.title }} size="sm" />}
                <span className="truncate font-medium text-stone-800">{hit.title}</span>
              </span>
              <span className="shrink-0 text-xs text-stone-500">
                {hit.type.replace("_", " ")}
                {hit.subtitle ? ` · ${label(hit.subtitle)}` : ""}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function AppLayout() {
  const session = authClient.useSession();
  const me = useMe();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [rail, setRail] = useStored("patch-nav-rail", false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const path = useRouterState({ select: (s) => s.location.pathname });

  // After navigating, move focus to the new page so keyboard and screen-reader
  // users start at its content rather than wherever the old page left them.
  const firstPath = useRef(path);
  useEffect(() => {
    if (path === firstPath.current) return;
    firstPath.current = "";
    mainRef.current?.focus({ preventScroll: true });
  }, [path]);

  // The mobile drawer is a modal: focus moves into it, Tab stays inside, Escape
  // closes it, focus returns to the menu button, and the page behind can't scroll.
  useEffect(() => {
    if (!menuOpen) return;
    const drawer = drawerRef.current;
    const focusable = () =>
      [...(drawer?.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input, select, textarea") ?? [])].filter((el) => el.offsetParent !== null);
    focusable()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return setMenuOpen(false);
      if (e.key !== "Tab") return;
      const els = focusable();
      if (!els.length) return;
      const first = els[0]!;
      const last = els[els.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const opener = menuButtonRef.current;
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      opener?.focus({ preventScroll: true });
    };
  }, [menuOpen]);
  const awaiting = useQuery({
    queryKey: ["ai-requests", "awaiting"],
    queryFn: () => api.get<AiRequest[]>("/ai/requests?awaiting=me"),
    enabled: !!me.data?.features.ai,
    refetchInterval: 5 * 60_000,
  });

  const meError = me.error instanceof ApiError ? me.error : null;
  useEffect(() => {
    if (session.isPending) return;
    if (!session.data) {
      const here = window.location.pathname + window.location.search + window.location.hash;
      navigate({ to: "/sign-in", search: here === "/" ? {} : { redirect: here } });
    } else if (meError?.code === "no_organization") navigate({ to: "/onboarding" });
  }, [session.isPending, session.data, meError?.code, navigate]);

  // A link without an org (/systems/123, or just /) opens in the org you used
  // last: put its slug in the address bar. The page itself stays the same.
  const orgSlug = me.data?.org.slug;
  useEffect(() => {
    if (!orgSlug || currentOrgSlug() === orgSlug) return;
    setCurrentOrgSlug(orgSlug);
    const { pathname, search, hash } = window.location;
    window.history.replaceState(window.history.state, "", `/${orgSlug}${pathname === "/" ? "" : pathname}${search}${hash}`);
  }, [orgSlug]);

  if (session.isPending || !session.data) return null;
  if (meError && (meError.code === "org_not_found" || meError.code === "not_a_member" || meError.code === "org_suspended")) {
    return <OrgUnavailable error={meError} />;
  }
  if (!me.data) return null;
  const orgName = me.data.org.name;
  // First-run setup is a focused page, without the navigation.
  if (path === "/setup" || path.startsWith("/setup/")) {
    return (
      <main id="main" ref={mainRef} tabIndex={-1} className="min-h-screen outline-none">
        <Outlet />
      </main>
    );
  }

  const awaitingCount = awaiting.data?.length ?? 0;
  const signOut = async () => {
    await authClient.signOut();
    navigate({ to: "/sign-in" });
  };
  return (
    <div className="min-h-screen lg:flex">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-white focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-stone-900 focus:shadow-lg"
      >
        Skip to content
      </a>
      <aside
        className={`sticky top-0 hidden h-screen shrink-0 border-r border-stone-200 bg-soil-100 transition-[width] duration-200 lg:block ${rail ? "w-16" : "w-60"}`}
      >
        <Sidebar rail={rail} orgName={orgName} features={me.data.features} awaiting={awaitingCount} onToggleRail={() => setRail(!rail)} />
      </aside>
      {menuOpen && (
        <div ref={drawerRef} className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 bg-black/40 backdrop-blur-[1px]" onClick={() => setMenuOpen(false)} aria-hidden />
          <aside className="absolute inset-y-0 left-0 w-72 max-w-[85vw] border-r border-stone-200 bg-soil-100 shadow-xl">
            <Sidebar
              rail={false}
              orgName={orgName}
              features={me.data.features}
              awaiting={awaitingCount}
              onNavigate={() => setMenuOpen(false)}
              onClose={() => setMenuOpen(false)}
              footer={
                // On phones the header is too narrow for these, so they live in the drawer.
                <div className="mt-2 space-y-0.5 border-t border-stone-200 pt-2">
                  <Link
                    to="/settings"
                    hash="account"
                    onClick={() => setMenuOpen(false)}
                    className="flex items-center gap-3 rounded-md px-3 py-2 text-sm text-stone-600 hover:bg-white/70 hover:text-stone-900"
                  >
                    <User className="h-4.5 w-4.5 shrink-0" strokeWidth={1.75} aria-hidden />
                    <span className="truncate">{session.data.user.name}</span>
                  </Link>
                  <ThemeToggle full />
                  <button
                    type="button"
                    onClick={signOut}
                    className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm text-stone-600 hover:bg-white/70 hover:text-stone-900"
                  >
                    <LogOut className="h-4.5 w-4.5 shrink-0" strokeWidth={1.75} aria-hidden />
                    Sign out
                  </button>
                </div>
              }
            />
          </aside>
        </div>
      )}
      <div className="min-w-0 flex-1">
        <header className="sticky top-0 z-10 flex items-center gap-3 border-b border-stone-200 bg-soil-50/90 px-4 py-3 backdrop-blur sm:px-6">
          <button
            ref={menuButtonRef}
            type="button"
            className="relative -ml-1 rounded-md p-1.5 text-stone-600 hover:bg-stone-100 lg:hidden"
            onClick={() => setMenuOpen(true)}
            aria-label="Open menu"
            aria-expanded={menuOpen}
          >
            <Menu className="h-5 w-5" aria-hidden />
            {awaitingCount > 0 && (
              <>
                <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-accent ring-2 ring-soil-50" aria-hidden />
                <span className="sr-only">{awaitingCount} requests waiting for your review</span>
              </>
            )}
          </button>
          <GlobalSearch />
          <div className="ml-auto hidden items-center gap-3 text-sm sm:flex">
            <ThemeToggle />
            <Link to="/settings" hash="account" className="text-stone-600 hover:text-stone-900 hover:underline" title="Your account">
              {session.data.user.name}
            </Link>
            <button type="button" className="text-stone-500 hover:text-stone-800" onClick={signOut}>
              Sign out
            </button>
          </div>
        </header>
        <main id="main" ref={mainRef} tabIndex={-1} className="mx-auto max-w-6xl px-4 py-8 outline-none sm:px-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

/** The org name under the logo; opens a menu to switch to another org or start one. */
function OrgMenu({ orgName }: { orgName?: string }) {
  const [open, setOpen] = useState(false);
  const orgs = useMyOrgs();
  const ref = useRef<HTMLDivElement>(null);
  const slug = currentOrgSlug();

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
      ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Switch organization"
        className="-ml-1 flex max-w-full items-center gap-1 rounded px-1 text-xs text-stone-500 hover:bg-white/70 hover:text-stone-800"
      >
        <span className="truncate">{orgName}</span>
        <ChevronsUpDown className="h-3 w-3 shrink-0" aria-hidden />
      </button>
      {open && (
        <div role="menu" aria-label="Organizations" className="absolute top-full left-0 z-30 mt-1 w-60 rounded-md border border-stone-200 bg-white py-1 shadow-lg">
          <div className="px-3 pt-1 pb-1.5 text-xs font-semibold tracking-wide text-stone-500 uppercase">Your organizations</div>
          {orgs.data?.map((o) => (
            <button
              key={o.id}
              type="button"
              role="menuitem"
              onClick={() => (o.slug === slug ? setOpen(false) : openOrg(o.slug))}
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-stone-700 hover:bg-leaf-50 focus:bg-leaf-50"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-stone-800">{o.name}</span>
                <span className="block truncate text-xs text-stone-500">/{o.slug}</span>
              </span>
              {o.slug === slug && <Check className="h-4 w-4 shrink-0 text-leaf-700" aria-label="Current" />}
            </button>
          ))}
          <div className="my-1 border-t border-stone-200" />
          <Link
            to="/onboarding"
            role="menuitem"
            className="flex items-center gap-2 px-3 py-2 text-sm text-stone-700 hover:bg-leaf-50 focus:bg-leaf-50"
          >
            <Plus className="h-4 w-4 shrink-0" aria-hidden />
            New organization
          </Link>
        </div>
      )}
    </div>
  );
}

/** An org address you can't open: it doesn't exist, you aren't in it, or it's suspended. */
function OrgUnavailable({ error }: { error: ApiError }) {
  const orgs = useMyOrgs();
  const slug = currentOrgSlug();
  const title =
    error.code === "org_not_found" ? `There's no organization at /${slug}` : error.code === "org_suspended" ? "This organization is suspended" : `You aren't a member of /${slug}`;
  const others = orgs.data?.filter((o) => o.slug !== slug) ?? [];
  return (
    <main id="main" className="mx-auto max-w-md px-4 py-16">
      <img src="/favicon.svg" alt="Patch" className="mb-6 h-9 w-9" />
      <h1 className="text-xl font-semibold text-stone-900">{title}</h1>
      <p className="mt-2 text-sm text-stone-600">
        {error.code === "not_a_member" ? "Ask one of its admins to invite you. " : error.code === "org_suspended" ? `${error.message} ` : "Check the address. "}
        {others.length ? "You can open one of your organizations instead:" : ""}
      </p>
      {others.length > 0 && (
        <ul className="mt-4 space-y-2">
          {others.map((o) => (
            <li key={o.id}>
              <a
                href={`/${o.slug}`}
                className="flex items-center justify-between rounded-lg border border-stone-200 bg-white px-4 py-3 text-sm font-medium text-stone-800 hover:border-leaf-600"
              >
                {o.name}
                <span className="text-xs font-normal text-stone-500">/{o.slug}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-6 text-sm">
        <Link to="/onboarding" className="font-medium text-leaf-700 hover:underline">
          Start a new organization
        </Link>
      </p>
    </main>
  );
}

const THEMES: { value: Theme; icon: LucideIcon; label: string }[] = [
  { value: "system", icon: SunMoon, label: "System" },
  { value: "light", icon: Sun, label: "Light" },
  { value: "dark", icon: Moon, label: "Dark" },
];

/** Cycles system → light → dark. `full` is the labelled row used in the mobile drawer. */
function ThemeToggle({ full = false }: { full?: boolean }) {
  const [theme, setTheme] = useTheme();
  const i = THEMES.findIndex((t) => t.value === theme);
  const current = THEMES[i]!;
  const next = THEMES[(i + 1) % THEMES.length]!;
  return (
    <button
      type="button"
      className={
        full
          ? "flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm text-stone-600 hover:bg-white/70 hover:text-stone-900"
          : "flex items-center gap-1.5 rounded-md px-2 py-1 text-stone-500 hover:bg-stone-100 hover:text-stone-800"
      }
      onClick={() => setTheme(next.value)}
      title={`Theme: ${current.label}. Switch to ${next.label.toLowerCase()}.`}
      aria-label={`Theme: ${current.label}. Switch to ${next.label.toLowerCase()}.`}
    >
      <current.icon className={full ? "h-4.5 w-4.5 shrink-0" : "h-4 w-4"} strokeWidth={1.75} aria-hidden />
      <span className={full ? "" : "hidden md:inline"}>{full ? `Theme: ${current.label}` : current.label}</span>
    </button>
  );
}
