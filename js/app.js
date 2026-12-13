// The demo page: a text field corrected as you type (like the keyboard will), settings
// kept in localStorage, and a report form that files one GitHub issue with many cases.

import * as ort from "../vendor/ort/ort.wasm.min.mjs";
import { Engine } from "./engine.js";
import { REPO, DEMO_VERSION, MAX_ISSUE_URL } from "./config.js";

const $ = (id) => document.getElementById(id);
const input = $("input"), sugBox = $("suggestions"), out = $("corrected");
const WORD_RE = /[A-Za-zÀ-ÖØ-öø-ÿœŒ]+(?:['-][A-Za-zÀ-ÖØ-öø-ÿœŒ]+)*/g;
let engine = null, seq = 0, timer = null, undo = null, lastKey = "";
// Words the model already corrected, or whose correction the user undid: never edited again.
let locks = [];

// ---------------------------------------------------------------- settings (localStorage)
const store = {
  get: (k, d) => { try { return localStorage.getItem("huardboard." + k) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem("huardboard." + k, v); } catch { /* private mode */ } },
};
$("auto").checked = store.get("auto", "1") === "1";
$("margin").value = store.get("margin", "3");
$("marginVal").textContent = $("margin").value;
$("gender").value = store.get("gender", "");
$("style").value = store.get("style", "keep");
$("quebec").value = store.get("quebec", "allow");

function settings() {
  return { margin: parseFloat($("margin").value), gender: $("gender").value || null, style: $("style").value,
           quebec: $("quebec").value, auto: $("auto").checked };
}
for (const id of ["gender", "style", "quebec"]) {
  $(id).addEventListener("change", () => { store.set(id, $(id).value); schedule(0); refreshReportModels(); });
}
$("auto").addEventListener("change", () => store.set("auto", $("auto").checked ? "1" : "0"));
$("margin").addEventListener("input", () => {
  $("marginVal").textContent = $("margin").value;
  store.set("margin", $("margin").value);
  schedule(0);
  refreshReportModels();
});

// ---------------------------------------------------------------- typing
function wordsIn(text, ranges) {
  const res = [];
  let i = 0;
  for (const m of text.matchAll(WORD_RE)) {
    const a = m.index, b = m.index + m[0].length;
    if (ranges.some(([s, e]) => a < e && s < b)) res.push({ i, w: m[0] });
    i++;
  }
  return res;
}

function changedRanges(segments, side) {
  const ranges = [];
  let pos = 0;
  for (const s of segments) {
    const piece = side === "from" && s.from !== undefined ? s.from : s.text;
    if (s.from !== undefined) ranges.push([pos, pos + piece.length]);
    pos += piece.length;
  }
  return ranges;
}

function liveLocks(text) {
  const words = [...text.matchAll(WORD_RE)].map((m) => m[0]);
  return locks.filter((l) => words[l.i] === l.w);
}

const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function render(res) {
  out.innerHTML = res.segments.map((s) => (s.from === undefined ? escapeHtml(s.text)
    : `<span class="fix" title="écrit : ${escapeHtml(s.from)}" data-from="${escapeHtml(s.from)}">${escapeHtml(s.text)}</span>`)).join("");
  $("edits").innerHTML = res.edits.map((e) =>
    `<li>${escapeHtml(e.from)} → <b>${escapeHtml(e.to)}</b> · ${e.kind} · +${e.gain}</li>`).join("");
  $("status").textContent = `${res.ms} ms`;
  renderSuggestions(res.suggestions, res.hints || []);
}

function renderSuggestions(words, hints) {
  sugBox.innerHTML = "";
  for (const h of hints) {  // suggest-only corrections: offered, never applied automatically
    const b = document.createElement("button");
    b.className = "chip hint"; b.textContent = h.to; b.title = `au lieu de « ${h.from} »`;
    b.onclick = () => {
      const v = input.value, i = v.lastIndexOf(h.from);
      if (i >= 0) {
        input.value = v.slice(0, i) + h.to + v.slice(i + h.from.length);
        locks.push(...wordsIn(input.value, [[i, i + h.to.length]]));
      }
      input.focus(); schedule(0);
    };
    sugBox.appendChild(b);
  }
  if (undo) {
    const b = document.createElement("button");
    b.className = "chip undo"; b.textContent = "↩ " + undo.word; b.title = "Annuler la correction";
    b.onclick = () => {
      input.value = undo.text;  // restore what was typed, and lock it
      locks = undo.locks.concat(wordsIn(undo.text, undo.ranges));
      undo = null; input.focus(); schedule(0);
    };
    sugBox.appendChild(b);
  }
  for (const w of words) {
    const b = document.createElement("button");
    b.className = "chip"; b.textContent = w;
    b.onclick = () => applySuggestion(w);
    sugBox.appendChild(b);
  }
}

function applySuggestion(w) {
  const v = input.value;
  const m = v.match(/[A-Za-zÀ-ÖØ-öø-ÿœŒ'-]+$/);
  input.value = (m ? v.slice(0, m.index) : v.replace(/\S$/, "$& ")) + w + " ";
  undo = null; lastKey = " ";
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  schedule(0);
}

async function send() {
  if (!engine) return;
  const text = input.value, id = ++seq;
  const atEnd = input.selectionStart === text.length;
  try {
    const st = settings();
    const res = await engine.handle(text, st, (locks = liveLocks(text)));
    if (id !== seq || input.value !== text) return;  // the user kept typing: a newer request follows
    $("error").textContent = "";
    // Like a keyboard: after a space or punctuation, replace the text with its correction.
    if (st.auto && /[\s.,!?;:]$/.test(lastKey) && res.corrected !== text && atEnd) {
      const changed = res.segments.filter((s) => s.from !== undefined).pop();
      undo = { text, after: res.corrected, word: changed ? changed.from.trim() : "", locks: locks.slice(),
               ranges: changedRanges(res.segments, "from") };
      input.value = res.corrected;
      locks.push(...wordsIn(res.corrected, changedRanges(res.segments, "to")));
      input.setSelectionRange(input.value.length, input.value.length);
    }
    render(res);
  } catch (e) {
    $("error").textContent = "Erreur : " + e.message;
  }
}

function schedule(ms) { clearTimeout(timer); timer = setTimeout(send, ms); }

input.addEventListener("input", (e) => {
  lastKey = e.data ?? (e.inputType === "insertLineBreak" ? "\n" : "");
  if (e.inputType && e.inputType.startsWith("delete")) undo = null;
  schedule(/[\s.,!?;:]$/.test(lastKey) ? 0 : 150);
});
$("copy").onclick = () => navigator.clipboard?.writeText(input.value);
$("clear").onclick = () => {
  input.value = ""; undo = null; locks = []; out.innerHTML = ""; $("edits").innerHTML = ""; input.focus(); schedule(0);
};
out.addEventListener("click", (e) => {
  const f = e.target.closest(".fix");
  if (f) $("status").textContent = "écrit : " + f.dataset.from;
});

// ---------------------------------------------------------------- reports
const KINDS = {
  false_fix: "Correction d'un texte qui était bon",
  missed: "Erreur pas corrigée",
  wrong_fix: "Mauvaise correction",
  other: "Autre (suggestion, idée…)",
};
let report = [];
try { report = JSON.parse(store.get("report", "[]")) || []; } catch { report = []; }
const saveReport = () => store.set("report", JSON.stringify(report));

async function modelOutput(text) {
  if (!engine || !text.trim()) return "";
  const res = await engine.handle(text.trimEnd() + " ", { ...settings() }, []);  // finish the last word too
  return res.corrected.trimEnd();
}

function renderReport() {
  const box = $("reportItems");
  box.innerHTML = "";
  report.forEach((item, idx) => {
    const div = document.createElement("div");
    div.className = "report-item";
    div.innerHTML = `
      <div class="row"><b>Cas ${idx + 1}</b>
        <select data-k="kind" aria-label="Type de problème">${Object.entries(KINDS).map(([k, v]) =>
          `<option value="${k}" ${item.kind === k ? "selected" : ""}>${v}</option>`).join("")}</select>
        <button class="btn" data-del type="button" aria-label="Retirer ce cas">✕</button></div>
      <label class="field"><span>Texte écrit (tel que tapé, avant correction)</span>
        <textarea data-k="text" rows="2" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"></textarea></label>
      <div class="field"><span>Résultat du modèle (avec tes réglages)</span><div class="model"></div></div>
      <label class="field"><span>Ce qui était attendu</span>
        <textarea data-k="expected" rows="2" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"></textarea></label>
      <label class="field"><span>Pourquoi (court, optionnel)</span>
        <input type="text" data-k="why" autocomplete="off" spellcheck="false"></label>`;
    div.querySelector('[data-k="text"]').value = item.text || "";
    div.querySelector('[data-k="expected"]').value = item.expected || "";
    div.querySelector('[data-k="why"]').value = item.why || "";
    div.querySelector(".model").textContent = item.model || "…";
    let t = null;
    div.querySelectorAll("[data-k]").forEach((el) => el.addEventListener("input", () => {
      item[el.dataset.k] = el.value;
      saveReport();
      if (el.dataset.k === "text") {
        clearTimeout(t);
        t = setTimeout(async () => {
          item.model = await modelOutput(item.text);
          div.querySelector(".model").textContent = item.model;
          saveReport();
        }, 500);
      }
    }));
    div.querySelector("[data-del]").onclick = () => { report.splice(idx, 1); saveReport(); renderReport(); };
    box.appendChild(div);
  });
  $("reportCount").textContent = report.length ? `(${report.length})` : "";
  $("sendReport").disabled = !report.length;
  $("clearReport").disabled = !report.length;
  $("sendReport").textContent = report.length > 1 ? `Envoyer les ${report.length} cas sur GitHub` : "Envoyer sur GitHub";
}

let refreshTimer = null;
function refreshReportModels() {  // settings changed: the model's results change too
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    for (const item of report) item.model = await modelOutput(item.text || "");
    saveReport();
    renderReport();
  }, 600);
}

async function addItem(text) {
  report.push({ kind: "missed", text, expected: "", why: "", model: await modelOutput(text) });
  saveReport();
  renderReport();
  $("reportPanel").open = true;
}
// right after an autocorrection, report what was typed before it
$("addCurrent").onclick = () => addItem(undo && input.value === undo.after ? undo.text : input.value);
$("addEmpty").onclick = () => addItem("");
$("clearReport").onclick = () => {
  if (!confirm("Vider le rapport ?")) return;
  report = []; saveReport(); renderReport(); $("reportMsg").textContent = "";
};

const fence = (s) => "```\n" + (s || "").replaceAll("```", "ʼʼʼ") + "\n```";

function issueBody() {
  const st = settings();
  const meta = engine?.meta || {};
  const parts = [`${report.length} cas signalé${report.length > 1 ? "s" : ""} depuis la démo.`, ""];
  report.forEach((item, i) => {
    parts.push(`### Cas ${i + 1} · ${KINDS[item.kind] || item.kind}`, "", "**Écrit**", fence(item.text),
      "**Modèle**", fence(item.model), "**Attendu**", fence(item.expected));
    if (item.why?.trim()) parts.push(`**Pourquoi** : ${item.why.trim()}`);
    parts.push("");
  });
  parts.push("<details><summary>Réglages</summary>", "", "```json", JSON.stringify({
    gender: st.gender, inclusive_style: st.style, quebec: st.quebec, margin: st.margin, autocorrect: st.auto,
    model: meta.run, model_sha256: meta.sha256, demo: DEMO_VERSION,
  }, null, 1), "```", "", "</details>");
  return parts.join("\n");
}

$("sendReport").onclick = async () => {
  const title = `[Rapport] ${report.length} cas : ${(report[0].text || "").slice(0, 50)}`;
  const body = issueBody();
  const base = `https://github.com/${REPO}/issues/new?title=${encodeURIComponent(title)}`;
  let url = `${base}&body=${encodeURIComponent(body)}`;
  if (url.length > MAX_ISSUE_URL) {
    try {
      await navigator.clipboard.writeText(body);
      url = `${base}&body=${encodeURIComponent("(Le rapport est long : colle-le ici, il est dans ton presse-papiers.)")}`;
      $("reportMsg").textContent = "Rapport copié : colle-le dans la page GitHub qui s'ouvre.";
    } catch {
      $("reportMsg").textContent = "Rapport trop long pour un lien : envoie moins de cas à la fois.";
      return;
    }
  } else {
    $("reportMsg").textContent = "Une page GitHub s'ouvre avec ton rapport : vérifie-le puis clique « Submit new issue ».";
  }
  window.open(url, "_blank", "noopener");
};

// ---------------------------------------------------------------- start
async function start() {
  renderReport();
  $("status").textContent = "chargement…";
  try {
    ort.env.wasm.wasmPaths = new URL("../vendor/ort/", import.meta.url).href;
    // threads need cross-origin isolation (coi-serviceworker.js adds the headers on GitHub Pages)
    const forced = +new URLSearchParams(location.search).get("threads");  // ?threads=1 to compare
    ort.env.wasm.numThreads = forced || (self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1);
    engine = await Engine.create(ort, new URL("../data", import.meta.url).href, (loaded, total) => {
      $("loadingBar").value = Math.min(1, loaded / total);
      $("loadingText").textContent = `Chargement du modèle : ${Math.round(loaded / 1e6)} / ${Math.round(total / 1e6)} Mo…`;
    }, (stage) => { $("loadingText").textContent = stage; });
    $("loading").hidden = true;
    input.disabled = false;
    input.focus();
    $("version").textContent = `· démo ${DEMO_VERSION}, modèle ${engine.meta.run} (${engine.meta.sha256})`;
    $("status").textContent = "prêt";
    if (report.length) refreshReportModels();
    schedule(0);
  } catch (e) {
    $("loadingText").textContent = "Le modèle n'a pas pu être chargé : " + e.message;
    $("status").textContent = "erreur";
  }
}
const t0 = performance.now();
start();
if (new URLSearchParams(location.search).has("selftest")) import("../tests/selftest.js").then((m) => m.run(t0));
