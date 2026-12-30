import { fold } from "../core/identity";
import { escape } from "./html";

export function setSelectValue(select: HTMLSelectElement, value: string) {
  // Created entries carry a "new:" or "new-business:" prefix until saved.
  if (/^new(?:-business)?:/.test(value) && ![...select.options].some(option => option.value === value))
    select.add(new Option(value.slice(value.indexOf(":") + 1), value));
  select.value = value;
}

export function syncSelect(select: HTMLSelectElement) {
  const trigger = select.parentElement?.querySelector<HTMLButtonElement>(".select-trigger");
  if (!trigger) return;
  const selected = select.selectedOptions[0];
  trigger.disabled = select.disabled;
  trigger.title = selected?.text ?? "";
  trigger.querySelector(".full-label")!.textContent = selected?.text ?? "Choose";
  trigger.querySelector(".compact-label")!.textContent = selected?.dataset.short ?? selected?.text ?? "Choose";
  select.parentElement!.querySelectorAll("[data-option]").forEach((option) =>
    option.setAttribute("aria-selected", String(Number((option as HTMLElement).dataset.option) === select.selectedIndex)),
  );
}

/**
 * Shows the rows whose `data-search` text holds every word of the query, hides `data-search-group`s left empty and
 * `data-search-heading`s while a query is set, and shows `data-search-empty` when nothing matches.
 */
export function filterList(root: ParentNode, query: string) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  for (const row of root.querySelectorAll<HTMLElement>("[data-search]"))
    row.hidden = !words.every((word) => row.dataset.search!.includes(word));
  for (const group of root.querySelectorAll<HTMLElement>("[data-search-group]")) {
    group.hidden = !group.querySelector("[data-search]:not([hidden])");
    if (words.length && group instanceof HTMLDetailsElement) group.open = !group.hidden;
  }
  for (const heading of root.querySelectorAll<HTMLElement>("[data-search-heading]")) heading.hidden = words.length > 0;
  const empty = root.querySelector<HTMLElement>("[data-search-empty]");
  if (empty) empty.hidden = Boolean(root.querySelector("[data-search]:not([hidden])"));
}

const placements = new WeakMap<Element, () => void>();
/**
 * Keeps open menus at their field when the page moves, as it does when a phone's keyboard comes or goes. One whose
 * field left the screen closes, unless it is being searched.
 */
function pageMoved(root: ParentNode) {
  root.querySelectorAll<HTMLElement>("[popover]:popover-open").forEach((menu) => {
    const trigger = menu.previousElementSibling as HTMLElement, { top, bottom } = trigger.getBoundingClientRect();
    if (document.activeElement instanceof HTMLInputElement && menu.contains(document.activeElement) || bottom > 0 && top < innerHeight)
      return placements.get(menu)!();
    const focused = menu.contains(document.activeElement);
    menu.hidePopover();
    if (focused) trigger.focus({ preventScroll: true });
  });
}

export function attachSelectMenus(root: ParentNode) {
  window.addEventListener("resize", () => pageMoved(root));
  // Some keyboards only shrink the visible part of the page.
  for (const type of ["resize", "scroll"]) visualViewport?.addEventListener(type, () => pageMoved(root));
  window.addEventListener("scroll", (event) => {
    if (!(event.target instanceof Element) || !event.target.closest("[popover]")) pageMoved(root);
  }, true);
  // A menu of actions follows its button, and is placed just before it shows.
  root.addEventListener("beforetoggle", (event) => {
    const menu = event.target as HTMLElement;
    if (menu.matches(".actions") && (event as ToggleEvent).newState === "open") anchorMenu(menu.previousElementSibling as HTMLElement, menu, 180)();
  }, true);
}

/**
 * Keeps a menu below its field or, short of room, above it, always within the part of the page a keyboard leaves
 * visible. The returned function places it.
 */
export function anchorMenu(field: HTMLElement, menu: HTMLElement, minWidth: number) {
  const place = () => {
    const rect = field.getBoundingClientRect();
    const start = visualViewport?.offsetTop ?? 0, end = start + (visualViewport?.height ?? innerHeight);
    const below = end - rect.bottom - 8;
    const above = rect.top - start - 8;
    const upward = below < 160 && above > below;
    const width = Math.min(Math.max(minWidth, rect.width), innerWidth - 16);
    menu.style.width = `${width}px`;
    menu.style.maxHeight = `${Math.max(Math.min(160, end - start - 16), Math.min(320, upward ? above : below))}px`;
    // A menu wider than its field ends with it where it would stick out of the dialog or window.
    const edge = field.closest("dialog")?.getBoundingClientRect().right ?? innerWidth;
    menu.style.left = `${Math.max(8, Math.min(rect.left + width > edge - 8 ? rect.right - width : rect.left, innerWidth - width - 8))}px`;
    const top = upward ? rect.top - menu.offsetHeight - 4 : rect.bottom + 4;
    menu.style.top = `${Math.max(start + 8, Math.min(top, end - menu.offsetHeight - 8))}px`;
  };
  placements.set(menu, place);
  return place;
}

let menus = 0;
export function enhanceSelects(root: HTMLElement) {
  root.querySelectorAll("select").forEach((select) => {
    const wrapper = document.createElement("span");
    wrapper.className = "select-control";
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = `select-trigger ${select.className}`;
    // Focus returns to a trigger by its select's id or data-focus after a render, so it gets no id of its own.
    if (select.id) trigger.id = `${select.id}-toggle`;
    if (select.dataset.focus) trigger.dataset.focus = `${select.dataset.focus}:toggle`;
    trigger.setAttribute("role", "combobox");
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");
    const label = select.getAttribute("aria-label") ?? [...(select.labels?.[0]?.childNodes ?? [])]
      .filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent).join(" ").trim();
    trigger.setAttribute("aria-label", label);
    trigger.innerHTML = '<span class="full-label"></span><span class="compact-label"></span>';
    const menu = document.createElement("div");
    menu.className = "select-menu";
    menu.id = `select-menu-${++menus}`;
    menu.popover = "auto";
    trigger.popoverTargetElement = menu;
    const search = select.hasAttribute("data-searchable") ? document.createElement("input") : undefined;
    const list = search ? document.createElement("div") : menu;
    if (search) {
      search.type = "search";
      search.placeholder = "Search";
      search.setAttribute("aria-label", `Search ${label.toLowerCase()}`);
      if (select.querySelector("option[data-create]")) search.maxLength = 100;
      list.id = `${menu.id}-list`;
      menu.append(search, list);
    }
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", label);
    trigger.setAttribute("aria-controls", list.id);
    select.before(wrapper);
    // Keep native values for form submission and existing change handlers.
    select.hidden = true;
    select.setAttribute("aria-hidden", "true");
    select.tabIndex = -1;
    wrapper.append(select, trigger, menu);
    syncSelect(select);
    select.addEventListener("change", () => syncSelect(select));
    menu.addEventListener("toggle", () => trigger.setAttribute("aria-expanded", String(menu.matches(":popover-open"))));
    let options: HTMLButtonElement[] = [];
    const filterOptions = () => {
      const name = search?.value.trim() ?? "";
      filterList(list, name);
      menu.scrollTop = 0;
      for (const option of list.querySelectorAll<HTMLElement>("[data-create]")) {
        option.hidden = !name;
        option.textContent = `+ ${option.dataset.label} “${name}”`;
        option.setAttribute("aria-label", `${option.dataset.label} “${name}”`);
      }
    };
    search?.addEventListener("input", filterOptions);
    const focusOption = (option: HTMLButtonElement | undefined, block: ScrollLogicalPosition = "nearest") => {
      if (!option) return;
      option.focus({ preventScroll: true });
      option.scrollIntoView({ block });
    };
    const close = () => {
      menu.hidePopover();
      trigger.focus({ preventScroll: true });
    };
    const open = () => {
      typed = "";
      if (!list.childElementCount) {
        let previousGroup = "";
        // A hidden option only names the field.
        list.innerHTML = [...select.options].map((option, optionIndex) => {
          if (option.hidden) return "";
          const group = option.parentElement instanceof HTMLOptGroupElement ? option.parentElement : undefined;
          const heading = group && group.label !== previousGroup
            ? `<div class="select-group" aria-hidden="true" data-search-heading>${escape(group.label)}</div>` : "";
          previousGroup = group?.label ?? "";
          return `${heading}<button type="button" role="option" class="select-option" data-option="${optionIndex}" tabindex="-1" aria-selected="${option.selected}" ${option.hasAttribute("data-create") ? `data-create="${escape(option.dataset.create ?? "")}" data-label="${escape(option.text)}"` : `data-search="${escape(fold(option.text))}"`} aria-label="${escape(group ? `${group.label}, ${option.text}` : option.text)}" ${option.disabled || group?.disabled ? "disabled" : ""}>${escape(option.text)}</button>`;
        }).join("");
        options = [...list.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
      }
      if (search) { search.value = ""; filterOptions(); }
      syncSelect(select);
      menu.showPopover();
      // As wide as its field, or as its longest option where a compact field is narrower.
      menu.style.width = "max-content";
      anchorMenu(trigger, menu, Math.min(menu.offsetWidth, 320))();
      const selected = options.find((option) => Number(option.dataset.option) === select.selectedIndex);
      if (!search) return focusOption(selected ?? options[0], "center");
      search.focus({ preventScroll: true });
      if (select.selectedIndex > 0) selected?.scrollIntoView({ block: "center" });
    };
    const choose = (option: HTMLButtonElement) => {
      if (option.hasAttribute("data-create")) {
        const name = search?.value.trim();
        if (!name) return;
        setSelectValue(select, `${option.dataset.create || "new:"}${name}`);
        list.replaceChildren();
      } else select.selectedIndex = Number(option.dataset.option);
      close();
      select.dispatchEvent(new Event("change", { bubbles: true }));
    };
    trigger.addEventListener("click", (event) => {
      event.preventDefault();
      if (menu.matches(":popover-open")) close();
      else open();
    });
    menu.addEventListener("click", (event) => {
      const option = (event.target as Element).closest<HTMLButtonElement>("[data-option]");
      if (option && !option.disabled) choose(option);
    });
    let typed = "";
    let typedAt = 0;
    wrapper.addEventListener("keydown", (event) => {
      const isOpen = menu.matches(":popover-open");
      const visible = options.filter((option) => !option.hidden);
      const current = visible.indexOf(document.activeElement as HTMLButtonElement);
      if (event.target === search) {
        if (event.key === "Enter") {
          event.preventDefault();
          if (!search.value.trim()) close();
          else if (visible[0]) choose(visible[0]);
          return;
        }
        if (!["ArrowDown", "ArrowUp", "Escape", "Tab"].includes(event.key)) return;
      }
      if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        if (!isOpen) { open(); return; }
        const next = event.key === "Home" ? 0 : event.key === "End" ? visible.length - 1
          : event.key === "ArrowDown" ? (current + 1) % visible.length
          : current > 0 ? current - 1 : visible.length - 1;
        focusOption(visible[next]);
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        if (isOpen && current >= 0) choose(visible[current]);
        else if (isOpen) close();
        else open();
      } else if (event.key === "Escape" && isOpen) {
        event.preventDefault();
        event.stopPropagation();
        close();
      } else if (event.key === "Tab" && isOpen) {
        close();
      } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        if (!isOpen) open();
        if (search) {
          search.value += event.key;
          filterOptions();
          search.focus({ preventScroll: true });
          return;
        }
        const key = fold(event.key);
        typed = (Date.now() - typedAt < 700 ? typed : "") + key;
        typedAt = Date.now();
        const match = (text: string) => options.find((option) => option.dataset.search!.replace(/^[^\p{L}\p{N}]+/u, "").startsWith(text));
        const found = match(typed);
        if (!found) typed = key;
        focusOption(found ?? match(key), "start");
      }
    });
  });
}
