// The "Download this video" button on players, what was right-clicked, the
// Alt+click bypass, and the page's links for the grabber.
(() => {
  const MIN_WIDTH = 200;
  const MIN_HEIGHT = 130;
  const SOCIAL = /(^|\.)(youtube\.com|instagram\.com|tiktok\.com|twitter\.com|x\.com|reddit\.com|facebook\.com|pinterest\.[a-z.]+|vimeo\.com|dailymotion\.com)$/;
  // The address of one video or post, as opposed to a feed or a home page.
  const POST = /\/(watch\/?\?v=|shorts\/[\w-]|status\/\d|p\/[\w-]|reels?\/[\w-]|video\/\w|videos\/\d|comments\/\w|pin\/\d)|vimeo\.com\/\d|fb\.watch\/|youtu\.be\//;
  const isPost = (url) => POST.test(url);

  // A reloaded extension starts a fresh copy; clear what the last one left.
  for (const left of document.querySelectorAll("veloci-video")) left.remove();

  // An old copy left by a reloaded extension can no longer send.
  const send = async (message) => (chrome.runtime?.id ? chrome.runtime.sendMessage(message).catch(() => null) : null);
  const parentOf = (el) => el.parentElement ?? el.getRootNode().host ?? null;

  // ---- finding videos -----------------------------------------------------

  function videos(root = document) {
    const found = [...root.querySelectorAll("video")];
    // Some players, Reddit's among them, live inside shadow roots.
    if (!found.length) {
      for (const el of root.querySelectorAll("*")) if (el.shadowRoot) found.push(...videos(el.shadowRoot));
    }
    return found;
  }

  // Searching shadow roots walks the whole page, too much to do on every mouse move.
  let found = [];
  let foundAt = -Infinity;
  function recentVideos() {
    if (performance.now() - foundAt > 900) [found, foundAt] = [videos(), performance.now()];
    return found.filter((video) => video.isConnected);
  }

  /** How much of a video worth offering is on screen. */
  function shownArea(video) {
    const box = video.getBoundingClientRect();
    if (box.width < MIN_WIDTH || box.height < MIN_HEIGHT) return 0;
    if (!video.currentSrc && !video.poster && !video.querySelector("source")) return 0;
    const width = Math.min(box.right, innerWidth) - Math.max(box.left, 0);
    const height = Math.min(box.bottom, innerHeight) - Math.max(box.top, 0);
    if (width < box.width / 2 || height < box.height / 2) return 0;
    return getComputedStyle(video).visibility === "hidden" ? 0 : width * height;
  }

  /** The page of the post a video belongs to, so a feed offers the right one. */
  function postUrl(el) {
    if (!SOCIAL.test(location.hostname) || isPost(location.href)) return location.href;
    for (let node = el; node && node !== document.body; node = parentOf(node)) {
      // Past the post itself, links belong to other posts.
      if (node.querySelectorAll?.("video").length > 1) break;
      const permalink = node.getAttribute?.("permalink");
      if (permalink) return new URL(permalink, location.href).href;
      const tiktok = /^xgwrapper-\d+-(\d+)/.exec(node.id);
      if (tiktok) return `https://www.tiktok.com/@_/video/${tiktok[1]}`;
      if (node.matches?.("a[href]") && isPost(node.href)) return node.href;
      const link = [...(node.querySelectorAll?.("a[href]") ?? [])].find((a) => isPost(a.href));
      if (link) return link.href;
      if (node.matches?.("article, [role=article]")) break;
    }
    return location.href;
  }

  // ---- right-click --------------------------------------------------------

  let pointed = null;

  // Sites lay their own layers over pictures and players, so look underneath.
  function under(x, y) {
    const stack = document.elementsFromPoint(x, y);
    for (let i = 0; i < stack.length; i += 1) {
      const inner = stack[i].shadowRoot?.elementsFromPoint(x, y).filter((el) => !stack.includes(el)) ?? [];
      stack.splice(i, 0, ...inner);
      i += inner.length;
    }
    return (
      stack.find((el) => el.tagName === "VIDEO") ??
      stack.find((el) => el.tagName === "IMG") ??
      stack.find((el) => getComputedStyle(el).backgroundImage.startsWith("url("))
    );
  }

  function largestImage(el) {
    let url =
      el.tagName === "IMG"
        ? el.currentSrc || el.src
        : /url\(["']?(.*?)["']?\)/.exec(getComputedStyle(el).backgroundImage)?.[1];
    const sizes = [...(el.srcset ?? "").matchAll(/([^\s,]\S*)\s+([\d.]+)[wx]/g)].sort((a, b) => b[2] - a[2]);
    if (sizes.length) url = sizes[0][1];
    if (!url) return null;
    url = new URL(url, location.href).href;
    // X hands out a small copy unless asked for the original.
    return url.replace(/(pbs\.twimg\.com\/media\/[^?]+\?format=\w+&name=)\w+/, "$1orig");
  }

  function describe(el) {
    if (!el?.isConnected) return null;
    if (el.tagName === "VIDEO") {
      return { kind: "video", src: /^https?:/.test(el.currentSrc) ? el.currentSrc : null, page: postUrl(el) };
    }
    const src = largestImage(el);
    return src && /^https?:/.test(src) ? { kind: "image", src, page: location.href } : null;
  }

  addEventListener("contextmenu", (event) => (pointed = under(event.clientX, event.clientY)), true);
  addEventListener("mousedown", (event) => event.altKey && void send({ type: "bypass" }), true);

  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message.type === "pointed") reply(describe(pointed));
    if (message.type === "page-video") {
      const found = pick();
      reply(found || isPost(location.href) ? { url: found ? postUrl(found) : location.href, title: document.title } : null);
    }
    if (message.type === "links") {
      const links = [...document.querySelectorAll("a[href], video[src], audio[src], source[src], img[src]")].map((el) => ({
        url: el.href || el.src,
        text: (el.textContent || el.alt || el.title || "").trim().slice(0, 120),
        selected: getSelection().containsNode(el, true),
      }));
      reply({ links, title: document.title, hasSelection: !getSelection().isCollapsed });
    }
  });

  // ---- the button ---------------------------------------------------------

  let enabled = false;
  const host = document.createElement("veloci-video");
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `
    <style>
      :host { all: initial; color-scheme: dark; position: fixed; z-index: 2147483647; font: 13px/1.4 "Segoe UI", system-ui, sans-serif; }
      button { font: inherit; color: #f3f6f4; cursor: pointer; }
      .bar { display: flex; justify-content: flex-end; box-shadow: 0 1px 5px rgb(0 0 0 / .55); border-radius: 4px; }
      .pill { display: flex; align-items: center; gap: 6px; padding: 5px 10px 5px 7px; background: #4af78e; color: #00170a; font-weight: 600; border: 0; border-radius: 4px 0 0 4px; }
      .close { padding: 0 8px; background: #0b0d0c; border: 0; border-radius: 0 4px 4px 0; color: #98a29c; font-size: 16px; }
      .close:hover { color: #f3f6f4; }
      .menu { position: absolute; top: calc(100% + 4px); right: 0; width: 250px; max-height: min(330px, 60vh); overflow: auto; background: #0b0d0c; border: 1px solid #262b28; border-radius: 6px; padding: 4px; box-shadow: 0 8px 28px rgb(0 0 0 / .6); scrollbar-width: thin; scrollbar-color: #262b28 transparent; }
      .menu button { display: block; width: 100%; text-align: left; background: none; border: 0; border-radius: 3px; padding: 6px 9px; }
      .menu button:hover, .menu button:focus-visible { background: #232825; outline: none; }
      small { display: block; color: #98a29c; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
      p, h2 { margin: 0; padding: 6px 9px; color: #98a29c; font: inherit; }
      hr { margin: 4px 0; border: 0; border-top: 1px solid #262b28; }
      :focus-visible { outline: 2px solid #f3f6f4; outline-offset: 1px; }
      [hidden] { display: none; }
    </style>
    <div class="bar">
      <button class="pill" type="button">
        <svg viewBox="0 0 100 100" width="15" height="15" fill="currentColor" aria-hidden="true"><path d="M10 16 46 6c30 4 46 30 38 56-6 18-22 29-46 34 16-16 23-30 19-44-5-15-22-20-47-11z"/></svg>
        Download this video
      </button>
      <button class="close" type="button" title="Hide for this video" aria-label="Hide for this video">&times;</button>
    </div>
    <div class="menu" hidden></div>`;
  const pill = root.querySelector(".pill");
  const menu = root.querySelector(".menu");

  const dismissed = new WeakSet();
  let video = null;
  let pointer = null;
  let reported = ""; // the address the toolbar badge was told about

  const holds = (box, { x, y }) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;

  /** The video under the pointer, else the one playing, else the largest. */
  function pick() {
    const shown = recentVideos()
      .filter((v) => !dismissed.has(v))
      .map((v) => [v, shownArea(v)])
      .filter(([, area]) => area);
    const hovered = pointer && shown.find(([v]) => holds(v.getBoundingClientRect(), pointer));
    if (hovered) return hovered[0];
    shown.sort(([a, x], [b, y]) => a.paused - b.paused || y - x);
    return shown[0]?.[0] ?? null;
  }

  function place() {
    const box = video.getBoundingClientRect();
    host.style.top = `${Math.max(8, box.top + 8)}px`;
    host.style.right = `${Math.max(8, document.documentElement.clientWidth - box.right + 8)}px`;
  }

  function update() {
    // The extension was reloaded or removed: this copy is finished.
    if (!chrome.runtime?.id) {
      clearInterval(timer);
      return host.remove();
    }
    if (menu.hidden || !video?.isConnected) {
      menu.hidden = true;
      video = enabled && !document.hidden ? pick() : null;
    }
    if (!video) return host.remove();
    // Fullscreen only paints the fullscreen element and its children.
    const parent = document.fullscreenElement ?? document.documentElement;
    if (host.parentNode !== parent) parent.append(host);
    place();
    if (reported !== location.href) {
      reported = location.href;
      void send({ type: "seen" });
    }
  }

  const timer = setInterval(update, 1000);
  let queued = false;
  const soon = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      update();
    });
  };
  addEventListener("mousemove", (event) => {
    if (event.composedPath().includes(host)) return;
    pointer = { x: event.clientX, y: event.clientY };
    soon();
  }, { capture: true, passive: true });
  addEventListener("scroll", soon, { capture: true, passive: true });
  addEventListener("resize", soon, { passive: true });
  addEventListener("playing", soon, true);
  addEventListener("click", (event) => !event.composedPath().includes(host) && (menu.hidden = true), true);
  for (const type of ["click", "mousedown", "pointerdown", "dblclick"]) host.addEventListener(type, (e) => e.stopPropagation());

  root.querySelector(".close").addEventListener("click", () => {
    if (video) dismissed.add(video);
    video = null;
    menu.hidden = true;
    host.remove();
  });

  // ---- the menu -----------------------------------------------------------

  // The app picks the closest quality the site has.
  const QUALITIES = [["best", "Best quality"], ["1080p", "1080p"], ["720p", "720p"], ["480p", "480p"], ["360p", "360p"], ["audio", "Sound only"]];

  const element = (tag, text = "") => Object.assign(document.createElement(tag), { textContent: text });
  const fileOf = (url) => new URL(url).pathname.split("/").pop();

  function option(label, detail, item, options) {
    const button = element("button", label);
    button.type = "button";
    if (detail) button.append(element("small", detail));
    button.addEventListener("click", async () => {
      menu.replaceChildren(element("p", "Sending to Veloci…"));
      const result = await send({ type: "send", items: [item], ...options });
      const sent = options.start ? "Downloading in Veloci." : "Opened in Veloci.";
      menu.firstChild.textContent = result?.ok ? sent : result?.error ?? "Reload the page and try again.";
      setTimeout(() => (menu.hidden = true), result?.ok ? 1500 : 5000);
    });
    return button;
  }

  pill.addEventListener("click", async () => {
    if (!menu.hidden) return void (menu.hidden = true);
    const target = video;
    const media = (await send({ type: "media" }))?.media ?? [];
    const page = postUrl(target);
    const pageItem = { url: page, referer: document.referrer || page };

    const streams = [...media];
    const direct = target.currentSrc;
    if (/^https?:/.test(direct) && !streams.some((m) => m.url === direct)) streams.unshift({ url: direct, kind: "Video file", referer: location.href });
    const playing = streams.map((m) =>
      option(m.kind, fileOf(m.url), { url: m.url, referer: m.referer ?? page, title: document.title }, { start: false })
    );

    // On a feed with no address for this post, the page's own address is no use.
    const feed = SOCIAL.test(location.hostname) && !isPost(page);
    const qualities = feed
      ? [element("p", "Open this post on its own page to choose a quality.")]
      : [
          ...QUALITIES.map(([quality, label]) => option(label, "", pageItem, { start: true, quality })),
          option("More choices in Veloci…", "", pageItem, { start: false }),
        ];

    // Sites the app knows are best read from their page; elsewhere the stream
    // the player loaded is the surest thing.
    const groups = isPost(page) ? [["This video", qualities], ["Loaded by the player", playing]] : [["Loaded by the player", playing], ["From this page", qualities]];
    const shown = groups.filter(([, buttons]) => buttons.length);
    menu.replaceChildren(
      ...shown.flatMap(([title, buttons], i) => [...(i ? [element("hr")] : []), element("h2", title), ...buttons])
    );
    menu.hidden = false;
  });

  // ---- settings -----------------------------------------------------------

  async function refresh() {
    const settings = await chrome.storage.local.get({ videoButton: true, excluded: "" });
    const site = location.hostname.replace(/^www\./, "");
    const excluded = settings.excluded.toLowerCase().split(/[\s,]+/).filter(Boolean);
    enabled = settings.videoButton && !excluded.some((rule) => site === rule || site.endsWith(`.${rule}`));
    update();
  }
  chrome.storage.onChanged.addListener((_changes, area) => area === "local" && void refresh());
  void refresh();
})();
