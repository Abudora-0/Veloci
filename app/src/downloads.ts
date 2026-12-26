// The list of downloads and what kind of thing each one is.

import { convertFileSrc } from "@tauri-apps/api/core";

export type Status = "queued" | "downloading" | "done" | "failed" | "cancelled" | "paused";
export type Category = "video" | "audio" | "archive" | "program" | "document" | "image" | "other";

export interface Progress {
  percent: number | null;
  speed: string | null;
  eta: string | null;
  downloaded: string | null;
  total: string | null;
  connections: number | null;
  map: number[] | null; // percent done of each stretch of the file
}

export interface Download extends Progress {
  url: string;
  order: number; // lower is nearer the top
  status: Status;
  waiting: boolean; // asked to start, no free slot yet
  place: number | null; // where it is in line while waiting, 1 is next
  title: string | null;
  duration: number | null;
  filesize: number | null;
  thumbnail: string | null; // on the web
  preview: string | null; // saved on this PC
  destPath: string | null;
  destDir: string | null;
  error: string | null;
}

export interface EngineRecord {
  url: string;
  status: Status;
  dest_path: string | null;
  dest_dir: string | null;
  error: string | null;
  title: string | null;
  duration: number | null;
  filesize: number | null;
  thumbnail: string | null;
  preview: string | null;
}

export const NO_PROGRESS: Progress = {
  percent: null,
  speed: null,
  eta: null,
  downloaded: null,
  total: null,
  connections: null,
  map: null,
};

export const downloads = new Map<string, Download>();
let topOrder = 0;

export function create(url: string): Download {
  const download: Download = {
    url,
    order: --topOrder,
    status: "queued",
    waiting: false,
    place: null,
    title: null,
    duration: null,
    filesize: null,
    thumbnail: null,
    preview: null,
    destPath: null,
    destDir: null,
    error: null,
    ...NO_PROGRESS,
  };
  downloads.set(url, download);
  return download;
}

// The query makes the webview load a preview again after it has changed.
export const localImage = (path: string) => `${convertFileSrc(path)}?${Date.now()}`;

export function merge(record: EngineRecord) {
  const download = downloads.get(record.url) ?? create(record.url);
  // The database can lag behind a download that's already running.
  if (download.status !== "downloading") download.status = record.status;
  download.destPath = record.dest_path;
  download.destDir = record.dest_dir;
  download.error = record.error;
  download.title = record.title ?? download.title;
  download.duration = record.duration ?? download.duration;
  download.filesize = record.filesize ?? download.filesize;
  download.thumbnail = record.thumbnail ?? download.thumbnail;
  if (record.preview) download.preview = localImage(record.preview);
}

export const isActive = (d: Download) => d.status === "downloading" || d.waiting;
export const isWaiting = (d: Download) => !d.waiting && (d.status === "queued" || d.status === "paused");
export const hasFailed = (d: Download) => !d.waiting && (d.status === "failed" || d.status === "cancelled");
export const canStart = (d: Download) => isWaiting(d) || hasFailed(d);

const EXTENSIONS: Record<Exclude<Category, "other">, string> = {
  video: "mp4 mkv avi mov wmv flv webm m4v mpg mpeg 3gp ts m3u8 mpd",
  audio: "mp3 m4a aac flac wav ogg opus wma",
  archive: "zip rar 7z gz tar xz bz2 iso img",
  program: "exe msi msix apk dmg pkg deb rpm bin",
  document: "pdf epub doc docx xls xlsx ppt pptx txt csv rtf",
  image: "jpg jpeg png gif webp bmp svg avif",
};
const CATEGORY_OF = new Map(
  Object.entries(EXTENSIONS).flatMap(([category, list]) => list.split(" ").map((e) => [e, category as Category] as const))
);

export function extensionOf(text: string | null): string {
  return /\.([a-z0-9]{1,5})$/i.exec(text ?? "")?.[1].toLowerCase() ?? "";
}

export function categoryOf(download: Download): Category {
  const path = download.url.split(/[?#]/)[0];
  for (const name of [download.destPath, download.title, path]) {
    const category = CATEGORY_OF.get(extensionOf(name));
    if (category) return category;
  }
  // A page address without a file name is a video page, unless a file came of it.
  return download.destPath && extensionOf(download.destPath) ? "other" : "video";
}

export const nameOf = (download: Download) =>
  download.title ?? (download.destPath ? download.destPath.split(/[\\/]/).pop()! : download.url);

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}
