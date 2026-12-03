"""영문 위키백과에서 역대 롤드컵(월드 챔피언십) 결승 기록과 결승 MVP를 받아 e스포츠 청크를 만든다.

실행: uv run --no-project --with certifi python -I scripts/build_esports.py
출력: data/chunks/esports.json (ko + en)
출처: Wikipedia (CC BY-SA 4.0, 출처 표기). 위키 문장을 옮기지 않고 표의 사실만 쓴다.
"""
import html
import json
import re
import ssl
import time
import urllib.parse
import urllib.request
from pathlib import Path

import certifi

ROOT = Path(__file__).resolve().parent.parent
API = "https://en.wikipedia.org/w/api.php?action=parse&prop=wikitext&format=json&formatversion=2&page="
MAIN = "League_of_Legends_World_Championship"
SSL_CONTEXT = ssl.create_default_context(cafile=certifi.where())
HEADERS = {"User-Agent": "lol-rag-study/0.1 (educational project)"}
REQUEST_GAP_SEC = 3  # 위키백과에 연달아 요청하지 않도록 쉬는 시간


def wikitext(page: str) -> str:
    """받은 문서는 data/raw/wiki/에 저장해 다시 받지 않는다(위키백과 요청 제한 429 방지)."""
    cache = ROOT / "data" / "raw" / "wiki" / (re.sub(r"[^\w.-]+", "_", page) + ".txt")
    if cache.exists():
        return cache.read_text(encoding="utf-8")
    time.sleep(REQUEST_GAP_SEC)
    req = urllib.request.Request(API + urllib.parse.quote(page), headers=HEADERS)
    with urllib.request.urlopen(req, timeout=60, context=SSL_CONTEXT) as res:
        text = json.load(res)["parse"]["wikitext"]
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text(text, encoding="utf-8")
    return text


def plain(cell: str) -> str:
    """위키 문법을 지우고 보이는 글자만 남긴다."""
    cell = re.sub(r"^.*?\|\s*(?=[^|]*$)", "", cell) if "style=" in cell else cell
    cell = re.sub(r"\{\{nowrap\|(.*?)\}\}", r"\1", cell)
    cell = re.sub(r"\{\{ill\|[^|}]*\|lt=([^|}]*)[^}]*\}\}", r"\1", cell)
    cell = re.sub(r"\[\[(?:[^|\]]*\|)?([^\]]*)\]\]", r"\1", cell)
    cell = re.sub(r"\{\{[^}]*\}\}|<[^>]+>|''", "", cell)
    return html.unescape(cell).replace(" ", " ").strip(" |!")


def finals_table(text: str) -> list:
    """'List of World Championships' 표의 연도별 행."""
    start = text.index("== List of World Championships ==")
    table = text[start:text.index("|}", start)]
    rows = []
    for block in table.split("|- align=\"center\"")[1:]:
        cells = [plain(c) for c in block.strip().split("\n") if c.strip()]
        if len(cells) < 7 or not cells[0][:4].isdigit() or not cells[3]:  # 아직 열리지 않은 대회는 뺀다
            continue
        rows.append({
            "year": cells[0][:4], "page": re.search(r"\[\[([^|\]]+)", block).group(1),
            "location": cells[1], "venue": cells[2], "champion": cells[3],
            "score": f"{cells[4]}-{cells[5]}", "runner_up": cells[6],
        })
    return rows


def finals_mvp(page: str) -> str:
    try:
        # [ \t]*: 값이 빈 줄("| mvp =")일 때 다음 줄을 값으로 잘못 읽지 않게 줄바꿈은 넘지 않는다
        m = re.search(r"^[ \t]*\|[ \t]*(?:finals_)?mvp[ \t]*=[ \t]*([^\n]+)", wikitext(page), flags=re.I | re.M)
    except Exception:  # 연도 문서를 못 받으면 MVP 없이 진행
        return ""
    return plain(m.group(1)) if m else ""


def chunk(row: dict, lang: str) -> dict:
    url = "https://en.wikipedia.org/wiki/" + urllib.parse.quote(row["page"].replace(" ", "_"))
    mvp = row["mvp"]
    if lang == "ko":
        text = (f"{row['year']} 롤드컵(리그 오브 레전드 월드 챔피언십) 결승: 우승 {row['champion']}, "
                f"준우승 {row['runner_up']}, 세트 스코어 {row['score']}. 장소: {row['venue']}, {row['location']}."
                + (f" 결승 MVP: {mvp}." if mvp else ""))
    else:
        text = (f"{row['year']} League of Legends World Championship final: champion {row['champion']}, "
                f"runner-up {row['runner_up']}, score {row['score']}. Venue: {row['venue']}, {row['location']}."
                + (f" Finals MVP: {mvp}." if mvp else ""))
    return {
        "id": f"esports-worlds{row['year']}-final-{lang}",
        "type": "esports",
        "lang": lang,
        "url": url,
        "title": "Wikipedia (CC BY-SA 4.0)",
        "section": f"{'롤드컵' if lang == 'ko' else 'Worlds'} {row['year']}",
        "text": text,
        "when": row["year"],
        "entities": [],
    }


def main() -> None:
    rows = finals_table(wikitext(MAIN))
    for row in rows:
        row["mvp"] = finals_mvp(row["page"])
    chunks = [chunk(r, lang) for r in rows for lang in ("ko", "en")]
    out = ROOT / "data" / "chunks" / "esports.json"
    out.write_text(json.dumps(chunks, ensure_ascii=False, indent=1), encoding="utf-8")
    assert any(r["year"] == "2013" and "T1" in r["champion"] for r in rows), "2013 우승팀 확인 실패"
    print(f"years={len(rows)} with_mvp={sum(1 for r in rows if r['mvp'])} chunks={len(chunks)}")
    for r in rows:
        print(r["year"], r["champion"], r["score"], r["runner_up"], "| MVP:", r["mvp"] or "-")


if __name__ == "__main__":
    main()
