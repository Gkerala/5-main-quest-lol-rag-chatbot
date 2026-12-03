"""위키백과 '리그 오브 레전드' 문서의 도입부(한국어·영어)를 받아 게임 소개 청크를 만든다.

실행: uv run --no-project --with certifi python -I scripts/build_overview.py
출력: data/chunks/overview.json
출처: 위키백과 (CC BY-SA 4.0, 출처 표기). 도입부만 쓰고 문단 단위로 나눈다.
"""
import json
import ssl
import time
import urllib.parse
import urllib.request
from pathlib import Path

import certifi

ROOT = Path(__file__).resolve().parent.parent
PAGES = {"ko": ("ko.wikipedia.org", "리그 오브 레전드"), "en": ("en.wikipedia.org", "League of Legends")}
HEADERS = {"User-Agent": "lol-rag-study/0.1 (educational project)"}
SSL_CONTEXT = ssl.create_default_context(cafile=certifi.where())
MIN_PARAGRAPH = 80


def intro(host: str, title: str) -> str:
    cache = ROOT / "data" / "raw" / "wiki" / f"intro_{host.split('.')[0]}.txt"
    if cache.exists():
        return cache.read_text(encoding="utf-8")
    query = urllib.parse.urlencode({"action": "query", "prop": "extracts", "exintro": 1, "explaintext": 1,
                                    "format": "json", "formatversion": 2, "titles": title})
    req = urllib.request.Request(f"https://{host}/w/api.php?{query}", headers=HEADERS)
    with urllib.request.urlopen(req, timeout=60, context=SSL_CONTEXT) as res:
        text = json.load(res)["query"]["pages"][0]["extract"]
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text(text, encoding="utf-8")
    time.sleep(3)  # 위키백과 요청 제한 방지
    return text


def main() -> None:
    chunks = []
    for lang, (host, title) in PAGES.items():
        url = f"https://{host}/wiki/" + urllib.parse.quote(title.replace(" ", "_"))
        paragraphs = [p.strip() for p in intro(host, title).split("\n") if len(p.strip()) >= MIN_PARAGRAPH]
        for i, p in enumerate(paragraphs, 1):
            chunks.append({
                "id": f"overview-lol-{lang}-{i}",
                "type": "overview",
                "lang": lang,
                "url": url,
                "title": "Wikipedia (CC BY-SA 4.0)",
                "section": f"{title} > {'소개' if lang == 'ko' else 'Overview'} {i}",
                "text": p if p.startswith(("리그 오브 레전드", "League of Legends")) else f"{title}: {p}",
                "when": "2026-12",
                "entities": [],
            })
    (ROOT / "data" / "chunks" / "overview.json").write_text(json.dumps(chunks, ensure_ascii=False, indent=1), encoding="utf-8")
    assert chunks, "도입부를 받지 못했다"
    print(f"overview chunks={len(chunks)}")


if __name__ == "__main__":
    main()
