// Getting the browser extension in place, in Settings and in the setup guide.

import { invoke } from "@tauri-apps/api/core";
import { revealItemInDir } from "@tauri-apps/plugin-opener";

import { showToast } from "./controls";
import { setStatus } from "./engine";

interface Browser {
  id: string;
  name: string;
  page: string; // where this browser keeps its extensions
}

type Seen = Record<string, { version: string; seen: number }>;

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = "") =>
  Object.assign(document.createElement(tag), { textContent: text, className });

function button(label: string, run: () => void, className = "btn") {
  const el = Object.assign(element("button", label, className), { type: "button" });
  el.addEventListener("click", run);
  return el;
}

const copy = (text: string) =>
  navigator.clipboard.writeText(text).catch(() => showToast("error", "Couldn't use the clipboard", text));

async function withFolder(use: (path: string) => unknown) {
  try {
    await use(await invoke<string>("extension_dir"));
  } catch (err) {
    showToast("error", "Couldn't find the extension folder", String(err));
  }
}

export function extensionSetup(root: HTMLElement) {
  const list = element("ul", "", "browsers");
  const steps = element("div", "", "setup-steps");
  steps.hidden = true;
  root.replaceChildren(list, steps);

  let browsers: Browser[] = [];
  let waiting: { id: string; since: number } | null = null;
  const states = new Map<string, HTMLElement>();
  const progress = element("p", "", "setup-progress");
  progress.setAttribute("role", "status");

  function setUp(browser: Browser) {
    void copy(browser.page);
    invoke("open_browser", { id: browser.id }).catch((err) => showToast("error", `Couldn't open ${browser.name}`, String(err)));
    // A second of slack: the two clocks count in whole seconds.
    waiting = { id: browser.id, since: Math.floor(Date.now() / 1000) - 1 };

    const address = element("li");
    address.append(
      `In ${browser.name}, click the address bar, paste and press Enter. `,
      element("code", browser.page),
      " is already copied."
    );
    const folder = element("li", "Drag the Veloci extension folder onto that page, or press Load unpacked and choose it.");
    const tools = element("div", "", "setup-tools");
    tools.append(
      button("Show the folder", () => void withFolder(revealItemInDir)),
      button("Copy folder path", () => void withFolder(async (path) => (await copy(path), setStatus("Folder path copied."))))
    );
    folder.append(tools);
    const order = element("ol");
    order.append(address, element("li", "Turn on Developer mode."), folder);
    progress.textContent = `Waiting for ${browser.name}…`;
    progress.classList.remove("good");
    steps.replaceChildren(order, progress);
    steps.hidden = false;
  }

  async function check() {
    if (!root.offsetParent) return; // not on screen
    const seen = await invoke<Seen>("extension_status").catch(() => ({}) as Seen);
    for (const [id, state] of states) {
      state.textContent = seen[id] ? "Extension added" : "Not added";
      state.classList.toggle("good", id in seen);
    }
    if (waiting && seen[waiting.id]?.seen >= waiting.since) {
      progress.textContent = "Connected. The extension is ready.";
      progress.classList.add("good");
      waiting = null;
    }
  }

  async function show() {
    browsers = (await invoke<Browser[]>("browsers").catch(() => [])) ?? [];
    states.clear();
    list.replaceChildren(
      ...browsers.map((browser) => {
        const row = element("li");
        const state = element("span", "Not added");
        states.set(browser.id, state);
        row.append(element("strong", browser.name), state, button("Set up", () => setUp(browser)));
        return row;
      })
    );
    if (!browsers.length) list.replaceChildren(element("li", "No Chrome, Edge or Brave was found on this PC."));
    await check();
  }

  setInterval(() => void check(), 1500);
  return { show };
}
