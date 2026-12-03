// 브라우저 질문 임베딩: embeddinggemma-300m (model_no_gather_q4.onnx + 외부 가중치), WASM.
// embed-docs.mjs(Node)와 같은 파일·풀링·정규화를 쓴다. 모델 파일은 Cache Storage에 저장해 다음 방문 땐 받지 않는다.
import { AutoTokenizer } from "@huggingface/transformers";
import * as ort from "onnxruntime-web";

const MODEL_ID = "onnx-community/embeddinggemma-300m-ONNX";
const BASE = `https://huggingface.co/${MODEL_ID}/resolve/main/onnx/`;
const CORE = "model_no_gather_q4.onnx";
const DATA = "model_no_gather_q4.onnx_data";
const CACHE_NAME = "lol-embedding-v1";
const MAX_TOKENS = 512;
export const QUERY_PREFIX = "task: search result | query: ";

export type Progress = { file: string; loaded: number; total: number; cached: boolean };

ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ort.env.versions.web}/dist/`;

async function fetchCached(url: string, onProgress: (p: Progress) => void): Promise<Uint8Array> {
  const file = url.split("/").pop()!;
  let cache: Cache | null = null;
  try { cache = await caches.open(CACHE_NAME); } catch { /* 캐시를 못 쓰면 매번 받는다 */ }
  const hit = await cache?.match(url);
  if (hit) {
    const buf = new Uint8Array(await hit.arrayBuffer());
    onProgress({ file, loaded: buf.length, total: buf.length, cached: true });
    return buf;
  }
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`모델 다운로드 실패 ${file}: HTTP ${res.status}`);
  const total = Number(res.headers.get("content-length") ?? 0);
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    loaded += value.length;
    onProgress({ file, loaded, total, cached: false });
  }
  const buf = new Uint8Array(loaded);
  let off = 0;
  for (const p of parts) { buf.set(p, off); off += p.length; }
  if (cache && total) {
    // 저장이 실패하면 한 번만 다시 시도하고, 그래도 안 되면 캐시 없이 쓴다
    for (let i = 0; i < 2; i++) {
      try { await cache.put(url, new Response(buf)); break; } catch { /* 다음 시도 */ }
    }
  }
  return buf;
}

let ready: Promise<{ tokenizer: Awaited<ReturnType<typeof AutoTokenizer.from_pretrained>>; session: ort.InferenceSession }> | null = null;

export function loadEmbedder(onProgress: (p: Progress) => void) {
  ready ??= (async () => {
    const [core, data, tokenizer] = await Promise.all([
      fetchCached(BASE + CORE, onProgress),
      fetchCached(BASE + DATA, onProgress),
      AutoTokenizer.from_pretrained(MODEL_ID),
    ]);
    const session = await ort.InferenceSession.create(core, {
      executionProviders: ["wasm"],
      externalData: [{ path: DATA, data }],
    });
    return { tokenizer, session };
  })();
  ready.catch(() => { ready = null; }); // 실패하면 다음 질문 때 다시 시도
  return ready;
}

/** 질문 하나를 768차원 단위 벡터로. */
export async function embedQuery(text: string, onProgress: (p: Progress) => void): Promise<number[]> {
  const { tokenizer, session } = await loadEmbedder(onProgress);
  const enc = await tokenizer([QUERY_PREFIX + text], { padding: true, truncation: true, max_length: MAX_TOKENS });
  const out = await session.run({
    input_ids: new ort.Tensor("int64", enc.input_ids.data as BigInt64Array, enc.input_ids.dims),
    attention_mask: new ort.Tensor("int64", enc.attention_mask.data as BigInt64Array, enc.attention_mask.dims),
  });
  const hidden = out.last_hidden_state;
  const [, seq, dim] = hidden.dims;
  const h = hidden.data as Float32Array;
  const mask = enc.attention_mask.data as BigInt64Array;
  const v = new Float64Array(dim);
  let count = 0;
  for (let t = 0; t < seq; t++) {
    if (Number(mask[t]) === 0) continue;
    count++;
    for (let d = 0; d < dim; d++) v[d] += h[t * dim + d];
  }
  let norm = 0;
  for (let d = 0; d < dim; d++) { v[d] /= count; norm += v[d] * v[d]; }
  norm = Math.sqrt(norm);
  return Array.from(v, (x) => x / norm);
}
