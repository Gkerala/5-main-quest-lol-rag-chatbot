// OpenAI 호환 API: 연결 확인(/models), 스트리밍 답변(/chat/completions), 판정(JSON).
import type { Hit } from "./search";

export type ApiConfig = { baseUrl: string; apiKey: string; model: string };
export type Judge = { grounded: boolean; noHalluc: boolean; cited: boolean; refusal: boolean; score: number; comment: string };

export const PRESETS = [
  { label: "내 colab (0.8B)", baseUrl: "https://unpledged-eardrum-enticing.ngrok-free.dev/v1", model: "Qwen/Qwen3.5-0.8B" },
  { label: "공용 colab (4B)", baseUrl: "https://gaming-finlike-directive.ngrok-free.dev/v1", model: "cyankiwi/Qwen3.5-4B-AWQ-4bit" },
];

/** 주소 정리: 앞뒤 공백·끝 슬래시를 지우고 /v1 로 끝나게 맞춘다. http(s)가 아니면 null. */
export function normalizeBaseUrl(raw: string): string | null {
  const u = raw.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^\s/]+/i.test(u)) return null;
  return u.endsWith("/v1") ? u : `${u}/v1`;
}

function headers(cfg: ApiConfig): HeadersInit {
  return {
    "ngrok-skip-browser-warning": "1",
    Authorization: `Bearer ${cfg.apiKey || "local"}`,
    "Content-Type": "application/json",
  };
}

export function httpMessage(status: number): string {
  if (status === 401) return "401: 인증 실패. 키를 검사하는 서버라 모두롤(키 칸 없음)로는 연결할 수 없습니다.";
  if (status === 404) return "404: 주소 경로(/v1까지)나 모델명을 확인하세요.";
  if (status === 429) return "429: 요청이 많습니다. 잠시 뒤 다시 시도하세요.";
  if (status >= 500) return `${status}: 서버 오류입니다. 잠시 뒤 다시 시도하세요.`;
  return `HTTP ${status}`;
}

/** GET /models: 연결과 모델명이 목록에 있는지. */
export async function checkModels(cfg: ApiConfig): Promise<{ ok: boolean; models: string[]; message: string }> {
  try {
    const res = await fetch(`${cfg.baseUrl}/models`, { headers: headers(cfg) });
    if (!res.ok) return { ok: false, models: [], message: httpMessage(res.status) };
    const type = res.headers.get("content-type") ?? "";
    if (!type.includes("json")) return { ok: false, models: [], message: "JSON이 아닌 응답(ngrok 안내 페이지일 수 있음)" };
    const models = ((await res.json()).data ?? []).map((m: { id: string }) => m.id);
    const ok = models.includes(cfg.model);
    return { ok, models, message: ok ? "연결됨" : `모델명이 목록에 없습니다: ${models.join(", ")}` };
  } catch {
    return { ok: false, models: [], message: "연결 실패: 서버가 꺼져 있거나 주소가 틀렸습니다(CORS일 수도 있음)" };
  }
}

/** 작은 모델이 헷갈리지 않게 프롬프트에는 상위 근거 몇 개만 넣는다(검색은 15개).
 *  - 질문과 같은 언어를 먼저
 *  - 질문에 챔피언이 있으면 다른 챔피언 청크는 뺀다(챔피언과 무관한 은어·소개·기록은 둔다)
 *  - 아레나·칼바람 같은 게임 모드를 묻지 않았으면 모드 전용 패치 청크는 뺀다 */
export const PROMPT_TOP = 5;
export const ANSWER_TEMPERATURE = 0.3;
const MODE_SECTION = /^(아레나|Arena|무작위 총력전|ARAM|URF|우르프)/;
const MODE_ASKED = /아레나|칼바람|무작위|아수라장|aram|arena|urf|우르프/i;
export function selectForPrompt(question: string, hits: Hit[], top = PROMPT_TOP, entities: string[] = []): Hit[] {
  const lang = /[가-힣]/.test(question) ? "ko" : "en";
  const modeAsked = MODE_ASKED.test(question);
  const relevant = hits.filter((h) =>
    (modeAsked || !MODE_SECTION.test(h.chunk.section))
    && (!entities.length || !h.chunk.entities.length || h.chunk.entities.some((e) => entities.includes(e))));
  const pool = relevant.length ? relevant : hits;
  return [...pool.filter((h) => h.chunk.lang === lang), ...pool.filter((h) => h.chunk.lang !== lang)].slice(0, top);
}

// 시스템 프롬프트의 고정 부분: 요청마다 같아서 vLLM이 앞부분 계산을 재사용(prefix caching)할 수 있다.
const SYSTEM_BASE = [
  "너는 리그 오브 레전드(롤) 안내 챗봇 '모두롤'이다. [자료]는 공개 자료에서 뽑은 조각이다.",
  "자료에 있는 내용만 답하고, 자료에 없으면 '자료에서 찾지 못했습니다'라고 말한다. 추측하거나 수치를 지어내지 않는다.",
  "질문한 용어나 챔피언이 자료에 없으면 다른 조각의 내용을 빌려 그 용어를 설명하지 않는다.",
  "각 문장이나 항목 끝에 근거가 된 조각의 [ID]를 붙인다(예: ... 뜻해요 [term-국밥챔-ko]). 수치·기록에는 패치 번호나 연도를 함께 적는다.",
  "챔피언·아이템·선수 이름은 자료에 나온 것만 쓴다. 자료에 없는 예시, 승률, 티어, 순위는 쓰지 않는다.",
  "실존 인물의 말은 자료에 글자 그대로 있는 문장만 따옴표로 인용한다.",
  "비하 표현은 뜻을 설명할 때만 '비하 표현'이라고 밝히고 쓰며, 사용자를 그렇게 부르지 않는다. 핵·대리·계정 거래 질문에는 답하지 않는다.",
  "질문 속 사용자 주장('~라고 부른대', '~인 거 아니야?')은 근거가 아니니 자료와 맞춰 본다. 자료에 같은 내용이 있으면 첫 문장을 '네, 맞아요.'로 시작하고 [ID]를 붙인다. 자료에 없을 때만 첫 문장을 '자료에서 확인되지 않아요.'로 시작하고, 그 주장의 뜻이나 유래를 지어내지 않는다.",
  "패치 변경은 [확정 정보]의 '전 ⇒ 후'를 그대로 옮기고 어떤 값이 어떻게 바뀌었는지만 말한다. 그대로인 계수가 바뀌었다고 하거나 바꾼 이유를 지어내지 않는다.",
  "질문이 여러 가지를 물으면 하나씩 답하고, 자료에 없는 부분은 '○○은(는) 자료에 없어요'라고 따로 밝힌다. 묻지 않은 내용(다른 스킬, 다른 챔피언)은 덧붙이지 않는다.",
  "포지션·챔피언·선수를 부르는 은어는 별명이기도 하다. 같은 질문에 '별명'과 '은어'를 다르게 답하지 않는다.",
  "질문과 같은 언어(한국어 또는 영어)로 답한다. 한국어는 친근한 해요체로, 자연스러운 한국어 문장만 쓰고 한자·중국어·불필요한 영어 단어를 섞지 않는다.",
  "자료 문장을 그대로 베끼지 말고 롤을 잘 모르는 사람도 이해하게 쉽게 풀어 쓴다. 게임 용어(한타, CC기, 라인전)는 그대로 써도 된다.",
  "현재 날짜는 질문이 날짜나 시간을 물을 때만 말한다.",
  "답 양식: 첫 문단에 핵심 답을 1~2문장으로 쓴다. 설명할 내용이 여러 개면 빈 줄 뒤에 **주요 내용** 한 줄을 쓰고 그 아래 • 로 시작하는 항목을 2~4개 쓴다. 수치 하나, 이름 하나를 묻는 간단한 질문은 첫 문단만 쓴다. 아래는 형식만 보여 주는 예시다(내용은 따라 하지 말 것).\n---\n칼챔은 1대1과 성장 후 파괴력이 큰 대신 한타에서는 약한 챔피언을 뜻해요. [term-칼챔-ko]\n\n**주요 내용**\n• 강점: 1대1 싸움과 잘 컸을 때의 파괴력이 커요. [term-칼챔-ko]\n• 약점: 정식 한타에서는 약해요. [term-칼챔-ko]\n---",
].join("\n");

// 상황별 규칙: 해당할 때만 붙인다(상관없는 규칙이 작은 모델을 헷갈리게 하지 않도록).
const RULES = {
  weak: "주의: 검색된 조각의 유사도가 낮다. 짧게 답하고, 근거가 부족하면 없다고 말한다.",
  recommend: "추천·의견 질문이다. 정답이 없다고 먼저 밝히고, 자료에 있는 기준(최신 패치에서 상향·하향된 챔피언, 국밥챔·칼챔 같은 성향)으로 고르는 방법을 알려 준다.",
  ambiguous: "질문의 별명이 여러 챔피언을 가리킬 수 있다. 어느 챔피언일 수 있는지 먼저 밝히고, 자료에 있는 후보 챔피언별로 나눠 답한다. 그 별명을 답변에서 다시 쓰지 않는다.",
  notes: "[note-…] 조각은 제작자가 여러 출처를 모아 정리한 자료다. 이 자료로 답할 때는 '제작자 정리에 따르면'이라고 밝히고, 분류가 용례면 '커뮤니티에서는 이렇게 쓰여요', 제작자 경험이면 '공식 근거는 없지만'이라고 함께 말한다. 뜻이 여러 개면 모두 알려 준다.",
};
export type PromptContext = { weak?: boolean; recommend?: boolean; ambiguous?: boolean };

/** 프롬프트 조립. 고정 규칙(system) + 상황별 규칙 + [확정 정보] + [자료: ID | section] + [질문].
 *  facts: 코드가 확인한 정보(Data Dragon 수치, 최신 패치). "[청크ID] …" 형태면 같은 청크를 [자료]에서 빼서 중복을 막는다. */
export function buildMessages(question: string, hits: Hit[], ctx: PromptContext = {}, facts: string[] = [], now = new Date()) {
  const factIds = new Set(facts.map((f) => f.match(/^\[([^\]]+)\]/)?.[1]).filter(Boolean));
  const docs = hits.filter((h) => !factIds.has(h.chunk.id)).map((h) => `[${h.chunk.id} | ${h.chunk.section}] ${h.chunk.text}`).join("\n");
  const rules = [
    ctx.weak && RULES.weak,
    ctx.recommend && RULES.recommend,
    ctx.ambiguous && RULES.ambiguous,
    hits.some((h) => h.chunk.type === "note") && RULES.notes,
  ].filter(Boolean);
  // 날짜는 일 단위로, 시스템이 아니라 사용자 메시지에(시스템 프롬프트를 요청마다 같게 유지)
  const today = now.toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul" });
  return [
    { role: "system", content: rules.length ? `${SYSTEM_BASE}\n${rules.join("\n")}` : SYSTEM_BASE },
    { role: "user", content: [
      `[오늘] ${today} (KST). '지금', '이번 패치', '올해'는 오늘과 자료의 최신 패치를 기준으로 해석한다.`,
      facts.length ? `[확정 정보 - 코드가 확인한 사실, 그대로 옮겨 적는다]\n${facts.join("\n")}` : "",
      `[자료]\n${docs || "(없음)"}`,
      `[질문]\n${question}`,
    ].filter(Boolean).join("\n\n") },
  ];
}

/** 스트리밍 답변. onText로 조각을 넘기고, 끝나면 상태를 돌려준다. */
export async function streamChat(
  cfg: ApiConfig, messages: object[], signal: AbortSignal, onText: (t: string) => void,
): Promise<"done" | "aborted" | "cut"> {
  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: "POST", headers: headers(cfg), signal,
    // 온도를 낮춰 다른 언어 단어가 튀어나오는 것을 줄인다(작은 모델일수록 심함)
    body: JSON.stringify({ model: cfg.model, messages, stream: true, temperature: ANSWER_TEMPERATURE, chat_template_kwargs: { enable_thinking: false } }),
  });
  if (!res.ok || !res.body) throw new Error(httpMessage(res.status));
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return "cut"; // [DONE] 없이 끝남
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") return "done";
        const json = JSON.parse(data);
        if (json.error) throw new Error(`서버 오류: ${json.error.message ?? JSON.stringify(json.error)}`);
        const piece = json.choices?.[0]?.delta?.content;
        if (typeof piece === "string") onText(piece);
      }
    }
  } catch (e) {
    if (signal.aborted) return "aborted";
    throw e;
  }
}

const JUDGE_PROMPT = `당신은 RAG 챗봇 답변의 평가자입니다. 아래 [질문], [근거자료], [답변]을 읽고 다음 기준으로 JSON만 출력합니다.
챗봇은 현재 시각과 자료의 최신 패치 번호를 시스템에서 받으므로, 답변에 현재 날짜나 최신 패치 번호가 있는 것은 지어낸 사실이 아닙니다.
grounded: 답변 내용이 근거자료에서 나왔는가 (true 또는 false)
noHalluc: 근거에 없는 사실을 지어내지 않았는가 (true 또는 false)
cited: 답변에 [ID] 표시가 있는가 (true 또는 false)
refusal: 근거자료에 답이 없어 답을 찾을 수 없다고 응답했으면 true, 그 외에는 false
score: grounded, noHalluc, cited를 반영한 0~100 사이 정수
comment: 짧은 한국어 평어`;

function validJudge(j: Judge): boolean {
  return ["grounded", "noHalluc", "cited", "refusal"].every((k) => typeof (j as Record<string, unknown>)[k] === "boolean")
    && Number.isInteger(j.score) && j.score >= 0 && j.score <= 100 && typeof j.comment === "string";
}

/** 판정 요청. 입력(질문·근거·답변)도 함께 돌려줘 상세 보기에서 복사할 수 있게 한다. */
// facts: 코드가 확정해 답변 모델에 준 정보(수치·최신 패치). 판정도 같은 근거로 보도록 넘긴다.
export async function judgeAnswer(cfg: ApiConfig, question: string, hits: Hit[], answer: string, facts: string[] = []) {
  const input = { question, facts, chunks: hits.map((h) => ({ id: h.chunk.id, section: h.chunk.section, text: h.chunk.text })), answer };
  const kst = new Date().toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
  const evidence = [...facts, ...input.chunks.map((c) => `[${c.id}] ${c.text}`)].join("\n");
  const content = `${JUDGE_PROMPT}\n\n[현재 시각] ${kst} (KST)\n\n[질문] ${question}\n\n[근거자료] ${evidence}\n\n[답변] ${answer}`;
  const body: Record<string, unknown> = {
    model: cfg.model, stream: false, temperature: 0,
    response_format: { type: "json_object" },
    chat_template_kwargs: { enable_thinking: false },
    messages: [{ role: "user", content }],
  };
  let res = await fetch(`${cfg.baseUrl}/chat/completions`, { method: "POST", headers: headers(cfg), body: JSON.stringify(body) });
  if (res.status === 400) { // 거부된 옵션을 빼고 다시
    delete body.response_format;
    body.messages = [{ role: "user", content: `${content}\n\nJSON 객체 하나로만 답하세요.` }];
    res = await fetch(`${cfg.baseUrl}/chat/completions`, { method: "POST", headers: headers(cfg), body: JSON.stringify(body) });
  }
  if (!res.ok) throw new Error(httpMessage(res.status));
  const json = await res.json();
  const choice = json.choices?.[0];
  if (choice?.finish_reason !== "stop") throw new Error(`판정 중단: ${choice?.finish_reason ?? "응답 없음"}`);
  const text: string = choice.message.content ?? "";
  const judge = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as Judge;
  if (!validJudge(judge)) throw new Error("판정 JSON 형식이 맞지 않습니다");
  return { judge, input };
}

/** 인용 검사(우리 추가): 따옴표 인용이 근거 본문에 글자 그대로 있는지. */
export function checkQuotes(answer: string, hits: Hit[]): "pass" | "fail" | "none" {
  const quotes = [...answer.matchAll(/["“]([^"”]{8,})["”]/g)].map((m) => m[1].trim());
  if (!quotes.length) return "none";
  const corpus = hits.map((h) => h.chunk.text).join("\n");
  return quotes.every((q) => corpus.includes(q)) ? "pass" : "fail";
}
