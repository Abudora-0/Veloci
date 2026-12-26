// What happens when downloads finish: the "Download complete" window, and the
// action chosen for when the whole queue is done.

import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { open, reveal } from "./actions";
import { showMenu, showToast } from "./controls";
import { Download, nameOf } from "./downloads";
import { $, setStatus } from "./engine";
import { saveSettings, settings } from "./settings";

type Action = "nothing" | "shutdown" | "sleep" | "hibernate" | "exit";

const ACTIONS: Record<Action, { label: string; countdown: string }> = {
  nothing: { label: "do nothing", countdown: "" },
  shutdown: { label: "shut down", countdown: "Shutting down" },
  sleep: { label: "sleep", countdown: "Going to sleep" },
  hibernate: { label: "hibernate", countdown: "Hibernating" },
  exit: { label: "close Veloci", countdown: "Closing Veloci" },
};
const SECONDS = 60;

// Not saved: shutting the PC down has to be asked for each time.
let action: Action = "nothing";
let timer = 0;

const button = $<HTMLButtonElement>("#finish-btn");
const countdown = $<HTMLDialogElement>("#countdown-dialog");
const done = $<HTMLDialogElement>("#done-dialog");
let finished: Download | null = null;

function choose(next: Action) {
  action = next;
  button.textContent = `When finished: ${ACTIONS[next].label}`;
  button.classList.toggle("armed", next !== "nothing");
}

function run() {
  clearInterval(timer);
  const chosen = action;
  countdown.close();
  choose("nothing");
  invoke("power", { action: chosen }).catch((err) => showToast("error", "Couldn't do that", String(err)));
}

// A hidden page's timers are slowed to a crawl, and the user needs the chance
// to cancel, so the window has to come forward.
async function comeForward() {
  try {
    const window = getCurrentWindow();
    await window.show();
    await window.unminimize();
    await window.setFocus();
  } catch {
    // not running inside Tauri
  }
}

/** Called when the queue has nothing left to do. */
export function queueFinished() {
  if (action === "nothing" || countdown.open) return;
  done.close();
  void comeForward();
  let left = SECONDS;
  const show = () => ($("#countdown-heading").textContent = `${ACTIONS[action].countdown} in ${left} seconds`);
  show();
  countdown.showModal();
  timer = setInterval(() => {
    left -= 1;
    if (left <= 0) run();
    else show();
  }, 1000);
}

/** One download finished. Only one window at a time, so a batch doesn't pile up. */
export function downloadFinished(download: Download) {
  if (!settings.doneWindow || action !== "nothing" || document.querySelector("dialog[open]")) return;
  finished = download;
  $("#done-name").textContent = nameOf(download);
  $("#done-path").textContent = download.destPath ?? "";
  $<HTMLInputElement>("#done-again").checked = false;
  done.showModal();
}

button.addEventListener("click", () => {
  const box = button.getBoundingClientRect();
  showMenu(
    box.left,
    box.top,
    (Object.keys(ACTIONS) as Action[]).map((key) => ({
      label: ACTIONS[key].label.replace(/^./, (c) => c.toUpperCase()),
      run: () => choose(key),
    }))
  );
});

$("#countdown-now").addEventListener("click", run);
// Closing the window any other way, Escape included, calls it off.
countdown.addEventListener("close", () => {
  if (action === "nothing") return;
  clearInterval(timer);
  choose("nothing");
  setStatus("Cancelled. Veloci will do nothing when downloads finish.");
});
$("#countdown-cancel").addEventListener("click", () => countdown.close());

$("#done-open").addEventListener("click", () => {
  done.close();
  if (finished) open(finished);
});
$("#done-reveal").addEventListener("click", () => {
  done.close();
  if (finished) reveal(finished);
});
$("#done-close").addEventListener("click", () => done.close());
done.addEventListener("close", () => {
  if (!$<HTMLInputElement>("#done-again").checked) return;
  settings.doneWindow = false;
  $<HTMLInputElement>("#done-window").checked = false;
  saveSettings();
});

choose("nothing");
