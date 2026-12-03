# 출결 규정 안내 — KDT 훈련생용 RAG 챗봇 (Main Quest 4)

K-디지털 트레이닝(KDT) 훈련생이 출결, 제적, 수료, 훈련장려금 기준을 물으면
「국민내일배움카드 운영규정」(고용노동부고시 제2026-39호) 조문을 찾아 답하고, 어느 조문을 근거로 했는지 보여 주는 챗봇입니다.

- **배포 주소: https://maidysound-netizen.github.io/kdt-attendance-rag/**
- 기획 문서: [PRD.md](PRD.md)
- 근거 자료: [chunks/chunks.json](chunks/chunks.json) (조문 15개, 2026-12-03 국가법령정보센터 원문 확인)

## 흐름
질문 → 임베딩(Ollama `embeddinggemma-2`, 768차원) → 코사인 상위 4개 조문 → 프롬프트 조립
→ 스트리밍 답변(멈추기 가능) → 각주 번호·출처 목록(누르면 조문 원문) → 자동 판정(LLM-as-a-Judge) → 사람 피드백

- 임베딩 서버에 연결하지 못하면 키워드 검색(BM25)으로 대신하고 화면에 "키워드(BM25)"라고 표시합니다.
- 관련도가 낮으면(코사인 1등 < 0.61) 모델을 부르지 않고 "찾지 못했습니다 + 1350 상담 안내" 문장으로 답합니다.
  - 기준값은 2026-12-03 측정에서 범위 안 질문 최저 0.634, 범위 밖 질문 최고 0.589 사이로 정했습니다.
- 고소·소송 같은 개별 법률 판단 질문은 코드 규칙으로 걸러 공식 상담 창구를 안내합니다.

## 하지 않는 일
개별 사안의 법률 판단, 특정 훈련기관 평가, 로그인·개인 출결 조회.

## 실행
1. 임베딩 모델 준비
   ```bash
   ollama pull embeddinggemma-2
   ```
2. 배포 주소에서 내 컴퓨터 Ollama를 쓰려면 CORS를 허용해서 켭니다.
   ```bash
   OLLAMA_ORIGINS="https://maidysound-netizen.github.io" ollama serve
   ```
3. 답변 모델은 기본으로 과정에서 제공한 Colab vLLM(OpenAI 호환, ngrok 주소)을 씁니다. 화면 오른쪽 위 "연결 설정"에서 바꿀 수 있습니다.
4. 로컬에서 띄우기
   ```bash
   python3 -m http.server 8766
   ```

## 자료 다시 만들기
```bash
python3 scripts/build_chunks.py   # chunks-draft.json → chunks/chunks.json
python3 scripts/embed_chunks.py   # → data/vectors.json
```

## 확인한 질문 (2026-12-03)
| 질문 | 결과 |
|---|---|
| 수료하려면 출석을 몇 % 해야 해? | 제38조·제36조·제34조 근거로 80% 기준 안내, 판정 "근거 일치 5/5" |
| 내일 날씨 어때? | 자료 없음 거절 + 1350 안내, 판정 "답변 거절" |
| 3 곱하기 17은? | 관련도 낮음 → 코드에서 거절, 판정 "답변 거절" |

규정은 개정될 수 있습니다. 답변은 참고용이며, 본인 사안은 고용노동부 고객상담센터(1350)나 관할 고용센터에 확인하세요.
