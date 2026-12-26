export function formatDuration(seconds: number | null): string {
  if (seconds == null) return "";
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = (total % 60).toString().padStart(2, "0");
  return h > 0 ? `${h}:${m.toString().padStart(2, "0")}:${s}` : `${m}:${s}`;
}

export function formatBytes(bytes: number | null): string {
  if (bytes == null || Number.isNaN(bytes) || bytes < 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${Number(value.toFixed(unit === 0 ? 0 : 1))} ${units[unit]}`;
}

// The engine reports sizes and rates as "10.52MiB" or "512.00KiB/s".
export function parseHumanBytes(text: string | null): number | null {
  const match = text?.trim().match(/^~?\s*([\d.]+)\s*([KMGT])?(i)?B(?:\/s)?$/i);
  if (!match) return null;
  const power = match[2] ? "KMGT".indexOf(match[2].toUpperCase()) + 1 : 0;
  return parseFloat(match[1]) * (match[3] ? 1024 : 1000) ** power;
}

export function parsePercent(text: string | null): number | null {
  if (!text) return null;
  const value = parseFloat(text);
  return Number.isNaN(value) ? null : value;
}

export function ordinal(n: number): string {
  const tail = n % 100 > 10 && n % 100 < 14 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${tail}`;
}
