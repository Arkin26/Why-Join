/**
 * Local-only settings. API keys never leave the device except as
 * Authorization headers to the LLM provider the user chose.
 */

const STORAGE_KEY = "whyJoinSettings";

export const DEFAULT_PROFILE = {
  name: "",
  background: "",
  tone: "Confident, conversational, builder-oriented. Direct — not corporate.",
  writingSamples: [],
  mustMention: [],
  avoidPhrases: [
    "passionate about",
    "excited to leverage",
    "synergy",
    "thrilled to",
    "hit the ground running",
    "leverage my skills",
  ],
  preferredActionWords: [
    "build",
    "ship",
    "ownership",
    "impact",
    "end-to-end",
  ],
  preferredLength: "40–90 words",
  minWords: 40,
  maxWords: 90,
};

export const DEFAULT_SETTINGS = {
  apiKey: "",
  model: "gemini-3.6-flash",
  draftOnly: true,
  profile: { ...DEFAULT_PROFILE },
};

export async function loadSettings() {
  const data = await chrome.storage.local.get(STORAGE_KEY);
  const saved = data[STORAGE_KEY] || {};
  return {
    ...DEFAULT_SETTINGS,
    ...saved,
    profile: {
      ...DEFAULT_PROFILE,
      ...(saved.profile || {}),
    },
  };
}

export async function saveSettings(partial) {
  const current = await loadSettings();
  const next = {
    ...current,
    ...partial,
    profile: {
      ...current.profile,
      ...(partial.profile || {}),
    },
  };
  // Never accidentally persist empty key over a real one when UI sends blank
  // after masking — callers should pass apiKey only when intentionally set.
  await chrome.storage.local.set({ [STORAGE_KEY]: next });
  return next;
}

/** Mask for UI display — never show full key in the DOM after save. */
export function maskApiKey(key) {
  const k = String(key || "");
  if (!k) return "";
  if (k.length <= 8) return "••••••••";
  return `${k.slice(0, 4)}…${k.slice(-4)}`;
}
