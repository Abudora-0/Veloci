import { extensionOf, fileName, formatSize, hostOf } from "./shared.js";

const $ = (selector) => document.querySelector(selector);
const { id: windowId } = await chrome.windows.getCurrent();

// The background saves the question once this window exists.
async function question() {
  for (let tries = 0; tries < 20; tries += 1) {
    const found = await chrome.runtime.sendMessage({ type: "question", windowId });
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return null;
}

const found = await question();
const { url, filename } = found?.entry ?? { url: "" };
const name = filename?.split(/[\\/]/).pop() || fileName(url) || url;
const type = extensionOf(name);
$("#name").textContent = name;
$("#name").title = url;
$("#facts").textContent = [formatSize(found?.size), hostOf(url)].filter(Boolean).join(" from ");
$("#kind").textContent = type || "file";
$("#type").textContent = `.${type}`;
$("#never-row").hidden = !type;

for (const button of document.querySelectorAll("[data-choice]")) {
  button.addEventListener("click", async () => {
    document.body.inert = true;
    const neverAskType = $("#never").checked ? type : "";
    const result = await chrome.runtime.sendMessage({
      type: "answer",
      windowId,
      choice: button.dataset.choice,
      neverAskType,
    });
    document.body.inert = false;
    $("#error").textContent = result.error ?? "";
    $("#error").hidden = result.ok;
  });
}
addEventListener("keydown", (event) => event.key === "Escape" && window.close());
