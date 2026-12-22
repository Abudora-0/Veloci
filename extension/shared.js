// Settings and file naming used by the background worker and the extension pages.

export const DEFAULTS = {
  capture: true, // take over the browser's downloads
  types:
    "zip rar 7z gz tar xz bz2 iso img exe msi msix apk dmg pkg deb rpm bin " +
    "mp4 mkv avi mov wmv flv webm m4v mpg mpeg 3gp mp3 m4a aac flac wav ogg opus " +
    "pdf epub docx xlsx pptx torrent",
  minSizeMB: 1,
  excluded: "", // one host per line
  videoButton: true,
  sendCookies: true,
  startNow: true,
  ask: true, // show the "New download" window for captured downloads
  neverAsk: "", // file types that skip it
  quality: "",
};

export const GROUPS = {
  Video: "mp4 mkv avi mov wmv flv webm m4v mpg mpeg 3gp m3u8 mpd",
  Audio: "mp3 m4a aac flac wav ogg opus",
  Archives: "zip rar 7z gz tar xz bz2 iso img",
  Programs: "exe msi msix apk dmg pkg deb rpm bin",
  Documents: "pdf epub docx xlsx pptx doc xls ppt txt csv",
  Images: "jpg jpeg png gif webp bmp svg avif",
};

export const loadSettings = () => chrome.storage.local.get(DEFAULTS);

export const words = (text) => text.toLowerCase().split(/[\s,]+/).filter(Boolean);

export const isWeb = (url) => /^https?:\/\//i.test(url ?? "");

export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function fileName(url) {
  try {
    const last = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "";
    return decodeURIComponent(last);
  } catch {
    return "";
  }
}

export function extensionOf(name) {
  const match = /\.([a-z0-9]{1,5})$/i.exec(name ?? "");
  return match ? match[1].toLowerCase() : "";
}

export function groupOf(extension) {
  return Object.keys(GROUPS).find((group) => GROUPS[group].split(" ").includes(extension)) ?? "Other";
}

// A rule also covers subdomains: "example.com" matches "cdn.example.com".
export function isExcluded(url, excluded) {
  const host = hostOf(url);
  return words(excluded).some((rule) => host === rule || host.endsWith(`.${rule}`));
}

export function formatSize(bytes) {
  if (!bytes || bytes < 0) return "";
  const units = ["B", "KB", "MB", "GB"];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024;
    unit += 1;
  }
  return `${bytes < 10 && unit ? bytes.toFixed(1) : Math.round(bytes)} ${units[unit]}`;
}
