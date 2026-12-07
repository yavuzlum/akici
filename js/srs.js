// Spaced repetition on top of ts-fsrs (FSRS v6, MIT).
import { fsrs, createEmptyCard, Rating, State, generatorParameters } from "./vendor/ts-fsrs.mjs";

let f = make(0.9);
function make(r) {
  return fsrs(generatorParameters({ request_retention: r, maximum_interval: 365, enable_fuzz: true }));
}
// Target recall (0.85 fewer reviews … 0.95 more reviews, stronger memory).
export function setRetention(r) {
  f = make(r || 0.9);
}
export { Rating };

const DATES = ["due", "last_review"];

export function newCard() {
  return createEmptyCard(new Date());
}

export function revive(c) {
  const out = { ...c };
  for (const k of DATES) if (out[k]) out[k] = new Date(out[k]);
  return out;
}

export function isDue(c, now = new Date()) {
  return new Date(c.due) <= now;
}

export function isNew(c) {
  return c.state === State.New;
}

// Preview the next interval for each rating, as short Turkish labels.
export function preview(c, now = new Date()) {
  const p = f.repeat(revive(c), now);
  const out = {};
  for (const r of [Rating.Again, Rating.Hard, Rating.Good, Rating.Easy]) out[r] = label(p[r].card.due - now);
  return out;
}

export function grade(c, rating, now = new Date()) {
  return f.next(revive(c), now, rating).card;
}

// Probability of recall now (0..1), for the "kelime" skill.
export function recall(c, now = new Date()) {
  if (isNew(c)) return 0;
  return f.get_retrievability(revive(c), now, false);
}

function label(ms) {
  const m = Math.max(1, Math.round(ms / 60000));
  if (m < 60) return `${m} dk`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} sa`;
  const d = Math.round(h / 24);
  if (d < 31) return `${d} gün`;
  const mo = Math.round(d / 30);
  return mo < 12 ? `${mo} ay` : `${Math.round(mo / 12)} yıl`;
}
