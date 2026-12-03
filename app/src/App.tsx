import { useEffect, useRef, useState } from "react";
import "./App.css";
import { PRESETS, buildMessages, checkModels, checkQuotes, judgeAnswer, streamChat, type ApiConfig, type Judge } from "./lib/api";
import { embedQuery, type Progress } from "./lib/embedding";
import { Bm25, hybridLms, rewriteQuery, type Aliases, type Chunk, type Hit, type Rewrite } from "./lib/search";

type Turn = {
  id: number; question: string; answer: string; rewrites: Rewrite[]; hits: Hit[]; weak: boolean;
  stage: string; status: "running" | "done" | "aborted" | "cut" | "error"; error?: string;
  judge?: Judge; judgeInput?: object; judgeError?: string; quote?: "pass" | "fail" | "none";
  feedback?: { helpful: boolean; reason?: string; note?: string };
};

const EXAMPLES = ["똥개 Q 쿨타임?", "이번 패치에서 애니 뭐 바뀌었어?", "국밥챔이 뭐야?", "2023 롤드컵 우승팀은?", "내일 날씨 어때?"];
const REASONS = ["정보가 틀려요", "원하는 정보가 없어요", "출처와 답변 내용이 달라요", "너무 길거나 어려워요", "기타"];
const LOG_KEY = "lol-rag-log";
const base = import.meta.env.BASE_URL;

export default function App() {
  const [cfg, setCfg] = useState<ApiConfig>(() => ({
    baseUrl: localStorage.getItem("baseUrl") ?? PRESETS[0].baseUrl,
    model: localStorage.getItem("model") ?? PRESETS[0].model,
    apiKey: "local",
  }));
  const [conn, setConn] = useState({ ok: false, message: "확인 전" });
  const [docs, setDocs] = useState<{ chunks: Chunk[]; bm25: Bm25; aliases: Aliases } | null>(null);
  const [loadError, setLoadError] = useState("");
  const [progress, setProgress] = useState<Progress | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [source, setSource] = useState<Hit | null>(null);
  const [detail, setDetail] = useState<Turn | null>(null);
  const [showLog, setShowLog] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    Promise.all([fetch(`${base}lol-docs.json`).then((r) => r.json()), fetch(`${base}aliases.json`).then((r) => r.json())])
      .then(([chunks, aliases]) => setDocs({ chunks, bm25: new Bm25(chunks), aliases }))
      .catch((e) => setLoadError(`자료를 불러오지 못했습니다: ${e}`));
  }, []);

  const recheck = async (c = cfg) => setConn(await checkModels(c));
  useEffect(() => { recheck(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function saveCfg(next: ApiConfig) {
    setCfg(next);
    localStorage.setItem("baseUrl", next.baseUrl);
    localStorage.setItem("model", next.model); // 키는 저장하지 않는다
  }
  const update = (id: number, patch: Partial<Turn>) => setTurns((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));

  async function ask(question: string) {
    if (!docs || !question.trim()) return;
    const id = Date.now();
    const rw = rewriteQuery(question, docs.aliases);
    const turn: Turn = { id, question, answer: "", rewrites: rw.rewrites, hits: [], weak: false, stage: "임베딩", status: "running" };
    setTurns((ts) => [...ts, turn]);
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
    const { hits, weak } = hybridLms(docs.chunks, docs.bm25, rw.query, qv);
    update(id, { hits, weak, stage: "생성" });
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let answer = "";
    try {
      const status = await streamChat(cfg, buildMessages(rw.query, hits, weak), ctrl.signal, (t) => {
        answer += t;
        update(id, { answer });
      });
      update(id, { status, stage: status === "cut" ? "응답이 중단됨" : "판정", quote: checkQuotes(answer, hits) });
    } catch (e) {
      update(id, { status: "error", error: String(e instanceof Error ? e.message : e), stage: "오류" });
      setConn({ ok: false, message: String(e) });
      return;
    }
    if (!answer) return;
    try {
      const { judge, input: judgeInput } = await judgeAnswer(cfg, question, hits, answer);
      update(id, { judge, judgeInput, stage: "완료" });
    } catch (e) {
      update(id, { judgeError: String(e instanceof Error ? e.message : e), stage: "완료(판정 실패)" });
    }
  }

  function giveFeedback(t: Turn, helpful: boolean, reason?: string, note?: string) {
    const feedback = { helpful, reason, note };
    update(t.id, { feedback });
    const log = JSON.parse(localStorage.getItem(LOG_KEY) ?? "[]");
    log.push({ at: new Date().toISOString(), question: t.question, answer: t.answer, judge: t.judge, quote: t.quote,
      hits: t.hits.map((h) => h.chunk.id), feedback, model: cfg.model });
    localStorage.setItem(LOG_KEY, JSON.stringify(log));
  }

  const pct = progress && progress.total ? Math.round((progress.loaded / progress.total) * 100) : null;
  return (
    <div className="app">
      <header>
        <h1>모두롤 - 챗봇</h1>
        <p className="sub">패치 변경점 · 챔피언 스킬 수치 · 은어 · 롤드컵 기록을 공개 자료로 답하고 출처를 보여 줍니다. 한국어·영어.</p>
        <div className="settings">
          <select value="" onChange={(e) => { const p = PRESETS[Number(e.target.value)]; if (p) { const n = { ...cfg, baseUrl: p.baseUrl, model: p.model }; saveCfg(n); recheck(n); } }}>
            <option value="">서버 빠른 선택</option>
            {PRESETS.map((p, i) => <option key={p.label} value={i}>{p.label}</option>)}
          </select>
          <input value={cfg.baseUrl} onChange={(e) => saveCfg({ ...cfg, baseUrl: e.target.value })} placeholder="https://…/v1" aria-label="API 주소" />
          <input value={cfg.apiKey} onChange={(e) => setCfg({ ...cfg, apiKey: e.target.value })} placeholder="키 (colab은 local)" aria-label="API 키" type="password" />
          <input value={cfg.model} onChange={(e) => saveCfg({ ...cfg, model: e.target.value })} placeholder="모델명" aria-label="모델명" />
          <span className={conn.ok ? "ok" : "bad"}>{conn.ok ? "🟢" : "🔴"} {conn.message}</span>
          <button onClick={() => recheck()}>재시도</button>
        </div>
        {!conn.ok && <div className="banner">API 서버에 연결하지 못했습니다. colab 서버와 ngrok이 켜져 있는지, 주소가 /v1로 끝나는지 확인하고 재시도하세요. (검색과 출처는 서버 없이도 동작합니다)</div>}
        {progress && !progress.cached && pct !== null && pct < 100 && <div className="progress">임베딩 모델 내려받는 중: {progress.file} {pct}% (처음 한 번만, 이후 캐시 사용)</div>}
        {progress?.cached && <div className="note">임베딩 모델: 캐시에서 불러옴</div>}
        {loadError && <div className="banner">{loadError}</div>}
      </header>

      <main>
        {turns.length === 0 && (
          <div className="examples">
            <p>이런 걸 물어보세요</p>
            {EXAMPLES.map((q) => <button key={q} onClick={() => ask(q)} disabled={!docs}>{q}</button>)}
          </div>
        )}
        {turns.map((t) => (
          <article key={t.id} className="turn">
            <div className="q">나: {t.question}</div>
            {t.rewrites.map((r, i) => <div key={i} className="note">ℹ '{r.from}' → {r.to}{r.kind === "typo" ? " (오타로 보고 고침)" : ""}로 찾았어요</div>)}
            <div className="stage">단계: {t.stage}{t.status === "running" && " …"}</div>
            {t.weak && <div className="warn">⚠ 검색된 근거가 약합니다(벡터 1위 유사도 0.55 미만). 답을 그대로 믿지 말고 출처를 확인하세요.</div>}
            <div className="a">{t.answer || (t.status === "running" ? "…" : "")}
              {t.status === "running" && <button className="stop" onClick={() => abortRef.current?.abort()}>■ 중지</button>}
            </div>
            {t.status === "aborted" && <div className="note">중지했습니다. 여기까지의 답변과 출처는 남겨 둡니다.</div>}
            {t.status === "cut" && <div className="warn">응답이 중단됐습니다([DONE] 없이 끝남).</div>}
            {t.error && <div className="banner">{t.error} <button onClick={() => ask(t.question)}>재시도</button></div>}
            {t.hits.length > 0 && (
              <div className="chips">
                {t.hits.slice(0, 8).map((h) => (
                  <button key={h.chunk.id} className="chip" onClick={() => setSource(h)} title={h.chunk.text.slice(0, 200)}>
                    📄 {h.chunk.id} · {h.chunk.section.slice(0, 24)} · {h.method} {h.score.toFixed(2)}
                  </button>
                ))}
              </div>
            )}
            <div className="badges">
              {t.quote === "pass" && <span className="ok">✅ 인용 검사 통과</span>}
              {t.quote === "fail" && <span className="bad">❌ 인용 검사 실패(원문에 없는 인용)</span>}
              {t.judge && (
                <button className={t.judge.score >= 70 ? "ok" : "bad"} onClick={() => setDetail(t)}>
                  판정 {t.judge.score}점 · {t.judge.grounded ? "근거 있음" : "근거 없음"}{t.judge.refusal ? " · 거절" : ""} — {t.judge.comment}
                </button>
              )}
              {t.judgeError && <span className="bad" title="답변은 그대로 둡니다">judgeError: {t.judgeError}</span>}
            </div>
            {t.status !== "running" && t.answer && !t.feedback && <Feedback onSubmit={(h, r, n) => giveFeedback(t, h, r, n)} />}
            {t.feedback && <div className="note">피드백 고마워요: {t.feedback.helpful ? "도움이 됐어요" : `별로예요 (${t.feedback.reason}${t.feedback.note ? `: ${t.feedback.note}` : ""})`}</div>}
          </article>
        ))}
      </main>

      <form className="ask" onSubmit={(e) => { e.preventDefault(); ask(input); }}>
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="질문 입력 (한국어·영어)" aria-label="질문" />
        <button disabled={!docs || !input.trim()}>보내기</button>
      </form>
      <footer>
        모두롤은 Riot Games가 보증하거나 후원하지 않는 비상업 팬 프로젝트입니다. 자료: Riot 패치노트·Data Dragon, 위키백과(CC BY-SA), 나무위키(참고, 문장은 직접 작성), 제작자 정리.
        <button onClick={() => setShowLog(!showLog)}>기록 {showLog ? "닫기" : "열기"}</button>
        {showLog && <LogPanel />}
      </footer>

      {source && (
        <div className="modal" onClick={() => setSource(null)}>
          <div onClick={(e) => e.stopPropagation()}>
            <h3>{source.chunk.id}</h3>
            <p className="note">{source.chunk.section} · {source.chunk.when} · {source.method} {source.score.toFixed(3)}</p>
            <p>{source.chunk.text}</p>
            <a href={source.chunk.url.startsWith("http") ? source.chunk.url : undefined} target="_blank" rel="noreferrer">
              {source.chunk.url.startsWith("http") ? "원문 보기" : source.chunk.url}
            </a>
            <button onClick={() => setSource(null)}>닫기</button>
          </div>
        </div>
      )}
      {detail?.judge && (
        <div className="modal" onClick={() => setDetail(null)}>
          <div onClick={(e) => e.stopPropagation()}>
            <h3>판정 상세</h3>
            <pre>{JSON.stringify(detail.judge, null, 2)}</pre>
            <button onClick={() => navigator.clipboard.writeText(JSON.stringify(detail.judge))}>판정 결과 복사</button>
            <button onClick={() => navigator.clipboard.writeText(JSON.stringify(detail.judgeInput))}>입력 복사</button>
            <button onClick={() => setDetail(null)}>닫기</button>
          </div>
        </div>
      )}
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
      <select value={reason} onChange={(e) => setReason(e.target.value)} aria-label="별로인 이유">
        {REASONS.map((r) => <option key={r}>{r}</option>)}
      </select>
      {reason === "기타" && <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="이유를 적어 주세요" />}
      <button onClick={() => onSubmit(false, reason, note)}>보내기</button>
    </div>
  );
}

function LogPanel() {
  const log = JSON.parse(localStorage.getItem(LOG_KEY) ?? "[]");
  const download = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(log, null, 2)], { type: "application/json" }));
    Object.assign(document.createElement("a"), { href: url, download: "lol-rag-feedback.json" }).click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="log">
      <p>피드백·판정 기록 {log.length}건 (이 브라우저에만 저장)</p>
      <button onClick={download} disabled={!log.length}>JSON 내보내기</button>
    </div>
  );
}
