import type { DashboardWidget } from "../src/core/dashboard";
import { shift } from "../src/core/dates";
import { emptyLedger, type Account, type Annotations, type Ledger, type PlaceDefinition, type SourceId, type Transaction } from "../src/core/model";
import { savePlace } from "../src/core/organize";
import { findPlace } from "../src/core/gazetteer";
import { documentBlob, merge, type Blob, type Format } from "../src/core/sources";
import { monthPeriod } from "../src/core/period";

export function movement(id: string, accountId: string, minor: number, currency = "CHF", kind: Transaction["kind"] = "transfer"): Transaction {
  return { id, accountId, amount: { minor, currency }, kind, bookedOn: "2026-01-05", description: id, seen: [] };
}

/** A synthetic statement file that tests can still edit; `ledger` turns it into a blob. */
export interface Fixture { id: string; source: SourceId; period: { from: string; to: string }; opening: number; accounts: Account[]; transactions: Transaction[] }

export function statement(id: string, transactions: Transaction[], {
  source = "ubs", accountId = transactions[0]?.accountId ?? id,
  currency = transactions[0]?.amount.currency ?? "CHF", month = "2026-01", period = monthPeriod(month), opening = 0,
}: { source?: SourceId; accountId?: string; currency?: string; month?: string; period?: { from: string; to: string }; opening?: number } = {}): Fixture {
  return { id, source, period, opening, transactions, accounts: [{ id: accountId, source, currency, label: accountId, identifiers: [`CH001234567890${accountId}`] }] };
}

const formats: Record<SourceId, Format> = { ubs: "ubs-csv", revolut: "revolut-csv", intesa: "intesa-xlsx", wise: "wise-csv", paypal: "paypal-csv" };

export function blob({ id, source, period, opening, accounts: [account], transactions }: Fixture): Blob {
  return documentBlob({ id, format: formats[source], filename: "synthetic.csv", generated: period.to, coverage: [{ account: account.id, from: period.from, to: period.to }] },
    [{ id: account.id, institution: account.source, currency: account.currency, kind: "current", identifiers: account.identifiers }],
    transactions.map((t, i) => {
      const [description, ...details] = t.description.split("\n");
      return {
        entry: t.id, seen: [{ document: id, position: `row ${i + 1}` }], account: t.accountId, amount: t.amount.minor,
        kind: t.kind, dates: { booked: t.bookedOn, value: t.valuedOn, started: t.paidOn },
        description, details: details.length ? details : undefined,
        counterparty: t.counterparty || t.counterpartyAccount || t.counterpartyType ? { name: t.counterparty, account: t.counterpartyAccount, type: t.counterpartyType } : undefined,
        merchant: t.town ? { name: t.counterparty ?? description, town: t.town } : undefined,
        reference: t.reference, related: t.relatedReference ? [t.relatedReference] : undefined, original: t.originalAmount, rate: t.exchangeRate,
        fee: t.fee, balanceAfter: t.balanceAfter?.minor,
      };
    }),
    [{ account: account.id, date: shift(period.from, -1), amount: opening },
      { account: account.id, date: period.to, amount: transactions.reduce((total, t) => total + t.amount.minor, opening) }]);
}

/** Gives every account's currency the same rate each day: 1, or the one given, such as { EURCHF: 0.93 }. */
export const withRates = (data: Ledger, rates: Record<string, number> = {}): Ledger => ({ ...data, rates: Object.fromEntries(Object.values(data.sources.accounts).map(({ currency }) =>
  [currency, { from: "2020-01-01", values: Object.fromEntries(data.currencies.filter((main) => main !== currency).map((main) => [main, [rates[currency + main] ?? 1]])) }])) });

export const ledger = (statements: Fixture[], rates?: Record<string, number>): Ledger =>
  withRates({ ...emptyLedger(), currencies: ["CHF", "EUR"], sources: merge(...statements.map(blob)) }, rates);

/** Annotations holding only these payments' labels. */
export const labels = (transactions: Annotations["transactions"]): Annotations => ({ categories: {}, rules: {}, transactions });

/** A dashboard layout of full-width cards. */
export const rows = (...ids: DashboardWidget[]) => ids.map((id) => ({ id, width: "row" as const }));

/** Towns the place tests use, with their coordinates. */
const towns: PlaceDefinition[] = [
  { name: "Zurich", country: "CH", region: "Canton of Zurich", lat: 47.3769, lon: 8.5417, aliases: ["zuerich", "z rich", "zh"] },
  { name: "Desenzano del Garda", country: "IT", region: "Lombardy", lat: 45.471, lon: 10.538, aliases: ["desenzano del g", "desenzano"] },
  { name: "Castiglione delle Stiviere", country: "IT", region: "Lombardy", lat: 45.389, lon: 10.489, aliases: ["castiglione del", "castiglione"] },
  { name: "Viadana", country: "IT", region: "Lombardy", lat: 44.927, lon: 10.522, aliases: [] },
  { name: "Cremona", country: "IT", region: "Lombardy", lat: 45.133, lon: 10.022, aliases: [] },
  { name: "Pavia", country: "IT", region: "Lombardy", lat: 45.186, lon: 9.156, aliases: [] },
  { name: "Puglia", country: "IT", region: "Apulia", lat: 41, lon: 16.5, aliases: ["apulia"] },
  { name: "Milano", country: "IT", region: "Lombardy", lat: 45.4642, lon: 9.19, aliases: ["milan"] },
  { name: "Sevilla", country: "ES", region: "Andalusia", lat: 37.389, lon: -5.984, aliases: [] },
  { name: "New York", country: "US", region: "New York State", lat: 40.7128, lon: -74.006, aliases: ["ny"] },
  { name: "Frankfurt", country: "DE", region: "Hesse", lat: 50.11, lon: 8.68, aliases: [] },
  { name: "Parma", country: "IT", region: "Emilia-Romagna", lat: 44.8, lon: 10.328, aliases: [] },
  { name: "Bern", country: "CH", region: "Canton of Bern", lat: 46.948, lon: 7.4474, aliases: [] },
  { name: "Chicago", country: "US", region: "Illinois", lat: 41.8781, lon: -87.6298, aliases: [] },
  { name: "Mantova", country: "IT", region: "Lombardy", lat: 45.156, lon: 10.791, aliases: [] },
  { name: "Suzzara", country: "IT", region: "Lombardy", lat: 44.992, lon: 10.743, aliases: [] },
  { name: "Kreuzlingen", country: "CH", region: "Canton of Thurgau", lat: 47.65, lon: 9.175, aliases: [] },
  { name: "Konstanz", country: "DE", region: "Baden-Württemberg", lat: 47.66, lon: 9.175, aliases: [] },
  { name: "Roma", country: "IT", region: "Lazio", lat: 41.9028, lon: 12.4964, aliases: ["rome"] },
];
export const withPlaces = (data: Ledger): Ledger => towns.reduce((next, place) => savePlace(next, place)[0], data);
const placesLedger = withPlaces(emptyLedger());
export const town = (name: string) => findPlace(placesLedger, name)!;
