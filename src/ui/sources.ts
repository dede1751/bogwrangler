import { daysLeft, isBank, type BankStatus } from "../core/banks";
import { accountIndex, allTransactions, latestBalances, sourceIssues } from "../core/ledger";
import { daysBetween } from "../core/dates";
import { sourceLabels, type Ledger, type SourceId } from "../core/model";
import { isFeed, reportDate, type Entry, type Format } from "../core/sources";
import { statementPlan } from "../core/statements";
import { amountLabel, empty, escape, moneyLabel, plural, sectionHeading, statementText } from "./html";

const formatLabels: Record<Format, string> = {
  "revolut-csv": "Revolut CSV", "revolut-pdf": "Revolut PDF", "intesa-xlsx": "Intesa running export", "intesa-pdf": "Intesa quarterly statement",
  "ubs-csv": "UBS account CSV", "ubs-card-csv": "UBS card CSV", "paypal-csv": "PayPal CSV", "wise-csv": "Wise CSV",
  "intesa-api": "Intesa bank connection", "paypal-api": "PayPal bank connection", "revolut-api": "Revolut bank connection",
};
const time = (value: string) => new Date(value).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
const enableBanking = "enable-banking";

/** What is wrong with the sources, one list item each. */
function attention(ledger: Ledger) {
  const issues = sourceIssues(ledger), accounts = accountIndex(ledger);
  const account = (id: string) => accounts.get(id) ?? { label: id, currency: "" };
  const amount = (minor: number, id: string) => moneyLabel(minor, account(id).currency);
  const movement = (e: Entry) => `${reportDate(e)} · ${escape(account(e.account).label)} · ${amount(e.amount, e.account)} · ${statementText(e.description)}`;
  const names = (e: Entry) => e.formats.map((format) => formatLabels[format]).join(" and ");
  return [
    ...issues.collisions.map((o) => `<li>${movement({ ...o, formats: [o.format] })} is in two ${formatLabels[o.format]} files that cover different days, so it may be two equal payments sharing one ID.</li>`),
    ...issues.gaps.map(({ entry, match, keep }) => `<li>${movement(entry)} is only in the ${names(entry)}.${match ? ` The ${names(match)} has ${movement(match)}.
      ${keep ? `<button data-join="${escape(keep)}" data-join-other="${escape(keep === entry.entry ? match.entry : entry.entry)}">Same movement</button>` : " Both have edits, so they cannot be joined."}`
      : entry.formats.every((format) => isFeed({ format })) ? " The statement for that day doesn't list it. It stays because you edited it; clear its label and links, and the next import removes it." : ""}</li>`),
    ...issues.balances.map(({ account: id, from, to, difference }) => `<li>${escape(account(id).label)}: the movements between ${from} and ${to} differ from the balance change by ${amount(Math.abs(difference), id)}.</li>`),
    ...issues.orphans.length ? [`<li>Edits on ${plural(issues.orphans.length, "payment")} no longer in the imported files. <button id="remove-orphans" class="danger-outline-button">Delete them</button></li>`] : [],
  ];
}

/**
 * A bank's imported files, newest first; formats of the same statement share a row. A Revolut PDF leaves out the part of
 * its period without movements, so a file also joins one of another format that covers more days, if nothing moved on those.
 */
function statementRows(ledger: Ledger, source: SourceId, stored: Set<string>) {
  type Row = { title: string; from: string; to: string; files: Map<string, string> };
  const rows: Row[] = [], files: (Omit<Row, "files"> & { account: string; extension: string; link: string })[] = [];
  for (const document of Object.values(ledger.sources.documents)) {
    const [first] = document.coverage;
    if (isFeed(document) || !first || ledger.sources.accounts[first.account].institution !== source) continue;
    // The name reads "Revolut CHF 2026-01-01 to 2026-03-31.csv", and the page already says which bank.
    const [, title, from, to, extension] = /^\S+ (.+) (\S+) to (\S+)\.(\w+)$/.exec(document.filename) ?? ["", document.filename, first.from, first.to, "file"];
    files.push({ title: title[0].toUpperCase() + title.slice(1), from, to, account: first.account, extension, link: stored.has(document.id)
      ? `<a class="file-link" href="/api/files/${escape(document.id)}" download="${escape(document.filename)}" aria-label="Download ${escape(document.filename)}">${extension.toUpperCase()}</a>`
      : `<span class="file-link" title="Original file not saved">${extension.toUpperCase()}</span>` });
  }
  // The longest periods first, so the row added last that fits a file is the closest one.
  files.sort((a, b) => daysBetween(b.from, b.to) - daysBetween(a.from, a.to) || a.extension.localeCompare(b.extension));
  for (const { title, from, to, account, extension, link } of files) {
    const quiet = (row: Row) => !allTransactions(ledger).some((t) => t.accountId === account &&
      (t.bookedOn >= row.from && t.bookedOn < from || t.bookedOn > to && t.bookedOn <= row.to));
    let row = rows.find((row) => row.title === title && !row.files.has(extension) && row.from <= from && row.to >= to && quiet(row));
    if (!row) rows.unshift(row = { title, from, to, files: new Map() });
    row.files.set(extension, link);
  }
  return rows.sort((a, b) => b.to.localeCompare(a.to) || a.title.localeCompare(b.title))
    .map(({ title, from, to, files }) => `<li><div>${escape(title)}<small>${from} to ${to}</small></div><span class="file-links">${[...files].sort().map(([, link]) => link).join("")}</span></li>`);
}

/** Where the ledger's payments come from: a list of banks beside the selected one's connection and statements. */
export function sourcesPage(ledger: Ledger, banks: BankStatus | undefined, files: string[], unlabelled: number, selection = "", compact = false, today = new Date().toLocaleDateString("sv-SE")) {
  const stored = new Set(files), problems = attention(ledger);
  const items = (Object.keys(sourceLabels) as SourceId[]).map((source) => {
    const plan = statementPlan(ledger, source, today), rows = statementRows(ledger, source, stored);
    const login = isBank(source) ? banks?.logins[source] : undefined, left = login ? daysLeft(login) : 0;
    const balances = latestBalances(ledger).filter(({ accountId }) => ledger.sources.accounts[accountId].institution === source);
    const nonzero = balances.filter(({ amount }) => amount.minor);
    return { id: source as string, source, name: sourceLabels[source], plan, rows, login, left,
      note: (nonzero.length ? nonzero : balances.slice(0, 1)).map(({ amount }) => amountLabel(amount)).join(" · "),
      tag: login && !left ? "Login ended" : login?.error ? "Not updating" : plan?.due && rows.length ? "Import due" : "" };
  }).filter(({ plan, rows }) => plan || rows.length).sort((a, b) => Number(!a.plan) - Number(!b.plan));
  type Item = typeof items[number];

  const bankDetail = ({ source, plan, rows, login, left }: Item) => {
    const button = (action: string, label: string, style = "") =>
      `<button data-bank-action="${action}" value="${source}" data-focus="bank:${source}:${action}" class="${style}" ${login?.fetching ? "disabled" : ""}>${label}</button>`;
    const buttons = !isBank(source) || !banks ? "" : !banks.ready ? `<button data-source-item="${enableBanking}">Connect</button>`
      : !login ? button("connect", "Connect", "primary-button")
      : `${left <= 21 ? button("connect", "Log in again", left ? "" : "primary-button") : ""}${left ? button("refresh", "Refresh") : ""}${button("disconnect", "Disconnect", "danger-outline-button")}`;
    const note = !login ? "" : login.fetching ? "Updating…" : [login.fetched && `Updated ${time(login.fetched)}`, left && `login until ${login.validUntil.slice(0, 10)}`].filter(Boolean).join(" · ");
    return { note, buttons, body: `${login?.error && left && !login.fetching ? `<p class="error">${escape(login.error)}</p>` : ""}
      <h3 class="section-label">Statements</h3>
      ${plan?.due || rows.length ? `<ul class="organize-payments statement-list">
        ${plan?.due ? `<li><div>${plan.files.map(escape).join(" and ")}<small>${plan.from ? `${plan.from} to ${plan.to}` : `Up to ${plan.to}`}</small></div>
          <button data-import data-focus="import-due">Import</button></li>` : ""}
        ${rows.join("")}</ul>` : empty("No statements yet.")}` };
  };
  const setupDetail = () => ({
    note: "", buttons: '<a href="https://enablebanking.com/cp/applications" target="_blank" rel="noreferrer">enablebanking.com</a>',
    body: !banks?.callback ? "<p>Set <code>BOGWRANGLER_HOST</code> to this app’s HTTPS address first.</p>" : `<ol class="setup-steps">
      <li><p>Register a Production app with this redirect URL</p>
        <div class="copy-field"><input readonly value="${escape(banks.callback)}" aria-label="Redirect URL" data-focus="bank-callback"><button data-copy="${escape(banks.callback)}" data-focus="copy-callback">Copy</button></div></li>
      <li><p>Activate it by linking your accounts</p></li>
      <li><p>Add the key file it downloaded</p><button class="${banks.ready ? "" : "primary-button"}" data-bank-key data-focus="bank-key">${banks.ready ? "Replace" : "Choose"} key file</button></li>
    </ol>`,
  });

  const service = selection === enableBanking && banks;
  const item = service ? undefined : items.find(({ id }) => id === selection) ?? (compact ? undefined : items.find(({ tag }) => tag) ?? items[0]);
  const entry = (id: string, name: string, note: string, tag: string, pressed: boolean) => `<li><button type="button" data-source-item="${id}" aria-pressed="${pressed}">
    <span class="source-name">${name}${tag && `<span class="tag tag-warn">${tag}</span>`}</span>${note && `<small>${note}</small>`}</button></li>`;
  const list = `<div class="organize-list"><ul>${items.map(({ id, name, note, tag }) => entry(id, name, note, tag, id === item?.id)).join("")}
    ${banks ? entry(enableBanking, "Enable Banking", banks.ready ? "" : "Not set up", "", Boolean(service)) : ""}</ul></div>`;
  const { note, buttons, body } = service ? setupDetail() : item ? bankDetail(item) : { note: "", buttons: "", body: "" };
  const detail = `<div class="organize-detail"><div class="editor-heading organize-heading"><div><h2 id="source-title">${service ? "Enable Banking" : item?.name}</h2>${note && `<small>${note}</small>`}</div>
    ${buttons && `<div class="source-actions">${buttons}</div>`}</div>${body}</div>`;
  return `${unlabelled ? `<p class="bank-reminder">${plural(unlabelled, "new payment")} without a category. <button class="link-button" data-organize-show="category:new" data-focus="label-payments">Label ${unlabelled === 1 ? "it" : "them"}</button></p>` : ""}
    ${problems.length ? `<section>${sectionHeading("Needs a look")}<ul class="source-issues">${problems.join("")}</ul></section>` : ""}
    <section class="organize">${list}${!service && !item ? "" : !compact ? detail
      : `<dialog class="flow-dialog source-dialog" aria-labelledby="source-title"><div class="flow-dialog-body">${detail}</div>
      <div class="dialog-actions"><button type="button" id="close-source" autofocus>Close</button></div></dialog>`}</section>`;
}
