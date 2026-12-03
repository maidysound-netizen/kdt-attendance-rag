// RAG 핵심: 설정 · 검색 · 프롬프트 · LLM 호출 · 판정. 화면은 app.js
const PRESETS = {
  colab: { baseUrl: "https://gaming-finlike-directive.ngrok-free.dev/v1", model: "", apiKey: "EMPTY" },
  ollama: { baseUrl: "http://localhost:11434/v1", model: "", apiKey: "" },
  custom: { baseUrl: "", model: "", apiKey: "" },
};
const DEFAULTS = { preset: "colab", ...PRESETS.colab, embedUrl: "http://localhost:11434" };
const SETTINGS_KEY = "kdt-settings";
const FB_KEY = "kdt-feedback";

// 검색 설정
const TOP_K = 4;
// 임베딩 코사인 1등 점수가 이보다 낮으면 '근거 약함'.
// 2026-12-03 측정: 범위 안 질문 최저 0.634, 범위 밖 질문 최고 0.589
const WEAK = 0.61;
const BM25_WEAK = 6;
const NO_THINK = { chat_template_kwargs: { enable_thinking: false } };

const CONTACT = "고용노동부 고객상담센터(국번 없이 1350)나 관할 고용센터";
const SCOPE_MSG = `이 챗봇은 개별 사안의 법률 판단이나 특정 훈련기관 평가는 하지 않습니다. 본인 사안은 ${CONTACT}에 문의해 주세요.`;
const REFUSE_MSG = `수집한 운영규정 조문에서 찾지 못했습니다. ${CONTACT}에 문의해 주세요.`;

let store = null;
let bm25 = null;
let settings = loadSettings();

function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}") }; }
  catch { return { ...DEFAULTS }; }
}

// ---------- 검색 ----------
async function embedQuery(q) {
  const r = await fetch(`${settings.embedUrl}/api/embed`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: store.model, input: [store.query_prefix + q] }),
  });
  if (!r.ok) throw new Error(`임베딩 서버 ${r.status}`);
  const v = (await r.json()).embeddings[0];
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}

function tokens(s) {
  // 띄어쓰기 단어 + 한글 두 글자씩(바이그램): 조사 차이를 줄인다
  const words = s.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const out = [];
  for (const w of words) {
    out.push(w);
    if (/[가-힣]/.test(w)) for (let i = 0; i < w.length - 1; i++) out.push(w.slice(i, i + 2));
  }
  return out;
}
function buildBM25(items) {
  const docs = items.map((it) => tokens(`${it.section} ${it.text}`));
  const df = new Map();
  docs.forEach((d) => new Set(d).forEach((t) => df.set(t, (df.get(t) || 0) + 1)));
  const avg = docs.reduce((a, d) => a + d.length, 0) / docs.length;
  return { docs, df, avg, N: docs.length };
}
function bm25Score(q) {
  const { docs, df, avg, N } = bm25, k1 = 1.2, b = 0.75, qt = tokens(q);
  return docs.map((d) => {
    const tf = new Map(); d.forEach((t) => tf.set(t, (tf.get(t) || 0) + 1));
    return qt.reduce((s, t) => {
      const f = tf.get(t); if (!f) return s;
      const idf = Math.log(1 + (N - df.get(t) + 0.5) / (df.get(t) + 0.5));
      return s + idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * d.length / avg));
    }, 0);
  });
}

async function loadStore(url = "data/vectors.json") {
  const r = await fetch(url, { cache: "no-cache" });
  if (!r.ok) throw new Error(r.status);
  store = await r.json();
  bm25 = buildBM25(store.items);
  return store;
}

// 임베딩 검색, 실패하면 BM25 키워드 검색으로 대신한다
async function retrieve(q, k = TOP_K) {
  let scores, mode, top;
  try {
    const qv = await embedQuery(q);
    scores = store.items.map((it) => it.embedding.reduce((s, x, i) => s + x * qv[i], 0));
    mode = "embedding";
    top = Math.max(...scores);
  } catch {
    scores = bm25Score(q);
    mode = "bm25";
    top = Math.max(...scores);
  }
  const hits = store.items.map((it, i) => ({ it, score: scores[i] }))
    .sort((a, b) => b.score - a.score).slice(0, k);
  const weak = mode === "embedding" ? top < WEAK : top < BM25_WEAK;
  return { mode, hits, weak, top };
}

// ---------- 프롬프트 ----------
function todayKST() {
  return new Date().toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "long", day: "numeric" });
}
function outOfScope(q) {
  return /(고소|고발|소송|변호사|손해\s*배상|법적\s*(대응|조치)|불법인가|이길\s*수)/.test(q);
}
// 답변의 [1] 같은 번호를 실제 조각 id로 바꾼다
function numToIds(text, ret) {
  return text.replace(/\[(\d)(?:\s*,\s*(\d))*\]/g, (m) =>
    m.slice(1, -1).split(",").map((n) => ret.hits[+n.trim() - 1] ? `[${ret.hits[+n.trim() - 1].it.id}]` : "").join(""));
}

function buildMessages(q, ret) {
  const evidence = ret.hits.map((h, i) => `[${i + 1}] ${h.it.section}\n${h.it.text}`).join("\n\n");
  const system = `너는 K-디지털 트레이닝(KDT) 훈련생에게 국민내일배움카드 운영규정을 안내하는 챗봇이다. 오늘은 ${todayKST()}이다.

규칙
1. 자료에 적힌 내용만 쓴다. 자료에 없는 수치·절차·기관을 만들지 않는다.
2. 모든 문장 끝에 근거 자료 번호를 대괄호로 붙인다. 예: "훈련장려금은 단위기간 출석률이 80% 이상이어야 지급됩니다 [1]."
3. 수치(%, 일, 시간)는 자료 그대로 옮긴다.
4. 규정을 설명할 뿐, 질문한 사람의 개별 사안이 어떻게 될지 단정하지 않는다.
5. 3~5문장, 존댓말로 쓴다. 자료를 그대로 붙여 넣지 말고 질문에 맞게 풀어 쓴다.
6. 질문과 관계있는 자료가 하나도 없을 때만 다음 문장 하나를 쓰고 끝낸다: "${REFUSE_MSG}"${ret.weak ? "\n\n참고: 이번에는 자료의 관련도가 낮다. 질문과 관계있는 자료가 정말 없으면 6번 문장만 쓴다." : ""}`;
  return [
    { role: "system", content: system },
    { role: "user", content: `자료\n\n${evidence}\n\n질문: ${q}` },
  ];
}

// ---------- LLM 호출 ----------
function headers() {
  const h = { "Content-Type": "application/json", "ngrok-skip-browser-warning": "1" };
  if (settings.apiKey) h.Authorization = `Bearer ${settings.apiKey}`;
  return h;
}
async function resolveModel() {
  if (settings.model) return settings.model;
  const r = await fetch(`${settings.baseUrl}/models`, { headers: headers() });
  if (!r.ok) throw new Error(`모델 목록 ${r.status}`);
  const id = (await r.json()).data?.[0]?.id;
  if (!id) throw new Error("서버에 모델이 없습니다");
  settings.model = id;
  return id;
}
async function* streamChat(messages, signal) {
  const model = await resolveModel();
  const r = await fetch(`${settings.baseUrl}/chat/completions`, {
    method: "POST", headers: headers(), signal,
    body: JSON.stringify({ model, messages, stream: true, temperature: 0.2, max_tokens: 700, ...NO_THINK }),
  });
  if (!r.ok || !r.body) throw new Error(`답변 서버 ${r.status}`);
  const reader = r.body.getReader(), dec = new TextDecoder();
  let buf = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n"); buf = lines.pop();
    for (const line of lines) {
      const s = line.trim();
      if (!s.startsWith("data:")) continue;
      const data = s.slice(5).trim();
      if (data === "[DONE]") return;
      try { const d = JSON.parse(data).choices?.[0]?.delta?.content; if (d) yield d; } catch {}
    }
  }
}
async function chatOnce(messages, maxTokens = 400, extra = {}) {
  const model = await resolveModel();
  const r = await fetch(`${settings.baseUrl}/chat/completions`, {
    method: "POST", headers: headers(),
    body: JSON.stringify({ model, messages, stream: false, temperature: 0, max_tokens: maxTokens, ...NO_THINK, ...extra }),
  });
  if (!r.ok) throw new Error(`판정 서버 ${r.status}`);
  return (await r.json()).choices[0].message.content || "";
}
const stripThink = (t) => t.replace(/<think>[\s\S]*?(<\/think>|$)/g, "").trimStart();

// ---------- 판정 (LLM-as-a-Judge) ----------
async function judge(q, answer, ret) {
  const ev = ret.hits.map((h) => `[${h.it.id}] ${h.it.text}`).join("\n");
  const msg = [
    { role: "system", content: "너는 RAG 답변 채점기다. JSON 한 개만 출력한다. 다른 말은 쓰지 않는다." },
    { role: "user", content: `질문: ${q}\n\n근거:\n${ev}\n\n답변:\n${answer}\n\n다음 형식으로 판정하라.
{"grounded": 답변의 주요 내용이 근거로 뒷받침되면 true, "noHalluc": 근거에 없는 수치·절차를 지어내지 않았으면 true, "cited": 답변의 [id]가 실제 근거 id와 맞으면 true, "refusal": 자료에 없다며 답을 거절했으면 true, "score": 1~5 정수, "comment": "한국어 한 문장"}` },
  ];
  const raw = stripThink(await chatOnce(msg, 400, { response_format: { type: "json_object" } }));
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("판정 결과가 JSON이 아닙니다");
  return JSON.parse(m[0]);
}
