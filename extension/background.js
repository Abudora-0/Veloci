import { extensionOf, fileName, hostOf, isExcluded, isWeb, loadSettings, words } from "./shared.js";

const HOST = "com.veloci.app";
const MAX_MEDIA_PER_TAB = 20;
const MIN_MEDIA_BYTES = 500 * 1024; // smaller is an ad sting or a UI sound
const RECENT_MS = 8000;
const GREEN = "#4af78e";
// Signing in with these cookies gets accounts flagged, and they aren't needed.
const NEVER_SEND_COOKIES = /(^|\.)(youtube\.com|google\.com|googlevideo\.com)$/;
// Sites whose pages the app reads better than any single stream request.
const PAGE_ONLY = /(^|\.)(youtube\.com|googlevideo\.com|youtu\.be)$/;

// ---- handing over to the app ---------------------------------------------

async function cookiesFor(urls) {
  const found = new Map();
  for (const url of urls.filter(isWeb)) {
    if (NEVER_SEND_COOKIES.test(hostOf(url))) continue;
    for (const c of await chrome.cookies.getAll({ url })) {
      const { name, value, domain, path, secure, expirationDate } = c;
      found.set(`${domain} ${path} ${name}`, { name, value, domain, path, secure, expirationDate });
    }
  }
  return [...found.values()];
}

async function send(items, { start, later, quality } = {}) {
  const settings = await loadSettings();
  const message = {
    start: !later && (start ?? settings.startNow),
    later: Boolean(later),
    quality: quality || settings.quality || undefined,
    items: await Promise.all(
      items.map(async (item) => ({
        url: item.url,
        referer: item.referer,
        user_agent: navigator.userAgent,
        title: item.title,
        filename: item.filename,
        cookies: settings.sendCookies ? await cookiesFor([item.url, item.referer]) : [],
      }))
    ),
  };
  try {
    const reply = await chrome.runtime.sendNativeMessage(HOST, message);
    if (!reply?.ok) return { ok: false, error: reply?.error ?? "Veloci didn't answer." };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `Couldn't reach Veloci. Open the app once, then try again. (${err.message})` };
  }
}

// The toolbar button is the only feedback that needs no extra permission.
async function flash(tabId, error) {
  await chrome.storage.session.set({ lastError: error ?? "" });
  if (tabId == null || tabId < 0) return;
  await chrome.action.setBadgeBackgroundColor({ tabId, color: error ? "#d93025" : GREEN });
  await chrome.action.setBadgeText({ tabId, text: error ? "!" : "✓" });
  setTimeout(() => void updateBadge(tabId), 2500);
}

async function sendAndShow(items, tabId, options) {
  const result = await send(items, options);
  await flash(tabId, result.ok ? null : result.error);
  return result;
}

// ---- media seen on each tab ----------------------------------------------

const mediaKey = (tabId) => `media:${tabId}`;
// Responses arrive in bursts; one writer at a time keeps the list intact.
let writing = Promise.resolve();

async function mediaFor(tabId) {
  const key = mediaKey(tabId);
  return (await chrome.storage.session.get(key))[key] ?? [];
}

const seenKey = (tabId) => `seen:${tabId}`;

async function updateBadge(tabId) {
  const seen = (await chrome.storage.session.get(seenKey(tabId)))[seenKey(tabId)];
  // Streams and files, or at least the video on the page.
  const count = (await mediaFor(tabId)).length || (seen ? 1 : 0);
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: GREEN });
    await chrome.action.setBadgeText({ tabId, text: count ? String(count) : "" });
  } catch {
    // the tab has gone
  }
}

function addMedia(tabId, entry) {
  writing = writing.then(async () => {
    const list = await mediaFor(tabId);
    const identity = (m) => m.url.split("?")[0];
    if (list.length >= MAX_MEDIA_PER_TAB || list.some((m) => identity(m) === identity(entry))) return;
    await chrome.storage.session.set({ [mediaKey(tabId)]: [...list, entry] });
    await updateBadge(tabId);
  });
}

function classify(url, headers) {
  const header = (name) => headers.find((h) => h.name.toLowerCase() === name)?.value ?? "";
  const type = header("content-type").split(";")[0].trim().toLowerCase();
  const extension = extensionOf(fileName(url));
  if (extension === "m3u8" || type.includes("mpegurl")) return { kind: "HLS stream" };
  if (extension === "mpd" || type === "application/dash+xml") return { kind: "DASH stream" };
  // Pieces of a stream are useless on their own.
  if (["ts", "m4s"].includes(extension) || type === "video/mp2t" || type.includes("iso.segment")) return null;
  const video = type.startsWith("video/");
  if (!video && !type.startsWith("audio/")) return null;
  const size = Number(header("content-range").split("/")[1] || header("content-length")) || 0;
  if (size && size < MIN_MEDIA_BYTES) return null;
  return { kind: `${video ? "Video" : "Audio"} ${type.split("/")[1].toUpperCase()}`, size };
}

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0 || details.statusCode >= 300 || PAGE_ONLY.test(hostOf(details.url))) return;
    const found = classify(details.url, details.responseHeaders ?? []);
    if (!found) return;
    const { frameId, documentUrl, initiator, url } = details;
    addMedia(details.tabId, { url, referer: documentUrl ?? initiator, frameId, ...found });
  },
  { urls: ["http://*/*", "https://*/*"], types: ["media", "xmlhttprequest", "object", "other"] },
  ["responseHeaders"]
);

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status !== "loading" || !change.url) return;
  const keys = [mediaKey(tabId), seenKey(tabId)];
  writing = writing.then(() => chrome.storage.session.remove(keys)).then(() => updateBadge(tabId));
});
chrome.tabs.onRemoved.addListener((tabId) => void chrome.storage.session.remove([mediaKey(tabId), seenKey(tabId)]));

// ---- taking over browser downloads ---------------------------------------

// A form submission can't be replayed by fetching its address again.
const posted = new Map();
chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.method !== "POST") return;
    for (const [url, at] of posted) if (Date.now() - at > 60_000) posted.delete(url);
    posted.set(details.url, Date.now());
  },
  { urls: ["http://*/*", "https://*/*"] }
);

let bypassAt = 0; // last Alt+click: that one stays in the browser

async function wanted(item) {
  const settings = await loadSettings();
  const url = item.finalUrl || item.url;
  if (!settings.capture || item.byExtensionId || !isWeb(url)) return false;
  if (Date.now() - bypassAt < RECENT_MS || posted.has(url) || posted.has(item.url)) return false;
  if (isExcluded(url, settings.excluded) || (item.referrer && isExcluded(item.referrer, settings.excluded))) return false;
  if (!words(settings.types).includes(extensionOf(item.filename || fileName(url)))) return false;
  return !(item.fileSize > 0 && item.fileSize < settings.minSizeMB * 1024 * 1024);
}

async function capture(item) {
  if (!(await wanted(item))) return;
  const { ask, neverAsk } = await loadSettings();
  const entry = { url: item.finalUrl || item.url, referer: item.referrer, filename: item.filename || undefined };
  if (ask && !words(neverAsk).includes(extensionOf(item.filename || fileName(entry.url)))) {
    await askFirst(item, entry);
    return;
  }
  const result = await send([entry]);
  if (result.ok) await dropBrowserCopy(item.id);
  else await chrome.storage.session.set({ lastError: result.error });
}

// Only once the app has really taken it.
async function dropBrowserCopy(id) {
  const [item] = await chrome.downloads.search({ id });
  if (item?.state === "complete") await chrome.downloads.removeFile(id).catch(() => {});
  else await chrome.downloads.cancel(id).catch(() => {});
  await chrome.downloads.erase({ id }).catch(() => {});
}

// ---- the "New download" window --------------------------------------------

const askKey = (windowId) => `ask:${windowId}`;

async function askFirst(item, entry) {
  const window = await chrome.windows.create({ url: "ask.html", type: "popup", width: 460, height: 270, focused: true });
  const question = { id: item.id, entry, size: Math.max(item.fileSize, item.totalBytes) };
  await chrome.storage.session.set({ [askKey(window.id)]: question });
}

async function answer(windowId, choice, neverAskType) {
  const { [askKey(windowId)]: question } = await chrome.storage.session.get(askKey(windowId));
  if (!question) return { ok: false, error: "This download is no longer waiting." };
  if (neverAskType) {
    const { neverAsk } = await loadSettings();
    await chrome.storage.local.set({ neverAsk: [...new Set([...words(neverAsk), neverAskType])].join(" ") });
  }
  if (choice === "browser") {
    await chrome.windows.remove(windowId); // closing the window keeps it in the browser
    return { ok: true };
  }
  const result = await send([question.entry], { start: choice === "start", later: choice === "later" });
  if (!result.ok) return result;
  await chrome.storage.session.remove(askKey(windowId));
  await dropBrowserCopy(question.id);
  await chrome.windows.remove(windowId);
  return result;
}

chrome.windows.onRemoved.addListener(async (windowId) => {
  const { [askKey(windowId)]: question } = await chrome.storage.session.get(askKey(windowId));
  if (!question) return;
  await chrome.storage.session.remove(askKey(windowId));
  await chrome.downloads.resume(question.id).catch(() => {}); // it may have finished already
});

// Until suggest() is called the download can't finish, so a small file doesn't
// complete while we decide.
chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  capture(item)
    .catch(() => {})
    .finally(async () => {
      suggest();
      const waiting = Object.entries(await chrome.storage.session.get(null));
      if (waiting.some(([key, value]) => key.startsWith("ask:") && value.id === item.id)) {
        await chrome.downloads.pause(item.id).catch(() => {});
      }
    });
  return true;
});

// ---- menus and messages --------------------------------------------------

// One entry per kind of thing, so "Download with Veloci" sits in the menu itself
// and not under a submenu.
const MENUS = [
  { id: "image", title: "Download image with Veloci", contexts: ["image"] },
  { id: "video", title: "Download video with Veloci", contexts: ["video", "audio"] },
  { id: "link", title: "Download link with Veloci", contexts: ["link"] },
  { id: "page", title: "Download with Veloci", contexts: ["page", "frame"] },
  { id: "links", title: "Download all links with Veloci", contexts: ["selection"] },
];

function openGrabber(tab, depth) {
  const query = new URLSearchParams({ tab: String(tab.id), url: tab.url ?? "", depth: String(depth) });
  return chrome.tabs.create({ url: `grabber.html?${query}`, index: tab.index + 1 });
}

async function downloadClicked(info, tab) {
  const referer = info.frameUrl ?? info.pageUrl;
  if (info.menuItemId === "link") return sendAndShow([{ url: info.linkUrl, referer }], tab?.id);

  // What the page found under the pointer, which the browser often can't see.
  const frame = { frameId: info.frameId ?? 0 };
  const pointed = tab ? await chrome.tabs.sendMessage(tab.id, { type: "pointed" }, frame).catch(() => null) : null;
  const kind = info.menuItemId === "page" ? pointed?.kind : info.menuItemId;
  let url;
  let choose = false; // a whole page: let the app offer qualities first
  if (kind === "image") url = (pointed?.kind === "image" && pointed.src) || info.srcUrl;
  else if (kind === "video") {
    // Players often use blob: sources, which only work inside the page.
    url = [info.srcUrl, pointed?.src].find(isWeb);
    if (!url) [url, choose] = [pointed?.page ?? info.pageUrl, true];
  } else [url, choose] = [info.frameUrl ?? info.pageUrl, true];

  if (!isWeb(url)) return flash(tab?.id, "Veloci can only download http and https links.");
  return sendAndShow([{ url, referer }], tab?.id, { start: choose ? false : undefined });
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "links") void openGrabber(tab, 0);
  else void downloadClicked(info, tab);
});

// ---- keeping up with the app ----------------------------------------------

function browserName() {
  const brands = navigator.userAgentData?.brands.map((b) => b.brand).join(" ") ?? "";
  return brands.includes("Edge") ? "edge" : brands.includes("Brave") || navigator.brave ? "brave" : "chrome";
}

// Tells the app the extension is in place. The app answers with the version of
// the copy it ships, and a newer one is loaded from disk.
async function hello() {
  const { version } = chrome.runtime.getManifest();
  let reply;
  try {
    reply = await chrome.runtime.sendNativeMessage(HOST, { hello: version, browser: browserName() });
  } catch {
    return; // the app isn't installed, or hasn't run yet
  }
  const { reloadedFor } = await chrome.storage.local.get("reloadedFor");
  if (!reply?.extension || reply.extension === version || reply.extension === reloadedFor) return;
  await chrome.storage.local.set({ reloadedFor: reply.extension });
  chrome.runtime.reload();
}

chrome.runtime.onStartup.addListener(() => void hello());

chrome.runtime.onInstalled.addListener(async () => {
  chrome.contextMenus.removeAll(() => MENUS.forEach((menu) => chrome.contextMenus.create(menu)));
  // Tabs that were already open work without being reloaded.
  for (const tab of await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] })) {
    chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ["content.js"] }).catch(() => {});
  }
  void hello();
});

async function handle(message, sender) {
  const tabId = sender.tab?.id ?? message.tabId;
  if (message.type === "bypass") {
    bypassAt = Date.now();
    return {};
  }
  if (message.type === "media") {
    // A frame's button offers what that frame's player loaded.
    const all = await mediaFor(tabId);
    const own = sender.tab ? all.filter((m) => m.frameId === sender.frameId) : all;
    return { media: own.length ? own : all };
  }
  if (message.type === "seen") {
    await chrome.storage.session.set({ [seenKey(tabId)]: true });
    await updateBadge(tabId);
    return {};
  }
  if (message.type === "hello") {
    void hello();
    return {};
  }
  if (message.type === "send") {
    const { start, later, quality } = message;
    return sendAndShow(message.items, tabId, { start, later, quality });
  }
  if (message.type === "question") {
    return (await chrome.storage.session.get(askKey(message.windowId)))[askKey(message.windowId)] ?? null;
  }
  if (message.type === "answer") return answer(message.windowId, message.choice, message.neverAskType);
  if (message.type === "grab") {
    await openGrabber(await chrome.tabs.get(message.tabId), message.depth);
    return {};
  }
  return {};
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  handle(message, sender).then(reply, (err) => reply({ ok: false, error: err.message }));
  return true;
});
