// The "Add download" and "Grab a site" windows, and links sent by the browser.

import { invoke } from "@tauri-apps/api/core";

import { downloadDir, start } from "./actions";
import { showToast } from "./controls";
import { create, downloads, EngineRecord, isActive, merge, Status } from "./downloads";
import { $, fire, plural, send, setStatus } from "./engine";
import { formatBytes, formatDuration } from "./format";
import { takeForRelink } from "./relink";
import { settings } from "./settings";
import { changed, refresh, select, setFilter } from "./table";

export interface Analysis {
  url: string;
  kind: "video" | "file" | "gallery";
  title: string | null;
  duration: number | null;
  thumbnail: string | null;
  filesize: number | null;
  qualities: { height: number; filesize: number | null }[];
  status: Status | null;
  count: number; // files in an album
}

type Hints = Record<string, unknown>;

export const linksIn = (text: string) => [...new Set(text.match(/https?:\/\/[^\s"'<>]+/gi) ?? [])];

export async function pickFolder(current: string): Promise<string | null> {
  // Calls the dialog plugin directly; its npm package only wraps this invoke.
  try {
    return await invoke<string | null>("plugin:dialog|open", {
      options: { directory: true, multiple: false, title: "Choose the download folder", defaultPath: current || undefined },
    });
  } catch (err) {
    showToast("error", "Couldn't open the folder picker", String(err));
    return null;
  }
}

// ---- add download -------------------------------------------------------------------

const dialog = $<HTMLDialogElement>("#add-dialog");
const input = $<HTMLInputElement>("#add-url");
const folder = $<HTMLInputElement>("#add-folder");
const qualities = $("#add-qualities");

let urls: string[] = [];
let hints: Hints = {};
let analysis: Analysis | null = null;
let quality = "best";
let picked: string | null = null; // chosen by hand for the links now in the window
let typing = 0;

function option(value: string, label: string, size: number | null) {
  const el = document.createElement("label");
  const radio = Object.assign(document.createElement("input"), { type: "radio", name: "quality", value });
  radio.checked = value === quality;
  radio.addEventListener("change", () => (quality = picked = value));
  const detail = Object.assign(document.createElement("small"), { textContent: formatBytes(size) });
  el.append(radio, label, detail);
  return el;
}

function showQualities(list: Analysis["qualities"]) {
  const offered = ["best", "audio", ...list.map((q) => `${q.height}p`)];
  const wanted = picked ?? settings.quality;
  quality = offered.includes(wanted) ? wanted : "best";
  qualities.replaceChildren(
    option("best", "Best available", null),
    ...list.map((q) => option(`${q.height}p`, `${q.height}p`, q.filesize)),
    option("audio", "Sound only", null)
  );
  $("#add-quality-field").hidden = false;
}

const COMMON = [2160, 1440, 1080, 720, 480].map((height) => ({ height, filesize: null }));

// Links that are always a video, so the choices can show before the lookup ends.
const VIDEO_LINK =
  /^https?:\/\/(www\.|m\.)?(youtube\.com\/(watch|shorts|live)|youtu\.be\/|vimeo\.com\/\d|dailymotion\.com\/video|twitch\.tv\/videos|tiktok\.com\/@[^/]+\/video)/i;

function showInfo(state: "empty" | "busy" | "bad" | "ready", title: string, meta = "", image: string | null = null) {
  $("#add-info").dataset.state = state;
  $("#add-title").textContent = title;
  $("#add-title").title = title;
  $("#add-meta").textContent = meta;
  const img = $<HTMLImageElement>("#add-thumb");
  img.hidden = !image;
  if (image) img.src = image;
}

// photo[001-020].jpg stands for twenty links.
function expand(url: string): string[] {
  const range = url.match(/\[(\d+)-(\d+)\]/);
  if (!range) return [url];
  const [whole, first, last] = range;
  const count = Number(last) - Number(first) + 1;
  if (count < 1 || count > 500) return [url];
  const width = first.startsWith("0") ? first.length : 1;
  return Array.from({ length: count }, (_, i) => url.replace(whole, String(Number(first) + i).padStart(width, "0")));
}

function look() {
  const found = linksIn(input.value).flatMap(expand);
  if (found.join() === urls.join() && urls.length) return;
  urls = found;
  analysis = null;
  picked = null;
  $("#add-quality-field").hidden = true;
  $<HTMLButtonElement>("#add-now").disabled = $<HTMLButtonElement>("#add-later").disabled = !urls.length;
  if (!urls.length) {
    showInfo("empty", input.value.trim() ? "Links start with http:// or https://" : "Paste the address of a video or file.");
  } else if (urls.length > 1) {
    showInfo("ready", plural(urls.length, "link"), "Videos use the quality below. Other files are downloaded as they are.");
    showQualities(COMMON);
  } else {
    showInfo("busy", "Checking the link…");
    if (VIDEO_LINK.test(urls[0])) showQualities(COMMON);
    send({ cmd: "analyze", url: urls[0], hints: { [urls[0]]: hints[urls[0]] ?? {} } }).catch(() =>
      showInfo("bad", "The download engine isn't running.")
    );
  }
}

export async function openAdd(text = "", knownHints: Hints = {}) {
  hints = knownHints;
  urls = [];
  input.value = text;
  look();
  if (!dialog.open) dialog.showModal();
  input.focus();
  folder.value = await downloadDir();
}

export function analyzed(result: Analysis) {
  if (!dialog.open || result.url !== urls[0] || urls.length > 1) return;
  analysis = result;
  const facts = [
    result.kind === "gallery" ? plural(result.count, "file") : "",
    formatDuration(result.duration),
    formatBytes(result.filesize),
    result.status === "done" ? "Downloaded before" : "",
  ];
  showInfo("ready", result.title ?? result.url, facts.filter(Boolean).join(", "), result.thumbnail);
  // A guess made from the link may have shown the choices for what is not a video.
  if (result.kind === "video") showQualities(result.qualities);
  else $("#add-quality-field").hidden = true;
}

export function analyzeFailed(url: string, error: string) {
  if (dialog.open && url === urls[0] && urls.length === 1) showInfo("bad", error.split("\n")[0]);
}

async function submit(now: boolean) {
  const dir = folder.value.trim() || (await downloadDir());
  const list = urls.filter((url) => !downloads.has(url) || !isActive(downloads.get(url)!));
  dialog.close();
  if (!list.length) return setStatus("Already downloading.");
  for (const url of [...list].reverse()) {
    const download = downloads.get(url) ?? create(url);
    if (analysis?.url === url) {
      const { title, duration, filesize, thumbnail } = analysis;
      Object.assign(download, { title, duration, filesize, thumbnail });
    }
    changed(download, true);
  }
  setFilter("all");
  select(list);
  fire({ cmd: "add", urls: list, dest_dir: dir, quality, hints });
  if (now) await start(list.map((url) => downloads.get(url)!), { dir, quality, hints });
  else setStatus(`${plural(list.length, "download")} added for later.`);
}

input.addEventListener("input", () => {
  clearTimeout(typing);
  typing = setTimeout(look, 350);
});
// A plain text field would join several pasted lines into one broken address.
input.addEventListener("paste", (event) => {
  const text = event.clipboardData?.getData("text") ?? "";
  if (linksIn(text).length < 2) return;
  event.preventDefault();
  input.value = linksIn(text).join(" ");
  look();
});
$("#add-form").addEventListener("submit", (event) => {
  event.preventDefault();
  clearTimeout(typing);
  look();
  if (urls.length) void submit(true);
});
$("#add-later").addEventListener("click", () => void submit(false));
$("#add-cancel").addEventListener("click", () => dialog.close());
$("#add-browse").addEventListener("click", async () => {
  folder.value = (await pickFolder(folder.value)) ?? folder.value;
});
$("#add-thumb").addEventListener("error", (event) => ((event.target as HTMLElement).hidden = true));
$("#add-btn").addEventListener("click", () => void openAdd());
$("#empty-add").addEventListener("click", () => void openAdd());

// ---- grab a site --------------------------------------------------------------------

const siteDialog = $<HTMLDialogElement>("#site-dialog");
const siteUrl = $<HTMLInputElement>("#site-url");
const sitePages = $<HTMLInputElement>("#site-pages");
let scan: { total: number; left: number; found: string[]; fresh: number } | null = null;

// "3" is page 3 and "2-10" pages 2 to 10, at most 50 a run.
function pageRange(text: string): [number, number] | null {
  const match = text.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
  if (!match) return null;
  const first = Number(match[1]);
  const last = Number(match[2] ?? match[1]);
  return first >= 1 && last >= first ? [first, Math.min(last, first + 49)] : null;
}

// WordPress-style paging: <base>/page/N/, with page 1 being the bare address.
function pageUrl(base: string, n: number): string {
  const url = new URL(base);
  const path = url.pathname.replace(/\/page\/\d+\/?$/, "/");
  url.pathname = n === 1 ? path : `${path.replace(/\/?$/, "/")}page/${n}/`;
  return url.toString();
}

function siteMessage(text: string, bad = false) {
  $("#site-message").textContent = text;
  $("#site-message").classList.toggle("bad", bad);
}

function renderScan() {
  $<HTMLButtonElement>("#site-scan").disabled = scan !== null;
  if (scan) siteMessage(scan.total > 1 ? `Looking at page ${scan.total - scan.left + 1} of ${scan.total}…` : "Looking for videos…");
}

$("#site-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (scan) return;
  const [url] = linksIn(siteUrl.value);
  if (!url) return siteMessage("Paste a page address that starts with http:// or https://.", true);
  const range = pageRange(sitePages.value);
  if (sitePages.value.trim() && !range) return siteMessage("Pages should be a number or a range like 1-5.", true);
  const pages = range ? Array.from({ length: range[1] - range[0] + 1 }, (_, i) => pageUrl(url, range[0] + i)) : [url];
  scan = { total: pages.length, left: pages.length, found: [], fresh: 0 };
  renderScan();
  for (const page of pages) fire({ cmd: "add_listing", url: page });
});

function pageScanned() {
  if (!scan) return;
  scan.left -= 1;
  if (scan.left > 0) return renderScan();
  const { found, fresh } = scan;
  scan = null;
  renderScan();
  if (!found.length) return siteMessage("No videos were found there.", true);
  siteDialog.close();
  setFilter("all");
  select(found.filter((url) => downloads.get(url)?.status !== "done"));
  setStatus(`Found ${plural(found.length, "video")}, ${fresh} new. Press Start to download the selected ones.`);
}

export function crawled(records: EngineRecord[], added: number) {
  mergeAll(records);
  if (scan) {
    scan.found.push(...records.map((r) => r.url));
    scan.fresh += added;
  }
  pageScanned();
}

export function crawlFailed(message: string) {
  showToast("error", "Couldn't read a page", message);
  pageScanned();
}

export function engineStopped() {
  scan = null;
  renderScan();
}

$("#site-btn").addEventListener("click", () => {
  siteMessage("");
  renderScan();
  siteDialog.showModal();
  siteUrl.select();
});
$("#site-cancel").addEventListener("click", () => siteDialog.close());

/** Adds records so that the first one ends up at the top. */
export function mergeAll(records: EngineRecord[]) {
  [...records].reverse().forEach(merge);
  refresh();
}

// ---- links from the browser extension -------------------------------------------------

interface BrowserJob {
  start?: boolean;
  later?: boolean; // list it without asking anything
  quality?: string;
  items: { url: string; title?: string; filename?: string; referer?: string; user_agent?: string; cookies?: unknown[] }[];
}

async function runBrowserJob(job: BrowserJob) {
  if (job.items.length === 1 && takeForRelink(job.items[0])) return;
  const links = job.items.map((item) => item.url);
  const jobHints = Object.fromEntries(job.items.map(({ url, ...rest }) => [url, rest]));
  if (!job.start && !job.later) return openAdd(links.join(" "), jobHints);

  for (const item of [...job.items].reverse()) {
    if (downloads.has(item.url)) continue;
    // The engine finds the real name once it has looked at the link.
    const download = create(item.url);
    download.title = item.filename?.split(/[\\/]/).pop() ?? item.title ?? null;
    changed(download, true);
  }
  const dir = await downloadDir();
  const chosen = job.quality ?? settings.quality;
  fire({ cmd: "add", urls: links, dest_dir: dir, quality: chosen, hints: jobHints });
  setStatus(`${plural(links.length, "link")} from the browser${job.later ? " added for later" : ""}.`);
  if (job.start) await start(links.map((url) => downloads.get(url)!), { dir, quality: chosen, hints: jobHints });
}

export async function openBrowserJobs() {
  for (const job of await invoke<BrowserJob[]>("take_jobs")) await runBrowserJob(job);
}
