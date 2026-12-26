// The first-run guide: four short steps, also reachable from Settings.

import { openUrl } from "@tauri-apps/plugin-opener";

import { downloadDir } from "./actions";
import { pickFolder } from "./add";
import { showToast } from "./controls";
import { $, fire } from "./engine";
import { extensionSetup } from "./extension";
import { showProxyResult } from "./preferences";
import { saveSettings, settings } from "./settings";

const dialog = $<HTMLDialogElement>("#setup-dialog");
const folder = $<HTMLInputElement>("#setup-folder");
const steps = dialog.querySelectorAll<HTMLElement>("[data-step]");
let extension: ReturnType<typeof extensionSetup> | null = null;
let at = 0;

function go(step: number) {
  at = step;
  steps.forEach((section, i) => (section.hidden = i !== at));
  const last = at === steps.length - 1;
  $("#setup-count").textContent = `${at + 1} of ${steps.length}`;
  $("#setup-back").hidden = at === 0;
  $("#setup-skip").hidden = last;
  $("#setup-next").textContent = last ? "Finish" : "Next";
  // It only polls while it can be seen, so look again on arriving.
  if (steps[at].contains($("#setup-extension"))) void extension!.show();
}

export async function openSetup() {
  extension ??= extensionSetup($("#setup-extension"));
  showProxyResult("");
  go(0);
  dialog.showModal();
  folder.value = await downloadDir();
}

function saveFolder() {
  settings.destDir = folder.value.trim();
  saveSettings();
}

// Finishing, skipping and Escape all mean it has been seen.
dialog.addEventListener("close", () => {
  settings.setupDone = true;
  saveSettings();
});
$("#setup-next").addEventListener("click", () => (at === steps.length - 1 ? dialog.close() : go(at + 1)));
$("#setup-back").addEventListener("click", () => go(at - 1));
folder.addEventListener("change", saveFolder);
// Enter would otherwise press Skip.
folder.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  saveFolder();
  go(1);
});
$("#setup-browse").addEventListener("click", async () => {
  const picked = await pickFolder(folder.value);
  if (!picked) return;
  folder.value = picked;
  saveFolder();
});
$("#setup-warp").addEventListener("click", () => {
  openUrl("https://one.one.one.one").catch((err) => showToast("error", "Couldn't open the page", String(err)));
});
$("#setup-proxy-test").addEventListener("click", () => {
  showProxyResult("Checking…");
  fire({ cmd: "test_proxy" });
});
