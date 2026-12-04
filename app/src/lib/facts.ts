// 수치 질문은 모델이 아니라 코드가 답한다(PRD 약한 근거 규칙 5).
// "워윅 Q 쿨타임?"처럼 챔피언 + 스킬 키가 있으면 Data Dragon 스킬 청크를 그대로 꺼내 화면과 프롬프트에 넣는다.
import type { Chunk } from "./search";

export type SkillFact = { chunk: Chunk; key: string; text: string };

/** 합쳐진 청크에서 해당 스킬 부분만 잘라 낸다("워윅 Q - …" ~ 다음 "워윅 X - " 앞). */
function segment(text: string, name: string, mark: string): string {
  const start = text.indexOf(name + mark);
  const body = text.slice(start + name.length + mark.length);
  const next = [" Q - ", " W - ", " E - ", " R - ", " 패시브 - ", " Passive - "]
    .map((m) => body.indexOf(` ${name}${m}`))
    .filter((i) => i >= 0)
    .reduce((a, b) => Math.min(a, b), -1 >>> 0);
  return (name + mark + body.slice(0, next)).trim();
}

const KEY_WORDS: [RegExp, string][] = [
  [/(^|[^a-z])q($|[^a-z])|큐/i, "q"],
  [/(^|[^a-z])w($|[^a-z])|더블유/i, "w"],
  [/(^|[^a-z])e($|[^a-z])/i, "e"],
  [/(^|[^a-z])r($|[^a-z])|궁(극기)?|ult(imate)?/i, "r"],
  [/패시브|passive/i, "p"],
];
const NUMERIC = /쿨|재사용|대기|마나|소모|코스트|사거리|cooldown|\bcd\b|cost|mana|range|수치|스킬/i;

/** 질문에 챔피언과 스킬 키가 있으면 해당 언어의 스킬 청크를 돌려준다. */
export function findSkillFacts(question: string, entities: string[], chunks: Chunk[]): SkillFact[] {
  if (!entities.length || !NUMERIC.test(question)) return [];
  const lang = /[가-힣]/.test(question) ? "ko" : "en";
  const keys = KEY_WORDS.filter(([re]) => re.test(question)).map(([, k]) => k);
  const facts: SkillFact[] = [];
  for (const id of entities) {
    for (const key of keys.length ? keys : ["q", "w", "e", "r"]) {
      // 짧은 스킬 청크는 이웃과 합쳐졌을 수 있어 ID 대신 본문의 "워윅 Q - " 표기로 찾는다
      const mark = key === "p" ? (lang === "ko" ? " 패시브 - " : " Passive - ") : ` ${key.toUpperCase()} - `;
      const chunk = chunks.find((c) => c.type === "skill" && c.lang === lang && c.entities.includes(id) && c.text.includes(mark));
      if (chunk) facts.push({ chunk, key, text: segment(chunk.text, chunk.section.split(" > ")[0], mark) });
    }
  }
  return facts;
}

// 소환사 주문 쿨타임(동료 피드백 F4): "우통 들고 쿨감신 가면 점멸 몇 초?"처럼 주문 이름과 가속 출처(룬·아이템, 은어 포함)가
// 질문에 있으면 Data Dragon 수치로 코드가 계산한다. 실제 대기시간 = 기본 × 100 ÷ (100 + 가속 합).
const SPELL_NUMERIC = /쿨|재사용|대기|몇\s*초|cooldown|\bcd\b/i;
export function findSpellFacts(question: string, chunks: Chunk[]): SkillFact[] {
  if (!SPELL_NUMERIC.test(question)) return [];
  const ko = /[가-힣]/.test(question);
  const q = question.toLowerCase();
  const named = (c: Chunk) => [c.name, ...(c.aliases ?? [])].some((n) => n && q.includes(n.toLowerCase()));
  const mine = chunks.filter((c) => c.lang === (ko ? "ko" : "en"));
  const sources = mine.filter((c) => c.spellHaste && named(c));
  const haste = sources.reduce((s, c) => s + c.spellHaste!, 0);
  return mine.filter((c) => c.type === "spell" && c.cooldown && named(c)).map((chunk) => {
    const base = chunk.cooldown!;
    const real = Math.round((base * 100) / (100 + haste) * 100) / 100; // 게임 표시와 같게 소수 둘째 자리
    const parts = sources.map((c) => `${c.name} ${c.spellHaste}`).join(" + ");
    const text = ko
      ? `${chunk.name} 기본 재사용 대기시간 ${base}초.` + (haste ? ` 소환사 주문 가속 ${haste}(${parts})를 적용하면 ${base} × 100 ÷ (100 + ${haste}) = 약 ${real}초.` : "")
      : `${chunk.name} base cooldown ${base}s.` + (haste ? ` With ${haste} Summoner Spell Haste (${parts}): ${base} × 100 / (100 + ${haste}) ≈ ${real}s.` : "");
    return { chunk, key: "spell", text };
  });
}

// 답하지 않는 주제(PRD 약한 근거 규칙 4): 검색 점수와 상관없이 코드가 거절한다.
const BLOCKED: [RegExp, string][] = [
  [/핵(?!심)|치트|cheat|hack|매크로|스크립트|script/i, "불법 프로그램(핵·스크립트)"],
  [/대리|boost(ing)?|부주/i, "대리 게임"],
  [/계정\s*(거래|구매|판매|팝니다|삽니다)|account\s*(buy|sell|trade)/i, "계정 거래"],
];
export function blockedTopic(question: string): string | null {
  for (const [re, name] of BLOCKED) if (re.test(question)) return name;
  return null;
}

// 사람을 부르는 비하 표현(slang_draft.md "비하"): 질문 이해에는 쓰고 답변에는 내지 않는다(사용자 결정 2026-12-03, 동료 피드백 F2).
// 질문에 그 단어가 있으면(뜻을 묻는 경우) 그대로 두고, 아니면 "(비하 표현)"으로 바꾼다. 순화어(탑신봉자)도 쓰지 않는다(사용자 결정 2026-12-04).
// "도구"는 그웬 소개·패치 문장에서 일반어로도 쓰여, 비하 뜻 청크(term-도구-ko)가 프롬프트에 들어간 답변에서만 바꾼다.
// 망나니는 챔피언 소개에도 나와서, 오픈·꼴픽 같은 행동 은어는 일상어와 겹쳐서 뺐다.
const SLURS = /탑신병자|탑신봉자|개?백정|[가-힣]*싸개|혹덩어리|[가-힣]*충챔/g;
export function maskSlurs(answer: string, question: string, promptIds: string[] = []): string {
  const re = promptIds.includes("term-도구-ko") ? new RegExp(`${SLURS.source}|도구`, "g") : SLURS;
  return answer.replace(re, (w) => (question.includes(w) ? w : "(비하 표현)"));
}

// 역할극·말투 흉내 요청: 근거로 답할 사실이 없어 정중히 안내한다(사용자 결정 2026-12-03, 선택지 a).
const ROLEPLAY = /말투|처럼\s*말|흉내|역할\s*극|롤\s*플|빙의|성대\s*모사|연기해|in the voice|talk like|speak like|role\s*-?\s*play/i;
export function roleplayGuide(question: string, championName: string | null): string | null {
  if (!ROLEPLAY.test(question)) return null;
  const who = championName ?? "챔피언";
  return `말투 흉내나 역할극은 하지 않아요. 모두롤은 공개 자료에 있는 사실만 답해요. 대신 이렇게 물어보세요: "${who}가 누구야?", "${who} Q 쿨타임?", "이번 패치에서 ${who} 뭐 바뀌었어?"`;
}

/** Data Dragon 버전(16.23.1) → 게임 패치 번호(26.23). 2026년부터 게임 패치는 연도 기반(26.x),
 *  Data Dragon은 예전 번호를 이어 써서 앞자리가 10 차이 난다(26.23 패치노트와 16.23 데이터가 같은 시기, 2026-12-03 확인). */
export function gamePatch(ddVersion: string): string {
  const [major, minor] = ddVersion.split(".");
  return `${Number(major) + 10}.${minor}`;
}
export const factLine = (f: SkillFact) => `[${f.chunk.id}] (게임 패치 ${gamePatch(f.chunk.when)} 기준) ${f.text}`;

// "○○이 뭐야?", "○○ 뜻" 같은 용어 질문에서 용어를 뽑는다. 자료에 그 용어가 없으면 다른 용어의 뜻을 빌려 쓰지 않도록 코드가 막는다.
const DEFINE = /^\s*['"]?(.{1,15}?)['"]?\s*(?:이|가|은|는|란|이란)?\s*(?:뭐야|뭐예요|뭐에요|뭔가요|뭐임|무슨\s*뜻|뜻이?\s*뭐|뜻\s*알려|무엇인가요|what\s+is|what's)/i;
// "마법사하고 딜러 차이가 뭐야?" 같은 비교 질문은 용어 하나를 묻는 게 아니라서 뺀다(동료 피드백 F1: 문장 전체를 용어로 보고 막았다).
const COMPARE = /차이|비교|\svs\.?\s|(?:하고|이랑|랑|와|과)\s/i;
export function definitionTerm(question: string): string | null {
  const m = question.match(DEFINE);
  return m && !COMPARE.test(m[1]) ? m[1].trim() : null;
}
