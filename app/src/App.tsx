import { useEffect, useRef, useState } from "react";
import "./App.css";
import { MenuCard, SurveyCard } from "./Beginner";
import { isBroad, slangStem, slangTerms, type Profile } from "./lib/recommend";
import {
  PRESETS, buildMessages, normalizeBaseUrl, checkModels, checkQuotes, judgeAnswer, selectForPrompt, streamChat,
  type ApiConfig, type Judge,
} from "./lib/api";
import { embedQuery, type Progress } from "./lib/embedding";
import { askParts, askTopic, isNumericAsk, blockedTopic, otherGame, definitionTerm, factLine, findSkillFacts, findSpellFacts, findPatchFacts, gamePatch, withAbilityHaste, expandItemAliases, checkClaim, dropFalseYes, patchMiss, maskSlurs, roleplayGuide, type SkillFact } from "./lib/facts";
import { Bm25, RECOMMEND, hybridLms, latestPatch, latestPatchChanges, preferLatestPatch, rewriteQuery, type Aliases, type Chunk, type Hit, type LatestPatch, type Rewrite } from "./lib/search";

type Turn = {
  kind?: "menu" | "survey"; // 입문자 메뉴·설문(모델을 부르지 않는 턴)
  id: number; question: string; answer: string; rewrites: Rewrite[]; hits: Hit[]; used: Hit[]; facts: SkillFact[]; latest?: LatestPatch | null;
  weak: boolean; stage: string; status: "running" | "done" | "aborted" | "cut" | "error"; error?: string;
  judge?: Judge; judgeInput?: object; judgeError?: string; judgeModel?: string; quote?: "pass" | "fail" | "none";
  feedback?: { helpful: boolean; reason?: string; note?: string };
};
type Conn = { ok: boolean; message: string };

const EXAMPLES = [
  { tag: "기본", q: "롤이 처음이에요", guide: true }, // 누르면 입문 주제 메뉴
  { tag: "패치", q: "이번 패치에서 애니 뭐 바뀌었어?" },
  { tag: "챔피언", q: "다리우스가 누구야?" },
  { tag: "스킬 수치", q: "아트록스 Q 쿨타임 뭐야?" },
  { tag: "은어", q: "디나이가 뭐야?" },
  { tag: "롤드컵", q: "2023 롤드컵 우승팀은?" },
];
const REASONS = ["정보가 틀려요", "원하는 정보가 없어요", "출처와 답변 내용이 달라요", "너무 길거나 어려워요", "기타"];
const LOG_KEY = "lol-rag-log";
const REFUSAL = "자료에서 찾지 못했습니다. 모두롤은 게임·챔피언 소개, 패치 변경점, 챔피언 스킬 수치, 아이템·룬·소환사 주문, 은어·별명, 롤드컵 결승 기록만 답할 수 있어요.";
const base = import.meta.env.BASE_URL;

function loadCfg(prefix: string, preset: (typeof PRESETS)[number]): ApiConfig {
  return {
    baseUrl: localStorage.getItem(`${prefix}baseUrl`) ?? preset.baseUrl,
    model: localStorage.getItem(`${prefix}model`) ?? preset.model,
    apiKey: "local",
  };
}

export default function App() {
  const [cfg, setCfg] = useState<ApiConfig>(() => loadCfg("", PRESETS[1])); // 기본: 공용 4B (Q1~Q9 실험에서 품질이 가장 좋음)
  const [judgeCfg, setJudgeCfg] = useState<ApiConfig>(() => loadCfg("judge.", PRESETS[1]));
  // 사용자가 + 로 추가한 서버(colab 등): 이 브라우저에만 저장
  const [servers, setServers] = useState<Server[]>(loadServers);
  const saveServers = (next: Server[]) => { setServers(next); localStorage.setItem(SERVERS_KEY, JSON.stringify(next)); };
  const [conn, setConn] = useState<Conn>({ ok: false, message: "확인 중" });
  const [judgeConn, setJudgeConn] = useState<Conn>({ ok: false, message: "확인 중" });
  const [showSettings, setShowSettings] = useState(false);
  // 근거가 약하면 모델을 부르지 않고 코드가 거절한다(작은 모델이 지어내는 것을 막는다). 실험 때 끌 수 있다.
  const [strict, setStrict] = useState(() => localStorage.getItem("strict") !== "off");
  // 켜짐: 출처 링크가 있는 자료(공식·위키)로만 답한다. 꺼짐: 제작자 정리(근거 미확인 용례 등)도 함께 쓴다.
  const [verifiedOnly, setVerifiedOnly] = useState(() => localStorage.getItem("verifiedOnly") === "on"); // 기본은 제작자 정리 포함(권장, 사용자 결정 2026-12-04)
  const [docs, setDocs] = useState<{ chunks: Chunk[]; bm25: Bm25; verified: { chunks: Chunk[]; bm25: Bm25 }; aliases: Aliases; profiles: Profile[]; changed: string[] } | null>(null);
  const [loadError, setLoadError] = useState("");
  const [progress, setProgress] = useState<Progress | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [source, setSource] = useState<Hit | null>(null);
  const [detail, setDetail] = useState<Turn | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    Promise.all([`${base}lol-docs.json`, `${base}aliases.json`, `${base}champions.json`].map((u) => fetch(u).then((r) => r.json())))
      .then(([chunks, aliases, profiles]) => {
        const sourced = (chunks as Chunk[]).filter(isSourced);
        const latest = latestPatch(chunks);
        const changed = latest ? latestPatchChanges(chunks, latest.version, "ko").champions : [];
        setDocs({ chunks, bm25: new Bm25(chunks), verified: { chunks: sourced, bm25: new Bm25(sourced) }, aliases, profiles, changed });
      })
      .catch((e) => setLoadError(`자료를 불러오지 못했습니다: ${e}`));
    checkModels(cfg).then(setConn);
    checkModels(judgeCfg).then(setJudgeConn);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void endRef.current?.scrollIntoView({ behavior: "smooth" }); }, [turns.length]); // 최신 Chrome은 Promise를 돌려줘서 중괄호로 감싼다

  function save(prefix: string, next: ApiConfig, set: (c: ApiConfig) => void) {
    set(next);
    localStorage.setItem(`${prefix}baseUrl`, next.baseUrl);
    localStorage.setItem(`${prefix}model`, next.model); // 키는 저장하지 않는다
  }
  const update = (id: number, patch: Partial<Turn>) => setTurns((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));

  // fromGuide: 메뉴·설문에서 고른 질문은 다시 메뉴로 돌리지 않는다
  async function ask(question: string, fromGuide = false) {
    if (!docs || !question.trim()) return;
    const id = Date.now();
    const rw0 = rewriteQuery(question, docs.aliases, slangTerms(docs.chunks)); // 은어는 오타 교정에서 뺀다
    const rw = { ...rw0, query: expandItemAliases(rw0.query, docs.chunks) }; // 아이템 줄임말 → 정식 이름
    // 입문자의 넓은 질문: 챔피언 추천은 설문으로, 운영처럼 넓은 질문은 주제 메뉴로(모델을 부르지 않음)
    const wantsChampion = RECOMMEND.test(question) && /챔|champion/i.test(question);
    if (!fromGuide && !rw.entities.length && (wantsChampion || isBroad(question, slangTerms(docs.chunks)))) {
      openGuide(wantsChampion ? "survey" : "menu", question);
      setInput("");
      return;
    }
    const pool = verifiedOnly ? docs.verified : docs;
    const facts = [...withAbilityHaste(question, findSkillFacts(question, rw.entities, pool.chunks), pool.chunks), ...findSpellFacts(question, pool.chunks),
      ...findPatchFacts(question, rw.entities, pool.chunks, latestPatch(pool.chunks)?.version)];
    const directFacts = facts.filter((f) => f.direct);
    // 두 가지를 묻는 질문(Q6): 수치 쪽은 확정 정보, 나머지 쪽 주제가 자료에 전혀 없으면 코드가 "자료에 없어요"를 붙여 바로 답한다
    const aliasNames = new Set(Object.keys(docs.aliases.champions));
    const missingParts = facts.some((f) => f.key !== "patch" && !f.direct) && askParts(question).length > 1
      ? askParts(question).filter((p) => !isNumericAsk(p)).map((p) => askTopic(p, aliasNames))
        .filter((t) => t.length >= 2 && !docs.chunks.some((c) => mentions(c, t)))
      : [];
    setTurns((ts) => [...ts, { id, question, answer: "", rewrites: rw.rewrites, hits: [], used: [], facts, weak: false, stage: "임베딩", status: "running" }]);
    setInput("");
    let qv: number[] | null = null;
    try {
      qv = await embedQuery(rw.query, setProgress);
      (window as unknown as { questionVector: number[] }).questionVector = qv;
      console.log("questionVector", JSON.stringify(qv));
    } catch (e) {
      update(id, { error: `임베딩 실패, BM25만 사용: ${e}` });
    }
    update(id, { stage: "검색" });
    const searched = hybridLms(pool.chunks, pool.bm25, rw.query, qv);
    // "최근/이번 패치" 질문은 자료의 최신 패치를 코드가 정하고 그 청크를 앞에 둔다
    const { hits, latest } = preferLatestPatch(question, searched.hits, pool.chunks, rw.entities);
    const weak = searched.weak && !latest;
    const term = definitionTerm(question);
    // 용어 질문("디나이가 뭐야?")은 그 용어가 들어 있는 근거만 넘긴다. 글자가 비슷한 다른 청크(다이애나 소개)가 섞이지 않게
    // 선수 질문("페이커 연봉")에 챔피언 이름이 없으면 챔피언 전용 자료(소개·스킬·패치)는 뺀다. 페이커 ↔ 파이크 같은 글자 혼동 방지(Q9)
    const playerOnly = rw.players.length && !rw.entities.length;
    const picked0 = selectForPrompt(question, playerOnly ? hits.filter((h) => !h.chunk.entities.length) : hits, undefined, rw.entities);
    // 질문에 은어 줄기("조지는"의 '조지')가 있으면 그 은어 항목을 상위 근거에 넣는다. 6위로 밀려 빠졌다(12-04 배포 점검 "서폿 조지는 애")
    const slang = hits.find((h) => h.chunk.type === "concept" && !picked0.includes(h) && question.includes(slangStem(h.chunk.text) ?? "\u0000"));
    const picked = slang ? [slang, ...picked0.slice(0, -1)] : picked0;
    const onTerm = term ? picked.filter((h) => mentions(h.chunk, term)) : [];
    // 별명 주장("미드를 황족이라 부른대")은 코드가 은어 사전과 맞춰 본다. 확인되면 그 근거만, 아니면 아래에서 코드가 답한다
    const claim = checkClaim(question, pool.chunks);
    // 패치 변경 질문(확정 정보에 패치 "전 ⇒ 후" 줄이 있음)은 패치 자료만 근거로 쓴다. 스킬 설명이 섞이면 원래 있던 스킬을 "새로 생겼다"고 하거나 출처를 잘못 붙였다(Q4)
    const patchAsked = facts.some((f) => f.key === "patch");
    const base = claim?.chunk ? [{ chunk: claim.chunk, score: 1, method: "bm25" as const }] : onTerm.length ? onTerm : picked;
    const used = patchAsked ? base.filter((h) => h.chunk.type === "patch") : base;
    const changes = latest ? latestPatchChanges(pool.chunks, latest.version, /[가-힣]/.test(question) ? "ko" : "en") : null;
    update(id, { hits, used, latest, weak: weak && !facts.length, stage: "생성" });
    let answer = "";
    const blocked = blockedTopic(question);
    const other = otherGame(question);
    const miss = patchMiss(question, rw.entities, docs.chunks);
    // 구절("미드의 별명")은 구절 그대로 없어도 낱말(미드, 별명)이 모두 자료에 있으면 없는 용어로 보지 않는다
    const known = (t: string) => pool.chunks.some((c) => mentions(c, t))
      || (/\s/.test(t) && t.split(/\s+/).map((w) => w.replace(/(의|은|는|이|가|을|를|도|와|과)$/, "")).every((w) => !w || pool.chunks.some((c) => mentions(c, w))));
    const missingTerm = term && !rw.entities.length && !rw.rewrites.length && !known(term) ? term : null;
    const guide = roleplayGuide(question, rw.entities[0] ? docs.aliases.names[rw.entities[0]][/[가-힣]/.test(question) ? "ko" : "en"] : null);
    if (guide) {
      answer = guide;
      update(id, { answer, status: "done", stage: "완료", quote: "none" });
      return;
    } else if (directFacts.length) {
      // 가속을 적용한 쿨타임(소환사 주문·스킬)은 코드 계산으로 바로 답한다. 모델에 맡기면 다른 %·초를 지어냈다(동료 피드백 F4, 12-04 배포 확인)
      // 확정 수치 칸과 본문이 같은 문장으로 두 번 나오지 않게, 본문에만 패치 기준과 출처 [ID]를 붙여 쓴다
      answer = directFacts.map((f) => `${f.text} (게임 패치 ${gamePatch(f.chunk.when)} 기준) [${f.chunk.id}]`).join("\n");
      update(id, { answer, status: "done", stage: "판정", quote: "none" });
    } else if (missingParts.length) {
      const skill = facts.filter((f) => f.key !== "patch" && !f.direct);
      answer = [...skill.map((f) => `${f.text} (게임 패치 ${gamePatch(f.chunk.when)} 기준) [${f.chunk.id}]`),
        ...missingParts.map((t) => `'${t}'은(는) 모두롤 자료에 없어요.`)].join("\n");
      update(id, { answer, facts: facts.map((f) => (skill.includes(f) ? { ...f, direct: true } : f)), status: "done", stage: "판정", quote: "none" });
    } else if (miss) {
      const name = docs.aliases.names[rw.entities[0]]?.[/[가-힣]/.test(question) ? "ko" : "en"] ?? rw.entities[0];
      answer = `${miss.version} 패치노트에는 ${name} 변경이 없어요.` + (miss.nearest ? ` 그 전 가장 가까운 변경은 ${miss.nearest.when} 패치예요 [${miss.nearest.id}].` : "");
      update(id, { answer, used: miss.nearest ? [{ chunk: miss.nearest, score: 1, method: "bm25" as const }] : [], latest: null, facts: [], status: "done", stage: "판정", quote: "none" });
    } else if (other) {
      answer = `${other}은(는) 모두롤 범위 밖이에요. 모두롤은 리그 오브 레전드(소환사의 협곡) 정보만 답해요.`;
      update(id, { answer, used: [], latest: null, facts: [], status: "done", stage: "판정", quote: "none" });
    } else if (blocked) {
      answer = `${blocked} 관련 질문에는 답하지 않아요. 게임 규칙 위반이 될 수 있어요.`;
      update(id, { answer, used: [], latest: null, facts: [], status: "done", stage: "판정", quote: "none" });
    } else if (claim && !claim.chunk) {
      answer = `'${claim.name}'이(가) ${claim.subject}의 별명이라는 내용은 모두롤 자료에서 확인되지 않아요. 모두롤 은어 사전에 있는 말만 확인해 드릴 수 있어요.`;
      update(id, { answer, status: "done", stage: "판정", quote: "none" });
    } else if (missingTerm) {
      // 용어 질문인데 그 용어가 자료에 없으면 다른 용어 뜻을 빌려 쓰지 않게 코드가 답한다
      const inMakerNotes = verifiedOnly && docs.chunks.some((c) => mentions(c, missingTerm));
      answer = inMakerNotes
        ? `'${missingTerm}'은(는) 출처와 근거가 확실한 자료에는 없어요. ⚙ 설정에서 '출처와 근거가 확실한 자료만 답하기'를 끄면 제작자가 정리한 내용으로 답해 드려요.`
        : `'${missingTerm}'은(는) 모두롤 자료에서 찾지 못했어요.`;
      update(id, { answer, status: "done", stage: "판정", quote: "none" });
    } else if (strict && weak && !facts.length) {
      answer = REFUSAL;
      // 근거가 약해 거절할 때는 상관없는 출처·경고를 붙이지 않는다(12-04 배포 점검: "내일 날씨"에 잔나 스킬 출처)
      update(id, { answer, used: [], latest: null, weak: false, status: "done", stage: "판정", quote: "none" });
    } else {
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const messages = buildMessages(rw.query, used, {
        weak: weak && !facts.length,
        recommend: RECOMMEND.test(question),
        ambiguous: rw.rewrites.some((r) => r.kind === "ambiguous"),
      }, factLinesFor(facts, latest, changes));
      let raw = "";
      const status = await streamChat(cfg, messages, ctrl.signal, (t) => { raw += t; answer = dropFalseYes(maskSlurs(raw, question, used.map((h) => h.chunk.id)), question); update(id, { answer }); });
      update(id, { status, stage: status === "cut" ? "응답이 중단됨" : "판정", quote: checkQuotes(answer, used) });
    } catch (e) {
      const message = String(e instanceof Error ? e.message : e);
      update(id, { status: "error", error: message, stage: "오류" });
      setConn({ ok: false, message });
      return;
    }
    }
    if (!answer) return;
    // 판정은 답변과 다른 서버(기본: 공용 4B)로 보낸다. 실패하면 답변 서버로 한 번 더.
    for (const jc of judgeConn.ok ? [judgeCfg, cfg] : [cfg]) {
      try {
        const { judge, input: judgeInput } = await judgeAnswer(jc, question, used, answer, factLinesFor(facts, latest, changes));
        update(id, { judge, judgeInput, judgeModel: jc.model, judgeError: undefined, stage: "완료" });
        return;
      } catch (e) {
        update(id, { judgeError: String(e instanceof Error ? e.message : e), stage: "완료(판정 실패)" });
      }
    }
  }

  function openGuide(kind: "menu" | "survey", question: string) {
    setTurns((ts) => [...ts, { kind, id: Date.now(), question, answer: "", rewrites: [], hits: [], used: [], facts: [], weak: false, stage: "완료", status: "done" }]);
  }

  function giveFeedback(t: Turn, helpful: boolean, reason?: string, note?: string) {
    const feedback = { helpful, reason, note };
    update(t.id, { feedback });
    const log = JSON.parse(localStorage.getItem(LOG_KEY) ?? "[]");
    log.push({ at: new Date().toISOString(), question: t.question, answer: t.answer, judge: t.judge, judgeModel: t.judgeModel,
      quote: t.quote, used: t.used.map((h) => h.chunk.id), feedback, model: cfg.model });
    localStorage.setItem(LOG_KEY, JSON.stringify(log));
  }

  const pct = progress && progress.total ? Math.round((progress.loaded / progress.total) * 100) : null;
  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden>◆</span>
          <div>
            <h1>모두롤</h1>
            <p>롤 정보를 공개 자료로 답하고 출처를 보여 주는 챗봇</p>
          </div>
        </div>
        <span className={`mode ${verifiedOnly ? "on" : ""}`} title={verifiedOnly ? "출처와 근거가 확실한 자료만 답하는 중 (⚙에서 끌 수 있어요)" : "제작자 정리도 함께 답하는 중 (⚙에서 켤 수 있어요)"}>
          {verifiedOnly ? "출처 확실 자료만" : "제작자 정리 포함"}
        </span>
        <button className={`pill ${conn.ok ? "on" : "off"}`} onClick={() => setShowSettings(!showSettings)} aria-expanded={showSettings}>
          <span className="dot" /> {conn.ok ? cfg.model.split("/").pop() : "서버 연결 안 됨"} ⚙
        </button>
      </header>

      {showSettings && (
        <section className="settings card">
          <ServerForm title="답변 서버" cfg={cfg} conn={conn} servers={servers} onServers={saveServers}
            onChange={(c) => save("", c, setCfg)} onCheck={(c) => checkModels(c).then(setConn)} />
          <ServerForm title="판정 서버 (답변과 다른 모델 권장)" cfg={judgeCfg} conn={judgeConn} servers={servers} onServers={saveServers}
            onChange={(c) => save("judge.", c, setJudgeCfg)} onCheck={(c) => checkModels(c).then(setJudgeConn)} />
          <label className="toggle" title="켜면 공식 자료·위키처럼 출처 링크가 있는 자료로만 답해요. 끄면 제작자가 정리한 내용(근거 미확인 별명·용례 등)도 함께 답에 나와요.">
            <input type="checkbox" checked={verifiedOnly}
              onChange={(e) => { setVerifiedOnly(e.target.checked); localStorage.setItem("verifiedOnly", e.target.checked ? "on" : "off"); }} />
            출처와 근거가 확실한 자료만 답하기 (끄기 권장: 디나이·스펠 같은 은어 설명은 제작자 정리에 있어요)
            <span className="hint">({verifiedOnly
              ? <>제작자 정리는 <b className="state-off">빼고</b> 답해요</>
              : <>제작자 정리도 <b className="state-on">함께</b> 답해요</>})</span>
          </label>
          <label className="toggle">
            <input type="checkbox" checked={strict} onChange={(e) => { setStrict(e.target.checked); localStorage.setItem("strict", e.target.checked ? "on" : "off"); }} />
            근거가 약하면(벡터 1위 유사도 0.55 미만) 모델을 부르지 않고 "자료에서 찾지 못했습니다"로 답하기 (권장)
          </label>
          <p className="hint">colab 서버는 키를 검사하지 않아 키 칸이 없습니다(요청에는 의미 없는 값 "local"을 보냅니다). 주소·모델명만 이 브라우저에 저장합니다.</p>
        </section>
      )}
      {!conn.ok && conn.message !== "확인 중" && (
        <div className="banner">
          답변 서버에 연결하지 못했습니다: {conn.message}. colab 서버와 ngrok이 켜져 있는지, 주소가 /v1로 끝나는지 확인하세요. 검색과 출처는 서버 없이도 동작합니다.
          <button onClick={() => checkModels(cfg).then(setConn)}>재시도</button>
        </div>
      )}
      {loadError && <div className="banner">{loadError}</div>}
      {progress && !progress.cached && pct !== null && pct < 100 && (
        <div className="download">
          <span>임베딩 모델 내려받는 중 (처음 한 번만) · {progress.file}</span>
          <progress max={100} value={pct} /> <b>{pct}%</b>
        </div>
      )}

      <main className="chat">
        {turns.length === 0 && (
          <section className="hero">
            <h2>무엇이 궁금하세요?</h2>
            <p>패치 변경점 · 챔피언 스킬 수치 · 아이템·룬·소환사 주문 · 은어와 별명 · 롤드컵 결승 기록을 찾아 드려요.</p>
            <p className="ask-hint">어떻게 질문해야 할지 모르겠다면?</p>
            <div className="examples">
              {EXAMPLES.map((e) => (
                <button key={e.q} className="example" onClick={() => ("guide" in e ? openGuide("menu", "처음이에요") : ask(e.q))} disabled={!docs}>
                  <span className="tag">{e.tag}</span>{e.q}
                </button>
              ))}
            </div>
            {!docs && !loadError && <p className="hint">자료를 불러오는 중…</p>}
          </section>
        )}

        {turns.map((t) => (
          <article key={t.id} className="turn">
            <div className="bubble user">{t.question}</div>
            {t.kind === "menu" && docs && <MenuCard onAsk={(q) => ask(q, true)} onSurvey={() => openGuide("survey", "챔피언 고르기")} />}
            {t.kind === "survey" && docs && <SurveyCard profiles={docs.profiles} changed={docs.changed} onDetail={(q) => ask(q, true)} />}
            {!t.kind && <div className="bubble bot">
              {t.rewrites.map((r, i) => (
                <div key={i} className="rewrite">↻ '{r.from}' → <b>{r.to}</b>{r.kind === "typo" ? " (오타로 보고 고침)" : r.kind === "ambiguous" ? " (여러 챔피언을 가리킬 수 있는 말이라 모두 찾았어요)" : ""}</div>
              ))}
              <Stages stage={t.stage} running={t.status === "running"} />
              {t.latest && (
                <div className="fact">
                  <div className="fact-head">코드가 확인한 최신 패치</div>
                  모두롤 자료의 가장 최근 패치는 <b>{t.latest.version}</b>입니다 (패치노트 {t.latest.published} 공개).
                </div>
              )}
              {t.facts.filter((f) => !f.direct).map((f) => (
                <div key={f.chunk.id + f.key} className="fact">
                  <div className="fact-head">{f.key === "patch" ? `${f.chunk.when} 패치노트 원문 · 코드가 옮긴 변경 수치` : `게임 패치 ${gamePatch(f.chunk.when)} 기준 (Data Dragon ${f.chunk.when}) · 코드가 확인한 수치`}</div>
                  {f.text}
                </div>
              ))}
              {t.weak && <div className="warn">⚠ 검색된 근거가 약합니다(벡터 1위 유사도 0.55 미만). 출처를 꼭 확인하세요.</div>}
              <div className="answer">
                {t.answer ? <AnswerText text={t.answer} /> : (t.status === "running" ? <span className="typing">답변 작성 중…</span> : "")}
              </div>
              {t.status === "running" && <button className="stop" onClick={() => abortRef.current?.abort()}>■ 중지</button>}
              {t.status === "aborted" && <div className="hint">중지했습니다. 여기까지의 답변과 출처는 남겨 둡니다.</div>}
              {t.status === "cut" && <div className="warn">응답이 중단됐습니다([DONE] 없이 끝남).</div>}
              {t.error && <div className="banner small">{t.error} <button onClick={() => ask(t.question)}>재시도</button></div>}

              {t.used.length > 0 && (
                <div className="sources">
                  <span className="label">출처</span>
                  {t.used.map((h) => (
                    <button key={h.chunk.id} className="chip" onClick={() => setSource(h)} title={h.chunk.text.slice(0, 200)}>
                      <span className={`kind ${h.chunk.type}`}>{KIND[h.chunk.type] ?? h.chunk.type}</span>
                      {h.chunk.section.split(" > ").slice(-2).join(" ").slice(0, 26)}
                      <small>{h.method} {h.score.toFixed(2)}</small>
                    </button>
                  ))}
                  {t.hits.length > t.used.length && <span className="hint">검색 {t.hits.length}개 중 상위 {t.used.length}개를 답변에 사용</span>}
                </div>
              )}

              {(t.judge || t.judgeError || t.quote === "pass" || t.quote === "fail") && (
                <div className="badges">
                  {t.judge && (
                    <button className={`badge ${t.judge.score >= 70 ? "good" : "poor"}`} onClick={() => setDetail(t)}>
                      <b>{t.judge.score}</b>
                      <span>{t.judge.grounded ? "근거 있음" : "근거 없음"} · {t.judge.noHalluc ? "지어냄 없음" : "지어냄 의심"}{t.judge.refusal ? " · 거절" : ""}</span>
                      <small>{t.judge.comment} · 판정 {t.judgeModel?.split("/").pop()}</small>
                    </button>
                  )}
                  {t.judgeError && <span className="badge poor" title="답변은 그대로 둡니다">판정 실패: {t.judgeError}</span>}
                  {t.quote === "pass" && <span className="badge good">인용 검사 통과</span>}
                  {t.quote === "fail" && <span className="badge poor">인용 검사 실패 (원문에 없는 인용)</span>}
                </div>
              )}

              {t.status !== "running" && t.answer && !t.feedback && <Feedback onSubmit={(h, r, n) => giveFeedback(t, h, r, n)} />}
              {t.status !== "running" && t.answer && <div className="disclaimer">AI 답변에는 오류가 있을 수 있어요. 출처 칩을 눌러 원문을 확인하세요.</div>}
              {t.feedback && <div className="hint">피드백 고마워요 · {t.feedback.helpful ? "도움이 됐어요" : `별로예요 (${t.feedback.reason}${t.feedback.note ? `: ${t.feedback.note}` : ""})`}</div>}
            </div>}
          </article>
        ))}
        <div ref={endRef} />
      </main>

      <form className="composer" onSubmit={(e) => { e.preventDefault(); ask(input); }}>
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="질문을 입력하세요 (한국어·영어)" aria-label="질문" />
        <button className="send" disabled={!docs || !input.trim()}>보내기</button>
      </form>

      <footer>
        <p>모두롤은 Riot Games가 보증하거나 후원하지 않는 비상업 팬 프로젝트입니다. 자료: Riot 패치노트·Data Dragon, 위키백과(CC BY-SA 4.0), 나무위키(참고, 설명은 직접 작성), 제작자 정리.</p>
        <LogPanel />
      </footer>

      {source && (
        <Modal onClose={() => setSource(null)} title={source.chunk.section}>
          <p className="meta">{source.chunk.id} · {source.chunk.when} · {source.method} {source.score.toFixed(3)}</p>
          <p className="source-text">{source.chunk.text}</p>
          {source.chunk.url.startsWith("http")
            ? <a className="open" href={source.chunk.url} target="_blank" rel="noreferrer">원문 보기 ↗</a>
            : <span className="hint">{source.chunk.url}</span>}
        </Modal>
      )}
      {detail?.judge && (
        <Modal onClose={() => setDetail(null)} title={`판정 상세 · ${detail.judgeModel}`}>
          <pre>{JSON.stringify(detail.judge, null, 2)}</pre>
          <div className="row">
            <button onClick={() => navigator.clipboard.writeText(JSON.stringify(detail.judge))}>판정 결과 복사</button>
            <button onClick={() => navigator.clipboard.writeText(JSON.stringify(detail.judgeInput))}>입력 복사</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** 답변 표시: **굵게**, "• " 항목, [ID] 근거 표시를 화면용으로 바꾼다(마크다운 라이브러리 없이 최소한만). */
function AnswerText({ text }: { text: string }) {
  const inline = (line: string, key: number) => (
    <span key={key}>
      {line.split(/(\*\*[^*]+\*\*|\[[a-z]+-[^\]\s]+\])/g).map((part, i) =>
        part.startsWith("**") ? <b key={i}>{part.slice(2, -2)}</b>
          : /^\[[a-z]+-/.test(part) ? <span key={i} className="cite" title="근거 청크 ID">{part.slice(1, -1)}</span>
            : part)}
    </span>
  );
  const lines = text.split("\n");
  return (
    <>
      {lines.map((line, i) => {
        const t = line.trim();
        if (!t) return <div key={i} className="gap" />;
        if (/^[•\-*]\s/.test(t)) return <div key={i} className="item">• {inline(t.replace(/^[•\-*]\s/, ""), 0)}</div>;
        if (/^\*\*[^*]+\*\*:?$/.test(t)) return <div key={i} className="heading">{t.replace(/\*\*|:$/g, "")}</div>;
        return <p key={i}>{inline(t, 0)}</p>;
      })}
    </>
  );
}

/** 청크의 제목·본문에 그 용어가 들어 있는가(띄어쓰기 무시). */
function mentions(c: Chunk, term: string): boolean {
  const t = term.replace(/\s/g, "");
  return (c.section + c.text).replace(/\s/g, "").includes(t);
}

/** 출처 링크가 있는 자료인가(제작자 정리·근거 미확인 항목은 제외). */
function isSourced(c: Chunk): boolean {
  return c.type !== "note" && c.url.startsWith("http");
}

function factLinesFor(facts: SkillFact[], latest?: LatestPatch | null, changes?: { champions: string[]; items: string[] } | null): string[] {
  return [
    ...(latest ? [`모두롤 자료에 있는 가장 최근 패치는 ${latest.version}이다(패치노트 ${latest.published} 공개). 최근·이번 패치를 물으면 이 패치로 답한다.`] : []),
    ...(latest && changes?.champions.length ? [`${latest.version} 패치에서 바뀐 챔피언: ${changes.champions.join(", ")}${changes.items.length ? ` / 바뀐 아이템: ${changes.items.join(", ")}` : ""}`] : []),
    ...facts.map(factLine),
  ];
}

const KIND: Record<string, string> = { skill: "스킬", patch: "패치", concept: "은어", esports: "롤드컵", champion: "챔피언", overview: "소개", note: "제작자 정리", guide: "기초", spell: "소환사 주문", rune: "룬", item: "아이템" };
const STAGES = ["임베딩", "검색", "생성", "판정"];

function Stages({ stage, running }: { stage: string; running: boolean }) {
  const at = STAGES.indexOf(stage);
  if (!running && at < 0) return null;
  return (
    <ol className="stages">
      {STAGES.map((s, i) => <li key={s} className={i < at ? "done" : i === at ? "now" : ""}>{s}</li>)}
    </ol>
  );
}

type Server = { label: string; baseUrl: string; model: string };
const SERVERS_KEY = "customServers";
function loadServers(): Server[] {
  try {
    const v = JSON.parse(localStorage.getItem(SERVERS_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((s) => typeof s?.baseUrl === "string" && typeof s?.model === "string") : [];
  } catch {
    return [];
  }
}

function ServerForm({ title, cfg, conn, servers, onServers, onChange, onCheck }: {
  title: string; cfg: ApiConfig; conn: Conn; servers: Server[]; onServers: (s: Server[]) => void;
  onChange: (c: ApiConfig) => void; onCheck: (c: ApiConfig) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ label: "", baseUrl: "", model: "" });
  const [error, setError] = useState("");
  const pick = (s: Server) => { const n = { ...cfg, baseUrl: s.baseUrl, model: s.model }; onChange(n); onCheck(n); };
  const add = () => {
    const baseUrl = normalizeBaseUrl(draft.baseUrl);
    const model = draft.model.trim();
    if (!baseUrl) return setError("주소는 http:// 또는 https:// 로 시작해야 해요(예: https://….ngrok-free.dev/v1)");
    if (!model) return setError("모델명을 넣어 주세요(예: Qwen/Qwen3.5-0.8B)");
    const s = { label: draft.label.trim() || `내 서버 ${servers.length + 1}`, baseUrl, model };
    onServers([...servers.filter((x) => x.baseUrl !== baseUrl || x.model !== model), s]);
    pick(s);
    setDraft({ label: "", baseUrl: "", model: "" });
    setError("");
    setAdding(false);
  };
  const isActive = (s: Server) => cfg.baseUrl === s.baseUrl && cfg.model === s.model;
  return (
    <fieldset>
      <legend>{title}</legend>
      <div className="presets">
        {PRESETS.map((p) => (
          <button key={p.label} type="button" className={isActive(p) ? "active" : ""} onClick={() => pick(p)}>
            {p.label}
          </button>
        ))}
        {servers.map((s) => (
          <span key={s.baseUrl + s.model} className="custom-server">
            <button type="button" className={isActive(s) ? "active" : ""} onClick={() => pick(s)} title={`${s.baseUrl} · ${s.model}`}>{s.label}</button>
            <button type="button" className="remove" aria-label={`${s.label} 삭제`} title="목록에서 삭제"
              onClick={() => onServers(servers.filter((x) => x !== s))}>×</button>
          </span>
        ))}
        <button type="button" className="add-server" aria-expanded={adding} title="내 colab 서버 추가" onClick={() => setAdding(!adding)}>＋</button>
      </div>
      {adding && (
        <div className="add-form">
          <label>이름 (선택)<input value={draft.label} placeholder="예: 내 colab 4B" onChange={(e) => setDraft({ ...draft, label: e.target.value })} /></label>
          <label>주소<input value={draft.baseUrl} placeholder="https://….ngrok-free.dev/v1" onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })} /></label>
          <label>모델명<input value={draft.model} placeholder="예: Qwen/Qwen3.5-0.8B" onChange={(e) => setDraft({ ...draft, model: e.target.value })} /></label>
          {error && <span className="bad">{error}</span>}
          <div className="row">
            <button type="button" className="primary" onClick={add}>추가하고 연결 확인</button>
            <button type="button" onClick={() => { setAdding(false); setError(""); }}>취소</button>
          </div>
          <span className="hint">이 브라우저에만 저장돼요. colab 서버는 vLLM을 <code>--allowed-origins '["*"]'</code>로 켜야 브라우저에서 연결돼요.</span>
        </div>
      )}
      <label>주소 (/v1까지)<input value={cfg.baseUrl} onChange={(e) => onChange({ ...cfg, baseUrl: e.target.value })} /></label>
      <label>모델명<input value={cfg.model} onChange={(e) => onChange({ ...cfg, model: e.target.value })} /></label>
      <div className="row">
        <span className={conn.ok ? "ok" : "bad"}>{conn.ok ? "● 연결됨" : `● ${conn.message}`}</span>
        <button type="button" onClick={() => onCheck(cfg)}>연결 확인</button>
      </div>
    </fieldset>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="modal" onClick={onClose} role="dialog" aria-modal="true" aria-label={title}>
      <div className="card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head"><h3>{title}</h3><button onClick={onClose} aria-label="닫기">✕</button></div>
        {children}
      </div>
    </div>
  );
}

function Feedback({ onSubmit }: { onSubmit: (helpful: boolean, reason?: string, note?: string) => void }) {
  const [bad, setBad] = useState(false);
  const [reason, setReason] = useState(REASONS[0]);
  const [note, setNote] = useState("");
  if (!bad) return (
    <div className="feedback">
      <button onClick={() => onSubmit(true)}>👍 도움이 됐어요</button>
      <button onClick={() => setBad(true)}>👎 별로예요</button>
    </div>
  );
  return (
    <div className="feedback">
      <span className="hint">어떤 점이 별로였나요?</span>
      <select value={reason} onChange={(e) => setReason(e.target.value)} aria-label="별로인 이유">
        {REASONS.map((r) => <option key={r}>{r}</option>)}
      </select>
      {reason === "기타" && <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="이유를 적어 주세요" />}
      <button onClick={() => onSubmit(false, reason, note)}>보내기</button>
    </div>
  );
}

function LogPanel() {
  const [open, setOpen] = useState(false);
  const log = open ? JSON.parse(localStorage.getItem(LOG_KEY) ?? "[]") : [];
  const download = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(log, null, 2)], { type: "application/json" }));
    Object.assign(document.createElement("a"), { href: url, download: "lol-rag-feedback.json" }).click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="log">
      <button onClick={() => setOpen(!open)}>피드백 기록 {open ? "닫기" : "보기"}</button>
      {open && <span> {log.length}건 (이 브라우저에만 저장) <button onClick={download} disabled={!log.length}>JSON 내보내기</button></span>}
    </div>
  );
}
