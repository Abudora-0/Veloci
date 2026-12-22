// Themed replacements for the controls the OS would otherwise draw.

import { ICONS } from "./icons";

// The <select> stays the source of truth (value and change events); a themed
// trigger and option list are drawn in its place.
export function initCustomSelect(select: HTMLSelectElement) {
  const wrap = document.createElement("div");
  wrap.className = "custom-select";
  select.before(wrap);
  wrap.append(select);
  select.classList.add("native-select-hidden");
  select.tabIndex = -1;

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "select-trigger";
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  trigger.innerHTML = `<span></span>${ICONS.caret}`;
  wrap.append(trigger);
  const label = trigger.querySelector("span")!;

  // Positioned fixed so no panel can clip it, but a modal dialog would cover
  // anything outside itself.
  const list = document.createElement("ul");
  list.className = "select-options";
  list.setAttribute("role", "listbox");
  list.hidden = true;
  (select.closest("dialog") ?? document.body).append(list);

  const syncLabel = () => {
    label.textContent = select.options[select.selectedIndex]?.textContent ?? "";
  };

  function close() {
    list.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
  }

  function open() {
    list.replaceChildren(
      ...Array.from(select.options, (option) => {
        const item = document.createElement("li");
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", String(option.value === select.value));
        item.dataset.value = option.value;
        item.textContent = option.textContent;
        if (option.value === select.value) item.classList.add("highlighted");
        return item;
      })
    );
    list.hidden = false;
    const rect = trigger.getBoundingClientRect();
    const openUp = window.innerHeight - rect.bottom < list.offsetHeight + 8;
    list.style.left = `${rect.left}px`;
    list.style.width = `${rect.width}px`;
    list.style.top = openUp ? "" : `${rect.bottom + 4}px`;
    list.style.bottom = openUp ? `${window.innerHeight - rect.top + 4}px` : "";
    trigger.setAttribute("aria-expanded", "true");
  }

  function choose(value: string) {
    select.value = value;
    select.dispatchEvent(new Event("change"));
    close();
  }

  function move(delta: number) {
    const items = Array.from(list.querySelectorAll("li"));
    const current = items.findIndex((item) => item.classList.contains("highlighted"));
    const next = Math.max(0, Math.min(items.length - 1, current + delta));
    items.forEach((item, i) => item.classList.toggle("highlighted", i === next));
    items[next]?.scrollIntoView({ block: "nearest" });
  }

  trigger.addEventListener("click", () => (list.hidden ? open() : close()));
  trigger.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !list.hidden) {
      event.stopPropagation();
      close();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (list.hidden) open();
      else move(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const highlighted = list.querySelector<HTMLElement>("li.highlighted");
      if (list.hidden) open();
      else if (highlighted) choose(highlighted.dataset.value!);
    } else if (event.key === "Tab") {
      close();
    }
  });
  list.addEventListener("click", (event) => {
    const item = (event.target as HTMLElement).closest("li");
    if (item) choose(item.dataset.value!);
  });
  document.addEventListener("click", (event) => {
    const target = event.target as Node;
    if (!wrap.contains(target) && !list.contains(target)) close();
  });
  window.addEventListener("resize", close);
  window.addEventListener(
    "scroll",
    (event) => {
      if (event.target !== list) close();
    },
    true
  );
  select.addEventListener("change", syncLabel);
  syncLabel();
}

export function initNumberStepper(input: HTMLInputElement) {
  const wrap = document.createElement("div");
  wrap.className = "number-stepper";
  input.before(wrap);
  wrap.append(input);

  function button(direction: 1 | -1) {
    const el = document.createElement("button");
    el.type = "button";
    el.tabIndex = -1;
    el.setAttribute("aria-label", direction > 0 ? "Increase" : "Decrease");
    el.innerHTML = direction > 0 ? ICONS.up : ICONS.down;
    el.addEventListener("click", () => {
      const step = Number(input.step) || 1;
      const min = input.min === "" ? -Infinity : Number(input.min);
      const max = input.max === "" ? Infinity : Number(input.max);
      const next = Math.min(max, Math.max(min, (Number(input.value) || 0) + direction * step));
      input.value = String(Math.round(next * 1000) / 1000);
      input.dispatchEvent(new Event("change"));
    });
    return el;
  }

  const buttons = document.createElement("div");
  buttons.className = "stepper-buttons";
  buttons.append(button(1), button(-1));
  wrap.append(buttons);
}

export interface MenuItem {
  label: string;
  run: () => void;
}

let openMenu: HTMLElement | null = null;

export function closeMenu() {
  openMenu?.remove();
  openMenu = null;
}

/** A themed popup menu at (x, y). "-" draws a separator. */
export function showMenu(x: number, y: number, items: (MenuItem | "-")[]) {
  closeMenu();
  const menu = document.createElement("div");
  menu.className = "menu";
  menu.setAttribute("role", "menu");
  for (const item of items) {
    if (item === "-") {
      menu.append(document.createElement("hr"));
      continue;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", "menuitem");
    button.textContent = item.label;
    button.addEventListener("click", () => {
      closeMenu();
      item.run();
    });
    menu.append(button);
  }
  menu.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const buttons = Array.from(menu.querySelectorAll("button"));
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = index + (event.key === "ArrowDown" ? 1 : -1);
    buttons[(next + buttons.length) % buttons.length]?.focus();
  });
  document.body.append(menu);
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8))}px`;
  menu.querySelector("button")?.focus();
  openMenu = menu;
}

document.addEventListener("pointerdown", (event) => {
  if (openMenu && !openMenu.contains(event.target as Node)) closeMenu();
});
window.addEventListener("resize", closeMenu);
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeMenu();
});

export function confirmDialog(title: string, body: string, action: string): Promise<boolean> {
  const dialog = document.createElement("dialog");
  dialog.className = "window confirm";
  dialog.innerHTML = `
    <form method="dialog">
      <h2></h2>
      <p></p>
      <div class="window-actions">
        <button class="btn" value="no">Cancel</button>
        <button class="btn btn-primary" value="yes"></button>
      </div>
    </form>`;
  dialog.querySelector("h2")!.textContent = title;
  dialog.querySelector("p")!.textContent = body;
  dialog.querySelector(".btn-primary")!.textContent = action;
  document.body.append(dialog);
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(dialog.returnValue === "yes");
    });
  });
}

const toastStack = document.querySelector<HTMLDivElement>("#toast-stack")!;

export function showToast(kind: "success" | "error", title: string, body?: string) {
  const toast = document.createElement("div");
  toast.title = body ?? "";
  toast.className = `toast toast-${kind}`;
  const heading = document.createElement("strong");
  heading.textContent = title;
  toast.append(heading);
  if (body) {
    const text = document.createElement("span");
    text.textContent = body;
    toast.append(text);
  }
  toastStack.replaceChildren(toast);
  setTimeout(() => toast.remove(), 5000);
}
