import { DEFAULTS, loadSettings } from "./shared.js";

const inputs = Object.keys(DEFAULTS).map((id) => document.getElementById(id));

function show(settings) {
  for (const input of inputs) {
    if (input.type === "checkbox") input.checked = settings[input.id];
    else input.value = settings[input.id];
  }
}

async function save(values) {
  await chrome.storage.local.set(values);
  document.getElementById("saved").textContent = "Saved.";
}

for (const input of inputs) {
  input.addEventListener("change", () => {
    let value = input.type === "checkbox" ? input.checked : input.value;
    if (input.type === "number") value = Math.max(0, Number(value) || 0);
    void save({ [input.id]: value });
  });
}

document.getElementById("reset").addEventListener("click", async () => {
  await save(DEFAULTS);
  show(DEFAULTS);
});

show(await loadSettings());
