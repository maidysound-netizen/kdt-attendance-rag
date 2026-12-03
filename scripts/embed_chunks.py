"""chunks/chunks.json 을 로컬 Ollama 임베딩 모델로 벡터로 바꿔 정적 파일로 저장한다.

실행: python3 scripts/embed_chunks.py [--model embeddinggemma-2] [--no-prefix]
결과: data/vectors.json  (브라우저에서 바로 불러 쓰는 정적 벡터스토어)

문서 쪽은 'title: 출처 | text: 본문' 형태의 앞머리를 붙인다(EmbeddingGemma 계열 권장 형식).
질문 쪽 앞머리(QUERY_PREFIX)는 앱에서 같은 규칙으로 붙여야 한다.
"""
import argparse
import json
import math
import urllib.request
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OLLAMA = "http://localhost:11434/api/embed"
QUERY_PREFIX = "task: search result | query: "


def doc_text(c: dict, use_prefix: bool) -> str:
    body = f"{c['section']}\n{c['text']}"
    return f"title: {c['source']} | text: {body}" if use_prefix else body


def embed(model: str, texts: list[str]) -> list[list[float]]:
    req = urllib.request.Request(
        OLLAMA,
        data=json.dumps({"model": model, "input": texts}).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=300) as r:
        vecs = json.load(r)["embeddings"]
    # 코사인 유사도를 내적으로 계산할 수 있게 길이를 1로 맞춘다
    out = []
    for v in vecs:
        n = math.sqrt(sum(x * x for x in v)) or 1.0
        out.append([round(x / n, 6) for x in v])
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default="embeddinggemma-2")
    ap.add_argument("--no-prefix", action="store_true")
    ap.add_argument("--out", default="data/vectors.json")
    args = ap.parse_args()

    chunks = json.loads((ROOT / "chunks" / "chunks.json").read_text(encoding="utf-8"))
    use_prefix = not args.no_prefix
    vectors = []
    for i in range(0, len(chunks), 16):
        batch = chunks[i : i + 16]
        vectors += embed(args.model, [doc_text(c, use_prefix) for c in batch])

    store = {
        "model": args.model,
        "dim": len(vectors[0]),
        "normalized": True,
        "doc_prefix": "title: {source} | text: " if use_prefix else "",
        "query_prefix": QUERY_PREFIX if use_prefix else "",
        "built_at": date.today().isoformat(),
        "items": [{**c, "embedding": v} for c, v in zip(chunks, vectors)],
    }
    out = ROOT / args.out
    out.parent.mkdir(exist_ok=True)
    out.write_text(json.dumps(store, ensure_ascii=False), encoding="utf-8")
    print(f"{len(vectors)}개 벡터 ({store['dim']}차원) → {out.relative_to(ROOT)}  {out.stat().st_size // 1024}KB")


if __name__ == "__main__":
    main()
