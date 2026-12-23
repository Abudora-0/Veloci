const lanes = document.getElementById("lanes");
const count = document.getElementById("count");
const shown = document.getElementById("shown");
const percent = document.getElementById("percent");
const state = document.getElementById("state");
const toggle = document.getElementById("toggle");
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

let parts = [];
let running = !still;
let last = 0;

const progress = () => parts.reduce((sum, part) => sum + part.done, 0) / parts.length;

function draw() {
  parts.forEach((part, i) => lanes.children[i].style.setProperty("--done", part.done));
  const done = progress();
  percent.textContent = `${Math.floor(done * 100)}%`;
  lanes.classList.toggle("paused", !running && done < 1);
  state.textContent = done === 1 ? "Finished" : running ? "Downloading" : "Paused";
  toggle.textContent = done === 1 ? "Again" : running ? "Pause" : "Resume";
}

// Changing the number of parts keeps the overall progress.
function split(total) {
  const start = parts.length ? progress() : 0;
  parts = Array.from({ length: total }, () => ({
    done: Math.min(1, start * (0.85 + Math.random() * 0.3)),
    speed: 0.6 + Math.random() * 0.8,
  }));
  lanes.replaceChildren(...parts.map(() => document.createElement("i")));
  shown.textContent = total;
  draw();
}

function tick(now) {
  if (!running) return;
  const seconds = Math.min(0.1, (now - (last || now)) / 1000);
  last = now;
  const each = 0.02 + 0.0022 * parts.length;
  for (const part of parts) part.done = Math.min(1, part.done + part.speed * each * seconds);
  if (progress() === 1) running = false;
  draw();
  requestAnimationFrame(tick);
}

function run() {
  running = true;
  last = 0;
  requestAnimationFrame(tick);
}

count.addEventListener("input", () => split(Number(count.value)));

toggle.addEventListener("click", () => {
  if (progress() === 1) {
    parts = [];
    split(Number(count.value));
    run();
  } else if (running) {
    running = false;
  } else {
    run();
  }
  draw();
});

split(Number(count.value));
for (const part of parts) part.done = 0.18 + Math.random() * 0.3;
draw();
if (running) run();
