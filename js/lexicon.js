// Port of frca.correct.Lexicon and the phonetic key. Built from the files of data/
// (frca web): the same inputs as the Python corrector.

import { LETTERS, stripAccents, pySplit } from "./util.js";

// Simplified French sound-alike key, to catch spelling by ear (l'étobus → l'autobus).
const PHON_RULES = [
  [/[œæ]/gu, "e"], [/eaux?|aux?|au|ô/gu, "o"], [/ph/gu, "f"], [/sch|ch/gu, "S"],
  [/gu(?=[eéèêëiîïy])/gu, "g"], [/g(?=[eéèêëiîïy])/gu, "j"], [/ge(?=[aoâôu])/gu, "j"],
  [/qu|ck|q/gu, "k"], [/c(?=[eéèêëiîïy])/gu, "s"], [/ç/gu, "s"], [/c/gu, "k"],
  [/(?<=[aeiouyéèêàâîôû])s(?=[aeiouyéèêàâîôû])/gu, "z"],
  [/(er|ez|et|ais|ait|aient)$/gu, "e"], [/ai|ei|è|ê|ë|é/gu, "e"],
  [/(ain|ein|in|im|un|um|yn)(?![aeiouyéèênm])/gu, "I"], [/(an|am|en|em)(?![aeiouyéèênm])/gu, "A"],
  [/(on|om)(?![aeiouyéèênm])/gu, "O"], [/y|î|ï/gu, "i"], [/[ûùü]/gu, "u"], [/[àâä]/gu, "a"],
  [/h/gu, ""], [/(.)\1+/gu, "$1"], [/(?<=..)[stdxzp]$/gu, ""], [/(?<=..)e$/gu, ""],
];

export function phon(w) {
  w = w.toLowerCase();
  for (const [rx, rep] of PHON_RULES) w = w.replace(rx, rep);
  return w;
}

export function firstConsonant(key) {
  const m = key.match(/[^aeiouAIO]/u);
  return m ? m[0] : "";
}

export function deletes(k) {
  const chars = [...k], out = new Set();
  for (let i = 0; i < chars.length; i++) out.add(chars.slice(0, i).join("") + chars.slice(i + 1).join(""));
  return out;
}

const LETTERS_ONLY = new RegExp(`^[${LETTERS}]+$`, "u");
const DIGIT = /\p{Nd}/u;

export class Lexicon {
  /**
   * @param d.freq  [[word, count], ...] in the Python dict order
   * @param d.words Lexique 3 forms; d.nounDict [[w, m|f|mf]]; d.nounGender [[w, m, f]]
   * @param d.lexicon {confusions, gender, auxiliary, quebec_standard, quebecisms, inclusive}
   */
  constructor(d) {
    this.freq = new Map(d.freq);
    this.byBare = new Map();
    for (const w of this.freq.keys()) {
      const k = stripAccents(w);
      if (!this.byBare.has(k)) this.byBare.set(k, []);
      this.byBare.get(k).push(w);
    }
    const conf = d.lexicon.confusions;
    this.families = new Map();
    for (const fam of conf.families) for (const f of fam) if (!this.families.has(f.toLowerCase())) this.families.set(f.toLowerCase(), [...fam]);
    this.endings = conf.endings.map((g) => [...g].sort((a, b) => b.length - a.length));
    const g = d.lexicon.gender;
    this.genderSwap = new Map();
    for (const [a, b] of g.swap) {
      if (!this.genderSwap.has(a)) this.genderSwap.set(a, b);
      if (!this.genderSwap.has(b)) this.genderSwap.set(b, a);
    }
    this.genderElide = new Map(Object.entries(g.elide));
    this.genderSuggestOnly = new Set(g.suggest_only);
    this.genderBothOk = new Set(g.both_ok);
    this.nounDict = new Map(d.nounDict);
    this.words = new Set(d.words);
    this.nounGender = new Map(d.nounGender.map(([w, a, b]) => [w, [a, b]]));
    const a = d.lexicon.auxiliary;
    this.auxMap = new Map(Object.entries(a.avoir_to_etre));
    this.auxBetween = new Set(a.between);
    this.auxSuggestOnly = new Set(a.suggest_only);
    this.ppForms = new Map();
    for (const base of [...a.autocorrect, ...a.suggest_only]) {
      const forms = [base, base + "e", base + "s", base + "es"];
      for (const f of forms) this.ppForms.set(f, forms);
    }
    this.ppBase = new Map([...this.ppForms].map(([f, forms]) => [f, forms[0]]));
    this.auxPronominal = new Map(Object.entries(a.pronominal));
    const qc = d.lexicon.quebecisms;
    this.inclusiveWords = new Set(d.lexicon.inclusive);
    this.quebecWords = new Set(qc.filter((w) => !w.includes(" ")));
    this.quebecPhrases = qc.filter((w) => w.includes(" ")).sort();
    const qs = d.lexicon.quebec_standard;
    this.qcFix = new Map(Object.entries(qs.fix));
    this.qcSuggest = new Map(Object.entries(qs.suggest));
    this.qcAfterPossessive = new Set(qs.after_possessive);
    this.qcForms = [...new Set([...this.qcFix.keys(), ...this.qcSuggest.keys()])]
      .sort((x, y) => y.length - x.length || (x < y ? -1 : x > y ? 1 : 0));
    this._phon = null;  // built on first use (sounds_like)
  }

  _buildPhon() {
    this._phon = new Map();
    this._phonDel = new Map();
    for (const [w, n] of this.freq) {
      if (n >= 100 && w.length >= 3 && LETTERS_ONLY.test(w)) {
        const k = phon(w);
        if (!this._phon.has(k)) this._phon.set(k, []);
        this._phon.get(k).push(w);
      }
    }
    for (const k of this._phon.keys()) {
      for (const d of deletes(k)) {
        if (!this._phonDel.has(d)) this._phonDel.set(d, new Set());
        this._phonDel.get(d).add(k);
      }
    }
  }

  soundsLike(w) {
    if (!this._phon) this._buildPhon();
    const k = phon(w);
    const keys = new Set([k, ...(this._phonDel.get(k) || [])]);
    for (const d of deletes(k)) {
      keys.add(d);
      for (const x of this._phonDel.get(d) || []) keys.add(x);
    }
    const out = [];
    for (const key of keys) for (const x of this._phon.get(key) || []) out.push(x);
    return out;
  }

  f(w) { return this.freq.get(w.toLowerCase()) || 0; }

  fPhrase(s) {
    if (!s.trim()) return 0;
    return Math.min(...pySplit(s).map((x) => this.f(x)));
  }

  isNonword(w) {
    if (!this.words.size || DIGIT.test(w)) return false;
    w = w.toLowerCase();
    if (this.words.has(w) || this.words.has(w.replaceAll("œ", "oe").replaceAll("æ", "ae")) || this.quebecWords.has(w)
        || this.inclusiveWords.has(w) || this.qcFix.has(w) || this.qcSuggest.has(w)) return false;
    if (w.includes("-")) return w.split("-").filter(Boolean).some((p) => this.isNonword(p));
    return true;
  }
}
