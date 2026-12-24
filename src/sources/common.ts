import { unzipSync, strFromU8 } from "fflate";
import type { Format, Parsed, RawAccount, RawDocument } from "../core/sources";

/** A file to parse. */
export interface Input { filename: string; bytes: Uint8Array<ArrayBuffer>; id: string }

/**
 * Signed minor units from statement text in any of the formats' styles: 1,234.50 · 1.234,50 · €12.00 · 12.00 CHF.
 * `\x19` is the control character pdf.js reads from the thousands separator Intesa prints.
 */
export function minor(text: string, decimal: "." | "," = "."): number {
  const digits = text.trim().replace(/^[A-Z]{3}\b|\b[A-Z]{3}$/g, "").replace(/[\s’'\x19€$£]/g, "");
  const pattern = decimal === "," ? /^([+-]?(?:\d+|\d{1,3}(?:\.\d{3})+))(?:,(\d{1,2}))?$/ : /^([+-]?(?:\d+|\d{1,3}(?:,\d{3})+))(?:\.(\d{1,2}))?$/;
  const match = pattern.exec(digits);
  if (!match) throw new Error(`Invalid amount: ${text}`);
  const amount = Math.abs(Number(match[1].replace(/[.,]/g, ""))) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(amount)) throw new Error(`Amount out of range: ${text}`);
  return match[1].startsWith("-") ? -amount : amount;
}

const symbols: Record<string, string> = { "€": "EUR", "$": "USD", "£": "GBP" };
export const currencyOf = (text: string) => /([A-Z]{3})\s*$/.exec(text)?.[1] ?? symbols[/[€$£]/.exec(text)?.[0] ?? ""];

const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
/** ISO date from "Oct 2, 2023", "October 2, 2023", "02.10.2023", "02/10/2023", "02-10-2023" or an Excel serial. */
export function isoDate(text: string): string {
  const english = /^([A-Z][a-z]+) (\d{1,2}), (\d{4})$/.exec(text.trim());
  const month = english && months.indexOf(english[1].slice(0, 3)) + 1;
  if (month) return `${english[3]}-${String(month).padStart(2, "0")}-${english[2].padStart(2, "0")}`;
  const numeric = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(text.trim());
  if (numeric) return `${numeric[3]}-${numeric[2].padStart(2, "0")}-${numeric[1].padStart(2, "0")}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  if (/^\d{5}(\.0)?$/.test(text)) return new Date((Number(text) - 25569) * 864e5).toISOString().slice(0, 10);
  throw new Error(`Invalid date: ${text}`);
}

/** A movement's kind from its printed text. */
export function kindOf(text: string): Parsed["kind"] {
  if (/exchang/i.test(text)) return "exchange";
  if (/interest/i.test(text)) return "interest";
  if (/\bfees?\b|commission|spese/i.test(text)) return "fee";
  if (/transfer|bonifico|e-banking|deposit|credit|twint/i.test(text)) return "transfer";
  return "payment";
}

/** The one currency a file's rows hold; `what` names the file in the error when they hold several. */
export function oneCurrency(values: string[], what: string): string | undefined {
  const currencies = new Set(values);
  if (currencies.size > 1) throw new Error(`${what} holds one currency`);
  return [...currencies][0];
}

/** An account, named institution:product:currency whichever format reports it. */
export const rawAccount = (institution: RawAccount["institution"], product: string, currency: string, kind: RawAccount["kind"],
  identifiers: string[] = []): RawAccount => ({ id: `${institution}:${product}:${currency}`, institution, currency, kind, identifiers });

export const sha256 = async (bytes: Uint8Array) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))), (b) => b.toString(16).padStart(2, "0")).join("");

/** A document named after its bank, kind and the days it covers, such as "UBS card 2026-09-01 to 2026-09-30.csv". */
export function document(input: Input, format: Format, title: string, generated: string, coverage: RawDocument["coverage"]): RawDocument {
  if (!coverage.length) throw new Error("This file lists no movements, so there is nothing to import");
  const from = coverage.map((c) => c.from).sort()[0], to = coverage.map((c) => c.to).sort().at(-1);
  return { id: input.id, format, filename: `${title} ${from} to ${to}.${/pdf|xlsx|csv/.exec(format)![0]}`, generated, coverage };
}

/** A document covering its movements' dates, for exports that don't print their period. */
export function listing(input: Input, format: Format, title: string, accounts: string[], dates: string[]) {
  const sorted = [...dates].sort(), from = sorted[0], to = sorted.at(-1) ?? "";
  return document(input, format, title, to, to ? accounts.map((account) => ({ account, from, to })) : []);
}

/** An observation at a position in the input; the entry ID is given later by `identify`. */
export function observation(input: Input, position: string, fields: Omit<Parsed, "entry" | "seen">): Parsed {
  return { entry: "", seen: [{ document: input.id, position }], ...fields };
}

/** Splits delimited text, honouring quotes and doubled quotes. */
function delimited(text: string, separator = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === separator) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (quoted) throw new Error("Unclosed quoted cell");
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** A delimited text file's rows. */
export const csv = (input: Input, separator = ",", encoding = "utf-8") => delimited(new TextDecoder(encoding).decode(input.bytes), separator);

/**
 * Rows after the header row (the one starting with `columns[0]`), as records keyed by column name. A column outside
 * `columns` fails the import, so a column a bank adds is never silently dropped; a column the file lacks reads as "".
 */
export function records(rows: string[][], columns: string[]) {
  const start = rows.findIndex((row) => row[0]?.trim() === columns[0]);
  if (start < 0) throw new Error("Header row not found");
  const names = rows[start].map((name) => name.trim());
  const unknown = names.filter((name) => name && !columns.includes(name));
  if (unknown.length) throw new Error(`Unknown columns: ${unknown.join(", ")}`);
  const blank = Object.fromEntries(columns.map((name) => [name, ""]));
  return rows.slice(start + 1).flatMap((row, index) => {
    if (row.slice(names.length).some((cell) => cell.trim())) throw new Error("A row has values beyond its header");
    return row.some((cell) => cell.trim())
      ? [{ row: start + index + 2, cells: { ...blank, ...Object.fromEntries(names.map((name, i) => [name, row[i] ?? ""])) } as Record<string, string> }] : [];
  });
}

const unescape = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replace(/&amp;/g, "&");

/** The first sheet of an .xlsx file as rows of cell text; numbers stay as their stored text. */
export function xlsxRows(bytes: Uint8Array): string[][] {
  const files = unzipSync(bytes);
  const text = (name: string) => files[name] ? strFromU8(files[name]) : "";
  const strings = [...text("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)]
    .map(([, si]) => unescape([...si.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(([, t]) => t).join("")));
  const sheet = text(Object.keys(files).filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).sort()[0]);
  const column = (ref: string) => [...ref.replace(/\d+/, "")].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  return [...sheet.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map(([, row]) => {
    const cells: string[] = [];
    for (const [, attributes, body] of row.matchAll(/<c([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = /r="([A-Z]+\d+)"/.exec(attributes)![1];
      const type = /t="(\w+)"/.exec(attributes)?.[1];
      const value = /<v>([\s\S]*?)<\/v>/.exec(body ?? "")?.[1];
      const inline = /<is>([\s\S]*?)<\/is>/.exec(body ?? "")?.[1];
      cells[column(ref)] = type === "s" ? strings[Number(value)] : inline ? unescape(inline.replace(/<[^>]+>/g, "")) : unescape(value ?? "");
    }
    return Array.from(cells, (cell) => cell ?? "");
  });
}
