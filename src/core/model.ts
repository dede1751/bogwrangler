import type { DashboardLayouts, DashboardProfile, WidgetOptions } from "./dashboard";
import { emptyBlob, type Blob, type Observation, type Seen } from "./sources";

export const sourceLabels = { revolut: "Revolut", ubs: "UBS", intesa: "Intesa Sanpaolo", wise: "Wise", paypal: "PayPal" };
export type SourceId = keyof typeof sourceLabels;
export const isSourceId = (value: unknown): value is SourceId => typeof value === "string" && Object.hasOwn(sourceLabels, value);
/** A transaction key: the source blob's entry ID, a hash in practice. */
export const isTransactionKey = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 64;
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Dates are ISO calendar dates, never local-time instants. Money is signed integer minor units. */
export interface Money { minor: number; currency: string }
export interface Account {
  id: string;
  source: SourceId;
  currency: string;
  label: string;
  identifiers: string[];
}
/** A movement as reporting reads it, derived from the source blob. */
export interface Transaction {
  id: string; // the blob's entry ID, also the key of every edit
  accountId: string;
  bookedOn: string;
  valuedOn?: string;
  paidOn?: string; // the day you paid, where the statement prints it
  town?: string; // the town the statement prints for the merchant
  amount: Money;
  description: string;
  counterparty?: string;
  counterpartyType?: "person" | "business";
  counterpartyAccount?: string;
  reference?: string;
  relatedReference?: string;
  balanceAfter?: Money;
  originalAmount?: Money;
  exchangeRate?: string;
  fee?: Money;
  kind: Observation["kind"];
  seen: Seen[];
}
export interface PdfCell { text: string; x: number; width: number }
export interface PdfLine {
  text: string;
  cells: PdfCell[];
  page: number;
  row: number;
  y: number;
}
export interface TransferCandidate {
  id: string;
  debitId: string;
  creditId: string;
  confidence: "high" | "possible";
  reasons: string[];
  /** Transaction key of the outgoing leg when the user linked this pair. */
  link?: string;
}
/** What one unit of a currency was worth in each main currency, for every day since `from`. Days without a new rate repeat the last one. */
export interface RateHistory { from: string; values: Record<string, number[]> }
export type Direction = "income" | "expense";
export type SpendingGroup = "essential" | "non-essential";
/** "advance" is monthly, paid around the start of the month it is for. */
export type Cadence = "once" | "monthly" | "advance" | "yearly";
export interface Annotation { category: string; cadence: Cadence; holiday?: boolean }
/** `month` (YYYY-MM) is the month a recurring payment is for, when its dates and cadence say another one. */
export interface TransactionAnnotation extends Annotation { description?: string; tripId?: string; month?: string }
export interface CategoryDefinition {
  direction: Direction;
  name: string;
  spendingGroup?: SpendingGroup;
  icon?: string;
  deleted?: boolean;
}
export interface Annotations {
  categories: Record<string, CategoryDefinition>;
  transactions: Record<string, TransactionAnnotation>;
  rules: Record<string, Annotation>;
}
export interface Ledger {
  schemaVersion: 2;
  /** Every movement the imported statements reported; transactions, accounts and balances derive from it. */
  sources: Blob;
  transferDecisions: Record<string, "confirmed" | "rejected">;
  /** User-linked transfers, from the outgoing transaction key to the incoming one. */
  transferLinks?: Record<string, string>;
  transferRules?: TransferRule[];
  /** The main currencies, which every amount can be shown in; the first is the default. */
  currencies: string[];
  /** Per currency of an account, its rates to the main currencies. `validateLedger` refuses a ledger that lacks some. */
  rates: Record<string, RateHistory>;
  annotations?: Annotations;
  dashboard?: DashboardLayouts;
  /** Each profile's default card variants, chosen in the layout editor. */
  dashboardOptions?: Partial<Record<DashboardProfile, WidgetOptions>>;
  trips?: Record<string, string>;
  /** Towns payments can be placed in, keyed by place ID. */
  places?: Record<string, PlaceDefinition>;
  connections?: {
    people: Record<string, Person>;
    businesses?: Record<string, Business>;
    transactions: Record<string, TransactionConnection>;
  };
}
/** Outgoing payments of one source whose statement text contains `text` move money to another source, from a day on. */
export interface TransferRule { from: SourceId; to: SourceId; text: string; since: string }
export interface Person { name: string; aliases: string[]; }
/** A town, its two-letter country code, an optional region, coordinates, and other names statements print for it. */
export interface PlaceDefinition { name: string; country: string; region?: string; lat: number; lon: number; aliases: string[] }
/** Where a business's payments happen: passed on the way, printed as a head office, or with no place at all. */
export type BusinessLocation = "transit" | "office" | "remote";
/** A shop or service, recognized by any of its names at the start of the payee text. */
export interface Business { name: string; aliases: string[]; location?: BusinessLocation }
/** Links a receipt, or part of it, to a purchase, or to a whole trip when it pays back a share of pooled costs. */
export interface Repayment {
  id: string;
  expense?: string;
  trip?: string;
  person?: string;
  // Positive minor units in the receipt currency and the expense currency, respectively. A trip has no single
  // expense currency, so both are in the receipt currency.
  amount: number;
  settled: number;
}
export interface TransactionConnection { personId?: string; businessId?: string; repayments?: Repayment[] }
export const emptyLedger = (): Ledger => ({ schemaVersion: 2, sources: emptyBlob(), transferDecisions: {}, currencies: ["EUR"], rates: {} });
