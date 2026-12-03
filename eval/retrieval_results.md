# 검색 평가 (질문 24개, 자료: 출처 확실 자료 2723개)

정답 청크가 검색 결과 K위 안에 있으면 Recall@K = 1. MRR은 정답의 첫 순위의 역수 평균(15위 밖이면 0). LLM을 쓰지 않아 매번 같은 결과가 나온다.

| 검색 방식 | 별명·오타 처리 | Recall@1 | Recall@3 | Recall@5 | Recall@10 | MRR |
|---|---|---|---|---|---|---|
| BM25만 | 켬 | 0.58 | 0.83 | 0.96 | 1.00 | 0.733 |
| BM25만 | 끔 | 0.46 | 0.67 | 0.75 | 0.75 | 0.579 |
| 임베딩만 | 켬 | 0.83 | 0.92 | 1.00 | 1.00 | 0.894 |
| 임베딩만 | 끔 | 0.71 | 0.83 | 0.88 | 0.92 | 0.785 |
| LMS 하이브리드 | 켬 | 0.83 | 0.92 | 1.00 | 1.00 | 0.894 |
| LMS 하이브리드 | 끔 | 0.71 | 0.83 | 0.88 | 0.92 | 0.789 |
| RRF | 켬 | 0.79 | 0.96 | 1.00 | 1.00 | 0.869 |
| RRF | 끔 | 0.63 | 0.83 | 0.88 | 0.96 | 0.735 |

## 질문 종류별 (LMS 하이브리드)

| 종류 | 질문 수 | 별명·오타 켬 Recall@5 | 끔 Recall@5 |
|---|---|---|---|
| 별명 | 6 | 1.00 | 0.67 |
| 오타 | 2 | 1.00 | 1.00 |
| 챔피언 소개 | 1 | 1.00 | 1.00 |
| 챔피언 소개(영어) | 1 | 1.00 | 1.00 |
| 스킬(영어) | 1 | 1.00 | 1.00 |
| 은어 | 4 | 1.00 | 1.00 |
| 롤드컵 | 2 | 1.00 | 1.00 |
| 패치 | 2 | 1.00 | 1.00 |
| 기초 | 2 | 1.00 | 1.00 |
| 기초(공식) | 2 | 1.00 | 1.00 |
| 게임 소개 | 1 | 1.00 | 0.00 |

## 질문별 (LMS 하이브리드, 별명·오타 켬)

| 질문 | 종류 | 정답 순위 | 상위 3개 |
|---|---|---|---|
| 블츠 Q 쿨타임? | 별명 | 1 | skill-16.23.1-blitzcrank-p-ko, skill-16.23.1-braum-q-ko, skill-16.23.1-blitzcrank-r-ko |
| 볼베 Q 쿨타임? | 별명 | 1 | skill-16.23.1-volibear-p-ko, patch-26.19-아레나-람머스-ko-1, skill-16.23.1-volibear-q-en |
| 칼 든 그브 E 쿨타임? | 별명 | 1 | skill-16.23.1-masteryi-w-ko, skill-16.23.1-masteryi-p-ko, guide-official-마스터-이-ko |
| 미포 궁 쿨타임? | 별명 | 5 | skill-16.23.1-missfortune-w-ko, skill-16.23.1-missfortune-p-ko, guide-official-미스-포츈-ko |
| 트페 W 뭐야? | 별명 | 1 | skill-16.23.1-twistedfate-w-ko, skill-16.23.1-twistedfate-p-ko, champion-16.23.1-twistedfate-ko |
| 멍서스 Q 스택 쌓는 스킬 | 별명 | 4 | skill-16.23.1-ornn-q-ko, skill-16.23.1-nautilus-p-ko, skill-16.23.1-ksante-p-ko |
| 아트록수 Q 쿨타임? | 오타 | 1 | skill-16.23.1-aatrox-p-ko, skill-16.23.1-aatrox-e-ko, skill-16.23.1-aatrox-r-ko |
| 블리츠크렝크 Q 사거리? | 오타 | 1 | skill-16.23.1-blitzcrank-p-ko, skill-16.23.1-blitzcrank-e-ko, skill-16.23.1-braum-q-ko |
| 다리우스가 누구야? | 챔피언 소개 | 1 | champion-16.23.1-darius-ko, guide-official-다리우스-ko, skill-16.23.1-darius-p-ko |
| Who is Ahri? | 챔피언 소개(영어) | 1 | champion-16.23.1-ahri-en, guide-official-ahri-en, skill-16.23.1-ahri-p-en |
| Blitzcrank Q cooldown? | 스킬(영어) | 1 | skill-16.23.1-blitzcrank-p-en, skill-16.23.1-blitzcrank-w-en, skill-16.23.1-blitzcrank-r-en |
| 국밥챔이 뭐야? | 은어 | 1 | term-국밥챔-ko, term-칼챔-ko, term-날먹챔-딸깍챔-ko |
| 탑신병자 뜻 알려줘 | 은어 | 1 | term-탑신병자-ko, guide-official-top-lane-en, term-망나니-ko |
| 억까가 무슨 뜻이야? | 은어 | 1 | term-억까-ko, term-○○싸개-ko, term-벽꿍-ko |
| 인섹킥이 뭐야? | 은어 | 1 | term-인섹-인섹킥-ko, term-배달-ko, term-벽꿍-ko |
| 2023 롤드컵 우승팀은? | 롤드컵 | 1 | esports-worlds2023-final-ko, esports-worlds2013-final-ko, esports-worlds2025-final-ko |
| 2016 롤드컵 결승 MVP 누구야? | 롤드컵 | 1 | esports-worlds2016-final-ko, esports-worlds2026-final-ko, esports-worlds2017-final-ko |
| 26.23 패치에서 애니 뭐 바뀌었어? | 패치 | 2 | patch-26.23-아레나-챔피언-ko-1, patch-26.23-애니-main-ko-1, patch-26.23-annie-main-en-1 |
| 아지르 공격 사거리 늘어난 패치 | 패치 | 1 | patch-26.23-아지르-main-ko-1, skill-16.23.1-azir-w-ko, patch-26.23-아레나-r-소환-티버-ko-1 |
| CS가 뭐야? | 기초 | 1 | guide-basic-cs-미니언-막타-ko, term-cc기-ko, term-공중에-뜸-선수-기절-선수-ko |
| 와드는 왜 설치해? | 기초 | 1 | guide-basic-시야와-와드-ko, term-와드싸개-ko, term-숟가락-ko |
| 포탑은 무슨 역할이야? | 기초(공식) | 1 | guide-official-포탑-ko, patch-26.23-무작위-총력전-아수라장-체계-ko-1, term-통행료-ko |
| 롤이 뭐야? | 게임 소개 | 2 | guide-official-리그-오브-레전드란-ko, overview-lol-ko-1, overview-lol-ko-3 |
| 정글러는 뭘 해? | 기초(공식) | 1 | guide-official-정글-ko, term-땅굴-ko, guide-official-jungle-en |
