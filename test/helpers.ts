import { db } from "../src/db/client.ts";
import { member, organization, user } from "../src/db/schema.ts";
import type { Ctx, OrgRole } from "../src/core/context.ts";

let n = 0;

/** Create a user who belongs to a fresh org, and return a core context for them. */
export async function makeOrg(role: OrgRole = "owner"): Promise<Ctx> {
  n++;
  const suffix = `${Date.now()}-${n}`;
  const [u] = await db
    .insert(user)
    .values({ id: `user-${suffix}`, name: `User ${n}`, email: `user-${suffix}@example.com` })
    .returning();
  const [o] = await db
    .insert(organization)
    // The slug is the id, so tests can build org URLs from ctx.orgId.
    .values({ id: `org-${suffix}`, name: `Org ${n}`, slug: `org-${suffix}` })
    .returning();
  await db.insert(member).values({ id: `mem-${suffix}`, organizationId: o!.id, userId: u!.id, role });
  return { db, orgId: o!.id, role, actor: { type: "user", userId: u!.id, label: u!.name } };
}

let m = 0;
/** Another user in the same org, linked to a People record as joining does. */
export async function joinOrg(admin: Ctx, role: OrgRole = "member"): Promise<Ctx> {
  const { linkMemberToPerson } = await import("../src/core/people.ts");
  const id = `joined-${Date.now()}-${++m}`;
  const [u] = await db.insert(user).values({ id, name: `Joined ${m}`, email: `${id}@example.com` }).returning();
  await db.insert(member).values({ id: `mem-${id}`, organizationId: admin.orgId, userId: id, role });
  await linkMemberToPerson(db, admin.orgId, u!);
  return { db, orgId: admin.orgId, role, actor: { type: "user", userId: id, label: u!.name } };
}

/** Name `who` as a technical owner of a system (done by an admin). */
export async function makeSystemOwner(admin: Ctx, systemId: string, who: Ctx) {
  const { people } = await import("../src/db/schema.ts");
  const { addSystemOwner } = await import("../src/core/systems.ts");
  const { and, eq } = await import("drizzle-orm");
  const [person] = await db.select().from(people).where(and(eq(people.organizationId, admin.orgId), eq(people.userId, who.actor.userId)));
  await addSystemOwner(admin, systemId, { personId: person!.id, role: "technical" });
}
