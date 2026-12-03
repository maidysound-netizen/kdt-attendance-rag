// KDT 출결 규정 안내 — 화면
// 질문 → 검색(임베딩, 안 되면 BM25) → 프롬프트 → 스트리밍 답변 → 출처 → 자동 판정 → 사람 피드백
const $ = (id) => document.getElementById(id);
let controller = null;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// ---------- 설정 ----------
function fillSettings() {
  for (const k of ["preset", "baseUrl", "model", "apiKey", "embedUrl"]) $(k).value = settings[k] || "";
}
$("settingsBtn").onclick = () => { fillSettings(); $("settings").showModal(); };
$("preset").onchange = () => {
  const p = PRESETS[$("preset").value];
  $("baseUrl").value = p.baseUrl; $("model").value = p.model; $("apiKey").value = p.apiKey;
};
$("saveSettings").onclick = () => {
  settings = {
    preset: $("preset").value,
    baseUrl: $("baseUrl").value.trim().replace(/\/$/, ""),
    model: $("model").value.trim(),
    apiKey: $("apiKey").value.trim(),
    embedUrl: $("embedUrl").value.trim().replace(/\/$/, ""),
  };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  hideBanner();
  setStatus("설정을 저장했습니다");
};

// ---------- 상태 ----------
function setStatus(t) { $("status").textContent = t; }
function showBanner(text, retry) {
  $("bannerText").textContent = text;
  $("banner").hidden = false;
  $("retryBtn").onclick = () => { hideBanner(); retry && retry(); };
}
function hideBanner() { $("banner").hidden = true; }

async function init() {
  try {
    await loadStore();
    setStatus(`조문 ${store.items.length}개 · ${store.built_at} 확인`);
  } catch {
    showBanner("자료 파일(data/vectors.json)을 불러오지 못했습니다.", init);
  }
}

// ---------- 출처 ----------
function openSource(it) {
  $("srcMeta").textContent = `${it.source} · ${it.checked_at} 확인`;
  $("srcTitle").textContent = it.section;
  $("srcText").textContent = it.text;
  $("srcLink").href = it.url;
  $("srcDialog").showModal();
}

// 답변의 [KDT-00n] 을 각주 번호로 바꿔 그린다. 처음 인용된 순서대로 1, 2, 3…
function renderAnswer(node, text, byId, order) {
  node.textContent = "";
  let last = 0;
  for (const m of text.matchAll(/\[(KDT-\d{3})\]/g)) {
    node.append(text.slice(last, m.index).replace(/\s+$/, ""));
    const it = byId.get(m[1]);
    if (it) {
      if (!order.includes(it.id)) order.push(it.id);
      const n = order.indexOf(it.id) + 1;
      const s = el("button", "fn", String(n));
      s.type = "button";
      s.title = it.section;
      s.onclick = () => openSource(it);
      node.append(s);
    }
    last = m.index + m[0].length;
  }
  node.append(text.slice(last));
}

function verdict(row, j) {
  row.querySelector(".verdict")?.remove();
  const v = el("div", "verdict");
  let cls = "pending", label = "판정 중";
  if (j?.error) { cls = "bad"; label = "판정 실패"; }
  else if (j?.refusal) { cls = "refuse"; label = "자료 없음 · 답변 거절"; }
  else if (j && j.grounded && j.noHalluc !== false && j.cited !== false) { cls = "ok"; label = "근거 일치"; }
  else if (j) { cls = "weak"; label = "근거 약함"; }
  v.classList.add(cls);
  v.append(el("span", "dot"), el("span", "label", label));
  if (j && !j.error && j.score) v.append(el("span", "score num", `${j.score}/5`));
  if (j) v.append(el("span", "comment", j.error || j.comment || ""));
  row.prepend(v);
}

function saveRecord(record) {
  const all = JSON.parse(localStorage.getItem(FB_KEY) || "[]");
  const i = all.findIndex((x) => x.at === record.at);
  i >= 0 ? (all[i] = record) : all.push(record);
  localStorage.setItem(FB_KEY, JSON.stringify(all));
}

function feedbackUI(record) {
  const box = el("div", "fb");
  box.append(el("span", "mono muted", "도움이 됐나요"));
  const mk = (v, t) => {
    const b = el("button", "pill", t);
    b.type = "button";
    b.setAttribute("aria-pressed", "false");
    b.onclick = () => {
      record.thumb = v;
      box.querySelectorAll(".pill").forEach((p) => p.setAttribute("aria-pressed", String(p === b)));
      saveRecord(record);
    };
    return b;
  };
  box.append(mk("up", "예"), mk("down", "아니요"));
  return box;
}

$("exportBtn").onclick = () => {
  const blob = new Blob([localStorage.getItem(FB_KEY) || "[]"], { type: "application/json" });
  const a = el("a"); a.href = URL.createObjectURL(blob); a.download = `feedback-${Date.now()}.json`; a.click();
};

// ---------- 질문 ----------
async function ask(q) {
  if (!store) return showBanner("자료를 아직 불러오지 못했습니다.", init);
  document.querySelector(".intro")?.remove();

  const turn = el("article", "turn");
  turn.append(el("h2", "question", q));
  const trace = el("div", "trace mono");
  const tSearch = el("span", "step active", "조문 검색");
  const tGen = el("span", "step", "답변 생성");
  const tJudge = el("span", "step", "자동 판정");
  trace.append(tSearch, el("span", "sep", "—"), tGen, el("span", "sep", "—"), tJudge);
  const answer = el("div", "answer streaming");
  const sources = el("ol", "sources");
  const row = el("div", "row");
  turn.append(trace, answer, sources, row);
  $("chat").append(turn);
  turn.scrollIntoView({ behavior: "smooth", block: "start" });

  $("sendBtn").hidden = true; $("stopBtn").hidden = false;
  controller = new AbortController();
  let text = "";
  try {
    const ret = await retrieve(q);
    const byId = new Map(ret.hits.map((h) => [h.it.id, h.it]));
    tSearch.classList.replace("active", "done");
    tSearch.textContent = `조문 검색 ${ret.hits.length}건 · ${ret.mode === "embedding" ? "임베딩" : "키워드(BM25)"}${ret.weak ? " · 관련도 낮음" : ""}`;
    tGen.classList.add("active");

    const order = [];
    if (outOfScope(q)) {
      text = SCOPE_MSG; // 개별 법률 판단 질문은 모델에 맡기지 않고 정해진 문장으로 안내
      renderAnswer(answer, text, byId, order);
    } else if (ret.weak && ret.mode === "embedding") {
      text = REFUSE_MSG; // 관련 조문이 없으면 모델이 억지로 엮지 않도록 코드에서 거절
      renderAnswer(answer, text, byId, order);
    } else {
      for await (const d of streamChat(buildMessages(q, ret), controller.signal)) {
        text += d;
        order.length = 0;
        renderAnswer(answer, numToIds(stripThink(text), ret), byId, order);
      }
      text = numToIds(stripThink(text), ret);
    }
    answer.classList.remove("streaming");
    tGen.classList.replace("active", "done");

    // 출처: 답에 인용된 조문을 각주 순서대로, 그 밖에 검색된 조문은 흐리게
    const rest = ret.hits.map((h) => h.it.id).filter((id) => !order.includes(id));
    for (const [i, id] of [...order, ...rest].entries()) {
      const it = byId.get(id);
      const li = el("li", i < order.length ? "cited" : "uncited");
      const b = el("button", "src");
      b.type = "button";
      b.append(el("span", "n num", i < order.length ? String(i + 1).padStart(2, "0") : "··"),
        el("span", "t", it.section),
        el("span", "s num", (ret.hits.find((h) => h.it.id === id).score).toFixed(3)));
      b.onclick = () => openSource(it);
      li.append(b);
      sources.append(li);
    }

    const record = { at: new Date().toISOString(), q, answer: text, retrieved: ret.hits.map((h) => [h.it.id, +h.score.toFixed(3)]), mode: ret.mode, model: settings.model };
    row.append(feedbackUI(record));
    verdict(row, null);
    tJudge.classList.add("active");
    try { record.judge = await judge(q, text, ret); }
    catch (e) { record.judge = { error: `판정 실패: ${e.message}` }; }
    tJudge.classList.replace("active", "done");
    verdict(row, record.judge);
    saveRecord(record);
  } catch (e) {
    answer.classList.remove("streaming");
    trace.querySelectorAll(".active").forEach((s) => s.classList.replace("active", "fail"));
    if (e.name === "AbortError") {
      answer.append(el("p", "muted", "— 멈췄습니다"));
    } else {
      if (!text) answer.append(el("p", "muted", "답변을 받지 못했습니다."));
      showBanner(`답변 서버에 연결하지 못했습니다 (${e.message}). 연결 설정을 확인하거나 다시 시도해 주세요.`, () => { turn.remove(); ask(q); });
    }
  } finally {
    $("sendBtn").hidden = false; $("stopBtn").hidden = true; controller = null;
  }
}

$("stopBtn").onclick = () => controller?.abort();
$("ask").onsubmit = (e) => {
  e.preventDefault();
  const q = $("q").value.trim();
  if (q && !controller) { $("q").value = ""; autosize(); ask(q); }
};
const autosize = () => { const t = $("q"); t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight, 160) + "px"; };
$("q").addEventListener("input", autosize);
$("q").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("ask").requestSubmit(); }
});
document.querySelectorAll(".ex").forEach((b) => (b.onclick = () => ask(b.textContent)));

init();
