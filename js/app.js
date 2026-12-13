// Akıcı — app shell: data loading, tabs, screens, onboarding, review, settings.
import { $, esc, icon, bind, toast, today, pick } from "./ui.js";
import * as store from "./store.js";
import { speak, englishVoices, play, canRecognize } from "./speech.js";
import { preview, grade, Rating, setRetention } from "./srs.js";
import * as L from "./lesson.js";
import * as AI from "./ai.js";
import corpus from "./data/corpus.js";

const APP_VERSION = "1.5.0";
let units = [];
let yapilar = { parts: [] };
let temeller = { parts: [] };
let tab = "today";
let unitsView = "units"; // Dersler tab: "units" | "yapi" | "temel"

const TABS = [
  ["today", "home", "Bugün"],
  ["units", "map", "Dersler"],
  ["review", "cards", "Tekrar"],
  ["speak", "microphone", "Konuş"],
  ["progress", "chart-line", "İlerleme"],
];
const LESSONS = [
  ["Kelimeler", "book"],
  ["Kalıplar", "message-circle"],
  ["Dilbilgisi", "bulb"],
  ["Diyalog ve rol", "users"],
];

async function boot() {
  $("#sprite").innerHTML = await (await fetch("icons/sprite.svg")).text();
  units = await (await fetch("js/data/units.json")).json();
  yapilar = await (await fetch("js/data/patterns.json")).json();
  temeller = await (await fetch("js/data/temeller.json")).json();
  const freq = await (await fetch("js/data/freq.json")).json();
  L.setData({ units, corpus, yapilar, temeller, freq });
  setRetention(store.state().settings.retention);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => window.applyTheme(store.state().settings.theme));
  registerSW();
  if (!store.state().profile.onboarded) onboarding();
  else { show("today"); reopenLesson(); }
}

// ---------- navigation ----------
function show(t) {
  tab = t;
  const tabs = $("#tabs");
  tabs.classList.remove("hidden");
  const due = store.dueCards().length;
  tabs.innerHTML = TABS.map(([id, ic, label]) => `<button class="${id === t ? "on" : ""}" data-tab="${id}">
      ${icon(ic)}${id === "review" && due ? `<span class="badge">${due}</span>` : ""}${label}</button>`).join("");
  tabs.querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => { play("tap"); show(b.dataset.tab); }));
  ({ today: todayScreen, units: unitsScreen, review: reviewScreen, speak: speakScreen, progress: progressScreen })[t]();
  window.scrollTo(0, 0);
}
const refresh = () => show(tab);

function screen(html, handlers = {}) {
  const app = $("#app");
  app.innerHTML = `<div class="screen">${html}</div>`;
  bind(app, handlers);
}

// ---------- helpers ----------
function currentUnit() {
  const start = store.state().profile.placedUnit - 1;
  for (const u of units.slice(start)) {
    if (!store.unitUnlocked(units, u.n)) break;
    if (store.unitProgress(u.id) < 4) return u;
  }
  return units[units.length - 1];
}
function nextLessonIndex(u) {
  for (let i = 0; i < 4; i++) if (!store.lessonDone(u.id, i)) return i;
  return 0;
}
function greeting() {
  const h = new Date().getHours();
  return h < 5 ? "İyi geceler" : h < 12 ? "Günaydın" : h < 18 ? "İyi günler" : "İyi akşamlar";
}
const DAYS = ["P", "S", "Ç", "P", "C", "C", "P"];
function weekDots() {
  const now = new Date();
  const monday = new Date(now);
  monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  return DAYS.map((l, i) => {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    const k = today(d);
    const on = store.activeDay(k);
    const isToday = k === today();
    return `<div>${l}<span class="dot ${on ? "on" : isToday ? "today" : ""}">${on ? icon("check") : ""}</span></div>`;
  }).join("");
}
// "Kalıcı öğrenildi" strip: words + phrases + Yapılar patterns + Temeller cards.
function masteryCard() {
  const total = units.reduce((a, u) => a + u.words.length + u.phrases.length, 0)
    + yapilar.parts.reduce((a, p) => a + p.lessons.reduce((b, l) => b + l.patterns.length, 0), 0)
    + temeller.parts.reduce((a, p) => a + p.lessons.reduce((b, l) => b + l.cards.length, 0), 0);
  const m = store.mastered();
  const goal = [10, 25, 50].find((g) => g > m.count) || (Math.floor(m.count / 50) + 1) * 50;
  return `<div class="card">
    <div class="row between"><b>${icon("circle-check")} Kalıcı öğrenildi</b><span class="small muted">${m.week ? `Bu hafta +${m.week}` : "Bu hafta henüz yok"}</span></div>
    <div class="row" style="align-items:baseline;gap:6px;margin-top:6px"><span class="stat-n">${m.count}</span><span class="muted">/ ${total}</span></div>
    <div class="bar" style="height:8px;margin:6px 0"><i style="width:${Math.min(100, (m.count / total) * 100)}%;background:var(--ok)"></i></div>
    <div class="sub">${goal <= total ? `Sonraki hedef ${goal}: ${goal - m.count} kaldı · ` : ""}Öğrendiğin bir şeyi 3+ gün sonra tekrarda bilirsen kalıcı sayılır ve bu sayı hiç düşmez.</div>
  </div>`;
}

function phraseOfDay() {
  // only units the learner can already open, so the phrase is never above their level
  const all = units.filter((u) => store.unitUnlocked(units, u.n)).flatMap((u) => u.phrases);
  const n = Math.floor(Date.now() / 86400000);
  return all[n % all.length];
}

// An interrupted lesson (closed or app killed) resumes at the same step for 7 days.
function resumeOf(u, i) {
  const r = store.state().resume;
  return r && r.uid === u.id && r.i === i && Date.now() - r.t < 7 * 864e5 ? r : null;
}
function resumePct(r) {
  return Math.round((r.idx / r.total) * 100);
}

// iOS home-screen apps can lose speech and the mic after a trip to the home screen, and only a
// fresh start brings them back. During a lesson we reload on return and reopen the lesson at its
// saved step (the step is saved before every render).
let lessonOpen = null;
let hiddenAt = 0;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (navigator.standalone && lessonOpen && hiddenAt && Date.now() - hiddenAt > 1500 && store.state().resume) {
    sessionStorage.setItem("akiciReopen", JSON.stringify(lessonOpen));
    store.save();
    location.reload();
  }
});
function reopenLesson() {
  const raw = sessionStorage.getItem("akiciReopen");
  sessionStorage.removeItem("akiciReopen");
  if (!raw) return;
  const { n, i } = JSON.parse(raw);
  const u = units[n - 1];
  if (u && resumeOf(u, i)) startLesson(u, i);
}

function startLesson(u, i) {
  const resume = resumeOf(u, i);
  const st = store.state();
  lessonOpen = { n: u.n, i };
  L.runSession({
    steps: resume ? null : L.buildLesson(u, i),
    resume,
    persist(snap) {
      st.resume = snap ? { uid: u.id, i, ...snap, t: Date.now() } : null;
      store.save();
    },
    label: `${u.n}.${i + 1}`,
    onExit: () => { lessonOpen = null; refresh(); },
    onFinish(res) {
      lessonOpen = null;
      const added = L.completeLesson(u, i, res);
      return {
        title: i === 3 ? `${u.title} bitti` : "Ders tamam",
        subtitle: i === 3 ? "Artık: " + u.goal.charAt(0).toLocaleLowerCase("tr") + u.goal.slice(1) :`${u.title} · ${LESSONS[i][0]}`,
        newItems: added,
        newLabel: i === 0 ? "yeni kelime" : i === 1 ? "yeni kalıp" : "yeni kart",
        onClose: refresh,
      };
    },
  });
}

// ---------- screens ----------
function todayScreen() {
  const st = store.state();
  const u = currentUnit();
  const li = nextLessonIndex(u);
  const due = store.dueCards().length;
  const min = store.minutesToday();
  const goal = st.profile.goal;
  const d = store.day();
  const spokeToday = st.speak.some((s) => today(new Date(s.t)) === today());
  const p = phraseOfDay();
  const rs = resumeOf(u, li);
  const weak = L.weakCount();
  const nt = nextTemel();
  const freqReady = L.frequentReady();
  const name = st.profile.name ? `, ${esc(st.profile.name)}` : "";
  // Order: what is due, what you got wrong, something new, a basic, then the most useful things again out loud.
  const plan = [
    { done: due === 0, text: due ? `Tekrar · ${due} kart` : "Tekrar · bekleyen kart yok", btn: "Tekrarla başla", go: () => startReview() },
    { done: !!d.weak || weak === 0, text: !weak ? "Zayıf noktalar · bekleyen hata yok" : d.weak ? `Zayıf noktalar · bugün yapıldı, ${weak} hata sonra` : `Zayıf noktalar · ${weak} hata bekliyor`, btn: "Zayıf noktalara geç", go: startWeak },
    store.unitProgress(u.id) === 4
      ? { done: true, text: "Tüm ünite dersleri bitti" }
      : { done: !!d.unit, text: `${rs ? `Yarım ders · %${resumePct(rs)}` : "Yeni ders"} · ${esc(u.title)}: ${LESSONS[li][0]}`, btn: "Derse devam et", go: () => startLesson(u, li) },
    nt
      ? { done: !!d.temel, text: `Temel ders · ${esc(nt.lesson.title)}`, btn: "Temel derse geç", go: () => startTemel(nt.part, nt.lesson) }
      : { done: true, text: "Temeller · hepsi bitti" },
    freqReady
      ? { done: !!d.freq, text: "Günün tekrarı · en sık kullanılan kalıplar, sesli", btn: "Günün tekrarına geç", go: startFrequent }
      : { done: spokeToday, text: "Konuşma · rol yapma veya gölgeleme", btn: "Konuşmaya geç", go: () => show("speak") },
  ];
  const cur = plan.find((x) => !x.done);
  const item = (x) => `<div class="plan-item ${x.done ? "done" : ""}">${icon(x.done ? "circle-check" : x === cur ? "circle-dot" : "circle")}<span>${x.text}</span></div>`;
  screen(`
    <div class="row between">
      <div><div class="sub">${new Date().toLocaleDateString("tr-TR", { weekday: "long", day: "numeric", month: "long" })}</div>
      <div class="title">${greeting()}${name}</div></div>
      <span class="pill warm">${icon("flame")} ${store.streak()} gün</span>
    </div>
    <div class="card"><div class="week">${weekDots()}</div></div>
    <div class="card hero" style="display:flex;flex-direction:column;gap:6px">
      <div class="row between"><span style="opacity:.85;font-size:14px;font-weight:600">Bugünkü plan · ${goal} dk</span><span style="opacity:.85;font-size:14px">${min}/${goal} dk</span></div>
      <div class="bar"><i style="width:${Math.min(100, (min / goal) * 100)}%"></i></div>
      <div style="margin-top:6px">${plan.map(item).join("")}</div>
      <button class="btn white" data-act="go" style="margin-top:6px">${cur ? cur.btn : freqReady ? "Bugün tamam · bir tur daha tekrar" : "Bugün tamam · Dersler"}</button>
    </div>
    <div class="grid2">
      <button class="card tap" data-act="review" style="text-align:left">
        <div style="color:var(--pri)">${icon("refresh")}</div><div class="stat-n">${due}</div><div class="sub">tekrar bekliyor</div></button>
      <button class="card tap" data-act="speakTab" style="text-align:left">
        <div style="color:var(--ok)">${icon("microphone")}</div><div class="stat-n">${store.skills().speak ? "%" + store.skills().speak : "—"}</div><div class="sub">telaffuz</div></button>
    </div>
    ${masteryCard()}
    <button class="card tap row" data-act="pod" style="text-align:left">
      <div class="ic h-amber">${icon("bulb")}</div>
      <div class="grow"><div class="sub">Günün kalıbı</div><div style="font-weight:700">${esc(p.en)}</div><div class="sub">${esc(p.tr)}</div></div>
      ${icon("volume")}
    </button>
  `, {
    go() {
      if (cur) cur.go();
      else if (freqReady) startFrequent();
      else show("units");
    },
    review: () => show("review"),
    speakTab: () => show("speak"),
    pod: () => speak(p.en),
  });
}

// Next Temeller lesson for the daily plan: sounds, A1 basics and transforms take turns; locked ones wait.
function nextTemel() {
  const streams = temeller.parts.map((part) => part.lessons.map((lesson) => ({ part, lesson })));
  const longest = Math.max(...streams.map((s) => s.length));
  for (let k = 0; k < longest; k++) {
    for (const s of streams) {
      const x = s[k];
      if (x && !store.temelDone(x.lesson.id) && store.unitUnlocked(units, x.lesson.unit)) return x;
    }
  }
  return null;
}

function startWeak() {
  const steps = L.buildWeak();
  if (!steps.length) return toast("Bekleyen hata yok");
  L.runSession({
    steps,
    label: "Zayıf noktalar",
    onExit: refresh,
    onFinish() {
      store.markDay("weak");
      const left = L.weakCount();
      return { title: "Zayıf noktalar tamam", subtitle: left ? "Bildiklerin listeden düştü, kalanlar yarın yine gelecek" : "Hata listen temizlendi", newItems: left, newLabel: "kalan hata", onClose: refresh };
    },
  });
}

function startFrequent() {
  const { steps, items } = L.buildFrequent();
  if (!steps.length) return toast("Önce birkaç ders bitir");
  L.runSession({
    steps,
    label: "Günün tekrarı",
    onExit: refresh,
    onFinish() {
      store.markSeen(items);
      store.markDay("freq");
      return { title: "Günün tekrarı tamam", subtitle: "En çok kullanılanlar sesli tekrar edildi", newItems: items.length, newLabel: "kalıp ve kelime", onClose: refresh };
    },
  });
}

function unitsSeg() {
  return `<div class="seg"><button class="${unitsView === "units" ? "on" : ""}" data-act="view" data-v="units">Üniteler</button>
    <button class="${unitsView === "yapi" ? "on" : ""}" data-act="view" data-v="yapi">Yapılar</button>
    <button class="${unitsView === "temel" ? "on" : ""}" data-act="view" data-v="temel">Temeller</button></div>`;
}
const setView = (el) => { play("tap"); unitsView = el.dataset.v; refresh(); };

function unitsScreen() {
  if (unitsView === "yapi") return yapiScreen();
  if (unitsView === "temel") return temelScreen();
  const done = units.reduce((a, u) => a + store.unitProgress(u.id), 0);
  const pct = Math.round((done / (units.length * 4)) * 100);
  const cur = currentUnit();
  screen(`
    <div class="title">Dersler</div>
    ${unitsSeg()}
    <div class="card"><div class="row between small" style="font-weight:700"><span style="color:var(--pri)">Şu an ${cur && cur.n > 10 ? "A2" : "A1"}</span><span class="muted">1–10 A1 · 11–30 A2 · %${pct}</span></div>
      <div class="bar" style="margin-top:8px"><i style="width:${pct}%"></i></div></div>
    ${units.map((u) => {
      const p = store.unitProgress(u.id);
      const open = store.unitUnlocked(units, u.n);
      const isCur = u === cur && p < 4;
      return `<button class="card tap unit row ${open ? "" : "locked"} ${isCur ? "current" : ""}" data-act="unit" data-u="${u.n}" style="text-align:left">
        <div class="ic h-${u.hue}">${icon(u.icon)}</div>
        <div class="grow"><div style="font-weight:700">${u.n} · ${esc(u.title)}</div>
          ${isCur ? `<div class="sub">Sıradaki · ${p}/4 ders</div><div class="bar" style="height:6px;margin-top:6px"><i style="width:${p * 25}%;background:var(--warm)"></i></div>` : `<div class="sub">${open ? (p === 4 ? "Tamamlandı" : `${p}/4 ders · ${esc(u.en)}`) : "Kilitli"}</div>`}</div>
        ${p === 4 ? `<span style="color:var(--ok);font-size:22px">${icon("circle-check")}</span>` : open ? icon("chevron-right") : icon("lock")}
      </button>`;
    }).join("")}
  `, {
    view: setView,
    unit(el) {
      const u = units[+el.dataset.u - 1];
      if (!store.unitUnlocked(units, u.n)) return toast("Önceki üniteyi bitirince açılır");
      unitDetail(u);
    },
  });
}

// ---------- Yapılar (connectors, verb + preposition, phrasal verbs) ----------
function yapiScreen() {
  const all = yapilar.parts.flatMap((p) => p.lessons);
  const done = all.filter((l) => store.yapiDone(l.id)).length;
  screen(`
    <div class="title">Dersler</div>
    ${unitsSeg()}
    <div class="card"><div class="row between small" style="font-weight:700"><span style="color:var(--pri)">Konuşmayı bağlayan yapılar</span><span class="muted">${done}/${all.length} ders</span></div>
      <div class="bar" style="margin-top:8px"><i style="width:${(done / all.length) * 100}%"></i></div>
      <div class="sub" style="margin-top:8px">Her ders 3 yapı, yaklaşık 5 dakika. Bir yapı, ilgili ünite açılınca açılır.</div></div>
    ${yapilar.parts.map((part) => `
      <div class="sec-title row" style="gap:8px"><span class="ic h-${part.hue}" style="width:30px;height:30px;font-size:16px">${icon(part.icon)}</span>${esc(part.title)}
        <span class="sub" style="font-weight:500">· ${esc(part.sub)}</span></div>
      <div class="card" style="padding:4px 14px">
        ${part.lessons.map((l, k) => {
          const d = store.yapiDone(l.id);
          const open = store.unitUnlocked(units, l.unit);
          return `<button class="lesson-row ${open ? "" : "locked"}" data-act="ylesson" data-id="${l.id}" style="width:100%;text-align:left">
            <span class="num ${d ? "done" : ""}">${d ? icon("check") : k + 1}</span>
            <span class="grow"><b style="font-weight:700">${esc(l.title)}</b><br><span class="sub">${open ? (d ? "Tamamlandı · tekrar et" : "3 yapı · kural, tuzak, söyle") : `Ünite ${l.unit} açılınca`}</span></span>
            ${open ? icon("chevron-right") : icon("lock")}</button>`;
        }).join("")}
      </div>`).join("")}
  `, {
    view: setView,
    ylesson(el) {
      const part = yapilar.parts.find((p) => p.lessons.some((l) => l.id === el.dataset.id));
      const lesson = part.lessons.find((l) => l.id === el.dataset.id);
      if (!store.unitUnlocked(units, lesson.unit)) return toast(`Ünite ${lesson.unit} açılınca açılır`);
      startYapi(part, lesson);
    },
  });
}

function startYapi(part, lesson) {
  L.runSession({
    steps: L.buildPatternLesson(part, lesson),
    label: part.title,
    onExit: refresh,
    onFinish(res) {
      const added = L.completePatternLesson(lesson, res);
      return { title: "Yapılar dersi tamam", subtitle: lesson.title, newItems: added, newLabel: "yeni yapı", onClose: refresh };
    },
  });
}

// ---------- Temeller (sounds, A1 basics, sentence transforms) + reminder quizzes ----------
// misses that still point at a question in the data
function missCount() {
  return L.temelQuizPool(temeller.parts).filter((p) => p.miss).length;
}

function temelScreen() {
  const all = temeller.parts.flatMap((p) => p.lessons);
  const done = all.filter((l) => store.temelDone(l.id)).length;
  const miss = missCount();
  screen(`
    <div class="title">Dersler</div>
    ${unitsSeg()}
    <div class="card"><div class="row between small" style="font-weight:700"><span style="color:var(--pri)">Sesler, A1 temelleri, dönüştürme</span><span class="muted">${done}/${all.length} ders</span></div>
      <div class="bar" style="margin-top:8px"><i style="width:${(done / all.length) * 100}%"></i></div>
      <div class="sub" style="margin-top:8px">Her ders kural, bol alıştırma ve sonda bir tekrar turu. Yanlış yaptıkların hatırlanır ve quizlerde yeniden sorulur.</div></div>
    ${done ? `<button class="card tap row" data-act="quiz" style="text-align:left">
      <div class="ic ${miss ? "h-rose" : "h-green"}">${icon(miss ? "bolt" : "target")}</div>
      <div class="grow"><div style="font-weight:700">${miss ? "Hatırlatma quizi" : "Kısa quiz"}</div>
        <div class="sub">${miss ? `Kaçırdığın ${miss} soru önce gelir · 8 soru` : "Bitirdiğin derslerden karışık 8 soru"}</div></div>
      ${icon("chevron-right")}</button>` : ""}
    ${temeller.parts.map((part) => `
      <div class="sec-title row" style="gap:8px"><span class="ic h-${part.hue}" style="width:30px;height:30px;font-size:16px">${icon(part.icon)}</span>${esc(part.title)}
        <span class="sub" style="font-weight:500">· ${esc(part.sub)}</span></div>
      <div class="card" style="padding:4px 14px">
        ${part.lessons.map((l, k) => {
          const d = store.temelDone(l.id);
          const open = store.unitUnlocked(units, l.unit);
          return `<button class="lesson-row ${open ? "" : "locked"}" data-act="tlesson" data-id="${l.id}" style="width:100%;text-align:left">
            <span class="num ${d ? "done" : ""}">${d ? icon("check") : k + 1}</span>
            <span class="grow"><b style="font-weight:700">${esc(l.title)}</b><br><span class="sub">${open ? (d ? "Tamamlandı · tekrar et" : esc(l.sub)) : `Ünite ${l.unit} açılınca`}</span></span>
            ${open ? icon("chevron-right") : icon("lock")}</button>`;
        }).join("")}
      </div>`).join("")}
  `, {
    view: setView,
    quiz: () => startTemelQuiz(),
    tlesson(el) {
      const part = temeller.parts.find((p) => p.lessons.some((l) => l.id === el.dataset.id));
      const lesson = part.lessons.find((l) => l.id === el.dataset.id);
      if (!store.unitUnlocked(units, lesson.unit)) return toast(`Ünite ${lesson.unit} açılınca açılır`);
      startTemel(part, lesson);
    },
  });
}

function startTemel(part, lesson) {
  L.runSession({
    steps: L.buildTemelLesson(part, lesson),
    label: part.title,
    onExit: refresh,
    onFinish(res) {
      const added = L.completeTemelLesson(lesson, res);
      return { title: "Temel ders tamam", subtitle: lesson.title, newItems: added, newLabel: "yeni kart", onClose: refresh };
    },
  });
}

function startTemelQuiz() {
  const steps = L.buildTemelQuiz(temeller.parts);
  if (!steps.length) return toast("Önce bir Temeller dersi bitir");
  L.runSession({
    steps,
    label: "Quiz",
    onExit: refresh,
    onFinish() {
      store.save();
      const left = missCount();
      return { title: "Quiz tamam", subtitle: left ? `${left} soru hâlâ hatırlatma listende` : "Hatırlatma listen boş", newItems: left, newLabel: "kalan hata", onClose: refresh };
    },
  });
}

function unitDetail(u) {
  $("#tabs").classList.add("hidden");
  const next = nextLessonIndex(u);
  screen(`
    <button class="row link" data-act="back">${icon("arrow-left")} Dersler</button>
    <div class="row"><div class="ic h-${u.hue}" style="width:56px;height:56px;border-radius:18px;font-size:28px">${icon(u.icon)}</div>
      <div><div class="sub">Ünite ${u.n} · ${esc(u.en)}</div><div class="title" style="font-size:26px">${esc(u.title)}</div></div></div>
    <div class="hint" style="background:var(--pri-soft);color:var(--pri-ink);border-color:var(--pri-soft-2)">${icon("target")} ${esc(u.goal)}</div>
    <div class="card" style="padding:4px 14px">
      ${LESSONS.map(([name, ic], i) => {
        const d = store.lessonDone(u.id, i);
        const cls = d ? "done" : i === next ? "next" : "";
        return `<button class="lesson-row" data-act="lesson" data-i="${i}" style="width:100%;text-align:left">
          <span class="num ${cls}">${d ? icon("check") : i + 1}</span>
          <span class="grow"><b style="font-weight:700">${name}</b>${resumeOf(u, i) ? ` <span class="pill warm" style="font-size:12px">yarım · %${resumePct(resumeOf(u, i))}</span>` : ""}<br><span class="sub">${[
            `${u.words.length} kelime · dinle, eşleştir, söyle`,
            `${u.phrases.length} kalıp · cümle kur, söyle`,
            esc(u.grammar.title),
            esc(u.dialogue.title) + " · rol yap",
          ][i]}</span></span>${icon(ic)}</button>`;
      }).join("")}
    </div>
    <button class="btn" data-act="start">${store.unitProgress(u.id) === 4 ? "Üniteyi tekrar et" : resumeOf(u, next) ? `${LESSONS[next][0]} dersine devam et` : `${LESSONS[next][0]} dersini başlat`}</button>
  `, {
    back: () => show("units"),
    lesson: (el) => startLesson(u, +el.dataset.i),
    start: () => startLesson(u, next),
  });
}

// ---------- review (flashcards) ----------
function reviewScreen() {
  const due = store.dueCards().length;
  const total = Object.keys(store.state().cards).length;
  const learned = store.learnedCount();
  const weak = L.weakCount();
  screen(`
    <div class="title">Tekrar</div>
    <div class="card hero" style="text-align:center;padding:26px 16px;display:flex;flex-direction:column;gap:8px;align-items:center">
      <div style="font-size:52px;font-weight:700;line-height:1">${due}</div>
      <div style="opacity:.9">${due ? "kart bugün tekrar bekliyor" : "Bugünlük tekrar yok"}</div>
      ${due ? `<button class="btn white" data-act="go" style="margin-top:8px">Tekrara başla</button>` : ""}
    </div>
    <div class="grid2">
      <div class="card"><div class="stat-n">${learned}</div><div class="sub">öğrenilen kart</div></div>
      <div class="card"><div class="stat-n">${total}</div><div class="sub">destede toplam</div></div>
    </div>
    ${weak ? `<button class="card tap row" data-act="weak" style="text-align:left">
      <div class="ic h-rose">${icon("bolt")}</div>
      <div class="grow"><b>Zayıf noktalar</b><div class="sub">${weak} hata bekliyor · en çok yanlış yaptıkların önce</div></div>${icon("chevron-right")}</button>` : ""}
    ${L.frequentReady() ? `<button class="card tap row" data-act="freq" style="text-align:left">
      <div class="ic h-green">${icon("repeat")}</div>
      <div class="grow"><b>Günün tekrarı</b><div class="sub">Bitirdiğin konulardan en sık kullanılan kelime ve kalıplar, sesli</div></div>${icon("chevron-right")}</button>` : ""}
    <div class="card small muted">${icon("info-circle")} Kartlar FSRS ile planlanır: unutmana yakın zamanda yeniden gelir. Dürüstçe puanlarsan en az tekrarla en çok hatırlarsın. Zorlandığın cümleler de otomatik olarak desteye eklenir (${store.hardSentences().length} cümle).</div>
    ${!due && learned ? `<button class="btn ghost" data-act="extra">${icon("sparkles")} Ekstra pratik (10 kart)</button>` : ""}
    ${!total ? `<div class="card" style="text-align:center"><b>Kartların ilk dersle gelecek</b><div class="sub">Kelimeler ve Kalıplar dersleri bitince kelimeler buraya eklenir.</div></div>` : ""}
  `, {
    go: () => startReview(),
    extra: () => startReview(true),
    weak: startWeak,
    freq: startFrequent,
  });
}

function startReview(extra = false) {
  let list = extra
    ? pick(Object.entries(store.state().cards).filter(([, c]) => c.state !== 0), 10)
    : store.dueCards().sort((a, b) => new Date(a[1].due) - new Date(b[1].due)).slice(0, 40);
  if (!list.length) return toast("Tekrar edilecek kart yok");
  $("#tabs").classList.add("hidden");
  const root = document.createElement("div");
  root.className = "session";
  document.body.appendChild(root);
  let i = 0, again = 0, good = 0;
  const started = Date.now();

  function close() {
    store.endTick();
    root.remove();
  }

  function card() {
    store.tick();
    if (i >= list.length) {
      close();
      store.day().reviews++;
      store.save();
      celebrateReview();
      return;
    }
    const [id, c] = list[i];
    const reverse = c.reps >= 2 && Math.random() < 0.5;
    const ex = c.kind === "word" ? corpus.examples[c.en]?.[0] : null;
    const ipa = c.kind === "word" ? corpus.ipa[c.en] : null;
    const u = units[c.unit - 1];
    const front = reverse
      ? `<div class="sub" style="font-weight:600">İngilizcesi ne?</div><div class="word" style="font-size:${c.tr.length > 18 ? 26 : 36}px">${esc(c.tr)}</div>`
      : `<div class="word" style="font-size:${c.en.length > 18 ? 26 : 38}px">${esc(c.en)}</div>${ipa ? `<div class="muted">${esc(ipa)}</div>` : ""}`;
    root.innerHTML = `
      <div class="session-top"><button class="x" data-act="exit" aria-label="Kapat">${icon("x")}</button>
        <div class="bar"><i style="width:${(i / list.length) * 100}%"></i></div><span class="muted small">${i + 1}/${list.length}</span></div>
      <div class="session-body">
        <div class="fc-wrap"><div class="fc" id="fc">
          ${c.kind === "pattern" ? `<span class="pill h-violet">${icon("route")} Yapı · ${esc(c.label)}</span>` : c.kind === "temel" ? `<span class="pill h-sky">${icon("book")} Temel · ${esc(c.label)}</span>` : u ? `<span class="pill h-${u.hue}">${icon(u.icon)} ${esc(u.title)}</span>` : ""}
          ${front}
          <div id="back" class="hidden" style="display:flex;flex-direction:column;gap:8px;align-items:center;width:100%">
            <div class="divider"></div>
            ${reverse ? `<div class="word" style="font-size:28px">${esc(c.en)}</div>${ipa ? `<div class="muted">${esc(ipa)}</div>` : ""}` : `<div style="font-size:20px;font-weight:700;color:var(--pri)">${esc(c.tr)}</div>`}
            ${ex ? `<div style="font-weight:600">${esc(ex.en)}</div><div class="tr">${esc(ex.tr)}</div>` : ""}
          </div>
          <button class="round soft" data-act="say" style="margin-top:6px" aria-label="Dinle">${icon("volume")}</button>
        </div></div>
      </div>
      <div class="session-foot" id="foot"><button class="btn" data-act="flip">Cevabı göster</button></div>`;
    if (!reverse) speak(c.en);
    bind(root, {
      exit() { close(); show("review"); },
      say: () => speak(c.en),
      flip() {
        play("tap");
        root.querySelector("#back").classList.remove("hidden");
        if (reverse) speak(c.en);
        const pv = preview(c);
        root.querySelector("#foot").innerHTML = `<div class="rate">
          <button class="r1" data-act="rate" data-r="${Rating.Again}">Unuttum<small>${pv[Rating.Again]}</small></button>
          <button class="r2" data-act="rate" data-r="${Rating.Hard}">Zor<small>${pv[Rating.Hard]}</small></button>
          <button class="r3" data-act="rate" data-r="${Rating.Good}">İyi<small>${pv[Rating.Good]}</small></button>
          <button class="r4" data-act="rate" data-r="${Rating.Easy}">Kolay<small>${pv[Rating.Easy]}</small></button></div>`;
      },
      rate(el) {
        const r = +el.dataset.r;
        if (r === Rating.Again) { again++; store.answer(false, { en: c.en, kind: reverse ? "Tekrar kartı (Türkçeden)" : "Tekrar kartı" }); play("wrong"); }
        else { good++; store.answer(true, {}); play("correct"); }
        const next = store.markMastered(c, grade(c, r), r >= Rating.Good);
        store.setCard(id, next);
        if (next.mastered && !c.mastered) toast("Kalıcı öğrenildi: " + (c.label || c.en));
        store.save();
        i++;
        card();
      },
    });
  }

  function celebrateReview() {
    const el = document.createElement("div");
    el.className = "session celebrate";
    const acc = Math.round((good / Math.max(1, good + again)) * 100);
    el.innerHTML = `<div class="session-body" style="align-items:center;justify-content:center;text-align:center;gap:16px">
      <div class="trophy">${icon("refresh")}</div>
      <div style="font-size:30px;font-weight:700">Tekrar tamam</div>
      <div style="opacity:.9">${again ? `${again} kart kısa süre sonra yeniden gelecek` : "Hepsini hatırladın"}</div>
      <div class="grid2" style="grid-template-columns:repeat(3,1fr);width:100%;gap:8px">
        <div class="cstat"><b>${list.length}</b><span>kart</span></div>
        <div class="cstat"><b>%${acc}</b><span>hatırlama</span></div>
        <div class="cstat"><b>${Math.max(1, Math.round((Date.now() - started) / 60000))} dk</b><span>süre</span></div>
      </div></div>
      <div class="session-foot"><button class="btn white" id="ok">Devam</button></div>`;
    document.body.appendChild(el);
    play("done");
    el.querySelector("#ok").onclick = () => { el.remove(); show("today"); };
  }

  card();
}

// ---------- speaking hub ----------
function speakScreen() {
  const open = units.filter((u) => store.unitUnlocked(units, u.n));
  const doneUnits = units.filter((u) => store.unitProgress(u.id) >= 2).length;
  const band = doneUnits < 8 ? "1" : doneUnits < 18 ? "2" : "3";
  const deepU = [...open].reverse().find((u) => store.unitProgress(u.id) > 0) || open[0];
  const hard = store.hardSentences();
  screen(`
    <div class="title">Konuş</div>
    <div class="sub">${canRecognize ? "Mikrofonla konuş, kelime kelime geri bildirim al. Kelimeye dokununca okunuşu çıkar." : "Bu tarayıcıda ses tanıma yok: kaydedip doğrusuyla karşılaştırırsın."}</div>
    <button class="card tap row" data-act="ai" style="text-align:left">
      <div class="ic h-pink">${icon("sparkles")}</div>
      <div class="grow"><b>Yapay zeka ile konuş</b><div class="sub">${AI.hasKey() ? "Öğretmene sor, sohbet, rol oyunu, düzeltme" : "Kurulum gerekli · ücretsiz Gemini anahtarı"}</div></div>${icon("chevron-right")}</button>
    <button class="card tap row" data-act="deep" style="text-align:left">
      <div class="ic h-violet">${icon("repeat")}</div>
      <div class="grow"><b>Derin pratik</b><div class="sub">Dinle, gölgele, metinsiz yaz, Türkçeden söyle · ${esc(deepU.dialogue.title)}</div></div>${icon("chevron-right")}</button>
    <button class="card tap row" data-act="dictate" style="text-align:left">
      <div class="ic h-amber">${icon("writing")}</div>
      <div class="grow"><b>Dikte</b><div class="sub">Duyduğun cümleyi yaz · 8 cümle</div></div>${icon("chevron-right")}</button>
    ${hard.length ? `<button class="card tap row" data-act="hard" style="text-align:left">
      <div class="ic h-orange">${icon("star")}</div>
      <div class="grow"><b>Zor cümlelerim</b><div class="sub">${hard.length} cümle · yaz ve söyle</div></div>${icon("chevron-right")}</button>` : ""}
    <button class="card tap row" data-act="shadow" style="text-align:left">
      <div class="ic h-indigo">${icon("ear")}</div>
      <div class="grow"><b>Gölgeleme</b><div class="sub">Dinle, aynı ritimle tekrar et · 8 cümle</div></div>${icon("chevron-right")}</button>
    <button class="card tap row" data-act="listen" style="text-align:left">
      <div class="ic h-teal">${icon("headphones")}</div>
      <div class="grow"><b>Gerçek cümleler</b><div class="sub">Seviyene uygun Tatoeba cümleleri · Seviye&nbsp;${band}</div></div>${icon("chevron-right")}</button>
    <div class="sec-title">Rol yapma</div>
    ${open.map((u) => `<button class="card tap row" data-act="role" data-u="${u.n}" style="text-align:left">
      <div class="ic h-${u.hue}">${icon(u.icon)}</div>
      <div class="grow"><b>${esc(u.dialogue.title)}</b><div class="sub">Ünite ${u.n} · ${esc(u.title)}</div></div>${icon("player-play")}</button>`).join("")}
  `, {
    ai: () => (AI.hasKey()
      ? AI.openChat({ units, open, cur: currentUnit() || open[open.length - 1], onClose: refresh })
      : settingsScreen("ai")),
    deep: () => L.runSession({ steps: L.buildDeep(deepU), label: "Derin pratik", onExit: refresh,
      onFinish: () => ({ title: "Derin pratik tamam", subtitle: "Dinlediğini artık söyleyebiliyorsun", newItems: 4, newLabel: "cümle", onClose: refresh }) }),
    dictate: () => L.runSession({ steps: L.buildDictation(open), label: "Dikte", onExit: refresh,
      onFinish: () => ({ title: "Dikte tamam", subtitle: "Kulak ve yazım birlikte gelişiyor", newItems: 8, newLabel: "cümle", onClose: refresh }) }),
    hard: () => L.runSession({ steps: L.buildHard(hard), label: "Zor cümleler", onExit: refresh,
      onFinish: () => ({ title: "Zor cümleler tamam", subtitle: "Tekrar sekmesinde de karşına çıkacaklar", newItems: Math.min(6, hard.length), newLabel: "cümle", onClose: refresh }) }),
    shadow: () => L.runSession({ steps: L.buildShadow(open), label: "Gölgeleme", onExit: refresh,
      onFinish: (r) => ({ title: "Gölgeleme tamam", subtitle: "Ritim ve tonlama gelişiyor", newItems: 8, newLabel: "cümle", onClose: refresh }) }),
    listen: () => L.runSession({ steps: L.buildListening(band, Math.max(1, doneUnits)), label: "Dinleme", onExit: refresh,
      onFinish: (r) => ({ title: "Dinleme tamam", subtitle: "Gerçek İngilizceye kulağın alışıyor", newItems: 8, newLabel: "cümle", onClose: refresh }) }),
    role(el) {
      const u = units[+el.dataset.u - 1];
      L.runSession({ steps: [{ type: "roleplay", unit: u.n, d: u.dialogue }], label: "Rol", onExit: refresh,
        onFinish: () => ({ title: "Rol tamam", subtitle: u.dialogue.title, newItems: u.dialogue.lines.filter((l) => l.s === "B").length, newLabel: "replik", onClose: refresh }) });
    },
  });
}

// ---------- progress ----------
function progressScreen() {
  const days = store.lastDays(7);
  const max = Math.max(...days.map((d) => d.sec), 60);
  const weekMin = Math.round(days.reduce((a, d) => a + d.sec, 0) / 60);
  const sk = store.skills();
  const bar = (label, v, color) => `<div class="row between small"><span>${label}</span><b>${v ? "%" + v : "—"}</b></div>
    <div class="bar" style="height:7px;margin:5px 0 10px"><i style="width:${v}%;background:${color}"></i></div>`;
  screen(`
    <div class="row between"><div class="title">İlerleme</div><button class="round soft" data-act="settings" aria-label="Ayarlar">${icon("settings")}</button></div>
    <div class="grid2">
      <div class="card"><div class="stat-n">${store.learnedCount()}</div><div class="sub">öğrenilen kart</div></div>
      <div class="card"><div class="stat-n">${weekMin >= 60 ? (weekMin / 60).toFixed(1) + " sa" : weekMin + " dk"}</div><div class="sub">bu hafta</div></div>
      <div class="card"><div class="stat-n">${store.streak()}</div><div class="sub">gün seri</div></div>
      <div class="card"><div class="stat-n">${units.reduce((a, u) => a + store.unitProgress(u.id), 0)}/${units.length * 4}</div><div class="sub">ders</div></div>
    </div>
    ${masteryCard()}
    <div class="card"><b>Son 7 gün (dakika)</b>
      <div class="chart" style="margin-top:12px">${days.map((d, k) => `<i class="${k === 6 ? "today" : ""}" style="height:${Math.max(4, (d.sec / max) * 100)}%"></i>`).join("")}</div>
      <div class="chart-l">${days.map((d) => `<span>${DAYS[(d.d.getDay() + 6) % 7]}</span>`).join("")}</div></div>
    <div class="card"><b>Beceriler</b><div style="margin-top:10px">
      ${bar("Dinleme", sk.listen, "#0EA5E9")}${bar("Konuşma", sk.speak, "var(--ok)")}${bar("Kelime hatırlama", sk.vocab, "var(--pri)")}</div></div>
    <div class="card" style="padding:0">
      <button class="list-btn" data-act="report">${icon("copy")}<span class="grow">Rapor kopyala</span><span class="sub">Claude'a yapıştır</span></button>
      <button class="list-btn" data-act="backup">${icon("download")}<span class="grow">Yedekle</span><span class="sub">WhatsApp, Dosyalar…</span></button>
      <button class="list-btn" data-act="restore">${icon("upload")}<span class="grow">Geri yükle</span><span class="sub">Yedek dosyasından</span></button>
    </div>
    <input type="file" id="file" accept="application/json,.json" class="hidden">
    <div class="sub" style="text-align:center">Akıcı ${APP_VERSION} · Veriler yalnızca bu telefonda</div>
  `, {
    settings: settingsScreen,
    async report() {
      const text = store.report(units);
      try {
        await navigator.clipboard.writeText(text);
        toast("Rapor kopyalandı");
      } catch {
        prompt("Raporu kopyala:", text);
      }
    },
    async backup() {
      const blob = store.backupBlob();
      const name = `akici-yedek-${today()}.json`;
      const file = new File([blob], name, { type: "application/json" });
      if (navigator.canShare?.({ files: [file] })) {
        try { await navigator.share({ files: [file], title: "Akıcı yedek" }); return; } catch (e) { if (e.name === "AbortError") return; }
      }
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      toast("Yedek indirildi");
    },
    restore() {
      const inp = $("#file");
      inp.onchange = async () => {
        const f = inp.files[0];
        if (!f) return;
        if (!confirm("Bu yedek şu anki ilerlemenin yerine geçecek. Devam edilsin mi?")) return;
        try {
          store.restore(await f.text());
          toast("Yedek geri yüklendi");
          show("today");
        } catch {
          toast("Bu dosya bir Akıcı yedeği değil");
        }
      };
      inp.click();
    },
  });
}

// from = "ai": opened from the Speak tab to set up the AI key; back returns there
function settingsScreen(from) {
  if (typeof from !== "string") from = "";
  $("#tabs").classList.add("hidden");
  const st = store.state();
  const voices = englishVoices();
  const seg = (key, opts, cur) => `<div class="seg">${opts.map(([v, l]) => `<button class="${String(cur) === String(v) ? "on" : ""}" data-act="set" data-k="${key}" data-v="${v}">${l}</button>`).join("")}</div>`;
  screen(`
    <button class="row link" data-act="back">${icon("arrow-left")} ${from === "ai" ? "Konuş" : "İlerleme"}</button>
    <div class="title">Ayarlar</div>
    <div class="card" style="display:flex;flex-direction:column;gap:10px"><b>Adın</b>
      <input class="input" id="name" value="${esc(st.profile.name)}" placeholder="Selamlamada görünür" maxlength="20"></div>
    <div class="card" style="display:flex;flex-direction:column;gap:10px"><b>Tema</b>${seg("theme", [["dark", "Koyu"], ["light", "Açık"], ["auto", "Telefona göre"]], st.settings.theme)}</div>
    <div class="card" style="display:flex;flex-direction:column;gap:10px"><b>Günlük hedef</b>${seg("goal", [[15, "15 dk"], [30, "30 dk"], [45, "45 dk"], [60, "60 dk"]], st.profile.goal)}</div>
    <div class="card" style="display:flex;flex-direction:column;gap:10px"><b>Türkçe çeviri</b>${seg("trMode", [["auto", "Seviyeye göre"], ["always", "Hep"], ["tap", "Dokununca"]], st.settings.trMode)}</div>
    <div class="card" style="display:flex;flex-direction:column;gap:10px"><b>Hatırlama hedefi</b>${seg("retention", [[0.85, "%85"], [0.9, "%90"], [0.95, "%95"]], st.settings.retention)}
      <div class="sub">Yüksek hedef: kartlar daha sık gelir, daha sağlam hatırlarsın. Düşük hedef: daha az tekrar.</div></div>
    <div class="card" style="display:flex;flex-direction:column;gap:10px"><b>Konuşma hızı</b>${seg("rate", [[0.85, "Yavaş"], [1, "Normal"], [1.15, "Hızlı"]], st.settings.rate)}</div>
    <div class="card" style="display:flex;flex-direction:column;gap:10px"><b>Ses</b>
      <select class="input" id="voice"><option value="">Otomatik (en iyi Amerikan sesi)</option>
        ${voices.map((v) => `<option value="${esc(v.voiceURI)}" ${v.voiceURI === st.settings.voice ? "selected" : ""}>${esc(v.name)} · ${esc(v.lang)}</option>`).join("")}</select>
      <button class="btn sm ghost" data-act="test">${icon("volume")} Sesi dene</button>
      <div class="sub">Daha doğal ses için iPhone: Ayarlar › Erişilebilirlik › Seslendirilen İçerik › Sesler › English'ten "Geliştirilmiş" veya "Premium" bir ses indir.</div></div>
    <div class="card" id="ai" style="display:flex;flex-direction:column;gap:10px"><div class="row between"><b>Yapay zeka (Gemini)</b>${AI.hasKey() ? `<span class="small" style="color:var(--ok);font-weight:600">${icon("circle-check")} Bağlı</span>` : ""}</div>
      ${AI.hasKey() ? `<div class="sub">Konuş sekmesinde "Yapay zeka ile konuş" açık.</div>
        <div class="row" style="gap:10px"><button class="btn sm ghost" data-act="aitest">Test et</button><button class="btn sm ghost" data-act="aidel" style="color:var(--bad)">Anahtarı sil</button></div>`
      : `<div class="sub">1. Google AI Studio'da (aistudio.google.com/apikey) Google hesabınla giriş yap.<br>2. "Create API key" ile ücretsiz anahtar oluştur ve kopyala.<br>3. Buraya yapıştır, "Kaydet ve test et"e dokun.</div>
        <input class="input" id="aikey" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="API anahtarı">
        <button class="btn sm" data-act="aisave">Kaydet ve test et</button>`}
      <div class="sub">Anahtar yalnızca bu telefonda saklanır; yedeğe ve rapora girmez. Ücretsiz katmanda Google konuşmaları model geliştirmek için kullanabilir, kişisel bilgi yazma.</div></div>
    <div class="card row between"><b>Ses efektleri</b><button class="switch ${st.settings.sfx ? "on" : ""}" data-act="sfx" aria-label="Ses efektleri"></button></div>
    <div class="card" style="padding:0">
      <button class="list-btn" data-act="placement">${icon("target")}<span class="grow">Seviye testini tekrar yap</span></button>
      <button class="list-btn" data-act="wipe" style="color:var(--bad)">${icon("trash")}<span class="grow">Tüm ilerlemeyi sil</span></button>
    </div>
    <div class="sub">Lisanslar: örnek cümleler Tatoeba (CC-BY 2.0 FR), sıklık listesi FrequencyWords/OpenSubtitles (CC-BY-SA 4.0), telaffuz CMUdict, tekrar algoritması ts-fsrs (MIT), ikonlar Tabler (MIT), sesler Kenney (CC0).</div>
  `, {
    back() { saveName(); show(from === "ai" ? "speak" : "progress"); },
    async aisave(el) {
      const k = $("#aikey").value.trim();
      if (!k) return toast("Önce anahtarı yapıştır");
      AI.setKey(k);
      el.disabled = true;
      el.textContent = "Deneniyor…";
      try {
        await AI.testKey();
        toast("Bağlandı. Konuş sekmesinden başlayabilirsin");
      } catch (e) {
        if (e.message === AI.KEY_ERROR) AI.clearKey(); // keep a valid key when only the network or quota failed
        toast(e.message);
      }
      saveName();
      settingsScreen(from);
    },
    async aitest(el) {
      el.disabled = true;
      el.textContent = "Deneniyor…";
      try { await AI.testKey(); toast("Çalışıyor"); } catch (e) { toast(e.message); }
      el.disabled = false;
      el.textContent = "Test et";
    },
    aidel() {
      if (!confirm("Yapay zeka anahtarı bu telefondan silinsin mi?")) return;
      AI.clearKey();
      saveName();
      settingsScreen(from);
    },
    set(el) {
      const k = el.dataset.k, v = el.dataset.v;
      if (k === "goal") st.profile.goal = +v;
      else if (k === "rate") st.settings.rate = +v;
      else if (k === "retention") { st.settings.retention = +v; setRetention(+v); }
      else if (k === "theme") { st.settings.theme = v; window.applyTheme(v); }
      else st.settings[k] = v;
      store.save();
      saveName();
      settingsScreen(from);
    },
    test: () => speak("Hi! I'm your English voice. Nice to meet you."),
    sfx() { st.settings.sfx = !st.settings.sfx; store.save(); saveName(); settingsScreen(from); },
    placement: () => runPlacement(() => show("units")),
    wipe() {
      if (confirm("Tüm ilerleme, kartlar ve istatistikler silinecek. Bu geri alınamaz. Önce yedek almanı öneririm. Silinsin mi?")) {
        store.reset();
        location.reload();
      }
    },
  });
  $("#voice").onchange = (e) => { st.settings.voice = e.target.value; store.save(); };
  if (from === "ai") $("#ai").scrollIntoView({ block: "center" });
  function saveName() {
    const n = $("#name");
    if (n) { st.profile.name = n.value.trim(); store.save(); }
  }
}

// ---------- onboarding ----------
function onboarding() {
  $("#tabs").classList.add("hidden");
  const st = store.state();
  let step = 0;
  const dots = (n) => `<div class="row" style="gap:5px">${[0, 1, 2].map((i) => `<div class="bar grow" style="height:6px"><i style="width:${i <= n ? 100 : 0}%"></i></div>`).join("")}</div>`;
  function render() {
    if (step === 0) {
      screen(`
        <div style="display:flex;flex-direction:column;align-items:center;text-align:center;gap:14px;margin-top:8vh">
          <img src="icons/icon-192.png" alt="" width="104" height="104" style="border-radius:26px;box-shadow:0 6px 0 var(--pri-edge)">
          <div class="title" style="font-size:34px">Akıcı</div>
          <div class="sub" style="font-size:17px;max-width:300px">Sıfırdan İngilizce anla ve konuş. Günde 30 dakika, kendi hızında.</div>
        </div>
        <div class="card" style="display:flex;flex-direction:column;gap:12px;margin-top:20px">
          ${[["microphone", "Her derste konuşma ve telaffuz puanı"], ["cards", "Unutmadan önce akıllı tekrar"], ["lock", "Verilerin sadece bu telefonda"]].map(([i, t]) => `<div class="row">${icon(i)}<span>${t}</span></div>`).join("")}
        </div>
        <input class="input" id="name" placeholder="Adın (isteğe bağlı)" maxlength="20" value="${esc(st.profile.name)}">
        <button class="btn" data-act="next">Başlayalım</button>`, {
        next() { st.profile.name = $("#name").value.trim(); step = 1; render(); },
      });
    } else if (step === 1) {
      const opt = (v, ic, hue, t, s) => `<button class="opt ${st.profile.goal === v ? "sel" : ""}" data-act="goal" data-v="${v}">
        <span class="ic h-${hue}" style="width:36px;height:36px">${icon(ic)}</span><span class="grow"><b>${t}</b><br><span class="sub">${s}</span></span></button>`;
      screen(`${dots(1)}<div class="sub">2 / 3</div>
        <div class="title" style="font-size:26px">Günde ne kadar çalışmak istersin?</div>
        ${opt(15, "coffee", "sky", "15 dk", "Hafif")}
        ${opt(30, "target", "indigo", "30 dk", "Önerilen · 30 ünite ≈ 4 ay")}
        ${opt(45, "flame", "orange", "45+ dk", "Yoğun")}
        <div class="sub" style="text-align:center">İstediğin zaman değiştirebilirsin</div>
        <button class="btn" data-act="next">Devam</button>`, {
        goal(el) { st.profile.goal = +el.dataset.v; render(); },
        next() { step = 2; render(); },
      });
    } else {
      screen(`${dots(2)}<div class="sub">3 / 3</div>
        <div class="title" style="font-size:26px">Nereden başlayalım?</div>
        <button class="opt" data-act="zero"><span class="ic h-green" style="width:36px;height:36px">${icon("rocket")}</span>
          <span class="grow"><b>Sıfırdan başla</b><br><span class="sub">Ünite 1 · Merhaba</span></span></button>
        <button class="opt" data-act="test"><span class="ic h-indigo" style="width:36px;height:36px">${icon("headphones")}</span>
          <span class="grow"><b>Seviye testi</b><br><span class="sub">12 dinleme sorusu · yaklaşık 3 dk</span></span></button>
        <div class="hint">${icon("volume")} Sesi açık tut. ${canRecognize ? "" : "Bu tarayıcıda ses tanıma yok; konuşma alıştırmalarında kayıt yöntemi kullanılır."}</div>`, {
        zero() { finishOnboarding(); },
        test() { speak("Let's start."); runPlacement(finishOnboarding); },
      });
    }
  }
  render();
}

function finishOnboarding() {
  const st = store.state();
  st.profile.onboarded = true;
  store.save();
  show("today");
}

function runPlacement(after) {
  L.runSession({
    steps: L.buildPlacement(),
    label: "Seviye testi",
    onExit: after,
    onFinish(res) {
      let placed = 1;
      for (const n of Object.keys(res.placement).map(Number).sort((a, b) => a - b)) {
        if (res.placement[n]) placed = n + 1;
        else break;
      }
      placed = Math.min(units.length, placed);
      store.state().profile.placedUnit = placed;
      store.save();
      return {
        // Turkish ablative suffix follows the spoken number: 3'ten, 6'dan, 10'dan, 20'den
        title: `Ünite ${placed}'${placed % 10 ? ["", "den", "den", "ten", "ten", "ten", "dan", "den", "den", "dan"][placed % 10] : placed === 20 ? "den" : "dan"} başlıyorsun`,
        subtitle: placed > 1 ? "Önceki üniteler açık, istersen göz atabilirsin" : "Temelden sağlam gideceğiz",
        newItems: Object.values(res.placement).filter(Boolean).length,
        newLabel: "doğru ünite",
        onClose: after,
      };
    },
  });
}

// ---------- updates ----------
function registerSW() {
  if (!("serviceWorker" in navigator) || location.protocol === "file:") return;
  // local development: no offline cache unless ?sw is in the URL
  if (location.hostname === "localhost" && !location.search.includes("sw")) return;
  navigator.serviceWorker.register("sw.js").then((reg) => {
    const offer = (w) => {
      if (!w || !navigator.serviceWorker.controller) return;
      const b = document.createElement("div");
      b.className = "banner";
      b.innerHTML = `${icon("sparkles")}<span class="grow">Yeni sürüm hazır</span><button>Yenile</button>`;
      b.querySelector("button").onclick = () => w.postMessage("skip-waiting");
      document.body.appendChild(b);
    };
    offer(reg.waiting);
    reg.addEventListener("updatefound", () => {
      const w = reg.installing;
      w?.addEventListener("statechange", () => w.state === "installed" && offer(w));
    });
    setInterval(() => reg.update(), 60 * 60 * 1000);
  });
  let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!reloaded) { reloaded = true; location.reload(); }
  });
}

document.addEventListener("visibilitychange", () => document.hidden && store.endTick());
boot();
