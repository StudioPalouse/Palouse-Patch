import { Check } from "lucide-react";
import { useMemo, useState } from "react";
import type { CatalogSystem } from "../lib/api.ts";
import { Loading, SearchInput } from "./ui.tsx";
import { useCatalog } from "./vendor-picker.tsx";

const TONES = ["bg-leaf-100 text-leaf-800", "bg-amber-100 text-amber-800", "bg-stone-200 text-stone-700", "bg-soil-100 text-stone-800"];
const tone = (name: string) => TONES[[...name].reduce((h, c) => h + c.charCodeAt(0), 0) % TONES.length];

/**
 * Popular systems to tick, by search or category. Systems already in Patch
 * are shown but can't be picked. `selected` holds catalog names.
 */
export function CatalogPicker({ selected, onChange }: { selected: Set<string>; onChange: (next: Set<string>) => void }) {
  const catalog = useCatalog();
  const [q, setQ] = useState("");
  const [category, setCategory] = useState<string | null>(null);

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of catalog.data?.systems ?? []) m.set(s.category, (m.get(s.category) ?? 0) + 1);
    return m;
  }, [catalog.data]);

  if (catalog.isPending) return <Loading />;
  const all = catalog.data?.systems ?? [];
  const words = q.trim().toLowerCase();
  const shown = all.filter(
    (s) => (!category || s.category === category) && (!words || `${s.name} ${s.vendor} ${s.category}`.toLowerCase().includes(words)),
  );
  const toggle = (s: CatalogSystem) => {
    const next = new Set(selected);
    if (next.has(s.name)) next.delete(s.name);
    else next.add(s.name);
    onChange(next);
  };

  return (
    <div className="space-y-4">
      <SearchInput value={q} onChange={setQ} placeholder={`Search ${all.length} popular systems…`} />
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Categories">
        {[null, ...(catalog.data?.categories ?? [])].map((c) => (
          <button
            key={c ?? "all"}
            type="button"
            aria-pressed={category === c}
            onClick={() => setCategory(c)}
            className={`rounded-full border px-2.5 py-1 text-xs font-medium ${category === c ? "border-leaf-600 bg-leaf-50 text-leaf-800" : "border-stone-200 bg-white text-stone-600 hover:border-stone-300"}`}
          >
            {c ?? "All"} <span className="text-stone-400 tabular-nums">{c ? counts.get(c) : all.length}</span>
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <p className="py-6 text-center text-sm text-stone-500">Nothing in the catalog matches. You can still add it by hand.</p>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((s) => {
            const on = selected.has(s.name);
            return (
              <li key={s.name}>
                <label
                  className={`flex h-full items-center gap-3 rounded-lg border bg-white p-3 ${s.inPatch ? "cursor-default opacity-60" : "cursor-pointer hover:border-stone-300"} ${on ? "border-leaf-600 ring-1 ring-leaf-600" : "border-stone-200"}`}
                >
                  <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-sm font-semibold ${tone(s.name)}`} aria-hidden>
                    {s.name[0]}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-stone-900">{s.name}</span>
                    <span className="block truncate text-xs text-stone-500">{s.inPatch ? "Already in Patch" : `${s.vendor} · ${s.category}`}</span>
                  </span>
                  <input type="checkbox" className="peer sr-only" checked={on} disabled={s.inPatch} onChange={() => toggle(s)} />
                  <span
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border peer-focus-visible:ring-2 peer-focus-visible:ring-leaf-300 ${on ? "border-leaf-600 bg-accent text-on-accent" : "border-control-border bg-white"}`}
                    aria-hidden
                  >
                    {(on || s.inPatch) && <Check className="h-3.5 w-3.5" strokeWidth={2.5} />}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** What to send to POST /systems/bulk for the picked names. */
export function pickedSystems(all: CatalogSystem[] | undefined, selected: Set<string>) {
  return (all ?? []).filter((s) => selected.has(s.name)).map(({ name, vendor, category, url }) => ({ name, vendor, category, url }));
}
