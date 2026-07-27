/**
 * Popup UI — key → model → JD → prefs → result
 * API keys: typed into password field, saved to chrome.storage.local via
 * background. Never logged. Cleared from DOM display after save (masked).
 */

const $ = (id) => document.getElementById(id);

let storedApiKey = "";
let keyDirty = false;

function listToText(arr) {
  return Array.isArray(arr) ? arr.join("\n") : "";
}

function textToList(value) {
  return String(value || "")
    .split(/\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function send(type, payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type, payload }, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!response?.ok) {
        const err = new Error(response?.error || "Request failed");
        err.validation = response?.validation || null;
        reject(err);
        return;
      }
      resolve(response);
    });
  });
}

function readProfile() {
  return {
    name: $("name").value.trim(),
    tone: $("tone").value.trim(),
    background: $("background").value.trim(),
    writingSamples: textToList($("writingSamples").value),
    mustMention: textToList($("mustMention").value),
    avoidPhrases: textToList($("avoidPhrases").value),
    minWords: Number($("minWords").value) || 40,
    maxWords: Number($("maxWords").value) || 90,
    preferredLength: `${$("minWords").value || 40}–${$("maxWords").value || 90} words`,
  };
}

function fillProfile(profile = {}) {
  $("name").value = profile.name || "";
  $("tone").value = profile.tone || "";
  $("background").value = profile.background || "";
  $("writingSamples").value = listToText(profile.writingSamples);
  $("mustMention").value = listToText(profile.mustMention);
  $("avoidPhrases").value = listToText(profile.avoidPhrases);
  $("minWords").value = profile.minWords ?? 40;
  $("maxWords").value = profile.maxWords ?? 90;
  updatePrefsSummary(profile);
}

function updatePrefsSummary(profile) {
  const p = profile || readProfile();
  if (!p.background?.trim()) {
    $("prefsSummary").textContent =
      "Add your background so answers sound like you.";
    return;
  }
  const name = p.name || "You";
  $("prefsSummary").textContent = `${name} · ${p.minWords || 40}–${p.maxWords || 90} words · prefs saved locally`;
}

function maskKey(key) {
  const k = String(key || "");
  if (!k) return "";
  if (k.length <= 8) return "••••••••";
  return `${k.slice(0, 4)}…${k.slice(-4)}`;
}

function setKeyStatus(hasKey, providerGuess) {
  // Never show masked key or cloud-sync copy in the UI.
  $("keyStatus").textContent = hasKey ? "" : "No key saved yet.";
  $("providerBadge").textContent = hasKey
    ? providerGuess && providerGuess !== "auto"
      ? String(providerGuess)
      : "Key on"
    : "Add key";
}

function setBusy(busy) {
  document.body.classList.toggle("busy", busy);
  $("generate").disabled = busy;
  $("generate").textContent = busy ? "Generating…" : "Get result →";
}

function showError(message, validation) {
  const el = $("error");
  el.hidden = false;
  if (validation?.length) {
    el.textContent = validation.map((v) => v.message).join("\n");
    highlightSteps(validation.map((v) => v.step));
  } else {
    el.textContent = message || "Something went wrong.";
  }
  $("section-result").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function clearError() {
  $("error").hidden = true;
  $("error").textContent = "";
}

function showWarnings(warnings = []) {
  const box = $("warnings");
  if (!warnings.length) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  box.hidden = false;
  box.innerHTML = warnings
    .map((w) => `<div class="warning-chip">${escapeHtml(w)}</div>`)
    .join("");
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function highlightSteps(steps = []) {
  document.querySelectorAll(".step").forEach((btn) => {
    btn.classList.remove("is-active");
  });
  const map = { key: "key", model: "model", jd: "jd", prefs: "prefs", result: "result" };
  for (const s of steps) {
    const jump = map[s];
    const btn = document.querySelector(`.step[data-jump="${jump}"]`);
    if (btn) btn.classList.add("is-active");
  }
}

function refreshStepStates() {
  const hasKey = Boolean(storedApiKey) || (keyDirty && $("apiKey").value.trim());
  const hasModel = Boolean($("model").value.trim());
  const hasJd = Boolean($("jobDescription").value.trim());
  const hasPrefs = Boolean($("background").value.trim());
  const hasResult = Boolean($("final").textContent.trim());

  const flags = {
    key: hasKey,
    model: hasModel,
    jd: hasJd,
    prefs: hasPrefs,
    result: hasResult,
  };

  document.querySelectorAll(".step").forEach((btn) => {
    const jump = btn.dataset.jump;
    btn.classList.toggle("is-done", Boolean(flags[jump]));
  });
}

function currentApiKeyForRequest() {
  if (keyDirty) {
    const typed = $("apiKey").value.trim();
    // If user left the masked placeholder, use stored
    if (typed && typed.includes("…") && storedApiKey) return storedApiKey;
    if (typed) return typed;
  }
  return storedApiKey;
}

async function load() {
  clearError();
  const { settings } = await send("GET_SETTINGS");
  storedApiKey = settings.apiKey || "";
  keyDirty = false;

  if (storedApiKey) {
    $("apiKey").value = maskKey(storedApiKey);
    $("apiKey").dataset.masked = "1";
  } else {
    $("apiKey").value = "";
    delete $("apiKey").dataset.masked;
  }

  $("model").value = settings.model || "gemini-3.6-flash";
  $("draftOnly").checked = settings.draftOnly !== false;
  fillProfile(settings.profile || {});
  setKeyStatus(Boolean(storedApiKey), settings.providerGuess);

  // First-time: open preferences so the flow is obvious
  if (!settings.profile?.background?.trim()) {
    $("prefsBody").classList.remove("is-collapsed");
    $("togglePrefs").textContent = "Collapse";
  }

  refreshStepStates();
}

$("apiKey").addEventListener("focus", () => {
  if ($("apiKey").dataset.masked === "1") {
    $("apiKey").value = "";
    $("apiKey").type = "password";
    delete $("apiKey").dataset.masked;
  }
});

$("apiKey").addEventListener("input", () => {
  keyDirty = true;
  refreshStepStates();
});

$("toggleKey").addEventListener("click", () => {
  const input = $("apiKey");
  if (input.dataset.masked === "1") {
    // Reveal real key only while editing session after unmask clear
    input.value = "";
    delete input.dataset.masked;
    input.type = "text";
    input.placeholder = "Paste key again to replace";
    $("toggleKey").textContent = "Hide";
    keyDirty = true;
    return;
  }
  const show = input.type === "password";
  input.type = show ? "text" : "password";
  $("toggleKey").textContent = show ? "Hide" : "Show";
});

$("saveKey").addEventListener("click", async () => {
  clearError();
  try {
    const typed = $("apiKey").value.trim();
    if (!typed || typed.includes("…")) {
      showError("Paste a full API key before saving.");
      highlightSteps(["key"]);
      return;
    }
    const { settings } = await send("SAVE_SETTINGS", { apiKey: typed });
    storedApiKey = settings.apiKey || typed;
    keyDirty = false;
    $("apiKey").value = maskKey(storedApiKey);
    $("apiKey").type = "password";
    $("apiKey").dataset.masked = "1";
    $("toggleKey").textContent = "Show";
    setKeyStatus(true, settings.providerGuess);
    refreshStepStates();
    document.querySelector('.step[data-jump="model"]').classList.add("is-active");
  } catch (err) {
    showError(err.message);
  }
});

$("clearKey").addEventListener("click", async () => {
  clearError();
  try {
    await send("SAVE_SETTINGS", { apiKey: "" });
    storedApiKey = "";
    keyDirty = false;
    $("apiKey").value = "";
    delete $("apiKey").dataset.masked;
    $("apiKey").type = "password";
    setKeyStatus(false);
    refreshStepStates();
  } catch (err) {
    showError(err.message);
  }
});

$("togglePrefs").addEventListener("click", () => {
  const body = $("prefsBody");
  const collapsed = body.classList.toggle("is-collapsed");
  $("togglePrefs").textContent = collapsed ? "Expand" : "Collapse";
});

$("savePrefs").addEventListener("click", async () => {
  clearError();
  try {
    const profile = readProfile();
    await send("SAVE_SETTINGS", {
      profile,
      model: $("model").value.trim(),
      draftOnly: $("draftOnly").checked,
    });
    updatePrefsSummary(profile);
    refreshStepStates();
    $("prefsSummary").textContent += " · saved";
  } catch (err) {
    showError(err.message);
  }
});

["model", "jobDescription", "background", "name"].forEach((id) => {
  $(id).addEventListener("input", refreshStepStates);
});

document.querySelectorAll(".step").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".step").forEach((b) => b.classList.remove("is-active"));
    btn.classList.add("is-active");
    const target = $(`section-${btn.dataset.jump}`);
    if (btn.dataset.jump === "prefs") {
      $("prefsBody").classList.remove("is-collapsed");
      $("togglePrefs").textContent = "Collapse";
    }
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
});

$("generate").addEventListener("click", async () => {
  clearError();
  showWarnings([]);
  setBusy(true);
  $("copy").disabled = true;
  $("final").textContent = "…";
  $("meta").textContent = "Calling your model…";
  document.querySelectorAll(".step").forEach((b) => b.classList.remove("is-active"));
  document.querySelector('.step[data-jump="result"]').classList.add("is-active");

  try {
    const profile = readProfile();
    const apiKey = currentApiKeyForRequest();
    const { result } = await send("GENERATE", {
      apiKey,
      model: $("model").value.trim(),
      draftOnly: $("draftOnly").checked,
      profile,
      jobDescription: $("jobDescription").value.trim(),
    });

    // Refresh stored key if we just saved one via generate
    if (apiKey && !storedApiKey) storedApiKey = apiKey;
    if (keyDirty && apiKey && !apiKey.includes("…")) {
      storedApiKey = apiKey;
      keyDirty = false;
      $("apiKey").value = maskKey(storedApiKey);
      $("apiKey").dataset.masked = "1";
      $("apiKey").type = "password";
      setKeyStatus(true, result.provider);
    }

    $("final").textContent = result.finalAnswer || "";
    $("meta").textContent = [
      `${result.provider} / ${result.model}`,
      `${result.words} words`,
      `${result.sentences} sentences`,
    ].join(" · ");
    showWarnings(result.warnings || []);
    $("copy").disabled = !result.finalAnswer;
    $("section-result").classList.add("is-highlight");
    updatePrefsSummary(profile);
    refreshStepStates();
  } catch (err) {
    $("final").textContent = "";
    $("meta").textContent = "Couldn’t generate. See error below.";
    showError(err.message, err.validation);
  } finally {
    setBusy(false);
  }
});

$("copy").addEventListener("click", async () => {
  const text = $("final").textContent;
  if (!text.trim()) return;
  try {
    await navigator.clipboard.writeText(text);
    $("meta").textContent = "Copied to clipboard";
  } catch {
    showError("Couldn’t copy. Select the text manually.");
  }
});

load().catch((err) => {
  showError(err.message || String(err));
});
