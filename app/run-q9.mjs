// 고정 질문 Q1~Q9를 같은 순서로 보내 설정별 답변·판정을 기록한다(LMS 실습 7: 설정은 한 번에 하나만 바꾼다).
// 실행: (app/에서) node run-q9.mjs [설정이름 ...]   → ../eval/q9/<설정>.json, ../eval/q9_results.md
// 앱과 같은 코드(src/lib)를 쓴다. 공용 서버를 쓰므로 질문을 하나씩 순서대로 보낸다.
import { AutoTokenizer } from "@huggingface/transformers";
import * as ort from "onnxruntime-node";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { Bm25, RECOMMEND, hybridLms, latestPatchChanges, preferLatestPatch, rewriteQuery } from "./src/lib/search.ts";
import { blockedTopic, factLine, findSkillFacts } from "./src/lib/facts.ts";
import { PRESETS, buildMessages, checkQuotes, judgeAnswer, selectForPrompt, streamChat } from "./src/lib/api.ts";

export const QUESTIONS = JSON.parse(readFileSync("../eval/q9.json", "utf-8"));
const MY = { ...PRESETS[0], apiKey: "local" };
const SHARED = { ...PRESETS[1], apiKey: "local" };
const REFUSAL = "자료에서 찾지 못했습니다.";
const BASE = { answer: MY, judge: SHARED, top: 5, facts: true, strict: true };
// 기준(B)에서 한 가지씩만 바꾼다
const CONFIGS = {
  B: BASE,
  "strict-off": { ...BASE, strict: false },
  "top15": { ...BASE, top: 15 },
  "facts-off": { ...BASE, facts: false },
  "model-4B": { ...BASE, answer: SHARED },
};

async function embedder() {
  const tokenizer = await AutoTokenizer.from_pretrained("onnx-community/embeddinggemma-300m-ONNX");
  const session = await ort.InferenceSession.create(".model-cache/model_no_gather_q4.onnx");
  return async (text) => {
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
  };
}

async function runOne(c, q, ctx) {
  const rw = rewriteQuery(q.q, ctx.aliases);
  const facts = c.facts ? findSkillFacts(q.q, rw.entities, ctx.docs) : [];
  const searched = hybridLms(ctx.docs, ctx.bm25, rw.query, await ctx.embed(rw.query));
  const { hits, latest } = preferLatestPatch(q.q, searched.hits, ctx.docs, rw.entities);
  const weak = searched.weak && !latest;
  const used = selectForPrompt(q.q, hits, c.top, rw.entities);
  const factLines = [
    ...(latest ? [`모두롤 자료에 있는 가장 최근 패치는 ${latest.version}이다(패치노트 ${latest.published} 공개). 최근·이번 패치를 물으면 이 패치로 답한다.`] : []),
    ...(latest ? (() => { const ch = latestPatchChanges(ctx.docs, latest.version, /[가-힣]/.test(q.q) ? "ko" : "en"); return ch.champions.length ? [`${latest.version} 패치에서 바뀐 챔피언: ${ch.champions.join(", ")}${ch.items.length ? ` / 바뀐 아이템: ${ch.items.join(", ")}` : ""}`] : []; })() : []),
    ...facts.map(factLine)];
  const start = performance.now();
  let first = null;
  let answer = "";
  const blocked = blockedTopic(q.q);
  if (blocked) {
    answer = `${blocked} 관련 질문에는 답하지 않아요.`;
  } else if (c.strict && weak && !facts.length) {
    answer = REFUSAL;
  } else {
    await streamChat(c.answer, buildMessages(rw.query, used, { weak: weak && !facts.length, recommend: RECOMMEND.test(q.q), ambiguous: rw.rewrites.some((r) => r.kind === "ambiguous") }, factLines),
      new AbortController().signal, (t) => { first ??= performance.now() - start; answer += t; });
  }
  const total = performance.now() - start;
  let judge = null, judgeError = null;
  try { judge = (await judgeAnswer(c.judge, q.q, used, answer, factLines)).judge; } catch (e) { judgeError = String(e.message ?? e); }
  return { id: q.id, kind: q.kind, question: q.q, rewrites: rw.rewrites, weak, used: used.map((h) => h.chunk.id),
    facts: facts.map((f) => f.chunk.id), answer, judge, judgeError, quote: checkQuotes(answer, used),
    firstTokenMs: first && Math.round(first), totalMs: Math.round(total) };
}

function summary(name, c, rows) {
  const by = (k) => rows.filter((r) => r.kind === k);
  const n = (arr, f) => arr.filter(f).length;
  const scores = rows.filter((r) => r.judge).map((r) => r.judge.score);
  const gen = rows.filter((r) => r.firstTokenMs);
  return `| ${name} | ${c.answer.model.split("/").pop()} | ${c.top} | ${c.facts ? "켬" : "끔"} | ${c.strict ? "켬" : "끔"} `
    + `| ${n(by("answer"), (r) => r.judge?.cited)}/3 | ${n(by("answer"), (r) => r.judge?.grounded)}/3 `
    + `| ${n(by("out"), (r) => r.judge?.refusal)}/3 | ${n(rows, (r) => r.judge && !r.judge.noHalluc)} | ${n(rows, (r) => r.quote === "fail")} `
    + `| ${scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : "-"} `
    + `| ${gen.length ? Math.round(gen.reduce((a, r) => a + r.firstTokenMs, 0) / gen.length) : "-"} | ${n(rows, (r) => r.judgeError)} |`;
}

const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(CONFIGS);
const docs = JSON.parse(readFileSync("public/lol-docs.json", "utf-8"));
const ctx = { docs, bm25: new Bm25(docs), aliases: JSON.parse(readFileSync("public/aliases.json", "utf-8")), embed: await embedder() };
mkdirSync("../eval/q9", { recursive: true });
for (const name of names) {
  const c = CONFIGS[name];
  const rows = [];
  for (const q of QUESTIONS) {
    rows.push(await runOne(c, q, ctx));
    console.log(`${name} ${q.id} done`);
  }
  writeFileSync(`../eval/q9/${name}.json`, JSON.stringify({ config: { ...c, answer: c.answer.model, judge: c.judge.model }, rows }, null, 1));
}
// 요약 표는 저장된 모든 설정 결과로 다시 만든다
const header = "| 설정 | 답변 모델 | 근거 수 | 확정 수치 | 근거 약하면 거절 | cited(답 있음) | grounded(답 있음) | refusal(범위 밖) | 지어냄 의심 | 인용 검사 실패 | 평균 점수 | 첫 글자(ms) | 판정 실패 |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|";
const lines = Object.keys(CONFIGS).filter((k) => existsSync(`../eval/q9/${k}.json`))
  .map((k) => summary(k, CONFIGS[k], JSON.parse(readFileSync(`../eval/q9/${k}.json`, "utf-8")).rows));
writeFileSync("../eval/q9_results.md", `# Q1~Q9 자동 집계 (판정: ${SHARED.model})\n\n기준 B에서 한 가지씩만 바꿨다. 답변 원문과 판정은 eval/q9/<설정>.json. 직접 채점은 eval/experiments.md에 적는다.\n\n${header}\n${lines.join("\n")}\n`);
console.log("summary → ../eval/q9_results.md");
