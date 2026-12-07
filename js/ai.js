// AI conversation partner: Gemini with the learner's own free API key.
// Calls go straight from the phone to Google (no server). The key lives in its own
// localStorage entry, so it never ends up in backups, reports or progress resets.
import { esc, icon, toast, bind } from "./ui.js";
import * as store from "./store.js";
import { speak, stopSpeaking, listen, canRecognize, play } from "./speech.js";
import { saveHard, wordsHtml, showWordPop } from "./lesson.js";

const KEY = "akici-ai";
const API = "https://generativelanguage.googleapis.com/v1beta/models/";
// tried in order; the first that answers is remembered. "-latest" aliases follow Google's newest models.
// Flash-Lite first: answers in about a second, while Flash is often overloaded (503 or no answer).
const MODELS = ["gemini-flash-lite-latest", "gemini-flash-latest", "gemini-3.5-flash-lite", "gemini-3.8-flash"];
const TIMEOUT_MS = 15000; // an overloaded model can hang; give up and try the next one
const MAX_TURNS = 12; // history sent per request, keeps the free quota

const cfg = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
const saveCfg = (c) => localStorage.setItem(KEY, JSON.stringify(c));
export const hasKey = () => !!cfg().key;
export function setKey(key) { saveCfg({ ...cfg(), key: key.trim(), model: 0, plain: false }); }
export function clearKey() { localStorage.removeItem(KEY); }

const SCHEMA = {
  type: "object",
  properties: {
    reply: { type: "string" },
    reply_tr: { type: "string" },
    correction: { type: "string" },
    correction_tr: { type: "string" },
    explanation_tr: { type: "string" },
    done: { type: "boolean" },
    feedback_tr: { type: "string" },
    answer_tr: { type: "string" },
    examples: { type: "array", items: { type: "object", properties: { en: { type: "string" }, tr: { type: "string" } }, required: ["en", "tr"] } },
    practice_tr: { type: "string" },
  },
  required: ["reply", "reply_tr", "correction", "correction_tr", "explanation_tr", "done", "feedback_tr", "answer_tr", "examples", "practice_tr"],
};

class AiError extends Error {}
export const KEY_ERROR = "Anahtar geçersiz. Ayarlar › Yapay zeka'dan kontrol et.";
const MSG = {
  key: KEY_ERROR,
  quota: "Bugünkü ücretsiz sınır doldu. Yarın tekrar dene.",
  net: "İnternet bağlantısı yok.",
  busy: "Google'ın sunucuları şu an yoğun. Biraz sonra tekrar dene.",
  other: "Yapay zeka şu an cevap vermedi. Biraz sonra tekrar dene.",
};

// One request. Falls back through MODELS on "model not found" / quota, and to a plain
// JSON request if the structured-output or thinking options are rejected.
async function ask(system, history) {
  const c = cfg();
  if (!c.key) throw new AiError(MSG.key);
  let lastErr = MSG.other;
  const turns = history.slice(-MAX_TURNS);
  while (turns.length > 1 && turns[0].role !== "user") turns.shift(); // a request must open with a user turn
  for (let m = c.model || 0; m < MODELS.length; m++) {
    for (const plain of c.plain ? [true] : [false, true]) {
      const gen = { responseMimeType: "application/json" };
      if (!plain) { gen.responseJsonSchema = SCHEMA; gen.thinkingConfig = { thinkingLevel: "LOW" }; }
      let res;
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
      try {
        res = await fetch(API + MODELS[m] + ":generateContent", {
          method: "POST",
          signal: ctl.signal,
          headers: { "Content-Type": "application/json", "x-goog-api-key": c.key },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: system }] },
            contents: turns.map((h) => ({ role: h.role, parts: [{ text: h.text }] })),
            generationConfig: gen,
          }),
        });
      } catch (e) {
        clearTimeout(timer);
        if (e.name === "AbortError") { lastErr = MSG.busy; break; } // too slow: next model
        throw new AiError(MSG.net);
      }
      clearTimeout(timer);
      if (res.ok) {
        const j = await res.json();
        const text = (j.candidates?.[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || "").join("");
        const out = parseJson(text);
        if (!out?.reply && !out?.answer_tr) { lastErr = MSG.other; break; }
        if (m !== c.model || plain !== !!c.plain) saveCfg({ ...cfg(), model: m, plain });
        return out;
      }
      const body = await res.text();
      if (res.status === 400 && /API_KEY_INVALID|API key not valid/i.test(body)) throw new AiError(MSG.key);
      if (res.status === 401 || res.status === 403) throw new AiError(MSG.key);
      if (res.status === 429) { lastErr = MSG.quota; break; }      // try a lighter model with its own quota
      if (res.status === 404) { lastErr = MSG.other; break; }      // model not available: next one
      if (res.status >= 500) { lastErr = MSG.busy; break; }        // overloaded: next one
      if (res.status === 400 && !plain) continue;                  // option rejected: retry plain
      lastErr = MSG.other;
      break;
    }
  }
  throw new AiError(lastErr);
}

function parseJson(text) {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/, "");
  try { return JSON.parse(t); } catch {}
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  try { return a >= 0 ? JSON.parse(t.slice(a, b + 1)) : null; } catch { return null; }
}

export async function testKey() {
  await ask("Reply with JSON only.", [{ role: "user", text: 'Say "OK" as reply. Use empty strings for the other text fields, an empty examples array and false for done.' }]);
}

// ---------- prompt ----------
// What the app knows about the learner's weak spots (no name or personal data).
function learnerProfile(units, cur) {
  const S = store.state();
  const mistakes = Object.entries(S.mistakes).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => `${k} (${v}x)`);
  const forgotten = Object.values(S.cards).filter((c) => c.lapses > 0).sort((a, b) => b.lapses - a.lapses).slice(0, 10).map((c) => c.en);
  const lowSpeak = S.speak.filter((s) => s.score < 70).slice(-6).map((s) => `${s.en} (${s.score}%)`);
  const finished = units.filter((u) => store.unitProgress(u.id) === 4).map((u) => u.n);
  const grammar = units.filter((u) => u.n <= cur.n).map((u) => `${u.n}: ${u.grammar.title}`).join("; ");
  return `Learner data from the app:
- Finished units: ${finished.join(", ") || "none yet"}. Grammar topics so far: ${grammar}.
- Most frequent wrong answers: ${mistakes.join(", ") || "none yet"}.
- Words/sentences they keep forgetting: ${forgotten.join(", ") || "none yet"}.
- Sentences with weak pronunciation: ${lowSpeak.join(", ") || "none yet"}.`;
}

function systemPrompt(mode, units, cur) {
  const level = cur.n > 10 ? "A2" : "A1";
  const studied = units.filter((u) => u.n <= cur.n);
  const words = studied.flatMap((u) => u.words.map((w) => w.en)).slice(-160).join(", ");
  const d = cur.dialogue;
  if (mode === "tutor") return `You are a patient English teacher inside a phone app for a Turkish adult learning English from zero. Learner level: CEFR ${level}; current unit ${cur.n} "${cur.en}".
${learnerProfile(units, cur)}

The learner asks you anything about English, usually in Turkish: grammar, word meanings, differences between words, "how do I say ...", why a sentence is wrong, or what they should study. Topics are not limited to the units.
- answer_tr: answer in Turkish, clear and short (at most about 120 words), at the learner's level. Explain any grammar term you use. Put key English words in **double asterisks**. Use line breaks between points.
- examples: 2-3 simple English example sentences with natural Turkish translations (empty array if not useful).
- practice_tr: when it helps, one Turkish sentence for the learner to translate into English (only the sentence itself, no instruction words, and not one of your examples); otherwise empty.
- No asterisks or other formatting in examples, correction or practice_tr.
- When the learner's message is their answer to your practice sentence, check it: if wrong, fill correction, correction_tr and explanation_tr; if right, say so briefly in answer_tr. You may give a new practice_tr.
- explanation_tr must name the exact mistake the learner made (for example a missing "am", a wrong verb form) and the rule, in one or two short Turkish sentences.
- If they ask what they are weak at or what to study, use the learner data above and suggest 2-3 concrete things.
- reply and reply_tr: leave empty unless the learner writes to you in English to chat; then reply in simple English.
- If the learner shares personal data, do not repeat it. done is false, feedback_tr is empty.
- Output only JSON with the keys: reply, reply_tr, correction, correction_tr, explanation_tr, done, feedback_tr, answer_tr, examples, practice_tr.`;
  const modeText = {
    free: `Chat casually about the learner's day, life and the current unit topic ("${cur.en}"). Ask about one thing at a time.`,
    role: `Role-play this scene from the current unit: "${cur.en}" (${d.title}). You play the other person, never the learner. The scene starts like: "${d.lines[0].en}". Open the scene with your first line. Keep it realistic and simple. After about 8 learner messages, close the scene politely, set done to true and write feedback_tr: 2-3 short Turkish sentences on what went well and one thing to practise.`,
    fix: `The learner sends sentences to check. Do not chat or ask questions. In reply, say in very simple English whether the sentence is correct and give one more natural example sentence. If the sentence is correct, leave correction empty.`,
  }[mode];
  return `You are a friendly English conversation partner inside a phone app for a Turkish adult who is learning English from zero.
Learner level: CEFR ${level}. Units studied: 1-${cur.n}. Current unit: ${cur.n} "${cur.en}", goal: ${cur.goal} Grammar focus: ${cur.grammar.title}.
Words the learner knows (prefer these): ${words}.

Mode: ${modeText}

Rules:
- reply: simple, natural English. 1-3 short sentences, each under 15 words. ${mode === "fix" ? "" : "End with one easy question so the learner can answer (unless done)."}
- reply_tr: a natural Turkish translation of reply.
- If the learner's last message has a grammar, word-choice or spelling mistake, put the whole corrected sentence in correction, its Turkish in correction_tr, and in explanation_tr one short Turkish sentence naming the exact mistake and the rule. Ignore capital letters, punctuation and small speech-recognition errors. If there is no real mistake, use empty strings.
- If the learner asks a question about English (in Turkish or English), answer it first in Turkish in answer_tr (short, with key English words in **double asterisks**) and add 1-2 examples, then continue the conversation in reply. Otherwise answer_tr is empty and examples is an empty array.
- If the learner writes a Turkish sentence that is not a question, put the English way to say it in correction (with correction_tr and explanation_tr), then reply normally.
- If the learner shares personal data (full name, address, phone, children's details), do not repeat it.
- done is false and feedback_tr is empty unless the role-play is finished. practice_tr is always empty.
- Output only JSON with the keys: reply, reply_tr, correction, correction_tr, explanation_tr, done, feedback_tr, answer_tr, examples, practice_tr.`;
}

// ---------- chat screen ----------
export function openChat({ units, open, cur, onClose }) {
  const root = document.createElement("div");
  root.className = "session";
  document.body.appendChild(root);
  document.getElementById("tabs").classList.add("hidden");
  let alive = true;
  const close = () => { alive = false; stopSpeaking(); store.endTick(); root.remove(); onClose?.(); };

  picker();

  function picker() {
    const roleUnits = [...open].reverse();
    root.innerHTML = `
      <div class="session-top"><button class="x" data-act="exit" aria-label="Kapat">${icon("x")}</button><span class="muted small">Yapay zeka ile konuş</span></div>
      <div class="session-body">
        <div class="q-title">Ne yapalım?</div>
        <button class="card tap row" data-act="mode" data-m="tutor" style="text-align:left">
          <div class="ic h-violet">${icon("bulb")}</div>
          <div class="grow"><b>Öğretmene sor</b><div class="sub">Türkçe sor: dilbilgisi, kelime, "nasıl denir", eksiklerin</div></div>${icon("chevron-right")}</button>
        <button class="card tap row" data-act="mode" data-m="free" style="text-align:left">
          <div class="ic h-indigo">${icon("message-circle")}</div>
          <div class="grow"><b>Serbest sohbet</b><div class="sub">Gününü, ünitenin konusunu konuşun · Ünite ${cur.n}</div></div>${icon("chevron-right")}</button>
        <div class="card" style="display:flex;flex-direction:column;gap:10px">
          <div class="row"><div class="ic h-orange">${icon("users")}</div>
            <div class="grow"><b>Rol oyunu</b><div class="sub">Bot sahnedeki diğer kişi olur · ~8 tur</div></div></div>
          <select class="input" id="ru">${roleUnits.map((u) => `<option value="${u.n}" ${u.n === cur.n ? "selected" : ""}>${u.n} · ${esc(u.dialogue.title)} (${esc(u.title)})</option>`).join("")}</select>
          <button class="btn" data-act="mode" data-m="role">${icon("player-play")} Başla</button></div>
        <button class="card tap row" data-act="mode" data-m="fix" style="text-align:left">
          <div class="ic h-teal">${icon("check")}</div>
          <div class="grow"><b>Düzelt ve açıkla</b><div class="sub">Cümleni yaz ya da söyle, doğrusunu göstersin</div></div>${icon("chevron-right")}</button>
        <div class="sub">Ücretsiz katmanda Google konuşmaları model geliştirmek için kullanabilir. Ad, adres, çocuk bilgisi gibi kişisel bilgiler yazma.</div>
      </div>`;
    bind(root, {
      exit: close,
      mode(el) {
        const m = el.dataset.m;
        const u = m === "role" ? units[+root.querySelector("#ru").value - 1] : cur;
        chat(m, u);
      },
    });
  }

  function chat(mode, u) {
    const title = { tutor: "Öğretmene sor", free: "Serbest sohbet", role: `Rol · ${u.dialogue.title}`, fix: "Düzelt ve açıkla" }[mode];
    const tutor = mode === "tutor";
    const placeholder = tutor ? "Türkçe sor…" : canRecognize ? "Konuş ya da yaz…" : "İngilizce yaz…";
    root.innerHTML = `
      <div class="session-top"><button class="x" data-act="exit" aria-label="Kapat">${icon("x")}</button>
        <span class="grow muted small" style="font-weight:600">${esc(title)}</span>
        <button class="link" data-act="end">Bitir</button></div>
      <div class="session-body" id="body"><div class="chat" id="chat"></div></div>
      <div class="session-foot">
        <div class="ai-bar">
          ${canRecognize ? `<button class="ai-mic" id="mic" aria-label="Konuş">${icon("microphone")}</button>` : ""}
          <textarea class="input" id="msg" rows="1" placeholder="${placeholder}" enterkeyhint="send"></textarea>
          <button class="ai-send" id="send" aria-label="Gönder">${icon("arrow-right")}</button>
        </div>
      </div>`;
    const body = root.querySelector("#body");
    const list = root.querySelector("#chat");
    const msg = root.querySelector("#msg");
    const sendBtn = root.querySelector("#send");
    const mic = root.querySelector("#mic");
    const system = systemPrompt(mode, units, u);
    const history = [];
    const stats = { sent: 0, fixes: 0, cards: 0 };
    let busy = false, finished = false;

    const scroll = () => body.scrollTo({ top: body.scrollHeight, behavior: "smooth" });
    const add = (html, cls) => {
      const el = document.createElement("div");
      el.className = cls;
      el.innerHTML = html;
      list.appendChild(el);
      scroll();
      return el;
    };
    const botBubble = (r) => add(`
      <b style="font-weight:600">${wordsHtml(r.reply)}</b>
      ${r.reply_tr ? `<div class="tr tap" data-act="reveal">${esc(r.reply_tr)}</div>` : ""}
      <div class="row" style="gap:14px;margin-top:6px">
        <button class="link small" data-act="say" data-text="${esc(r.reply)}">${icon("volume")} Dinle</button>
        <button class="link small" data-act="say" data-slow="1" data-text="${esc(r.reply)}">${icon("volume-2")} Yavaş</button></div>`, "bubble a");
    const rich = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/\n/g, "<br>");
    const fixBox = (r) => add(`
      <div class="row" style="gap:8px;align-items:flex-start">${icon("bulb")}<div class="grow">
        <div>Şöyle daha doğru: <b>${esc(r.correction)}</b></div>
        ${r.explanation_tr ? `<div style="margin-top:4px">${rich(r.explanation_tr)}</div>` : ""}
        <button class="link small" style="margin-top:6px" data-act="say" data-text="${esc(r.correction)}">${icon("volume")} Dinle</button>
      </div></div>`, "hint ai-fix");
    // Turkish teacher answer: escaped text, **bold**, line breaks; examples can go to the hard-sentence deck
    const answerBubble = (r) => add(`
      <div class="ai-ans-text">${rich(r.answer_tr)}</div>
      ${(r.examples || []).filter((x) => x?.en).map((x) => `<div class="ai-ex">
        <button class="ai-ex-say" data-act="say" data-text="${esc(x.en)}" aria-label="Dinle">${icon("volume")}</button>
        <div class="grow"><b style="font-weight:600">${wordsHtml(x.en)}</b><div class="tr">${esc(x.tr || "")}</div></div>
        <button class="ai-ex-star" data-act="star" data-en="${esc(x.en)}" data-tr="${esc(x.tr || "")}" aria-label="Zor cümlelere ekle">${icon("star")}</button></div>`).join("")}
      ${r.practice_tr ? `<div class="ai-practice">${icon("writing")} <span>Alıştırma · İngilizcesini yaz ya da söyle:<br><b>${esc(r.practice_tr)}</b></span></div>` : ""}`, "bubble a ai-ans");

    async function turn(text) {
      if (busy || finished || !alive) return;
      busy = true;
      sendBtn.disabled = true;
      store.tick();
      let mine = null;
      if (text != null) {
        mine = add(esc(text), "bubble b");
        history.push({ role: "user", text });
        stats.sent++;
      } else history.push({ role: "user", text: "(Start the conversation now.)" });
      const typing = add(`<span class="dots"><i></i><i></i><i></i></span>`, "bubble a");
      try {
        const r = await ask(system, history);
        if (!alive) return;
        // ** bold markers belong only in the Turkish explanations; elsewhere they would be shown and read aloud
        const plain = (s) => (typeof s === "string" ? s.replace(/\*\*/g, "") : "");
        for (const k of ["reply", "reply_tr", "correction", "correction_tr", "practice_tr"]) r[k] = plain(r[k]);
        r.examples = (Array.isArray(r.examples) ? r.examples : []).map((x) => ({ en: plain(x?.en), tr: plain(x?.tr) }));
        typing.remove();
        if (r.correction && text != null) {
          stats.fixes++;
          fixBox(r);
          if (saveHard(r.correction, r.correction_tr || r.explanation_tr || "", u.n)) stats.cards++;
        }
        if (r.answer_tr) answerBubble(r);
        if (r.reply) botBubble(r);
        // the model sees its own earlier answers, including a practice sentence it asked for
        history.push({ role: "model", text: [r.answer_tr, r.practice_tr && `Practice (translate): ${r.practice_tr}`, r.reply].filter(Boolean).join("\n") });
        play("tap");
        if (r.reply) speak(r.reply);
        if (r.done) end(r.feedback_tr);
      } catch (e) {
        typing.remove();
        history.pop();
        if (text != null) { stats.sent--; mine.remove(); msg.value = text; grow(); }
        add(`${icon("alert-circle")} ${esc(e instanceof AiError ? e.message : MSG.other)}`, "score low");
      } finally {
        busy = false;
        sendBtn.disabled = false;
      }
    }

    function end(feedback) {
      if (finished) return;
      finished = true;
      root.querySelector(".session-foot").innerHTML = `<button class="btn" data-act="exit">Bitir</button>`;
      add(`<b>${icon("trophy")} Sohbet bitti</b>
        <div style="margin-top:6px">${stats.sent} mesaj · ${stats.fixes} düzeltme · ${stats.cards} yeni tekrar kartı</div>
        ${feedback ? `<div style="margin-top:8px">${esc(feedback)}</div>` : ""}`, "score good");
      play("done");
      store.endTick();
    }

    function send() {
      const t = msg.value.trim();
      if (!t || busy) return;
      root.querySelector(".ai-chips")?.remove();
      msg.value = "";
      grow();
      turn(t);
    }
    function grow() { msg.style.height = "auto"; msg.style.height = Math.min(120, msg.scrollHeight) + "px"; }
    msg.oninput = grow;
    msg.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } };
    sendBtn.onclick = send;
    if (mic) mic.onclick = async () => {
      if (busy || finished) return;
      mic.classList.add("live");
      try {
        // tutor questions are usually spoken in Turkish; practice answers can be typed
        const alts = await listen({ onPartial: (t) => { msg.value = t; grow(); }, lang: tutor ? "tr-TR" : "en-US", maxMs: tutor ? 12000 : 8000 });
        if (alts.length) { msg.value = alts[0].trim(); send(); }
        else toast("Ses duyulamadı, tekrar dene");
      } catch (e) {
        toast(String(e.message).includes("not-allowed") ? "Mikrofon izni gerekli: Ayarlar > Safari > Mikrofon" : "Ses tanınamadı, tekrar dene");
      } finally {
        mic.classList.remove("live");
      }
    };

    root.onclick = (e) => {
      const el = e.target.closest("[data-act]");
      if (!el || !root.contains(el)) return;
      const a = el.dataset.act;
      if (a === "exit") close();
      else if (a === "end") (stats.sent ? end("") : close());
      else if (a === "say") speak(el.dataset.text, { slow: !!el.dataset.slow });
      else if (a === "word") showWordPop(el);
      else if (a === "reveal") el.classList.remove("tap");
      else if (a === "star") {
        if (saveHard(el.dataset.en, el.dataset.tr, u.n)) { stats.cards++; toast("Zor cümlelere eklendi"); }
        el.classList.add("on");
      } else if (a === "chip") {
        msg.value = el.dataset.q;
        if (el.dataset.fill) { grow(); msg.focus(); msg.setSelectionRange(msg.value.length, msg.value.length); }
        else send();
      }
    };

    if (tutor) {
      add(`<div class="ai-ans-text">Merhaba! İngilizcede takıldığın her şeyi <b>Türkçe</b> sorabilirsin: dilbilgisi, kelime farkları, "bunu nasıl derim", bir cümlenin neden yanlış olduğu… Hatalarını da biliyorum; neye çalışman gerektiğini sorabilirsin.</div>`, "bubble a ai-ans");
      add(`<button class="chip" data-act="chip" data-q="Zayıf noktalarım ne? Neye çalışmalıyım?">Zayıf noktalarım ne?</button>
        <button class="chip" data-act="chip" data-q="Ünite ${u.n} dilbilgisini (${esc(u.grammar.title)}) bana basitçe anlat.">Bu ünitenin dilbilgisini anlat</button>
        <button class="chip" data-act="chip" data-fill="1" data-q="Bana şu konuyu baştan anlat: ">Bir konuyu baştan anlat</button>`, "ai-chips");
    } else if (mode === "fix") {
      add(`<b style="font-weight:600">Write or say a sentence. I'll check it.</b><div class="tr">Bir cümle yaz ya da söyle, kontrol edeyim.</div>`, "bubble a");
    } else turn(null);
  }
}
