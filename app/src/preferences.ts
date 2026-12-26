// The Settings window. Changes apply straight away.

import { invoke } from "@tauri-apps/api/core";

import { downloadDir } from "./actions";
import { pickFolder } from "./add";
import { initCustomSelect, initNumberStepper, showToast } from "./controls";
import { $, fire } from "./engine";
import { extensionSetup } from "./extension";
import { openSetup } from "./setup";
import { renderLogins } from "./logins";
import { engineConfig, ProxyMode, saveSettings, settings, Theme } from "./settings";

const dialog = $<HTMLDialogElement>("#settings-dialog");
const folder = $<HTMLInputElement>("#dest-dir");
const quality = $<HTMLSelectElement>("#quality");
const convert = $<HTMLInputElement>("#convert");
const concurrency = $<HTMLInputElement>("#concurrency");
const connections = $<HTMLInputElement>("#connections");
const rateLimit = $<HTMLInputElement>("#rate-limit");
const proxyMode = $<HTMLSelectElement>("#proxy-mode");
const proxyUrl = $<HTMLInputElement>("#proxy-url");
const theme = $<HTMLSelectElement>("#theme");
const autostart = $<HTMLInputElement>("#autostart");
const sortFolders = $<HTMLInputElement>("#sort-folders");
const closeToTray = $<HTMLInputElement>("#close-to-tray");
const doneWindow = $<HTMLInputElement>("#done-window");
const watchClipboard = $<HTMLInputElement>("#watch-clipboard");
const systemLight = window.matchMedia("(prefers-color-scheme: light)");
const extension = extensionSetup($("#extension-setup"));

function applyTheme() {
  const system = systemLight.matches ? "light" : "dark";
  document.documentElement.dataset.theme = settings.theme === "system" ? system : settings.theme;
}

function renderStatus() {
  const proxy = { auto: "", off: "", pages: "Proxy for sites", all: "Proxy for everything" }[settings.proxyMode];
  $("#stat-proxy").textContent = settings.proxyUrl ? proxy : "";
  $("#stat-limit").textContent = settings.rateLimit ? `Limit ${settings.rateLimit} MB/s` : "";
}

function applyDesktopOptions() {
  const { closeToTray, watchClipboard } = settings;
  invoke("set_desktop_options", { closeToTray, watchClipboard }).catch(() => {});
}

const clamp = (value: number, min: number, max: number, fallback: number) =>
  value ? Math.min(max, Math.max(min, value)) : fallback;

function show() {
  folder.value = settings.destDir;
  quality.value = settings.quality;
  convert.checked = settings.convert;
  concurrency.value = String(settings.concurrency);
  connections.value = String(settings.connections);
  rateLimit.value = settings.rateLimit ? String(settings.rateLimit) : "";
  proxyMode.value = settings.proxyMode;
  proxyUrl.value = settings.proxyUrl;
  theme.value = settings.theme;
  sortFolders.checked = settings.sortFolders;
  closeToTray.checked = settings.closeToTray;
  doneWindow.checked = settings.doneWindow;
  watchClipboard.checked = settings.watchClipboard;
}

function read() {
  settings.destDir = folder.value.trim();
  settings.quality = quality.value;
  settings.convert = convert.checked;
  settings.concurrency = clamp(Math.round(Number(concurrency.value)), 1, 16, 4);
  settings.connections = clamp(Math.round(Number(connections.value)), 1, 32, 16);
  settings.rateLimit = Math.max(0, Number(rateLimit.value) || 0);
  settings.proxyMode = proxyMode.value as ProxyMode;
  settings.proxyUrl = proxyUrl.value.trim();
  settings.theme = theme.value as Theme;
  settings.sortFolders = sortFolders.checked;
  settings.closeToTray = closeToTray.checked;
  settings.doneWindow = doneWindow.checked;
  settings.watchClipboard = watchClipboard.checked;
  concurrency.value = String(settings.concurrency);
  connections.value = String(settings.connections);
  saveSettings();
  applyTheme();
  renderStatus();
  applyDesktopOptions();
  fire(engineConfig());
}

function openSection(name: string) {
  for (const tab of dialog.querySelectorAll<HTMLElement>("[data-section]")) {
    tab.setAttribute("aria-selected", String(tab.dataset.section === name));
  }
  for (const panel of dialog.querySelectorAll<HTMLElement>("[data-panel]")) {
    panel.hidden = panel.dataset.panel !== name;
  }
}

export function initPreferences() {
  show();
  [quality, proxyMode, theme].forEach(initCustomSelect);
  [concurrency, connections, rateLimit].forEach(initNumberStepper);
  applyTheme();
  renderStatus();
  applyDesktopOptions();
  openSection("downloads");
  renderLogins();
}

const fields = [folder, quality, convert, concurrency, connections, rateLimit, proxyMode, proxyUrl, theme];
for (const el of [...fields, sortFolders, closeToTray, doneWindow, watchClipboard]) {
  el.addEventListener("change", read);
}
systemLight.addEventListener("change", applyTheme);

$("#settings-btn").addEventListener("click", async () => {
  dialog.showModal();
  void extension.show();
  folder.value = await downloadDir();
  autostart.checked = await invoke<boolean>("starts_with_windows").catch(() => false);
});
$("#settings-nav").addEventListener("click", (event) => {
  const tab = (event.target as HTMLElement).closest<HTMLElement>("[data-section]");
  if (tab) openSection(tab.dataset.section!);
});
$("#browse-btn").addEventListener("click", async () => {
  const picked = await pickFolder(folder.value);
  if (!picked) return;
  folder.value = picked;
  read();
});
autostart.addEventListener("change", () => {
  invoke("set_start_with_windows", { on: autostart.checked }).catch((err) => {
    autostart.checked = !autostart.checked;
    showToast("error", "Couldn't change this", String(err));
  });
});
$("#setup-again").addEventListener("click", () => {
  dialog.close();
  void openSetup();
});

$("#ytdlp-check").addEventListener("click", () => fire({ cmd: "update_ytdlp" }));
$("#proxy-test").addEventListener("click", () => {
  showProxyResult("Testing…");
  fire({ cmd: "test_proxy" });
});

// Settings and the setup guide both have a place for it.
export function showProxyResult(message: string, ok?: boolean) {
  for (const result of document.querySelectorAll(".proxy-result")) {
    result.textContent = message;
    result.classList.toggle("bad", ok === false);
  }
}

export function showYtdlp(status: "checking" | "current" | "updated" | "failed", version: string, message: string) {
  const state = { checking: "checking for updates…", current: "up to date", updated: "just updated", failed: "" }[status];
  $("#ytdlp-status").textContent = `yt-dlp ${version}${state ? `, ${state}` : ""}`;
  $("#ytdlp-error").textContent = status === "failed" ? `Update check failed. ${message}` : "";
  $<HTMLButtonElement>("#ytdlp-check").disabled = status === "checking";
}

export function showFfmpeg(installed: boolean) {
  convert.disabled = !installed;
  if (installed) return;
  $("#convert-hint").textContent = "Needs ffmpeg, which isn't installed.";
  showToast("error", "ffmpeg isn't installed", "Some videos can't be merged or converted, and files get no preview image.");
}
