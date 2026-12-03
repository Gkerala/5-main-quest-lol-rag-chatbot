// 질문별 검색 결과(청크 ID, 점수, 방식)를 출력한다. LMS check-retrieval과 같은 역할.
// 실행: (app/에서) node check-retrieval.mjs [--hybrid|--rrf] "질문1" "질문2" ...
//       node check-retrieval.mjs --compare "앱에 보낸 질문"   (public/question-vector.json과 Node 벡터의 코사인)
import { AutoTokenizer } from "@huggingface/transformers";
import * as ort from "onnxruntime-node";
import { readFileSync } from "node:fs";
import { Bm25, hybridLms, hybridRrf, rewriteQuery, vectorSearch } from "./src/lib/search.ts";

const MODEL_ID = "onnx-community/embeddinggemma-300m-ONNX";
const QUERY_PREFIX = "task: search result | query: "; // src/lib/embedding.ts와 같아야 한다

async function embedder() {
  const tokenizer = await AutoTokenizer.from_pretrained(MODEL_ID);
  const session = await ort.InferenceSession.create(".model-cache/model_no_gather_q4.onnx");
  return async (text) => {
    const enc = await tokenizer([QUERY_PREFIX + text], { padding: true, truncation: true, max_length: 512 });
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
    const norm = Math.hypot(...v.map((x) => x / n));
    return Array.from(v, (x) => x / n / norm);
  };
}

const args = process.argv.slice(2);
const mode = args[0]?.startsWith("--") ? args.shift() : "--vector";
const embed = await embedder();

if (mode === "--compare") {
  const browser = JSON.parse(readFileSync("public/question-vector.json", "utf-8"));
  const node = await embed(args[0]);
  console.log("cosine(browser, node) =", node.reduce((s, x, i) => s + x * browser[i], 0).toFixed(4));
  process.exit(0);
}

const docs = JSON.parse(readFileSync("public/lol-docs.json", "utf-8"));
const aliases = JSON.parse(readFileSync("public/aliases.json", "utf-8"));
const bm25 = new Bm25(docs);
for (const q of args) {
  const rw = rewriteQuery(q, aliases);
  const qv = await embed(rw.query);
  console.log(`\n### ${q}${rw.rewrites.length ? `  →  ${rw.query}` : ""}`);
  const result = mode === "--hybrid" ? hybridLms(docs, bm25, rw.query, qv)
    : mode === "--rrf" ? hybridRrf(docs, bm25, rw.query, qv)
    : { hits: vectorSearch(docs, qv, 11), weak: null };
  if (result.weak !== null) console.log(`근거 약함: ${result.weak}`);
  result.hits.forEach((h, i) => console.log(`${String(i + 1).padStart(2)}. ${h.method.padEnd(6)} ${h.score.toFixed(3)}  ${h.chunk.id}`));
}
