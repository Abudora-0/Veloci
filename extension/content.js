// The "Download video" button over players, the Alt+click bypass, and the page's
// links for the grabber.
(() => {
  const MIN_WIDTH = 220;
  const MIN_HEIGHT = 120;

  const send = (message) => chrome.runtime.sendMessage(message).catch(() => null);

  addEventListener("mousedown", (event) => event.altKey && void send({ type: "bypass" }), true);

  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message.type !== "links") return;
    const links = [...document.querySelectorAll("a[href], video[src], audio[src], source[src], img[src]")].map((el) => ({
      url: el.href || el.src,
      text: (el.textContent || el.alt || el.title || "").trim().slice(0, 120),
      selected: getSelection().containsNode(el, true),
    }));
    reply({ links, title: document.title, hasSelection: !getSelection().isCollapsed });
  });

  let enabled = false;
  const host = document.createElement("div");
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `
    <style>
      :host { all: initial; color-scheme: dark; position: fixed; z-index: 2147483647; font: 13px/1.4 "Segoe UI", system-ui, sans-serif; }
      button { font: inherit; color: #f3f6f4; cursor: pointer; }
      .pill { display: flex; align-items: center; gap: 6px; padding: 5px 10px 5px 7px; background: #4af78e; color: #00170a; font-weight: 600; border: 0; border-radius: 4px; box-shadow: 0 1px 4px rgb(0 0 0 / .5); }
      .menu { position: absolute; top: calc(100% + 4px); right: 0; width: 250px; max-height: 330px; overflow: auto; background: #0b0d0c; border: 1px solid #262b28; border-radius: 6px; padding: 4px; box-shadow: 0 8px 28px rgb(0 0 0 / .6); scrollbar-width: thin; scrollbar-color: #262b28 transparent; }
      .menu button { display: block; width: 100%; text-align: left; background: none; border: 0; border-radius: 3px; padding: 6px 9px; }
      .menu button:hover, .menu button:focus-visible { background: #232825; outline: none; }
      small { display: block; color: #98a29c; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
      p, h2 { margin: 0; padding: 6px 9px; color: #98a29c; font: inherit; }
      hr { margin: 4px 0; border: 0; border-top: 1px solid #262b28; }
      :focus-visible { outline: 2px solid #f3f6f4; outline-offset: 1px; }
      [hidden] { display: none; }
    </style>
    <button class="pill" type="button">
      <svg viewBox="0 0 100 100" width="15" height="15" fill="currentColor" aria-hidden="true"><path d="M10 16 46 6c30 4 46 30 38 56-6 18-22 29-46 34 16-16 23-30 19-44-5-15-22-20-47-11z"/></svg>
      Download video
    </button>
    <div class="menu" hidden></div>`;
  const pill = root.querySelector(".pill");
  const menu = root.querySelector(".menu");

  let video = null;
  let hideTimer = 0;

  function place() {
    const box = video.getBoundingClientRect();
    host.style.top = `${Math.max(8, box.top + 8)}px`;
    host.style.right = `${Math.max(8, document.documentElement.clientWidth - box.right + 8)}px`;
  }

  function show(target) {
    clearTimeout(hideTimer);
    if (video !== target) menu.hidden = true;
    video = target;
    // Fullscreen only paints the fullscreen element and its children.
    const parent = document.fullscreenElement ?? document.documentElement;
    if (host.parentNode !== parent) parent.append(host);
    place();
    hideLater(3000);
  }

  function hideLater(delay) {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => menu.hidden && host.remove(), delay);
  }

  const bigEnough = (el) => {
    const box = el.getBoundingClientRect();
    return box.width >= MIN_WIDTH && box.height >= MIN_HEIGHT;
  };

  // Players cover the video with their own layers, so look through them.
  addEventListener(
    "mousemove",
    (event) => {
      if (!enabled || event.composedPath().includes(host)) return clearTimeout(hideTimer);
      const found = [...document.querySelectorAll("video")].find((el) => {
        const box = el.getBoundingClientRect();
        return event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom && bigEnough(el);
      });
      if (found) show(found);
    },
    { capture: true, passive: true }
  );
  addEventListener("playing", (e) => enabled && e.target.tagName === "VIDEO" && bigEnough(e.target) && show(e.target), true);
  addEventListener("scroll", () => host.isConnected && place(), { capture: true, passive: true });
  addEventListener("click", (e) => !e.composedPath().includes(host) && ((menu.hidden = true), hideLater(1500)), true);
  for (const type of ["click", "mousedown", "pointerdown", "dblclick"]) host.addEventListener(type, (e) => e.stopPropagation());

  // The app picks the closest quality the site has.
  const QUALITIES = [["best", "Best quality"], ["1080p", "1080p"], ["720p", "720p"], ["480p", "480p"], ["audio", "Sound only"]];

  const element = (tag, text = "") => Object.assign(document.createElement(tag), { textContent: text });

  function option(label, detail, item, options) {
    const button = element("button", label);
    button.type = "button";
    if (detail) button.append(element("small", detail));
    button.addEventListener("click", async () => {
      menu.replaceChildren(element("p", "Sending to Veloci…"));
      const result = await send({ type: "send", items: [item], ...options });
      const sent = options.start ? "Downloading in Veloci." : "Opened in Veloci.";
      menu.firstChild.textContent = result?.ok ? sent : result?.error ?? "Reload the page and try again.";
      setTimeout(() => ((menu.hidden = true), hideLater(0)), result?.ok ? 1500 : 5000);
    });
    return button;
  }

  pill.addEventListener("click", async () => {
    if (!menu.hidden) return void (menu.hidden = true);
    const media = (await send({ type: "media" }))?.media ?? [];
    const page = location.href;
    const pageItem = { url: page, referer: document.referrer || page };
    const choices = [
      ...QUALITIES.map(([quality, label]) => option(label, "", pageItem, { start: true, quality })),
      option("More choices in Veloci…", "", pageItem, { start: false }),
    ];
    const direct = video?.currentSrc;
    if (/^https?:/.test(direct ?? "") && !media.some((m) => m.url === direct)) media.unshift({ url: direct, kind: "Video file", referer: page });
    if (media.length) choices.push(document.createElement("hr"), element("h2", "Playing on this page"));
    for (const m of media) {
      const name = new URL(m.url).pathname.split("/").pop();
      choices.push(option(m.kind, name, { url: m.url, referer: m.referer ?? page, title: document.title }, { start: false }));
    }
    menu.replaceChildren(...choices);
    menu.hidden = false;
  });

  async function refresh() {
    const settings = await chrome.storage.local.get({ videoButton: true, excluded: "" });
    const site = location.hostname.replace(/^www\./, "");
    const excluded = settings.excluded.toLowerCase().split(/[\s,]+/).filter(Boolean);
    enabled = settings.videoButton && !excluded.some((rule) => site === rule || site.endsWith(`.${rule}`));
    if (!enabled) host.remove();
  }
  chrome.storage.onChanged.addListener((_changes, area) => area === "local" && void refresh());
  void refresh();
})();
