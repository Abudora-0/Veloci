import { fileName, formatSize, hostOf, isExcluded, isWeb, loadSettings, words } from "./shared.js";

const $ = (selector) => document.querySelector(selector);
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const web = isWeb(tab?.url);
const settings = await loadSettings();

function showError(message) {
  $("#error").textContent = message;
  $("#error").hidden = !message;
}
showError((await chrome.storage.session.get("lastError")).lastError);

async function send(item, button) {
  button.disabled = true;
  const result = await chrome.runtime.sendMessage({ type: "send", items: [item], tabId: tab.id, start: false });
  button.disabled = false;
  showError(result.ok ? "" : result.error);
  if (result.ok) window.close();
}

$("#capture").checked = settings.capture;
$("#capture").addEventListener("change", (e) => chrome.storage.local.set({ capture: e.target.checked }));

const host = hostOf(tab?.url);
$("#site-row").hidden = !web;
$("#host").textContent = host;
$("#site").checked = web && isExcluded(tab.url, settings.excluded);
$("#site").addEventListener("change", (e) => {
  const rules = words(settings.excluded).filter((rule) => host !== rule && !host.endsWith(`.${rule}`));
  if (e.target.checked) rules.push(host);
  settings.excluded = rules.join("\n");
  chrome.storage.local.set({ excluded: settings.excluded });
});

const { media = [] } = await chrome.runtime.sendMessage({ type: "media", tabId: tab.id });
$("#none").hidden = media.length > 0;
$("#media").replaceChildren(
  ...media.map((m) => {
    const row = document.createElement("li");
    const info = document.createElement("div");
    const name = document.createElement("small");
    name.textContent = [fileName(m.url), formatSize(m.size)].filter(Boolean).join("  ");
    info.append(m.kind, name);
    const button = Object.assign(document.createElement("button"), { type: "button", textContent: "Download" });
    button.addEventListener("click", () => send({ url: m.url, referer: m.referer, title: tab.title }, button));
    row.append(info, button);
    return row;
  })
);

for (const id of ["#page", "#links", "#grab"]) $(id).disabled = !web;
$("#page").addEventListener("click", (e) => send({ url: tab.url, referer: tab.url }, e.target));
for (const [id, depth] of [["#links", 0], ["#grab", 1]]) {
  $(id).addEventListener("click", async () => {
    await chrome.runtime.sendMessage({ type: "grab", tabId: tab.id, depth });
    window.close();
  });
}
$("#options").addEventListener("click", () => chrome.runtime.openOptionsPage());
