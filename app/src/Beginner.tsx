// 입문자 화면: "어떤 걸 도와드릴까요?" 메뉴와 챔피언 고르기 설문. 모델을 부르지 않고 코드가 처리한다.
import { useState } from "react";
import { TOPICS, recommend, type Answers, type Pick, type Profile, type Style } from "./lib/recommend";

const STYLES: { value: Style; label: string; hint: string }[] = [
  { value: "Tank", label: "앞에서 버티기", hint: "탱커" },
  { value: "Fighter", label: "앞에서 싸우기", hint: "전사" },
  { value: "Assassin", label: "적을 순식간에 처치", hint: "암살자" },
  { value: "Mage", label: "마법으로 공격", hint: "마법사" },
  { value: "Marksman", label: "멀리서 꾸준히 공격", hint: "원거리 딜러" },
  { value: "Support", label: "팀 돕기", hint: "서포터" },
];

export function MenuCard({ onAsk, onSurvey }: { onAsk: (q: string) => void; onSurvey: () => void }) {
  return (
    <div className="guide-card">
      <p><b>어떤 걸 도와드릴까요?</b> 질문 범위가 넓어서 주제를 골라 주시면 근거 있는 자료로 답해 드려요.</p>
      <div className="choices">
        <button className="primary" onClick={onSurvey}>🎯 나에게 맞는 챔피언 고르기</button>
        {TOPICS.map((t) => <button key={t.label} onClick={() => onAsk(t.q)}>{t.label}</button>)}
      </div>
    </div>
  );
}

export function SurveyCard({ profiles, changed, onDetail }: { profiles: Profile[]; changed: string[]; onDetail: (q: string) => void }) {
  const [style, setStyle] = useState<Style | null>(null);
  const [easy, setEasy] = useState<boolean | null>(null);
  const [picks, setPicks] = useState<Pick[] | null>(null);

  const finish = (range: Answers["range"]) => {
    if (!style || easy === null) return;
    setPicks(recommend(profiles, { style, easy, range }, changed));
  };

  return (
    <div className="guide-card">
      <p><b>나에게 맞는 챔피언 고르기</b> · 세 가지만 골라 주세요. 추천은 Riot 공식 데이터(역할군·난이도·사거리)로 골라요.</p>
      <div className="step">
        <span className="step-q">1. 어떤 플레이가 끌려요?</span>
        <div className="choices">
          {STYLES.map((s) => (
            <button key={s.value} className={style === s.value ? "active" : ""} onClick={() => { setStyle(s.value); setPicks(null); }}>
              {s.label} <small>({s.hint})</small>
            </button>
          ))}
        </div>
      </div>
      {style && (
        <div className="step">
          <span className="step-q">2. 난이도는요?</span>
          <div className="choices">
            <button className={easy === true ? "active" : ""} onClick={() => { setEasy(true); setPicks(null); }}>쉬운 챔피언부터</button>
            <button className={easy === false ? "active" : ""} onClick={() => { setEasy(false); setPicks(null); }}>상관없어요</button>
          </div>
        </div>
      )}
      {style && easy !== null && (
        <div className="step">
          <span className="step-q">3. 싸우는 거리는요?</span>
          <div className="choices">
            <button onClick={() => finish("melee")}>가까이</button>
            <button onClick={() => finish("ranged")}>멀리</button>
            <button onClick={() => finish("any")}>상관없어요</button>
          </div>
        </div>
      )}
      {picks && (
        <div className="picks">
          {picks.map((p) => (
            <div key={p.profile.id} className="pick">
              <div className="pick-name">{p.profile.ko} <small>{p.profile.title}</small></div>
              <ul>{p.why.map((w) => <li key={w}>{w}</li>)}</ul>
              <button onClick={() => onDetail(`${p.profile.ko}가 누구야?`)}>소개 보기</button>
            </div>
          ))}
          <p className="hint">Data Dragon {picks[0]?.profile.version} 기준 공식 수치로 골랐어요. 승률이나 티어(메타)는 반영하지 않아요. 실제 포지션은 게임 안 추천을 함께 참고하세요.</p>
        </div>
      )}
    </div>
  );
}
