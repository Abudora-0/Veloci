// The "Site logins" page of Settings.

import { showToast } from "./controls";
import { $, fire } from "./engine";
import { addLogin, engineConfig, saveSettings, settings } from "./settings";

const site = $<HTMLInputElement>("#login-site");
const user = $<HTMLInputElement>("#login-user");
const password = $<HTMLInputElement>("#login-password");
const list = $("#logins");

/** "https://www.example.com/page" and "example.com" both mean example.com. */
function hostFrom(text: string): string {
  try {
    const url = new URL(text.includes("://") ? text : `https://${text}`);
    return url.hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function renderLogins() {
  list.replaceChildren(
    ...settings.logins.map((login) => {
      const row = document.createElement("li");
      const name = Object.assign(document.createElement("strong"), { textContent: login.site });
      const who = Object.assign(document.createElement("span"), { textContent: login.user });
      const remove = Object.assign(document.createElement("button"), { type: "button", className: "btn", textContent: "Remove" });
      remove.addEventListener("click", () => {
        settings.logins = settings.logins.filter((other) => other !== login);
        saveSettings();
        renderLogins();
        fire(engineConfig());
      });
      row.append(name, who, remove);
      return row;
    })
  );
  list.hidden = !settings.logins.length;
}

async function add() {
  const host = hostFrom(site.value.trim());
  if (!host || !user.value || !password.value) {
    showToast("error", "Fill in all three", "The site, your user name and the password.");
    return;
  }
  try {
    await addLogin(host, user.value, password.value);
  } catch (err) {
    showToast("error", "Couldn't save the password", String(err));
    return;
  }
  site.value = user.value = password.value = "";
  renderLogins();
  fire(engineConfig());
}

$("#login-add").addEventListener("click", () => void add());
// Enter would otherwise close the Settings window.
for (const field of [site, user, password]) {
  field.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    void add();
  });
}
