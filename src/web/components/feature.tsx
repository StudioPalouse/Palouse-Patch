import type { ReactNode } from "react";
import type { Feature } from "../../shared/features.ts";
import { useMe } from "../lib/org.ts";

/** Shows its children only while the org has this part of Patch on. */
export function IfFeature({ feature, children }: { feature: Feature; children: ReactNode }) {
  return useMe().data?.features[feature] ? <>{children}</> : null;
}
