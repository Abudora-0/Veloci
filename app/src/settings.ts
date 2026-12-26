import { invoke } from "@tauri-apps/api/core";

export type ProxyMode = "auto" | "off" | "pages" | "all";
export type Theme = "system" | "dark" | "light";

export interface Schedule {
  on: boolean;
  start: string; // "HH:MM"
  stop: string; // empty: run until everything is done
  days: number[]; // 0 is Sunday
}

export interface Login {
  site: string;
  user: string;
  secret: string; // the password, encrypted for this Windows user
}

export interface Settings {
  destDir: string;
  quality: string;
  convert: boolean;
  concurrency: number;
  connections: number;
  rateLimit: number;
  proxyMode: ProxyMode;
  proxyUrl: string;
  theme: Theme;
  schedule: Schedule;
  version: number;
  sortFolders: boolean;
  doneWindow: boolean;
  closeToTray: boolean;
  watchClipboard: boolean;
  logins: Login[];
  setupDone: boolean;
}

const KEY = "veloci.settings.v1";

const DEFAULTS: Settings = {
  destDir: "",
  quality: "best",
  convert: false,
  concurrency: 4,
  connections: 16,
  rateLimit: 0,
  proxyMode: "auto",
  proxyUrl: "",
  theme: "system",
  schedule: { on: false, start: "01:00", stop: "07:00", days: [0, 1, 2, 3, 4, 5, 6] },
  version: 2,
  sortFolders: false,
  doneWindow: true,
  closeToTray: true,
  watchClipboard: false,
  logins: [],
  setupDone: false,
};

const THEMES: Theme[] = ["system", "dark", "light"];

function load(): Settings {
  let saved: Partial<Settings> = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    // corrupt settings: fall back to the defaults
  }
  const settings: Settings = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS) as (keyof Settings)[]) {
    if (typeof saved[key] === typeof DEFAULTS[key]) (settings as any)[key] = saved[key];
  }
  settings.schedule = { ...DEFAULTS.schedule, ...saved.schedule };
  // Before there was an automatic mode, "off" was only the default.
  if (!saved.version && settings.proxyMode === "off" && !settings.proxyUrl) settings.proxyMode = "auto";
  // The first versions stored an accent colour under "theme".
  if (!THEMES.includes(settings.theme)) settings.theme = "system";
  if (!Array.isArray(settings.logins)) settings.logins = [];
  return settings;
}

export const settings = load();

export function saveSettings() {
  localStorage.setItem(KEY, JSON.stringify(settings));
}

// The readable passwords live only here and in the engine.
const passwords = new Map<string, string>(); // secret -> password

export async function unlockLogins() {
  for (const { secret } of settings.logins) {
    const password = await invoke<string>("unprotect", { secret }).catch(() => null);
    if (password != null) passwords.set(secret, password);
  }
}

/** One sign-in per site: a new one replaces the old. */
export async function addLogin(site: string, user: string, password: string) {
  const secret = await invoke<string>("protect", { text: password });
  passwords.set(secret, password);
  settings.logins = [...settings.logins.filter((login) => login.site !== site), { site, user, secret }];
  saveSettings();
}

function proxyAddress(text: string): string {
  const value = text.trim();
  return value && !value.includes("://") ? `http://${value}` : value;
}

export function engineConfig() {
  return {
    cmd: "set_config",
    concurrency: settings.concurrency,
    connections: settings.connections,
    rate_limit: settings.rateLimit || null,
    convert: settings.convert,
    proxy_url: proxyAddress(settings.proxyUrl) || null,
    proxy_mode: settings.proxyMode,
    sort_folders: settings.sortFolders,
    logins: settings.logins
      .filter((login) => passwords.has(login.secret))
      .map(({ site, user, secret }) => ({ site, user, password: passwords.get(secret)! })),
  };
}
