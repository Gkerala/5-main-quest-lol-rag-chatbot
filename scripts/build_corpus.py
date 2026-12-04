"""data/chunks/*.json을 합쳐 앱이 읽는 최종 청크 파일을 만든다.

실행: python -I scripts/build_corpus.py
출력: app/public/chunks.json
LMS 기준: 청크 본문은 120자 이상의 사실 단위. 짧은 청크는 같은 출처·같은 묶음(챔피언, 패치 항목, 은어 분류)
안에서 이웃과 합치고, 너무 긴 청크는 문장 경계에서 나눈다. 다른 출처끼리는 합치지 않는다.
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCES = ["skill", "patch", "term", "esports", "champion", "overview", "guide", "spell"]
MIN_CHARS = 120
MAX_CHARS = 900
KEEP_SEPARATE = {"term", "esports", "champion", "overview", "guide", "spell"}


def group_key(c: dict) -> tuple:
    """합쳐도 되는 묶음: 같은 종류·언어·출처 URL·상위 섹션."""
    parent = c["section"].split(" > ")[0] if c["type"] != "patch" else " > ".join(c["section"].split(" > ")[:2])
    return (c["type"], c["lang"], c["url"], parent)


def merge_short(chunks: list) -> list:
    out = []
    for c in chunks:
        prev = out[-1] if out else None
        short = prev and (len(prev["text"]) < MIN_CHARS or len(c["text"]) < MIN_CHARS)
        if short and group_key(prev) == group_key(c) and len(prev["text"]) + len(c["text"]) < MAX_CHARS:
            # 스킬 청크를 합치면 섹션에도 합친 스킬을 적는다(예: 아트록스 > 패시브·Q). 출처 칩과 [ID | section]이 내용과 맞도록
            section = prev["section"] + "·" + c["section"].split(" > ")[-1] if c["type"] == "skill" else prev["section"]
            out[-1] = {**prev, "section": section, "text": f"{prev['text']} {c['text']}",
                       "entities": sorted(set(prev["entities"]) | set(c["entities"]))}
        else:
            out.append(dict(c))
    # 마지막 청크가 짧으면 앞 청크와 합친다
    if len(out) > 1 and len(out[-1]["text"]) < MIN_CHARS and group_key(out[-2]) == group_key(out[-1]):
        last = out.pop()
        out[-1] = {**out[-1], "text": f"{out[-1]['text']} {last['text']}"}
    return out


def split_long(c: dict) -> list:
    if len(c["text"]) <= MAX_CHARS:
        return [c]
    head = c["text"].split(":", 1)[0] + ":" if c["type"] == "patch" else ""
    sentences = re.split(r"(?<=[.!?다요])\s+", c["text"])
    parts, buf = [], ""
    for s in sentences:
        if buf and len(buf) + len(s) > MAX_CHARS:
            parts.append(buf)
            buf = head + " " + s if head else s
        else:
            buf = f"{buf} {s}".strip()
    parts.append(buf)
    return [{**c, "id": f"{c['id']}-p{i + 1}", "text": t} for i, t in enumerate(parts)]


def main() -> None:
    corpus = []
    for name in SOURCES:
        chunks = json.loads((ROOT / "data" / "chunks" / f"{name}.json").read_text(encoding="utf-8"))
        # 은어·e스포츠는 "한 청크 한 주제"가 길이보다 중요해 합치지 않는다(짧아도 둔다)
        kept = chunks if name in KEEP_SEPARATE else merge_short(chunks)
        for c in kept:
            corpus += split_long(c)
    ids = [c["id"] for c in corpus]
    assert len(ids) == len(set(ids)), "청크 ID가 겹친다"
    assert all(c["url"] and c["section"] for c in corpus), "url 또는 section이 빈 청크가 있다"
    out = ROOT / "app" / "public" / "chunks.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(corpus, ensure_ascii=False, indent=1), encoding="utf-8")
    lens = sorted(len(c["text"]) for c in corpus)
    short = sum(n < MIN_CHARS for n in lens)
    print(f"chunks={len(corpus)} min={lens[0]} median={lens[len(lens) // 2]} max={lens[-1]} under{MIN_CHARS}={short}")


if __name__ == "__main__":
    main()
