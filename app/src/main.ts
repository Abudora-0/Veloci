import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow, UserAttentionType } from "@tauri-apps/api/window";

import { pauseAll, pauseTargets, remove, startTargets } from "./actions";
import { Analysis, analyzed, analyzeFailed, crawled, crawlFailed, engineStopped, linksIn, mergeAll, openAdd, openBrowserJobs } from "./add";
import { showToast } from "./controls";
import { categoryOf, create, Download, downloads, EngineRecord, extensionOf, localImage } from "./downloads";
import { $, send, setStatus } from "./engine";
import { downloadFinished, queueFinished } from "./finish";
import { ordinal, parsePercent } from "./format";
import { ICONS } from "./icons";
import { initPreferences, showFfmpeg, showProxyResult, showYtdlp } from "./preferences";
import { relinked, relinkFailed } from "./relink";
import { renderSchedule, startScheduler } from "./schedule";
import { engineConfig, settings, unlockLogins } from "./settings";
import { openSetup } from "./setup";
import { changed, clearProgress, forgetRow, moveSelection, refresh, select, selected, selection, setFilter, visible } from "./table";

// ---- engine events ----------------------------------------------------------------

function playChime() {
  try {
    const ctx = new AudioContext();
    const gain = ctx.createGain();
    gain.gain.value = 0.05;
    gain.connect(ctx.destination);
    [660, 990].forEach((frequency, i) => {
      const tone = ctx.createOscillator();
      tone.frequency.value = frequency;
      tone.connect(gain);
      tone.start(ctx.currentTime + i * 0.18);
      tone.stop(ctx.currentTime + i * 0.18 + 0.16);
    });
    setTimeout(() => ctx.close().catch(() => {}), 900);
  } catch {
    // no audio device: the notification still shows
  }
}

function update(url: string, patch: Partial<Download>) {
  const download = downloads.get(url) ?? create(url);
  const moved = (patch.status !== undefined && patch.status !== download.status) || patch.waiting !== undefined;
  Object.assign(download, patch);
  changed(download, moved);
}

let engineOnline = false;
let engineExited = false;
let listLoaded = false;

function setEngineState(state: "starting" | "online" | "error", label: string) {
  $("#engine-status").dataset.state = state;
  $("#engine-status span").textContent = label;
}

function onEngineEvent(e: Record<string, any>) {
  if (!engineOnline) {
    engineOnline = true;
    setEngineState("online", "Ready");
  }
  switch (e.event) {
    case "ready":
      showFfmpeg(e.ffmpeg);
      break;
    case "video_list":
      mergeAll(e.videos as EngineRecord[]);
      if (!listLoaded) {
        listLoaded = true;
        startScheduler();
        void openBrowserJobs(); // the one that started the app
      }
      break;
    case "crawled_urls":
      crawled(e.videos as EngineRecord[], e.added);
      break;
    case "metadata":
      // Lookups can outlive a row: don't bring back a removed one.
      if (downloads.has(e.url)) {
        const known = ["title", "duration", "filesize", "thumbnail"].filter((key) => e[key] != null);
        update(e.url, Object.fromEntries(known.map((key) => [key, e[key]])));
      }
      break;
    case "preview":
      if (downloads.has(e.url)) update(e.url, { preview: localImage(e.path) });
      break;
    case "analyzed":
      analyzed(e as unknown as Analysis);
      break;
    case "analyze_failed":
      analyzeFailed(e.url, e.error);
      break;
    case "download_started":
      update(e.url, { status: "downloading", waiting: false, error: null });
      break;
    case "progress": {
      const { speed, eta, downloaded, total, connections = null, map = null } = e;
      const percent = parsePercent(e.percent);
      const download = downloads.get(e.url);
      const first = download?.status !== "downloading" || download.waiting;
      if (download && !first) {
        Object.assign(download, { percent, speed, eta, downloaded, total, connections, map });
        changed(download);
      } else {
        update(e.url, { status: "downloading", waiting: false, percent, speed, eta, downloaded, total, connections, map });
      }
      break;
    }
    case "download_done":
      update(e.url, { status: "done", waiting: false, destPath: e.dest_path });
      downloadFinished(downloads.get(e.url)!);
      break;
    case "download_failed":
      update(e.url, { status: "failed", waiting: false, error: e.error });
      break;
    case "cancelled":
      if (downloads.has(e.url)) clearProgress(downloads.get(e.url)!);
      update(e.url, { status: "cancelled", waiting: false });
      break;
    case "video_paused":
      update(e.url, { status: "paused", waiting: false });
      break;
    case "queue":
      for (const d of downloads.values()) {
        const place = (e.urls as string[]).indexOf(d.url) + 1 || null;
        if (d.place !== place) update(d.url, { place });
      }
      break;
    case "moved":
      setStatus(`Now ${ordinal(e.rank)} of ${e.of} in the queue.`);
      break;
    case "relinked":
      relinked(e.url, e.video as EngineRecord);
      break;
    case "relink_failed":
      relinkFailed(e.error);
      break;
    case "removed":
      for (const url of e.urls as string[]) {
        downloads.delete(url);
        forgetRow(url);
      }
      refresh();
      break;
    case "paused":
      for (const d of downloads.values()) if (d.waiting) update(d.url, { waiting: false });
      break;
    case "queue_finished": {
      const summary = `${e.done} finished${e.failed ? `, ${e.failed} failed` : ""}.`;
      showToast(e.failed ? "error" : "success", "Downloads finished", summary);
      setStatus(summary);
      playChime();
      appWindow?.requestUserAttention(UserAttentionType.Informational).catch(() => {});
      queueFinished();
      break;
    }
    case "ytdlp":
      showYtdlp(e.status, e.version, e.message);
      break;
    case "unblocked":
      setStatus(`That site looked blocked, so Veloci is going through ${e.through}.`);
      break;
    case "proxy_test":
      showProxyResult(e.message, e.ok);
      break;
    case "error":
      setStatus(e.message);
      if (e.listing_url) crawlFailed(e.message.split("\n")[0]);
      break;
  }
}

// ---- keyboard -----------------------------------------------------------------------

const search = $<HTMLInputElement>("#search");

document.addEventListener("keydown", (event) => {
  if (document.querySelector("dialog[open]")) return;
  const active = document.activeElement;
  if (event.key === "Escape") {
    if (active === search && search.value) {
      search.value = "";
      search.dispatchEvent(new Event("input"));
    } else select([]);
    search.blur();
    return;
  }
  if (event.ctrlKey && event.key === "f") {
    event.preventDefault();
    search.focus();
    return;
  }
  if (active === search) return;
  if (event.ctrlKey && event.key === "n") {
    event.preventDefault();
    void openAdd();
  } else if (event.ctrlKey && event.key === "a") {
    event.preventDefault();
    select(visible().map((d) => d.url));
  } else if (event.key === "Delete" && selected.size) {
    remove(selection());
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    moveSelection(event.key === "ArrowDown" ? 1 : -1, event.shiftKey);
  } else if (event.key === " " && selected.size && !(active instanceof HTMLButtonElement)) {
    event.preventDefault();
    if (selection().some((d) => d.status === "downloading" || d.waiting)) pauseTargets();
    else void startTargets();
  }
});

// Pasting a link anywhere in the window adds it.
document.addEventListener("paste", (event) => {
  if (document.querySelector("dialog[open]") || document.activeElement === search) return;
  const links = linksIn(event.clipboardData?.getData("text") ?? "");
  if (links.length) void openAdd(links.join(" "));
});

document.addEventListener("dragover", (event) => event.preventDefault());
document.addEventListener("drop", (event) => {
  event.preventDefault();
  const links = linksIn(event.dataTransfer?.getData("text/uri-list") || event.dataTransfer?.getData("text") || "");
  if (links.length && !document.querySelector("dialog[open]")) void openAdd(links.join(" "));
});

// ---- the tray and the clipboard -----------------------------------------------------

/** A copied link worth offering: a file, or a video or post on a known site. */
function worthOffering(url: string) {
  const path = url.split(/[?#]/)[0];
  if (extensionOf(path.replace(/^https?:\/\/[^/]+/i, ""))) {
    const category = categoryOf({ url, destPath: null, title: null } as Download);
    return category !== "video" || !/\.(html?|php|aspx?)$/i.test(path);
  }
  return /(youtube\.com\/(watch|shorts)|youtu\.be\/|instagram\.com\/(p|reel)\/|tiktok\.com\/|(twitter|x)\.com\/[^/]+\/status\/|reddit\.com\/r\/[^/]+\/comments|vimeo\.com\/\d|pinterest\.[a-z.]+\/pin\/|facebook\.com\/(watch|reel)|fb\.watch\/)/i.test(url);
}

async function offerClipboardLink(url: string) {
  if (downloads.has(url) || document.querySelector("dialog[open]") || !worthOffering(url)) return;
  await appWindow?.unminimize();
  await appWindow?.show();
  await appWindow?.setFocus();
  void openAdd(url);
}

// ---- startup ------------------------------------------------------------------------

for (const slot of document.querySelectorAll<HTMLElement>("[data-icon]")) {
  slot.outerHTML = ICONS[slot.dataset.icon as keyof typeof ICONS];
}

// getCurrentWindow() throws outside a Tauri webview (plain browser preview).
let appWindow: ReturnType<typeof getCurrentWindow> | null = null;
try {
  appWindow = getCurrentWindow();
  const win = appWindow;
  $("#win-min").addEventListener("click", () => void win.minimize().catch(() => {}));
  $("#win-max").addEventListener("click", () => void win.toggleMaximize().catch(() => {}));
  $("#win-close").addEventListener("click", () => void win.close().catch(() => {}));
} catch {
  // not running inside Tauri
}

initPreferences();
renderSchedule();
setFilter("all");
if (!settings.setupDone) void openSetup();

const listening = [
  listen<Record<string, any>>("engine-event", (event) => onEngineEvent(event.payload)),
  listen<string>("engine-log", (event) => console.warn("[engine]", event.payload)),
  listen<number | null>("engine-exit", () => {
    engineExited = true;
    setEngineState("error", "Engine stopped. Restart Veloci.");
    engineStopped();
  }),
  // Before the list is loaded, the job waits and is opened then.
  listen("browser-job", () => listLoaded && void openBrowserJobs()),
  listen<string>("tray", (event) => (event.payload === "add" ? void openAdd() : pauseAll())),
  listen<string>("clipboard-link", (event) => void offerClipboardLink(event.payload)),
];

// The engine takes a moment to start; keep asking until it answers. A send
// succeeding only means the command was queued, so just a reply counts.
let attempts = 0;
let pingTimer: number | undefined;
function ping() {
  if (engineOnline || engineExited) {
    clearInterval(pingTimer);
    return;
  }
  attempts += 1;
  if (attempts > 8) setEngineState("error", "Engine not responding");
  send(engineConfig())
    .then(() => send({ cmd: "list_videos" }))
    .catch(() => setEngineState("error", "Engine unavailable"));
}
// Saved passwords have to be readable before the engine is configured.
Promise.all([...listening, unlockLogins()]).then(() => {
  ping();
  pingTimer = setInterval(ping, 3000);
});
