// Loaded by the page itself with ?selftest (no iframe): types sentences like a phone
// keyboard and posts what the page shows to /result (tests/serve.py).
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function run(t0) {
  const res = { ok: true, steps: [], isolated: self.crossOriginIsolated };
  try {
    while ($("input").disabled) {  // enabled once the model is ready
      if ($("status").textContent === "erreur") throw new Error($("loadingText").textContent);
      if (performance.now() - t0 > 120000) throw new Error("timeout: " + $("loadingText").textContent);
      await sleep(200);
    }
    res.ready_ms = Math.round(performance.now() - t0);
    const type = async (text) => {
      const input = $("input");
      input.value = "";
      for (const ch of text) {
        input.value += ch;
        input.setSelectionRange(input.value.length, input.value.length);
        input.dispatchEvent(new InputEvent("input", { data: ch, inputType: "insertText" }));
        await sleep(30);
      }
      const s0 = performance.now();
      let last = "";
      for (;;) {
        await sleep(300);
        const cur = $("input").value + "|" + $("corrected").textContent;
        if (cur === last && /ms$/.test($("status").textContent)) break;
        last = cur;
        if (performance.now() - s0 > 30000) break;
      }
      return { typed: text, field: $("input").value, corrected: $("corrected").textContent,
               suggestions: [...document.querySelectorAll("#suggestions .chip")].map((b) => b.textContent),
               edits: [...document.querySelectorAll("#edits li")].map((li) => li.textContent), status: $("status").textContent };
    };
    res.steps.push(await type("Il la deja fait ce matin. "));
    res.steps.push(await type("Je vais a la plage demain, tu veux venir? "));
    res.steps.push(await type("Le bato est au quai "));
    $("addCurrent").click();
    await sleep(2000);
    res.report_items = document.querySelectorAll(".report-item").length;
    res.report_model = document.querySelector(".report-item .model")?.textContent;
  } catch (e) {
    res.ok = false;
    res.error = String(e && e.stack || e);
  }
  res.isolated = self.crossOriginIsolated;
  // The console line lets a headless browser check the live site, where /result does not exist.
  console.log("SELFTEST " + JSON.stringify(res));
  try {
    await fetch("/result", { method: "POST", body: JSON.stringify(res) });
  } catch (e) { /* no tests/serve.py */ }
}
