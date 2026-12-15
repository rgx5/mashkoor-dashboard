import { IMPORT_FIELDS, normalizeHeader, suggestImportMapping, type ImportEntity, type ImportResult, type ImportRowResult } from "@mashkoor/shared";
import { ArrowLeft, ArrowRight, CheckCircle2, Download, FileSpreadsheet, TriangleAlert } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { errorMessage } from "@/core/api/errors";
import { Button } from "@/core/ui/Button";
import { inputClass } from "@/core/ui/form";
import { Badge, Card, PageHeader } from "@/core/ui/layout";
import { SegmentedControl } from "@/core/ui/misc";
import { cn } from "@/core/ui/cn";
import { useRunImport } from "../api";
import { downloadCsv } from "../csv";
import { MAX_IMPORT_ROWS, readSpreadsheet, SpreadsheetError, type ParsedSheet } from "../spreadsheet";

type Step = "upload" | "map" | "review" | "done";
type Filter = "all" | "valid" | "problems" | "exists";

const ENTITY_LABELS: Record<ImportEntity, string> = { customers: "Customers", leads: "Leads", contacts: "Contacts" };
const ENTITY_HELP: Record<ImportEntity, string> = {
  customers: "Anyone whose phone or email is already a customer is skipped.",
  leads: "Leads are created unassigned so a manager can hand them out.",
  contacts: "Suppliers, agents and other people who aren't customers. A phone or an email is needed.",
};
/** Rows go to the server in batches so a big file shows progress and one slow batch can't time the whole import out. */
const BATCH = 200;
const MAPPING_KEY = (entity: ImportEntity) => `mk.import.mapping.${entity}`;

const rowTone = (s: ImportRowResult["status"]) => (s === "valid" || s === "imported" ? "green" : s === "duplicate" ? "amber" : "red");
const rowLabel = (s: ImportRowResult["status"]) => (s === "valid" ? "Ready" : s === "duplicate" ? "Already exists" : s === "invalid" ? "Needs fixing" : s === "failed" ? "Failed" : "Imported");

/** What the user chose for each heading last time, so re-importing from the same system needs no re-mapping. Best-effort: storage can be blocked. */
function loadSavedMapping(entity: ImportEntity): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(MAPPING_KEY(entity)) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

function saveMapping(entity: ImportEntity, headers: string[], mapping: (string | null)[]) {
  try {
    const out: Record<string, string> = {};
    headers.forEach((h, i) => {
      if (!/^Column \d+$/.test(h)) out[normalizeHeader(h)] = mapping[i] ?? "";
    });
    localStorage.setItem(MAPPING_KEY(entity), JSON.stringify(out));
  } catch {
    /* the mapping just won't be remembered */
  }
}

/** Saved choices win over guesses; a field is only ever given to one column. */
function initialMapping(entity: ImportEntity, headers: string[]): (string | null)[] {
  const suggested = suggestImportMapping(entity, headers);
  const saved = loadSavedMapping(entity);
  const valid = new Set(IMPORT_FIELDS[entity].map((f) => f.key));
  const used = new Set<string>();
  return headers.map((header, i) => {
    const remembered = saved[normalizeHeader(header)];
    const pick = remembered === undefined ? suggested[i] : remembered && valid.has(remembered) ? remembered : null;
    if (!pick || used.has(pick)) return null;
    used.add(pick);
    return pick;
  });
}

/** Bring customers, leads or contacts in from Excel or CSV: match your columns to ours, preview every row, then import the good ones. */
export function ImportPage() {
  const [entity, setEntity] = useState<ImportEntity>("customers");
  const [step, setStep] = useState<Step>("upload");
  const [sheets, setSheets] = useState<ParsedSheet[] | null>(null);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [fileName, setFileName] = useState("");
  const [mapping, setMapping] = useState<(string | null)[]>([]);
  const [rows, setRows] = useState<ImportRowResult[] | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [busy, setBusy] = useState(false);
  const run = useRunImport();
  const input = useRef<HTMLInputElement>(null);

  const sheet = sheets?.[sheetIndex] ?? null;
  const fields = IMPORT_FIELDS[entity];
  const missingRequired = fields.filter((f) => f.required && !mapping.includes(f.key));

  /** The sheet's rows re-keyed by the field each column was matched to. Unmatched columns are left out. */
  const mapped = useMemo(() => {
    if (!sheet) return [];
    return sheet.rows.map((cells) => {
      const out: Record<string, string> = {};
      mapping.forEach((field, i) => {
        if (field) out[field] = cells[i] ?? "";
      });
      return out;
    });
  }, [sheet, mapping]);

  const reset = (keepEntity = true) => {
    setStep("upload");
    setSheets(null);
    setSheetIndex(0);
    setFileName("");
    setMapping([]);
    setRows(null);
    setProgress(null);
    setFilter("all");
    if (!keepEntity) setEntity("customers");
    if (input.current) input.current.value = "";
  };

  const chooseSheet = (index: number, list: ParsedSheet[] = sheets ?? [], forEntity: ImportEntity = entity) => {
    const next = list[index];
    if (!next) return;
    if (next.rows.length > MAX_IMPORT_ROWS) {
      toast.error(`"${next.name}" has ${next.rows.length.toLocaleString("en-IN")} rows. Import up to ${MAX_IMPORT_ROWS.toLocaleString("en-IN")} at a time.`);
      return;
    }
    setSheetIndex(index);
    setMapping(initialMapping(forEntity, next.headers));
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const parsed = await readSpreadsheet(file);
      setSheets(parsed);
      setFileName(file.name);
      const first = Math.max(0, parsed.findIndex((s) => s.rows.length <= MAX_IMPORT_ROWS));
      chooseSheet(first, parsed);
      setStep("map");
    } catch (e) {
      toast.error(e instanceof SpreadsheetError ? e.message : errorMessage(e));
      reset();
    }
  };

  const check = async () => {
    if (!sheet) return;
    saveMapping(entity, sheet.headers, mapping);
    setBusy(true);
    try {
      const result: ImportResult = await run.mutateAsync({ entity, commit: false, rows: mapped });
      setRows(result.rows);
      setFilter("all");
      setStep("review");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const commit = async () => {
    if (!rows) return;
    const readyAt = rows.flatMap((r, i) => (r.status === "valid" ? [i] : []));
    const next = rows.map((r) => ({ ...r }));
    setProgress({ done: 0, total: readyAt.length });
    setBusy(true);
    try {
      for (let start = 0; start < readyAt.length; start += BATCH) {
        const slice = readyAt.slice(start, start + BATCH);
        const result = await run.mutateAsync({ entity, commit: true, rows: slice.map((i) => mapped[i]!) });
        result.rows.forEach((r, j) => {
          const target = next[slice[j]!]!;
          target.status = r.status;
          target.errors = r.errors;
        });
        setProgress({ done: Math.min(start + BATCH, readyAt.length), total: readyAt.length });
      }
    } catch (e) {
      toast.error(`${errorMessage(e)} Rows that weren't imported are still marked Ready, so you can try again.`);
    } finally {
      setBusy(false);
    }
    setRows(next);
    setStep("done");
    const imported = next.filter((r) => r.status === "imported").length;
    if (imported > 0) toast.success(`${imported} ${ENTITY_LABELS[entity].toLowerCase()} imported`);
  };

  const downloadProblems = () => {
    if (!sheet || !rows) return;
    const bad = rows.flatMap((r, i) => (r.status === "valid" || r.status === "imported" ? [] : [{ r, cells: sheet.rows[i] ?? [] }]));
    downloadCsv(`${entity}-import-problems.csv`, [["Row", ...sheet.headers, "Status", "Problem"], ...bad.map(({ r, cells }) => [String(r.line), ...cells, rowLabel(r.status), r.errors.join("; ")])]);
  };

  const count = (s: ImportRowResult["status"]) => rows?.filter((r) => r.status === s).length ?? 0;
  const ready = count("valid");
  const imported = count("imported");
  const duplicates = count("duplicate");
  const invalid = count("invalid");
  const failed = count("failed");
  const problems = invalid + failed;
  const shown = (rows ?? []).filter((r) => (filter === "all" ? true : filter === "valid" ? r.status === "valid" || r.status === "imported" : filter === "exists" ? r.status === "duplicate" : r.status === "invalid" || r.status === "failed"));

  const steps: { id: Step; label: string }[] = [
    { id: "upload", label: "Upload" },
    { id: "map", label: "Match columns" },
    { id: "review", label: "Review & import" },
  ];
  const stepIndex = step === "done" ? 3 : steps.findIndex((s) => s.id === step);

  return (
    <>
      <PageHeader title="Import data" description="Bring customers, leads or contacts in from Excel or CSV." />

      <ol className="mb-5 flex flex-wrap items-center gap-2 text-sm" aria-label="Import steps">
        {steps.map((s, i) => (
          <li key={s.id} className="flex items-center gap-2">
            <span className={cn("flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold", i < stepIndex ? "bg-plum-600 text-white" : i === stepIndex ? "bg-plum-100 text-plum-700 ring-2 ring-plum-500" : "bg-line text-ink-500")}>{i < stepIndex ? "✓" : i + 1}</span>
            <span className={cn("font-medium", i === stepIndex ? "text-ink-900" : "text-ink-500")}>{s.label}</span>
            {i < steps.length - 1 && <span className="mx-1 h-px w-6 bg-line" aria-hidden />}
          </li>
        ))}
      </ol>

      {step === "upload" && (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <SegmentedControl<ImportEntity>
              options={(Object.keys(ENTITY_LABELS) as ImportEntity[]).map((value) => ({ value, label: ENTITY_LABELS[value] }))}
              value={entity}
              onChange={setEntity}
            />
            <Button variant="secondary" size="sm" onClick={() => downloadCsv(`${entity}-template.csv`, [fields.map((f) => f.label), fields.map((f) => f.example)])}>
              <Download className="h-4 w-4" aria-hidden /> Download template
            </Button>
          </div>
          <Card className="mb-4 p-5">
            <p className="mb-3 text-sm text-ink-700">{ENTITY_HELP[entity]}</p>
            <label className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed border-line px-6 py-10 text-center hover:border-plum-300 hover:bg-plum-50/40">
              <FileSpreadsheet className="h-9 w-9 text-plum-600" aria-hidden />
              <span className="text-sm font-semibold">Choose an Excel or CSV file</span>
              <span className="text-xs text-ink-500">.xlsx or .csv, up to {MAX_IMPORT_ROWS.toLocaleString("en-IN")} rows. The first row must be the column headings, in any order.</span>
              <input ref={input} type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="sr-only" onChange={(e) => void onFile(e.target.files?.[0])} />
            </label>
          </Card>
          <Card className="p-5">
            <h2 className="mb-2 text-sm font-semibold">Columns we can import</h2>
            <div className="flex flex-wrap gap-1.5">
              {fields.map((f) => (
                <Badge key={f.key} tone={f.required ? "plum" : "neutral"}>
                  {f.label}
                  {f.required ? " *" : ""}
                </Badge>
              ))}
            </div>
            <p className="mt-2 text-xs text-ink-500">* required. Your column names don't have to match — you'll match them up on the next step.</p>
          </Card>
        </>
      )}

      {step === "map" && sheet && sheets && (
        <Card className="p-5">
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <div>
              <p className="text-sm font-semibold">{fileName}</p>
              <p className="text-xs text-ink-500">
                {sheet.rows.length.toLocaleString("en-IN")} rows · importing as {ENTITY_LABELS[entity].toLowerCase()}
              </p>
            </div>
            {sheets.length > 1 && (
              <label className="ml-auto flex items-center gap-2 text-sm">
                Sheet
                <select className={cn(inputClass, "w-48")} value={sheetIndex} onChange={(e) => chooseSheet(Number(e.target.value))}>
                  {sheets.map((s, i) => (
                    <option key={s.name} value={i}>
                      {s.name} ({s.rows.length})
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line bg-surface text-xs tracking-wide text-ink-500 uppercase">
                <tr>
                  <th className="px-3 py-2">Column in your file</th>
                  <th className="px-3 py-2">Examples</th>
                  <th className="px-3 py-2">Import as</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {sheet.headers.map((header, i) => {
                  const examples = sheet.rows.map((r) => r[i]).filter(Boolean).slice(0, 3);
                  return (
                    <tr key={`${header}-${i}`}>
                      <td className="px-3 py-2 font-semibold">{header}</td>
                      <td className="max-w-xs truncate px-3 py-2 text-ink-500">{examples.join(" · ") || "—"}</td>
                      <td className="px-3 py-2">
                        <select
                          aria-label={`Import "${header}" as`}
                          className={cn(inputClass, "w-52", !mapping[i] && "text-ink-500")}
                          value={mapping[i] ?? ""}
                          onChange={(e) => {
                            const field = e.target.value || null;
                            // A field belongs to one column: picking it here frees it elsewhere.
                            setMapping((prev) => prev.map((current, j) => (j === i ? field : field && current === field ? null : current)));
                          }}
                        >
                          <option value="">Don't import</option>
                          {fields.map((f) => (
                            <option key={f.key} value={f.key}>
                              {f.label}
                              {f.required ? " *" : ""}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {missingRequired.length > 0 && (
            <p className="mt-3 flex gap-2 rounded-lg bg-gold-50 px-3 py-2 text-sm text-gold-700">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> Match a column to: {missingRequired.map((f) => f.label).join(", ")}.
            </p>
          )}
          <div className="mt-4 flex justify-between">
            <Button variant="secondary" onClick={() => reset()}>
              <ArrowLeft className="h-4 w-4" aria-hidden /> Choose another file
            </Button>
            <Button onClick={() => void check()} loading={busy} disabled={missingRequired.length > 0}>
              Check my data <ArrowRight className="h-4 w-4" aria-hidden />
            </Button>
          </div>
        </Card>
      )}

      {(step === "review" || step === "done") && rows && (
        <Card className="p-5">
          <div className="mb-4 flex flex-wrap items-center gap-2">
            {step === "review" ? <Badge tone="green">{ready} ready to import</Badge> : <Badge tone="green">{imported} imported</Badge>}
            {duplicates > 0 && <Badge tone="amber">{duplicates} already exist</Badge>}
            {problems > 0 && <Badge tone="red">{problems} need fixing</Badge>}
            {step === "done" && ready > 0 && <Badge tone="red">{ready} not imported</Badge>}
            <span className="text-xs text-ink-500">of {rows.length} rows</span>
          </div>

          {progress && busy && (
            <div className="mb-4" role="progressbar" aria-valuenow={progress.done} aria-valuemax={progress.total}>
              <div className="h-2 overflow-hidden rounded-full bg-plum-50">
                <div className="h-full rounded-full bg-plum-600 transition-all" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
              </div>
              <p className="mt-1 text-xs text-ink-500">
                Importing… {progress.done} of {progress.total}
              </p>
            </div>
          )}

          {step === "review" && (duplicates > 0 || problems > 0) && (
            <p className="mb-3 flex gap-2 rounded-lg bg-gold-50 px-3 py-2 text-sm text-gold-700">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> Rows that already exist or need fixing will be skipped. Download the list, fix it in your file and import again, or import the rest now.
            </p>
          )}

          <div className="mb-3 flex flex-wrap items-center gap-2">
            <SegmentedControl<Filter>
              options={[
                { value: "all", label: `All ${rows.length}` },
                { value: "valid", label: step === "done" ? `Imported ${imported}` : `Ready ${ready}` },
                { value: "exists", label: `Exist ${duplicates}` },
                { value: "problems", label: `Fix ${problems}` },
              ]}
              value={filter}
              onChange={setFilter}
            />
            <span className="ml-auto flex flex-wrap gap-2">
              {duplicates + problems + (step === "done" ? ready : 0) > 0 && (
                <Button variant="secondary" size="sm" onClick={downloadProblems}>
                  <Download className="h-4 w-4" aria-hidden /> Download problem rows
                </Button>
              )}
              {step === "review" ? (
                <>
                  <Button variant="secondary" size="sm" onClick={() => setStep("map")} disabled={busy}>
                    <ArrowLeft className="h-4 w-4" aria-hidden /> Back
                  </Button>
                  <Button size="sm" onClick={() => void commit()} loading={busy} disabled={ready === 0}>
                    <CheckCircle2 className="h-4 w-4" aria-hidden /> Import {ready} {ENTITY_LABELS[entity].toLowerCase()}
                  </Button>
                </>
              ) : (
                <>
                  <Link to={`/admin/${entity}`} className="inline-flex items-center rounded-lg border border-line bg-white px-3 py-1.5 text-sm font-medium hover:bg-surface">
                    View {ENTITY_LABELS[entity].toLowerCase()}
                  </Link>
                  <Button size="sm" onClick={() => reset()}>
                    Import another file
                  </Button>
                </>
              )}
            </span>
          </div>

          <div className="max-h-[28rem] overflow-y-auto rounded-lg border border-line">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 border-b border-line bg-surface text-xs tracking-wide text-ink-500 uppercase">
                <tr>
                  <th className="px-3 py-2">Row</th>
                  <th className="px-3 py-2">Name / phone</th>
                  <th className="px-3 py-2">Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shown.length === 0 && (
                  <tr>
                    <td colSpan={3} className="px-3 py-6 text-center text-ink-500">
                      Nothing in this view.
                    </td>
                  </tr>
                )}
                {shown.map((r) => (
                  <tr key={r.line}>
                    <td className="px-3 py-2 text-ink-500">{r.line}</td>
                    <td className="px-3 py-2 font-semibold">{r.label}</td>
                    <td className="px-3 py-2">
                      <Badge tone={rowTone(r.status)}>{rowLabel(r.status)}</Badge>
                      {r.errors.map((e) => (
                        <p key={e} className="mt-1 text-xs text-ink-500">
                          {e}
                        </p>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  );
}
