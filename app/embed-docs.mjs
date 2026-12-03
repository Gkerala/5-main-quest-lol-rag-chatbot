// public/chunks.json의 각 청크에 768차원 vector를 붙여 public/lol-docs.json으로 저장한다.
// 실행: (app/에서) node embed-docs.mjs
// 브라우저와 같은 설정: embeddinggemma-300m, model_no_gather_q4.onnx + 외부 가중치,
// last_hidden_state를 attention_mask로 평균(mean pooling) → L2 정규화. 접두어는 src/embedding.ts와 같다.
import { AutoTokenizer } from "@huggingface/transformers";
import * as ort from "onnxruntime-node";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const MODEL_ID = "onnx-community/embeddinggemma-300m-ONNX";
const FILES = ["onnx/model_no_gather_q4.onnx", "onnx/model_no_gather_q4.onnx_data"];
const CACHE = ".model-cache";
const BATCH = 16;
const MAX_TOKENS = 1024; // 모델 한도는 2048. 512일 때 긴 청크 23개의 뒷부분이 잘렸다(2026-12-03 확인)
const OLD_MAX_TOKENS = 512;
const DIGITS = 5; // 파일 크기를 줄이려고 소수 5자리로 자른다
export const DOC_PREFIX = "title: none | text: ";

async function download(file) {
  const out = `${CACHE}/${file.split("/").pop()}`;
  if (existsSync(out)) return out;
  mkdirSync(CACHE, { recursive: true });
  const res = await fetch(`https://huggingface.co/${MODEL_ID}/resolve/main/${file}`);
  if (!res.ok) throw new Error(`모델 파일 다운로드 실패 ${file}: HTTP ${res.status}`);
  console.log(`다운로드: ${file} (${res.headers.get("content-length")} bytes)`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(out));
  return out;
}

function meanPoolL2(hidden, mask, batch, seq, dim) {
  const vectors = [];
  for (let b = 0; b < batch; b++) {
    const v = new Float64Array(dim);
    let count = 0;
    for (let t = 0; t < seq; t++) {
      if (Number(mask[b * seq + t]) === 0) continue;
      count++;
      const off = (b * seq + t) * dim;
      for (let d = 0; d < dim; d++) v[d] += hidden[off + d];
    }
    let norm = 0;
    for (let d = 0; d < dim; d++) { v[d] /= count; norm += v[d] * v[d]; }
    norm = Math.sqrt(norm);
    vectors.push(Array.from(v, (x) => Number((x / norm).toFixed(DIGITS))));
  }
  return vectors;
}

async function main() {
  const modelPath = (await Promise.all(FILES.map(download)))[0];
  const tokenizer = await AutoTokenizer.from_pretrained(MODEL_ID);
  const session = await ort.InferenceSession.create(modelPath);
  const all = JSON.parse(readFileSync("public/chunks.json", "utf-8"));
  // 본문이 같은 청크는 이전 벡터를 그대로 쓴다(새 청크만 임베딩)
  const old = new Map(existsSync("public/lol-docs.json")
    ? JSON.parse(readFileSync("public/lol-docs.json", "utf-8")).map((d) => [d.id, d]) : []);
  const reused = new Map();
  for (const c of all) {
    const prev = old.get(c.id);
    // 예전 한도(512)에서 잘렸던 청크는 다시 임베딩한다
    const wasCut = tokenizer.encode(DOC_PREFIX + c.text).length > OLD_MAX_TOKENS;
    // embedMax: 그 벡터를 만들 때 쓴 토큰 한도. 이미 1024로 다시 만든 청크는 재사용한다
    if (prev?.text === c.text && (!wasCut || prev.embedMax === MAX_TOKENS)) reused.set(c.id, { ...c, vector: prev.vector, ...(prev.embedMax && { embedMax: prev.embedMax }) });
  }
  const chunks = all.filter((c) => !reused.has(c.id));
  console.log(`재사용 ${reused.size}개, 새로 임베딩 ${chunks.length}개`);
  const fresh = new Map();
  for (let i = 0; i < chunks.length; i += BATCH) {
    const part = chunks.slice(i, i + BATCH);
    const enc = await tokenizer(part.map((c) => DOC_PREFIX + c.text), {
      padding: true, truncation: true, max_length: MAX_TOKENS,
    });
    const [batch, seq] = enc.input_ids.dims;
    const feeds = {
      input_ids: new ort.Tensor("int64", enc.input_ids.data, enc.input_ids.dims),
      attention_mask: new ort.Tensor("int64", enc.attention_mask.data, enc.attention_mask.dims),
    };
    const out = await session.run(feeds);
    const hidden = out.last_hidden_state;
    const vecs = meanPoolL2(hidden.data, enc.attention_mask.data, batch, seq, hidden.dims[2]);
    part.forEach((c, j) => fresh.set(c.id, { ...c, vector: vecs[j], embedMax: MAX_TOKENS }));
    if ((i / BATCH) % 10 === 0) console.log(`임베딩 ${Math.min(i + BATCH, chunks.length)}/${chunks.length}`);
  }
  const docs = all.map((c) => reused.get(c.id) ?? fresh.get(c.id));
  // 확인: 차원 768, 모든 값이 유한, L2 길이 ≈ 1
  for (const d of docs) {
    const n = Math.sqrt(d.vector.reduce((s, x) => s + x * x, 0));
    if (d.vector.length !== 768 || !d.vector.every(Number.isFinite) || Math.abs(n - 1) > 1e-3) {
      throw new Error(`벡터 이상: ${d.id} dim=${d.vector.length} norm=${n}`);
    }
  }
  writeFileSync("public/lol-docs.json", JSON.stringify(docs));
  console.log(`완료: ${docs.length}개 → public/lol-docs.json`);
}

main().catch((e) => { console.error(e); process.exit(1); });
