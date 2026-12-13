// Lesson engine: builds exercise steps and plays them in a full-screen session.
import { esc, icon, shuffle, pick, bind, confetti, toast } from "./ui.js";
import * as store from "./store.js";
import { speak, stopSpeaking, listen, canRecognize, canRecord, record, scoreSpeech, norm, play } from "./speech.js";
import { grade, Rating } from "./srs.js";

let DATA = null; // { units, corpus, yapilar, temeller, freq }
export function setData(d) {
  DATA = d;
}

// ---------- Turkish visibility (fades with level) ----------
function trMode(unitN, ctx) {
  const m = store.state().settings.trMode;
  if (m === "always") return "show";
  if (m === "tap") return ctx === "intro" ? "show" : "tap";
  if (unitN <= 3) return "show";
  if (unitN <= 7) return ctx === "intro" ? "show" : "tap";
  return "tap";
}
function trHtml(text, unitN, ctx) {
  if (!text) return "";
  const mode = trMode(unitN, ctx);
  return mode === "show"
    ? `<div class="tr">${esc(text)}</div>`
    : `<div class="tr tap" data-act="reveal">${esc(text)}</div>`;
}

// ---------- tappable words (IPA + audio) ----------
export function wordsHtml(text, cls = () => "") {
  return text.split(/\s+/).map((w, k) => `<span class="wd ${cls(k)}" data-act="word" data-w="${esc(w)}">${esc(w)}</span>`).join(" ");
}
let WORD_TR = null;
function wordInfo(raw) {
  const w = raw.toLowerCase().replace(/[^a-z']/g, "").replace(/^'+|'+$/g, "");
  if (!WORD_TR) {
    WORD_TR = {};
    DATA.units.forEach((u) => u.words.forEach((x) => (WORD_TR[x.en.toLowerCase()] = x.tr)));
  }
  return { w, ipa: DATA.corpus.wipa?.[w], tr: WORD_TR[w] };
}
export function showWordPop(el) {
  document.querySelector(".wpop")?.remove();
  const { w, ipa, tr } = wordInfo(el.dataset.w);
  if (!w) return;
  speak(w);
  const r = el.getBoundingClientRect();
  const pop = document.createElement("div");
  pop.className = "wpop";
  pop.innerHTML = `<b>${esc(w)}</b>${ipa ? ` <span>/${esc(ipa)}/</span>` : ""}${tr ? `<div>${esc(tr)}</div>` : ""}`;
  document.body.appendChild(pop);
  const x = Math.min(window.innerWidth - pop.offsetWidth - 10, Math.max(10, r.left + r.width / 2 - pop.offsetWidth / 2));
  const y = r.top - pop.offsetHeight - 8;
  pop.style.left = x + "px";
  pop.style.top = (y < 10 ? r.bottom + 8 : y) + "px";
  setTimeout(() => pop.remove(), 2600);
}

// ---------- typed answers (dictation) ----------
function lev1(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, d = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++d > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else { i++; j++; }
  }
  return d + (a.length - i) + (b.length - j) <= 1;
}
// Case, punctuation and contractions don't matter; one wrong letter in a 4+ letter word is a typo, not a mistake.
function checkTyped(target, typed) {
  const tw = norm(target);
  const known = new Set(tw);
  const typos = [];
  const fixed = norm(typed).map((w) => {
    if (known.has(w) || w.length < 4) return w;
    const t = tw.find((x) => x.length >= 4 && lev1(w, x));
    if (t) typos.push(t);
    return t || w;
  });
  const r = scoreSpeech(target, [fixed.join(" ")]);
  const cls = r.marks.map((m) => (!m.ok ? "w-miss" : norm(m.w).some((p) => typos.includes(p)) ? "w-typo" : "w-ok"));
  return { ok: r.score >= 100, cls, typos };
}

// ---------- hard sentences → their own review cards ----------
export function saveHard(en, tr, unit) {
  if (!en || !tr || unit >= 99) return false;
  const id = "s:" + en;
  if (store.state().cards[id]) return false;
  store.addCard(id, { en, tr, unit, kind: "sentence" });
  store.setCard(id, grade(store.state().cards[id], Rating.Again));
  store.save();
  return true;
}

const strip = (s) => s.replace(/[.,!?]/g, "").trim();
const tokens = (s) => strip(s).split(/\s+/);
const same = (a, b) => strip(a).toLowerCase().replace(/\s+/g, " ") === strip(b).toLowerCase().replace(/\s+/g, " ");

// ---------- step builders ----------
function allPhrases() {
  return DATA.units.flatMap((u) => u.phrases.map((p) => ({ ...p, unit: u.n })));
}
function allBLines() {
  return DATA.units.flatMap((u) => u.dialogue.lines.filter((l) => l.s === "B").map((l) => ({ ...l, unit: u.n })));
}

function wordIntro(u, w) {
  const ex = DATA.corpus.examples[w.en]?.[0];
  return { type: "intro", unit: u.n, en: w.en, tr: w.tr, ipa: DATA.corpus.ipa[w.en], ex };
}
function mcqListenTr(u, w) {
  const others = pick(u.words.filter((x) => x.en !== w.en), 3).map((x) => x.tr);
  return { type: "mcq", unit: u.n, listening: true, title: "Duyduğunun anlamı ne?", audio: w.en, show: "", options: shuffle([w.tr, ...others]), answer: w.tr, key: w.en };
}
function mcqTrEn(u, w) {
  const others = pick(u.words.filter((x) => x.en !== w.en), 3).map((x) => x.en);
  return { type: "mcq", unit: u.n, title: "İngilizcesi hangisi?", show: w.tr, options: shuffle([w.en, ...others]), answer: w.en, key: w.en, speakAnswer: true };
}
// Capitalised words seen mid-sentence anywhere in the course (names, days, places) keep their capital.
let PROPER = null;
function proper() {
  if (PROPER) return PROPER;
  PROPER = new Set();
  const all = DATA.units.flatMap((u) => [...u.phrases, ...u.grammar.examples, ...u.dialogue.lines].map((x) => x.en));
  for (const s of all) tokens(s).slice(1).forEach((w) => /^[A-Z]/.test(w) && PROPER.add(w));
  return PROPER;
}

function buildStep(u, item, mode = "tr") {
  const toks = tokens(item.en);
  // a capital first tile would give the answer away
  if (toks[0] && !/^I($|')/.test(toks[0]) && !proper().has(toks[0])) toks[0] = toks[0].toLowerCase();
  const lower = new Set(toks.map((t) => t.toLowerCase()));
  const extra = pick(u.words.map((w) => w.en).filter((w) => !w.includes(" ") && !lower.has(w.toLowerCase())), 2);
  return { type: "build", unit: u.n, listening: mode === "listen", mode, en: item.en, tr: item.tr, bank: shuffle([...toks, ...extra]), key: item.en };
}
function speakStep(u, item) {
  return { type: "speak", unit: u.n, en: item.en, tr: item.tr };
}
function dictateStep(unitN, item, word = false) {
  return { type: "dictate", unit: unitN, en: item.en, tr: item.tr, after: item.tr, key: item.en, listening: true, word };
}

export function buildLesson(u, i) {
  const steps = [];
  if (i === 0) {
    const groups = [u.words.slice(0, 4), u.words.slice(4, 8), u.words.slice(8, 12)];
    groups.forEach((g, gi) => {
      g.forEach((w) => steps.push(wordIntro(u, w)));
      shuffle(g).forEach((w) => steps.push(mcqListenTr(u, w)));
      pick(g, 2).forEach((w) => steps.push(mcqTrEn(u, w)));
      steps.push({ type: "pairs", unit: u.n, pairs: g.map((w) => [w.en, w.tr]) });
      const ex = DATA.corpus.examples[g[gi % g.length].en]?.[0];
      if (ex) steps.push({ ...speakStep(u, ex) });
    });
    pick(u.words, 2).forEach((w) => steps.push(dictateStep(u.n, w, true)));
  } else if (i === 1) {
    u.phrases.forEach((p) => steps.push({ type: "intro", unit: u.n, en: p.en, tr: p.tr, phrase: true }));
    shuffle(u.phrases).forEach((p) => steps.push(buildStep(u, p, "tr")));
    const [l1, l2, l3, d1, d2] = shuffle(u.phrases);
    [l1, l2, l3].forEach((p) => steps.push(buildStep(u, p, "listen")));
    [d1, d2].filter(Boolean).forEach((p) => steps.push(dictateStep(u.n, p)));
    pick(u.phrases, 4).forEach((p) => steps.push(speakStep(u, p)));
  } else if (i === 2) {
    const g = u.grammar;
    steps.push({ type: "grammar", unit: u.n, g });
    shuffle(g.drills).forEach((d) => steps.push({ type: "mcq", unit: u.n, title: "Boşluğu doldur", show: d.q, fill: true, options: shuffle(d.opts), answer: d.a, key: d.q }));
    shuffle(g.traps || []).forEach((t) => steps.push(judgeStep(u.n, t)));
    pick(g.examples, 2).forEach((e) => steps.push(buildStep(u, e, "tr")));
    pick(g.examples, 2).forEach((e) => steps.push(speakStep(u, e)));
  } else {
    const d = u.dialogue;
    steps.push({ type: "dialogue", unit: u.n, d });
    const others = allBLines().filter((l) => l.unit !== u.n);
    d.lines.forEach((l, k) => {
      if (l.s === "B" && k > 0 && d.lines[k - 1].s === "A") {
        const prev = d.lines[k - 1];
        steps.push({
          type: "mcq", unit: u.n, title: "Ne cevap verirsin?", chat: prev, audio: prev.en,
          options: shuffle([l.en, ...pick(others, 2).map((x) => x.en)]), answer: l.en, key: l.en, speakAnswer: true,
        });
      }
    });
    steps.push({ type: "roleplay", unit: u.n, d });
  }
  return steps;
}

// "Doğru mu, tuzak mı?": t = { s, ok } for a correct sentence or { s, fix } for a trap; tr and why for both.
function judgeStep(unitN, t) {
  return { type: "judge", unit: unitN, s: t.s, ok: !!t.ok, fix: t.fix || "", tr: t.tr, why: t.why, key: t.s };
}

// Yapılar lesson: for each pattern a rule card, two true/trap checks, a gap fill and a sentence to say.
export function buildPatternLesson(part, lesson) {
  const n = lesson.unit;
  return lesson.patterns.flatMap((p) => [
    { type: "yrule", unit: n, part: part.title, p },
    ...shuffle([...p.traps]).map((t) => judgeStep(n, t)),
    { type: "mcq", unit: n, title: "Boşluğu doldur", show: p.fill.q, fill: true, options: shuffle([...p.fill.opts]), answer: p.fill.a, key: p.fill.q },
    speakStep({ n }, p.ex[0]),
  ]);
}

export function completePatternLesson(lesson, res) {
  store.setYapiDone(lesson.id);
  let added = 0;
  lesson.patterns.forEach((p, k) => {
    const id = `y:${lesson.id}:${k}`;
    if (store.state().cards[id]) return;
    const missed = [p.fill.q, ...p.traps.map((t) => t.s)].some((key) => res.wrongKeys.has(key));
    store.addCard(id, { en: p.ex[0].en, tr: p.ex[0].tr, unit: lesson.unit, kind: "pattern", label: p.en });
    store.setCard(id, grade(store.state().cards[id], missed ? Rating.Again : Rating.Good));
    added++;
  });
  store.save();
  return added;
}

// ---------- Temeller (sounds, A1 basics, sentence transforms) ----------
// One item of a Temeller lesson → its steps. tq ("lesson:item") ties a question to the miss memory.
function temelSteps(part, lesson, k, { quiz = false, side = Math.random() < 0.5 ? 0 : 1 } = {}) {
  const it = lesson.items[k];
  const n = lesson.unit;
  const base = { unit: n, tq: `${lesson.id}:${k}`, quiz };
  switch (it.t) {
    case "rule":
      return [{ type: "grammar", unit: n, kicker: part.title, g: it }];
    case "pair": {
      // side 0 plays a, side 1 plays b; the lesson's review round plays the other one
      const hit = side ? it.b : it.a;
      return [{ ...base, type: "mcq", listening: true, title: "Hangisini duydun?", audio: hit[0], options: shuffle([it.a[0], it.b[0]]), answer: hit[0], key: hit[0], speakAnswer: true,
        after: `${it.a[0]} = ${it.a[1]} · ${it.b[0]} = ${it.b[1]}` }];
    }
    case "pick": {
      const fill = (it.q || "").includes("___");
      return [{ ...base, type: "mcq", listening: !!it.audio, title: it.title || (fill ? "Boşluğu doldur" : "Doğru cevabı seç"), audio: it.audio, show: it.q, fill,
        options: shuffle([...it.o]), answer: it.a, key: it.q || it.audio || it.a }];
    }
    case "judge":
      return [{ ...judgeStep(n, it), tq: base.tq, quiz }];
    case "spell":
      return [{ ...base, type: "dictate", en: it.en, tr: it.tr, audio: it.audio, exact: true, word: true, listening: true, key: it.en,
        title: "Harfleri dinle, kelimeyi yaz", after: `${it.en} = ${it.tr}` }];
    case "step": {
      const toks = tokens(it.en);
      // no names start these sentences, so only I keeps its capital (a capital tile would give the start away)
      if (!/^I($|')/.test(toks[0])) toks[0] = toks[0].toLowerCase();
      return [{ ...base, type: "build", mode: "xform", from: it.from, how: it.how, en: it.en, tr: it.tr, alt: altsOf(it), bank: shuffle([...toks, ...it.x]), key: it.en }];
    }
    case "say":
      return [{ type: "speak", unit: n, en: it.en, tr: it.tr }];
    case "sayTr":
      return [{ type: "speak", unit: n, en: it.en, tr: it.tr, hide: true, title: "Türkçesini İngilizce söyle" }];
  }
  return [];
}
// A time word at the end may also go to the front: "Yesterday I ate breakfast."
function altsOf(it) {
  const out = [...(it.alt || [])];
  const m = it.en.match(/^(.+?) (yesterday|today|tomorrow|now|every morning)\.$/i);
  if (m) out.push(`${m[2]} ${m[1]}.`);
  return out;
}
const QUIZ_TYPES = new Set(["pair", "pick", "judge", "spell", "step"]);

// Lesson: the rule, every item in order, then a review round (each pair again with the other
// word, plus up to 4 earlier questions) so every new thing is met at least twice.
export function buildTemelLesson(part, lesson) {
  const ks = lesson.items.map((_, k) => k);
  const side = ks.map(() => (Math.random() < 0.5 ? 0 : 1));
  const steps = ks.flatMap((k) => temelSteps(part, lesson, k, { side: side[k] }));
  const pairs = ks.filter((k) => lesson.items[k].t === "pair");
  const others = pick(ks.filter((k) => QUIZ_TYPES.has(lesson.items[k].t) && lesson.items[k].t !== "pair"), 4);
  const again = shuffle([...pairs.map((k) => temelSteps(part, lesson, k, { side: 1 - side[k] })), ...others.map((k) => temelSteps(part, lesson, k))]).flat();
  again.forEach((s) => (s.title = `Tekrar · ${s.type === "judge" ? "Doğru mu, tuzak mı?" : s.mode === "xform" ? "Cümleyi dönüştür" : s.title}`));
  return [...steps, ...again];
}

// Quiz: questions from finished lessons, missed ones first. Right answers here clear the memory.
export function temelQuizPool(parts) {
  const misses = store.temelMisses();
  const pool = [];
  for (const part of parts) {
    for (const lesson of part.lessons) {
      if (!store.temelDone(lesson.id)) continue;
      lesson.items.forEach((it, k) => QUIZ_TYPES.has(it.t) && pool.push({ part, lesson, k, miss: misses[`${lesson.id}:${k}`] || 0 }));
    }
  }
  return pool;
}
export function buildTemelQuiz(parts, size = 8) {
  const pool = temelQuizPool(parts);
  const missed = shuffle(pool.filter((p) => p.miss)).sort((a, b) => b.miss - a.miss);
  const chosen = [...missed.slice(0, size), ...pick(pool.filter((p) => !p.miss), Math.max(0, size - missed.length))];
  return shuffle(chosen).flatMap(({ part, lesson, k }) => temelSteps(part, lesson, k, { quiz: true }));
}

export function completeTemelLesson(lesson, res) {
  store.setTemelDone(lesson.id);
  let added = 0;
  lesson.cards.forEach((c, k) => {
    const id = `t:${lesson.id}:${k}`;
    if (store.state().cards[id]) return;
    store.addCard(id, { en: c.en, tr: c.tr, unit: lesson.unit, kind: "temel", label: lesson.title });
    store.setCard(id, grade(store.state().cards[id], res.wrongKeys.has(c.en) || res.accuracy < 70 ? Rating.Again : Rating.Good));
    added++;
  });
  store.save();
  return added;
}

// ---------- Zayıf noktalar: questions rebuilt from the learner's own mistakes ----------
// key (what store.answer logged as en) → how to ask it again. strong = missed 2+ times: ask twice.
let WEAK_INDEX = null;
function weakIndex() {
  if (WEAK_INDEX) return WEAK_INDEX;
  const ix = new Map();
  const put = (key, make) => key && !ix.has(key) && ix.set(key, make);
  for (const u of DATA.units) {
    u.words.forEach((w) => put(w.en, (strong) => [mcqTrEn(u, w), ...(strong ? [dictateStep(u.n, w, true)] : [])]));
    [...u.phrases, ...u.grammar.examples, ...u.dialogue.lines].forEach((p) =>
      put(p.en, (strong) => [buildStep(u, p, "tr"), ...(strong ? [speakStep(u, p)] : [])]));
    u.grammar.drills.forEach((d) => put(d.q, () => [{ type: "mcq", unit: u.n, title: "Boşluğu doldur", show: d.q, fill: true, options: shuffle([...d.opts]), answer: d.a, key: d.q }]));
    (u.grammar.traps || []).forEach((t) => put(t.s, () => [judgeStep(u.n, t)]));
  }
  for (const part of DATA.yapilar.parts) for (const l of part.lessons) for (const p of l.patterns) {
    put(p.fill.q, () => [{ type: "mcq", unit: l.unit, title: "Boşluğu doldur", show: p.fill.q, fill: true, options: shuffle([...p.fill.opts]), answer: p.fill.a, key: p.fill.q }]);
    p.traps.forEach((t) => put(t.s, () => [judgeStep(l.unit, t)]));
  }
  Object.entries(DATA.corpus.bank).forEach(([, bank]) => bank.forEach((s) => put(s.en, () => {
    const others = pick(bank.filter((x) => x !== s), 2).map((x) => x.en);
    return [{ type: "mcq", unit: 1, listening: true, title: "Hangisini duydun?", audio: s.en, options: shuffle([s.en, ...others]), answer: s.en, key: s.en, after: s.tr }];
  })));
  // Temeller questions have their own memory (temelMiss): keep them out of this index
  for (const part of DATA.temeller.parts) for (const l of part.lessons) for (const it of l.items) {
    [it.t === "pick" && (it.q || it.audio || it.a), it.t === "judge" && it.s, (it.t === "spell" || it.t === "step") && it.en,
      ...(it.t === "pair" ? [it.a[0], it.b[0]] : [])].forEach((k) => k && ix.delete(k));
  }
  return (WEAK_INDEX = ix);
}
// Ranked list: mistakes made up for less, missed recently, weighed up; low speaking scores; Temeller misses.
function weakCandidates() {
  const ix = weakIndex();
  const week = Date.now() - 7 * 864e5;
  const out = store.weakItems().filter((x) => ix.has(x.en))
    .map((x) => ({ score: Math.min(5, x.w) * (x.t > week ? 1.5 : 1), steps: () => ix.get(x.en)(x.w >= 2) }));
  const sentences = new Map(DATA.units.flatMap((u) => [...u.phrases, ...u.grammar.examples, ...u.dialogue.lines].map((p) => [p.en, { u, p }])));
  for (const [en, score] of Object.entries(store.lastSpeak())) {
    const hit = sentences.get(en);
    if (hit && score < 60) out.push({ score: 1.5, steps: () => [{ ...speakStep(hit.u, hit.p), title: "Bu cümlede zorlanmıştın: tekrar söyle" }] });
  }
  for (const p of temelQuizPool(DATA.temeller.parts)) if (p.miss) out.push({ score: p.miss * 1.5, steps: () => temelSteps(p.part, p.lesson, p.k, { quiz: true }) });
  return out.sort((a, b) => b.score - a.score);
}
export const weakCount = () => weakCandidates().length;
export function buildWeak(size = 10) {
  return weakCandidates().slice(0, size).flatMap((c) => c.steps()).map((s) => ({ ...s, weak: true }));
}

// ---------- Günün tekrarı: most-used words and sentences from finished lessons ----------
// usefulness 0..1: how common the words are in real English (rank in a 50k frequency list)
function usefulness(en) {
  const ws = en.toLowerCase().match(/[a-z']+/g) || [];
  const sc = ws.map((w) => { const r = DATA.freq[w.split("'")[0]]; return r ? 1 - Math.log(r) / Math.log(50000) : 0; });
  return sc.length ? sc.reduce((a, b) => a + b, 0) / sc.length : 0;
}
function finishedPool() {
  const words = [], sents = [];
  const mastered = new Set(Object.values(store.state().cards).filter((c) => c.mastered).map((c) => c.en));
  const add = (arr, it, u) => arr.push({ it, u, score: usefulness(it.en) * (mastered.has(it.en) ? 0.6 : 1) });
  for (const u of DATA.units) {
    if (store.lessonDone(u.id, 0)) u.words.forEach((w) => add(words, w, u));
    if (store.lessonDone(u.id, 1)) u.phrases.forEach((p) => add(sents, p, u));
    if (store.lessonDone(u.id, 2)) u.grammar.examples.forEach((p) => add(sents, p, u));
  }
  for (const part of DATA.yapilar.parts) for (const l of part.lessons) {
    if (store.yapiDone(l.id)) l.patterns.forEach((p) => add(sents, p.ex[0], { n: l.unit }));
  }
  for (const part of DATA.temeller.parts) for (const l of part.lessons) {
    if (store.temelDone(l.id)) l.cards.forEach((c) => add(sents, c, { n: l.unit }));
  }
  return { words, sents };
}
export const frequentReady = () => { const p = finishedPool(); return p.words.length + p.sents.length >= 4; };
// 4 words (listen → meaning) + 6 sentences (say it; from Turkish if met here before). Items met in the
// last 3 days wait, so the list walks down from the most useful ones day by day.
export function buildFrequent() {
  const { words, sents } = finishedPool();
  const fresh = (x) => { const d = store.seenOn(x.it.en); return !d || (Date.now() - new Date(d)) / 864e5 >= 3; };
  const top = (arr, n) => {
    const uniq = [...new Map(arr.map((x) => [x.it.en, x])).values()].sort((a, b) => b.score - a.score);
    const f = uniq.filter(fresh);
    return (f.length >= n ? f : [...f, ...uniq.filter((x) => !fresh(x))]).slice(0, n);
  };
  const w = top(words, sents.length ? 4 : 10);
  const s = top(sents, 10 - w.length);
  const steps = [
    ...w.map((x) => mcqListenTr(x.u, x.it)),
    ...s.map((x) => (store.seenOn(x.it.en)
      ? { type: "speak", unit: x.u.n, en: x.it.en, tr: x.it.tr, hide: true, title: "Türkçesini İngilizce söyle" }
      : { type: "speak", unit: x.u.n, en: x.it.en, tr: x.it.tr, title: "Dinle ve söyle" })),
  ];
  return { steps, items: [...w, ...s].map((x) => x.it.en) };
}

export function buildShadow(units) {
  const pool = units.flatMap((u) => [...u.phrases, ...u.grammar.examples].map((p) => ({ ...p, u })));
  return pick(pool, 8).map((p) => speakStep(p.u, p));
}

// Listen and type: 8 phrases/examples from the open units.
export function buildDictation(units) {
  const pool = units.flatMap((u) => [...u.phrases, ...u.grammar.examples].map((p) => ({ ...p, n: u.n })));
  return pick(pool, 8).map((p) => dictateStep(p.n, p));
}

// Deep practice (listen with text → shadow → listen blind and type → say it from Turkish).
export function buildDeep(u) {
  const lines = u.dialogue.lines;
  const longest = new Set([...lines].sort((a, b) => b.en.length - a.en.length).slice(0, 4));
  const chosen = lines.filter((l) => longest.has(l));
  return [
    { type: "dialogue", unit: u.n, d: u.dialogue, title: "1 · Metinle dinle" },
    ...chosen.map((l) => ({ type: "speak", unit: u.n, en: l.en, tr: l.tr, title: "2 · Gölgele: aynı ritimle söyle" })),
    ...chosen.map((l) => ({ ...dictateStep(u.n, l), title: "3 · Metinsiz dinle ve yaz" })),
    ...chosen.map((l) => ({ type: "speak", unit: u.n, en: l.en, tr: l.tr, hide: true, title: "4 · Türkçesini İngilizce söyle" })),
  ];
}

// Hard sentences deck: type it, then say it.
export function buildHard(cards) {
  return pick(cards, 6).flatMap(([, c]) => [dictateStep(c.unit, c), { type: "speak", unit: c.unit, en: c.en, tr: c.tr }]);
}

export function buildListening(band, unitN) {
  const bank = DATA.corpus.bank[band];
  return pick(bank, 8).flatMap((s) => {
    const others = pick(bank.filter((x) => x !== s), 2).map((x) => x.en);
    return [
      { type: "mcq", unit: unitN, listening: true, title: "Hangisini duydun?", audio: s.en, options: shuffle([s.en, ...others]), answer: s.en, key: s.en, after: s.tr },
      { type: "speak", unit: unitN, en: s.en, tr: s.tr },
    ];
  });
}

export function buildPlacement() {
  // A1 units one by one, A2 units in pairs (passing 12 places past 11 and 12)
  const order = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30];
  const phrases = allPhrases();
  return order.map((n, k) => {
    const u = DATA.units[n - 1];
    const p = u.phrases[(k * 3) % u.phrases.length];
    const others = pick(phrases.filter((x) => x.unit !== n && Math.abs(x.en.length - p.en.length) < 14), 2).map((x) => x.en);
    return { type: "mcq", unit: 99, placement: n, listening: true, title: "Duyduğunu seç", audio: p.en, options: [...shuffle([p.en, ...others]), "Bilmiyorum"], answer: p.en, key: p.en, noRetry: true, quiet: true };
  });
}

// ---------- session player ----------
// persist(snapshot|null): called before every step so an interrupted lesson resumes where it stopped.
export function runSession({ steps, onFinish, label = "", celebrate = true, onExit, persist, resume }) {
  const root = document.createElement("div");
  root.className = "session";
  document.body.appendChild(root);
  document.getElementById("tabs").classList.add("hidden");

  const queue = resume ? resume.queue : [...steps];
  let idx = resume ? resume.idx : 0;
  let total = resume ? resume.total : steps.length;
  const results = { graded: resume?.graded || 0, firstTry: resume?.firstTry || 0, wrongKeys: new Set(resume?.wrongKeys || []), speak: [], placement: {} };
  const started = Date.now();
  let cleanup = null;

  function close() {
    cleanup?.();
    stopSpeaking();
    store.endTick();
    root.remove();
    document.getElementById("tabs").classList.remove("hidden");
  }

  function progress() {
    return Math.round((idx / total) * 100);
  }

  function frame(body, foot) {
    root.innerHTML = `
      <div class="session-top">
        <button class="x" data-act="exit" aria-label="Kapat">${icon("x")}</button>
        <div class="bar"><i style="width:${progress()}%"></i></div>
        ${label ? `<span class="muted small">${esc(label)}</span>` : ""}
      </div>
      <div class="session-body">${body}</div>
      <div class="session-foot">${foot}</div>`;
  }

  function next() {
    cleanup?.();
    cleanup = null;
    store.tick();
    document.querySelector(".wpop")?.remove();
    if (idx >= queue.length) return finish();
    persist?.({ queue, idx, total, graded: results.graded, firstTry: results.firstTry, wrongKeys: [...results.wrongKeys] });
    render(queue[idx]);
  }

  function advance() {
    idx++;
    next();
  }

  // exercise name for the report's mistake details
  function kindOf(step) {
    if (step.type === "dictate") return step.word ? "Kelime dikte" : "Cümle dikte";
    if (step.type === "build") return step.mode === "listen" ? "Duyduğunu kur" : step.mode === "xform" ? "Dönüştür" : "Türkçeden kur";
    if (step.type === "dictate" && step.exact) return "Harf dikte";
    if (step.type === "judge") return "Doğru mu tuzak mı";
    if (step.placement) return "Seviye testi";
    return step.title || step.type;
  }

  // grading helper for checkable steps; given = what the learner answered
  function graded(step, ok, correctText, given) {
    const first = !step._r;
    if (first) {
      results.graded++;
      if (ok) results.firstTry++;
    }
    if (step.placement) results.placement[step.placement] = (results.placement[step.placement] ?? true) && ok;
    store.answer(ok, { en: step.key, listening: step.listening, kind: kindOf(step), given });
    if (step.tq) store.temelMark(step.tq, ok, step.quiz && first);
    if (step.weak && ok && first && !step.tq) store.recover(step.key);
    if (!ok) results.wrongKeys.add(step.key);
    if (!step.quiet) play(ok ? "correct" : "wrong");
    if (!ok && !step.noRetry && !step._r) {
      step._r = true; // retried once; the flag survives the resume snapshot
      // retry before a closing role-play, otherwise at the end
      const last = queue.length - 1;
      if (queue[last].type === "roleplay" && last > idx) queue.splice(last, 0, step);
      else queue.push(step);
      total++;
    }
    if (step.quiet) return advance();
    showSheet(ok, correctText, step);
  }

  function showSheet(ok, correctText, step) {
    const sh = document.createElement("div");
    sh.className = `sheet ${ok ? "ok" : "bad"}`;
    const extra = step.after ? `<div style="font-size:15px">${esc(step.after)}</div>` : "";
    sh.innerHTML = `<div>
      <h3>${icon(ok ? "circle-check" : "alert-circle")} ${ok ? pick(["Harika", "Doğru", "Çok iyi", "Süper"], 1)[0] : "Doğru cevap:"}</h3>
      ${ok ? extra : `<div style="font-size:17px;font-weight:600">${esc(correctText)}</div>${extra}`}
      <button class="btn ${ok ? "ok" : "bad"}" data-act="cont">Devam</button></div>`;
    root.appendChild(sh);
    if (step.speakAnswer || step.type === "build" || step.type === "dictate") speak(correctText);
    sh.querySelector("[data-act=cont]").onclick = () => {
      play("tap");
      sh.remove();
      advance();
    };
  }

  function finish() {
    const secs = Math.max(60, (Date.now() - started) / 1000);
    persist?.(null);
    close();
    const res = {
      accuracy: results.graded ? Math.round((results.firstTry / results.graded) * 100) : 100,
      minutes: Math.round(secs / 60),
      wrongKeys: results.wrongKeys,
      bestSpeak: results.speak.sort((a, b) => b.score - a.score)[0],
      placement: results.placement,
    };
    const extra = onFinish?.(res) || {};
    if (celebrate) showCelebration({ ...res, ...extra });
  }

  bind(root, {
    exit() {
      if (persist) {
        close();
        if (idx > 0) toast("Kaldığın yerden devam edebilirsin");
        else persist(null); // nothing done yet: no "yarım" label
        onExit?.();
      } else if (idx === 0 || confirm("Çıkmak istiyor musun? Bu alıştırmadaki ilerleme kaydedilmez.")) {
        close();
        onExit?.();
      }
    },
    word: (el) => showWordPop(el),
    star(el) {
      toast(saveHard(el.dataset.en, el.dataset.tr, +el.dataset.u) ? "Zor cümlelerine eklendi" : "Bu cümle zaten destende");
      el.classList.add("on");
    },
    reveal(el) {
      el.classList.remove("tap");
      el.removeAttribute("data-act");
    },
    say(el) {
      store.tick();
      speak(el.dataset.text, { slow: el.dataset.slow === "1" });
    },
  });

  // ---------- renderers ----------
  function audioBtns(text) {
    return `<div class="row" style="justify-content:center;gap:14px">
      <button class="round big" data-act="say" data-text="${esc(text)}" aria-label="Dinle">${icon("volume")}</button>
      <button class="round soft" data-act="say" data-slow="1" data-text="${esc(text)}" aria-label="Yavaş dinle" style="align-self:flex-end">${icon("volume-2")}</button>
    </div>`;
  }

  function render(step) {
    const R = { intro, mcq, build, pairs, speak: speakR, grammar, dialogue, roleplay, dictate, judge, yrule }[step.type];
    R(step);
  }

  function judge(s) {
    frame(
      `<div class="q-title">${esc(s.title || "Doğru mu, tuzak mı?")}</div>
       <div class="card judge-s" id="js">${esc(s.s)}</div>
       <div class="muted small" style="text-align:center">Bu cümlede hata var mı?</div>`,
      `<div class="row" id="jb" style="gap:10px"><button class="btn ok" data-v="1" style="flex:1">${icon("check")} Doğru</button>
        <button class="btn bad" data-v="0" style="flex:1">${icon("x")} Tuzak</button></div>`
    );
    root.querySelectorAll("#jb button").forEach((b) => (b.onclick = () => {
      const ok = (b.dataset.v === "1") === s.ok;
      const right = s.ok ? s.s : s.fix;
      root.querySelector("#jb").remove();
      root.querySelector("#js").classList.add(s.ok ? "j-ok" : "j-bad");
      s.after = ok && !s.ok ? `Doğrusu: ${s.fix} · ${s.why}` : s.why;
      if (!ok && !s.ok) saveHard(s.fix, s.tr, s.unit);
      graded(s, ok, s.ok ? "Bu cümle doğruydu." : s.fix, b.dataset.v === "1" ? "Doğru dedin" : "Tuzak dedin");
      speak(right);
    }));
  }

  function yrule(s) {
    const p = s.p;
    const diagram = p.blocks.map(([t, label, k]) => (k === "x"
      ? `<span class="yp">${esc(t)}</span>`
      : `<span class="yb"><b class="yb-${k}">${esc(t)}</b><small>${esc(label)}</small></span>`)).join("");
    frame(
      `<div class="muted small" style="font-weight:600">${esc(s.part)} · Yeni yapı</div>
       <div class="row" style="gap:12px;align-items:baseline"><div class="q-title" style="font-size:30px">${esc(p.en)}</div>
         <button class="round soft" data-act="say" data-text="${esc(p.en)}" aria-label="Dinle">${icon("volume")}</button></div>
       <div style="font-size:18px;font-weight:600;color:var(--pri);margin-top:-6px">${esc(p.tr)}</div>
       <div class="card ydiag">${diagram}</div>
       <div>${esc(p.note)}</div>
       <div class="card" style="display:flex;flex-direction:column;gap:12px">
         ${p.ex.map((e) => `<button style="text-align:left" data-act="say" data-text="${esc(e.en)}"><div class="row">${icon("volume")}<b style="font-weight:600">${esc(e.en)}</b></div><div class="tr" style="margin-left:28px">${esc(e.tr)}</div></button>`).join("")}
       </div>
       <div class="hint">${icon("bulb")} <b>Püf noktası:</b> ${esc(p.tip)}</div>`,
      `<button class="btn" id="go">Anladım</button>`
    );
    speak(p.ex[0].en);
    root.querySelector("#go").onclick = () => { play("tap"); advance(); };
  }

  function dictate(s) {
    frame(
      `<div class="q-title">${esc(s.title || (s.word ? "Duyduğun kelimeyi yaz" : "Duyduğun cümleyi yaz"))}</div>
       ${audioBtns(s.audio || s.en)}
       <textarea class="input dict" id="ti" rows="${s.word ? 1 : 2}" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="İngilizce yaz…"></textarea>
       <div id="dres" style="display:flex;flex-direction:column;gap:6px"></div>`,
      `<button class="btn off" id="chk">Kontrol et</button>`
    );
    speak(s.audio || s.en);
    const ti = root.querySelector("#ti");
    const chk = root.querySelector("#chk");
    ti.oninput = () => { store.tick(); chk.classList.toggle("off", !ti.value.trim()); };
    ti.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); chk.click(); } };
    chk.onclick = () => {
      if (!ti.value.trim()) return;
      const r = checkTyped(s.en, ti.value);
      // spelling: every letter counts, no typo allowance
      if (s.exact) { r.ok = norm(ti.value).join(" ") === norm(s.en).join(" "); r.typos = []; r.cls = r.cls.map(() => (r.ok ? "w-ok" : "w-miss")); }
      ti.disabled = true;
      ti.blur();
      root.querySelector("#dres").innerHTML = `<div class="spoken">${wordsHtml(s.en, (k) => r.cls[k])}</div>
        ${r.typos.length ? `<div class="muted small">Küçük yazım hatası: ${esc(r.typos.join(", "))}</div>` : ""}`;
      chk.classList.add("hidden");
      if (!r.ok && !s.word) saveHard(s.en, s.tr, s.unit);
      graded(s, r.ok, s.en, ti.value.trim());
    };
  }

  function intro(s) {
    frame(
      `<div class="muted small" style="font-weight:600">${s.phrase ? "Yeni kalıp" : "Yeni kelime"}</div>
       <div class="card" style="text-align:center;padding:26px 18px;display:flex;flex-direction:column;gap:10px;align-items:center">
         <div class="${s.phrase ? "big-en" : "fc-word"}" style="${s.phrase ? "" : "font-size:38px;font-weight:700"}">${esc(s.en)}</div>
         ${s.ipa ? `<div class="muted">${esc(s.ipa)}</div>` : ""}
         <div style="font-size:19px;font-weight:600;color:var(--pri)">${esc(s.tr)}</div>
       </div>
       ${audioBtns(s.en)}
       ${s.ex ? `<div class="card"><div class="muted small" style="font-weight:600;margin-bottom:4px">Örnek</div>
         <button class="row" data-act="say" data-text="${esc(s.ex.en)}" style="text-align:left">${icon("volume")}<span style="font-weight:600">${esc(s.ex.en)}</span></button>
         <div class="tr" style="margin-top:4px">${esc(s.ex.tr)}</div></div>` : ""}`,
      `<button class="btn" id="go">Devam</button>`
    );
    speak(s.en);
    root.querySelector("#go").onclick = () => { play("tap"); advance(); };
  }

  function mcq(s) {
    let sel = null;
    const chat = s.chat
      ? `<div class="chat"><div class="bubble a"><button class="row" data-act="say" data-text="${esc(s.chat.en)}">${icon("volume")}<b style="font-weight:600">${esc(s.chat.en)}</b></button>${trHtml(s.chat.tr, s.unit, "ex")}</div></div>`
      : "";
    const prompt = s.audio && !s.chat ? audioBtns(s.audio) : "";
    const show = s.show ? `<div class="card big-en" style="text-align:center">${esc(s.show).replace("___", '<span style="color:var(--pri)">_____</span>')}</div>` : "";
    frame(
      `<div class="q-title">${esc(s.title)}</div>${chat}${prompt}${show}
       <div style="display:flex;flex-direction:column;gap:10px">
         ${s.options.map((o, k) => `<button class="opt" data-k="${k}">${esc(o)}</button>`).join("")}
       </div>`,
      `<button class="btn off" id="chk">Kontrol et</button>`
    );
    if (s.audio) speak(s.audio);
    const opts = [...root.querySelectorAll(".opt")];
    const chk = root.querySelector("#chk");
    opts.forEach((b) => (b.onclick = () => {
      play("tap");
      opts.forEach((x) => x.classList.remove("sel"));
      b.classList.add("sel");
      sel = s.options[+b.dataset.k];
      chk.classList.remove("off");
      if (s.placement && sel !== "Bilmiyorum") return;
    }));
    chk.onclick = () => {
      if (sel == null) return;
      const ok = sel === s.answer;
      opts.forEach((b) => {
        const v = s.options[+b.dataset.k];
        b.disabled = true;
        if (!s.quiet) {
          if (v === s.answer) b.classList.add("right");
          else if (v === sel) b.classList.add("wrong");
          else b.classList.add("dim");
        }
      });
      chk.classList.add("hidden");
      graded(s, ok, s.answer, sel);
    };
  }

  function build(s) {
    const chosen = [];
    const promptHtml = s.mode === "listen"
      ? `${audioBtns(s.en)}`
      : s.mode === "xform"
      ? `<button class="card xf-from" data-act="say" data-text="${esc(s.from)}">${icon("volume")}<b>${esc(s.from)}</b></button>
         <div class="xf-how">${icon("arrow-right")} ${esc(s.how)}</div>
         <div class="muted small">Anlamı: ${esc(s.tr)}</div>`
      : `<div class="row"><div class="ic h-indigo">${icon("language")}</div><div class="card grow" style="font-size:18px;font-weight:600">${esc(s.tr)}</div></div>`;
    frame(
      `<div class="q-title">${esc(s.title || (s.mode === "listen" ? "Duyduğun cümleyi kur" : s.mode === "xform" ? "Cümleyi dönüştür" : "Cümleyi İngilizce kur"))}</div>
       ${promptHtml}
       <div class="answer-line" id="ans"></div>
       <div class="bank" id="bank">${s.bank.map((t, k) => `<button class="tile" data-k="${k}">${esc(t)}</button>`).join("")}</div>`,
      `<button class="btn off" id="chk">Kontrol et</button>`
    );
    if (s.mode === "listen") speak(s.en);
    const ans = root.querySelector("#ans");
    const chk = root.querySelector("#chk");
    const bankBtns = [...root.querySelectorAll("#bank .tile")];
    function draw() {
      ans.innerHTML = chosen.map((k, pos) => `<button class="tile" data-pos="${pos}">${esc(s.bank[k])}</button>`).join("");
      bankBtns.forEach((b) => b.classList.toggle("used", chosen.includes(+b.dataset.k)));
      chk.classList.toggle("off", chosen.length === 0);
      ans.querySelectorAll(".tile").forEach((t) => (t.onclick = () => { play("tap"); chosen.splice(+t.dataset.pos, 1); draw(); }));
    }
    bankBtns.forEach((b) => (b.onclick = () => {
      if (chosen.includes(+b.dataset.k)) return;
      play("tap");
      chosen.push(+b.dataset.k);
      draw();
    }));
    chk.onclick = () => {
      if (!chosen.length) return;
      const said = chosen.map((k) => s.bank[k]).join(" ");
      chk.classList.add("hidden");
      graded(s, [s.en, ...(s.alt || [])].some((a) => same(said, a)), s.en, said);
    };
  }

  function pairs(s) {
    const left = shuffle(s.pairs.map((p) => p[0]));
    const right = shuffle(s.pairs.map((p) => p[1]));
    let a = null, b = null, matched = 0, miss = false;
    frame(
      `<div class="q-title">Eşleştir</div>
       <div class="grid2">
         <div style="display:flex;flex-direction:column;gap:10px">${left.map((t) => `<button class="opt" data-side="L" data-v="${esc(t)}" style="justify-content:center">${esc(t)}</button>`).join("")}</div>
         <div style="display:flex;flex-direction:column;gap:10px">${right.map((t) => `<button class="opt" data-side="R" data-v="${esc(t)}" style="justify-content:center">${esc(t)}</button>`).join("")}</div>
       </div>`,
      `<div class="muted small" style="text-align:center">İngilizce kelimeye dokununca sesli okunur</div>`
    );
    const btns = [...root.querySelectorAll(".opt")];
    btns.forEach((el) => (el.onclick = () => {
      if (el.disabled) return;
      store.tick();
      if (el.dataset.side === "L") {
        speak(el.dataset.v);
        btns.filter((x) => x.dataset.side === "L").forEach((x) => x.classList.remove("sel"));
        a = el;
      } else {
        btns.filter((x) => x.dataset.side === "R").forEach((x) => x.classList.remove("sel"));
        b = el;
      }
      el.classList.add("sel");
      if (a && b) {
        const ok = s.pairs.some((p) => p[0] === a.dataset.v && p[1] === b.dataset.v);
        const [x, y] = [a, b];
        a = b = null;
        if (ok) {
          play("correct");
          [x, y].forEach((e) => { e.classList.remove("sel"); e.classList.add("right"); e.disabled = true; });
          setTimeout(() => [x, y].forEach((e) => e.classList.add("dim")), 350);
          if (++matched === s.pairs.length) {
            store.answer(!miss, {});
            results.graded++;
            if (!miss) results.firstTry++;
            setTimeout(advance, 600);
          }
        } else {
          miss = true;
          play("wrong");
          store.answer(false, { en: x.dataset.v, kind: "Eşleştir", given: y.dataset.v });
          [x, y].forEach((e) => { e.classList.remove("sel"); e.classList.add("wrong"); });
          setTimeout(() => [x, y].forEach((e) => e.classList.remove("wrong")), 500);
        }
      }
    }));
  }

  // speaking: shared by speak step and roleplay
  function speakWidget(target, onScored, extraHtml = "") {
    const wrap = document.createElement("div");
    wrap.style.cssText = "display:flex;flex-direction:column;gap:14px";
    wrap.innerHTML = `
      <div class="spoken" id="sp">${wordsHtml(target)}</div>
      ${extraHtml}
      <div class="muted small" id="heard" style="min-height:18px"></div>
      <div id="res"></div>
      <div class="wave hidden" id="wave">${"<i></i>".repeat(11)}</div>
      <button class="mic" id="mic" aria-label="Konuş">${icon("microphone")}</button>
      <div class="muted small" style="text-align:center" id="micHint">${canRecognize ? "Dokun ve cümleyi söyle" : canRecord ? "Dokun, kaydet, sonra karşılaştır" : "Mikrofon bu tarayıcıda yok"}</div>`;
    const mic = wrap.querySelector("#mic");
    const wave = wrap.querySelector("#wave");
    let anim = null;
    const animate = (on) => {
      wave.classList.toggle("hidden", !on);
      clearInterval(anim);
      if (on) anim = setInterval(() => wave.querySelectorAll("i").forEach((i) => (i.style.height = 6 + Math.random() * 30 + "px")), 120);
    };
    let busy = false;
    mic.onclick = async () => {
      if (busy) return;
      busy = true;
      store.tick();
      mic.classList.add("live");
      animate(true);
      try {
        if (canRecognize) {
          const alts = await listen({ onPartial: (t) => (wrap.querySelector("#heard").textContent = t) });
          const r = scoreSpeech(target, alts);
          wrap.querySelector("#sp").innerHTML = wordsHtml(target, (k) => (r.marks[k]?.ok ? "w-ok" : "w-miss"));
          wrap.querySelector("#heard").textContent = r.heard ? `Duyulan: "${r.heard}"` : "Ses duyulamadı, tekrar dene.";
          const cls = r.score >= 75 ? "good" : r.score >= 45 ? "mid" : "low";
          const msg = r.score >= 90 ? "Mükemmel" : r.score >= 75 ? "Çok iyi" : r.score >= 45 ? "Fena değil, bir daha dene" : "Dinle ve tekrar dene";
          const missed = r.marks.filter((m) => !m.ok).map((m) => m.w);
          wrap.querySelector("#res").innerHTML = `<div class="score ${cls}"><b>%${r.score} · ${msg}</b>${missed.length ? `<br>Dikkat: ${esc(missed.slice(0, 4).join(", "))}` : ""}</div>`;
          // nothing heard: show the hint, but don't count it as an attempt
          if (alts.length) {
            store.logSpeak(target, r.score);
            results.speak.push({ en: target, score: r.score });
            play(r.score >= 75 ? "correct" : "tap");
            onScored(r.score);
            if (canRecord) compareBox();
          }
        } else if (canRecord) {
          const rec = await record(Math.min(8000, 1800 + target.length * 90));
          mic.onclick = () => rec.stop();
          const url = await rec.done;
          wrap.querySelector("#res").innerHTML = `<div class="card" style="display:flex;flex-direction:column;gap:10px">
            <div class="row"><button class="btn sm ghost" data-act="say" data-text="${esc(target)}">${icon("volume")} Doğrusu</button>
            <button class="btn sm ghost" id="mine">${icon("player-play")} Senin sesin</button></div>
            <div class="row"><button class="btn sm bad" id="again">Tekrar</button><button class="btn sm ok" id="good">Benzer söyledim</button></div></div>`;
          const audio = new Audio(url);
          wrap.querySelector("#mine").onclick = () => audio.play();
          wrap.querySelector("#again").onclick = () => { wrap.querySelector("#res").innerHTML = ""; mic.onclick = null; speakAgain(); };
          wrap.querySelector("#good").onclick = () => { store.logSpeak(target, 80); results.speak.push({ en: target, score: 80 }); onScored(80); };
        } else {
          onScored(null); // no microphone: let the learner continue, nothing to grade
        }
      } catch (e) {
        if (String(e.message).includes("not-allowed")) toast("Mikrofon izni gerekli: Ayarlar > Safari > Mikrofon");
        else toast("Ses tanınamadı, tekrar dene");
      } finally {
        busy = false;
        mic.classList.remove("live");
        animate(false);
      }
    };
    // record your own voice after a scored try and hear it next to the model sentence
    let recUrl = null;
    function compareBox() {
      const box = document.createElement("div");
      box.className = "cmp";
      box.innerHTML = `<button class="btn sm ghost" data-r="rec">${icon("player-record")} Sesimi kaydet, karşılaştır</button>`;
      wrap.querySelector("#res").appendChild(box);
      const start = async () => {
        store.tick();
        stopSpeaking();
        box.innerHTML = `<button class="btn sm bad" data-r="stop">${icon("player-stop")} Kaydediliyor · bitince dokun</button>`;
        try {
          const rec = await record(Math.min(8000, 1800 + target.length * 90));
          box.querySelector("[data-r=stop]").onclick = () => rec.stop();
          const url = await rec.done;
          if (recUrl) URL.revokeObjectURL(recUrl);
          recUrl = url;
          const audio = new Audio(url);
          box.innerHTML = `<div class="row" style="gap:8px;flex-wrap:wrap">
            <button class="btn sm ghost" style="width:auto" data-act="say" data-text="${esc(target)}">${icon("volume")} Doğrusu</button>
            <button class="btn sm ghost" style="width:auto" data-r="mine">${icon("player-play")} Senin sesin</button>
            <button class="btn sm ghost" style="width:auto" data-r="both">${icon("repeat")} Arka arkaya</button>
            <button class="btn sm ghost" style="width:auto" data-r="again">${icon("player-record")} Yeniden</button></div>`;
          const mine = () => { audio.pause(); audio.currentTime = 0; return audio.play(); };
          box.querySelector("[data-r=mine]").onclick = () => { stopSpeaking(); mine(); };
          box.querySelector("[data-r=both]").onclick = async () => { audio.pause(); await speak(target); mine(); };
          box.querySelector("[data-r=again]").onclick = start;
        } catch {
          toast("Kayıt başlamadı: mikrofon izni gerekli");
          box.remove();
        }
      };
      box.querySelector("[data-r=rec]").onclick = start;
    }
    function speakAgain() {
      // re-bind after fallback retry
      const fresh = speakWidget(target, onScored, extraHtml);
      wrap.replaceWith(fresh);
    }
    cleanup = () => { clearInterval(anim); if (recUrl) URL.revokeObjectURL(recUrl); };
    return wrap;
  }

  function speakR(s) {
    frame(
      `<div class="q-title">${esc(s.title || "Dinle ve söyle")}</div>
       <div id="w"></div>`,
      `<button class="btn off" id="go">Devam</button>
       <div style="text-align:center;margin-top:12px"><button class="link" id="skip">Şimdi konuşamıyorum</button></div>`
    );
    const go = root.querySelector("#go");
    const star = s.tr && s.unit < 99
      ? `<button class="btn sm ghost star" style="width:auto" data-act="star" data-en="${esc(s.en)}" data-tr="${esc(s.tr)}" data-u="${s.unit}" aria-label="Zor cümlelere ekle">${icon("star")}</button>`
      : "";
    const listenBtns = `<button class="btn sm ghost" style="width:auto" data-act="say" data-text="${esc(s.en)}">${icon("volume")} Normal</button>
         <button class="btn sm ghost" style="width:auto" data-act="say" data-slow="1" data-text="${esc(s.en)}">${icon("volume-2")} Yavaş</button>`;
    const extra = s.hide
      ? `<div class="card" style="font-size:18px;font-weight:600">${esc(s.tr)}</div>
         <div class="row" style="gap:10px"><button class="link" id="peek">İngilizcesini göster</button><span class="grow"></span>${star}</div>`
      : `${trHtml(s.tr, s.unit, "ex")}<div class="row" style="gap:10px">${listenBtns}<span class="grow"></span>${star}</div>`;
    let best = -1;
    root.querySelector("#w").appendChild(speakWidget(s.en, (score) => { if (score != null) best = Math.max(best, score); go.classList.remove("off"); }, extra));
    if (s.hide) {
      const sp = root.querySelector("#sp");
      sp.style.filter = "blur(7px)";
      root.querySelector("#peek").onclick = (e) => { sp.style.filter = ""; e.target.replaceWith(document.createRange().createContextualFragment(`<div class="row" style="gap:10px">${listenBtns}</div>`)); };
    } else speak(s.en);
    // a sentence that stays hard after trying goes to the hard-sentence deck
    const leave = () => { if (best >= 0 && best < 60) saveHard(s.en, s.tr, s.unit); advance(); };
    go.onclick = () => { if (!go.classList.contains("off")) { play("tap"); leave(); } };
    root.querySelector("#skip").onclick = leave;
  }

  function grammar(s) {
    const g = s.g;
    frame(
      `<div class="muted small" style="font-weight:600">${esc(s.kicker || "Dilbilgisi")}</div>
       <div class="q-title">${esc(g.title)}</div>
       <div class="card" style="display:flex;flex-direction:column;gap:10px">
         ${g.points.map((p) => `<div class="row" style="align-items:flex-start">${icon("check")}<div>${esc(p)}</div></div>`).join("")}
       </div>
       <div class="sec-title">Örnekler</div>
       <div class="card" style="display:flex;flex-direction:column;gap:12px">
         ${g.examples.map((e) => `<button style="text-align:left" data-act="say" data-text="${esc(e.en)}"><div class="row">${icon("volume")}<b style="font-weight:600">${esc(e.en)}</b></div><div class="tr" style="margin-left:28px">${esc(e.tr)}</div></button>`).join("")}
       </div>
       <div class="hint">${icon("bulb")} ${esc(g.tip)}</div>`,
      `<button class="btn" id="go">Anladım</button>`
    );
    root.querySelector("#go").onclick = () => { play("tap"); advance(); };
  }

  function dialogue(s) {
    const d = s.d;
    frame(
      `<div class="muted small" style="font-weight:600">${esc(s.title || "Diyalog")}</div>
       <div class="q-title">${esc(d.title)}</div>
       <div class="chat">${d.lines.map((l, k) => `<button class="bubble ${l.s === "A" ? "a" : "b"}" data-line="${k}" style="text-align:left">
          <b style="font-weight:600">${esc(l.en)}</b>${trHtml(l.tr, s.unit, "ex")}</button>`).join("")}</div>
       <div class="muted small" style="text-align:center">Bir satıra dokunursan tekrar okunur. Mor satırlar senin.</div>`,
      `<div class="row"><button class="btn ghost" id="all" style="flex:1">${icon("player-play")} Dinle</button><button class="btn" id="go" style="flex:1">Devam</button></div>`
    );
    let stop = false;
    root.querySelectorAll("[data-line]").forEach((b) => (b.onclick = (e) => {
      if (e.target.closest("[data-act=reveal]")) return;
      speak(d.lines[+b.dataset.line].en);
    }));
    root.querySelector("#all").onclick = async () => {
      stop = false;
      for (const [k, l] of d.lines.entries()) {
        if (stop) break;
        const el = root.querySelector(`[data-line="${k}"]`);
        el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
        el && (el.style.outline = "2px solid var(--pri)");
        await speak(l.en);
        el && (el.style.outline = "");
      }
    };
    cleanup = () => (stop = true);
    root.querySelector("#go").onclick = () => { stop = true; play("tap"); advance(); };
    root.querySelector("#all").click();
  }

  function roleplay(s) {
    const d = s.d;
    const showEn = s.unit <= 5;
    frame(
      `<div class="muted small" style="font-weight:600">Rol yapma · Sen mor taraftasın</div>
       <div class="q-title">${esc(d.title)}</div>
       <div class="chat" id="chat"></div>
       <div id="turn"></div>`,
      `<button class="btn off" id="go">Devam</button>`
    );
    const chat = root.querySelector("#chat");
    const turn = root.querySelector("#turn");
    const go = root.querySelector("#go");
    let k = 0, alive = true;
    cleanup = () => (alive = false);
    const body = root.querySelector(".session-body");
    const addBubble = (l) => {
      const b = document.createElement("div");
      b.className = `bubble ${l.s === "A" ? "a" : "b"}`;
      b.innerHTML = `<b style="font-weight:600">${esc(l.en)}</b>${l.s === "A" ? trHtml(l.tr, s.unit, "ex") : ""}`;
      chat.appendChild(b);
      body.scrollTo({ top: body.scrollHeight, behavior: "smooth" });
    };
    async function step() {
      if (!alive) return;
      if (k >= d.lines.length) {
        turn.innerHTML = `<div class="score good"><b>${icon("trophy")} Diyaloğu tamamladın</b></div>`;
        go.classList.remove("off");
        play("correct");
        return;
      }
      const l = d.lines[k];
      if (l.s === "A") {
        addBubble(l);
        await speak(l.en);
        k++;
        return step();
      }
      turn.innerHTML = `<div class="card" style="border-color:var(--pri)">
        <div class="muted small" style="font-weight:600;margin-bottom:6px">Senin sıran: ${esc(l.tr)}</div>
        ${showEn ? "" : `<button class="link" id="peek">İngilizcesini göster</button>`}
        <div id="sw" class="${showEn ? "" : "hidden"}"></div>
        <div style="text-align:right;margin-top:8px"><button class="link" id="pass">Atla</button></div></div>`;
      const sw = turn.querySelector("#sw");
      let best = -1;
      const done = () => { if (best >= 0 && best < 60) saveHard(l.en, l.tr, s.unit); turn.innerHTML = ""; addBubble(l); k++; step(); };
      const listenBtn = `<div class="row" style="gap:10px"><button class="btn sm ghost" style="width:auto" data-act="say" data-text="${esc(l.en)}">${icon("volume")} Dinle</button>
        <button class="btn sm ghost" style="width:auto" data-act="say" data-slow="1" data-text="${esc(l.en)}">${icon("volume-2")} Yavaş</button></div>`;
      sw.appendChild(speakWidget(l.en, (score) => { if (score == null) return setTimeout(done, 300); best = Math.max(best, score); if (score >= 45) setTimeout(done, 900); }, listenBtn));
      if (!showEn) {
        // hide the target text until peek, but keep mic usable
        sw.classList.remove("hidden");
        const sp = sw.querySelector("#sp");
        sp.style.filter = "blur(7px)";
        turn.querySelector("#peek").onclick = (e) => { sp.style.filter = ""; e.target.remove(); };
      }
      turn.querySelector("#pass").onclick = done;
      body.scrollTo({ top: body.scrollHeight, behavior: "smooth" });
    }
    go.onclick = () => { if (!go.classList.contains("off")) { play("tap"); advance(); } };
    step();
  }

  next();
}

// ---------- celebration ----------
function showCelebration(r) {
  const el = document.createElement("div");
  el.className = "session celebrate";
  el.innerHTML = `
    <div class="session-body" style="align-items:center;justify-content:center;text-align:center;gap:16px">
      <div class="trophy">${icon("trophy")}</div>
      <div style="font-size:30px;font-weight:700">${esc(r.title || "Ders tamam")}</div>
      <div style="opacity:.9">${esc(r.subtitle || "Bugün bir adım daha attın")}</div>
      <div class="grid2" style="grid-template-columns:repeat(3,1fr);width:100%;gap:8px">
        <div class="cstat"><b>%${r.accuracy}</b><span>doğruluk</span></div>
        <div class="cstat"><b>${r.newItems ?? 0}</b><span>${esc(r.newLabel || "yeni kart")}</span></div>
        <div class="cstat"><b>${r.minutes} dk</b><span>süre</span></div>
      </div>
      ${r.bestSpeak ? `<div class="cstat" style="width:100%;text-align:left;padding:12px 14px">${icon("microphone")} En iyi cümlen (%${r.bestSpeak.score}):<br><i>"${esc(r.bestSpeak.en)}"</i></div>` : ""}
    </div>
    <div class="session-foot"><button class="btn white" id="ok">Devam</button></div>`;
  document.body.appendChild(el);
  play("done");
  confetti();
  el.querySelector("#ok").onclick = () => {
    el.remove();
    r.onClose?.();
  };
}

// ---------- lesson completion → SRS ----------
export function completeLesson(u, i, res) {
  store.setLessonDone(u.id, i);
  let added = 0;
  const items = i === 0 ? u.words.map((w, k) => ["w:" + u.id + ":" + k, w, "word"])
    : i === 1 ? u.phrases.map((p, k) => ["p:" + u.id + ":" + k, p, "phrase"]) : [];
  for (const [id, it, kind] of items) {
    const isNewCard = !store.state().cards[id];
    store.addCard(id, { en: it.en, tr: it.tr, unit: u.n, kind });
    if (isNewCard) {
      added++;
      const c = store.state().cards[id];
      store.setCard(id, grade(c, res.wrongKeys.has(it.en) ? Rating.Again : Rating.Good));
    }
  }
  store.save();
  return added;
}
