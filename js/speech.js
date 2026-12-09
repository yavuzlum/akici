// Speech: iPhone voices (speechSynthesis), Safari speech recognition, scoring, sound effects.
import { state } from "./store.js";

// ---------- text to speech ----------
let voices = [];
function loadVoices() {
  voices = speechSynthesis.getVoices().filter((v) => v.lang.replace("_", "-").startsWith("en"));
}
if ("speechSynthesis" in window) {
  loadVoices();
  speechSynthesis.onvoiceschanged = loadVoices;
}

const PREFERRED = ["Premium", "Enhanced", "Ava", "Samantha", "Allison", "Nicky", "Zoe", "Evan", "Tom", "Google US English", "Aria", "Jenny"];

export function englishVoices() {
  return voices;
}

function voice() {
  const chosen = state().settings.voice;
  if (chosen) {
    const v = voices.find((x) => x.voiceURI === chosen);
    if (v) return v;
  }
  const us = voices.filter((v) => /en[-_]US/i.test(v.lang));
  const pool = us.length ? us : voices;
  for (const p of PREFERRED) {
    const v = pool.find((x) => x.name.includes(p));
    if (v) return v;
  }
  return pool[0];
}

// The utterance being spoken. Keeping a reference stops the browser from dropping it half-way (garbage collection).
let current = null;

export function speak(text, { slow = false } = {}) {
  return new Promise((resolve) => {
    if (!("speechSynthesis" in window)) return resolve();
    // iOS: voice objects can go stale and the engine can stay paused after the app was in the background
    loadVoices();
    // iOS clips the start of a new sentence if it is queued right after cancelling another one: wait a moment
    const busy = speechSynthesis.speaking || speechSynthesis.pending;
    speechSynthesis.cancel();
    if (speechSynthesis.paused) speechSynthesis.resume();
    const u = new SpeechSynthesisUtterance(text);
    current = u;
    const v = voice();
    if (v) u.voice = v;
    u.lang = v?.lang || "en-US";
    u.rate = (slow ? 0.62 : 0.95) * (state().settings.rate || 1);
    u.onend = u.onerror = () => { if (current === u) current = null; resolve(); };
    // speak synchronously when possible: iOS only allows audio started inside the tap
    if (busy) setTimeout(() => { if (current === u) speechSynthesis.speak(u); }, 150);
    else speechSynthesis.speak(u);
    // iOS sometimes never fires onend
    setTimeout(resolve, 1500 + text.length * 110 / u.rate);
  });
}

export function stopSpeaking() {
  current = null; // also drops a sentence still waiting to start
  if ("speechSynthesis" in window) speechSynthesis.cancel();
}

// ---------- speech recognition ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
export const canRecognize = !!SR;
let activeRec = null;

// iOS: leaving the app (home screen, lock) can leave speech and the mic stuck.
// Stop both when hidden; when back, reset the engine and re-open audio on the next tap.
document.addEventListener("visibilitychange", () => {
  if (!("speechSynthesis" in window)) return;
  if (document.hidden) {
    speechSynthesis.cancel();
    try { activeRec?.abort(); } catch {}
    return;
  }
  speechSynthesis.cancel();
  if (speechSynthesis.paused) speechSynthesis.resume();
  loadVoices();
  const unlock = () => {
    const u = new SpeechSynthesisUtterance(" ");
    u.volume = 0;
    speechSynthesis.speak(u);
    Object.values(sfx).forEach((a) => a.load());
  };
  document.addEventListener("touchend", unlock, { once: true, capture: true });
});

// Listen once. onPartial(text) gets live text. Resolves with array of alternatives.
export function listen({ onPartial, maxMs = 8000, lang = "en-US" } = {}) {
  return new Promise((resolve, reject) => {
    if (!SR) return reject(new Error("unsupported"));
    stopSpeaking();
    try { activeRec?.abort(); } catch {}
    const r = new SR();
    activeRec = r;
    r.lang = lang;
    r.interimResults = true;
    r.maxAlternatives = 3;
    r.continuous = false;
    let alts = [];
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { r.stop(); } catch {}
      resolve(alts);
    };
    r.onresult = (e) => {
      const res = e.results[e.results.length - 1];
      const all = [];
      for (let i = 0; i < e.results.length; i++) all.push(e.results[i][0].transcript);
      onPartial?.(all.join(" "));
      if (res.isFinal) {
        alts = Array.from(res).map((a) => a.transcript);
        if (e.results.length > 1) alts = alts.map((a) => all.slice(0, -1).join(" ") + " " + a);
        finish();
      }
    };
    r.onerror = (e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (e.error === "no-speech" || e.error === "aborted") resolve([]);
      else reject(new Error(e.error));
    };
    r.onend = finish;
    const timer = setTimeout(finish, maxMs);
    r.start();
  });
}

// ---------- fallback: record and play back ----------
export const canRecord = !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);

export async function record(ms = 5000) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const rec = new MediaRecorder(stream);
  const chunks = [];
  rec.ondataavailable = (e) => chunks.push(e.data);
  const stopped = new Promise((r) => (rec.onstop = r));
  rec.start();
  const stop = () => rec.state !== "inactive" && rec.stop();
  setTimeout(stop, ms);
  return {
    stop,
    done: stopped.then(() => {
      stream.getTracks().forEach((t) => t.stop());
      return URL.createObjectURL(new Blob(chunks, { type: rec.mimeType }));
    }),
  };
}

// ---------- scoring ----------
const CONTRACTIONS = {
  "i'm": "i am", "you're": "you are", "he's": "he is", "she's": "she is", "it's": "it is", "we're": "we are",
  "they're": "they are", "i'd": "i would", "i'll": "i will", "you'll": "you will", "we'll": "we will",
  "don't": "do not", "doesn't": "does not", "didn't": "did not", "isn't": "is not", "aren't": "are not",
  "can't": "can not", "cannot": "can not", "won't": "will not", "what's": "what is", "that's": "that is",
  "there's": "there is", "let's": "let us", "how's": "how is", "where's": "where is", "o'clock": "oclock",
  "wasn't": "was not", "weren't": "were not", "i've": "i have", "you've": "you have", "we've": "we have",
};
const ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const NUMS = { "100": "hundred" };
for (let n = 0; n < 100; n++) NUMS[n] = n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? " " + ONES[n % 10] : "");

export function norm(s) {
  return s
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/-/g, " ")
    .replace(/[^a-z0-9' ]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((w) => (CONTRACTIONS[w] || NUMS[w] || w.replace(/'s$/, " is")).split(" "));
}

// Align target words with heard words (LCS). Returns { score, marks: [{w, ok}] } on the original target words.
export function scoreSpeech(target, heardAlts) {
  const display = target.split(/\s+/);
  let best = { score: 0, marks: display.map((w) => ({ w, ok: false })), heard: "" };
  for (const heard of heardAlts.length ? heardAlts : [""]) {
    const h = norm(heard);
    // map each display word to its normalized pieces
    const pieces = display.map((w) => norm(w));
    const t = pieces.flat();
    const owner = pieces.flatMap((p, i) => p.map(() => i));
    const dp = Array.from({ length: t.length + 1 }, () => new Array(h.length + 1).fill(0));
    for (let i = t.length - 1; i >= 0; i--)
      for (let j = h.length - 1; j >= 0; j--)
        dp[i][j] = t[i] === h[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    const hit = new Array(t.length).fill(false);
    for (let i = 0, j = 0; i < t.length && j < h.length; ) {
      if (t[i] === h[j]) { hit[i] = true; i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
      else j++;
    }
    // personal names (capitalised, not first word, not "I") are optional: recognisers often mishear them
    const optional = display.map((w, k) => k > 0 && /^[A-ZÇĞİÖŞÜ][a-zçğıöşü]+[.,!?]*$/.test(w) && !/^I[.,!?]*$/.test(w));
    const okWord = display.map((_, k) => {
      const idx = owner.map((o, n) => (o === k ? n : -1)).filter((n) => n >= 0);
      return idx.length === 0 || idx.every((n) => hit[n]);
    });
    const counted = t.filter((_, n) => !optional[owner[n]]).length;
    const matched = hit.filter((v, n) => v && !optional[owner[n]]).length;
    const extra = Math.max(0, h.length - t.length);
    const score = counted ? Math.round(Math.max(0, (matched - extra * 0.25) / counted) * 100) : 0;
    if (score >= best.score) best = { score, marks: display.map((w, k) => ({ w, ok: okWord[k] || optional[k] })), heard };
  }
  return best;
}

// ---------- sound effects ----------
const sfx = {};
for (const n of ["correct", "wrong", "done", "tap"]) {
  const a = new Audio(`sfx/${n}.m4a`);
  a.preload = "auto";
  sfx[n] = a;
}
export function play(name) {
  if (!state().settings.sfx) return;
  const a = sfx[name];
  if (!a) return;
  try {
    a.currentTime = 0;
    a.play().catch(() => {});
  } catch {}
}
