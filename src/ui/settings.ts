import { agentIds, agents, type Agent } from "../core/agents";
import { banks as bankIds, daysLeft, type BankStatus } from "../core/banks";
import { ecbCurrencies } from "../core/fx";
import { sourceLabels } from "../core/model";
import { confirmDialog, escape, option, plural } from "./html";

/** The editor keys of the dialogs, which are their buttons' IDs, so that the focus goes back there. */
export const replaceToken = "settings:token:", restoreLedger = "settings:restore";

// The agents' own logos: Claude Code's mascot, Codex's prompt and OpenCode's block.
const logo = (shapes: string) => `<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true">${shapes}</svg>`;
const agentLogos: Record<Agent, string> = {
  claude: logo('<path fill="#d97757" d="M21 10.95h3v3.1h-3v3.03h-1.49V20H18v-2.92h-1.49V20H15v-2.92H9V20H7.49v-2.92H6V20H4.49v-2.92H3v-3.03H0v-3.1h3V5h18ZM6 10.95h1.49V8.1H6Zm10.51 0H18V8.1h-1.49Z"/>'),
  codex: logo('<path d="M8.086.457a6.105 6.105 0 013.046-.415c1.333.153 2.521.72 3.564 1.7a.117.117 0 00.107.029c1.408-.346 2.762-.224 4.061.366l.063.03.154.076c1.357.703 2.33 1.77 2.918 3.198.278.679.418 1.388.421 2.126a5.655 5.655 0 01-.18 1.631.167.167 0 00.04.155 5.982 5.982 0 011.578 2.891c.385 1.901-.01 3.615-1.183 5.14l-.182.22a6.063 6.063 0 01-2.934 1.851.162.162 0 00-.108.102c-.255.736-.511 1.364-.987 1.992-1.199 1.582-2.962 2.462-4.948 2.451-1.583-.008-2.986-.587-4.21-1.736a.145.145 0 00-.14-.032c-.518.167-1.04.191-1.604.185a5.924 5.924 0 01-2.595-.622 6.058 6.058 0 01-2.146-1.781c-.203-.269-.404-.522-.551-.821a7.74 7.74 0 01-.495-1.283 6.11 6.11 0 01-.017-3.064.166.166 0 00.008-.074.115.115 0 00-.037-.064 5.958 5.958 0 01-1.38-2.202 5.196 5.196 0 01-.333-1.589 6.915 6.915 0 01.188-2.132c.45-1.484 1.309-2.648 2.577-3.493.282-.188.55-.334.802-.438.286-.12.573-.22.861-.304a.129.129 0 00.087-.087A6.016 6.016 0 015.635 2.31C6.315 1.464 7.132.846 8.086.457zm-.804 7.85a.848.848 0 00-1.473.842l1.694 2.965-1.688 2.848a.849.849 0 001.46.864l1.94-3.272a.849.849 0 00.007-.854l-1.94-3.393zm5.446 6.24a.849.849 0 000 1.695h4.848a.849.849 0 000-1.696h-4.848z"/>'),
  opencode: logo('<path d="M16 6H8v12h8Zm4 16H4V2h16Z"/><path fill="var(--muted)" d="M8 10h8v8H8Z"/>'),
};

const copyField = (label: string, text: string) => `<div class="copy-field"><label>${label}<input readonly value="${escape(text)}" data-focus="copy-field:${label}"></label><button data-copy="${escape(text)}" data-focus="copy:${label}">Copy</button></div>`;

/** One subject: its name and state, its buttons, and below them what needs more room. */
const setting = (title: string, note: string, buttons: string, body = "") =>
  `<div class="setting"><div><h2>${title}</h2>${note && `<small>${note}</small>`}</div>${buttons && `<div class="source-actions">${buttons}</div>`}${body && `<div class="setting-body">${body}</div>`}</div>`;

function bankSetting({ callback, ready, logins }: BankStatus) {
  const title = "Bank access";
  if (!callback) return setting(title, "Needs an HTTPS address", "");
  const key = (label: string, style = "") => `<button class="${style}" data-bank-key data-focus="bank-key">${label}</button>`;
  const connected = bankIds.filter((bank) => logins[bank] && daysLeft(logins[bank])).map((bank) => sourceLabels[bank]);
  return ready ? setting(title, connected.join(" · ") || "No bank connected", key("Replace key file"), copyField("Redirect URL", callback))
    : setting(title, "Not set up", "", `<ol class="setup-steps">
      <li><p>Register a Production app at <a href="https://enablebanking.com/cp/applications" target="_blank" rel="noreferrer">enablebanking.com</a></p>${copyField("Redirect URL", callback)}</li>
      <li><p>Activate it by linking your accounts</p></li>
      <li><p>Add the key file it downloaded</p>${key("Choose key file", "primary-button")}</li></ol>`);
}

/** Hands an agent a token just made, which the server can't show again. */
export interface AgentCommand { agent: Agent; command: string }

const agentSetting = (connected: Agent[], made?: AgentCommand) => setting("Agent access", "", "", `<ul class="agents">${agentIds.map((agent) => {
  const button = connected.includes(agent) ? "Replace token…" : "Connect";
  return `<li>${agentLogos[agent]}<span>${agents[agent]}</span>
    <button id="${replaceToken}${agent}" data-agent="${agent}" aria-label="${agents[agent]}: ${button}">${button}</button>
    ${made?.agent === agent ? copyField("Run in a terminal, shown once", made.command) : ""}</li>`;
}).join("")}</ul>`);

const restoreButton = `<button id="${restoreLedger}" class="danger-outline-button">Restore…</button>`;

const currencyNames = new Intl.DisplayNames("en", { type: "currency" });
/** The main currencies, the default first. Each control holds the codes it would save. */
function currencySetting(currencies: string[]) {
  const others = (code: string) => currencies.filter((other) => other !== code);
  const button = (label: string, code: string, codes: string[]) =>
    `<button data-currencies="${codes.join(" ")}" data-focus="${label}:${code}" aria-label="${label}: ${code}">${label}</button>`;
  const add = ecbCurrencies.filter((code) => !currencies.includes(code)).map((code) => option([...currencies, code].join(" "), `${code} · ${currencyNames.of(code)}`));
  return setting("Main currencies", "", "", `<ul class="agents currencies">${currencies.map((code, index) => `<li><span>${code}<small>${currencyNames.of(code)}${index ? "" : " · default"}</small></span>
      <div class="source-actions">${index ? button("Make default", code, [code, ...others(code)]) : ""}${currencies.length > 1 ? button("Remove", code, others(code)) : ""}</div></li>`).join("")}</ul>
    <select id="add-currency" class="add-button" aria-label="Add currency" data-searchable><option value="" hidden>+ Add currency</option>${add.join("")}</select>`);
}

/** What is set once for the whole ledger. One that didn't load, so without `payments`, can only be replaced. */
export const settingsPage = (currencies: string[], payments?: number, banks?: BankStatus, connected: Agent[] = [], made?: AgentCommand) => payments === undefined ? `<section class="settings">${setting("Backup", "", restoreButton)}</section>` : `<section class="settings">
  ${banks ? bankSetting(banks) : ""}
  ${agentSetting(connected, made)}
  ${currencySetting(currencies)}
  ${setting("Backup", plural(payments, "payment"), `<button id="download-backup">Download</button>${restoreButton}`)}</section>`;

/** Asks before a new agent token ends the one before, or a backup replaces the ledger. */
export function settingsDialog(editing: string | undefined, payments?: number, backup = "") {
  const agent = agentIds.find((id) => editing === replaceToken + id);
  if (agent) return confirmDialog(`data-confirmed="${replaceToken}${agent}"`, `Replace the token of ${agents[agent]}?`, "<p>It loses access until you run the new command.</p>", "Replace");
  return editing === restoreLedger ? confirmDialog(`data-confirmed="${restoreLedger}"`, "Replace this ledger?",
    `<p>${escape(backup)} takes the place of ${payments === undefined ? "the ledger on the server" : `${plural(payments, "payment")}, with their labels and bank connections`}.</p>`, "Replace") : "";
}
