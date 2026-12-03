// 검색 평가: 정답 청크가 검색 결과 몇 위에 나오는지로 Recall@K와 MRR을 계산한다(LLM 없음).
// 실행: (app/에서) node eval-retrieval.mjs   → ../eval/retrieval_results.md
// 비교: 검색 방식(BM25만 / 임베딩만 / LMS 하이브리드 / RRF) × 별명·오타 처리(켬 / 끔). 자료는 기본 설정(출처 확실 자료만).
import { AutoTokenizer } from "@huggingface/transformers";
import * as ort from "onnxruntime-node";
import { readFileSync, writeFileSync } from "node:fs";
import { Bm25, hybridLms, hybridRrf, rewriteQuery, vectorSearch } from "./src/lib/search.ts";

const KS = [1, 3, 5, 10];
const tokenizer = await AutoTokenizer.from_pretrained("onnx-community/embeddinggemma-300m-ONNX");
const session = await ort.InferenceSession.create(".model-cache/model_no_gather_q4.onnx");
async function embed(text) {
  const enc = await tokenizer(["task: search result | query: " + text], { padding: true, truncation: true, max_length: 512 });
  const out = await session.run({
    input_ids: new ort.Tensor("int64", enc.input_ids.data, enc.input_ids.dims),
    attention_mask: new ort.Tensor("int64", enc.attention_mask.data, enc.attention_mask.dims),
  });
  const { data, dims } = out.last_hidden_state;
  const [, seq, dim] = dims;
  const v = new Float64Array(dim);
  let n = 0;
  for (let t = 0; t < seq; t++) {
    if (Number(enc.attention_mask.data[t]) === 0) continue;
    n++;
    for (let d = 0; d < dim; d++) v[d] += data[t * dim + d];
  }
  let norm = 0;
  for (let d = 0; d < dim; d++) { v[d] /= n; norm += v[d] * v[d]; }
  return Array.from(v, (x) => x / Math.sqrt(norm));
}

const all = JSON.parse(readFileSync("public/lol-docs.json", "utf-8"));
const docs = all.filter((c) => c.type !== "note" && c.url.startsWith("http"));
const bm25 = new Bm25(docs);
const aliases = JSON.parse(readFileSync("public/aliases.json", "utf-8"));
const set = JSON.parse(readFileSync("../eval/retrieval_set.json", "utf-8"));

/** 정답 규칙 → 정답 청크 ID 목록. 스킬은 합쳐진 청크도 있어 "이름 Q - " 표기로 찾는다. */
function goldIds(g) {
  if (g.id) return [g.id];
  if (g.idPrefix) return docs.filter((c) => c.id.startsWith(g.idPrefix) && (!g.lang || c.lang === g.lang)).map((c) => c.id);
  const [cid, key, lang] = g.skill;
  const name = aliases.names[cid][lang];
  return docs.filter((c) => c.type === "skill" && c.lang === lang && c.entities.includes(cid) && c.text.includes(`${name} ${key} - `)).map((c) => c.id);
}

const METHODS = {
  "BM25만": (q, qv) => bm25.search(q, 15),
  "임베딩만": (q, qv) => vectorSearch(docs, qv, 15),
  "LMS 하이브리드": (q, qv) => hybridLms(docs, bm25, q, qv).hits,
  "RRF": (q, qv) => hybridRrf(docs, bm25, q, qv).hits,
};

const rows = [];
const perQuestion = [];
for (const item of set) {
  const gold = goldIds(item.gold);
  if (!gold.length) throw new Error(`정답 청크를 찾지 못함: ${item.q}`);
  for (const aliasOn of [true, false]) {
    const q = aliasOn ? rewriteQuery(item.q, aliases).query : item.q;
    const qv = await embed(q);
    for (const [method, run] of Object.entries(METHODS)) {
      const ids = run(q, qv).map((h) => h.chunk.id);
      const rank = ids.findIndex((id) => gold.includes(id)) + 1; // 0이면 15위 안에 없음
      rows.push({ method, aliasOn, kind: item.kind, rank });
      if (method === "LMS 하이브리드" && aliasOn) perQuestion.push({ q: item.q, kind: item.kind, gold: gold.slice(0, 3), rank, top3: ids.slice(0, 3) });
    }
  }
}

function summary(filter) {
  const r = rows.filter(filter);
  const recall = KS.map((k) => (r.filter((x) => x.rank > 0 && x.rank <= k).length / r.length));
  const mrr = r.reduce((s, x) => s + (x.rank ? 1 / x.rank : 0), 0) / r.length;
  return [...recall.map((v) => v.toFixed(2)), mrr.toFixed(3)];
}
const lines = [
  `# 검색 평가 (질문 ${set.length}개, 자료: 출처 확실 자료 ${docs.length}개)`,
  "",
  "정답 청크가 검색 결과 K위 안에 있으면 Recall@K = 1. MRR은 정답의 첫 순위의 역수 평균(15위 밖이면 0). LLM을 쓰지 않아 매번 같은 결과가 나온다.",
  "",
  "| 검색 방식 | 별명·오타 처리 | Recall@1 | Recall@3 | Recall@5 | Recall@10 | MRR |",
  "|---|---|---|---|---|---|---|",
];
for (const method of Object.keys(METHODS)) {
  for (const aliasOn of [true, false]) {
    lines.push(`| ${method} | ${aliasOn ? "켬" : "끔"} | ${summary((x) => x.method === method && x.aliasOn === aliasOn).join(" | ")} |`);
  }
}
const kinds = [...new Set(set.map((s) => s.kind))];
lines.push("", "## 질문 종류별 (LMS 하이브리드)", "", "| 종류 | 질문 수 | 별명·오타 켬 Recall@5 | 끔 Recall@5 |", "|---|---|---|---|");
for (const k of kinds) {
  const n = set.filter((s) => s.kind === k).length;
  const on = summary((x) => x.method === "LMS 하이브리드" && x.aliasOn && x.kind === k)[2];
  const off = summary((x) => x.method === "LMS 하이브리드" && !x.aliasOn && x.kind === k)[2];
  lines.push(`| ${k} | ${n} | ${on} | ${off} |`);
}
lines.push("", "## 질문별 (LMS 하이브리드, 별명·오타 켬)", "", "| 질문 | 종류 | 정답 순위 | 상위 3개 |", "|---|---|---|---|");
for (const p of perQuestion) lines.push(`| ${p.q} | ${p.kind} | ${p.rank || "15위 밖"} | ${p.top3.join(", ")} |`);
writeFileSync("../eval/retrieval_results.md", lines.join("\n") + "\n");
console.log(lines.slice(4, 4 + 2 + Object.keys(METHODS).length * 2).join("\n"));
