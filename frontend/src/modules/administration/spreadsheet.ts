import { parseCsv } from "./csv";

export const MAX_IMPORT_ROWS = 2000;

/** One sheet of a file: a heading row and the data rows beneath it, every cell as text. */
export interface ParsedSheet {
  name: string;
  headers: string[];
  rows: string[][];
}

export class SpreadsheetError extends Error {}

const pad = (n: number) => String(n).padStart(2, "0");

/** Cells arrive as strings, numbers, booleans or dates. The importer works in text, and a phone typed as a number must not turn into 9.8E+9. */
function cellToText(cell: unknown): string {
  if (cell == null) return "";
  if (cell instanceof Date) return `${cell.getUTCFullYear()}-${pad(cell.getUTCMonth() + 1)}-${pad(cell.getUTCDate())}`;
  if (typeof cell === "number") return Number.isInteger(cell) ? cell.toFixed(0) : String(cell);
  return String(cell).trim();
}

/** The first non-empty row is the heading row. Blank headings get a name so they can still be mapped. */
function toSheet(name: string, matrix: unknown[][]): ParsedSheet {
  const rows = matrix.map((row) => row.map(cellToText)).filter((row) => row.some((cell) => cell !== ""));
  const [head = [], ...body] = rows;
  const width = Math.max(head.length, ...body.map((r) => r.length), 0);
  const headers = Array.from({ length: width }, (_, i) => head[i] || `Column ${i + 1}`);
  return { name, headers, rows: body.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? "")) };
}

/** Reads a CSV or Excel (.xlsx) file. Excel files can have several sheets; empty ones are dropped. */
export async function readSpreadsheet(file: File): Promise<ParsedSheet[]> {
  const lower = file.name.toLowerCase();
  let sheets: ParsedSheet[];
  if (lower.endsWith(".xlsx")) {
    // Loaded on demand: the Excel reader is only needed on this one page.
    const { default: readXlsxFile } = await import("read-excel-file/browser");
    try {
      const book = await readXlsxFile(file);
      sheets = book.map((s) => toSheet(s.sheet, s.data as unknown[][]));
    } catch {
      throw new SpreadsheetError("That file couldn't be read. Make sure it's a normal .xlsx workbook that isn't password-protected.");
    }
  } else if (lower.endsWith(".csv") || file.type === "text/csv") {
    sheets = [toSheet("CSV", parseCsv(await file.text()))];
  } else if (lower.endsWith(".xls")) {
    throw new SpreadsheetError("Old .xls files aren't supported. In Excel choose File → Save As → Excel Workbook (.xlsx), or save as CSV.");
  } else {
    throw new SpreadsheetError("Choose an Excel (.xlsx) or CSV file.");
  }

  const usable = sheets.filter((s) => s.rows.length > 0);
  if (usable.length === 0) throw new SpreadsheetError("That file has no data rows. The first row must be the column headings, with the data underneath.");
  const tooBig = usable.find((s) => s.rows.length > MAX_IMPORT_ROWS);
  if (tooBig && usable.length === 1) throw new SpreadsheetError(`That file has ${tooBig.rows.length.toLocaleString("en-IN")} rows. Import up to ${MAX_IMPORT_ROWS.toLocaleString("en-IN")} at a time — split the file and import it in parts.`);
  return usable;
}
