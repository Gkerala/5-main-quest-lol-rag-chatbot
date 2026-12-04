// 검색: 별명·오타 처리 → 벡터(코사인) + BM25 하이브리드.
// 기본은 LMS 방식(벡터 상위 10 + 겹치지 않는 BM25 최대 5, 벡터 1위 < 0.55면 근거 약함). RRF는 비교 실험용.
// 브라우저와 Node(check-retrieval)에서 같이 쓰도록 DOM에 의존하지 않는다.

export type Chunk = {
  id: string; type: string; lang: string; url: string; title: string;
  section: string; text: string; when: string; entities: string[]; vector?: number[];
  // 소환사 주문·룬·아이템(build_spells.py): 코드가 쿨타임을 계산할 때 쓴다
  name?: string; cooldown?: number; spellHaste?: number; abilityHaste?: number; aliases?: string[];
};
export type Aliases = {
  champions: Record<string, string>;
  players: Record<string, string>;
  names: Record<string, { ko: string; en: string }>;
  ambiguous?: Record<string, string[]>; // 여러 챔피언을 가리키는 별명(예: 구른다 → 람머스·베인)
};
export type Hit = { chunk: Chunk; score: number; method: "vector" | "bm25" | "rrf" };
export type Rewrite = { from: string; to: string; kind: "alias" | "typo" | "player" | "ambiguous" };

export const WEAK_THRESHOLD = 0.55;
export const VECTOR_TOP = 10;
export const BM25_EXTRA = 5;
const RRF_K = 60;
const MIN_TYPO_SYLLABLES = 3; // 진·멜·렐처럼 짧은 이름은 오타 수정에서 뺀다
const PARTICLES = ["으로", "에서", "한테", "에게", "이랑", "은", "는", "이", "가", "을", "를", "의", "도", "에", "로", "랑", "와", "과", "만"];
const STOPWORDS = new Set(["뭐야", "뭐", "알려줘", "알려", "어떻게", "바뀌었어", "됐어", "최근", "최신", "가장", "이번", "지금", "요즘", "현재", "내역", "latest", "recent", "current", "the", "is", "what", "how", "of", "and", "to", "a", "in"]);

const squash = (s: string) => s.toLowerCase().replace(/[\s'’.]/g, "");

function stripParticle(token: string): string {
  for (const p of PARTICLES) {
    if (token.length > p.length + 1 && token.endsWith(p)) return token.slice(0, -p.length);
  }
  return token;
}

// ---------- 별명·오타 ----------
const CHO = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const JUNG = "ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ";
const JONG = " ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ";

export function toJamo(s: string): string {
  let out = "";
  for (const ch of s) {
    const c = ch.charCodeAt(0) - 0xac00;
    if (c < 0 || c > 11171) { out += ch; continue; }
    out += CHO[Math.floor(c / 588)] + JUNG[Math.floor((c % 588) / 28)] + JONG[c % 28].trim();
  }
  return out;
}

export function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

/** 질문 속 별명·선수 별명·오타를 공식 이름으로 바꾼다. 바꾼 내역도 돌려준다. */
/** known: 은어 사전 용어처럼 이미 뜻이 있는 낱말. 오타 교정에서 뺀다("디나이" → 다이애나 방지). */
export function rewriteQuery(query: string, aliases: Aliases, known: string[] = []): { query: string; rewrites: Rewrite[]; entities: string[]; players: string[] } {
  const knownKeys = new Set(known.map(squash));
  const isKo = /[가-힣]/.test(query);
  const alias = new Map(Object.entries(aliases.champions).map(([k, v]) => [squash(k), v]));
  const players = new Map(Object.entries(aliases.players).map(([k, v]) => [squash(k), v]));
  const official = Object.entries(aliases.names).flatMap(([id, n]) => [[squash(n.ko), id], [squash(n.en), id]] as const);
  const rewrites: Rewrite[] = [];
  const entities = new Set<string>();
  const foundPlayers = new Set<string>(); // 질문에 나온 선수(닉네임). 챔피언 자료를 근거에서 빼는 데 쓴다
  const nameOf = (id: string) => (isKo ? aliases.names[id].ko : aliases.names[id].en);

  // 게임 이름 줄임말: "롤", "LoL" → 리그 오브 레전드 ("롤드컵", "롤토체스"는 그대로)
  let text = query.replace(/(^|\s)(롤|lol)(?=[이은을의도가에는\s?!.]|$)/gi, (_m, sp, w) => {
    rewrites.push({ from: w, to: "리그 오브 레전드", kind: "alias" });
    return `${sp}리그 오브 레전드`;
  });
  // 띄어쓴 별명("총 든 마이")도 잡도록 두세 단어를 붙여 먼저 본다
  for (const [key, id] of [...alias].sort((a, b) => b[0].length - a[0].length)) {
    if (key.length < 3) continue;
    const spaced = [...key].join("\\s*");
    const re = new RegExp(spaced, "i");
    const m = text.match(re);
    if (m && /\s/.test(m[0])) {
      rewrites.push({ from: m[0], to: nameOf(id), kind: "alias" });
      entities.add(id);
      text = text.replace(m[0], nameOf(id));
    }
  }

  const tokens = text.split(/(\s+|[?!.,])/);
  const out = tokens.map((tok) => {
    if (!tok.trim() || /^[?!.,\s]+$/.test(tok)) return tok;
    const base = stripParticle(tok);
    const rest = tok.slice(base.length);
    const key = squash(base);
    const many = aliases.ambiguous?.[base] ?? aliases.ambiguous?.[key];
    if (many) {
      many.forEach((id) => entities.add(id));
      const names = many.map(nameOf);
      rewrites.push({ from: base, to: names.join("·"), kind: "ambiguous" });
      return names.join(" ") + rest;
    }
    if (players.has(key)) {
      const nick = players.get(key)!;
      foundPlayers.add(nick);
      if (squash(nick) === key) return tok; // "Faker"처럼 이미 닉네임이면 그대로
      rewrites.push({ from: base, to: nick, kind: "player" });
      return `${base}(${nick})${rest}`;
    }
    if (alias.has(key)) {
      const id = alias.get(key)!;
      entities.add(id);
      const to = nameOf(id);
      if (squash(to) !== key) rewrites.push({ from: base, to, kind: "alias" });
      return to + rest;
    }
    // 오타: 자모 편집 거리. 3음절 이상, 거리 1(5음절 이상은 2)까지만
    if ([...base].length >= MIN_TYPO_SYLLABLES && /[가-힣a-z]/i.test(base) && !knownKeys.has(key)) {
      const j = toJamo(key);
      const limit = [...base].length >= 5 ? 2 : 1;
      let best: { id: string; d: number } | null = null;
      for (const [name, id] of official) {
        if (Math.abs(name.length - key.length) > 2) continue;
        const d = editDistance(j, toJamo(name));
        if (d > 0 && d <= limit && (!best || d < best.d)) best = { id, d };
      }
      if (best) {
        entities.add(best.id);
        rewrites.push({ from: base, to: nameOf(best.id), kind: "typo" });
        return nameOf(best.id) + rest;
      }
    }
    return tok;
  });
  return { query: out.join(""), rewrites, entities: [...entities], players: [...foundPlayers] };
}

// ---------- BM25 ----------
export function tokenize(text: string): string[] {
  const words = text.toLowerCase().split(/[^0-9a-z가-힣]+/).map(stripParticle)
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w));
  const grams: string[] = [];
  for (const w of words) {
    grams.push(w);
    if (/[가-힣]/.test(w) && w.length > 2) for (let i = 0; i < w.length - 1; i++) grams.push(w.slice(i, i + 2));
  }
  return grams;
}

export class Bm25 {
  private docs: Map<string, number>[] = [];
  private lens: number[] = [];
  private df = new Map<string, number>();
  private avg = 0;
  private chunks: Chunk[];
  private k1 = 1.2;
  private b = 0.75;
  constructor(chunks: Chunk[]) {
    this.chunks = chunks;
    for (const c of chunks) {
      const tf = new Map<string, number>();
      const toks = tokenize(`${c.section} ${c.text}`);
      for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
      for (const t of tf.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
      this.docs.push(tf);
      this.lens.push(toks.length);
    }
    this.avg = this.lens.reduce((a, b) => a + b, 0) / Math.max(1, this.lens.length);
  }
  search(query: string, top: number): Hit[] {
    const q = [...new Set(tokenize(query))];
    const n = this.docs.length;
    const scored = this.docs.map((tf, i) => {
      let s = 0;
      for (const t of q) {
        const f = tf.get(t);
        if (!f) continue;
        const idf = Math.log(1 + (n - this.df.get(t)! + 0.5) / (this.df.get(t)! + 0.5));
        s += idf * (f * (this.k1 + 1)) / (f + this.k1 * (1 - this.b + this.b * this.lens[i] / this.avg));
      }
      return { chunk: this.chunks[i], score: s, method: "bm25" as const };
    });
    return scored.filter((h) => h.score > 0).sort((a, b) => b.score - a.score).slice(0, top);
  }
}

// ---------- 벡터 ----------
export function vectorSearch(chunks: Chunk[], qv: number[], top: number): Hit[] {
  return chunks
    .map((c) => ({ chunk: c, score: c.vector ? c.vector.reduce((s, x, i) => s + x * qv[i], 0) : -1, method: "vector" as const }))
    .sort((a, b) => b.score - a.score)
    .slice(0, top);
}

/** LMS 방식: 벡터 상위 10 + 겹치지 않는 BM25 최대 5(최고점으로 나눠 0~1). */
export function hybridLms(chunks: Chunk[], bm25: Bm25, query: string, qv: number[] | null) {
  const vec = qv ? vectorSearch(chunks, qv, VECTOR_TOP) : [];
  const seen = new Set(vec.map((h) => h.chunk.id));
  const extra = bm25.search(query, VECTOR_TOP + BM25_EXTRA).filter((h) => !seen.has(h.chunk.id)).slice(0, qv ? BM25_EXTRA : VECTOR_TOP);
  const max = extra[0]?.score || 1;
  const hits: Hit[] = [...vec, ...extra.map((h) => ({ ...h, score: h.score / max }))];
  const weak = !qv || (vec[0]?.score ?? 0) < WEAK_THRESHOLD;
  return { hits, weak, topVector: vec[0]?.score ?? null };
}

/** 비교 실험: Reciprocal Rank Fusion. */
export function hybridRrf(chunks: Chunk[], bm25: Bm25, query: string, qv: number[] | null, top = 15) {
  const lists = [qv ? vectorSearch(chunks, qv, 50) : [], bm25.search(query, 50)];
  const fused = new Map<string, { chunk: Chunk; score: number }>();
  for (const list of lists) {
    list.forEach((h, rank) => {
      const cur = fused.get(h.chunk.id) ?? { chunk: h.chunk, score: 0 };
      cur.score += 1 / (RRF_K + rank + 1);
      fused.set(h.chunk.id, cur);
    });
  }
  const hits: Hit[] = [...fused.values()].sort((a, b) => b.score - a.score).slice(0, top).map((h) => ({ ...h, method: "rrf" }));
  const topVector = lists[0][0]?.score ?? null;
  return { hits, weak: topVector === null || topVector < WEAK_THRESHOLD, topVector };
}

// ---------- 최신 패치 ----------
const RECENT = /최근|최신|이번|지금|요즘|현재|latest|current|recent|newest|this patch/i;
const ABOUT_PATCH = /패치|patch|바뀌|변경|너프|버프|상향|하향|nerf|buff|change/i;
// 추천 질문("어떤 챔피언 할까?")도 최신 패치의 상향·하향 정보를 근거로 쓴다
export const RECOMMEND = /추천|뭐\s*하(지|는\s*게|면)|어떤\s*챔(피언)?.*(좋|할)|할\s*만한|recommend|which champion/i;
const versionKey =(v: string) => v.split(".").map((n) => n.padStart(3, "0")).join(".");

export type LatestPatch = { version: string; published: string };

/** 자료에 있는 가장 최근 패치(버전 번호 기준). */
export function latestPatch(chunks: Chunk[]): LatestPatch | null {
  const patches = chunks.filter((c) => c.type === "patch");
  if (!patches.length) return null;
  const top = patches.reduce((a, b) => (versionKey(b.when) > versionKey(a.when) ? b : a));
  return { version: top.when, published: (top as Chunk & { published?: string }).published ?? "" };
}

/** "최근/이번 패치" 질문이면 최신 패치 청크를 앞으로, 옛 패치 청크는 뺀다. 최신 청크가 없으면 하이라이트를 넣는다. */
export function preferLatestPatch(question: string, hits: Hit[], chunks: Chunk[], entities: string[] = []): { hits: Hit[]; latest: LatestPatch | null } {
  // 포지션 추천("탑 조지는 애 포지션 추천")은 최신 패치 상향 챔피언과 상관없다. 패치 요약이 근거를 차지하면 엉뚱한 챔피언을 늘어놓았다(실험 4 Q20)
  const recommend = RECOMMEND.test(question) && !/포지션|position|role/i.test(question);
  if (!recommend && (!RECENT.test(question) || !ABOUT_PATCH.test(question))) return { hits, latest: null };
  const latest = latestPatch(chunks);
  if (!latest) return { hits, latest: null };
  const lang = /[가-힣]/.test(question) ? "ko" : "en";
  const fresh = hits.filter((h) => h.chunk.type === "patch" && h.chunk.when === latest.version);
  // 챔피언을 콕 집어 물은 게 아니면(예: "최근 패치내역") 패치 자료만 쓴다
  const others = entities.length || recommend ? hits.filter((h) => h.chunk.type !== "patch") : [];
  if (fresh.length < 3 && !entities.length) {
    // 최신 패치의 하이라이트와 챔피언·아이템별 요약(main)을 보탠다
    const seen = new Set(fresh.map((h) => h.chunk.id));
    const summary = chunks.filter((c) => c.type === "patch" && c.when === latest.version && c.lang === lang && !seen.has(c.id)
      && (/하이라이트|Highlights/.test(c.section) || (c.id.includes("-main-") && c.section.split(" > ").length === 2)));
    fresh.push(...summary.slice(0, 6).map((c) => ({ chunk: c, score: 1, method: "bm25" as const })));
  }
  return { hits: [...fresh, ...others], latest };
}

/** 최신 패치에서 바뀐 챔피언·아이템 이름 목록(코드가 패치노트 구조에서 뽑는다). */
export function latestPatchChanges(chunks: Chunk[], version: string, lang: "ko" | "en") {
  const champs = new Set<string>(), items = new Set<string>();
  for (const c of chunks) {
    if (c.type !== "patch" || c.when !== version || c.lang !== lang) continue;
    const [top, name] = c.section.split(" > ");
    if (!name) continue;
    if (/^(챔피언|Champions)$/.test(top)) champs.add(name);
    if (/^(아이템|Items)$/.test(top)) items.add(name);
  }
  return { champions: [...champs], items: [...items] };
}
