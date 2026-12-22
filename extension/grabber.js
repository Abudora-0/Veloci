// "Download all links" and the site grabber: collect files from a page, and
// optionally from the pages of the same site that it links to.
import { extensionOf, fileName, groupOf, isWeb } from "./shared.js";

const MAX_PAGES = 200;
const MAX_FILES = 2000;
const PARALLEL = 4;
// Following these while signed in could log you out or change something.
const RISKY = /log-?out|sign-?out|delete|remove|unsubscribe|add-to-cart|checkout/i;
const PAGE_EXTENSIONS = ["", "html", "htm", "php", "asp", "aspx", "jsp"];

const $ = (selector) => document.querySelector(selector);
const query = new URLSearchParams(location.search);
const startUrl = query.get("url");

const files = new Map(); // url -> {url, name, extension, group, referer}
const checked = new Set();
let group = "All";
let run = 0;

function addFile(url, text, referer) {
  const clean = url.split("#")[0];
  const extension = extensionOf(fileName(clean));
  if (files.has(clean) || files.size >= MAX_FILES || PAGE_EXTENSIONS.includes(extension)) return false;
  files.set(clean, { url: clean, name: fileName(clean) || text, extension, group: groupOf(extension), referer });
  return true;
}

// Returns the same-site pages this one links to.
function collect(links, pageUrl) {
  const pages = [];
  for (const { url, text = "" } of links) {
    if (!isWeb(url)) continue;
    if (addFile(url, text, pageUrl)) continue;
    const target = new URL(url);
    if (target.origin === new URL(startUrl).origin && !RISKY.test(url + text)) pages.push(url.split("#")[0]);
  }
  return pages;
}

async function fetchLinks(url) {
  const response = await fetch(url, { credentials: "include", signal: AbortSignal.timeout(20_000) });
  if (!response.headers.get("content-type")?.includes("html")) return [];
  const page = new DOMParser().parseFromString(await response.text(), "text/html");
  return [...page.querySelectorAll("a[href], video[src], audio[src], source[src], img[src]")].map((el) => ({
    url: new URL(el.getAttribute("href") ?? el.getAttribute("src"), response.url).href,
    text: el.textContent.trim(),
  }));
}

// The open tab has links its scripts added; a plain fetch would miss them.
async function firstPage() {
  try {
    return await chrome.tabs.sendMessage(Number(query.get("tab")), { type: "links" }, { frameId: 0 });
  } catch {
    return { links: await fetchLinks(startUrl) };
  }
}

async function scan() {
  const current = ++run;
  const depth = Number($("#depth").value);
  files.clear();
  checked.clear();
  $("#progress").textContent = "Scanning…";
  render();

  let scanned = 1;
  let failed = 0;
  const seen = new Set([startUrl.split("#")[0]]);
  const first = await firstPage();
  // With text selected, "all links" means the selected ones.
  const picked = first.hasSelection && depth === 0 ? first.links.filter((l) => l.selected) : first.links;
  let queue = collect(picked, startUrl);
  render();

  for (let level = 1; level <= depth && queue.length; level += 1) {
    const pages = [...new Set(queue)].filter((url) => !seen.has(url)).slice(0, MAX_PAGES - scanned);
    queue = [];
    let next = 0;
    const worker = async () => {
      while (next < pages.length && current === run) {
        const url = pages[next++];
        seen.add(url);
        try {
          queue.push(...collect(await fetchLinks(url), url));
        } catch {
          failed += 1;
        }
        scanned += 1;
        $("#progress").textContent = `Scanning… ${scanned} pages`;
        render();
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
  }
  if (current !== run) return;
  $("#progress").textContent =
    `${scanned} ${scanned === 1 ? "page" : "pages"} scanned` + (failed ? `, ${failed} couldn't be opened` : "");
  render();
}

function visible() {
  const text = $("#filter").value.trim().toLowerCase();
  return [...files.values()].filter(
    (f) => (group === "All" || f.group === group) && (!text || f.url.toLowerCase().includes(text))
  );
}

function render() {
  const groups = ["All", ...new Set([...files.values()].map((f) => f.group))];
  $("#groups").replaceChildren(
    ...groups.map((name) => {
      const count = name === "All" ? files.size : [...files.values()].filter((f) => f.group === name).length;
      const chip = Object.assign(document.createElement("button"), { type: "button", textContent: `${name} (${count})` });
      chip.setAttribute("aria-pressed", String(name === group));
      chip.addEventListener("click", () => {
        group = name;
        render();
      });
      return chip;
    })
  );

  const list = visible();
  $("#rows").replaceChildren(
    ...list.map((file) => {
      const row = document.createElement("tr");
      const box = Object.assign(document.createElement("input"), { type: "checkbox", checked: checked.has(file.url) });
      box.setAttribute("aria-label", file.name);
      box.addEventListener("change", () => {
        checked[box.checked ? "add" : "delete"](file.url);
        renderSend(visible());
      });
      const name = Object.assign(document.createElement("span"), { className: "url", textContent: file.name, title: file.url });
      for (const content of [box, name, file.extension.toUpperCase(), file.group]) {
        row.append(Object.assign(document.createElement("td"), {}));
        row.lastChild.append(content);
      }
      return row;
    })
  );
  $("#empty").textContent = list.length ? "" : "No files to download here yet.";
  renderSend(list);
}

function renderSend(list) {
  const on = list.filter((f) => checked.has(f.url)).length;
  $("#all").checked = on > 0 && on === list.length;
  $("#all").indeterminate = on > 0 && on < list.length;
  $("#send").disabled = checked.size === 0;
  $("#send").textContent = checked.size ? `Send ${checked.size} to Veloci` : "Send to Veloci";
}

$("#all").addEventListener("change", (e) => {
  for (const file of visible()) checked[e.target.checked ? "add" : "delete"](file.url);
  render();
});
$("#filter").addEventListener("input", render);
$("#depth").addEventListener("change", scan);
$("#scan").addEventListener("click", scan);
$("#send").addEventListener("click", async () => {
  const items = [...checked].map((url) => files.get(url)).map(({ url, referer }) => ({ url, referer }));
  $("#send").disabled = true;
  const result = await chrome.runtime.sendMessage({ type: "send", items });
  $("#result").textContent = result.ok ? `Sent ${items.length} to Veloci.` : result.error;
  $("#result").className = result.ok ? "" : "error";
  renderSend(visible());
});

$("#start").textContent = startUrl;
$("#depth").value = query.get("depth") ?? "0";
void scan();
