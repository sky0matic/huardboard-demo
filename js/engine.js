// Loads the model and data, and answers the page: corrections of the completed words,
// suggest-only hints, completions and next-word suggestions. Port of frca.playground.

import { LETTERS, matchCase, cmpStr } from "./util.js";
import { SequenceMatcher } from "./difflib.js";
import { Tokenizer } from "./tokenizer.js";
import { Lexicon } from "./lexicon.js";
import { Scorer, BOS } from "./scorer.js";
import { Corrector, splitSentences, UNIT_G } from "./corrector.js";

const PARTIAL = new RegExp(`[${LETTERS}'-]+$`, "u");
const WORDLIKE = new RegExp(`^[${LETTERS}'-]*[${LETTERS}][${LETTERS}'-]*$`, "u");  // at least one letter
const SENTENCE_START = /(^|[.!?…]\s+)$/u;
const capitalize = (w) => w.charAt(0).toUpperCase() + w.slice(1);

async function fetchText(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  let body = r.body;
  if (url.endsWith(".gz")) body = body.pipeThrough(new DecompressionStream("gzip"));
  return new Response(body).text();
}

const lines = (t) => t.split("\n").filter(Boolean);

/** The model bytes, from the browser's Cache Storage when this version was seen before. */
async function fetchModel(url, sha, onProgress) {
  const key = `${new URL(url, location.href).href}?v=${sha}`;
  const cache = self.caches ? await caches.open("huardboard-model").catch(() => null) : null;  // https only
  const hit = cache && await cache.match(key);
  if (hit) { onProgress(1, 1); return new Uint8Array(await hit.arrayBuffer()); }
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  const total = +r.headers.get("Content-Length") || 47e6;
  const reader = r.body.getReader();
  const chunks = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress(loaded, total);
  }
  const buf = new Uint8Array(loaded);
  let o = 0;
  for (const c of chunks) { buf.set(c, o); o += c.length; }
  if (cache) {
    for (const old of await cache.keys()) await cache.delete(old);  // keep one model version
    await cache.put(key, new Response(buf)).catch(() => {});
  }
  return buf;
}

export async function loadData(base) {
  const [meta, tok, lexicon, freq, words, nounDict, nounGender] = await Promise.all([
    fetchText(`${base}/meta.json`).then(JSON.parse),
    fetchText(`${base}/tokenizer.json`).then(JSON.parse),
    fetchText(`${base}/lexicon.json`).then(JSON.parse),
    fetchText(`${base}/freq.tsv.gz`),
    fetchText(`${base}/words.txt.gz`),
    fetchText(`${base}/noun_dict.tsv.gz`),
    fetchText(`${base}/noun_gender_corpus.tsv.gz`),
  ]);
  const lex = new Lexicon({
    freq: lines(freq).map((l) => { const i = l.indexOf("\t"); return [l.slice(0, i), +l.slice(i + 1)]; }),
    words: lines(words),
    nounDict: lines(nounDict).map((l) => l.split("\t")),
    nounGender: lines(nounGender).map((l) => { const [w, a, b] = l.split("\t"); return [w, +a, +b]; }),
    lexicon,
  });
  return { meta, tokenizer: new Tokenizer(tok), lex };
}

export function diffSegments(before, after) {
  const a = before.match(/\S+|\s+/gu) || [], b = after.match(/\S+|\s+/gu) || [];
  const out = [];
  for (const [op, i1, i2, j1, j2] of new SequenceMatcher(a, b).getOpcodes()) {
    if (op === "equal") out.push({ text: b.slice(j1, j2).join("") });
    else if (j2 > j1) out.push({ text: b.slice(j1, j2).join(""), from: a.slice(i1, i2).join("") });
  }
  return out;
}

class Suggester {
  constructor(scorer, lex) {
    this.scorer = scorer;
    this.lex = lex;
    this.words = [...lex.freq].filter(([w, n]) => n >= 20 && WORDLIKE.test(w)).map(([w]) => w).sort(cmpStr);
    const sp = scorer.sp;
    this.wordStart = [];
    this.continuation = new Uint8Array(sp.size);
    for (let i = 0; i < sp.size; i++) {
      const [p, , type] = sp.pieces[i];
      if (type !== 1) continue;
      if (p.startsWith("▁") && p.length > 1 && WORDLIKE.test(p.slice(1))) this.wordStart.push(i);
      else if (!p.startsWith("▁") && WORDLIKE.test(p)) this.continuation[i] = 1;
    }
  }

  context(left, room) {
    const ids = this.scorer.sp.encode(left.trimEnd());
    return [BOS, ...ids.slice(Math.max(0, ids.length - room))];
  }

  /** Completions of the word being typed: one model pass, ranked by the first piece. */
  async complete(left, prefix, k = 3) {
    const lo = prefix.toLowerCase();
    let a = 0, b = this.words.length;
    while (a < b) { const m = (a + b) >> 1; if (this.words[m] < lo) a = m + 1; else b = m; }
    const cands = [];
    for (let i = a; i < this.words.length && this.words[i].startsWith(lo) && cands.length < 400; i++) cands.push(this.words[i]);
    const top = cands.sort((x, y) => this.lex.f(y) - this.lex.f(x)).slice(0, 40);
    if (!top.length) return [];
    const [lp] = await this.scorer.nextLogp([this.context(left, 60)]);
    // log p of the word's first piece (▁mang…), plus a little frequency to break near-ties
    const score = (w) => lp[this.scorer.sp.encode(w)[0]] + 0.15 * Math.log(this.lex.f(w) + 1);
    const ranked = top.map((w) => [score(w), w]).sort((x, y) => y[0] - x[0]).map((x) => x[1]);
    return ranked.slice(0, k).map((w) => matchCase(prefix, w));
  }

  async nextWords(left, k = 3, beam = 8, maxPieces = 3) {
    const ctx = this.context(left, 60);
    const [lp] = await this.scorer.nextLogp([ctx]);
    const top = this.wordStart.map((i) => [lp[i], i]).sort((x, y) => y[0] - x[0]).slice(0, beam);
    const seqs = top.map(([, i]) => [i]), score = top.map(([s]) => s), done = top.map(() => false);
    for (let step = 0; step < maxPieces - 1; step++) {
      const active = seqs.map((_, j) => j).filter((j) => !done[j]);
      if (!active.length) break;
      const outs = await this.scorer.nextLogp(active.map((j) => [...ctx, ...seqs[j]]));
      active.forEach((j, row) => {
        const o = outs[row];
        let t = 0;
        for (let i = 1; i < o.length; i++) if (o[i] > o[t]) t = i;
        if (this.continuation[t]) { seqs[j].push(t); score[j] += o[t]; } else done[j] = true;
      });
    }
    const words = [], seen = new Set();
    seqs.map((s, j) => [score[j], s]).sort((x, y) => y[0] - x[0]).forEach(([, s]) => {
      const w = this.scorer.sp.decode(s).trim();
      const one = w.length === 1 && !"aàyô".includes(w.toLowerCase());  // a stray letter (c of c'est)
      if (w && !one && !seen.has(w.toLowerCase())) { seen.add(w.toLowerCase()); words.push(w); }
    });
    return words.slice(0, k);
  }
}

export class Engine {
  constructor(ort, session, data) {
    this.lex = data.lex;
    this.meta = data.meta;
    this.scorer = new Scorer(ort, session, data.tokenizer, data.meta);
    this.suggester = new Suggester(this.scorer, this.lex);
    this.cache = new Map();
    this.queue = Promise.resolve();
  }

  /** onProgress(loaded, total) for the model download (45 MB, cached after the first visit). */
  static async create(ort, base, onProgress = () => {}, onStage = () => {}) {
    onStage("Chargement des dictionnaires…");
    const data = await loadData(base);
    const model = await fetchModel(`${base}/model.int8.onnx`, data.meta.sha256, onProgress);
    onStage("Préparation du modèle…");
    const session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
    return new Engine(ort, session, data);
  }

  async correctSentence(sent, settings, locked) {
    const key = JSON.stringify([sent, settings.margin, locked, settings.gender, settings.style, settings.quebec]);
    if (this.cache.has(key)) return this.cache.get(key);
    const c = await new Corrector(this.scorer, this.lex, {
      margin: settings.margin, writerGender: settings.gender || null, inclusiveStyle: settings.style,
      quebecMode: settings.quebec,
    }).correct(sent, locked);
    this.cache.set(key, c);
    if (this.cache.size > 2000) this.cache.delete(this.cache.keys().next().value);
    return c;
  }

  /** One request at a time: the model is single-threaded. */
  handle(text, settings, locks = []) {
    const run = this.queue.then(() => this._handle(text, settings, locks));
    this.queue = run.catch(() => {});
    return run;
  }

  async _handle(text, settings, locks) {
    const t0 = performance.now();
    const runs0 = this.scorer.runs;
    const m = text.match(PARTIAL);
    const done = m ? text.slice(0, m.index) : text, partial = m ? m[0] : "";
    const wanted = new Set(locks.map((x) => `${x.i}\u0000${x.w}`));
    const spans = [...done.matchAll(UNIT_G)].map((u, k) => [k, u]).filter(([k, u]) => wanted.has(`${k}\u0000${u[0]}`))
      .map(([, u]) => [u.index, u.index + u[0].length]);
    const corrected = [];
    let edits = [], hints = [], pos = 0;
    for (const sent of splitSentences(done)) {
      const i = done.indexOf(sent, pos);
      if (i < 0) continue;
      corrected.push(done.slice(pos, i));
      const local = spans.filter(([a, b]) => a >= i && b <= i + sent.length).map(([a, b]) => [a - i, b - i]);
      const c = await this.correctSentence(sent, settings, local);
      corrected.push(c.text);
      edits = edits.concat(c.edits);
      hints = hints.concat(c.suggestions);
      pos = i + sent.length;
    }
    corrected.push(done.slice(pos));
    const fixedDone = corrected.join("");
    let suggestions;
    if (partial) suggestions = await this.suggester.complete(fixedDone, partial);
    else {
      suggestions = fixedDone.trim() ? await this.suggester.nextWords(fixedDone) : ["Je", "Bonjour", "Salut"];
      if (SENTENCE_START.test(fixedDone)) suggestions = suggestions.map(capitalize);
    }
    return {
      corrected: fixedDone + partial,
      segments: diffSegments(done, fixedDone).concat([{ text: partial }]),
      edits, hints, suggestions,
      ms: Math.round(performance.now() - t0),
      passes: this.scorer.runs - runs0,
    };
  }
}
