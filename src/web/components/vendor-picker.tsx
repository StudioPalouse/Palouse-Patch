import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { useId, useMemo, useState, type ComponentProps, type KeyboardEvent } from "react";
import { matchVendor } from "../../shared/vendor-match.ts";
import { api, type Catalog, type CatalogVendor } from "../lib/api.ts";
import { Button, Input } from "./ui.tsx";

export const useCatalog = () => useQuery({ queryKey: ["catalog"], queryFn: () => api.get<Catalog>("/catalog"), staleTime: 5 * 60_000 });

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * The vendor field: suggests the org's own vendors first, then popular ones
 * (for admins, who can add vendors), and flags a likely typo of a vendor
 * that's already known ("Microsft") before it becomes a new vendor.
 */
export function VendorPicker({
  value,
  onChange,
  canCreate,
  ...inputProps
}: { value: string; onChange: (name: string) => void; canCreate: boolean } & Omit<ComponentProps<"input">, "value" | "onChange">) {
  const catalog = useCatalog();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const all = useMemo(() => (catalog.data?.vendors ?? []).filter((v) => v.own || canCreate), [catalog.data, canCreate]);

  const q = value.trim().toLowerCase();
  const matches = (v: CatalogVendor) => !q || v.name.toLowerCase().includes(q);
  // Names starting with what's typed come first, then a word starting with it, then the rest.
  const rank = (v: CatalogVendor) => {
    const n = v.name.toLowerCase();
    return n.startsWith(q) ? 0 : n.split(/[\s.-]+/).some((w) => w.startsWith(q)) ? 1 : 2;
  };
  const ranked = (items: CatalogVendor[]) => (q ? [...items].sort((a, b) => rank(a) - rank(b)) : items);
  const own = ranked(all.filter((v) => v.own && matches(v))).slice(0, 8);
  const popular = ranked(all.filter((v) => !v.own && matches(v))).slice(0, q ? 8 : 6);
  const options = [...own, ...popular];
  const showList = open && options.length > 0 && !(options.length === 1 && options[0]!.name === value);

  const { exact, similar } = useMemo(() => (value.trim() ? matchVendor(value, all) : { exact: undefined, similar: [] }), [value, all]);
  const typo = !exact && similar.length > 0;

  const pick = (name: string) => {
    onChange(name);
    setOpen(false);
    setActive(-1);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
      if (!options.length) return;
      setActive((i) => (e.key === "ArrowDown" ? Math.min(i + 1, options.length - 1) : Math.max(i - 1, -1)));
    } else if (e.key === "Enter" && showList && active >= 0) {
      e.preventDefault();
      pick(options[active]!.name);
    } else if (e.key === "Escape" && showList) {
      e.stopPropagation();
      setOpen(false);
    }
  };

  const group = (title: string, items: CatalogVendor[], offset: number) =>
    items.length > 0 && (
      <li role="presentation">
        <div className="px-3 pt-2 pb-1 text-xs font-semibold tracking-wide text-stone-500 uppercase">{title}</div>
        <ul role="group" aria-label={title}>
          {items.map((v, i) => (
            <li
              key={v.name}
              id={`${listId}-${offset + i}`}
              role="option"
              aria-selected={active === offset + i}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(v.name);
              }}
              className={`flex cursor-pointer items-baseline justify-between gap-3 px-3 py-1.5 text-sm ${active === offset + i ? "bg-leaf-50" : "hover:bg-leaf-50"}`}
            >
              <span className="truncate text-stone-800">{v.name}</span>
              {v.own && <span className="shrink-0 text-xs text-stone-500">{plural(v.systemCount, "system")}</span>}
            </li>
          ))}
        </ul>
      </li>
    );

  return (
    <span className="relative block">
      <Input
        {...inputProps}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={showList}
        aria-controls={listId}
        aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
        autoComplete="off"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      {showList && (
        <ul id={listId} role="listbox" aria-label="Vendors" className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-md border border-stone-200 bg-white pb-1 shadow-lg">
          {group("Your vendors", own, 0)}
          {group("Popular vendors", popular, own.length)}
        </ul>
      )}
      {typo && (
        <span role="status" className="mt-2 block rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <span className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span>
              Did you mean <strong>{similar[0]!.name}</strong>?
              {similar[0]!.own && similar[0]!.systemCount > 0 && ` It's already used by ${plural(similar[0]!.systemCount, "system")}.`}{" "}
              {canCreate ? `Otherwise "${value.trim()}" is added as a new vendor.` : ""}
            </span>
          </span>
          <span className="mt-2 flex flex-wrap gap-2">
            {similar.map((s) => (
              <Button key={s.name} type="button" variant="secondary" onClick={() => pick(s.name)}>
                Use {s.name}
              </Button>
            ))}
          </span>
        </span>
      )}
    </span>
  );
}
