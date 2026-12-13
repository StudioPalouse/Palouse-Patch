/**
 * Parts of Patch an org can switch off under Settings, Features. Systems,
 * People and Teams are always on. Switching a part off hides it everywhere
 * (navigation, search, the Overview, MCP) and its API answers 404; its data
 * stays, so switching it back on brings everything back.
 */
export const FEATURES = [
  { key: "services", label: "Services", description: "Outside providers like payroll or banking, tracked alongside systems." },
  { key: "vendors", label: "Vendors", description: "Vendor records with an account contact and status page. Off, systems keep a plain vendor name." },
  { key: "use_cases", label: "Use cases", description: "What the business uses each system for." },
  { key: "artifacts", label: "Artifacts", description: "Flows, apps, forms and agents built on your platforms." },
  { key: "incidents", label: "Security incidents", description: "Incidents with per-system impact and the vendor's response." },
  { key: "ai", label: "AI governance", description: "AI tool requests, the AI council's reviews, and the AI inventory." },
] as const;

export type Feature = (typeof FEATURES)[number]["key"];
export type Features = Record<Feature, boolean>;
export const FEATURE_KEYS = FEATURES.map((f) => f.key) as Feature[];
export const isFeature = (v: unknown): v is Feature => FEATURE_KEYS.includes(v as Feature);
