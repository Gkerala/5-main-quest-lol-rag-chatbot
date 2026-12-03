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
console.log("define ok");
assert.ok(rewriteQuery("칼 든 그브 Q 쿨타임", aliases).rewrites.some((w) => w.to === "마스터 이"));
assert.ok(rewriteQuery("구른다 Q 쿨타임", aliases).rewrites.some((w) => w.kind === "ambiguous"));
assert.equal(rewriteQuery("새 패치 뭐 바뀌었어", aliases).rewrites.filter((w) => w.from === "새").length, 0);
console.log("alias crosscheck ok");

import { isBroad, recommend, type Profile } from "./src/lib/recommend.ts";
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
console.log("recommend ok", easyTank.map((p) => `${p.profile.ko}(${p.profile.info.difficulty})`).join(", "));
