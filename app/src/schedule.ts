// Starts and stops the queue at the times set in the Scheduler window.

import { pauseAll, startAllWaiting } from "./actions";
import { $, setStatus } from "./engine";
import { saveSettings, Schedule, settings } from "./settings";

const DAY = 24 * 60;
// Without a stop time there is only a start, and timers can run a little late
// in a minimized window.
const START_GRACE = 10;

const minutes = (time: string) => {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
};

/** Is now inside the schedule? A stop before the start means the next morning. */
export function isDue(schedule: Schedule, now: Date): boolean {
  if (!schedule.on || !schedule.start) return false;
  const start = minutes(schedule.start);
  const length = schedule.stop ? (minutes(schedule.stop) - start + DAY) % DAY || DAY : START_GRACE;
  const current = now.getHours() * 60 + now.getMinutes();
  return [0, 1].some((daysAgo) => {
    const day = (now.getDay() - daysAgo + 7) % 7;
    const since = current + daysAgo * DAY - start;
    return schedule.days.includes(day) && since >= 0 && since < length;
  });
}

let running = false;

function tick() {
  const due = isDue(settings.schedule, new Date());
  if (due === running) return;
  running = due;
  if (due) {
    setStatus("Started by the scheduler.");
    void startAllWaiting();
  } else if (settings.schedule.on && settings.schedule.stop) {
    setStatus("Paused by the scheduler.");
    pauseAll();
  }
}

export function startScheduler() {
  tick();
  setInterval(tick, 10_000);
}

// ---- the window -----------------------------------------------------------------------

const dialog = $<HTMLDialogElement>("#schedule-dialog");
const onBox = $<HTMLInputElement>("#schedule-on");
const startInput = $<HTMLInputElement>("#schedule-start");
const stopBox = $<HTMLInputElement>("#schedule-stops");
const stopInput = $<HTMLInputElement>("#schedule-stop");
const dayBoxes = [...document.querySelectorAll<HTMLInputElement>("#schedule-days input")];

function enable() {
  $<HTMLFieldSetElement>("#schedule-times").disabled = !onBox.checked;
  stopInput.disabled = !stopBox.checked;
}

export function renderSchedule() {
  const { on, start } = settings.schedule;
  $("#stat-schedule").textContent = on ? `Scheduled for ${start}` : "";
}

$("#schedule-btn").addEventListener("click", () => {
  const { on, start, stop, days } = settings.schedule;
  onBox.checked = on;
  startInput.value = start;
  stopBox.checked = Boolean(stop);
  stopInput.value = stop || "07:00";
  for (const box of dayBoxes) box.checked = days.includes(Number(box.value));
  enable();
  dialog.showModal();
});
onBox.addEventListener("change", enable);
stopBox.addEventListener("change", enable);
$("#schedule-cancel").addEventListener("click", () => dialog.close());
$("#schedule-form").addEventListener("submit", () => {
  settings.schedule = {
    on: onBox.checked,
    start: startInput.value || "01:00",
    stop: stopBox.checked ? stopInput.value : "",
    days: dayBoxes.filter((box) => box.checked).map((box) => Number(box.value)),
  };
  saveSettings();
  renderSchedule();
  // Turning it off must not count as reaching the stop time.
  if (!settings.schedule.on) running = false;
  tick();
});
