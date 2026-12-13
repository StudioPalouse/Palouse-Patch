import { and, asc, eq } from "drizzle-orm";
import { artifacts, people, securityIncidents, systems, useCases, vendors } from "../db/schema.ts";
import type { Ctx } from "./context.ts";
import { textSearch } from "./util.ts";
import { visibleIn } from "./review.ts";
import { getFeatures } from "./features.ts";

export type SearchHit = {
  type: "system" | "use_case" | "artifact" | "person" | "vendor" | "incident";
  id: string;
  title: string;
  subtitle: string | null;
};

/**
 * Simple cross-entity search. Uses ILIKE today; swap for Postgres full text
 * (and pgvector for semantic search) once catalogs get large.
 */
export async function search(ctx: Ctx, q: string, limit = 10): Promise<SearchHit[]> {
  if (!q.trim()) return [];
  const on = await getFeatures(ctx);
  const [s, u, a, p, v, i] = await Promise.all([
    ctx.db
      .select({ id: systems.id, title: systems.name, subtitle: systems.vendor })
      .from(systems)
      .where(
        and(
          eq(systems.organizationId, ctx.orgId),
          on.services ? undefined : eq(systems.kind, "system"),
          textSearch(q, systems.name, systems.vendor, systems.category, systems.description),
        ),
      )
      .orderBy(asc(systems.name))
      .limit(limit),
    ctx.db
      .select({ id: useCases.id, title: useCases.title, subtitle: useCases.status })
      .from(useCases)
      .where(and(eq(useCases.organizationId, ctx.orgId), visibleIn(ctx, useCases), textSearch(q, useCases.title, useCases.description, useCases.businessValue)))
      .orderBy(asc(useCases.title))
      .limit(limit),
    ctx.db
      .select({ id: artifacts.id, title: artifacts.name, subtitle: systems.name })
      .from(artifacts)
      .innerJoin(systems, eq(systems.id, artifacts.systemId))
      .where(and(eq(artifacts.organizationId, ctx.orgId), visibleIn(ctx, artifacts), textSearch(q, artifacts.name, artifacts.description, artifacts.externalId)))
      .orderBy(asc(artifacts.name))
      .limit(limit),
    ctx.db
      .select({ id: people.id, title: people.name, subtitle: people.email })
      .from(people)
      .where(and(eq(people.organizationId, ctx.orgId), textSearch(q, people.name, people.email, people.title)))
      .orderBy(asc(people.name))
      .limit(limit),
    ctx.db
      .select({ id: vendors.id, title: vendors.name, subtitle: vendors.contactName })
      .from(vendors)
      .where(and(eq(vendors.organizationId, ctx.orgId), textSearch(q, vendors.name, vendors.contactName)))
      .orderBy(asc(vendors.name))
      .limit(limit),
    ctx.db
      .select({ id: securityIncidents.id, title: securityIncidents.title, subtitle: securityIncidents.status })
      .from(securityIncidents)
      .where(and(eq(securityIncidents.organizationId, ctx.orgId), textSearch(q, securityIncidents.title, securityIncidents.references)))
      .orderBy(asc(securityIncidents.title))
      .limit(limit),
  ]);
  return [
    ...s.map((r) => ({ type: "system" as const, ...r })),
    ...(on.use_cases ? u.map((r) => ({ type: "use_case" as const, ...r })) : []),
    ...(on.artifacts ? a.map((r) => ({ type: "artifact" as const, ...r })) : []),
    ...p.map((r) => ({ type: "person" as const, ...r })),
    ...(on.vendors ? v.map((r) => ({ type: "vendor" as const, ...r })) : []),
    ...(on.incidents ? i.map((r) => ({ type: "incident" as const, ...r })) : []),
  ];
}
