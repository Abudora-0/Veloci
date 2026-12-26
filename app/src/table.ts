// The table of downloads: filtering, sorting, selection, rows, and the panel
// below it for the selected download.

import {
  Category,
  Download,
  categoryOf,
  downloads,
  extensionOf,
  hasFailed,
  hostOf,
  isActive,
  isWaiting,
  nameOf,
  NO_PROGRESS,
} from "./downloads";
import { $, fire, plural } from "./engine";
import { formatBytes, formatDuration, ordinal, parseHumanBytes } from "./format";
import { ICONS } from "./icons";

export type Filter = "all" | "unfinished" | "finished" | "failed" | Category;
type SortKey = "name" | "size" | "progress";

const PAGE_SIZE = 200;

export const selected = new Set<string>();
let filter: Filter = "all";
let search = "";
let page = 1;
let sort: { key: SortKey; down: boolean } | null = null;
let anchor: string | null = null; // where a shift-click range starts
let listed: Download[] = [];
let listStale = true;
let statsStale = true;

const rowsEl = $<HTMLDivElement>("#rows");
const selectAllBox = $<HTMLInputElement>("#select-all");
const detailsEl = $("#details");

export const visible = () => listed;
export const selection = () => [...selected].map((url) => downloads.get(url)!);
/** What a toolbar button acts on: the selection, or else everything in view. */
export const targets = () => (selected.size ? selection() : listed);

// ---- rows ----------------------------------------------------------------------

interface Row {
  el: HTMLDivElement;
  image: string;
  action: string;
}
const rows = new Map<string, Row>();

function createRow(url: string): Row {
  const el = document.createElement("div");
  el.className = "row";
  el.dataset.url = url;
  el.innerHTML = `
    <input type="checkbox" tabindex="-1" aria-label="Select" />
    <div class="cell-name">
      <div class="thumb"></div>
      <div><span class="name"></span><span class="from"></span></div>
    </div>
    <span class="cell-size"></span>
    <div class="cell-progress"><div class="bar"><div></div></div><span></span></div>
    <span class="cell-speed"></span>
    <span class="cell-left"></span>
    <button type="button" class="icon-btn" tabindex="-1"></button>`;
  const row = { el, image: "", action: "" };
  rows.set(url, row);
  return row;
}

export function forgetRow(url: string) {
  rows.delete(url);
  selected.delete(url);
  askedPreviews.delete(url);
}

// Sites often refuse to show their thumbnail outside their own pages.
const brokenImages = new Set<string>();
const askedPreviews = new Set<string>();
let previewsToAsk: string[] = [];

function imageOf(download: Download): string {
  for (const image of [download.preview, download.thumbnail]) {
    if (image && !brokenImages.has(image)) return image;
  }
  if (download.status === "done" && !askedPreviews.has(download.url)) {
    askedPreviews.add(download.url);
    previewsToAsk.push(download.url);
  }
  return "";
}

function fillThumb(box: HTMLElement, download: Download, image: string) {
  if (!image) {
    const extension = extensionOf(download.destPath ?? download.title);
    box.innerHTML = ICONS[categoryOf(download)];
    if (extension) box.append(Object.assign(document.createElement("small"), { textContent: extension }));
    return;
  }
  const img = document.createElement("img");
  img.alt = "";
  img.loading = "lazy";
  img.src = image;
  img.addEventListener("error", () => {
    brokenImages.add(image);
    changed(download);
  });
  box.replaceChildren(img);
}

export function progressText(download: Download): string {
  const percent = download.percent == null ? "" : `${Math.floor(download.percent)}%`;
  if (download.waiting) return download.place ? `Waiting, ${ordinal(download.place)} in line` : "Waiting for a free slot";
  switch (download.status) {
    case "downloading":
      if (download.downloaded == null) return "Starting";
      return percent || formatBytes(parseHumanBytes(download.downloaded));
    case "done":
      return "Finished";
    case "queued":
      return "Not started";
    case "paused":
      return percent ? `Paused at ${percent}` : "Paused";
    case "cancelled":
      return "Cancelled";
    case "failed":
      return download.error?.split("\n")[0] || "Download failed";
  }
}

export function speedOf(download: Download): number {
  return download.status === "downloading" ? parseHumanBytes(download.speed) ?? 0 : 0;
}

const sizeOf = (d: Download) => d.filesize ?? parseHumanBytes(d.total);

const timeLeft = (d: Download) => (d.status === "downloading" && d.eta?.includes(":") ? d.eta.replace(/^0(?=\d)/, "") : "");

const ACTIONS: Record<string, [label: string, icon: string]> = {
  pause: ["Pause", ICONS.pause],
  start: ["Start", ICONS.start],
  reveal: ["Show in folder", ICONS.folder],
};

function actionOf(download: Download): string {
  if (isActive(download)) return "pause";
  return download.status === "done" ? "reveal" : "start";
}

// textContent throughout: titles come from other people's pages.
function renderRow(download: Download, row: Row) {
  const { el } = row;
  const state = download.waiting ? "waiting" : download.status;
  el.dataset.state = state;
  const isSelected = selected.has(download.url);
  el.classList.toggle("selected", isSelected);
  el.setAttribute("aria-selected", String(isSelected));
  el.querySelector("input")!.checked = isSelected;

  const name = el.querySelector<HTMLElement>(".name")!;
  name.textContent = nameOf(download);
  name.title = nameOf(download);
  const from = [hostOf(download.url), formatDuration(download.duration)].filter(Boolean).join(", ");
  el.querySelector(".from")!.textContent = from;
  el.querySelector(".cell-size")!.textContent = formatBytes(sizeOf(download));

  const image = imageOf(download);
  const key = image || `${categoryOf(download)} ${extensionOf(download.destPath ?? download.title)}`;
  if (key !== row.image) {
    row.image = key;
    fillThumb(el.querySelector(".thumb")!, download, image);
  }

  const bar = el.querySelector<HTMLElement>(".bar")!;
  bar.hidden = state !== "downloading" && !(state === "paused" && download.percent != null);
  bar.classList.toggle("unknown", state === "downloading" && download.percent == null);
  (bar.firstElementChild as HTMLElement).style.width = download.percent == null ? "" : `${download.percent}%`;
  const text = bar.nextElementSibling as HTMLElement;
  text.textContent = progressText(download);
  text.title = download.error ?? "";

  const speed = speedOf(download);
  el.querySelector(".cell-speed")!.textContent = speed ? `${formatBytes(speed)}/s` : "";
  el.querySelector(".cell-left")!.textContent = timeLeft(download);

  const action = actionOf(download);
  if (action !== row.action) {
    row.action = action;
    const button = el.querySelector("button")!;
    const [label, icon] = ACTIONS[action];
    button.dataset.action = action;
    button.title = label;
    button.setAttribute("aria-label", label);
    button.innerHTML = icon;
  }
}

// ---- the list ------------------------------------------------------------------

function matches(d: Download): boolean {
  if (filter === "unfinished" && !isActive(d) && !isWaiting(d)) return false;
  if (filter === "finished" && d.status !== "done") return false;
  if (filter === "failed" && !hasFailed(d)) return false;
  if (!["all", "unfinished", "finished", "failed"].includes(filter) && categoryOf(d) !== filter) return false;
  return !search || `${nameOf(d)} ${d.url}`.toLowerCase().includes(search);
}

const RANK = { downloading: 0, waiting: 1, paused: 2, queued: 3, failed: 4, cancelled: 5, done: 6 };

function compare(a: Download, b: Download): number {
  let result = 0;
  if (sort?.key === "name") result = nameOf(a).localeCompare(nameOf(b), undefined, { numeric: true });
  else if (sort?.key === "size") result = (sizeOf(a) ?? 0) - (sizeOf(b) ?? 0);
  else if (sort?.key === "progress") {
    result = RANK[a.waiting ? "waiting" : a.status] - RANK[b.waiting ? "waiting" : b.status];
  }
  return (sort?.down ? -result : result) || a.order - b.order;
}

const pageCount = () => Math.max(1, Math.ceil(listed.length / PAGE_SIZE));

const EMPTY: Partial<Record<Filter, string>> = {
  unfinished: "Nothing is waiting to download.",
  finished: "Nothing has finished yet.",
  failed: "No failed downloads.",
};

function renderList() {
  listStale = false;
  listed = [...downloads.values()].filter(matches).sort(compare);
  page = Math.max(1, Math.min(page, pageCount()));
  const start = (page - 1) * PAGE_SIZE;
  const shown = listed.slice(start, start + PAGE_SIZE);
  // Only this page's rows are in the document, so a long list costs no layout.
  const elements = shown.map((d) => {
    const row = rows.get(d.url) ?? createRow(d.url);
    renderRow(d, row);
    return row.el;
  });
  if (elements.length !== rowsEl.children.length || elements.some((el, i) => rowsEl.children[i] !== el)) {
    rowsEl.replaceChildren(...elements);
  }

  $("#pager").hidden = listed.length <= PAGE_SIZE;
  $("#page-info").textContent = `${start + 1} to ${start + shown.length} of ${listed.length}`;
  $<HTMLButtonElement>("#page-prev").disabled = page <= 1;
  $<HTMLButtonElement>("#page-next").disabled = page >= pageCount();

  $("#empty").hidden = shown.length > 0;
  $("#empty-add").hidden = downloads.size > 0;
  $("#empty-text").textContent =
    downloads.size === 0
      ? "Paste a link to download a video, a file, or everything on a page."
      : search
        ? "Nothing matches your search."
        : EMPTY[filter] ?? "Nothing here yet.";
}

function renderStats() {
  statsStale = false;
  const counts: Record<string, number> = { all: downloads.size, unfinished: 0, finished: 0, failed: 0 };
  let speed = 0;
  let active = 0;
  for (const d of downloads.values()) {
    const category = categoryOf(d);
    counts[category] = (counts[category] ?? 0) + 1;
    if (d.status === "done") counts.finished += 1;
    else if (hasFailed(d)) counts.failed += 1;
    else counts.unfinished += 1;
    if (d.status === "downloading") active += 1;
    speed += speedOf(d);
  }
  for (const item of document.querySelectorAll<HTMLElement>(".nav-item")) {
    const count = counts[item.dataset.filter!] ?? 0;
    item.querySelector(".count")!.textContent = count ? String(count) : "";
    if (item.dataset.optional != null) item.hidden = count === 0 && filter !== item.dataset.filter;
  }
  $("#stat-active").textContent = active ? `${active} downloading` : "";
  $("#stat-speed").textContent = active ? `${formatBytes(speed)}/s` : "";

  const pool = targets();
  const all = selected.size ? "" : " all";
  $("#start-label").textContent = `Start${all}`;
  $("#pause-label").textContent = `Pause${all}`;
  $<HTMLButtonElement>("#start-btn").disabled = !pool.some(filter === "failed" || selected.size ? (d) => isWaiting(d) || hasFailed(d) : isWaiting);
  $<HTMLButtonElement>("#pause-btn").disabled = !pool.some(isActive);
  $<HTMLButtonElement>("#remove-btn").disabled = selected.size === 0;

  const inView = listed.filter((d) => selected.has(d.url)).length;
  selectAllBox.checked = inView > 0 && inView === listed.length;
  selectAllBox.indeterminate = inView > 0 && inView < listed.length;
  renderDetails();
}

export const isFailedView = () => filter === "failed";

// ---- the panel for the selected download ------------------------------------------

let detailsKey = "";

function renderMap(download: Download) {
  const map = $("#d-map");
  const cells = download.map;
  map.hidden = !cells || download.status === "done";
  if (!cells || map.hidden) return;
  if (map.children.length !== cells.length) {
    map.replaceChildren(...cells.map(() => document.createElement("i")));
  }
  cells.forEach((percent, i) => (map.children[i] as HTMLElement).style.setProperty("--done", `${percent}%`));
}

function fact(id: string, value: string) {
  const el = $(id);
  el.textContent = value;
  el.title = value;
  el.parentElement!.hidden = !value;
}

function renderDetails() {
  const list = selection();
  const download = list.length === 1 ? list[0] : null;
  detailsEl.hidden = !download;
  $("#selection-info").textContent =
    list.length > 1
      ? `${list.length} selected, ${formatBytes(list.reduce((sum, d) => sum + (sizeOf(d) ?? 0), 0))}`
      : "";
  if (!download) return;

  const image = imageOf(download);
  const key = `${download.url} ${image || categoryOf(download)}`;
  if (key !== detailsKey) {
    detailsKey = key;
    fillThumb($("#d-thumb"), download, image);
  }
  $("#d-name").textContent = nameOf(download);
  $("#d-name").title = nameOf(download);

  const failed = hasFailed(download);
  const parts = [progressText(download)];
  if (download.status === "downloading" && !download.waiting) {
    const done = formatBytes(parseHumanBytes(download.downloaded));
    const total = formatBytes(sizeOf(download));
    if (done && total) parts.push(`${done} of ${total}`);
    if (download.connections) parts.push(plural(download.connections, "connection"));
  }
  $("#d-state").textContent = parts.join(", ");
  $("#d-state").classList.toggle("bad", failed && download.status === "failed");
  renderMap(download);

  fact("#d-address", download.url);
  fact("#d-folder", download.destPath ?? download.destDir ?? "");
  $("#d-open").hidden = $("#d-reveal").hidden = download.status !== "done" || !download.destPath;
}

// ---- keeping the page up to date ----------------------------------------------------

/** Call after changing a download. moved: it may belong elsewhere in the list now. */
export function changed(download: Download, moved = false) {
  statsStale = true;
  if (moved) listStale = true;
  const row = rows.get(download.url);
  if (row?.el.isConnected) renderRow(download, row);
}

export function refresh() {
  renderList();
  renderStats();
}

export function clearProgress(download: Download) {
  Object.assign(download, NO_PROGRESS);
}

// Events arrive in bursts (a scan adds hundreds of rows), so the list and the
// totals are drawn a few times a second instead of once per event.
setInterval(() => {
  if (listStale) renderList();
  if (statsStale) renderStats();
  if (previewsToAsk.length) {
    fire({ cmd: "preview", urls: previewsToAsk });
    previewsToAsk = [];
  }
}, 200);

// ---- selection ------------------------------------------------------------------------

export function select(urls: string[]) {
  selected.clear();
  for (const url of urls) selected.add(url);
  anchor = urls[0] ?? null;
  refresh();
}

function clickRow(url: string, event: MouseEvent, toggle: boolean) {
  const from = listed.findIndex((d) => d.url === anchor);
  const to = listed.findIndex((d) => d.url === url);
  if (event.shiftKey && from >= 0) {
    if (!event.ctrlKey) selected.clear();
    for (const d of listed.slice(Math.min(from, to), Math.max(from, to) + 1)) selected.add(d.url);
  } else {
    if (toggle && selected.has(url)) selected.delete(url);
    else {
      if (!toggle) selected.clear();
      selected.add(url);
    }
    anchor = url;
  }
  refresh();
}

/** Arrow keys: move the selection by one row. */
export function moveSelection(delta: number, extend: boolean) {
  if (!listed.length) return;
  const urls = listed.map((d) => d.url);
  const last = [...selected].pop();
  const index = last ? urls.indexOf(last) : -1;
  const next = urls[Math.max(0, Math.min(urls.length - 1, index < 0 ? 0 : index + delta))];
  if (!extend) selected.clear();
  selected.delete(next);
  selected.add(next);
  anchor = next;
  refresh();
  rows.get(next)?.el.scrollIntoView({ block: "nearest" });
}

export function rowAt(target: EventTarget | null): Download | undefined {
  const url = (target as HTMLElement).closest<HTMLElement>(".row")?.dataset.url;
  return url ? downloads.get(url) : undefined;
}

rowsEl.addEventListener("click", (event) => {
  const target = event.target as HTMLElement;
  const download = rowAt(target);
  if (!download || target.closest("button")) return;
  clickRow(download.url, event, target instanceof HTMLInputElement || event.ctrlKey);
});

selectAllBox.addEventListener("change", () => select(selectAllBox.checked ? listed.map((d) => d.url) : []));

export function setFilter(next: Filter) {
  filter = next;
  page = 1;
  selected.clear();
  for (const item of document.querySelectorAll<HTMLElement>(".nav-item")) {
    item.setAttribute("aria-current", String(item.dataset.filter === next));
  }
  refresh();
  rowsEl.parentElement!.scrollTop = 0;
}

$("#nav").addEventListener("click", (event) => {
  const item = (event.target as HTMLElement).closest<HTMLElement>(".nav-item");
  if (item) setFilter(item.dataset.filter as Filter);
});

$("#search").addEventListener("input", (event) => {
  search = (event.target as HTMLInputElement).value.trim().toLowerCase();
  page = 1;
  selected.clear(); // never act on rows the search has hidden
  refresh();
});

$("#table-head").addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest<HTMLElement>("button[data-sort]");
  if (!button) return;
  const key = button.dataset.sort as SortKey;
  if (sort?.key !== key) sort = { key, down: key === "size" };
  else if (sort.down === (key === "size")) sort = { key, down: !sort.down };
  else sort = null;
  for (const other of document.querySelectorAll<HTMLElement>("button[data-sort]")) {
    const on = other.dataset.sort === sort?.key;
    other.parentElement!.setAttribute("aria-sort", on ? (sort!.down ? "descending" : "ascending") : "none");
  }
  refresh();
});

$("#page-prev").addEventListener("click", () => {
  page -= 1;
  refresh();
});
$("#page-next").addEventListener("click", () => {
  page += 1;
  refresh();
});
