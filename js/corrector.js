// Port of frca.correct: candidate corrections from rules and lexicons, ranked by the
// language model. A word changes only when the best candidate beats the typed text by
// `margin` nats (log-probability), which keeps false corrections rare.
// Keep in step with keyboard-data/src/frca/correct.py: tests/ compare both on fixed cases.

import { LETTERS, pyRe, isUpperChar, strIsUpper, matchCase, stripAccents, pySplit, cmpStr } from "./util.js";
import { phon, firstConsonant } from "./lexicon.js";
import { SequenceMatcher } from "./difflib.js";

const L = LETTERS;
const UNIT_G = new RegExp(`[${L}]+(?:['-][${L}]+)*`, "gu");
const EDIT_CHARS = [..."abcdefghijklmnopqrstuvwxyzàâçéèêëîïôûùüœ'"];
const AUX_SG_1_2 = new Set(["ai", "as", "j'ai", "n'ai", "n'as", "avais", "j'avais", "n'avais", "aurai", "j'aurai", "auras",
  "aurais", "j'aurais", "n'aurais", "aie", "aies", "j'aie"]);
const AUX_PL_1_2 = new Set(["avons", "avez", "n'avons", "n'avez", "avions", "aviez", "aurons", "aurez", "aurions", "auriez",
  "ayons", "ayez"]);
const ADVS = String.raw`(?:\s+(?:pas|jamais|plus|vraiment|très|tellement|trop|bien|si|toujours|encore|tout|assez|super|full))*\s+$`;
const JE_SUBJECT = pyRe(String.raw`(?:\bje\s+(?:ne\s+|n')?(?:suis|serai|serais|sois|fus|me\s+suis|me\s+sens|me\s+trouve|deviens|reste)`
  + String.raw`|\bj'(?:étais|ai\s+été|avais\s+été|aurai\s+été|aurais\s+été)|\bje\s+m'(?:étais|sens))` + ADVS);
export const WRITER_GENDERS = ["m", "f", "nb", null];
const AGREE_VERB = String.raw`(?:ne\s+|n')?(?:est|sont|était|étaient|sera|seront|serait|seraient|soit|soient|a\s+été|ont\s+été`
  + String.raw`|avait\s+été|avaient\s+été|semble|semblent|reste|restent|devient|deviennent|se\s+sent|se\s+sentent)` + ADVS;

export const INCLUSIVE_STYLES = ["keep", "median", "paren"];
export const QUEBEC_MODES = ["allow", "suggest", "fix"];
const NEO_SG = new Set(["iel", "ielle", "yel", "ille"]);
const NEO_PL = new Set(["iels", "ielles", "yels", "illes"]);
const sortedJoin = (s) => [...s].sort(cmpStr).join("|");
const NEO_SG_RE = pyRe(String.raw`\b(` + sortedJoin(NEO_SG) + String.raw`)\b`, "gi");
const NEO_PL_RE = pyRe(String.raw`\b(` + sortedJoin(NEO_PL) + String.raw`)\b`, "gi");

export function lmView(sent) {
  sent = sent.replace(NEO_PL_RE, (m) => (isUpperChar(m[0]) ? "Ils" : "ils"));
  return sent.replace(NEO_SG_RE, (m) => (isUpperChar(m[0]) ? "Il" : "il"));
}

const NEO_SUBJECT = pyRe(String.raw`\b(?:` + sortedJoin(new Set([...NEO_SG, ...NEO_PL])) + String.raw`)\s+` + AGREE_VERB);
const NEO_PL_SUBJECT = pyRe(String.raw`\b(?:` + sortedJoin(NEO_PL) + String.raw`)\s+(?:ne\s+|n')?(?:sont|étaient|seront|seraient|soient`
  + String.raw`|ont\s+été|avaient\s+été|auront\s+été|semblent|restent|deviennent|se\s+sentent)` + ADVS);

const VERB_3SG_3PL = {
  "est": "sont", "a": "ont", "va": "vont", "fait": "font", "peut": "peuvent", "veut": "veulent",
  "doit": "doivent", "sait": "savent", "vient": "viennent", "revient": "reviennent", "devient": "deviennent",
  "tient": "tiennent", "prend": "prennent", "comprend": "comprennent", "apprend": "apprennent",
  "dit": "disent", "voit": "voient", "met": "mettent", "sort": "sortent", "part": "partent",
  "dort": "dorment", "vit": "vivent", "écrit": "écrivent", "lit": "lisent", "connaît": "connaissent",
  "finit": "finissent", "choisit": "choisissent", "réussit": "réussissent", "boit": "boivent",
  "reçoit": "reçoivent", "croit": "croient", "suit": "suivent", "court": "courent", "ouvre": "ouvrent",
  "sera": "seront", "aura": "auront", "ira": "iront", "fera": "feront",
};
const VERB_3PL_3SG = Object.fromEntries(Object.entries(VERB_3SG_3PL).map(([k, v]) => [v, k]));
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const CLITICS = new Set(["ne", "me", "te", "se", "le", "la", "les", "lui", "leur", "y", "en", "nous", "vous"]);
const ELIDED_CLITICS = ["n'", "m'", "t'", "s'", "l'"];

export function verbNumber(lex, verb, plural) {
  const v = verb.toLowerCase();
  if (plural) {
    if (has(VERB_3SG_3PL, v)) return VERB_3SG_3PL[v];
    if (has(VERB_3PL_3SG, v) || v.endsWith("nt")) return null;
    for (const [a, b] of [["ait", "aient"], ["ra", "ront"], ["e", "ent"]]) {
      if (v.endsWith(a) && lex.f(v.slice(0, -a.length) + b) >= 20) return v.slice(0, -a.length) + b;
    }
    return null;
  }
  if (has(VERB_3PL_3SG, v)) return VERB_3PL_3SG[v];
  for (const [a, b] of [["aient", "ait"], ["ront", "ra"], ["ent", "e"]]) {
    if (v.endsWith(a) && v.length > a.length + 1 && lex.f(v.slice(0, -a.length) + b) >= 20) return v.slice(0, -a.length) + b;
  }
  return null;
}

export function inclusiveForm(base, plural, style) {
  if (style === "median") return base + (plural ? "·es" : "·e");
  if (style === "paren") return base + (plural ? "(e)s" : "(e)");
  return null;
}

export function inclusivePlural(lex, w, style) {
  const lw = w.toLowerCase();
  if (lw.endsWith("s") || lw.endsWith("x") || lex.f(lw + "s") < 20) return null;
  if (!(lex.ppForms.has(lw) || lw.endsWith("é") || lw.endsWith("ée") || (lw.length >= 4 && lex.f(lw + "e") >= 20)
        || (lw.endsWith("e") && lw.length >= 5 && lex.f(lw.slice(0, -1)) >= 20))) return null;
  if ((style === "median" || style === "paren") && lex.f(lw + "e") >= 20) return inclusiveForm(w, true, style);
  return w + "s";
}

const INCLUSIVE_G = new RegExp(`[${L}'-]+(?:·[${L}]+)+|[${L}]+\\([${L}]+\\)`, "gu");
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function protectedSpans(lex, sent) {
  const spans = [...sent.matchAll(INCLUSIVE_G)].map((m) => [m.index, m.index + m[0].length, true]);
  const low = sent.toLowerCase();
  for (const m of sent.matchAll(UNIT_G)) {
    const w = m[0].toLowerCase();
    if (lex.inclusiveWords.has(w)) spans.push([m.index, m.index + m[0].length, true]);
    else if (lex.quebecWords.has(w)) spans.push([m.index, m.index + m[0].length, false]);
  }
  for (const phrase of lex.quebecPhrases) {
    const re = new RegExp(`(?<![${L}'])${escapeRe(phrase)}(?![${L}'])`, "gu");
    for (const m of low.matchAll(re)) spans.push([m.index, m.index + m[0].length, false]);
  }
  return spans;
}

const rstripS = (s) => s.replace(/s+$/u, "");
function genderFlip(typed, cand) {
  const a = rstripS(typed.toLowerCase()), b = rstripS(cand.toLowerCase());
  if (b === a + "e") return "f";
  if (a === b + "e") return "m";
  return null;
}

const ELIDED = ["jusqu", "lorsqu", "puisqu", "quoiqu", "qu", "j", "l", "d", "m", "t", "s", "n", "c"];
export const KIND_COST = { typo: 1.5, phonetic: 1.5, space: 2.0, gender: 1.0, auxiliary: -2.0, auxiliary_agree: -1.0,
  number: 0.0, verb_number: -3.0 };
const PRIOR_KINDS = new Set(["accent", "apostrophe", "typo", "hyphen", "space"]);
const PRIOR_WEIGHT = 0.5, PRIOR_CAP = 2.5;
const NOUN_GENDER_BONUS = 2.5, TWO_GENDER_PENALTY = 2.0, NONWORD_BONUS = 2.0;
const NONWORD_KINDS_FIXED = new Set(["accent", "apostrophe", "typo", "phonetic", "hyphen", "space"]);

const ADV = String.raw`(?:(?:pas|jamais|plus|rien|bien|vraiment|toujours|déjà|tout|enfin|finalement|encore|juste)\s+)*`;
const CLITIC = String.raw`(?:(?:ne|me|te|se|le|la|les|lui|leur|y|en|nous|vous)\s+|[nmtsl]')*`;
const MODAL = pyRe(String.raw`\b(?:veux|veut|voulons|voulez|veulent|peux|peut|pouvons|pouvez|peuvent|dois|doit|devons|devez`
  + String.raw`|doivent|vais|vas|va|allons|allez|vont|faut|aime|aimes|aimez|aiment|pour|sans|préfère|préfères`
  + String.raw`|sais|sait|savez|faire|devrais|devrait|pourrais|pourrait|voudrais|voudrait)\s+` + ADV + CLITIC + "$");
const AVOIR = pyRe(String.raw`(?:\b(?:ai|as|a|avons|avez|ont|avais|avait|avions|aviez|avaient|aurai|auras|aura|aurons`
  + String.raw`|aurez|auront|aurais|aurait|eu)|\b[jn]'(?:ai|as|a|avais|avait|avons|avez|ont))\s+` + ADV + "$");
const ETRE_BEFORE = pyRe(String.raw`\b(?:suis|es|est|sommes|êtes|sont|étais|était|serai|sera|serais|serait)\s+`
  + String.raw`(?:(?:pas|bien|vraiment|tellement|très|assez|super|full|pas mal)\s+)*$`);
const SUBJECT_TU = pyRe(String.raw`\btu\s+(?:ne\s+)?$`);
const INTERROGATIVE = pyRe(String.raw`(?:^|[.!?]\s*|\b(?:qu'|où|quand|comment|pourquoi|qui|combien|quoi|n')\s*)$`);
const SI_IMPARFAIT = pyRe(String.raw`\bs(?:i\s+|')[^.?!]*\b\w+(?:ais|ait|ions|iez|aient)\b`);
const JE_BEFORE = pyRe(String.raw`\b(?:je|j')\s*(?:\S+\s+)?$`);
const STRESSED = new Set(["moi", "toi", "lui", "eux", "elle", "elles", "nous", "vous"]);
const SUBJECTS = new Set(["je", "j'", "tu", "il", "elle", "on", "nous", "vous", "ils", "elles", "ça", "ca", "qui", "ce", "cela",
  "ne", "n'", "y", "iel", "iels"]);
const PLURAL_DETS = new Set(["les", "ces", "mes", "tes", "ses", "nos", "vos", "leurs"]);
const DET_GENDER = Object.fromEntries([...["le", "un", "ce", "cet", "mon", "ton", "son"].map((d) => [d, "m"]),
  ...["la", "une", "cette", "ma", "ta", "sa"].map((d) => [d, "f"])]);
const SUBJECT_BEFORE = pyRe(String.raw`(?:\b(?:je|tu|il|elle|on|nous|vous|ils|elles|iel|iels|ne|me|te|se)|\b[jnmts]')\s*$`, "i");
const VOWEL_START = /^[aeiouyàâäéèêëîïôöûùüœh]/iu;
export const SENT_END = /[.!?…»")]\s*$/u;
const SENT_START = /(^|[.!?…:]\s+|[«"(]\s*)$/u;
const PREV_WORD = pyRe(String.raw`([\w'’-]+)\s*$`);
const NEXT_WORD = pyRe(String.raw`^\s*([\w'’-]+)`);
const NOUN_AFTER = pyRe(String.raw`^\s+(\p{L}[\w-]*)`);
const TYPOGRAPHY_G = /(?<=\S)[   ]+(?=[?!;](?:\s|$))/gu;
const POSSESSIVE_BEFORE = pyRe(String.raw`\b(?:mon|ma|ton|ta|son|sa|notre|votre|leur)\s+$`, "i");
const PIS_STANDARD = pyRe(String.raw`\b(?:tant|en|qui)\s+$`);

function maybeName(sent, start, w) {
  if (w.length > 1 && strIsUpper(w)) return true;
  return isUpperChar(w[0]) && !SENT_START.test(sent.slice(0, start));
}

function* edits1(w) {
  for (let i = 0; i <= w.length; i++) {
    const a = w.slice(0, i), b = w.slice(i);
    if (b) {
      yield a + b.slice(1);
      for (const c of EDIT_CHARS) yield a + c + b.slice(1);
    }
    if (b.length > 1) yield a + b[1] + b[0] + b.slice(2);
    for (const c of EDIT_CHARS) yield a + c + b;
  }
}

class Edit {
  constructor(start, end, text, kind, suggestOnly = false, scoreAs = null) {
    Object.assign(this, { start, end, text, kind, suggestOnly, scoreAs });
  }
}

const byFreqThenText = (lex) => (x, y) => lex.f(y) - lex.f(x) || cmpStr(x, y);
const byFreq = (lex) => (x, y) => lex.f(y) - lex.f(x);  // stable: ties keep their order

export function candidates(lex, sent, { maxPerKind = 6, writerGender = null, inclusiveStyle = "keep", quebecMode = "allow" } = {}) {
  const units = [...sent.matchAll(UNIT_G)].map((m) => [m.index, m.index + m[0].length, m[0]]);
  const out = [];
  const add = (s, e, typed, forms, kind, suggestOnly = false) => {
    const seen = new Set();
    for (let c of forms) {
      c = matchCase(typed, c);
      if (c !== typed && !seen.has(c)) {
        seen.add(c);
        out.push(new Edit(s, e, c, kind, suggestOnly));
      }
    }
  };

  units.forEach(([s, e, w], k) => {
    const lw = w.toLowerCase(), fw = lex.f(w);
    const nonword = lex.isNonword(lw) && !maybeName(sent, s, w);
    if (lex.families.has(lw)) add(s, e, w, lex.families.get(lw), "homophone");
    if (lw === "des" && k + 1 < units.length) {
      const nx = units[k + 1][2].toLowerCase();
      if (nx === "que" || nx === "lors" || nx.startsWith("qu'")) add(s, e, w, ["dès"], "homophone");
    }
    const bare = stripAccents(lw);
    const acc = (lex.byBare.get(bare) || []).filter((x) => x !== lw && lex.f(x) >= (nonword ? 10 : Math.max(10, 0.2 * fw)));
    add(s, e, w, [...acc].sort(byFreq(lex)).slice(0, maxPerKind), "accent");
    if (w.length >= 5 && !lex.families.has(lw)) {
      for (const group of lex.endings) {
        const end = group.find((x) => lw.endsWith(x) && lw.length - x.length >= 3);
        if (end) {
          const stem = w.slice(0, w.length - end.length);
          add(s, e, w, group.filter((x) => x !== end && lex.f(stem + x) >= 10).map((x) => stem + x), "ending");
          break;
        }
      }
    }
    if (!lw.includes("'")) {
      const ap = new Set();
      for (const pre of ELIDED) {
        const rest = lw.slice(pre.length);
        if (lw.startsWith(pre) && rest.length >= 2) {
          for (const x of lex.byBare.get(stripAccents(pre + "'" + rest)) || []) if (lex.f(x) >= Math.max(20, 5 * fw)) ap.add(x);
        }
      }
      if (nonword) {
        for (let i = 2; i < lw.length - 1; i++) {
          for (const x of lex.byBare.get(stripAccents(lw.slice(0, i) + "'" + lw.slice(i))) || []) {
            if (lex.f(x) >= 20 && !lex.isNonword(x)) ap.add(x);
          }
        }
      }
      add(s, e, w, [...ap].sort(byFreqThenText(lex)).slice(0, 3), "apostrophe");
    }
    if (lw.length >= 6 && !lw.includes("-")) {
      const hy = new Set();
      for (let i = 2; i < lw.length - 1; i++) {
        for (const x of lex.byBare.get(stripAccents(lw.slice(0, i) + "-" + lw.slice(i))) || []) {
          if (lex.f(x) >= Math.max(20, 20 * fw)) hy.add(x);
        }
      }
      add(s, e, w, [...hy].sort(byFreqThenText(lex)).slice(0, 2), "hyphen");
    }
    if ((fw < 30 || nonword) && w.length >= 2 && !maybeName(sent, s, w)) {
      const longNonword = nonword && lw.length >= 4;
      const near = new Set();
      for (const c of edits1(lw)) {
        if (near.has(c)) continue;
        const fc = lex.f(c);
        if (fc >= Math.max(50, 50 * fw) || (longNonword && fc >= Math.max(50, 20 * fw) && !lex.isNonword(c))) near.add(c);
      }
      add(s, e, w, [...near].sort(byFreqThenText(lex)).slice(0, maxPerKind), "typo");
      const ai = lw.indexOf("'");
      const [pre, tail] = ai >= 0 && ai < 4 ? [lw.slice(0, ai + 1), lw.slice(ai + 1)] : ["", lw];
      const tailNonword = nonword && lex.isNonword(tail);
      if (((tail.length >= 4 && lex.f(tail) < 30) || (tailNonword && tail.length >= 3)) && !isUpperChar(w[0])) {
        const minRatio = 0.6;
        const bareTail = stripAccents(tail);
        const pt = phon(tail);
        const fc = firstConsonant(pt);
        const sl = new Set();
        for (const x of lex.soundsLike(tail)) {
          if (sl.has(x)) continue;
          if (Math.abs(x.length - tail.length) <= 3
              && lex.f(x) >= Math.max(200, (tailNonword ? 20 : 100) * lex.f(tail))
              && new SequenceMatcher(bareTail, stripAccents(x)).ratio() >= (phon(x) === pt ? 0.5 : minRatio)
              && firstConsonant(phon(x)) === fc) sl.add(x);
        }
        const ranked = [...sl].sort((x, y) => (phon(x) !== pt) - (phon(y) !== pt) || lex.f(y) - lex.f(x) || cmpStr(x, y));
        add(s, e, w, ranked.slice(0, maxPerKind).map((x) => pre + x), "phonetic");
      }
      if (w.length >= 4) {
        const splits = [];
        for (let i = 1; i < lw.length; i++) {
          if (lex.f(lw.slice(0, i)) >= 1000 && lex.f(lw.slice(i)) >= 1000) splits.push(lw.slice(0, i) + " " + lw.slice(i));
        }
        add(s, e, w, splits.slice(0, 2), "space");
      }
    }
    if (lex.genderSwap.has(lw) && k + 1 < units.length && units[k + 1][0] === e + 1) {
      const noun = units[k + 1][2];
      const ln = noun.toLowerCase();
      if (!lex.genderBothOk.has(ln)) {
        const so = lex.genderSuggestOnly.has(ln) && quebecMode !== "fix";
        add(s, e, w, [lex.genderSwap.get(lw)], "gender", so);
        if (VOWEL_START.test(noun)) {
          for (const d of [lw, lex.genderSwap.get(lw)]) {
            if (lex.genderElide.has(d)) {
              const el = lex.genderElide.get(d);
              const text = el.endsWith("'") ? el + noun : `${el} ${noun}`;
              add(s, units[k + 1][1], sent.slice(s, units[k + 1][1]), [text], "gender", so);
            }
          }
        }
      }
    }
    if (lex.auxMap.has(lw)) {
      let j = k + 1;
      while (j < units.length && j <= k + 2 && lex.auxBetween.has(units[j][2].toLowerCase())) j++;
      if (j < units.length && lex.ppForms.has(units[j][2].toLowerCase())) {
        const [ppS, ppE, pp] = units[j];
        const so = lex.auxSuggestOnly.has(lex.ppBase.get(pp.toLowerCase())) && quebecMode !== "fix";
        const etre = lex.auxMap.get(lw);
        const middle = sent.slice(e, ppS);
        const lpp = pp.toLowerCase();
        const subject = k > 0 ? units[k - 1][2].toLowerCase() : "";
        const base = lex.ppBase.get(lpp);
        const isJe = lw.startsWith("j'") || lw === "ai" || lw === "n'ai" || subject === "je";
        const neo = NEO_SG.has(subject) || NEO_PL.has(subject);
        let forms;
        if (neo) {
          const plural = NEO_PL.has(subject);
          const typed = sent.slice(s, ppE);
          const form = inclusiveForm(base, plural, inclusiveStyle) || (plural && !lpp.endsWith("s") ? pp + "s" : pp);
          out.push(new Edit(s, ppE, matchCase(typed, etre + middle + form), "auxiliary", so,
            matchCase(typed, etre + middle + base + (plural ? "s" : ""))));
          forms = null;
        } else if (isJe) {
          if (writerGender === "m" || writerGender === "f") {
            const target = base + (writerGender === "f" ? "e" : "");
            forms = target !== lpp ? [target] : [];
          } else if (writerGender === "nb") {
            const f = inclusiveForm(base, false, inclusiveStyle);
            forms = f ? [f] : [];
          } else forms = [];
        } else if (AUX_SG_1_2.has(lw)) forms = [];
        else if (AUX_PL_1_2.has(lw)) forms = !lpp.endsWith("s") ? [lpp + "s"] : [];
        else forms = lex.ppForms.get(lpp).filter((f) => f !== lpp);
        const styled = (forms || []).filter((f) => f.includes("·") || f.includes("("));
        if (forms === null) { /* neopronoun subject: done above */ }
        else if (styled.length) {
          const typed = sent.slice(s, ppE);
          out.push(new Edit(s, ppE, matchCase(typed, etre + middle + styled[0]), "auxiliary", so,
            matchCase(typed, etre + middle + pp)));
        } else {
          add(s, e, w, [etre], "auxiliary", so);
          add(s, ppE, sent.slice(s, ppE), forms.map((f) => etre + middle + f), "auxiliary_agree", so);
        }
      }
    }
    if (lex.auxPronominal.has(lw)) add(s, e, w, [lex.auxPronominal.get(lw)], "auxiliary", quebecMode !== "fix");
    for (const n of [2, 3]) {
      if (k + n > units.length) break;
      const span = units.slice(k, k + n);
      let gap = false;
      for (let j = 0; j < n - 1; j++) if (span[j + 1][0] !== span[j][1] + 1) gap = true;
      if (gap) continue;
      const s2 = span[0][0], e2 = span[n - 1][1];
      const phrase = sent.slice(s2, e2);
      const lp = phrase.toLowerCase();
      if (lex.families.has(lp)) add(s2, e2, phrase, lex.families.get(lp), "homophone");
      if (lex.auxPronominal.has(lp)) add(s2, e2, phrase, [lex.auxPronominal.get(lp)], "auxiliary", quebecMode !== "fix");
      if (n === 2 && span[0][2].length <= 5) {
        const ap = lp.replaceAll(" ", "'");
        if (lex.f(ap) >= 20) add(s2, e2, phrase, [ap], "apostrophe");
      }
      const joined = stripAccents(lp.replaceAll(" ", "-"));
      const hy = (lex.byBare.get(joined) || []).filter((x) => x.includes("-") && lex.f(x) >= 20);
      add(s2, e2, phrase, [...hy].sort(byFreq(lex)).slice(0, 2), "hyphen");
    }
  });
  units.forEach(([s, e, w], k) => {  // verb number after a neopronoun: iels est → iels sont
    const lw = w.toLowerCase();
    if (!NEO_SG.has(lw) && !NEO_PL.has(lw)) return;
    let j = k + 1;
    while (j < units.length && CLITICS.has(units[j][2].toLowerCase())) j++;
    if (j >= units.length) return;
    const [vs, ve, vw] = units[j];
    const pre = ELIDED_CLITICS.find((c) => vw.toLowerCase().startsWith(c)) || "";
    if (pre === "s'" && (vw.toLowerCase() === "s'a" || vw.toLowerCase() === "s'ont")) return;
    if (sent.slice(e, vs).trim() !== "" && j === k + 1) return;
    const fixed = verbNumber(lex, vw.slice(pre.length), NEO_PL.has(lw));
    if (fixed && lex.f(fixed) >= 20) out.push(new Edit(vs + pre.length, ve, matchCase(vw.slice(pre.length), fixed), "verb_number"));
  });
  for (const [s, e, w] of units) {  // iels sont fatigué → fatigués (number only, in the writer's style)
    if (NEO_PL_SUBJECT.test(sent.slice(0, s).toLowerCase()) && lex.f(w) >= 20) {
      const pl = inclusivePlural(lex, w, inclusiveStyle);
      if (pl) {
        const lw = w.toLowerCase();
        const fem = lw.endsWith("e") && lex.f(lw.slice(0, -1)) >= 20 && lex.f(lw.slice(0, -1) + "s") >= 20;
        out.push(new Edit(s, e, pl, "number", false, matchCase(w, fem ? lw.slice(0, -1) + "s" : lw + "s")));
      }
    }
  }
  for (const m of sent.matchAll(TYPOGRAPHY_G)) out.push(new Edit(m.index, m.index + m[0].length, "", "typography"));
  if (quebecMode !== "allow") {
    const low = sent.toLowerCase();
    for (const form of lex.qcForms) {
      const re = new RegExp(`(?<![${L}'])` + escapeRe(form) + `(?![${L}'])`, "gu");
      for (const m of low.matchAll(re)) {
        if (lex.qcAfterPossessive.has(form) && !POSSESSIVE_BEFORE.test(sent.slice(0, m.index))) continue;
        if (form === "pis" && PIS_STANDARD.test(low.slice(0, m.index))) continue;
        const typed = sent.slice(m.index, m.index + m[0].length);
        if (lex.qcFix.has(form)) {
          out.push(new Edit(m.index, m.index + m[0].length, matchCase(typed, lex.qcFix.get(form)), "register", quebecMode === "suggest"));
        } else {
          out.push(new Edit(m.index, m.index + m[0].length, matchCase(typed, lex.qcSuggest.get(form)[0]), "register", true));
        }
      }
    }
  }
  const prot = protectedSpans(lex, sent);
  return out.filter((c) => !prot.some(([a, b, strict]) => c.start < b && a < c.end
    && (strict || (c.kind !== "homophone" && c.kind !== "register"))));
}

const forScoring = (sent, e) => sent.slice(0, e.start) + (e.scoreAs !== null ? e.scoreAs : e.text) + sent.slice(e.end);
const apply = (sent, e) => sent.slice(0, e.start) + e.text + sent.slice(e.end);
const round2 = (x) => Math.round(x * 100) / 100;
const NONWORD_KINDS = new Set(["apostrophe", "typo", "phonetic", "hyphen"]);

export class Corrector {
  /** scorer: async logprob(sents, {eos, typed}) → number[] */
  constructor(scorer, lex, { margin = 3.0, maxEdits = 4, writerGender = null, inclusiveStyle = "keep", quebecMode = "allow" } = {}) {
    if (!QUEBEC_MODES.includes(quebecMode)) throw new Error(`quebecMode must be one of ${QUEBEC_MODES}`);
    if (!INCLUSIVE_STYLES.includes(inclusiveStyle)) throw new Error(`inclusiveStyle must be one of ${INCLUSIVE_STYLES}`);
    if (!WRITER_GENDERS.includes(writerGender)) throw new Error(`writerGender must be one of ${WRITER_GENDERS}`);
    Object.assign(this, { scorer, lex, margin, maxEdits, writerGender, inclusiveStyle, quebecMode });
  }

  /** locked: [[start, end]] character spans never to edit. → {text, edits, suggestions} */
  async correct(sent, locked = []) {
    let edits = [], suggestions = [];
    locked = locked.map((x) => [...x]);
    this._typed = lmView(sent);
    const shift = (c) => {
      const d = c.text.length - (c.end - c.start);
      for (const span of locked) if (span[0] >= c.end) { span[0] += d; span[1] += d; }
    };
    let cur = sent;
    const finished = SENT_END.test(sent);
    for (let it = 0; it < this.maxEdits; it++) {
      const cands = candidates(this.lex, cur, { writerGender: this.writerGender, inclusiveStyle: this.inclusiveStyle,
        quebecMode: this.quebecMode })
        .filter((c) => !locked.some(([a, b]) => c.start < b && a < c.end) && !this._againstWriter(cur, c));
      if (!cands.length) break;
      const scores = await this.scorer.logprob([lmView(cur), ...cands.map((c) => lmView(forScoring(cur, c)))],
        { typed: this._typed, eos: finished });
      const gains = cands.map((c, i) => scores[i + 1] - scores[0] - (KIND_COST[c.kind] || 0) + this._prior(cur, c)
        + this._towardWriter(cur, c) + this._nounGender(cur, c) + this._nonword(cur, c) + this._grammar(cur, c));
      cands.forEach((c, i) => {
        const g = gains[i];
        if (c.suggestOnly && g >= this.margin) {
          const sug = { from: cur.slice(c.start, c.end), to: c.text, kind: c.kind, gain: round2(g), span: [c.start, c.end] };
          const clash = suggestions.filter((x) => x.span[0] < c.end && c.start < x.span[1]);
          if (clash.every((x) => sug.gain > x.gain)) suggestions = suggestions.filter((x) => !clash.includes(x)).concat([sug]);
        }
      });
      const auto = cands.map((c, i) => i).filter((i) => !cands[i].suggestOnly);
      if (!auto.length) break;
      let best = auto[0];
      for (const i of auto) if (gains[i] > gains[best]) best = i;
      if (gains[best] < this.margin) {
        const joint = await this._joint(cur, cands, gains, auto, finished);
        if (joint === null) break;
        let applied;
        [cur, , applied] = joint;
        for (const c of applied) shift(c);
        edits = edits.concat(joint[1]);
        continue;
      }
      const c = cands[best];
      edits.push({ from: cur.slice(c.start, c.end), to: c.text, kind: c.kind, gain: round2(gains[best]) });
      cur = apply(cur, c);
      shift(c);
    }
    for (const x of suggestions) delete x.span;
    return { text: cur, edits, suggestions };
  }

  _againstWriter(cur, c) {
    const before = cur.slice(0, c.start).toLowerCase();
    if (NEO_SUBJECT.test(before) && (c.kind === "ending" || c.kind === "accent" || c.kind === "gender")) {
      const typed = cur.slice(c.start, c.end).toLowerCase();
      if (genderFlip(typed, c.text) || rstripS(c.text.toLowerCase()) === rstripS(typed)) return true;
    }
    const flip = genderFlip(cur.slice(c.start, c.end), c.text);
    if (flip === null || !JE_SUBJECT.test(cur.slice(0, c.start).toLowerCase())) return false;
    return this.writerGender === null || this.writerGender === "nb" || flip !== this.writerGender;
  }

  _towardWriter(cur, c) {
    if (c.kind === "register" || c.kind === "number") return this.margin + 0.5;
    const flip = genderFlip(cur.slice(c.start, c.end), c.text);
    if ((this.writerGender === "m" || this.writerGender === "f") && flip === this.writerGender
        && JE_SUBJECT.test(cur.slice(0, c.start).toLowerCase())) return this.margin + 0.5;
    return 0.0;
  }

  _grammar(cur, c) {
    const low = cur.toLowerCase();
    const before = low.slice(0, c.start), after = low.slice(c.end);
    const typed = low.slice(c.start, c.end), neu = c.text.toLowerCase();
    const pm = before.match(PREV_WORD), nm = after.match(NEXT_WORD);
    const prev = pm ? pm[1] : "", nxt = nm ? nm[1] : "";
    let certain = false;
    const ending = c.kind === "ending";
    if (c.kind === "typography") certain = true;
    else if (typed === "tout" && neu === "tous") certain = PLURAL_DETS.has(nxt);
    else if (typed === "leur" && neu === "leurs") {
      certain = !SUBJECTS.has(prev) && (nxt.endsWith("s") || nxt.endsWith("x"))
        && this.lex.nounDict.get(nxt) !== undefined && !this.lex.isNonword(nxt);
    } else if (typed === "a" && neu === "à") certain = STRESSED.has(nxt) && !SUBJECTS.has(prev);
    else if (typed.startsWith("des") && neu.startsWith("dès")) {
      certain = ["des que", "des qu'", "des lors"].includes(typed)
        || (typed === "des" && (nxt === "que" || nxt === "lors" || nxt.startsWith("qu'")));
    } else if (typed === "quand" && neu === "quant") certain = ["à", "au", "aux"].includes(nxt);
    else if (typed === "sur" && neu.startsWith("sûr")) certain = (nxt === "que" || nxt === "qu'") && ETRE_BEFORE.test(before);
    else if (typed === "ou" && neu === "où") {
      certain = ["?", ""].includes(after.trim()) || (before.trim() === "" && ["est-ce", "est", "es", "sont"].includes(nxt));
    } else if ((typed === "a" || typed === "l'a") && (neu === "as" || neu === "l'as")) certain = SUBJECT_TU.test(before);
    else if (ending && ["é", "ée", "és", "ées"].some((x) => typed.endsWith(x)) && neu.endsWith("er")) certain = MODAL.test(before);
    else if (ending && (typed.endsWith("it") || typed.endsWith("is")) && neu === typed.slice(0, -2) + "i") {
      certain = this.lex.f(neu.slice(0, -1) + "ir") >= 20 && AVOIR.test(before);
    } else if (ending && typed.endsWith("rai") && neu === typed + "s") {
      certain = SI_IMPARFAIT.test(before) && JE_BEFORE.test(before);
    } else if (c.kind === "hyphen" && neu.includes("-") && typed.includes(" ")) {
      const parts = pySplit(typed);
      const first = parts[0], second = parts[parts.length - 1];
      if (first === "est" && second === "ce") certain = (nxt === "que" || nxt === "qu'") && INTERROGATIVE.test(before);
      else if (["tu", "je", "il", "elle", "on", "nous", "vous", "ils", "elles", "iel", "iels"].includes(second)) {
        certain = before.trim() === "" && low.trimEnd().endsWith("?");
      }
    }
    return certain ? this.margin + 2.0 : 0.0;
  }

  _nonword(cur, c) {
    if (!NONWORD_KINDS_FIXED.has(c.kind)) return 0.0;
    const lastPart = (s) => { const p = s.toLowerCase().split("'"); return p[p.length - 1]; };
    const sameSound = c.kind === "phonetic"
      && phon(stripAccents(lastPart(cur.slice(c.start, c.end)))) === phon(stripAccents(lastPart(c.text)));
    const typed = [...cur.slice(c.start, c.end).matchAll(UNIT_G)].map((m) => m[0].toLowerCase());
    const neu = [...c.text.matchAll(UNIT_G)].map((m) => m[0].toLowerCase());
    if (c.kind === "typo" && typed.reduce((n, w) => n + w.length, 0) < 4) return 0.0;
    if (typed.length && neu.length && typed.every((w) => this.lex.isNonword(w)) && !neu.some((w) => this.lex.isNonword(w))) {
      return NONWORD_BONUS + (sameSound ? 1.0 : 0.0);
    }
    return 0.0;
  }

  _nounGender(cur, c) {
    if (c.kind !== "gender") return 0.0;
    const target = DET_GENDER[c.text.toLowerCase()];
    const nxt = cur.slice(c.end).match(NOUN_AFTER);
    if (target === undefined || !nxt || SUBJECT_BEFORE.test(cur.slice(0, c.start))) return 0.0;
    const noun = nxt[1].toLowerCase();
    const g = this.lex.nounDict.get(noun);
    if (g === "mf") return -TWO_GENDER_PENALTY;
    if (g === "m" || g === "f") return g === target ? NOUN_GENDER_BONUS : -NOUN_GENDER_BONUS;
    const [m, f] = this.lex.nounGender.get(noun) || [0, 0];
    if (m + f < 200) return 0.0;
    const share = (target === "f" ? f : m) / (m + f);
    return share >= 0.95 ? NOUN_GENDER_BONUS : share <= 0.05 ? -NOUN_GENDER_BONUS : 0.0;
  }

  _prior(cur, c) {
    if (!PRIOR_KINDS.has(c.kind)) return 0.0;
    const fc = this.lex.fPhrase(c.text), ft = this.lex.fPhrase(cur.slice(c.start, c.end));
    const p = PRIOR_WEIGHT * (Math.log(fc + 1) - Math.log(ft + 1));
    return Math.max(-PRIOR_CAP, Math.min(PRIOR_CAP, p));
  }

  async _joint(cur, cands, gains, auto, finished) {
    const pick = new Map();
    for (const i of auto) {
      const c = cands[i];
      if (NONWORD_KINDS.has(c.kind) && gains[i] > -3) {
        const k = `${c.start},${c.end}`;
        if (!pick.has(k) || gains[i] > gains[pick.get(k)]) pick.set(k, i);
      }
    }
    const keys = [...pick.keys()].map((k) => k.split(",").map(Number)).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    const chosen = [];
    let lastEnd = -1;
    for (const [a, b] of keys) if (a > lastEnd) { chosen.push(pick.get(`${a},${b}`)); lastEnd = b; }
    if (chosen.length < 2) return null;
    const rightToLeft = [...chosen].sort((i, j) => cands[j].start - cands[i].start);
    let neu = cur;
    for (const i of rightToLeft) neu = apply(neu, cands[i]);
    const [base, score] = await this.scorer.logprob([lmView(cur), lmView(neu)], { eos: finished, typed: this._typed });
    const gain = score - base - chosen.reduce((s, i) => s + (KIND_COST[cands[i].kind] || 0) - this._prior(cur, cands[i]), 0);
    if (gain < this.margin) return null;
    const leftToRight = [...chosen].sort((i, j) => cands[i].start - cands[j].start);
    const edits = leftToRight.map((i) => ({ from: cur.slice(cands[i].start, cands[i].end), to: cands[i].text,
      kind: cands[i].kind, gain: round2(gain), joint: true }));
    return [neu, edits, rightToLeft.map((i) => cands[i])];
  }
}

// --------------------------------------------------------------------------- sentences
const ABBREVS = new Set(["m", "mme", "mlle", "dr", "dre", "me", "st", "ste", "av", "boul", "ex", "etc", "env",
  "no", "vol", "art", "chap", "cf", "min", "max", "tél", "app", "p", "j", "c", "pp"]);
const SPLIT_G = /(?<=[.!?])(["»)]?)\s+(?=(?:«\s?|["(])?[A-ZÀÂÉÈÊËÎÏÔÙÛÜÇ0-9])/gu;
const LAST_WORD = pyRe(String.raw`(\w+)\.$`);

export function splitSentences(text) {
  const out = [];
  for (let para of text.split("\n")) {
    para = para.trim();
    if (!para) continue;
    const pieces = [];
    let start = 0;
    for (const m of para.matchAll(SPLIT_G)) {
      pieces.push(para.slice(start, m.index + m[1].length));
      start = m.index + m[0].length;
    }
    pieces.push(para.slice(start));
    let buf = "";
    for (const piece of pieces) {
      buf = buf ? `${buf} ${piece}` : piece;
      const lw = buf.match(LAST_WORD);
      if (lw && ABBREVS.has(lw[1].toLowerCase())) continue;
      out.push(buf.trim());
      buf = "";
    }
    if (buf) out.push(buf.trim());
  }
  return out.filter(Boolean);
}

export { UNIT_G };
