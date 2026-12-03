"""Data Dragon(Riot 공식 정적 JSON)에서 전체 챔피언 스킬을 받아 스킬 청크를 만든다.

실행: uv run --no-project --with certifi python -I scripts/build_skills.py
출력: data/chunks/skill.json  (ko + en, 챔피언 x (패시브 + Q/W/E/R))
      data/chunks/champion.json (ko + en, 챔피언 칭호·역할·배경 이야기)
키가 필요 없는 공개 파일만 쓴다. 최신 버전은 versions.json에서 자동으로 고른다.
"""
import html
import json
import re
import ssl
import urllib.request
from pathlib import Path

import certifi

ROOT = Path(__file__).resolve().parent.parent
BASE = "https://ddragon.leagueoflegends.com"
LANGS = {"ko": "ko_KR", "en": "en_US"}
KEYS = ["q", "w", "e", "r"]
SSL_CONTEXT = ssl.create_default_context(cafile=certifi.where())
LABEL = {
    "ko": {"cd": "재사용 대기시간", "cost": "소모", "range": "사거리", "sec": "초", "passive": "패시브"},
    "en": {"cd": "Cooldown", "cost": "Cost", "range": "Range", "sec": "s", "passive": "Passive"},
}


def get_json(url: str):
    with urllib.request.urlopen(url, timeout=60, context=SSL_CONTEXT) as res:
        return json.load(res)


def clean(text: str) -> str:
    """설명의 HTML 태그를 지우고 공백을 정리한다."""
    text = re.sub(r"<br\s*/?>", " ", text or "")
    text = re.sub(r"<[^>]+>", "", text)
    return re.sub(r"\s+", " ", html.unescape(text)).strip()


def spell_chunk(champ, spell, key, lang, version):
    lb = LABEL[lang]
    parts = [f"{champ['name']} {key.upper()} - {spell['name']}."]
    if spell.get("cooldownBurn") not in (None, "", "0"):
        parts.append(f"{lb['cd']}: {spell['cooldownBurn']}{lb['sec']}.")
    cost = spell.get("costBurn")
    if cost not in (None, "", "0") and spell.get("costType", "").strip() not in ("", "No Cost"):
        # costType에 {{ cost }} 같은 틀 문자가 남아 있으면 챔피언의 자원 이름(마나, 기력 등)으로 바꾼다
        cost_type = re.sub(r"\{\{[^}]*\}\}", champ.get("partype", ""), clean(spell.get("costType", ""))).strip()
        parts.append(f"{lb['cost']}: {cost} {cost_type}.")
    if spell.get("rangeBurn") not in (None, "", "0", "self"):
        parts.append(f"{lb['range']}: {spell['rangeBurn']}.")
    parts.append(clean(spell.get("description", "")))
    return {
        "id": f"skill-{version}-{champ['id'].lower()}-{key}-{lang}",
        "type": "skill",
        "lang": lang,
        "url": f"{BASE}/cdn/{version}/data/{LANGS[lang]}/champion/{champ['id']}.json",
        "title": f"Data Dragon {version}",
        "section": f"{champ['name']} > {key.upper()}",
        "text": " ".join(parts),
        "when": version,
        "entities": [champ["id"]],
    }


def passive_chunk(champ, lang, version):
    p = champ["passive"]
    return {
        "id": f"skill-{version}-{champ['id'].lower()}-p-{lang}",
        "type": "skill",
        "lang": lang,
        "url": f"{BASE}/cdn/{version}/data/{LANGS[lang]}/champion/{champ['id']}.json",
        "title": f"Data Dragon {version}",
        "section": f"{champ['name']} > {LABEL[lang]['passive']}",
        "text": f"{champ['name']} {LABEL[lang]['passive']} - {p['name']}. {clean(p['description'])}",
        "when": version,
        "entities": [champ["id"]],
    }


def champion_chunk(champ, lang, version):
    """챔피언 소개: 칭호, 역할군, 공식 배경 이야기(lore)."""
    roles = ", ".join(champ.get("tags", []))
    head = f"{champ['name']} - {champ['title']}." + (f" 역할군: {roles}." if lang == "ko" else f" Roles: {roles}.")
    return {
        "id": f"champion-{version}-{champ['id'].lower()}-{lang}",
        "type": "champion",
        "lang": lang,
        "url": f"{BASE}/cdn/{version}/data/{LANGS[lang]}/champion/{champ['id']}.json",
        "title": f"Data Dragon {version}",
        "section": f"{champ['name']} > {'소개' if lang == 'ko' else 'Overview'}",
        "text": f"{head} {clean(champ.get('lore') or champ.get('blurb', ''))}",
        "when": version,
        "entities": [champ["id"]],
    }


def main() -> None:
    version = get_json(f"{BASE}/api/versions.json")[0]
    chunks, intros = [], []
    for lang, locale in LANGS.items():
        data = get_json(f"{BASE}/cdn/{version}/data/{locale}/championFull.json")["data"]
        for cid in sorted(data):
            champ = data[cid]
            intros.append(champion_chunk(champ, lang, version))
            chunks.append(passive_chunk(champ, lang, version))
            for key, spell in zip(KEYS, champ["spells"]):
                chunks.append(spell_chunk(champ, spell, key, lang, version))
    out = ROOT / "data" / "chunks" / "skill.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(chunks, ensure_ascii=False, indent=1), encoding="utf-8")
    (ROOT / "data" / "chunks" / "champion.json").write_text(json.dumps(intros, ensure_ascii=False, indent=1), encoding="utf-8")
    ids = [c["id"] for c in chunks + intros]
    assert len(ids) == len(set(ids)), "청크 ID가 겹친다"
    print(f"version={version} chunks={len(chunks)} -> {out}")


if __name__ == "__main__":
    main()
