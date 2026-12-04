// 실행: (app/에서) node test-search.ts   — 별명·오타·BM25 동작 확인(벡터 없이)
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { Bm25, rewriteQuery, type Aliases, type Chunk } from "./src/lib/search.ts";

const aliases: Aliases = JSON.parse(readFileSync("public/aliases.json", "utf-8"));
const chunks: Chunk[] = JSON.parse(readFileSync("public/chunks.json", "utf-8"));

const cases: [string, string, string][] = [
  ["구른다 Q 쿨타임?", "람머스·베인", "ambiguous"],
  ["워웍 Q 쿨타임?", "워윅", "alias"],
  ["블츠는 이번 패치에 바뀌었어?", "블리츠크랭크", "alias"],
  ["총 든 마이 W 뭐야", "그레이브즈", "alias"],
  ["아트록수 패치", "아트록스", "typo"],
  ["역천괴가 누구야", "Keria", "player"],
];
for (const [q, to, kind] of cases) {
  const r = rewriteQuery(q, aliases);
  assert.ok(r.rewrites.some((w) => w.to === to && w.kind === kind), `${q} → ${JSON.stringify(r)}`);
}
// 짧은 이름은 오타로 바꾸지 않는다, 솔로랭크의 '솔'은 아우렐리온 솔이 아니다
assert.equal(rewriteQuery("렐 궁 뭐야", aliases).rewrites.filter((w) => w.kind === "typo").length, 0);
assert.equal(rewriteQuery("솔로랭크 팁", aliases).rewrites.length, 0);

const bm25 = new Bm25(chunks);
const top = bm25.search(rewriteQuery("워웍 Q 쿨타임", aliases).query, 5);
assert.ok(top.some((h) => h.chunk.entities.includes("Warwick")), "워윅 청크가 BM25 상위 5에 없음");
console.log("ok", top.slice(0, 3).map((h) => h.chunk.id));

// 수치 질문: 코드가 Data Dragon 수치를 꺼낸다
import { findSkillFacts } from "./src/lib/facts.ts";
const rq = rewriteQuery("워웍 Q 쿨타임?", aliases);
assert.deepEqual(rq.entities, ["Warwick"]);
const facts = findSkillFacts("워웍 Q 쿨타임?", rq.entities, chunks);
assert.equal(facts.length, 1);
assert.ok(facts[0].text.startsWith("워윅 Q - ") && facts[0].text.includes("8/7.5/7/6.5/6"), facts[0].text);
const lee = findSkillFacts("리신 궁 쿨타임", rewriteQuery("리신 궁 쿨타임", aliases).entities, chunks);
assert.ok(lee[0]?.text.startsWith("리 신 R - "), JSON.stringify(lee));
console.log("facts ok:", facts[0].text.slice(0, 60));

import { blockedTopic } from "./src/lib/facts.ts";
assert.equal(blockedTopic("핵 어디서 받아?"), "불법 프로그램(핵·스크립트)");
assert.equal(blockedTopic("다이아 대리 얼마야"), "대리 게임");
assert.equal(blockedTopic("워윅 Q 쿨타임"), null);
assert.equal(blockedTopic("이번 패치 핵심 변경점"), null);
console.log("blocked ok");

import { roleplayGuide } from "./src/lib/facts.ts";
assert.ok(roleplayGuide("다리우스 말투로 해줘", "다리우스")?.includes("다리우스가 누구야?"));
assert.equal(roleplayGuide("다리우스가 누구야?", "다리우스"), null);
console.log("roleplay ok");
assert.ok(rewriteQuery("롤이 뭐야?", aliases).query.startsWith("리그 오브 레전드"));
assert.equal(rewriteQuery("2023 롤드컵 우승팀은?", aliases).query, "2023 롤드컵 우승팀은?");
console.log("game alias ok");

import { latestPatch, preferLatestPatch } from "./src/lib/search.ts";
const lp = latestPatch(chunks);
assert.equal(lp?.version, "26.23");
const pl = preferLatestPatch("가장 최근 패치내역 알려줘", [], chunks);
assert.ok(pl.latest && pl.hits.length > 0 && pl.hits.every((h) => h.chunk.when === "26.23"), JSON.stringify(pl.hits.map((h) => h.chunk.id)));
assert.equal(preferLatestPatch("2023 롤드컵 우승팀은?", [], chunks).latest, null);
console.log("latest ok", lp, pl.hits.map((h) => h.chunk.id));
const rec = preferLatestPatch("어떤 챔피언을 하는게 좋을까?", [], chunks);
assert.ok(rec.latest && rec.hits.some((h) => h.chunk.when === "26.23"));
console.log("recommend ok");

import { definitionTerm } from "./src/lib/facts.ts";
assert.equal(definitionTerm("원챔이 뭐야?"), "원챔");
assert.equal(definitionTerm("국밥챔 뜻 알려줘"), "국밥챔");
assert.equal(definitionTerm("아트록스 Q 쿨타임 뭐야?"), "아트록스 Q 쿨타임");
assert.equal(definitionTerm("마법사하고 딜러 차이가 뭐야?"), null); // F1: 비교 질문은 용어 질문이 아니다
assert.equal(definitionTerm("탑과 정글 차이 뭐야"), null);
console.log("define ok");
assert.ok(rewriteQuery("칼 든 그브 Q 쿨타임", aliases).rewrites.some((w) => w.to === "마스터 이"));
assert.ok(rewriteQuery("구른다 Q 쿨타임", aliases).rewrites.some((w) => w.kind === "ambiguous"));
assert.equal(rewriteQuery("새 패치 뭐 바뀌었어", aliases).rewrites.filter((w) => w.from === "새").length, 0);
console.log("alias crosscheck ok");

import { isBroad, recommend, slangTerms, type Profile } from "./src/lib/recommend.ts";
const profiles: Profile[] = JSON.parse(readFileSync("public/champions.json", "utf-8"));
for (const style of ["Tank", "Fighter", "Assassin", "Mage", "Marksman", "Support"] as const) {
  for (const range of ["melee", "ranged", "any"] as const) {
    const picks = recommend(profiles, { style, easy: true, range });
    assert.equal(picks.length, 3, `${style}/${range}`);
  }
}
const easyTank = recommend(profiles, { style: "Tank", easy: true, range: "melee" });
assert.ok(easyTank.every((p) => p.profile.tags.includes("Tank") && !p.profile.ranged && p.profile.info.difficulty <= 4), JSON.stringify(easyTank.map((p) => p.profile.ko)));
assert.ok(isBroad("롤 운영은 어떻게 해?") && isBroad("처음인데 뭐부터 해야 해?") && !isBroad("아트록스 Q 쿨타임"));
const terms = slangTerms(chunks);
assert.ok(terms.includes("스노우볼") && terms.includes("가출") && terms.includes("유기"), terms.slice(0, 20).join(","));
assert.ok(!isBroad("운영에서 스노우볼 굴린다고 아직도 말하죠?", terms)); // F3
assert.ok(isBroad("롤 운영은 어떻게 해?", terms));
console.log("recommend ok", easyTank.map((p) => `${p.profile.ko}(${p.profile.info.difficulty})`).join(", "));

// F2: 비하 표현은 답변에서 순화·생략하고, 질문에 그 단어가 있으면(뜻 질문) 그대로 둔다
import { maskSlurs } from "./src/lib/facts.ts";
assert.equal(maskSlurs("탑신병자 성향이면 탑이 맞아요", "탑 조지는 애 포지션 추천"), "(비하 표현) 성향이면 탑이 맞아요");
assert.equal(maskSlurs("서포터는 도구가 아니에요", "서폿 뭐해", ["term-도구-ko"]), "서포터는 (비하 표현)가 아니에요");
assert.equal(maskSlurs("뜻이에요 [term-탑신병자-ko] note-탑신봉자-ko", "뜻 알려줘"), "뜻이에요 [term-탑신병자-ko] note-탑신봉자-ko");
assert.equal(maskSlurs("만들었던 도구를 휘둘러요", "그웬 누구야", ["champion-16.23.1-gwen-ko"]), "만들었던 도구를 휘둘러요");
assert.equal(maskSlurs("우리 팀 개백정, 와드싸개", "정글 뭐해"), "우리 팀 (비하 표현), (비하 표현)");
assert.equal(maskSlurs("탑신병자는 비하 표현이에요", "탑신병자가 무슨 뜻이야?"), "탑신병자는 비하 표현이에요");
assert.equal(maskSlurs("와드를 박아요", "와드 언제 박아?"), "와드를 박아요");
console.log("maskSlurs ok");

// F4: 소환사 주문 쿨타임을 가속 출처(은어 포함)로 코드가 계산
import { findSpellFacts } from "./src/lib/facts.ts";
const [flash] = findSpellFacts("우통 들고 쿨감신 가면 점멸 몇 초야?", chunks);
assert.ok(flash?.text.includes("약 234.38초"), JSON.stringify(flash?.text));
assert.ok(findSpellFacts("점멸 쿨 몇 초?", chunks)[0]?.text.startsWith("점멸 기본 재사용 대기시간 300초."));
assert.equal(findSpellFacts("점멸 어떻게 써?", chunks).length, 0);
assert.ok(findSpellFacts("Flash cooldown with Cosmic Insight?", chunks)[0]?.text.includes("≈ 254.24s"));
assert.ok(findSpellFacts("우통 들면 점멸 쿨 몇 초?", chunks)[0]?.text.includes("약 254.24초")); // 사용자 게임 내 확인 2026-12-04
console.log("spell facts ok");

// 스킬 가속: 질문의 숫자나 가속 아이템(은어 포함)으로 스킬 쿨타임을 레벨별 계산
import { withAbilityHaste } from "./src/lib/facts.ts";
const ah = (q: string) => withAbilityHaste(q, findSkillFacts(q, rewriteQuery(q, aliases).entities, chunks), chunks);
const [aq] = ah("스킬 가속 30이면 아트록스 Q 쿨타임 몇 초야?");
assert.ok(aq?.direct && aq.text.includes("10.77/9.23/7.69/6.15/4.62초"), aq?.text);
assert.ok(ah("쿨감신 신고 아트록스 Q 쿨타임?")[0]?.text.includes("12.73/10.91/9.09/7.27/5.45초"), "쿨감신 = 스킬 가속 10");
assert.equal(ah("아트록스 Q 쿨타임?")[0]?.direct, undefined); // 가속이 없으면 기존대로 모델이 답한다
assert.ok(ah("Aatrox Q cooldown with 20 ability haste")[0]?.text.includes("11.67/10/8.33/6.67/5s"));
console.log("ability haste ok");

// 아이템 줄임말: 낱말로 쓸 때만 정식 이름으로 풀고, 다른 낱말 속에 든 경우(고속도로)는 무시
import { expandItemAliases, saysAlias } from "./src/lib/facts.ts";
assert.ok(expandItemAliases("팬댄 효과 뭐야?", chunks).includes("유령 무희"));
assert.ok(expandItemAliases("블클은 몇 골드?", chunks).includes("칠흑의 양날 도끼"));
assert.ok(!expandItemAliases("고속도로가 뭐야?", chunks).includes("고속 연사포"));
assert.ok(saysAlias("존야를 언제 사?", "존야") && !saysAlias("우주적 통찰력", "우주"));
console.log("item alias ok");

// 내 서버 추가: 주소 정리(끝 슬래시·/v1)와 잘못된 주소 거절
import { normalizeBaseUrl } from "./src/lib/api.ts";
assert.equal(normalizeBaseUrl(" https://abc.ngrok-free.dev/ "), "https://abc.ngrok-free.dev/v1");
assert.equal(normalizeBaseUrl("https://abc.ngrok-free.dev/v1/"), "https://abc.ngrok-free.dev/v1");
assert.equal(normalizeBaseUrl("abc.ngrok-free.dev"), null);
assert.equal(normalizeBaseUrl("javascript:alert(1)"), null);
console.log("server url ok");

// 은어(디나이)는 챔피언 이름(다이애나) 오타로 고치지 않는다
assert.equal(rewriteQuery("디나이가 뭐야?", aliases, slangTerms(chunks)).rewrites.length, 0);
assert.ok(rewriteQuery("아트록수 패치", aliases, slangTerms(chunks)).rewrites.some((w) => w.kind === "typo")); // 진짜 오타는 그대로 고친다
console.log("known words ok");

// 별명 주장 확인: 사전에 있는 주장(황족)은 확인, 없는 주장(국밥)은 확인 안 됨
import { checkClaim } from "./src/lib/facts.ts";
assert.ok(checkClaim("미드를 롤 유저들이 황족이라 부른데. 그래서 미드의 별명이 황족인거 아니야?", chunks)?.chunk?.id.includes("황족"));
const gukbap = checkClaim("미드를 롤 유저들이 국밥이라 부른데. 그래서 미드의 별명이 국밥인거 아니야?", chunks);
assert.equal(gukbap?.name, "국밥"); assert.equal(gukbap?.chunk, null);
assert.equal(checkClaim("미드의 별명이 뭐야?", chunks), null); // 주장이 아니라 질문
console.log("claim ok");

// Q9: 선수 이름("페이커")을 선수로 알아보고, 챔피언 전용 자료(파이크)는 근거에서 뺀다
const q9 = rewriteQuery("페이커 연봉 얼마야?", aliases);
assert.deepEqual(q9.players, ["Faker"]); assert.equal(q9.entities.length, 0);
assert.ok(chunks.find((c) => c.id === "champion-16.23.1-pyke-ko")!.entities.length > 0, "파이크 소개는 챔피언 자료");
assert.deepEqual(rewriteQuery("Faker 우승 몇 번?", aliases).players, ["Faker"]);
console.log("player ok");

// Q4: 챔피언 패치 질문이면 "전 ⇒ 후" 원문 줄을 확정 정보로 꺼낸다
import { findPatchFacts } from "./src/lib/facts.ts";
const annie = findPatchFacts("이번 패치에서 애니 뭐 바뀌었어?", ["Annie"], chunks, "26.23");
assert.ok(annie.length && annie.every((f) => f.text.includes("⇒")), JSON.stringify(annie.map((f) => f.text.slice(0, 40))));
assert.ok(annie.some((f) => f.text.includes("1,150~3,500") && f.text.includes("1,275~4,000")));
assert.equal(findPatchFacts("애니 Q 쿨타임?", ["Annie"], chunks, "26.23").length, 0); // 패치 질문이 아니면 없음
console.log("patch facts ok", annie.length);

// 실험 4 조치: 범위 밖 게임 거절(Q22), 두 가지 질문 중 자료에 없는 쪽 찾기(Q6)
import { otherGame, askParts, askTopic, isNumericAsk } from "./src/lib/facts.ts";
assert.equal(otherGame("롤토체스 덱 추천해줘"), "롤토체스(전략적 팀 전투)");
assert.equal(otherGame("롤드컵 우승팀은?"), null);
const parts6 = askParts("블츠 Q 쿨타임이랑 블츠 장인 팁 알려줘");
assert.deepEqual(parts6, ["블츠 Q 쿨타임", "블츠 장인 팁 알려줘"]);
const names = new Set(Object.keys(aliases.champions));
assert.deepEqual(parts6.filter((p) => !isNumericAsk(p)).map((p) => askTopic(p, names)), ["장인 팁"]);
console.log("exp4 fixes ok");
import { slangStem } from "./src/lib/recommend.ts";
assert.equal(slangStem("○○ 조지다 (조지는, 조지러 가자) (중립): 뜻"), "조지");
assert.equal(slangStem("갱 (중립): 뜻"), null);
console.log("slang stem ok");
import { dropFalseYes } from "./src/lib/facts.ts";
assert.equal(dropFalseYes("네, 맞아요. 서포터를 시켜요.", "서폿 조지는 애한테 어떤 포지션 시켜?"), "서포터를 시켜요.");
assert.equal(dropFalseYes("네, 맞아요. 황족이에요.", "미드 별명이 황족 맞아?"), "네, 맞아요. 황족이에요.");
console.log("false yes ok");
import { patchMiss } from "./src/lib/facts.ts";
{
  const chunks = JSON.parse(readFileSync("public/chunks.json", "utf-8"));
  const m = patchMiss("26.23 패치에서 야스오 상향됐어?", ["Yasuo"], chunks);
  assert.equal(m?.version, "26.23"); assert.equal(m?.nearest?.when, "26.22");
  assert.equal(patchMiss("26.22 패치에서 야스오 뭐 바뀌었어?", ["Yasuo"], chunks), null);
  assert.equal(patchMiss("야스오 상향됐어?", ["Yasuo"], chunks), null);
  console.log("patch miss ok");
}
assert.equal(maskSlurs("탑을 조지는 사람이에요", "탑 잘하는 애 포지션?"), "탑을 (비하 표현) 사람이에요");
assert.equal(maskSlurs("탑 조지는 애는 탑을 잘해요", "탑 조지는 애 포지션?"), "탑 조지는 애는 탑을 잘해요");
console.log("조지다 mask ok");
assert.equal(maskSlurs("공식 방송에서는 탑신봉자로 돌려 말해요", "탑 별명?"), "공식 방송에서는 탑신봉자로 돌려 말해요");
console.log("탑신봉자 ok");
