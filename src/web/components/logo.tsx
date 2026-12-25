import { useState } from "react";
import { apiHref } from "../lib/api.ts";

const TONES = ["bg-leaf-100 text-leaf-800", "bg-amber-100 text-amber-800", "bg-stone-200 text-stone-700", "bg-soil-100 text-stone-800"];
const tone = (name: string) => TONES[[...name].reduce((h, c) => h + c.charCodeAt(0), 0) % TONES.length];

const SIZES = {
  sm: "h-5 w-5 text-[10px] rounded-sm",
  md: "h-9 w-9 text-sm rounded-md",
  lg: "h-12 w-12 text-lg rounded-lg",
} as const;
type Size = keyof typeof SIZES;

/** The first letter on a tinted square: what shows until (or instead of) a logo. */
export function Initial({ name, size = "md" }: { name: string; size?: Size }) {
  return (
    <span className={`flex shrink-0 items-center justify-center font-semibold ${SIZES[size]} ${tone(name)}`} aria-hidden>
      {name.trim()[0]?.toUpperCase()}
    </span>
  );
}

function LogoImage({ src, name, size }: { src: string | null; name: string; size: Size }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src) return <Initial name={name} size={size} />;
  return (
    // Always a light tile, even in dark mode: many marks are dark on transparent (GitHub, Notion).
    <span
      className={`flex shrink-0 items-center justify-center overflow-hidden border border-stone-200 p-0.5 ${SIZES[size]}`}
      style={{ backgroundColor: "#ffffff" }}
      aria-hidden
    >
      <img src={src} alt="" loading="lazy" decoding="async" className="h-full w-full object-contain" onError={() => setFailed(src)} />
    </span>
  );
}

/** A saved system's or service's logo (uploaded, or its site's icon), else its initial. Decorative: the name is always beside it. */
export function SystemLogo({ system, size = "md" }: { system: { id: string; name: string; updatedAt?: string }; size?: Size }) {
  const v = system.updatedAt ? `?v=${encodeURIComponent(system.updatedAt)}` : "";
  return <LogoImage src={apiHref(`/systems/${system.id}/logo${v}`)} name={system.name} size={size} />;
}

/** The icon for a link that isn't saved yet (catalog tiles, apps found in Entra ID). */
export function UrlLogo({ url, name, size = "md" }: { url: string | null; name: string; size?: Size }) {
  return <LogoImage src={url ? apiHref(`/icons?url=${encodeURIComponent(url)}`) : null} name={name} size={size} />;
}
