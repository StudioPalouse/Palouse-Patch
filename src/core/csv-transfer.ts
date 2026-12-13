import { matchVendor } from "../shared/vendor-match.ts";
import { and, asc, eq, sql } from "drizzle-orm";
import { ZodError } from "zod";
import type { DB } from "../db/client.ts";
import { aiProfiles, people, systemOwners, systems, teams, vendors } from "../db/schema.ts";
import { parseCsv, toCsv, unguardCell } from "../shared/csv.ts";
import { CRITICALITIES, label, LABELS, LIFECYCLES, OWNER_ROLES, RISK_TIERS, SYSTEM_KINDS } from "../shared/domain.ts";
import { listInventory, saveAiProfile } from "./ai-inventory.ts";
import { requireAdmin } from "./authz.ts";
import type { Ctx } from "./context.ts";
import { AppError, badRequest } from "./errors.ts";
import { createPerson, listPeople, updatePerson } from "./people.ts";
import { addSystemOwner, createSystem, listSystems, updateSystem } from "./systems.ts";
import { createTeam } from "./teams.ts";
import { createVendor, listVendors, updateVendor } from "./vendors.ts";

/**
 * CSV export and import for systems (and services), people, vendors and the AI
 * inventory. Exports use the same headers that imports read, so a file can be
 * exported, edited in a spreadsheet and imported again.
 *
 * Importing matches each row to an existing record (systems and vendors by
 * name, people by email, AI tools by system name), then adds or updates it
 * through the same core functions the app uses, so validation, permissions and
 * the activity log behave as they do for a single edit. Empty cells leave the
 * stored value alone: an import never erases anything.
 *
 * Every import runs in one transaction. A preview (dry run) does all the work
 * and rolls back, so what it reports is exactly what applying would do. Applying
 * also rolls back if any row has a problem: a file goes in whole or not at all.
 */

export const DATASETS = ["systems", "people", "vendors", "ai-inventory"] as const;
export type Dataset = (typeof DATASETS)[number];
export const MAX_IMPORT_ROWS = 2000;
export const MAX_IMPORT_CHARS = 2_000_000;

type Column = {
  header: string;
  key: string;
  aliases?: string[];
  /** Exported for reference but not read back (computed, or owned by another screen). */
  exportOnly?: boolean;
};

type Cells = Record<string, string>;
type Parsed = Record<string, unknown>;
type Found = { record: unknown; current: Parsed } | null;

type Definition = {
  /** The column that names each row and matches it to a record. */
  nameKey: string;
  columns: Column[];
  exportRows: (ctx: Ctx) => Promise<unknown[][]>;
  /** Turn cells into values, throwing a badRequest for one that can't be read. */
  parse: (cells: Cells) => Parsed;
  find: (ctx: Ctx, parsed: Parsed) => Promise<Found>;
  /** Some rows can only update (the AI inventory needs an existing system). Throw to refuse a new one. */
  save: (ctx: Ctx, found: Found, parsed: Parsed) => Promise<void>;
};

export type ImportRow = {
  /** Line in the file, counting the header as line 1. */
  line: number;
  name: string;
  action: "create" | "update" | "unchanged" | "error";
  /** Headers of the columns this row changes. */
  changes: string[];
  error?: string;
};

export type ImportResult = {
  dataset: Dataset;
  applied: boolean;
  rows: ImportRow[];
  counts: Record<ImportRow["action"], number>;
  /** Headers in the file that Patch doesn't read. */
  ignoredColumns: string[];
};

// ---------------------------------------------------------------------------
// Cell helpers
// ---------------------------------------------------------------------------

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Accept a stored value or its label, ignoring case: "Business owner", "business", "BUSINESS". */
function enumCell<T extends string>(cell: string, values: readonly T[], header: string): T {
  const n = norm(cell);
  const hit = values.find((v) => norm(v) === n || norm(LABELS[v] ?? "") === n);
  if (!hit) throw badRequest(`${header}: "${cell}" isn't one of ${values.map(label).join(", ")}`);
  return hit;
}

function boolCell(cell: string, header: string): boolean {
  const n = norm(cell);
  if (["yes", "y", "true", "1"].includes(n)) return true;
  if (["no", "n", "false", "0"].includes(n)) return false;
  throw badRequest(`${header}: use Yes or No`);
}

function intCell(cell: string, header: string): number {
  const n = Number(cell.replace(/[,\s]/g, ""));
  if (!Number.isInteger(n) || n < 0) throw badRequest(`${header}: use a whole number`);
  return n;
}

const yesNo = (v: boolean) => (v ? "Yes" : "No");
const same = (a: unknown, b: unknown) =>
  typeof a === "string" && typeof b === "string" ? a.trim().toLowerCase() === b.trim().toLowerCase() : (a ?? null) === (b ?? null);

/** Take the parsed value where the file has one, else keep what's stored (undefined lets a new record take its default). */
const keep = (parsed: Parsed, current: Parsed | undefined, key: string): any => (key in parsed ? parsed[key] : (current?.[key] ?? undefined));

// ---------------------------------------------------------------------------
// Owners cell: "Jane Doe <jane@example.com> (Business owner); sam@example.com"
// ---------------------------------------------------------------------------

type OwnerRef = { name: string | null; email: string | null; role: (typeof OWNER_ROLES)[number] };
const ownerKey = (o: { name: string | null; email: string | null; role: string }) => `${(o.email ?? o.name ?? "").toLowerCase()}|${o.role}`;

function parseOwners(cell: string): OwnerRef[] {
  return cell
    .split(/[;\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const m = /^(.*?)\s*(?:<([^>]*)>)?\s*(?:\(([^)]*)\))?$/.exec(entry)!;
      let name = m[1]!.trim() || null;
      let email = m[2]?.trim().toLowerCase() || null;
      if (!email && name?.includes("@")) [email, name] = [name.toLowerCase(), null];
      if (email && !/^[^@\s]+@[^@\s]+$/.test(email)) throw badRequest(`Owners: "${email}" isn't an email address`);
      if (!name && !email) throw badRequest(`Owners: can't read "${entry}"`);
      const role = m[3] ? enumCell(m[3].replace(/\s*owner$/i, ""), OWNER_ROLES, "Owners") : "technical";
      return { name, email, role };
    });
}

const formatOwner = (o: { name: string; email: string | null; role: string }) => `${o.name}${o.email ? ` <${o.email}>` : ""} (${label(o.role)})`;

/** Find a person by email, or by name when there's no email; add them when they're new. */
async function findOrAddPerson(ctx: Ctx, ref: { name: string | null; email: string | null }) {
  const [hit] = await ctx.db
    .select({ id: people.id })
    .from(people)
    .where(
      and(
        eq(people.organizationId, ctx.orgId),
        ref.email ? eq(sql`lower(${people.email})`, ref.email) : eq(sql`lower(${people.name})`, ref.name!.toLowerCase()),
      ),
    )
    .limit(1);
  if (hit) return hit.id;
  const created = await createPerson(ctx, { name: ref.name ?? ref.email!.split("@")[0]!, email: ref.email });
  return created.id;
}

// ---------------------------------------------------------------------------
// Datasets
// ---------------------------------------------------------------------------

const systemsDef: Definition = {
  nameKey: "name",
  columns: [
    { header: "Name", key: "name", aliases: ["system", "service"] },
    { header: "Kind", key: "kind", aliases: ["type"] },
    { header: "Vendor", key: "vendor" },
    { header: "Category", key: "category" },
    { header: "Description", key: "description" },
    { header: "URL", key: "url", aliases: ["website", "link"] },
    { header: "Status page", key: "statusPageUrl", aliases: ["status page url"] },
    { header: "Lifecycle", key: "lifecycle" },
    { header: "Criticality", key: "criticality" },
    { header: "Platform", key: "isPlatform", aliases: ["is platform"] },
    { header: "Owners", key: "owners" },
    { header: "Open status", key: "currentStatus", exportOnly: true },
  ],
  async exportRows(ctx) {
    return (await listSystems(ctx)).map((s) => [
      s.name,
      label(s.kind),
      s.vendor,
      s.category,
      s.description,
      s.url,
      s.statusPageUrl,
      label(s.lifecycle),
      label(s.criticality),
      yesNo(s.isPlatform),
      s.owners.map(formatOwner).join("; "),
      s.currentStatus ? `${label(s.currentStatus.status)}: ${s.currentStatus.message}` : "",
    ]);
  },
  parse(c) {
    const p: Parsed = {};
    for (const k of ["name", "vendor", "category", "description", "url", "statusPageUrl"]) if (c[k]) p[k] = c[k];
    if (c.kind) p.kind = enumCell(c.kind, SYSTEM_KINDS, "Kind");
    if (c.lifecycle) p.lifecycle = enumCell(c.lifecycle, LIFECYCLES, "Lifecycle");
    if (c.criticality) p.criticality = enumCell(c.criticality, CRITICALITIES, "Criticality");
    if (c.isPlatform) p.isPlatform = boolCell(c.isPlatform, "Platform");
    if (c.owners) p.owners = parseOwners(c.owners);
    return p;
  },
  async find(ctx, p) {
    const [row] = await ctx.db
      .select()
      .from(systems)
      .where(and(eq(systems.organizationId, ctx.orgId), eq(sql`lower(${systems.name})`, String(p.name).toLowerCase())));
    if (!row) return null;
    const owners = await ctx.db
      .select({ name: people.name, email: people.email, role: systemOwners.role })
      .from(systemOwners)
      .innerJoin(people, eq(people.id, systemOwners.personId))
      .where(eq(systemOwners.systemId, row.id));
    const have = new Set(owners.flatMap((o) => [ownerKey({ ...o, email: o.email }), ownerKey({ ...o, email: null })]));
    // Owners only add: the column counts as changed when it names someone new.
    const wanted = (p.owners as OwnerRef[] | undefined) ?? [];
    const missing = wanted.filter((o) => !have.has(ownerKey(o)));
    return { record: row, current: { ...row, owners: missing.length ? null : p.owners } };
  },
  async save(ctx, found, p) {
    const cur = found?.current;
    const input = {
      // Matched ignoring case, so keep the stored spelling of the name.
      name: String(cur?.name ?? p.name),
      kind: (p.kind as "system" | "service" | undefined) ?? (cur?.kind as "system" | "service" | undefined),
      // A vendor name finds or adds the vendor; a blank cell keeps the current one.
      vendorId: p.vendor ? null : ((cur?.vendorId as string | null) ?? null),
      vendor: (p.vendor as string | undefined) ?? null,
      statusPageUrl: p.statusPageUrl as string | undefined,
      category: keep(p, cur, "category") as string | null,
      description: keep(p, cur, "description") as string | null,
      url: keep(p, cur, "url") as string | null,
      lifecycle: keep(p, cur, "lifecycle") as (typeof LIFECYCLES)[number] | undefined,
      criticality: keep(p, cur, "criticality") as (typeof CRITICALITIES)[number] | undefined,
      isPlatform: keep(p, cur, "isPlatform") as boolean | undefined,
    };
    const row = found ? await updateSystem(ctx, (cur as { id: string }).id, input) : await createSystem(ctx, input);
    const existing = await ctx.db
      .select({ personId: systemOwners.personId, role: systemOwners.role })
      .from(systemOwners)
      .where(eq(systemOwners.systemId, row.id));
    for (const o of (p.owners as OwnerRef[] | undefined) ?? []) {
      const personId = await findOrAddPerson(ctx, o);
      if (existing.some((e) => e.personId === personId && e.role === o.role)) continue;
      await addSystemOwner(ctx, row.id, { personId, role: o.role });
      existing.push({ personId, role: o.role });
    }
  },
};

const peopleDef: Definition = {
  nameKey: "name",
  columns: [
    { header: "Name", key: "name", aliases: ["full name", "person"] },
    { header: "Email", key: "email", aliases: ["email address", "work email"] },
    { header: "Title", key: "title", aliases: ["job title", "role"] },
    { header: "Team", key: "team", aliases: ["department"] },
    { header: "Patch access", key: "access", exportOnly: true },
  ],
  async exportRows(ctx) {
    const access = { member: "Member", invited: "Invited", none: "Not invited" } as const;
    return (await listPeople(ctx)).map((p) => [p.name, p.email, p.title, p.teamName, access[p.access]]);
  },
  parse(c) {
    const p: Parsed = {};
    for (const k of ["name", "title", "team"]) if (c[k]) p[k] = c[k];
    if (c.email) p.email = c.email.toLowerCase();
    return p;
  },
  async find(ctx, p) {
    const rows = await ctx.db
      .select({ person: people, team: teams.name })
      .from(people)
      .leftJoin(teams, eq(teams.id, people.teamId))
      .where(
        and(
          eq(people.organizationId, ctx.orgId),
          p.email ? eq(sql`lower(${people.email})`, p.email as string) : eq(sql`lower(${people.name})`, String(p.name).toLowerCase()),
        ),
      )
      .limit(2);
    // Without an email, only a name that matches one person counts as a match.
    if (rows.length !== 1) return null;
    const { person, team } = rows[0]!;
    return { record: person, current: { ...person, team } };
  },
  async save(ctx, found, p) {
    const cur = found?.current;
    let teamId = (cur?.teamId as string | null) ?? null;
    if (p.team) {
      const [team] = await ctx.db
        .select({ id: teams.id })
        .from(teams)
        .where(and(eq(teams.organizationId, ctx.orgId), eq(sql`lower(${teams.name})`, String(p.team).toLowerCase())));
      teamId = team?.id ?? (await createTeam(ctx, { name: String(p.team) })).id;
    }
    const input = { name: String(p.name), email: keep(p, cur, "email") as string | null, title: keep(p, cur, "title") as string | null, teamId };
    if (found) await updatePerson(ctx, (cur as { id: string }).id, input);
    else await createPerson(ctx, input);
  },
};

const vendorFields = ["website", "statusPageUrl", "securityUrl", "contactName", "contactEmail", "contactPhone", "notes"] as const;

const vendorsDef: Definition = {
  nameKey: "name",
  columns: [
    { header: "Name", key: "name", aliases: ["vendor"] },
    { header: "Website", key: "website", aliases: ["url"] },
    { header: "Status page", key: "statusPageUrl", aliases: ["status page url"] },
    { header: "Security advisories", key: "securityUrl", aliases: ["security url", "trust center"] },
    { header: "Contact name", key: "contactName", aliases: ["contact", "account manager"] },
    { header: "Contact email", key: "contactEmail" },
    { header: "Contact phone", key: "contactPhone", aliases: ["phone"] },
    { header: "Notes", key: "notes" },
    { header: "Systems and services", key: "systemCount", exportOnly: true },
  ],
  async exportRows(ctx) {
    return (await listVendors(ctx)).map((v) => [
      v.name,
      v.website,
      v.statusPageUrl,
      v.securityUrl,
      v.contactName,
      v.contactEmail,
      v.contactPhone,
      v.notes,
      v.systemCount,
    ]);
  },
  parse(c) {
    const p: Parsed = {};
    for (const k of ["name", ...vendorFields]) if (c[k]) p[k] = c[k];
    if (p.contactEmail) p.contactEmail = String(p.contactEmail).toLowerCase();
    return p;
  },
  async find(ctx, p) {
    const all = await ctx.db.select().from(vendors).where(eq(vendors.organizationId, ctx.orgId));
    const row = matchVendor(String(p.name), all).exact;
    return row ? { record: row, current: row } : null;
  },
  async save(ctx, found, p) {
    const cur = found?.current;
    const input = { name: String(cur?.name ?? p.name), ...Object.fromEntries(vendorFields.map((k) => [k, keep(p, cur, k)])) };
    if (found) await updateVendor(ctx, (cur as { id: string }).id, input);
    else await createVendor(ctx, input);
  },
};

const aiDef: Definition = {
  nameKey: "system",
  columns: [
    { header: "System", key: "system", aliases: ["name", "tool"] },
    { header: "Vendor", key: "vendor", exportOnly: true },
    { header: "Risk tier", key: "riskTier", aliases: ["risk"] },
    { header: "Review due", key: "reviewDueAt", aliases: ["next review", "review date"] },
    { header: "Expected users", key: "targetUsers", aliases: ["target users"] },
    { header: "Conditions", key: "conditions", aliases: ["conditions of use"] },
    { header: "Notes", key: "notes" },
    { header: "Active users", key: "activeUsers", exportOnly: true },
    { header: "Licensed seats", key: "licensedSeats", exportOnly: true },
    { header: "Usage recorded on", key: "recordedOn", exportOnly: true },
    { header: "Adoption", key: "adoption", exportOnly: true },
  ],
  async exportRows(ctx) {
    const [{ tools }, profiles] = await Promise.all([
      listInventory(ctx),
      ctx.db.select().from(aiProfiles).where(eq(aiProfiles.organizationId, ctx.orgId)),
    ]);
    return tools.map((t) => {
      const profile = profiles.find((p) => p.systemId === t.systemId);
      return [
        t.name,
        t.vendor,
        label(t.riskTier),
        t.reviewDueAt,
        profile?.targetUsers,
        profile?.conditions,
        profile?.notes,
        t.latestUsage?.activeUsers,
        t.latestUsage?.licensedSeats,
        t.latestUsage?.recordedOn,
        t.adoptionRate === null ? "" : `${Math.round(t.adoptionRate * 100)}%`,
      ];
    });
  },
  parse(c) {
    const p: Parsed = { system: c.system };
    if (c.riskTier) p.riskTier = enumCell(c.riskTier, RISK_TIERS, "Risk tier");
    if (c.reviewDueAt) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(c.reviewDueAt)) throw badRequest("Review due: use a date like 2027-03-31");
      p.reviewDueAt = c.reviewDueAt;
    }
    if (c.targetUsers) p.targetUsers = intCell(c.targetUsers, "Expected users");
    if (c.conditions) p.conditions = c.conditions;
    if (c.notes) p.notes = c.notes;
    return p;
  },
  async find(ctx, p) {
    const [system] = await ctx.db
      .select({ id: systems.id })
      .from(systems)
      .where(and(eq(systems.organizationId, ctx.orgId), eq(sql`lower(${systems.name})`, String(p.system).toLowerCase())));
    if (!system) throw badRequest(`There's no system called "${p.system}". Add it to Systems first.`);
    const [profile] = await ctx.db.select().from(aiProfiles).where(eq(aiProfiles.systemId, system.id));
    // A system not yet in the inventory is a new row; remember its id for save.
    return profile ? { record: profile, current: profile } : { record: null, current: { systemId: system.id } };
  },
  async save(ctx, found, p) {
    const cur = found!.record ? found!.current : undefined;
    await saveAiProfile(ctx, found!.current.systemId as string, {
      riskTier: (keep(p, cur, "riskTier") as (typeof RISK_TIERS)[number] | null) ?? undefined,
      reviewDueAt: keep(p, cur, "reviewDueAt") as string | null,
      targetUsers: keep(p, cur, "targetUsers") as number | null,
      conditions: keep(p, cur, "conditions") as string | null,
      notes: keep(p, cur, "notes") as string | null,
    });
  },
};

const DEFINITIONS: Record<Dataset, Definition> = { systems: systemsDef, people: peopleDef, vendors: vendorsDef, "ai-inventory": aiDef };

export const isDataset = (v: string): v is Dataset => (DATASETS as readonly string[]).includes(v);

/** The import columns for a dataset, for the template and the help text. */
export const importColumns = (dataset: Dataset) => DEFINITIONS[dataset].columns.filter((c) => !c.exportOnly).map((c) => c.header);

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export async function exportCsv(ctx: Ctx, dataset: Dataset): Promise<string> {
  const def = DEFINITIONS[dataset];
  return toCsv(
    def.columns.map((c) => c.header),
    await def.exportRows(ctx),
  );
}

/** A file with just the headers an import reads. */
export const templateCsv = (dataset: Dataset) => toCsv(importColumns(dataset), []);

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

class Rollback extends Error {}

function rowError(e: unknown, def: Definition): string {
  if (e instanceof ZodError) {
    return e.issues
      .map((i) => {
        const key = String(i.path[0] ?? "");
        const header = def.columns.find((c) => c.key === key)?.header ?? key;
        return header ? `${header}: ${i.message}` : i.message;
      })
      .join("; ");
  }
  if (e instanceof AppError) return e.message;
  throw e;
}

export async function importCsv(ctx: Ctx, dataset: Dataset, text: string, opts: { dryRun: boolean }): Promise<ImportResult> {
  requireAdmin(ctx, "Only admins can import");
  const def = DEFINITIONS[dataset];
  if (text.length > MAX_IMPORT_CHARS) throw badRequest("That file is too large. Split it into files under 2 MB.");
  const [header, ...lines] = parseCsv(text);
  if (!header) throw badRequest("The file is empty");
  if (lines.length > MAX_IMPORT_ROWS) throw badRequest(`That file has ${lines.length} rows. Import up to ${MAX_IMPORT_ROWS} at a time.`);

  // Match headers by name, ignoring case, spaces and punctuation.
  const byName = new Map<string, Column>();
  for (const col of def.columns) for (const n of [col.header, col.key, ...(col.aliases ?? [])]) byName.set(norm(n), col);
  const positions: [number, Column][] = [];
  const ignoredColumns: string[] = [];
  const seen = new Set<string>();
  header.forEach((h, i) => {
    const col = byName.get(norm(h));
    if (col && !col.exportOnly && !seen.has(col.key)) {
      positions.push([i, col]);
      seen.add(col.key);
    } else if (h.trim()) ignoredColumns.push(h.trim());
  });
  const nameHeader = def.columns.find((c) => c.key === def.nameKey)!.header;
  if (!seen.has(def.nameKey)) throw badRequest(`The file needs a "${nameHeader}" column. Download the template to see the columns Patch reads.`);

  const rows: ImportRow[] = [];
  const run = async (tx: Ctx["db"]) => {
    const txCtx: Ctx = { ...ctx, db: tx };
    for (const [index, cellsInRow] of lines.entries()) {
      const cells: Cells = {};
      for (const [i, col] of positions) {
        const v = unguardCell((cellsInRow[i] ?? "").trim());
        if (v) cells[col.key] = v;
      }
      const name = cells[def.nameKey] ?? "";
      const result: ImportRow = { line: index + 2, name, action: "unchanged", changes: [] };
      rows.push(result);
      try {
        if (!name) throw badRequest(`${nameHeader} is required`);
        const parsed = def.parse(cells);
        const found = await def.find(txCtx, parsed);
        const isNew = !found || (dataset === "ai-inventory" && !found.record);
        result.changes = positions
          .filter(([, col]) => col.key in parsed && (isNew || !same(parsed[col.key], found!.current[col.key])))
          .map(([, col]) => col.header);
        if (isNew) result.action = "create";
        else if (result.changes.length) result.action = "update";
        else continue;
        await def.save(txCtx, found, parsed);
      } catch (e) {
        result.action = "error";
        result.error = rowError(e, def);
      }
    }
  };

  const failed = () => rows.some((r) => r.action === "error");
  try {
    await ctx.db.transaction(async (tx) => {
      await run(tx as unknown as DB);
      if (opts.dryRun || failed()) throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }

  const counts = { create: 0, update: 0, unchanged: 0, error: 0 };
  for (const r of rows) counts[r.action]++;
  return { dataset, applied: !opts.dryRun && !failed(), rows, counts, ignoredColumns };
}
