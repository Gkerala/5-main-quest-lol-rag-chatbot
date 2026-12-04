// 입문자 챔피언 추천: 설문 답 → Riot 공식 Data Dragon 수치(역할군·난이도·사거리)로 코드가 고른다.
// 모델이 의견을 말하지 않게, 추천 근거는 전부 공식 수치다.

export type Profile = {
  id: string; ko: string; title: string; tags: string[];
  info: { attack: number; defense: number; magic: number; difficulty: number };
  ranged: boolean; attackrange: number; version: string;
};
export type Style = "Tank" | "Fighter" | "Assassin" | "Mage" | "Marksman" | "Support";
export type Answers = { style: Style; easy: boolean; range: "melee" | "ranged" | "any" };
export type Pick = { profile: Profile; why: string[] };

export const TAG_KO: Record<string, string> = {
  Tank: "탱커", Fighter: "전사", Assassin: "암살자", Mage: "마법사", Marksman: "원거리 딜러", Support: "서포터",
};
export const EASY_MAX = 4;    // Riot 공식 난이도(1~10)에서 4 이하를 "쉬움"으로 본다
export const PICK_COUNT = 3;
const known = (p: Profile) => p.info.difficulty > 0;

/** 설문 답에 맞는 챔피언 3명. 조건이 너무 좁으면 거리 → 난이도 순으로 조건을 풀어 3명을 채운다. */
export function recommend(profiles: Profile[], a: Answers, changed: string[] = []): Pick[] {
  const tagScore = (p: Profile) => (p.tags[0] === a.style ? 2 : p.tags.includes(a.style) ? 1 : 0);
  const fits = (p: Profile, useRange: boolean, useEasy: boolean) =>
    tagScore(p) > 0
    && (!useRange || a.range === "any" || (a.range === "ranged") === p.ranged)
    && (!useEasy || !a.easy || (known(p) && p.info.difficulty <= EASY_MAX));
  // 난이도 0은 공식 데이터에 값이 없는 것(일부 신규 챔피언)이라 맨 뒤로 보낸다
  const diff = (p: Profile) => (known(p) ? p.info.difficulty : 99);
  const order = (x: Profile, y: Profile) => tagScore(y) - tagScore(x) || diff(x) - diff(y) || x.ko.localeCompare(y.ko);
  const picked: Profile[] = [];
  for (const [useRange, useEasy] of [[true, true], [false, true], [false, false]] as const) {
    for (const p of profiles.filter((q) => fits(q, useRange, useEasy)).sort(order)) {
      if (picked.length < PICK_COUNT && !picked.includes(p)) picked.push(p);
    }
  }
  return picked.map((p) => ({
    profile: p,
    why: [
      `역할군: ${p.tags.map((t) => TAG_KO[t] ?? t).join(", ")}`,
      known(p) ? `난이도 ${p.info.difficulty}/10 (Riot 공식 수치)` : "난이도 정보 없음 (공식 데이터에 값이 없음)",
      `${p.ranged ? "원거리" : "근접"} 공격 (사거리 ${p.attackrange})`,
      ...(changed.includes(p.ko) ? ["최신 패치에서 변경된 챔피언"] : []),
    ],
  }));
}

// 범위가 큰 질문(운영, 뭐부터 해야 해 …)은 바로 답하지 않고 주제를 고르게 한다.
const BROAD = /운영|뭐부터|뭘\s*해야|무엇을\s*해야|어떻게\s*(해야|하면)\s*(잘|이기)|잘하는\s*(법|방법)|^\s*팁|입문|초보|처음(인데|이에요|이야|이라)|기초/;
/** terms: 은어 사전의 용어 이름(slangTerms). "운영에서 스노우볼 굴린다고…"처럼 구체적인 은어를 물으면 넓은 질문이 아니다(동료 피드백 F3). */
export function isBroad(question: string, terms: string[] = []): boolean {
  return BROAD.test(question) && !terms.some((t) => question.includes(t));
}

/** 은어 청크("스노우볼 (굴리다) (중립): …", "가출 / 유기 (비하): …")의 머리에서 용어 이름을 뽑는다. 한 글자 용어는 다른 말과 겹쳐서 뺀다. */
export function slangTerms(chunks: { type: string; text: string }[]): string[] {
  return chunks.filter((c) => c.type === "concept")
    .flatMap((c) => c.text.split(/\s\(|:/)[0].split(/\s*[/,]\s*/))
    .map((t) => t.trim()).filter((t) => t.length >= 2 && !t.includes("○"));
}

/** 은어 항목 머리말의 줄기: "○○ 조지다 (조지는…) (중립): …" → "조지". 두 글자 미만이면 null(매칭하지 않음). */
export function slangStem(text: string): string | null {
  const stem = text.split(/\s\(|:/)[0].replace(/○/g, "").trim().replace(/다$/, "");
  return stem.length >= 2 ? stem : null;
}

export const TOPICS = [
  { label: "운영의 기본 흐름", q: "운영의 기본 흐름 알려줘" },
  { label: "CS·라인전", q: "CS(미니언 막타)가 뭐야?" },
  { label: "시야와 와드", q: "시야와 와드 알려줘" },
  { label: "오브젝트(드래곤·남작)", q: "오브젝트가 뭐야?" },
  { label: "한타", q: "한타 할 때 뭘 해야 해?" },
  { label: "포지션 고르기", q: "포지션 고르는 법 알려줘" },
  { label: "연습 순서", q: "입문자 연습 순서 알려줘" },
];
