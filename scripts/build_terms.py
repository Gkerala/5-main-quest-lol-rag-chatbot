"""검수한 초안(md 표)에서 별명 사전과 은어 청크를 만든다.

실행: python -I scripts/build_terms.py
입력: data/aliases_draft.md, data/slang_draft.md (사용자 검수본)
출력: data/aliases.json  {"champions": {별명: 챔피언ID}, "players": {별명: 선수 닉네임}}
      data/chunks/term.json  (은어·별명 뜻 청크, 한국어)
확인 칸에 ✕ 또는 "보류"가 있는 줄은 넣지 않는다.
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
SLANG_URL = "https://namu.wiki/w/리그%20오브%20레전드/용어/은어"
MADE_BY_ME = "제작자 정리"


def table_rows(md: str):
    """'| a | b |' 줄을 칸 목록으로. 머리줄과 구분줄은 뺀다."""
    for line in md.splitlines():
        if not line.startswith("|") or set(line) <= set("|-: "):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if cells[0] in ("ID", "포지션", "은어", "별명", "항목"):
            continue
        yield cells


def rejected(check: str) -> bool:
    return "✕" in check or "보류" in check


def split_names(cell: str):
    return [n.strip() for n in cell.split(",") if n.strip()]


def build_aliases():
    """별명 → 챔피언 ID, 그리고 챔피언 ID → 공식 이름(한·영)."""
    champions, names = {}, {}
    single = (DATA / "aliases_draft.md").read_text(encoding="utf-8").split("## 여러 챔피언을 가리키는 별명")[0]
    for cells in table_rows(single):
        cid, ko, en, ko_alias, en_alias, check = cells[:6]
        names[cid] = {"ko": ko, "en": en}
        for name in [ko, en, *split_names(ko_alias), *split_names(en_alias)]:
            champions[name] = cid
    return champions, names


def term_id(term: str, chunks: list) -> str:
    """은어 이름으로 ID를 만든다. 줄을 추가·삭제해도 다른 은어의 ID가 바뀌지 않는다."""
    base = "term-" + (re.sub(r"[^0-9a-z가-힣○]+", "-", term.split("(")[0].lower()).strip("-") or "x") + "-ko"
    taken = {c["id"] for c in chunks}
    i, cid = 2, base
    while cid in taken:
        cid, i = f"{base}-{i}", i + 1
    return cid


def build_slang():
    md = (DATA / "slang_draft.md").read_text(encoding="utf-8")
    sections = re.split(r"^## ", md, flags=re.M)[1:]
    chunks, players = [], {}
    for sec in sections:
        title = sec.splitlines()[0].split("(")[0].strip()
        for cells in table_rows(sec):
            if len(cells) < 4 or rejected(cells[-1]):
                continue
            if title.startswith("1."):  # 포지션 | 은어 | 성격 | 뜻 | 확인
                pos, term, kind, meaning = cells[:4]
                # "별명이 맞아?"를 근거로 확인할 수 있게 포지션을 부르는 말임을 적는다(황족 = 미드의 별명)
                who = "여러 포지션" if pos == "범용" else f"{pos} 포지션"
                text, url = f"{term} ({who}을 부르는 별명·은어, {kind}): {meaning}", SLANG_URL
            elif title.startswith("5."):  # 별명 | 선수 | 성격 | 출처 | 확인
                term, player, kind, source = cells[:4]
                nick = player.split("(")[1].split(",")[0].strip(" )") if "(" in player else player
                for alias in split_names(term.split("(")[0]):
                    players[alias] = nick
                # 선수 이름 자체(한글 "페이커", 영문 "Faker")도 선수로 알아보게 넣는다(Q9: 페이커 ↔ 파이크 혼동)
                players[player.split("(")[0].strip()] = nick
                players[nick] = nick
                link = re.search(r"\((https?://[^)]+)\)", source)
                text = f"{term}: {player}의 별명 ({kind}). {re.sub(r'\[([^]]+)\]\([^)]+\)', r'\1', source)}"
                url = link.group(1) if link else MADE_BY_ME
            else:  # 은어 | 성격 | 뜻 | 확인
                term, kind, meaning = cells[:3]
                text, url = f"{term} ({kind}): {meaning}", SLANG_URL
            text = text.replace("**", "")
            # 뜻 칸에 [이름](링크)가 있으면 그 링크를 출처로 쓴다(나무위키 은어 문서 밖의 근거)
            own = re.search(r"\[([^]]+)\]\((https?://[^)]+)\)", text)
            if own and url == SLANG_URL:
                url = own.group(2)
                text = text.replace(own.group(0), own.group(1))
            elif url == SLANG_URL and "추가" in cells[-1]:
                # 나무위키에서 오지 않고 사용자 요청·피드백으로 직접 쓴 행은 제작자 정리로 표시한다(사용자 결정 2026-12-04, a)
                url = MADE_BY_ME
            chunks.append({
                "id": term_id(term, chunks),
                "type": "concept",
                "lang": "ko",
                "url": url,
                "title": "은어·별명",
                "section": f"{title} > {term}",
                "text": text,
                "when": "2026-12",
                "entities": [],
            })
    return chunks, players


def build_ambiguous() -> dict:
    """여러 챔피언을 가리키는 별명 → 후보 챔피언 ID 목록 (예: 구른다 → 람머스·베인)."""
    md = (DATA / "aliases_draft.md").read_text(encoding="utf-8")
    part = md.split("## 여러 챔피언을 가리키는 별명")[1] if "## 여러 챔피언을 가리키는 별명" in md else ""
    return {cells[0]: [x.strip() for x in cells[1].split(",")] for cells in table_rows(part) if len(cells) >= 2}


def build_notes() -> list:
    """제작자 정리 저장소(data/maker_notes.md): 여러 뜻 + 분류 + 근거 링크. 근거 링크가 있으면 첫 링크를 url로."""
    chunks = []
    for cells in table_rows((DATA / "maker_notes.md").read_text(encoding="utf-8")):
        if len(cells) < 4:
            continue
        term, summary, kind, source = cells[:4]
        links = re.findall(r"\((https?://[^)]+)\)", source)
        names = re.sub(r"\[([^]]+)\]\([^)]+\)", r"\1", source)
        chunks.append({
            "id": "note-" + re.sub(r"[^0-9a-z가-힣]+", "-", term.lower()).strip("-") + "-ko",
            "type": "note",
            "lang": "ko",
            "url": links[0] if links else MADE_BY_ME,
            "title": "제작자 정리",
            "section": f"{term} > 여러 뜻",
            "text": f"{term} (제작자 정리, 분류: {kind}): {summary} 근거: {names}",
            "when": "2026-12",
            "entities": [],
            "sources": links,
        })
    return chunks


def main() -> None:
    champions, names = build_aliases()
    chunks, players = build_slang()
    chunks += build_notes()
    ambiguous = build_ambiguous()
    (ROOT / "app" / "public").mkdir(parents=True, exist_ok=True)
    for target in (DATA / "aliases.json", ROOT / "app" / "public" / "aliases.json"):
        target.write_text(
            json.dumps({"champions": champions, "players": players, "names": names, "ambiguous": ambiguous}, ensure_ascii=False, indent=1),
            encoding="utf-8")
    (DATA / "chunks").mkdir(exist_ok=True)
    (DATA / "chunks" / "term.json").write_text(json.dumps(chunks, ensure_ascii=False, indent=1), encoding="utf-8")
    assert champions["블츠"] == "Blitzcrank"
    assert ambiguous.get("구른다") == ["Rammus", "Vayne"]
    assert "문즈리얼" not in champions, "보류한 별명이 들어갔다"
    assert players.get("역천괴") == "Keria"
    print(f"aliases: champions={len(champions)} players={len(players)} / term chunks={len(chunks)}")


if __name__ == "__main__":
    main()
