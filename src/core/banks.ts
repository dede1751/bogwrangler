/** The banks whose payments Enable Banking fetches. */
export const banks = ["intesa", "paypal", "revolut"] as const;
export type Bank = typeof banks[number];
export const isBank = (value: unknown): value is Bank => banks.some((bank) => bank === value);

/** The session storage key that holds a bank's answer, its redirect's query, until the app uses it. */
export const bankReturn = "bogwrangler-bank-return";

/** One bank login, as the Sources page shows it. Times are ISO instants. */
export interface BankLogin {
  validUntil: string;
  /** The bank ended the login early. */
  ended?: boolean;
  fetching: boolean;
  fetched?: string;
  added?: number; // payments the last fetch added
  error?: string;
  retry: string; // when the server fetches next
}
export interface BankStatus {
  /** Where banks send you back after a login; missing when the server has no HTTPS address. */
  callback?: string;
  ready: boolean; // an Enable Banking app is set up
  logins: Partial<Record<Bank, BankLogin>>;
}

/** Whole days a bank login still works for, 0 once it ended. */
export const daysLeft = ({ validUntil, ended }: Pick<BankLogin, "validUntil" | "ended">, now = Date.now()) =>
  ended ? 0 : Math.max(0, Math.ceil((Date.parse(validUntil) - now) / 864e5));
