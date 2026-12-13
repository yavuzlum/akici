// All learner data lives only on this device (localStorage).
// Shape changes go through migrate() so updates never lose progress.
import { today } from "./ui.js";
import { newCard, isDue, isNew, recall } from "./srs.js";

const KEY = "akici";
const SCHEMA = 1;

const fresh = () => ({
  schema: SCHEMA,
  created: new Date().toISOString(),
  profile: { name: "", goal: 30, onboarded: false, placedUnit: 1 },
  settings: { sfx: true, rate: 1, voice: "", trMode: "auto", retention: 0.9, theme: "dark" },
  resume: null,     // unfinished lesson: { uid, i, queue, idx, total, graded, firstTry, wrongKeys, t }
  lessons: {},      // "u1": [true, false, false, false]
  yapi: {},         // Yapılar lessons done: "c1" -> true
  temel: {},        // Temeller lessons done: "s1" -> true
  temelMiss: {},    // Temeller questions missed: "s1:3" -> count (1..3), cleared by quizzes
  recovered: {},    // en -> times answered right later in "Zayıf noktalar" (weak = mistakes - recovered)
  seen: {},         // en -> day last met in "Günün tekrarı"
  cards: {},        // id -> { ...fsrsCard, en, tr, unit, kind, mastered? (ms) }
  days: {},         // "2026-12-07" -> { sec, lessons, reviews, correct, total }
  speak: [],        // last 200: { t, en, score }
  listen: [],       // last 200: 1 / 0 (listening exercise results)
  mistakes: {},     // en -> count
  mistakeLog: [],   // last 200: { t, en, kind, given }
});

let S = load();

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? migrate(JSON.parse(raw)) : fresh();
  } catch {
    return fresh();
  }
}

function migrate(d) {
  const base = fresh();
  // keep unknown future fields, fill missing ones
  const out = { ...base, ...d, profile: { ...base.profile, ...d.profile }, settings: { ...base.settings, ...d.settings } };
  out.schema = SCHEMA;
  // "kalıcı öğrenildi" came in 1.4.0: cards already well known (3+ reviews, next one 7+ days away) count from their last review
  if (!out.masteredInit) {
    for (const c of Object.values(out.cards)) {
      if (c.mastered || c.kind === "sentence" || !c.last_review) continue;
      if (c.reps >= 3 && new Date(c.due) - new Date(c.last_review) >= 7 * 864e5) c.mastered = new Date(c.last_review).getTime();
    }
    out.masteredInit = true;
  }
  return out;
}

export const state = () => S;
export function save() {
  localStorage.setItem(KEY, JSON.stringify(S));
}
export function reset() {
  S = fresh();
  save();
}

// ---------- day log & time ----------
export function day(k = today()) {
  return (S.days[k] ||= { sec: 0, lessons: 0, reviews: 0, correct: 0, total: 0 });
}

let lastTick = 0;
// Call on every interaction while studying; counts time but ignores idle gaps > 90 s.
export function tick() {
  const now = Date.now();
  if (lastTick && now - lastTick < 90000) day().sec += (now - lastTick) / 1000;
  lastTick = now;
}
export function endTick() {
  tick();
  lastTick = 0;
  save();
}

// kind: which exercise (e.g. "Dikte"), given: what the learner answered. Both go to the report.
export function answer(ok, { en, listening, kind, given } = {}) {
  const d = day();
  d.total++;
  if (ok) d.correct++;
  if (listening) push(S.listen, ok ? 1 : 0);
  if (!ok && en) {
    S.mistakes[en] = (S.mistakes[en] || 0) + 1;
    push((S.mistakeLog ||= []), { t: Date.now(), en, kind: kind || "", given: given ? String(given).slice(0, 80) : "" });
  }
}

export function logSpeak(en, score) {
  push(S.speak, { t: Date.now(), en, score });
}

function push(arr, v) {
  arr.push(v);
  if (arr.length > 200) arr.splice(0, arr.length - 200);
}

export function activeDay(k) {
  const d = S.days[k];
  return !!d && (d.lessons > 0 || d.reviews > 0 || d.sec >= 120);
}

export function streak() {
  let n = 0;
  const d = new Date();
  if (!activeDay(today(d))) d.setDate(d.getDate() - 1);
  while (activeDay(today(d))) {
    n++;
    d.setDate(d.getDate() - 1);
  }
  return n;
}

export const minutesToday = () => Math.round(day().sec / 60);

export function lastDays(n) {
  const out = [];
  const d = new Date();
  d.setDate(d.getDate() - (n - 1));
  for (let i = 0; i < n; i++) {
    const k = today(d);
    out.push({ k, d: new Date(d), ...(S.days[k] || { sec: 0, lessons: 0, reviews: 0, correct: 0, total: 0 }) });
    d.setDate(d.getDate() + 1);
  }
  return out;
}

// ---------- lessons ----------
export function lessonDone(uid, i) {
  return !!S.lessons[uid]?.[i];
}
export function setLessonDone(uid, i) {
  (S.lessons[uid] ||= [false, false, false, false])[i] = true;
  day().lessons++;
  day().unit = true;
  save();
}
export function unitProgress(uid) {
  return (S.lessons[uid] || []).filter(Boolean).length;
}
export function unitUnlocked(units, n) {
  if (n <= S.profile.placedUnit) return true;
  const prev = units[n - 2];
  return prev && unitProgress(prev.id) === 4;
}

export function yapiDone(id) {
  return !!S.yapi[id];
}
export function setYapiDone(id) {
  S.yapi[id] = true;
  day().lessons++;
  save();
}

export function temelDone(id) {
  return !!S.temel[id];
}
export function setTemelDone(id) {
  S.temel[id] = true;
  day().lessons++;
  day().temel = true;
  save();
}
// A wrong answer is remembered (up to 3 times); only a right answer in a quiz takes one off.
export function temelMark(key, ok, quiz) {
  const m = S.temelMiss;
  if (!ok) m[key] = Math.min(3, (m[key] || 0) + 1);
  else if (quiz && m[key] && !--m[key]) delete m[key];
}
export const temelMisses = () => S.temelMiss;

// ---------- weak points & daily review ----------
// Items still weak: mistakes not yet made up for (at most 3, so three right answers clear any item),
// with the time of the last mistake.
export function weakItems() {
  const last = {};
  for (const m of S.mistakeLog || []) last[m.en] = m.t;
  return Object.entries(S.mistakes)
    .map(([en, n]) => ({ en, w: Math.min(3, n - (S.recovered[en] || 0)), t: last[en] || 0 }))
    .filter((x) => x.w > 0);
}
export function recover(en) {
  const n = S.mistakes[en] || 0;
  const w = Math.min(3, n - (S.recovered[en] || 0));
  if (w > 0) S.recovered[en] = n - (w - 1);
}
// last speaking score per sentence
export function lastSpeak() {
  const out = {};
  for (const s of S.speak) out[s.en] = s.score;
  return out;
}
export function markSeen(list) {
  const k = today();
  list.forEach((en) => (S.seen[en] = k));
}
export const seenOn = (en) => S.seen[en];
export function markDay(flag) {
  day()[flag] = true;
  save();
}

// ---------- cards ----------
export function addCard(id, data) {
  if (!S.cards[id]) S.cards[id] = { ...newCard(), ...data };
}
export function setCard(id, card) {
  S.cards[id] = { ...S.cards[id], ...card };
}
export function dueCards(now = new Date()) {
  return Object.entries(S.cards).filter(([, c]) => !isNew(c) && isDue(c, now));
}
export function newCards() {
  return Object.entries(S.cards).filter(([, c]) => isNew(c));
}
export function hardSentences() {
  return Object.entries(S.cards).filter(([, c]) => c.kind === "sentence");
}
export function learnedCount() {
  return Object.values(S.cards).filter((c) => !isNew(c)).length;
}

// "Kalıcı öğrenildi": answered right in a review 3+ days after the previous one. Never goes back down.
const MASTER_GAP = 3 * 864e5;
export function markMastered(before, after, ok) {
  if (ok && !before.mastered && before.kind !== "sentence" && before.last_review && Date.now() - new Date(before.last_review) >= MASTER_GAP) {
    after.mastered = Date.now();
  }
  return after;
}
export function mastered() {
  const list = Object.values(S.cards).filter((c) => c.mastered);
  const week = Date.now() - 7 * 864e5;
  return { count: list.length, week: list.filter((c) => c.mastered >= week).length };
}

// ---------- skills ----------
export function skills() {
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const listen = Math.round(avg(S.listen.slice(-100)) * 100);
  const speak = Math.round(avg(S.speak.slice(-50).map((s) => s.score)));
  const learned = Object.values(S.cards).filter((c) => !isNew(c));
  const vocab = Math.round(avg(learned.map((c) => recall(c))) * 100);
  return { listen, speak, vocab };
}

// ---------- report & backup ----------
export function report(units) {
  const sk = skills();
  const days = lastDays(14);
  const totalMin = Math.round(days.reduce((a, d) => a + d.sec, 0) / 60);
  const unitLines = units.map((u) => `${u.n}. ${u.title}: ${unitProgress(u.id)}/4`).join(", ");
  const weak = Object.entries(S.cards)
    .filter(([, c]) => c.lapses > 0)
    .sort((a, b) => b[1].lapses - a[1].lapses)
    .slice(0, 12)
    .map(([, c]) => `${c.en} (${c.lapses})`);
  const mist = Object.entries(S.mistakes).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => `${k} (${v})`);
  const lowSpeak = S.speak.filter((s) => s.score < 70).slice(-10).map((s) => `${s.en} → %${s.score}`);
  // last mistakes grouped by item and exercise, with what was answered
  const groups = {};
  for (const m of (S.mistakeLog || []).slice(-60)) {
    const g = (groups[m.en] ||= { n: 0, kinds: {}, given: [] });
    g.n++;
    g.kinds[m.kind || "?"] = (g.kinds[m.kind || "?"] || 0) + 1;
    if (m.given && !g.given.includes(m.given)) g.given.push(m.given);
  }
  const detail = Object.entries(groups).sort((a, b) => b[1].n - a[1].n).slice(0, 12).map(([en, g]) =>
    `- ${en}: ${Object.entries(g.kinds).map(([k, v]) => `${k} ×${v}`).join(", ")}${g.given.length ? ` · cevabın: ${g.given.slice(-4).map((x) => `"${x}"`).join(", ")}` : ""}`);
  return [
    `AKICI RAPORU · ${today()}`,
    `Seri: ${streak()} gün · Son 14 gün: ${totalMin} dk · Günlük hedef: ${S.profile.goal} dk`,
    `Günlük dakikalar (14 gün): ${days.map((d) => Math.round(d.sec / 60)).join(" ")}`,
    `Öğrenilen kart: ${learnedCount()} · Kalıcı öğrenilen: ${mastered().count} · Bekleyen tekrar: ${dueCards().length}`,
    `Yapılar dersleri: ${Object.keys(S.yapi).join(", ") || "-"}`,
    `Beceriler: dinleme %${sk.listen} · konuşma %${sk.speak} · kelime hatırlama %${sk.vocab}`,
    `Üniteler: ${unitLines}`,
    `Zor kelimeler (unutma sayısı): ${weak.join(", ") || "-"}`,
    `Sık hatalar: ${mist.join(", ") || "-"}`,
    `Hata ayrıntısı (son 60 hata, alıştırma ve verdiğin cevap):`,
    ...(detail.length ? detail : ["- (1.4.1'den sonraki hatalar burada görünür)"]),
    `Düşük telaffuz: ${lowSpeak.join(" | ") || "-"}`,
    `Zor cümleler destesi: ${hardSentences().length} · Hatırlama hedefi: %${Math.round(S.settings.retention * 100)}`,
  ].join("\n");
}

export function backupBlob() {
  return new Blob([JSON.stringify({ app: "akici", exported: new Date().toISOString(), data: S }, null, 1)], { type: "application/json" });
}

export function restore(text) {
  const j = JSON.parse(text);
  if (j.app !== "akici" || !j.data) throw new Error("bad file");
  S = migrate(j.data);
  save();
}
