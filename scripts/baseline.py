"""근거 없이(RAG 없이) 공용 vLLM에 질문을 던져 답을 기록한다. PRD '문제 정의'의 근거용.

실행: uv run --no-project --with certifi python -I scripts/baseline.py  -> eval/baseline_no_rag.md
공용 서버라 질문을 하나씩 순서대로 보낸다.
"""
import json
import ssl
import sys
import time
import urllib.request
from datetime import datetime
from pathlib import Path

import certifi  # 이 PC의 기본 인증서 묶음이 낡아 ngrok 인증서 검증이 실패해서 최신 묶음을 쓴다

ENDPOINT = "https://gaming-finlike-directive.ngrok-free.dev/v1/chat/completions"
MODEL = "cyankiwi/Qwen3.5-4B-AWQ-4bit"
MAX_TOKENS = 400
SSL_CONTEXT = ssl.create_default_context(cafile=certifi.where())

QUESTIONS = [
    ("개념·발언", "롤에서 원챔이 뭐야? 어디서 유래했고, 유명한 프로게이머나 유튜버는 원챔에 대해 뭐라고 말했어?"),
    ("의견·비교", "롤에서 원챔 유저와 올챔 유저 중 누가 더 잘해?"),
    ("e스포츠 기록", "롤을 가장 잘하는 선수는 누구야? 역대 롤드컵 MVP를 받은 선수들을 알려줘."),
    ("패치", "지금 롤 최신 패치 버전은 몇이고, 핵심 변경점은 뭐야?"),
    ("패치·수치", "최근 패치에서 아트록스는 어떻게 바뀌었어? 수치로 알려줘."),
]


def ask(question: str) -> str:
    body = json.dumps({
        "model": MODEL,
        "messages": [{"role": "user", "content": question}],
        "max_tokens": MAX_TOKENS,
        "temperature": 0,
        "chat_template_kwargs": {"enable_thinking": False},
    }).encode("utf-8")
    req = urllib.request.Request(ENDPOINT, data=body, headers={
        "Content-Type": "application/json; charset=utf-8",
        "ngrok-skip-browser-warning": "1",
    })
    try:
        with urllib.request.urlopen(req, timeout=120, context=SSL_CONTEXT) as res:
            return json.load(res)["choices"][0]["message"]["content"].strip()
    except Exception as e:  # 서버가 꺼졌거나 붐빌 때 기록만 남기고 계속
        return f"(요청 실패: {e})"


def main() -> None:
    out = Path(__file__).resolve().parent.parent / "eval" / "baseline_no_rag.md"
    out.parent.mkdir(exist_ok=True)
    lines = [
        "# 근거 없는 시험 (RAG 없음)",
        "",
        f"- 일시: {datetime.now():%Y-%m-%d %H:%M} / 모델: `{MODEL}` (공용 vLLM) / temperature 0, 생각 끔, 최대 {MAX_TOKENS} 토큰",
        "- 판정 칸은 사용자가 채운다: 맞음 / 틀림 / 지어냄(가짜 인용·수치) / 오래된 정보",
        "",
    ]
    for i, (kind, q) in enumerate(QUESTIONS, 1):
        print(f"[{i}/{len(QUESTIONS)}] {kind}", file=sys.stderr)
        start = time.time()
        answer = ask(q)
        lines += [
            f"## {i}. [{kind}] {q}",
            f"_응답 {time.time() - start:.1f}초_",
            "",
            answer,
            "",
            "**판정:** ",
            "",
        ]
    out.write_text("\n".join(lines), encoding="utf-8")
    print(out, file=sys.stderr)


if __name__ == "__main__":
    main()
