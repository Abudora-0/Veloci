const svg = (body: string, size = 16) =>
  `<svg viewBox="0 0 20 20" width="${size}" height="${size}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

export const ICONS = {
  add: svg('<path d="M10 4v12M4 10h12"/>'),
  start: svg('<path d="M6.5 4.5v11l9-5.5z"/>'),
  pause: svg('<path d="M7 4.5v11m6-11v11"/>'),
  remove: svg('<path d="M4 6h12M8 6V4h4v2m-6.5 0 .7 10h7.6l.7-10"/>'),
  site: svg('<circle cx="10" cy="10" r="6.5"/><path d="M3.5 10h13M10 3.5c4 4 4 9 0 13-4-4-4-9 0-13"/>'),
  schedule: svg('<circle cx="10" cy="10" r="6.5"/><path d="M10 6v4l2.8 1.8"/>'),
  settings: svg('<path d="M3 6h7m4 0h3M3 14h3m4 0h7"/><circle cx="12" cy="6" r="2"/><circle cx="8" cy="14" r="2"/>'),
  search: svg('<circle cx="9" cy="9" r="4.5"/><path d="m12.5 12.5 4 4"/>'),
  folder: svg('<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h3l1.5 2h6.5A1.5 1.5 0 0 1 17 8.5v5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 13.5z"/>'),
  caret: svg('<path d="m5.5 8 4.5 4.5L14.5 8"/>', 12),
  up: svg('<path d="m5 12 5-5 5 5"/>', 10),
  down: svg('<path d="m5 8 5 5 5-5"/>', 10),

  all: svg('<path d="M3.5 5.5h13m-13 4.5h13m-13 4.5h13"/>'),
  video: svg('<rect x="3" y="4.5" width="14" height="11" rx="1.5"/><path d="M8.5 7.8v4.4l3.7-2.2z"/>'),
  audio: svg('<path d="M7.5 14V5l8-1.5v9"/><circle cx="5.5" cy="14" r="2"/><circle cx="13.5" cy="12.5" r="2"/>'),
  archive: svg('<path d="M3.5 4h13v3.5h-13zM4.5 7.5V16h11V7.5M8 10.5h4"/>'),
  program: svg('<rect x="3" y="4" width="14" height="12" rx="1.5"/><path d="M3 7.5h14"/>'),
  document: svg('<path d="M5 3h6.5L15 6.5V17H5zM11.5 3v3.5H15M7.5 10h5m-5 3h5"/>'),
  image: svg('<rect x="3" y="4" width="14" height="12" rx="1.5"/><path d="m3.5 14 4-4 3 3 2-2 4 4"/><circle cx="12.5" cy="7.5" r="1"/>'),
  other: svg('<path d="M5 3h6.5L15 6.5V17H5zM11.5 3v3.5H15"/>'),
  unfinished: svg('<path d="M10 3.5v9m0 0 3.5-3.5M10 12.5 6.5 9M4 16.5h12"/>'),
  finished: svg('<path d="m4 10.5 4 4 8-9"/>'),
  failed: svg('<path d="M10 3.5 17 16H3zM10 8.5v3.5m0 2v.01"/>'),
};
