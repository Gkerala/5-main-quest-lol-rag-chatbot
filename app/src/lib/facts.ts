// 수치 질문은 모델이 아니라 코드가 답한다(PRD 약한 근거 규칙 5).
// "워윅 Q 쿨타임?"처럼 챔피언 + 스킬 키가 있으면 Data Dragon 스킬 청크를 그대로 꺼내 화면과 프롬프트에 넣는다.
import type { Chunk } from "./search";

// direct: 모델을 거치지 않고 이 문장으로 바로 답한다(가속 계산처럼 모델이 숫자를 지어내기 쉬운 경우)
export type SkillFact = { chunk: Chunk; key: string; text: string; direct?: boolean };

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
  const named = (c: Chunk) => (!!c.name && q.includes(c.name.toLowerCase())) || (c.aliases ?? []).some((a) => saysAlias(question, a));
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
    return { chunk, key: "spell", text, direct: true };
  });
}

// 스킬 가속: "스킬 가속 30이면 아트록스 Q 쿨타임?", "쿨감신 신고 아트록스 Q 쿨?"처럼 가속 값이나 가속 아이템(은어 포함)이
// 질문에 있으면 스킬 쿨타임을 레벨별로 코드가 계산한다. 공식은 소환사 주문과 같다(기본 × 100 ÷ (100 + 가속 합)).
// ponytail: 아이템 <stats>의 고정 스킬 가속과 질문에 적은 숫자만 센다. 궁극기 가속·룬(깨달음 등)의 조건부 가속은 빠진다.
const HASTE_NUMBER = /(?:스킬\s*)?가속\s*(\d+)|(\d+)\s*(?:스킬\s*)?가속|(?:ability\s*)?haste\s*(\d+)|(\d+)\s*(?:ability\s*)?haste/i;
const SPELL_TALK = /소환사|주문|스펠|summoner/i;
const COOLDOWNS = /(?:재사용 대기시간|Cooldown):\s*([\d.]+(?:\/[\d.]+)*)\s*(?:초|s)/;
const round2 = (x: number) => Math.round(x * 100) / 100;
export function withAbilityHaste(question: string, facts: SkillFact[], chunks: Chunk[]): SkillFact[] {
  const ko = /[가-힣]/.test(question);
  const q = question.toLowerCase();
  const named = (c: Chunk) => (!!c.name && q.includes(c.name.toLowerCase())) || (c.aliases ?? []).some((a) => saysAlias(question, a));
  const items = chunks.filter((c) => c.lang === (ko ? "ko" : "en") && c.abilityHaste && named(c));
  const m = SPELL_TALK.test(question) ? null : question.match(HASTE_NUMBER);
  const typed = m ? Number(m.slice(1).find(Boolean)) : 0;
  const haste = typed + items.reduce((s, c) => s + c.abilityHaste!, 0);
  if (!haste) return facts;
  const parts = [...(typed ? [`${ko ? "직접 입력" : "given"} ${typed}`] : []), ...items.map((c) => `${c.name} ${c.abilityHaste}`)].join(" + ");
  return facts.map((f) => {
    const cds = f.text.match(COOLDOWNS)?.[1].split("/").map(Number);
    if (!cds) return f;
    const real = cds.map((cd) => round2((cd * 100) / (100 + haste))).join("/");
    const title = f.text.split(".")[0];
    const text = ko
      ? `${title} 재사용 대기시간 ${cds.join("/")}초. 스킬 가속 ${haste}(${parts})를 적용하면 ${real}초 (기본 × 100 ÷ (100 + ${haste})).`
      : `${title} cooldown ${cds.join("/")}s. With ${haste} Ability Haste (${parts}): ${real}s (base × 100 / (100 + ${haste})).`;
    return { ...f, text, direct: true };
  });
}

// 줄임말이 질문에 "단어로" 있는지: 띄어쓰기로 나눈 낱말이 줄임말 그대로이거나 뒤에 조사만 붙은 경우.
// '고속도로'의 '고속'(고속 연사포)처럼 다른 낱말 속에 든 경우는 줄임말로 보지 않는다.
const PARTICLE = /^(은|는|이|가|을|를|의|도|만|랑|이랑|과|와|로|으로|에|에서|하고|면|이면|이랑|까지|부터)?$/;
export function saysAlias(question: string, alias: string): boolean {
  const a = alias.toLowerCase();
  return question.toLowerCase().split(/[\s,.?!·/()]+/).some((w) => w.startsWith(a) && PARTICLE.test(w.slice(a.length)));
}

/** 질문 속 아이템 줄임말(팬댄, 블클 …)을 정식 이름으로 풀어 검색어에 붙인다. 임베딩은 줄임말의 뜻을 모르기 때문. */
export function expandItemAliases(question: string, chunks: Chunk[]): string {
  const lang = /[가-힣]/.test(question) ? "ko" : "en";
  const names = chunks.filter((c) => c.type === "item" && c.lang === lang && c.aliases?.some((a) => saysAlias(question, a))).map((c) => c.name!);
  return names.length ? `${question} (${[...new Set(names)].join(", ")})` : question;
}

// 별명 주장 확인: "미드를 황족이라 부른대", "미드의 별명이 황족인 거 아니야?" 같은 주장은 모델이 맞장구치기 쉬워서
// 코드가 은어 사전과 맞춰 본다. 이름이 정확히 Y인 은어 항목이 있고 그 글에 X가 나오면 확인된 것으로 본다.
// ponytail: 한국어 두 가지 말투만 잡는다. 다른 말투의 주장은 프롬프트 규칙에 맡긴다.
const CLAIMS = [
  /([가-힣A-Za-z]+?)(?:을|를)\s.*?([가-힣A-Za-z]+?)(?:이)?라(?:고)?\s*(?:부른|불러|해)/,
  /([가-힣A-Za-z]+?)의\s*(?:별명|은어)(?:은|는|이|가)?\s*([가-힣A-Za-z]+?)(?:인|이|라)/,
];
export type Claim = { subject: string; name: string; chunk: Chunk | null };
export function checkClaim(question: string, chunks: Chunk[]): Claim | null {
  for (const re of CLAIMS) {
    const m = question.match(re);
    if (!m) continue;
    const [, subject, name] = m;
    const chunk = chunks.find((c) => c.type === "concept" && c.text.split(/\s\(|:/)[0].split(/\s*[/,]\s*/).some((t) => t.trim() === name)
      && c.text.includes(subject)) ?? null;
    return { subject, name, chunk };
  }
  return null;
}

// 두 가지를 묻는 질문(실험 4 Q6): "블츠 Q 쿨타임이랑 블츠 장인 팁" → 수치 쪽은 확정 정보가 있고, 나머지 쪽 주제("장인 팁")가
// 자료에 없으면 모델이 장인 팁을 R 스킬로 지어냈다. 질문을 나눠 수치가 아닌 쪽의 주제를 뽑는다(챔피언 이름·스킬 키·요청 말 제거).
const REQUEST_WORDS = /(알려\s*줘|말해\s*줘|가르쳐\s*줘|해\s*줘|뭐야|뭐예요|있어|좀|\?)/g;
const SKILL_KEYS = new Set(["q", "w", "e", "r", "패시브", "궁", "궁극기"]);
export function askParts(question: string): string[] {
  return question.split(/(?:이랑|랑|하고|그리고|및|,)\s+/).map((s) => s.trim()).filter(Boolean);
}
export const isNumericAsk = (part: string) => NUMERIC.test(part);
export function askTopic(part: string, aliasNames: Set<string>): string {
  return part.replace(REQUEST_WORDS, " ").split(/\s+/).filter((w) => w && !aliasNames.has(w) && !SKILL_KEYS.has(w.toLowerCase())).join(" ").trim();
}

// 범위 밖 게임(실험 4 Q22): 롤토체스처럼 같은 회사의 다른 게임을 물으면 '추천'이 최신 패치 요약을 불러와 상관없는 답을 늘어놓았다.
// 모델을 부르지 않고 코드가 범위 밖이라고 답한다.
const OTHER_GAMES: [RegExp, string][] = [
  [/롤토체스|롤체|전략적\s*팀\s*전투|\btft\b|teamfight\s*tactics/i, "롤토체스(전략적 팀 전투)"],
  [/와일드\s*리프트|wild\s*rift/i, "와일드 리프트"],
  [/발로란트|valorant/i, "발로란트"],
  [/레전드\s*오브\s*룬테라|룬테라|legends\s*of\s*runeterra/i, "레전드 오브 룬테라"],
  [/2xko/i, "2XKO"],
];
export function otherGame(question: string): string | null {
  for (const [re, name] of OTHER_GAMES) if (re.test(question)) return name;
  return null;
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
// 조지다(조지는·조지러·조졌다)는 사용자 결정으로 비하 표현에 넣는다(12-04). 탑신봉자는 공식 방송의 순화어라 뺀다(12-04)
const SLURS = /탑신병자|개?백정|[가-힣]*싸개|혹덩어리|[가-힣]*충챔|조지(?:다|는|러|자|고|기)|조졌/g;
// 맞는지 묻지 않은 질문에 붙은 "네, 맞아요."는 지운다. 주장 확인 규칙이 아무 질문에나 새어 나왔다(12-04 배포 점검 "서폿 조지는 애")
const YES_ASKED = /맞아|맞지|맞나|아니야|아냐|아닌가|이라던데|라던데|래\?|대\?|사실이야|진짜야|정말이야|right\?|true\?/i;
export function dropFalseYes(answer: string, question: string): string {
  return YES_ASKED.test(question) ? answer : answer.replace(/^네,?\s*맞아요\.?\s*/, "");
}

export function maskSlurs(answer: string, question: string, promptIds: string[] = []): string {
  // 출처 ID(term-탑신병자-ko 등)는 먼저 맞춰 그대로 둔다. 가리면 출처 칩이 깨진다(12-04 배포 점검)
  const words = promptIds.includes("term-도구-ko") ? `${SLURS.source}|도구` : SLURS.source;
  const re = new RegExp(`[a-z]+-[^\\s\\][,]*-(?:ko|en)(?:-\\d+)?|${words}`, "g");
  return answer.replace(re, (w) => (/^[a-z]+-/.test(w) || question.includes(w) ? w : "(비하 표현)"));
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
export const factLine = (f: SkillFact) => f.key === "patch"
  ? `[${f.chunk.id}] ${f.text}` // 패치 줄은 이미 [26.23] 같은 패치 번호로 시작한다
  : `[${f.chunk.id}] (게임 패치 ${gamePatch(f.chunk.when)} 기준) ${f.text}`;

// 패치 변경 수치(Q4): "이번 패치에서 애니 뭐 바뀌었어?"에 모델이 수치를 다시 풀어 쓰다 틀렸다(주문력 계수가 바뀌었다고 지어냄).
// 챔피언 + 패치 질문이면 그 패치의 "전 ⇒ 후" 원문 줄을 코드가 꺼내 확정 정보로 넣는다.
const PATCH_ASK = /패치|바뀌|변경|상향|하향|버프|너프|patch|chang|buff|nerf/i;
/** 질문한 패치(26.23)에 그 챔피언 변경이 없으면, 코드가 "없음 + 가장 가까운 변경 패치"로 답한다.
 *  모델은 다른 패치(26.22) 변경을 26.23 일로 옮겨 말했다(12-04 배포 점검 "26.23 패치에서 야스오 상향됐어?"). */
export function patchMiss(question: string, entities: string[], chunks: Chunk[]): { version: string; nearest: Chunk | null } | null {
  const version = question.match(/\b(\d{2}\.\d{1,2})\b/)?.[1];
  if (!version || entities.length !== 1 || !PATCH_ASK.test(question)) return null;
  const lang = /[가-힣]/.test(question) ? "ko" : "en";
  const mine = chunks.filter((c) => c.type === "patch" && c.lang === lang && c.entities.includes(entities[0]));
  if (mine.some((c) => c.when === version)) return null;
  const n = (v: string) => Number(v.split(".")[1]);
  const nearest = mine.filter((c) => n(c.when) < n(version)).sort((a, b) => n(b.when) - n(a.when))[0] ?? null;
  return { version, nearest };
}

export function findPatchFacts(question: string, entities: string[], chunks: Chunk[], latestVersion?: string): SkillFact[] {
  if (!entities.length || !PATCH_ASK.test(question)) return [];
  const lang = /[가-힣]/.test(question) ? "ko" : "en";
  const version = question.match(/\b(\d{2}\.\d{1,2})\b/)?.[1] ?? latestVersion;
  if (!version) return [];
  const seen = new Set<string>();
  const facts: SkillFact[] = [];
  for (const chunk of chunks) {
    if (chunk.type !== "patch" || chunk.lang !== lang || chunk.when !== version || !chunk.entities.some((e) => entities.includes(e))) continue;
    for (const seg of chunk.text.split(/(?=\[\d+\.\d+\]\s)/)) {
      const text = seg.trim();
      if (!text.includes("⇒") || seen.has(text)) continue;
      seen.add(text);
      facts.push({ chunk, key: "patch", text });
    }
  }
  return facts;
}

// "○○이 뭐야?", "○○ 뜻" 같은 용어 질문에서 용어를 뽑는다. 자료에 그 용어가 없으면 다른 용어의 뜻을 빌려 쓰지 않도록 코드가 막는다.
const DEFINE = /^\s*['"]?(.{1,15}?)['"]?\s*(?:이|가|은|는|란|이란)?\s*(?:뭐야|뭐예요|뭐에요|뭔가요|뭐임|무슨\s*뜻|뜻이?\s*뭐|뜻\s*알려|무엇인가요|what\s+is|what's)/i;
// "마법사하고 딜러 차이가 뭐야?" 같은 비교 질문은 용어 하나를 묻는 게 아니라서 뺀다(동료 피드백 F1: 문장 전체를 용어로 보고 막았다).
const COMPARE = /차이|비교|\svs\.?\s|(?:하고|이랑|랑|와|과)\s/i;
export function definitionTerm(question: string): string | null {
  const m = question.match(DEFINE);
  return m && !COMPARE.test(m[1]) ? m[1].trim() : null;
}
