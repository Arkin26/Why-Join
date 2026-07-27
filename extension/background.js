/**
 * Service worker — runs generation. API key is read from chrome.storage.local
 * and sent only to the provider endpoint (never logged).
 */

import { runGeneration } from "./lib/generate.js";
import { loadSettings, saveSettings } from "./lib/storage.js";
import { peekProvider } from "./lib/llm.js";

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  handleMessage(message)
    .then(sendResponse)
    .catch((err) => {
      sendResponse({
        ok: false,
        error: err?.message || String(err),
        validation: err?.validation || null,
      });
    });
  return true; // async response
});

async function handleMessage(message) {
  const type = message?.type;

  if (type === "GET_SETTINGS") {
    const settings = await loadSettings();
    return {
      ok: true,
      settings: {
        ...settings,
        // Do not send raw key to popup if we can avoid it — popup needs it
        // for the password field when editing. Still keep it local-only.
        hasApiKey: Boolean(settings.apiKey),
        providerGuess: peekProvider({
          apiKey: settings.apiKey,
          model: settings.model,
        }),
      },
    };
  }

  if (type === "SAVE_SETTINGS") {
    const settings = await saveSettings(message.payload || {});
    return {
      ok: true,
      settings: {
        ...settings,
        hasApiKey: Boolean(settings.apiKey),
        providerGuess: peekProvider({
          apiKey: settings.apiKey,
          model: settings.model,
        }),
      },
    };
  }

  if (type === "GENERATE") {
    const stored = await loadSettings();
    const payload = message.payload || {};

    // Prefer key from storage; allow one-shot override from popup only if
    // user just typed a new key that hasn't been saved yet.
    const apiKey = String(payload.apiKey || stored.apiKey || "").trim();
    const model = String(payload.model || stored.model || "").trim();
    const profile = { ...stored.profile, ...(payload.profile || {}) };
    const jobDescription = String(payload.jobDescription || "").trim();
    const draftOnly =
      payload.draftOnly !== undefined ? payload.draftOnly : stored.draftOnly;

    // Persist non-secret prefs + model so next open is ready.
    // Only write apiKey when a new non-empty key was provided.
    const toSave = {
      model,
      draftOnly,
      profile,
    };
    if (payload.apiKey && String(payload.apiKey).trim()) {
      toSave.apiKey = String(payload.apiKey).trim();
    }
    await saveSettings(toSave);

    const result = await runGeneration({
      apiKey,
      model,
      profile,
      jobDescription,
      draftOnly: draftOnly !== false,
    });

    return { ok: true, result };
  }

  return { ok: false, error: `Unknown message type: ${type}` };
}
