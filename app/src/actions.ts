// What can be done to downloads: from the toolbar, the row, or the right-click menu.

import { invoke } from "@tauri-apps/api/core";
import { openPath, openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";

import { closeMenu, confirmDialog, MenuItem, showMenu, showToast } from "./controls";
import { canStart, Download, downloads, hasFailed, isActive, isWaiting } from "./downloads";
import { $, fire, plural, setStatus } from "./engine";
import { openRelink } from "./relink";
import { saveSettings, settings } from "./settings";
import { changed, clearProgress, isFailedView, rowAt, selected, selection, select, targets } from "./table";

const urlsOf = (list: Download[]) => list.map((d) => d.url);

/** The folder new downloads go to: the user's choice, else Windows' own. */
export async function downloadDir(): Promise<string> {
  if (!settings.destDir) {
    settings.destDir = await invoke<string>("default_download_dir").catch(() => "");
    saveSettings();
  }
  return settings.destDir;
}

export async function start(
  list: Download[],
  { dir, quality = settings.quality, hints }: { dir?: string; quality?: string; hints?: Record<string, unknown> } = {}
) {
  const startable = list.filter((d) => !isActive(d));
  const dest_dir = dir || (await downloadDir());
  if (!startable.length) return;
  if (!dest_dir) {
    showToast("error", "No download folder", "Choose one in Settings.");
    return;
  }
  for (const d of startable) {
    d.waiting = true;
    d.error = null;
    if (d.status !== "paused") clearProgress(d);
    changed(d, true);
  }
  fire({ cmd: "download", urls: urlsOf(startable), dest_dir, quality, hints });
}

/** Without a selection this starts what is waiting, and retries only in the Failed view. */
export const startTargets = () => start(targets().filter(selected.size || isFailedView() ? canStart : isWaiting));

export function pauseTargets() {
  const running = targets().filter(isActive);
  if (running.length) fire({ cmd: "pause", urls: urlsOf(running) });
}

export const startAllWaiting = () => start([...downloads.values()].filter(isWaiting));
export const pauseAll = () => fire({ cmd: "pause" });

export function remove(list: Download[], forget = false) {
  const idle = list.filter((d) => d.status !== "downloading");
  if (idle.length < list.length) setStatus("Downloads in progress stay in the list. Cancel them first.");
  if (idle.length) fire({ cmd: "remove", urls: urlsOf(idle), forget });
}

async function forget(list: Download[]) {
  const confirmed = await confirmDialog(
    `Forget ${plural(list.length, "download")}?`,
    "They leave the list and Veloci no longer remembers downloading them, so grabbing the same site again lists them as new. Files on disk are kept.",
    "Forget"
  );
  if (confirmed) remove(list, true);
}

async function deleteFiles(list: Download[]) {
  const confirmed = await confirmDialog(
    `Delete ${list.length === 1 ? "this file" : `${list.length} files`}?`,
    "They move to the Recycle Bin and leave the list.",
    "Delete"
  );
  if (!confirmed) return;
  try {
    await invoke("recycle", { paths: list.map((d) => d.destPath) });
    remove(list);
  } catch (err) {
    showToast("error", "Couldn't delete", String(err));
  }
}

const removeItems = (list: Download[]): MenuItem[] => [
  { label: list.length === 1 ? "Remove from list" : `Remove ${list.length} from list`, run: () => remove(list) },
  { label: "Remove and forget…", run: () => void forget(list) },
];

function copy(text: string, what: string) {
  navigator.clipboard.writeText(text).then(
    () => setStatus(`${what} copied.`),
    () => setStatus("Couldn't use the clipboard.")
  );
}

export function reveal(download: Download) {
  revealItemInDir(download.destPath!).catch(() =>
    showToast("error", "Couldn't find the file", "It may have been moved or deleted.")
  );
}

export function open(download: Download) {
  openPath(download.destPath!).catch(() =>
    showToast("error", "Couldn't open the file", "It may have been moved or deleted.")
  );
}

function rowMenu(x: number, y: number, clicked: Download) {
  if (!selected.has(clicked.url)) select([clicked.url]);
  const list = selection();
  const startable = list.filter(canStart);
  const running = list.filter(isActive);
  const stoppable = list.filter((d) => isActive(d) || d.status === "paused");
  const items: (MenuItem | "-")[] = [];

  if (list.length === 1 && clicked.status === "done" && clicked.destPath) {
    items.push({ label: "Open", run: () => open(clicked) });
    items.push({ label: "Show in folder", run: () => reveal(clicked) });
  }
  if (startable.length) {
    items.push({ label: startable.every(hasFailed) ? "Try again" : "Start", run: () => void start(startable) });
  }
  if (running.length) items.push({ label: "Pause", run: () => fire({ cmd: "pause", urls: urlsOf(running) }) });
  if (stoppable.length) {
    items.push({ label: "Cancel download", run: () => fire({ cmd: "cancel", urls: urlsOf(stoppable) }) });
  }
  items.push("-");
  if (list.length === 1 && canStart(clicked)) {
    items.push({ label: "Change link…", run: () => openRelink(clicked) });
  }
  if (list.length === 1 && (clicked.waiting || clicked.status === "queued" || clicked.status === "paused")) {
    const move = (where: "first" | "up" | "down") => () => fire({ cmd: "move", url: clicked.url, where });
    items.push("-");
    items.push({ label: "Move to front of queue", run: move("first") });
    items.push({ label: "Move up in queue", run: move("up") });
    items.push({ label: "Move down in queue", run: move("down") });
    items.push("-");
  }
  if (list.length === 1) {
    items.push({
      label: "Open web page",
      run: () => void openUrl(clicked.url).catch(() => showToast("error", "Couldn't open the page", clicked.url)),
    });
    if (clicked.error) items.push({ label: "Copy error details", run: () => copy(clicked.error!, "Error details") });
  }
  items.push({
    label: list.length === 1 ? "Copy link" : `Copy ${list.length} links`,
    run: () => copy(urlsOf(list).join("\n"), list.length === 1 ? "Link" : "Links"),
  });
  items.push("-", ...removeItems(list));
  const onDisk = list.filter((d) => d.status === "done" && d.destPath);
  if (onDisk.length) {
    items.push({ label: onDisk.length === 1 ? "Delete file…" : `Delete ${onDisk.length} files…`, run: () => void deleteFiles(onDisk) });
  }
  showMenu(x, y, items);
}

const rows = $("#rows");

rows.addEventListener("click", (event) => {
  const action = (event.target as HTMLElement).closest<HTMLElement>("button")?.dataset.action;
  const download = rowAt(event.target);
  if (!action || !download) return;
  if (action === "start") void start([download]);
  else if (action === "pause") fire({ cmd: "pause", urls: [download.url] });
  else reveal(download);
});

rows.addEventListener("dblclick", (event) => {
  const download = rowAt(event.target);
  if (!download || (event.target as HTMLElement).closest("button, input")) return;
  if (download.status === "done" && download.destPath) open(download);
  else if (isActive(download)) fire({ cmd: "pause", urls: [download.url] });
  else void start([download]);
});

rows.addEventListener("contextmenu", (event) => {
  const download = rowAt(event.target);
  if (!download) return;
  event.preventDefault();
  rowMenu(event.clientX, event.clientY, download);
});

$("#table").addEventListener("scroll", closeMenu);
$("#start-btn").addEventListener("click", () => void startTargets());
$("#pause-btn").addEventListener("click", pauseTargets);
$("#remove-btn").addEventListener("click", (event) => {
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
  showMenu(box.left, box.bottom + 4, removeItems(selection()));
});
$("#d-open").addEventListener("click", () => open(selection()[0]));
$("#d-reveal").addEventListener("click", () => reveal(selection()[0]));
$("#d-copy").addEventListener("click", () => copy(selection()[0].url, "Link"));
