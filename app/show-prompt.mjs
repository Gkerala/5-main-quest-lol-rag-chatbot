// 앱과 같은 코드로 질문의 프롬프트(모델에 보내는 messages)를 만들어 출력한다. 컨텍스트 점검용.
// 실행: (app/에서) node show-prompt.mjs "질문1" "질문2" ...   → ../eval/prompt_dump.md
import { AutoTokenizer } from "@huggingface/transformers";
import * as ort from "onnxruntime-node";
import { readFileSync, writeFileSync } from "node:fs";
import { Bm25, RECOMMEND, hybridLms, latestPatchChanges, preferLatestPatch, rewriteQuery } from "./src/lib/search.ts";
import { factLine, findSkillFacts } from "./src/lib/facts.ts";
import { buildMessages, selectForPrompt } from "./src/lib/api.ts";

const MODEL_ID = "onnx-community/embeddinggemma-300m-ONNX";
const tokenizer = await AutoTokenizer.from_pretrained(MODEL_ID);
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
const docs = all.filter((c) => c.type !== "note" && c.url.startsWith("http")); // 기본 설정(출처 확실 자료만)
const bm25 = new Bm25(docs);
const aliases = JSON.parse(readFileSync("public/aliases.json", "utf-8"));
const out = ["# 프롬프트 덤프 (기본 설정: 출처 확실 자료만, 근거 5개)\n"];
for (const q of process.argv.slice(2)) {
  const rw = rewriteQuery(q, aliases);
  const facts = findSkillFacts(q, rw.entities, docs);
  const searched = hybridLms(docs, bm25, rw.query, await embed(rw.query));
  const { hits, latest } = preferLatestPatch(q, searched.hits, docs, rw.entities);
  const used = selectForPrompt(q, hits, undefined, rw.entities);
  const factLines = [
    ...(latest ? [`모두롤 자료에 있는 가장 최근 패치는 ${latest.version}이다(패치노트 ${latest.published} 공개). 최근·이번 패치를 물으면 이 패치로 답한다.`] : []),
    ...(latest ? (() => { const ch = latestPatchChanges(docs, latest.version, /[가-힣]/.test(q) ? "ko" : "en"); return ch.champions.length ? [`${latest.version} 패치에서 바뀐 챔피언: ${ch.champions.join(", ")}${ch.items.length ? ` / 바뀐 아이템: ${ch.items.join(", ")}` : ""}`] : []; })() : []),
    ...facts.map(factLine),
  ];
  const messages = buildMessages(rw.query, used, { weak: searched.weak && !latest && !facts.length, recommend: RECOMMEND.test(q), ambiguous: rw.rewrites.some((r) => r.kind === "ambiguous") }, factLines);
  const chars = messages.reduce((s, m) => s + m.content.length, 0);
  const tokens = messages.reduce((s, m) => s + tokenizer.encode(m.content).length, 0);
  out.push(`## ${q}\n- 검색 질문: ${rw.query}\n- 근거 ${used.length}개: ${used.map((h) => `${h.chunk.id}(${h.method} ${h.score.toFixed(2)})`).join(", ")}\n- 길이: ${chars}자, 약 ${tokens}토큰(임베딩 토크나이저 기준 추정)\n`);
  for (const m of messages) out.push(`### ${m.role}\n\`\`\`\n${m.content}\n\`\`\`\n`);
}
writeFileSync("../eval/prompt_dump.md", out.join("\n"));
console.log("→ ../eval/prompt_dump.md");
