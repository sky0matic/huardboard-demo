// Helpers that behave like their Python counterparts in the frca pipeline, so the
// corrector port gives the same results (checked by tests/).

export const LETTERS = "A-Za-zÀ-ÖØ-öø-ÿœŒ";
// Python's \w and \b are Unicode-aware; JavaScript's are ASCII-only, even with the u flag.
export const W = "\\p{L}\\p{N}_";
export const B = `(?:(?<=[${W}])(?![${W}])|(?<![${W}])(?=[${W}]))`;

/** Build a RegExp from Python-style source: \b and \w become Unicode-aware. */
export function pyRe(src, flags = "") {
  let out = "", inClass = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "\\" && i + 1 < src.length) {
      const n = src[i + 1];
      if (n === "b" && !inClass) out += B;
      else if (n === "w") out += inClass ? W : `[${W}]`;
      else out += c + n;
      i++;
      continue;
    }
    if (c === "[" && !inClass) inClass = true;
    else if (c === "]" && inClass) inClass = false;
    out += c;
  }
  return new RegExp(out, flags.includes("u") ? flags : flags + "u");
}

export const isUpperChar = (c) => !!c && c === c.toUpperCase() && c !== c.toLowerCase();
/** Python str.isupper(): at least one cased character, none lowercase. */
export const strIsUpper = (s) => s === s.toUpperCase() && s !== s.toLowerCase();

export function matchCase(model, s) {
  if (isUpperChar(model.slice(0, 1)) && s) return s[0].toUpperCase() + s.slice(1);
  return s;
}

export function stripAccents(s) {
  s = s.replaceAll("œ", "oe").replaceAll("Œ", "Oe").replaceAll("æ", "ae").replaceAll("Æ", "Ae");
  return s.normalize("NFD").replace(/\p{Mn}/gu, "");
}

/** Python str.split() with no argument. */
export const pySplit = (s) => s.split(/\s+/u).filter(Boolean);

/** Python sorted() on strings (code point order; equal to UTF-16 order for our text). */
export const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Every match of a global regex as {index, 0: text, groups...}. */
export const findAll = (re, s) => [...s.matchAll(re)];
