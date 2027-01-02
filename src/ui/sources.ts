import { daysLeft, isBank, type BankStatus } from "../core/banks";
import { accountIndex, latestBalances, sourceIssues } from "../core/ledger";
import { daysBetween, today } from "../core/dates";
import { sourceLabels, type Ledger, type SourceId } from "../core/model";
import { bookedDate, isFeed, reportDate, type Entry, type Format, type RawDocument } from "../core/sources";
import { statementPlan } from "../core/statements";
import { amountLabel, capitalized, confirmDialog, detailDialog, empty, escape, icon, moneyLabel, plural, refreshIcon, sectionHeading, statementText } from "./html";

const formatLabels: Record<Format, string> = {
  "revolut-csv": "Revolut CSV", "revolut-pdf": "Revolut PDF", "intesa-xlsx": "Intesa running export", "intesa-pdf": "Intesa quarterly statement",
  "ubs-csv": "UBS account CSV", "ubs-card-csv": "UBS card CSV", "paypal-csv": "PayPal CSV", "wise-csv": "Wise CSV",
  "intesa-api": "Intesa bank connection", "paypal-api": "PayPal bank connection", "revolut-api": "Revolut bank connection",
};
const time = (value: string) => new Date(value).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });

/** The editor key of the dialog that undoes the last import, which is its button's ID. */
export const undoLastImport = "undo-import";
/** Names the files before they go. */
export function undoDialog({ sources: { documents, imports } }: Ledger) {
  const { added, replaced } = imports.at(-1)!, removes = added.map((id) => documents[id].filename);
  const restores = replaced.filter((document) => !isFeed(document)).map(({ filename }) => filename);
  const list = (names: string[]) => `<ul>${names.map((name) => `<li>${escape(name)}</li>`).join("")}</ul>`;
  return confirmDialog(`data-confirmed="${undoLastImport}"`, "Undo last import?", `<p>Removes ${removes.length === 1 ? "this file and the payments only it has" : "these files and the payments only they have"}:</p>${list(removes)}
    ${restores.length ? `<p>Brings back what the import replaced:</p>${list(restores)}` : ""}
    <p>Your labels stay, in case you import the payments again.</p>`, "Undo import");
}

/** What is wrong with the sources, one list item each. */
function attention(ledger: Ledger) {
  const issues = sourceIssues(ledger), accounts = accountIndex(ledger);
  const account = (id: string) => accounts.get(id) ?? { label: id, currency: "" };
  const amount = (minor: number, id: string) => moneyLabel(minor, account(id).currency);
  const movement = (e: Entry) => `${reportDate(e)} · ${escape(account(e.account).label)} · ${amount(e.amount, e.account)} · ${statementText(e.description)}`;
  const names = (e: Entry) => e.formats.map((format) => formatLabels[format]).join(" and ");
  return [
    ...issues.collisions.map((o) => `<li>${movement(o)} is in two ${names(o)} files that cover different days, so it may be two equal payments sharing one ID.</li>`),
    ...issues.gaps.map(({ entry, match, keep }) => `<li>${movement(entry)} is only in the ${names(entry)}.${match ? ` The ${names(match)} has ${movement(match)}.
      ${keep ? `<button data-join="${escape(keep)}" data-join-other="${escape(keep === entry.entry ? match.entry : entry.entry)}">Same movement</button>` : " Both have edits, so they cannot be joined."}`
      : entry.formats.every((format) => isFeed({ format })) ? " The statement for that day doesn't list it. It stays because you edited it; clear its label and links, and the next import removes it." : ""}</li>`),
    ...issues.balances.map(({ account: id, from, to, difference }) => `<li>${escape(account(id).label)}: the movements between ${from} and ${to} differ from the balance change by ${amount(Math.abs(difference), id)}.</li>`),
    ...issues.orphans.length ? [`<li>Edits on ${plural(issues.orphans.length, "payment")} no longer in the imported files. <button id="remove-orphans" class="danger-outline-button">Delete them</button></li>`] : [],
  ];
}

/**
 * Files as list rows, newest first; formats of the same statement share a row. A Revolut PDF leaves out the part of its
 * period without movements, so a file also joins one of another format that covers more days, if that lists nothing on those.
 */
export function statementRows(documents: RawDocument[], fileLink: (document: RawDocument, extension: string) => string, name = (title: string) => title) {
  type Row = { title: string; from: string; to: string; days: string[]; files: Map<string, string> };
  const rows: Row[] = [], files = documents.map((document) => {
    // The name reads "Revolut CHF 2026-01-01 to 2026-03-31.csv".
    const [, title, extension] = /^(.+?)(?: \S+ to \S+)?\.(\w+)$/.exec(document.filename) ?? ["", document.filename, "file"];
    return { title, extension, link: fileLink(document, extension.toUpperCase()), days: document.observations.map(bookedDate),
      from: document.coverage.map(({ from }) => from).sort()[0], to: document.coverage.map(({ to }) => to).sort().at(-1)! };
  });
  // The longest periods first, so the row added last that fits a file is the closest one.
  files.sort((a, b) => daysBetween(b.from, b.to) - daysBetween(a.from, a.to) || a.extension.localeCompare(b.extension));
  for (const { title, from, to, days, extension, link } of files) {
    let row = rows.find((row) => row.title === title && !row.files.has(extension) && row.from <= from && row.to >= to && row.days.every((day) => day >= from && day <= to));
    if (!row) rows.unshift(row = { title, from, to, days, files: new Map() });
    row.files.set(extension, link);
  }
  return rows.sort((a, b) => b.to.localeCompare(a.to) || a.title.localeCompare(b.title))
    .map(({ title, from, to, files }) => `<li><div>${escape(name(title))}<small>${from} to ${to}</small></div><span class="file-links">${[...files].sort().map(([, link]) => link).join("")}</span></li>`);
}

/** Where the ledger's payments come from: a list of banks beside the selected one's connection and statements. */
export function sourcesPage(ledger: Ledger, banks: BankStatus | undefined, files: string[], unlabelled: number, selection = "", compact = false, day = today()) {
  const stored = new Set(files), problems = attention(ledger);
  const download = ({ id, filename }: RawDocument, extension: string) => stored.has(id)
    ? `<a class="file-link" href="/api/files/${escape(id)}" download="${escape(filename)}" aria-label="Download ${escape(filename)}">${extension}</a>`
    : `<span class="file-link" title="Original file not saved">${extension}</span>`;
  // The page already says which bank.
  const withoutBank = (title: string) => capitalized(title.replace(/^\S+ /, ""));
  const items = (Object.keys(sourceLabels) as SourceId[]).map((source) => {
    const plan = statementPlan(ledger, source, day), rows = statementRows(Object.values(ledger.sources.documents).filter((document) => !isFeed(document) &&
      document.coverage.length && accountIndex(ledger).get(document.coverage[0].account)!.source === source), download, withoutBank);
    const login = isBank(source) ? banks?.logins[source] : undefined, left = login ? daysLeft(login) : 0;
    const balances = latestBalances(ledger).filter(({ accountId }) => accountIndex(ledger).get(accountId)!.source === source);
    const nonzero = balances.filter(({ amount }) => amount.minor);
    const covered = Object.values(ledger.sources.documents).filter((document) => !isFeed(document)).flatMap(({ coverage }) => coverage)
      .filter(({ account }) => accountIndex(ledger).get(account)!.source === source).map(({ to }) => to).sort().at(-1);
    return { source, name: sourceLabels[source], plan, rows, login, left,
      amounts: (nonzero.length ? nonzero : balances.slice(0, 1)).map(({ amount }) => amountLabel(amount)),
      recent: login?.fetched ? `Updated ${time(login.fetched).slice(0, 10)}` : covered ? `Up to ${covered}` : "No statements yet",
      tag: login && !left ? "Login ended" : login?.error ? "Not updating" : plan?.due && rows.length ? "Import due" : "" };
  }).filter(({ plan, rows }) => plan || rows.length).sort((a, b) => Number(!a.plan) - Number(!b.plan));
  type Item = typeof items[number];

  const bankDetail = ({ source, name, plan, rows, login, left }: Item) => {
    const button = (action: string, label: string, style = "", hint = "") =>
      `<button data-bank-action="${action}" value="${source}" data-focus="bank:${source}:${action}" class="${style}" ${hint && `aria-label="${hint}" title="${hint}"`} ${login?.fetching ? "disabled" : ""}>${label}</button>`;
    const updated = login?.fetching ? "Updating…" : login?.fetched ? `Updated ${time(login.fetched)}` : "Not updated yet";
    const refresh = () => `<div class="refresh-control"><span>${updated}</span>${
      button("refresh", refreshIcon, "", "Refresh")}</div>`;
    const buttons = !isBank(source) || !banks ? "" : !banks.ready ? banks.callback ? '<button class="link-button" data-view="settings">Connect in Settings <span aria-hidden="true">›</span></button>' : ""
      : !login ? button("connect", "Connect", "primary-button")
      : `${left ? refresh() : ""}${left <= 21 ? button("connect", "Log in again", left ? "" : "primary-button") : ""}${button("disconnect", "Disconnect", "danger-outline-button")}`;
    const note = !login ? "" : left ? `Login until ${login.validUntil.slice(0, 10)}` : updated;
    return `<div class="organize-detail"><div class="editor-heading organize-heading"><div><h2 id="source-title">${name}</h2>${note && `<small>${note}</small>`}</div>
      ${buttons && `<div class="source-actions">${buttons}</div>`}</div>
      ${login?.error && left && !login.fetching ? `<p class="error">${escape(login.error)}</p>` : ""}
      <h3 class="section-label">Statements</h3>
      ${plan?.due || rows.length ? `<ul class="organize-payments statement-list">
        ${plan?.due ? `<li><div>${plan.files.map(escape).join(" and ")}<small>${plan.from ? `${plan.from} to ${plan.to}` : `Up to ${plan.to}`}</small></div>
          <button data-import data-focus="import-due">Import</button></li>` : ""}
        ${rows.join("")}</ul>` : empty("No statements yet.")}</div>`;
  };
  const item = items.find(({ source }) => source === selection) ?? (compact ? undefined : items.find(({ tag }) => tag) ?? items[0]);
  const list = `<div class="organize-list"><ul>${items.map(({ source, name, amounts, recent, tag }) => `<li>
    <button type="button" class="source-item" data-source-item="${source}" aria-pressed="${source === item?.source}"><span>${name}${tag ? `<span class="tag">${tag}</span>` : `<small>${recent}</small>`}</span>
      <span class="source-amounts">${amounts.map((amount) => `<span>${amount}</span>`).join("")}</span></button></li>`).join("")}
    ${!ledger.sources.imports.length ? ""
      : `<li class="list-footer"><button type="button" id="undo-import" class="danger-outline-button">${icon('<path d="M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3"/>', 18)}Undo last import…</button></li>`}</ul></div>`;
  return `${unlabelled ? `<p class="bank-reminder">${plural(unlabelled, "new payment")} without a category. <button class="link-button" data-organize-show="category:new" data-focus="label-payments">Label ${unlabelled === 1 ? "it" : "them"}</button></p>` : ""}
    ${problems.length ? `<section>${sectionHeading("Needs a look")}<ul class="source-issues">${problems.join("")}</ul></section>` : ""}
    <section class="organize">${list}${!item ? "" : compact ? detailDialog("source", item.name, bankDetail(item)) : bankDetail(item)}</section>`;
}
