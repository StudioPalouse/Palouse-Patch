import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Badge, Button, Card, ErrorBanner, Field, Input, Reveal, Select } from "../components/ui.tsx";
import { api, apiHref } from "../lib/api.ts";
import { OtherWaysCard } from "../components/identity-import.tsx";
import { useMe } from "./ai.tsx";

type Dataset = "systems" | "people" | "vendors" | "ai-inventory";

type ImportRow = { line: number; name: string; action: "create" | "update" | "unchanged" | "error"; changes: string[]; error?: string };
type ImportResult = {
  dataset: Dataset;
  applied: boolean;
  rows: ImportRow[];
  counts: Record<ImportRow["action"], number>;
  ignoredColumns: string[];
};

const DATASETS: { id: Dataset; title: string; about: string; columns: string; matches: string }[] = [
  {
    id: "systems",
    title: "Systems and services",
    about: "Everything in the catalog, with vendor, lifecycle, criticality and owners.",
    columns: "Name, Kind, Vendor, Category, Description, URL, Status page, Lifecycle, Criticality, Platform, Owners",
    matches:
      "Rows match by name. A new vendor name adds the vendor. Owners look like “Jane Doe <jane@example.com> (Business owner)”, separated by semicolons; without a role they're added as technical owners, and owners are only ever added.",
  },
  {
    id: "people",
    title: "People",
    about: "The directory: names, emails, titles and teams.",
    columns: "Name, Email, Title, Team",
    matches: "Rows match by email, or by name when there's no email. A new team name adds the team.",
  },
  {
    id: "vendors",
    title: "Vendors",
    about: "Vendor contacts, status pages and security advisory links.",
    columns: "Name, Website, Status page, Security advisories, Contact name, Contact email, Contact phone, Notes",
    matches: "Rows match by name.",
  },
  {
    id: "ai-inventory",
    title: "AI inventory",
    about: "AI tools with their risk tier, review date, conditions and latest usage.",
    columns: "System, Risk tier, Review due, Expected users, Conditions, Notes",
    matches: "Rows match a system by name; a system not in the inventory yet is added to it. Add the system itself first.",
  },
];

const ACTION_TEXT: Record<ImportRow["action"], string> = { create: "New", update: "Update", unchanged: "No change", error: "Problem" };
const ACTION_TONE: Record<ImportRow["action"], string> = { create: "approved", update: "pending", unchanged: "draft", error: "rejected" };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The datasets for parts of Patch this org has on. */
function useDatasets() {
  const features = useMe().data?.features;
  return DATASETS.filter((d) => (d.id === "vendors" ? features?.vendors !== false : d.id === "ai-inventory" ? features?.ai !== false : true));
}

/** Settings, Import and export. */
export function ImportExportSection() {
  const isAdmin = !!useMe().data?.isAdmin;
  const datasets = useDatasets();
  return (
    <>
      <p className="mb-4 text-sm text-stone-600">Move your catalog in and out of Patch as CSV files, which open in Excel, Numbers and Google Sheets.</p>
      <div className="space-y-6">
        {isAdmin && <OtherWaysCard />}
        <Card title="Export">
          <ul className="divide-y divide-stone-100">
            {datasets.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <div>
                  <div className="text-sm font-medium text-stone-900">{d.title}</div>
                  <div className="text-sm text-stone-600">{d.about}</div>
                </div>
                <a
                  href={apiHref(`/export/${d.id}.csv`)}
                  download
                  className="inline-flex items-center gap-1.5 rounded-md border border-control-border bg-white px-3.5 py-2 text-sm font-medium text-stone-700 transition hover:bg-stone-50"
                >
                  <Download className="h-4 w-4" strokeWidth={1.75} aria-hidden />
                  Download CSV
                </a>
              </li>
            ))}
          </ul>
        </Card>
        <Card title="Import">
          {isAdmin ? (
            <ImportPanel />
          ) : (
            <p className="text-sm text-stone-600">Admins can import CSV files to add and update records in bulk. Ask one if you have a list to bring in.</p>
          )}
        </Card>
      </div>
    </>
  );
}

function ImportPanel() {
  return (
    <div className="space-y-4">
      <p className="text-sm text-stone-600">
        Add and update records in bulk. Patch shows you what each row will do before anything changes. Empty cells leave what's in Patch alone, so an
        import never erases anything, and if any row has a problem nothing is imported.
      </p>
      <Reveal label="Import a CSV file">{(close) => <ImportForm close={close} />}</Reveal>
    </div>
  );
}

function ImportForm({ close }: { close: () => void }) {
  const qc = useQueryClient();
  const [dataset, setDataset] = useState<Dataset>("systems");
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const datasets = useDatasets();
  const info = DATASETS.find((d) => d.id === dataset)!;

  const run = useMutation({
    mutationFn: (apply: boolean) => api.post<ImportResult>(`/import/${dataset}`, { csv: file!.text, apply }),
    onSuccess: (r) => {
      setResult(r);
      if (r.applied) qc.invalidateQueries();
    },
  });

  const reset = () => {
    setResult(null);
    run.reset();
  };

  const preview = (e: FormEvent) => {
    e.preventDefault();
    if (file) run.mutate(false);
  };

  if (result?.applied) {
    return (
      <div className="space-y-3 rounded-md border border-leaf-200 bg-leaf-50 p-4" role="status">
        <p className="text-sm font-medium text-leaf-900">
          Imported {info.title.toLowerCase()} from {file?.name}: {plural(result.counts.create, "new record")}, {plural(result.counts.update, "update")}.
        </p>
        <p className="text-sm text-leaf-800">Each change is in Activity under your name.</p>
        <Button
          variant="secondary"
          onClick={() => {
            reset();
            setFile(null);
            close();
          }}
        >
          Done
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={preview} className="space-y-5 rounded-md border border-stone-200 p-4">
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="What's in the file">
          <Select
            value={dataset}
            onChange={(e) => {
              setDataset(e.target.value as Dataset);
              reset();
            }}
          >
            {datasets.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="CSV file">
          <Input
            type="file"
            accept=".csv,text/csv"
            required
            onChange={async (e) => {
              const f = e.target.files?.[0];
              reset();
              setFile(f ? { name: f.name, text: await f.text() } : null);
            }}
          />
        </Field>
      </div>
      <div className="space-y-1 text-sm text-stone-600">
        <p>
          <span className="font-medium text-stone-800">Columns Patch reads:</span> {info.columns}. Only the first is required, and column order doesn't matter.{" "}
          <a href={apiHref(`/export/${dataset}-template.csv`)} download className="text-leaf-700 underline-offset-2 hover:underline">
            Download a template
          </a>
          , or export what's there now and edit it.
        </p>
        <p>{info.matches}</p>
      </div>

      <ErrorBanner error={run.error} />
      {result && <ImportPreview result={result} />}

      <div className="flex flex-wrap gap-2">
        {result && result.counts.error === 0 && result.counts.create + result.counts.update > 0 ? (
          <Button type="button" disabled={run.isPending} onClick={() => run.mutate(true)}>
            {run.isPending ? "Importing…" : `Import ${plural(result.counts.create + result.counts.update, "row")}`}
          </Button>
        ) : (
          <Button type="submit" disabled={!file || run.isPending}>
            {run.isPending ? "Checking…" : result ? "Check again" : "Preview import"}
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            reset();
            setFile(null);
            close();
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

function ImportPreview({ result }: { result: ImportResult }) {
  const { counts } = result;
  // Problems first, then what will change; unchanged rows are summarised, not listed.
  const order = { error: 0, create: 1, update: 2, unchanged: 3 } as const;
  const listed = result.rows.filter((r) => r.action !== "unchanged").sort((a, b) => order[a.action] - order[b.action] || a.line - b.line);
  return (
    <div className="space-y-3" aria-live="polite">
      <p className="text-sm text-stone-800">
        {counts.error > 0 ? (
          <span className="font-medium text-red-700">
            {plural(counts.error, "row has a problem", "rows have problems")}. Fix {counts.error === 1 ? "it" : "them"} in the file, choose it again and check again. Nothing
            has been imported.
          </span>
        ) : counts.create + counts.update === 0 ? (
          "Everything in this file already matches Patch. There's nothing to import."
        ) : (
          <>
            This will add {plural(counts.create, "new record")} and update {plural(counts.update, "existing one", "existing ones")}. Nothing has changed yet.
          </>
        )}
        {counts.unchanged > 0 && ` ${plural(counts.unchanged, "row matches", "rows match")} Patch already.`}
      </p>
      {result.ignoredColumns.length > 0 && (
        <p className="text-sm text-stone-600">Patch doesn't read these columns, so they'll be skipped: {result.ignoredColumns.join(", ")}.</p>
      )}
      {listed.length > 0 && (
        <div className="max-h-96 overflow-auto rounded-md border border-stone-200">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 bg-stone-50 text-xs text-stone-600">
              <tr>
                <th className="px-3 py-2 font-medium">Line</th>
                <th className="px-3 py-2 font-medium">Name</th>
                <th className="px-3 py-2 font-medium">Result</th>
                <th className="px-3 py-2 font-medium">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {listed.map((r) => (
                <tr key={r.line}>
                  <td className="px-3 py-2 text-stone-600 tabular-nums">{r.line}</td>
                  <td className="px-3 py-2 text-stone-900">{r.name || <span className="text-stone-500">(blank)</span>}</td>
                  <td className="px-3 py-2">
                    <Badge value={ACTION_TONE[r.action]}>{ACTION_TEXT[r.action]}</Badge>
                  </td>
                  <td className={r.error ? "px-3 py-2 text-red-700" : "px-3 py-2 text-stone-600"}>
                    {r.error ?? (r.action === "update" ? `Changes ${r.changes.join(", ")}` : r.changes.join(", "))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
