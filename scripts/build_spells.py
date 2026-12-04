"""소환사 주문·룬·아이템(소환사의 협곡 전체) 청크를 Data Dragon에서 만든다(동료 피드백 F4).

실행: uv run --no-project --with certifi python -I scripts/build_spells.py
출력: data/chunks/spell.json  (type: spell / rune / item, ko·en)
      spell 청크에는 cooldown(초), 가속을 주는 룬·아이템 청크에는 spellHaste·abilityHaste(스킬 가속)와 aliases(은어)를 붙여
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


def ability_haste_of(description: str) -> int | None:
    """<stats> 칸(조건 없이 붙는 능력치)의 스킬 가속만 읽는다. 지속 효과 속 조건부 가속은 세지 않는다."""
    stats = re.search(r"<stats>(.*?)</stats>", description or "", re.S)
    if not stats:
        return None
    m = re.search(r"스킬 가속\s*<attention>(\d+)</attention>|<attention>(\d+)</attention>\s*Ability Haste", stats.group(1))
    return int(m.group(1) or m.group(2)) if m else None


# 별칭에서 뺄 일반 단어(색·분류 이름 등, Data Dragon colloq에 섞여 있다)
ALIAS_STOP = {"책", "모자", "창", "포션", "빨간", "노랑", "파랑", "빨강", "토템", "장신구", "와드", "렌즈", "고통", "상처",
              "고통스러운상처", "물리관통력", "of", "the", "red", "blue", "white", "orange", "gem", "tear"}


PROPER_HEADS = {"존야", "라바돈", "루덴", "라일라이", "내셔", "워모그", "란두인", "스테락", "구인수", "요우무", "메자이", "맬모셔스",
                "리안드리", "루난", "슈렐리아", "콜필드", "지크", "미카엘", "세릴다", "헬리아", "자자크", "아트마", "바미", "쇼진", "스태틱"}


def item_aliases(sr: dict, ko: bool) -> dict:
    """아이템 줄임말: Data Dragon 상점 검색어(colloq)와 "○○의 …" 앞이름.
    한 아이템만 가리키고, 다른 아이템 이름에 들어 있지 않은 것만 쓴다(도란칼·라위·존야(→팔목 보호대) 같은 혼동 방지)."""
    norm = lambda s: re.sub(r"\s+", "", s.lower())
    cand = {}
    for name, it in sr.items():
        tokens = [t.strip() for t in it.get("colloq", "").split(";")]
        tokens = [t for t in tokens if re.search("[가-힣]", t)] if ko else [t for t in tokens if re.fullmatch(r"[a-z]{2,3}", t)]
        # "○○의 …" 앞이름은 사람·고유 이름일 때만 줄임말로 쓴다. '우주의 추진력'의 '우주'처럼 일반 단어는
        # 다른 말(우주적 통찰력)에 섞여 가속 계산을 틀리게 하므로 뺀다. 챔피언 이름(베이가)도 뺀다.
        head = name.split("의 ")[0] if ko and "의 " in name else None
        head = head if head in PROPER_HEADS else None
        cand[name] = {norm(t) for t in tokens + ([head] if head else []) if t and norm(t) not in ALIAS_STOP and len(norm(t)) >= 2}
    # 다른 아이템 이름에 들어 있는 별칭을 먼저 빼고(팔목 보호대의 '존야' → 존야의 모래시계 쪽만 남김), 그다음 겹침을 센다
    names = {n: norm(n) for n in sr}
    cand = {n: {a for a in al if a != names[n] and not any(a in other for o, other in names.items() if o != n)} for n, al in cand.items()}
    count = {}
    for al in cand.values():
        for a in al:
            count[a] = count.get(a, 0) + 1
    return {n: sorted(a for a in al if count[a] == 1) for n, al in cand.items()}


def items(lang: str, version: str, loc: str) -> list:
    """소환사의 협곡에서 살 수 있는 아이템 전체: 능력치·효과·가격·재료·상위 아이템·줄임말.
    챔피언 전용(갱플랭크 강화 등)은 빼고, 같은 이름은 하나만 둔다. 가속 값이 있으면 계산용 필드를 붙인다."""
    url = f"{DDRAGON}/cdn/{version}/data/{loc}/item.json"
    data = get(url)["data"]
    ko = lang == "ko"
    sr = {}
    for iid, it in sorted(data.items(), key=lambda kv: int(kv[0])):
        if it["maps"].get(SR_MAP) and it.get("gold", {}).get("purchasable") and not it.get("requiredChampion"):
            sr.setdefault(it["name"], {**it, "_id": iid})
    aliases = item_aliases(sr, ko)
    out = []
    for name, it in sr.items():
        iid = it["_id"]
        text = clean(it["description"])
        h, ah = haste_of(text), ability_haste_of(it["description"])
        extra = {k: v for k, v in {"spellHaste": h, "abilityHaste": ah}.items() if v is not None}
        names = lambda ids: ", ".join(dict.fromkeys(data[i]["name"] for i in ids if i in data))
        tree = (f" 재료: {names(it['from'])}." if it.get("from") else "") + (f" 상위 아이템: {names(it['into'])}." if it.get("into") else "")
        al = sorted(set(aliases[name]) | set(ALIASES.get(name, [])))
        nick = (f" 줄임말: {', '.join(al)}." if al else "")
        if not ko:
            tree = tree.replace("재료:", "Built from:").replace("상위 아이템:", "Builds into:")
            nick = nick.replace("줄임말:", "Also called:")
        out.append(base(lang, version, "item", iid, url, f"{'아이템' if ko else 'Items'} > {name}",
                        f"{name} ({'아이템' if ko else 'Item'}, {it['gold']['total']} {'골드' if ko else 'gold'}): {text}{tree}{nick}",
                        name=name, aliases=al, **extra))
    return out


def main() -> None:
    version = get(f"{DDRAGON}/api/versions.json")[0]
    chunks = [c for lang, loc in LANGS.items() for c in spells(lang, version, loc) + runes(lang, version, loc) + items(lang, version, loc)]
    ids = [c["id"] for c in chunks]
    assert len(ids) == len(set(ids)), "청크 ID가 겹친다"
    by_name = {c["name"]: c for c in chunks}
    assert by_name["점멸"]["cooldown"] == 300, "점멸 재사용 대기시간이 300초가 아니다(패치로 바뀌었으면 확인)"
    assert by_name["우주적 통찰력"].get("spellHaste"), "우주적 통찰력의 소환사 주문 가속을 못 읽었다"
    assert by_name["명석함의 아이오니아 장화"].get("spellHaste"), "아이오니아 장화의 소환사 주문 가속을 못 읽었다"
    assert by_name["명석함의 아이오니아 장화"].get("abilityHaste"), "아이오니아 장화의 스킬 가속을 못 읽었다"
    assert by_name["Ionian Boots of Lucidity"].get("abilityHaste") == by_name["명석함의 아이오니아 장화"]["abilityHaste"], "한·영 스킬 가속 값이 다르다"
    (ROOT / "data" / "chunks" / "spell.json").write_text(json.dumps(chunks, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"version={version} spell={sum(c['type'] == 'spell' for c in chunks)} rune={sum(c['type'] == 'rune' for c in chunks)} item={sum(c['type'] == 'item' for c in chunks)}")
    for c in chunks:
        if "spellHaste" in c:
            print(" ", c["lang"], c["name"], c["spellHaste"])


if __name__ == "__main__":
    main()
