"""소환사 주문·룬·소환사 주문 가속 아이템 청크를 Data Dragon에서 만든다(동료 피드백 F4).

실행: uv run --no-project --with certifi python -I scripts/build_spells.py
출력: data/chunks/spell.json  (type: spell / rune / item, ko·en)
      spell 청크에는 cooldown(초), 가속을 주는 룬·아이템 청크에는 spellHaste와 aliases(은어)를 붙여
      앱이 "우통 들고 쿨감신 가면 점멸 몇 초?" 같은 계산을 코드로 한다(facts.ts findSpellFacts).
"""
import html
import json
import re
import ssl
import urllib.request
from pathlib import Path

import certifi

ROOT = Path(__file__).resolve().parent.parent
DDRAGON = "https://ddragon.leagueoflegends.com"
SSL_CONTEXT = ssl.create_default_context(cafile=certifi.where())
LANGS = {"ko": "ko_KR", "en": "en_US"}
SR_MAP = "11"  # 소환사의 협곡
# 조건 없이 붙는 가속만 센다(섬뜩한 기념품처럼 "장신구가 없는 모드에서만" 주는 가속은 뺀다)
HASTE = re.compile(r"소환사 주문 가속 \+ ?(\d+)|소환사 주문 가속이 (\d+) 증가|\+ ?(\d+) Summoner Spell Haste|Gain (\d+) Summoner Spell Haste")
CONDITIONAL = re.compile(r"모드에서는|game modes? (?:without|that)", re.I)
# 은어(slang_draft.md 4장과 같은 뜻). 질문 속 은어로 가속 출처를 찾는 데 쓴다
ALIASES = {"우주적 통찰력": ["우통"], "명석함의 아이오니아 장화": ["쿨감신", "아장"]}


def get(url: str):
    with urllib.request.urlopen(url, timeout=60, context=SSL_CONTEXT) as res:
        return json.loads(res.read().decode("utf-8"))


def clean(text: str) -> str:
    text = re.sub(r"<br\s*/?>", " ", text or "")
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", html.unescape(text))).strip()


def slug(name: str) -> str:
    return re.sub(r"[^0-9a-z가-힣]+", "-", name.lower()).strip("-")


def haste_of(text: str) -> int | None:
    m = HASTE.search(text)
    if not m or CONDITIONAL.search(text):
        return None
    return int(next(g for g in m.groups() if g))


def base(lang: str, version: str, kind: str, cid: str, url: str, section: str, text: str, **extra) -> dict:
    return {"id": f"{kind}-{cid}-{lang}", "type": kind, "lang": lang, "url": url,
            "title": "Data Dragon", "section": section, "text": text, "when": version, "entities": [], **extra}


def spells(lang: str, version: str, loc: str) -> list:
    data = get(f"{DDRAGON}/cdn/{version}/data/{loc}/summoner.json")["data"]
    url = f"{DDRAGON}/cdn/{version}/data/{loc}/summoner.json"
    head, unit = ("소환사 주문", "재사용 대기시간 {}초") if lang == "ko" else ("Summoner Spell", "cooldown {}s")
    return [base(lang, version, "spell", s["id"].lower(), url, f"{head} > {s['name']}",
                 f"{s['name']} ({head}, {unit.format(s['cooldownBurn'])}): {clean(s['description'])}",
                 name=s["name"], cooldown=float(s["cooldown"][0]))
            for s in data.values() if "CLASSIC" in s["modes"]]


def runes(lang: str, version: str, loc: str) -> list:
    url = f"{DDRAGON}/cdn/{version}/data/{loc}/runesReforged.json"
    out = []
    for tree in get(url):
        for row, slot in enumerate(tree["slots"]):
            for r in slot["runes"]:
                kind = ("핵심 룬" if row == 0 else "룬") if lang == "ko" else ("Keystone" if row == 0 else "Rune")
                text = f"{r['name']} ({tree['name']} {kind}): {clean(r['longDesc'])}"
                extra = {"name": r["name"], "aliases": ALIASES.get(r["name"], [])}
                if (h := haste_of(text)) is not None:
                    extra["spellHaste"] = h
                out.append(base(lang, version, "rune", slug(r["key"]), url, f"{'룬' if lang == 'ko' else 'Runes'} > {tree['name']} > {r['name']}", text, **extra))
    return out


def haste_items(lang: str, version: str, loc: str) -> list:
    """소환사의 협곡에서 살 수 있고 소환사 주문 가속을 주는 아이템만(나머지 아이템은 YAGNI)."""
    url = f"{DDRAGON}/cdn/{version}/data/{loc}/item.json"
    out = []
    for iid, it in get(url)["data"].items():
        text = clean(it["description"])
        h = haste_of(text)
        if h is None or not it["maps"].get(SR_MAP) or not it.get("gold", {}).get("purchasable"):
            continue
        out.append(base(lang, version, "item", iid, url, f"{'아이템' if lang == 'ko' else 'Items'} > {it['name']}",
                        f"{it['name']} ({'아이템' if lang == 'ko' else 'Item'}, {it['gold']['total']} {'골드' if lang == 'ko' else 'gold'}): {text}",
                        name=it["name"], spellHaste=h, aliases=ALIASES.get(it["name"], [])))
    return out


def main() -> None:
    version = get(f"{DDRAGON}/api/versions.json")[0]
    chunks = [c for lang, loc in LANGS.items() for c in spells(lang, version, loc) + runes(lang, version, loc) + haste_items(lang, version, loc)]
    ids = [c["id"] for c in chunks]
    assert len(ids) == len(set(ids)), "청크 ID가 겹친다"
    by_name = {c["name"]: c for c in chunks}
    assert by_name["점멸"]["cooldown"] == 300, "점멸 재사용 대기시간이 300초가 아니다(패치로 바뀌었으면 확인)"
    assert by_name["우주적 통찰력"].get("spellHaste"), "우주적 통찰력의 소환사 주문 가속을 못 읽었다"
    assert by_name["명석함의 아이오니아 장화"].get("spellHaste"), "아이오니아 장화의 소환사 주문 가속을 못 읽었다"
    (ROOT / "data" / "chunks" / "spell.json").write_text(json.dumps(chunks, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"version={version} spell={sum(c['type'] == 'spell' for c in chunks)} rune={sum(c['type'] == 'rune' for c in chunks)} item={sum(c['type'] == 'item' for c in chunks)}")
    for c in chunks:
        if "spellHaste" in c:
            print(" ", c["lang"], c["name"], c["spellHaste"])


if __name__ == "__main__":
    main()
