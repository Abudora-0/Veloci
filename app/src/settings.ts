export type ProxyMode = "off" | "pages" | "all";
export type Theme = "system" | "dark" | "light";

export interface Schedule {
  on: boolean;
  start: string; // "HH:MM"
  stop: string; // empty: run until everything is done
  days: number[]; // 0 is Sunday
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
}

const KEY = "veloci.settings.v1";

const DEFAULTS: Settings = {
  destDir: "",
  quality: "best",
  convert: false,
  concurrency: 4,
  connections: 16,
  rateLimit: 0,
  proxyMode: "off",
  proxyUrl: "",
  theme: "system",
  schedule: { on: false, start: "01:00", stop: "07:00", days: [0, 1, 2, 3, 4, 5, 6] },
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
  // The first versions stored an accent colour under "theme".
  if (!THEMES.includes(settings.theme)) settings.theme = "system";
  return settings;
}

export const settings = load();

export function saveSettings() {
  localStorage.setItem(KEY, JSON.stringify(settings));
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
  };
}
