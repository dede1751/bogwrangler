import type { Blob } from "../core/sources";
import { extractPdf } from "../core/pdf";
import type { Input } from "./common";
import { intesaPdf, intesaXlsx } from "./intesa";
import { paypalCsv } from "./paypal";
import { revolutCsv, revolutPdf } from "./revolut";
import { ubsCardCsv, ubsCsv } from "./ubs";
import { wiseCsv } from "./wise";

/** Reads any supported statement file into a blob, choosing the parser from the file's own content. */
export async function parse(input: Input): Promise<Blob> {
  const head = new TextDecoder().decode(input.bytes.subarray(0, 400));
  if (head.startsWith("%PDF")) {
    const lines = await extractPdf(input.bytes.slice());
    if (/^[A-Z]{3} Statement$/.test(lines[0]?.text ?? "")) return revolutPdf(input, lines);
    if (lines.some((l) => /^ESTRATTO CONTO N\./.test(l.text)) && lines.some((l) => /intesasanpaolo/i.test(l.text))) return intesaPdf(input, lines);
  } else if (head.startsWith("PK")) return intesaXlsx(input);
  else if (head.startsWith("Type,Product,Started Date")) return revolutCsv(input);
  else if (/^\W*"Data","Ora","Fuso orario"/.test(head)) return paypalCsv(input);
  else if (/^\W*Account number:;/.test(head)) return ubsCsv(input);
  else if (/^sep=;\s*Account number;Card number/.test(head)) return ubsCardCsv(input);
  else if (head.startsWith('"TransferWise ID"')) return wiseCsv(input);
  throw new Error("Statement format not recognized. Use a Revolut, UBS, Intesa, Wise or PayPal export.");
}
