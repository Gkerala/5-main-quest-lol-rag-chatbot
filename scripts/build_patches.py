"""Riot 공식 패치노트(한국어·영어)를 받아 패치 청크를 만든다.

실행: uv run --no-project --with certifi python -I scripts/build_patches.py
출력: data/chunks/patch.json
청크 단위: 패치 x 섹션(h2) x 대상(h3, 챔피언·아이템) x 항목(h4, 스킬 등). 항목이 없으면 대상 단위.
원문 HTML은 data/raw/patch/ 에 저장한다(다시 받지 않도록, 저장소에는 올리지 않음).
"""
import html
from datetime import datetime, timedelta, timezone
import json
import re
import ssl
import urllib.request
from html.parser import HTMLParser
from pathlib import Path

import certifi

ROOT = Path(__file__).resolve().parent.parent
PATCHES = ["26.19", "26.20", "26.21", "26.22", "26.23"]  # 최근 5개. 새 패치는 여기에 추가
LANGS = {"ko": "ko-kr", "en": "en-us"}
URL = "https://www.leagueoflegends.com/{loc}/news/game-updates/league-of-legends-patch-{v}-notes/"
SKIP_H2 = {"", "Related Articles", "관련 기사", "관련 글", "Upcoming Skins & Chromas", "출시 예정 스킨 & 크로마", "앞으로 나올 스킨 및 크로마"}  # 다른 글 링크·스킨 광고는 뺀다
SSL_CONTEXT = ssl.create_default_context(cafile=certifi.where())
MIN_TEXT = 15  # 이보다 짧은 본문은 청크로 만들지 않는다


class PatchParser(HTMLParser):
    """h2/h3/h4 제목 아래 본문(p, li, blockquote)을 모은다."""

    def __init__(self):
        super().__init__()
        self.path = {"h2": "", "h3": "", "h4": ""}
        self.blocks = []  # (h2, h3, h4, text)
        self._tag = None
        self._buf = []
        self._in_article = False

    def handle_starttag(self, tag, attrs):
        if tag in ("h1", "h2", "h3", "h4", "p", "li", "blockquote"):
            self._flush()
            self._tag = tag
        elif tag == "br" and self._tag:
            self._buf.append(" ")

    def handle_endtag(self, tag):
        if tag == self._tag:
            self._flush()

    def handle_data(self, data):
        if self._tag:
            self._buf.append(data)

    def _flush(self):
        text = re.sub(r"\s+", " ", html.unescape("".join(self._buf))).strip()
        tag, self._tag, self._buf = self._tag, None, []
        if not tag or not text:
            return
        if tag == "h1":
            self._in_article = True
        elif tag == "h2":
            self.path = {"h2": text, "h3": "", "h4": ""}
        elif tag == "h3":
            self.path.update(h3=text, h4="")
        elif tag == "h4":
            self.path["h4"] = text
        elif self._in_article:
            self.blocks.append((self.path["h2"], self.path["h3"], self.path["h4"], text))


def fetch(version: str, loc: str) -> str:
    raw = ROOT / "data" / "raw" / "patch" / f"{version.replace('.', '-')}-{loc}.html"
    if raw.exists():
        return raw.read_text(encoding="utf-8")
    url = URL.format(loc=loc, v=version.replace(".", "-"))
    with urllib.request.urlopen(url, timeout=60, context=SSL_CONTEXT) as res:
        text = res.read().decode("utf-8")
    raw.parent.mkdir(parents=True, exist_ok=True)
    raw.write_text(text, encoding="utf-8")
    return text


def champion_ids() -> dict:
    """챔피언 이름(한·영) -> Data Dragon ID. build_skills.py가 만든 청크에서 읽는다."""
    names = {}
    for c in json.loads((ROOT / "data" / "chunks" / "skill.json").read_text(encoding="utf-8")):
        names[c["section"].split(" > ")[0]] = c["entities"][0]
    return names


def slug(text: str) -> str:
    return re.sub(r"[^0-9a-z가-힣]+", "-", text.lower()).strip("-")[:40] or "x"


def published_kst(page: str) -> str:
    """패치노트 공개일(datePublished)을 한국 시간 날짜로."""
    m = re.search(r'"datePublished":"([^"]+)"', page)
    if not m:
        return ""
    utc = datetime.fromisoformat(m.group(1).replace("Z", "+00:00"))
    return (utc.astimezone(timezone(timedelta(hours=9)))).strftime("%Y-%m-%d")


def build(version: str, lang: str, names: dict) -> list:
    loc = LANGS[lang]
    page = fetch(version, loc)
    date = published_kst(page)
    parser = PatchParser()
    parser.feed(page)
    groups = {}
    for h2, h3, h4, text in parser.blocks:
        if h2 in SKIP_H2:
            continue
        groups.setdefault((h2, h3, h4), []).append(text)
    chunks, seen = [], {}
    for (h2, h3, h4), texts in groups.items():
        body = " ".join(texts)
        if len(body) < MIN_TEXT:
            continue
        section = " > ".join(x for x in (h2, h3, h4) if x)
        base = f"patch-{version}-{slug(h3 or h2)}-{slug(h4) if h4 else 'main'}-{lang}"
        seen[base] = seen.get(base, 0) + 1
        chunks.append({
            "id": f"{base}-{seen[base]}",
            "type": "patch",
            "lang": lang,
            "url": URL.format(loc=loc, v=version.replace(".", "-")),
            "title": f"{'패치' if lang == 'ko' else 'Patch'} {version}",
            "section": section,
            "text": f"[{version}] {section}: {body}",  # 공개일은 published 필드로(본문을 바꾸면 전부 다시 임베딩해야 함)
            "when": version,
            "published": date,
            "entities": [names[h3]] if h3 in names else [],
        })
    return chunks


def main() -> None:
    names = champion_ids()
    chunks = []
    for version in PATCHES:
        for lang in LANGS:
            part = build(version, lang, names)
            print(f"{version} {lang}: {len(part)}")
            chunks += part
    ids = [c["id"] for c in chunks]
    assert len(ids) == len(set(ids)), "청크 ID가 겹친다"
    out = ROOT / "data" / "chunks" / "patch.json"
    out.write_text(json.dumps(chunks, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"total={len(chunks)} -> {out}")


if __name__ == "__main__":
    main()
