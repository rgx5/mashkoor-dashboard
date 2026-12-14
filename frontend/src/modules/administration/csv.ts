import { CSV_BOM, csvRow } from "@mashkoor/shared";

/** Minimal RFC-4180 CSV parser: quoted fields, escaped quotes, commas/newlines inside quotes, CRLF, a UTF-8 BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");

  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ""));
}

/** First row = headers; every later row becomes `{ header: value }`. */
export function csvToObjects(text: string): Record<string, string>[] {
  const [header, ...body] = parseCsv(text);
  if (!header) return [];
  // A file downloaded from here and uploaded again carries the quote that keeps `+91…` from being read as a formula.
  return body.map((cells) => Object.fromEntries(header.map((h, i) => [h.trim(), (cells[i] ?? "").trim().replace(/^'(?=[=+\-@])/, "")])));
}

/** Triggers a browser download of `rows` as a UTF-8 CSV that Excel opens correctly, with formulas neutralised. */
export function downloadCsv(filename: string, rows: (string | number)[][]) {
  const blob = new Blob([CSV_BOM + rows.map(csvRow).join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
