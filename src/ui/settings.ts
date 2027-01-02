import { agents, connectCommand, connectorPages, type Agent } from "../core/agents";
import { banks as bankIds, daysLeft, type BankStatus } from "../core/banks";
import { ecbCurrencies } from "../core/fx";
import { sourceLabels } from "../core/model";
import { binIcon, confirmDialog, copyIcon, detailDialog, escape, icon, iconButton, option, plural, unlinkIcon } from "./html";

/** The editor key of the dialog, which is its button's ID, so that the focus goes back there. */
export const restoreLedger = "settings:restore";

// The agents' own logos.
const logo = (shapes: string) => `<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true">${shapes}</svg>`;
const agentLogos: Record<Agent, string> = {
  "claude-ai": logo('<path fill="#d97757" d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z"/>'),
  claude: logo('<path fill="#d97757" d="M21 10.95h3v3.1h-3v3.03h-1.49V20H18v-2.92h-1.49V20H15v-2.92H9V20H7.49v-2.92H6V20H4.49v-2.92H3v-3.03H0v-3.1h3V5h18ZM6 10.95h1.49V8.1H6Zm10.51 0H18V8.1h-1.49Z"/>'),
  chatgpt: logo('<path d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z"/>'),
  codex: logo('<path d="M8.086.457a6.105 6.105 0 013.046-.415c1.333.153 2.521.72 3.564 1.7a.117.117 0 00.107.029c1.408-.346 2.762-.224 4.061.366l.063.03.154.076c1.357.703 2.33 1.77 2.918 3.198.278.679.418 1.388.421 2.126a5.655 5.655 0 01-.18 1.631.167.167 0 00.04.155 5.982 5.982 0 011.578 2.891c.385 1.901-.01 3.615-1.183 5.14l-.182.22a6.063 6.063 0 01-2.934 1.851.162.162 0 00-.108.102c-.255.736-.511 1.364-.987 1.992-1.199 1.582-2.962 2.462-4.948 2.451-1.583-.008-2.986-.587-4.21-1.736a.145.145 0 00-.14-.032c-.518.167-1.04.191-1.604.185a5.924 5.924 0 01-2.595-.622 6.058 6.058 0 01-2.146-1.781c-.203-.269-.404-.522-.551-.821a7.74 7.74 0 01-.495-1.283 6.11 6.11 0 01-.017-3.064.166.166 0 00.008-.074.115.115 0 00-.037-.064 5.958 5.958 0 01-1.38-2.202 5.196 5.196 0 01-.333-1.589 6.915 6.915 0 01.188-2.132c.45-1.484 1.309-2.648 2.577-3.493.282-.188.55-.334.802-.438.286-.12.573-.22.861-.304a.129.129 0 00.087-.087A6.016 6.016 0 015.635 2.31C6.315 1.464 7.132.846 8.086.457zm-.804 7.85a.848.848 0 00-1.473.842l1.694 2.965-1.688 2.848a.849.849 0 001.46.864l1.94-3.272a.849.849 0 00.007-.854l-1.94-3.393zm5.446 6.24a.849.849 0 000 1.695h4.848a.849.849 0 000-1.696h-4.848z"/>'),
  opencode: logo('<path d="M16 6H8v12h8Zm4 16H4V2h16Z"/><path fill="var(--muted)" d="M8 10h8v8H8Z"/>'),
  other: icon('<path d="M9 2v5m6-5v5M6 7h12v4a6 6 0 0 1-12 0ZM12 17v5"/>', 22),
};
/** What the list shows: a company's agents share an entry. */
const agentEntries: { name: string; logo: string; ids: Agent[] }[] = [
  { name: "Anthropic", logo: logo('<path d="M17.3041 3.541h-3.6718l6.696 16.918H24Zm-10.6082 0L0 20.459h3.7442l1.3693-3.5527h7.0052l1.3693 3.5528h3.7442L10.5363 3.5409Zm-.3712 10.2232 2.2914-5.9456 2.2914 5.9456Z"/>'), ids: ["claude-ai", "claude"] },
  { name: "OpenAI", logo: agentLogos.chatgpt, ids: ["chatgpt", "codex"] },
  ...(["opencode", "other"] as const).map((id) => ({ name: agents[id], logo: agentLogos[id], ids: [id] })),
];

const copyField = (label: string, text: string) => `<div class="copy-field"><label for="copy:${label}">${label}</label>
  <div class="refresh-control"><input id="copy:${label}" readonly value="${escape(text)}"><button data-copy="${escape(text)}" data-focus="copy-button:${label}" aria-label="Copy" title="Copy">${copyIcon}</button></div></div>`;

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

/** `token` was just made, and the server can't show it again. `selected` is the name of an entry. */
export interface AgentAccess { connected: Agent[]; token?: string; address: string; selected?: string; compact: boolean }

function agentSetting({ connected, token, address, selected, compact }: AgentAccess) {
  const isConnected = (id: Agent) => connected.includes(id), state = (on: boolean) => on ? "Connected" : "Not connected";
  const entry = agentEntries.find(({ name }) => name === selected) ?? (compact ? undefined : agentEntries[0]);
  const list = `<div class="organize-list agent-list"><ul>${agentEntries.map(({ name, logo, ids }) => `<li><button type="button" data-agent="${name}" aria-pressed="${name === entry?.name}" ${ids.some(isConnected) ? "data-connected" : ""}>${logo}
    <span>${name}<small>${state(ids.some(isConnected))}</small></span></button></li>`).join("")}</ul></div>`;
  const section = (id: Agent) => {
    const page = connectorPages[id], signIn = connectCommand(id, address);
    return setting(agentLogos[id] + agents[id], state(isConnected(id)), isConnected(id) ? iconButton(`Disconnect ${agents[id]}`, unlinkIcon, `data-disconnect="${id}"`) : "",
      `<div class="agent-steps">${signIn ? copyField("Run in a terminal", signIn) : copyField("Server address", address)}
      ${page ? `<p>Add it in <a href="${page}" target="_blank" rel="noreferrer">${agents[id]}</a></p>`
        : id !== "other" ? "" : token ? copyField("Header, shown once", `Authorization: Bearer ${token}`)
        : isConnected(id) ? "" : '<button id="create-token">Create token</button>'}</div>`);
  };
  const detail = entry && `<div class="organize-detail agent-detail"><h2 id="agent-title" class="visually-hidden">${entry.name}</h2>${entry.ids.map(section).join("")}</div>`;
  return setting("Agent access", "", "", `<div class="organize">${list}${!detail ? "" : compact ? detailDialog("agent", entry.name, detail) : detail}</div>`);
}

const restoreButton = `<button id="${restoreLedger}" class="danger-outline-button">Restore…</button>`;

const currencyNames = new Intl.DisplayNames("en", { type: "currency" });
/** The main currencies, the default first. Each control holds the codes it would save. */
function currencySetting(currencies: string[]) {
  const others = (code: string) => currencies.filter((other) => other !== code);
  const add = ecbCurrencies.filter((code) => !currencies.includes(code)).map((code) => option([...currencies, code].join(" "), `${code} · ${currencyNames.of(code)}`));
  return setting("Main currencies", "", "", `<ul class="currencies">${currencies.map((code, index) => `<li><span>${code}<small>${currencyNames.of(code)}${index ? "" : " · default"}</small></span>
      <div class="source-actions">${index ? `<button data-currencies="${[code, ...others(code)].join(" ")}" data-focus="default:${code}" aria-label="Make default: ${code}">Make default</button>` : ""}${currencies.length > 1 ? iconButton(`Remove ${code}`, binIcon, `data-currencies="${others(code).join(" ")}" data-focus="remove:${code}"`) : ""}</div></li>`).join("")}</ul>
    <select id="add-currency" class="add-button" aria-label="Add currency" data-searchable><option value="" hidden>+ Add currency</option>${add.join("")}</select>`);
}

/** What is set once for the whole ledger. One that didn't load, so without `payments`, can only be replaced. */
export const settingsPage = (currencies: string[], payments: number | undefined, banks: BankStatus | undefined, access: AgentAccess) => payments === undefined ? `<section class="settings">${setting("Backup", "", restoreButton)}</section>` : `<section class="settings">
  ${banks ? bankSetting(banks) : ""}
  ${agentSetting(access)}
  ${currencySetting(currencies)}
  ${setting("Backup", plural(payments, "payment"), iconButton("Download", icon('<path d="M12 13v8l-4-4M12 21l4-4M4.4 15.3A7 7 0 1 1 15.7 8h1.8a4.5 4.5 0 0 1 2.4 8.3"/>'), 'id="download-backup"', "") + restoreButton)}</section>`;

/** Asks before a backup replaces the ledger. */
export function settingsDialog(editing: string | undefined, payments?: number, backup = "") {
  return editing === restoreLedger ? confirmDialog(`data-confirmed="${restoreLedger}"`, "Replace this ledger?",
    `<p>${escape(backup)} takes the place of ${payments === undefined ? "the ledger on the server" : `${plural(payments, "payment")}, with their labels and bank connections`}.</p>`, "Replace") : "";
}
