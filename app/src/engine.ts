// Talking to the download engine, and the status bar message.

import { invoke } from "@tauri-apps/api/core";

export const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

export function setStatus(message: string) {
  $("#status-msg").textContent = message;
  $("#status-msg").title = message;
}

export function send(payload: Record<string, unknown>) {
  return invoke("send_engine_command", { payload }).catch((err) => {
    setStatus(`Couldn't reach the engine: ${err}`);
    throw err;
  });
}

/** send() for callers with nothing to undo; the failure is in the status bar. */
export const fire = (payload: Record<string, unknown>) => void send(payload).catch(() => {});

export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
