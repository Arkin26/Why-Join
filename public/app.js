const $ = (id) => document.getElementById(id);

function listToText(arr) {
  return Array.isArray(arr) ? arr.join("\n") : "";
}

function textToList(value) {
  return value
    .split(/\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function wordsToList(value) {
  return value
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function fillProfile(profile) {
  $("name").value = profile.name || "";
  $("background").value = profile.background || "";
  $("tone").value = profile.tone || "";
  $("writingSamples").value = listToText(profile.writingSamples);
  $("mustMention").value = listToText(profile.mustMention);
  $("avoidPhrases").value = listToText(profile.avoidPhrases);
  $("preferredActionWords").value = listToText(profile.preferredActionWords);
  $("minWords").value = profile.minWords ?? 70;
  $("maxWords").value = profile.maxWords ?? 120;
}

function readProfile() {
  return {
    name: $("name").value.trim(),
    background: $("background").value.trim(),
    tone: $("tone").value.trim(),
    writingSamples: textToList($("writingSamples").value),
    mustMention: textToList($("mustMention").value),
    avoidPhrases: textToList($("avoidPhrases").value),
    preferredActionWords: wordsToList($("preferredActionWords").value),
    preferredLength: `${$("minWords").value}–${$("maxWords").value} words`,
    minWords: Number($("minWords").value) || 70,
    maxWords: Number($("maxWords").value) || 120,
  };
}

function setBusy(busy) {
  $("generate").disabled = busy;
  $("saveProfile").disabled = busy;
  $("generate").textContent = busy ? "Generating…" : "Generate answer";
}

async function loadConfig() {
  const res = await fetch("/api/config");
  const data = await res.json();
  $("model").value = data.model || "gemini-3.6-flash";
  $("keyStatus").textContent = data.hasApiKey
    ? "API key loaded from .env (override below if you want)."
    : "Paste your API key above.";
  fillProfile(data.profile || {});
}

async function saveProfile() {
  $("error").hidden = true;
  const res = await fetch("/api/profile", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profile: readProfile() }),
  });
  const data = await res.json();
  if (!res.ok) {
    $("error").hidden = false;
    $("error").textContent = data.error || "Failed to save profile";
    return;
  }
  $("meta").textContent = "Saved profile.json";
}

async function generate() {
  $("error").hidden = true;
  $("copy").disabled = true;
  setBusy(true);

  try {
    const payload = {
      model: $("model").value.trim() || undefined,
      apiKey: $("apiKey").value.trim() || undefined,
      draftOnly: $("draftOnly").checked,
      profile: readProfile(),
      jobDescription: $("jobDescription").value.trim(),
    };

    const res = await fetch("/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();

    if (!res.ok) {
      throw new Error(data.error || "Generate failed");
    }

    $("final").textContent = data.finalAnswer || "—";
    $("meta").textContent = [
      `${data.provider} / ${data.model}`,
      `${data.words} words`,
      `${data.sentences} sentences`,
      ...(data.warnings || []),
    ].join(" · ");
    $("copy").disabled = !data.finalAnswer;
  } catch (err) {
    $("error").hidden = false;
    $("error").textContent = err.message || String(err);
  } finally {
    setBusy(false);
  }
}

$("saveProfile").addEventListener("click", saveProfile);
$("generate").addEventListener("click", generate);
$("copy").addEventListener("click", async () => {
  const text = $("final").textContent;
  if (!text || text === "—") return;
  await navigator.clipboard.writeText(text);
  $("meta").textContent = "Copied final answer";
});

loadConfig().catch((err) => {
  $("error").hidden = false;
  $("error").textContent = err.message || String(err);
});
