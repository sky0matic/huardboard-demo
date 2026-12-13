// SentencePiece unigram encoder for the frca tokenizer (identity normalization, byte
// fallback), equal to the Python library on our test cases (tests/).

const NORMAL = 1, UNKNOWN = 2, CONTROL = 3, BYTE = 6;
const UNK_PENALTY = 10.0;

export class Tokenizer {
  constructor({ pieces, unk_id }) {
    this.pieces = pieces;  // [piece, score, type]
    this.unkId = unk_id;
    this.vocab = new Map();  // normal piece → [id, score]
    this.byteId = new Array(256);
    this.idOf = new Map();
    let minScore = Infinity;
    this.maxLen = 1;
    pieces.forEach(([p, score, type], id) => {
      this.idOf.set(p, id);
      if (type === NORMAL) {
        this.vocab.set(p, [id, score]);
        minScore = Math.min(minScore, score);
        this.maxLen = Math.max(this.maxLen, [...p].length);
      } else if (type === BYTE) {
        this.byteId[parseInt(p.slice(3, 5), 16)] = id;
      }
    });
    this.unkScore = minScore - UNK_PENALTY;
    this.enc = new TextEncoder();
  }

  pieceToId(p) { return this.idOf.has(p) ? this.idOf.get(p) : this.unkId; }
  idToPiece(id) { return this.pieces[id][0]; }
  get size() { return this.pieces.length; }

  normalize(text) {
    // remove_extra_whitespaces (ASCII space only), dummy prefix, escape spaces as ▁
    const t = text.replace(/^ +| +$/g, "").replace(/ {2,}/g, " ");
    return t ? "▁" + t.replaceAll(" ", "▁") : "";
  }

  encode(text) {
    const chars = [...this.normalize(text)];
    const n = chars.length;
    if (!n) return [];
    const score = new Float64Array(n + 1).fill(-Infinity);
    const from = new Int32Array(n + 1).fill(-1);
    const tok = new Int32Array(n + 1).fill(-1);  // piece id, or -2 for an unknown character
    score[0] = 0;
    for (let i = 0; i < n; i++) {
      if (score[i] === -Infinity) continue;
      let single = false, s = "";
      for (let len = 1; len <= this.maxLen && i + len <= n; len++) {
        s += chars[i + len - 1];
        const hit = this.vocab.get(s);
        if (!hit) continue;
        if (len === 1) single = true;
        const v = score[i] + hit[1];
        if (v > score[i + len]) { score[i + len] = v; from[i + len] = i; tok[i + len] = hit[0]; }
      }
      if (!single) {
        const v = score[i] + this.unkScore;
        if (v > score[i + 1]) { score[i + 1] = v; from[i + 1] = i; tok[i + 1] = -2; }
      }
    }
    const out = [];
    for (let j = n; j > 0; j = from[j]) out.push([tok[j], from[j], j]);
    out.reverse();
    const ids = [];
    for (const [id, a, b] of out) {
      if (id !== -2) { ids.push(id); continue; }
      for (const byte of this.enc.encode(chars.slice(a, b).join(""))) ids.push(this.byteId[byte]);  // byte fallback
    }
    return ids;
  }

  decode(ids) {
    const bytes = [];
    let text = "";
    const flush = () => { if (bytes.length) { text += new TextDecoder().decode(new Uint8Array(bytes)); bytes.length = 0; } };
    for (const id of ids) {
      const [p, , type] = this.pieces[id];
      if (type === BYTE) { bytes.push(parseInt(p.slice(3, 5), 16)); continue; }
      flush();
      if (type === NORMAL) text += p;
    }
    flush();
    return text.replaceAll("▁", " ").replace(/^ /, "");
  }
}

export { CONTROL, UNKNOWN };
