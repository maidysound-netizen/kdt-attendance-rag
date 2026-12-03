"""chunks-draft.json 을 앱이 쓰는 chunks/chunks.json 형식으로 바꾼다.
실행: python3 scripts/build_chunks.py
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE = "국민내일배움카드 운영규정 (고용노동부고시 제2026-39호)"
CHECKED = "2026-12-03"

draft = json.loads((ROOT / "chunks-draft.json").read_text(encoding="utf-8"))
out = [
    {
        "id": c["id"],
        "url": c["url"],
        "source": SOURCE,
        "section": c["section"],
        "checked_at": CHECKED,
        "text": c["text"],
    }
    for c in draft
]
(ROOT / "chunks" / "chunks.json").write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
print(f"{len(out)}개 → chunks/chunks.json")
