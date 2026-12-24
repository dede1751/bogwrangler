import type { Blob } from "../core/sources";
import { extractPdf } from "../core/pdf";
import type { Input } from "./common";
import { intesaPdf, intesaXlsx } from "./intesa";
import { paypalCsv } from "./paypal";
import { revolutCsv, revolutPdf } from "./revolut";
import { ubsCardCsv, ubsCsv } from "./ubs";
import { wiseCsv } from "./wise";

const isPdf = (bytes: Uint8Array) => new TextDecoder().decode(bytes.slice(0, 4)) === "%PDF";

/** Reads any supported statement file into a blob, choosing the parser from the file's own content. */
export async function parse(input: Input): Promise<Blob> {
  const head = new TextDecoder().decode(input.bytes.slice(0, 400));
  if (isPdf(input.bytes)) {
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

/** Reads several files. Each result is a blob or the reason the file could not be read. */
export const parseAll = (inputs: Input[]) => Promise.all(inputs.map(async (input) => {
  try {
    return { input, result: await parse(input) };
  } catch (error) {
    return { input, result: error instanceof Error ? error : new Error(String(error)) };
  }
}));
