// "Change link": a fresh address for a download whose old one stopped working.

import { getCurrentWindow } from "@tauri-apps/api/window";

import { start } from "./actions";
import { linksIn } from "./add";
import { showToast } from "./controls";
import { Download, downloads, EngineRecord, merge, nameOf } from "./downloads";
import { $, fire } from "./engine";
import { forgetRow, refresh, select } from "./table";

type Hints = Record<string, unknown>;

const dialog = $<HTMLDialogElement>("#relink-dialog");
const input = $<HTMLInputElement>("#relink-url");
const save = $<HTMLButtonElement>("#relink-save");

let target = "";
let hints: Hints = {}; // what the browser said about the new link

function check() {
  save.disabled = !linksIn(input.value).length;
}

export function openRelink(download: Download) {
  target = download.url;
  hints = {};
  $("#relink-name").textContent = nameOf(download);
  input.value = "";
  check();
  dialog.showModal();
  input.focus();
}

/** While the window is open, a link sent by the browser is the new link. */
export function takeForRelink(item: { url: string }): boolean {
  if (!dialog.open) return false;
  const { url, ...rest } = item;
  input.value = url;
  hints = rest;
  check();
  try {
    void getCurrentWindow().setFocus().catch(() => {});
  } catch {
    // not running inside Tauri
  }
  return true;
}

export function relinked(url: string, record: EngineRecord) {
  const dir = downloads.get(url)?.destDir ?? undefined;
  downloads.delete(url);
  forgetRow(url);
  merge(record);
  refresh();
  select([record.url]);
  void start([downloads.get(record.url)!], { dir, hints: { [record.url]: hints } });
}

export const relinkFailed = (error: string) => showToast("error", "Couldn't change the link", error);

input.addEventListener("input", () => {
  hints = {};
  check();
});
$("#relink-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const [url] = linksIn(input.value);
  if (!url) return;
  dialog.close();
  if (url === target) void start([downloads.get(target)!], { hints: { [url]: hints } });
  else fire({ cmd: "relink", url: target, new_url: url, hints: { [url]: hints } });
});
$("#relink-cancel").addEventListener("click", () => dialog.close());
