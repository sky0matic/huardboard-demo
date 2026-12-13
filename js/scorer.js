// The language model in the browser (onnxruntime-web, WebAssembly). Port of
// frca.correct.Scorer: log p(sentence), and for the fine-tuned model the mix
//   w · log p(sentence | typed) + (1 - w) · log p(sentence)
// The model file returns token_logp [B, T-1] and next_logp [B, V], never the full logits.

const BOS = 2, EOS = 3;

export class Scorer {
  constructor(ort, session, tokenizer, meta) {
    this.ort = ort;
    this.session = session;
    this.sp = tokenizer;
    this.maxLen = meta.max_len;
    this.conditional = String(meta.conditional) === "True" || meta.conditional === true;
    this.condWeight = Number(meta.cond_weight);
    this.sep = meta.sep;
    this.runs = 0;
    this.tokens = 0;
  }

  static async load(ort, modelUrl, tokenizer, meta) {
    const session = await ort.InferenceSession.create(modelUrl, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
    return new Scorer(ort, session, tokenizer, meta);
  }

  async logprob(sents, { eos = true, typed = null } = {}) {
    if (typed !== null && this.conditional && this.condWeight < 1.0) {
      const w = this.condWeight;
      const plain = await this._logprob(sents, eos, null);
      if (w <= 0) return plain;
      const cond = await this._logprob(sents, eos, typed);
      return cond.map((c, i) => w * c + (1 - w) * plain[i]);
    }
    return this._logprob(sents, eos, typed);
  }

  async _run(rows) {
    const L = Math.max(...rows.map((r) => r.length));
    const ids = new BigInt64Array(rows.length * L);
    rows.forEach((r, j) => r.forEach((t, k) => { ids[j * L + k] = BigInt(t); }));
    const feeds = {
      ids: new this.ort.Tensor("int64", ids, [rows.length, L]),
      last: new this.ort.Tensor("int64", new BigInt64Array(rows.length), [rows.length]),
    };
    const out = await this.session.run(feeds, ["token_logp"]);
    this.runs++;
    this.tokens += rows.length * L;
    return { lp: out.token_logp.data, L };
  }

  async _logprob(sents, eos, typed) {
    let prefix = [];
    if (typed !== null && this.conditional) {
      const half = Math.floor((this.maxLen - 3) / 2);
      prefix = this.sp.encode(typed).slice(0, half).concat([this.sep]);
    }
    const room = this.maxLen - 2 - prefix.length;
    const rows = sents.map((s) => [BOS, ...prefix, ...this.sp.encode(s).slice(0, room), ...(eos ? [EOS] : [])]);
    const { lp, L } = await this._run(rows);
    // predictions of the sentence tokens only: positions prefix.length .. len - 2
    return rows.map((seq, j) => {
      let s = 0;
      for (let t = prefix.length; t < seq.length - 1; t++) s += lp[j * (L - 1) + t];
      return s;
    });
  }

  /** log p(next token) after each context (token ids, without padding issues). */
  async nextLogp(contexts) {
    const L = Math.max(2, ...contexts.map((r) => r.length));  // the graph wants T >= 2: pad
    const ids = new BigInt64Array(contexts.length * L);
    contexts.forEach((r, j) => r.forEach((t, k) => { ids[j * L + k] = BigInt(t); }));
    const last = BigInt64Array.from(contexts.map((r) => BigInt(r.length - 1)));
    const out = await this.session.run({
      ids: new this.ort.Tensor("int64", ids, [contexts.length, L]),
      last: new this.ort.Tensor("int64", last, [contexts.length]),
    }, ["next_logp"]);
    this.runs++;
    this.tokens += contexts.length * L;
    const V = out.next_logp.dims[1];
    return contexts.map((_, j) => out.next_logp.data.subarray(j * V, (j + 1) * V));
  }
}

export { BOS, EOS };
