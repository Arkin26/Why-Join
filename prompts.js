/**
 * Prompt templates for Wellfound-style "why join" answers.
 * Voice: casual first-person — like a real applicant, slightly polished by AI.
 */

function formatList(items, bullet = "- ") {
  return (items || []).map((p) => `${bullet}${p}`).join("\n");
}

function writingSamplesBlock(profile) {
  const samples = profile.writingSamples || [];
  if (!samples.length) {
    return "No writing samples provided — match the tone description only.";
  }
  return samples.map((s, i) => `Example ${i + 1}:\n${s}`).join("\n\n");
}

function wordBounds(profile) {
  let minWords = Number(profile.minWords) || 40;
  let maxWords = Number(profile.maxWords) || 90;
  if (minWords > maxWords) {
    minWords = Math.max(20, Math.floor(maxWords * 0.7));
  }
  return { minWords, maxWords };
}

function trimJobDescription(jobDescription, maxChars = 3500) {
  const text = (jobDescription || "").trim();
  if (text.length <= maxChars) return text;
  return (
    text.slice(0, maxChars) +
    "\n\n[…rest of job description omitted — enough context above…]"
  );
}

function buildDraftPrompt(profile, jobDescription) {
  const { minWords, maxWords } = wordBounds(profile);

  return `Write a short Wellfound "why do you want to join?" note AS ${profile.name}. Output ONLY the note — no thinking, no labels.

STYLE (casual and honest like the examples — NOT a stiff cover letter):
${writingSamplesBlock(profile)}

RULES:
- First person only (I / me / my).
- Write ${minWords}–${maxWords} words as 2–4 short sentences (can be separate lines or one paragraph).
- Sentence 1–2: why THIS company/role (one specific thing from the job description).
- Sentence 2–4: why I'm a good fit (link real skills/experience from my background to the role).
- Sound human — like the examples above, NOT like a polished cover letter or LinkedIn post.
- Grammar MUST be correct. Casual tone is fine; broken English is not.
- Correct verb forms only: "I'm applying" (not "I'm apply"), "I can tackle" (not "I can to tackle"), "I own" / "I've owned" (not wrong tense).
- Use present tense for current roles (still working there), past for previous roles.
- Complete every sentence. Do not stop mid-sentence.
- Never invent experience not in my background.

MY BACKGROUND (truth only):
${profile.background}

JOB:
${trimJobDescription(jobDescription)}

Output ONLY the finished note (${minWords}–${maxWords} words, 2–4 sentences).`;
}

function buildLightEditPrompt(draft, profile, jobDescription) {
  const { minWords, maxWords } = wordBounds(profile);

  return `Lightly edit this note. Keep the same casual voice as these examples:
${writingSamplesBlock(profile)}

DRAFT:
${draft}

JOB:
${trimJobDescription(jobDescription)}

- Output ONLY the edited note (${minWords}–${maxWords} words, 2–4 full sentences).
- First person. Complete sentences only.
- Fix any broken grammar (wrong verb forms, "can to", "I'm apply") but keep the casual voice.
- Change at most ~20% of words.`;
}

function buildHumanizePrompt(draft, jobDescription, profile = {}) {
  return buildLightEditPrompt(draft, profile, jobDescription);
}

function buildStrictRetryPrompt(profile, jobDescription) {
  const { minWords, maxWords } = wordBounds(profile);
  const examples = (profile.writingSamples || [])
    .slice(0, 2)
    .map((s) => `"${s.replace(/"/g, "'")}"`)
    .join("\n");

  return `Write a Wellfound application note. ${minWords}–${maxWords} words. 2–4 complete sentences. Start with "I".

Match this style:
${examples}

About me: ${profile.background}

Job:
${trimJobDescription(jobDescription)}

Include: (1) why this company/role (2) why I'm a good fit with 1–2 real skills from my background.

Correct grammar required (I'm applying, I own / I've owned, I can tackle). Casual tone OK — broken verbs not OK.
Output ONLY the note. No planning. Full sentences only.`;
}

module.exports = {
  buildDraftPrompt,
  buildLightEditPrompt,
  buildHumanizePrompt,
  buildStrictRetryPrompt,
  wordBounds,
  trimJobDescription,
};
