"""입문자용 기초 자료와 챔피언 성향 데이터를 만든다.

실행: uv run --no-project --with certifi python -I scripts/build_guide.py
출력: data/chunks/guide.json  (Riot 공식 '게임 방법' 페이지 항목 + 제작자가 쓴 운영 기초, ko/en)
      app/public/champions.json (Data Dragon 역할군·공격/방어/마법/난이도·사거리 → 챔피언 추천 설문용)
"""
import html
import json
import re
import ssl
import urllib.request
from pathlib import Path

import certifi

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw" / "guide"
HOW_TO_PLAY = {"ko": "https://www.leagueoflegends.com/ko-kr/how-to-play/",
               "en": "https://www.leagueoflegends.com/en-us/how-to-play/"}
DDRAGON = "https://ddragon.leagueoflegends.com"
SSL_CONTEXT = ssl.create_default_context(cafile=certifi.where())
# 페이지 데이터에서 '제목 … 설명(html)' 짝을 뽑는다
PAIR = re.compile(r'"title":"([^"]{1,40})"(?:(?!"title":").){0,600}?"description":\{"type":"html","body":"((?:[^"\\]|\\.)*)"\}', re.S)
# 영상 배너·기간 한정 로그인 보상·안내 문구는 뺀다
SKIP = re.compile(r"^(\d+일 차|Day \d+|구원.*|Salvation|기본 정보를 배워 보세요|LEARN THE BASICS)$")
RANGED_MIN = 300  # 기본 공격 사거리 300 이상이면 원거리로 본다(근접은 보통 125~175)


def get(url: str) -> str:
    with urllib.request.urlopen(url, timeout=60, context=SSL_CONTEXT) as res:
        return res.read().decode("utf-8")


def official_sections(lang: str) -> list:
    path = RAW / f"how-to-play-{lang}.html"
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(get(HOW_TO_PLAY[lang]), encoding="utf-8")
    page = path.read_text(encoding="utf-8")
    seen, chunks = set(), []
    for title, body in PAIR.findall(page):
        text = re.sub(r"<[^>]+>", " ", html.unescape(json.loads(f'"{body}"')))
        text = re.sub(r"\s+", " ", text).strip()
        if not text or (title, text) in seen or SKIP.match(title):
            continue
        seen.add((title, text))
        chunks.append({
            "id": f"guide-official-{re.sub(r'[^0-9a-z가-힣]+', '-', title.lower()).strip('-')}-{lang}",
            "type": "guide", "lang": lang, "url": HOW_TO_PLAY[lang],
            "title": "Riot 게임 방법" if lang == "ko" else "Riot How to Play",
            "section": f"{'게임 방법' if lang == 'ko' else 'How to Play'} > {title}",
            "text": f"{title}: {text}", "when": "2026-12", "entities": [],
        })
    return chunks


def written_basics() -> list:
    """data/guide_notes.md 표(주제 | 설명 | 참고). 제작자가 직접 쓴 운영 기초."""
    chunks = []
    for line in (ROOT / "data" / "guide_notes.md").read_text(encoding="utf-8").splitlines():
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if not line.startswith("|") or len(cells) < 3 or cells[0] in ("주제",) or set(line) <= set("|-: "):
            continue
        topic, text, ref = cells[:3]
        links = re.findall(r"\((https?://[^)]+)\)", ref)
        chunks.append({
            "id": "guide-basic-" + re.sub(r"[^0-9a-z가-힣]+", "-", topic.lower()).strip("-") + "-ko",
            "type": "guide", "lang": "ko", "url": links[0] if links else HOW_TO_PLAY["ko"],
            "title": "롤 기초 (제작자 정리)", "section": f"롤 기초 > {topic}",
            "text": f"{topic}: {text}", "when": "2026-12", "entities": [], "sources": links,
        })
    return chunks


def champion_profiles() -> list:
    version = json.loads(get(f"{DDRAGON}/api/versions.json"))[0]
    data = json.loads(get(f"{DDRAGON}/cdn/{version}/data/ko_KR/championFull.json"))["data"]
    return [{
        "id": cid, "ko": c["name"], "title": c["title"], "tags": c["tags"], "info": c["info"],
        "ranged": c["stats"]["attackrange"] >= RANGED_MIN, "attackrange": c["stats"]["attackrange"], "version": version,
    } for cid, c in sorted(data.items())]


def main() -> None:
    chunks = official_sections("ko") + official_sections("en") + written_basics()
    ids = [c["id"] for c in chunks]
    assert len(ids) == len(set(ids)), "청크 ID가 겹친다"
    (ROOT / "data" / "chunks" / "guide.json").write_text(json.dumps(chunks, ensure_ascii=False, indent=1), encoding="utf-8")
    profiles = champion_profiles()
    (ROOT / "app" / "public" / "champions.json").write_text(json.dumps(profiles, ensure_ascii=False), encoding="utf-8")
    print(f"guide chunks={len(chunks)} (official={sum('official' in i for i in ids)}) champions={len(profiles)}")
    for c in chunks:
        if c["lang"] == "ko" and "official" in c["id"]:
            print(" ", c["section"])


if __name__ == "__main__":
    main()
