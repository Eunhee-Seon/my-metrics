# METRICS — 월별 지표 조회 및 산출 기준 관리

강사가 준 **인사 · 조직 합성 데이터**(직원 · 근태 · 급여 · 채용 · 성과, 2024-07 ~ 2025-12)에 5주차 지표 사전 앱을 붙였습니다 (5주 토요일 과제 1).
지표마다 **정의서 한 장**이 있고, 대시보드 · 지표 사전 · 데이터 계보는 모두 같은 정의서를 읽습니다. 실제 회사 · 사람과 관계없는 데이터입니다.

## 지표

| 지표 | id | 정의서 |
|---|---|---|
| 월 인원 (월말 재직자 수) | `headcount_month_end` | `metrics/월말_재직자_수.json` |
| 월 1인당 평균 급여 | `labor_cost_per_employee` | `metrics/직원당_월_인건비.json` |
| 1인당 초과근로 | `overtime_hours_per_employee` | `metrics/일인당_초과근로.json` |
| 퇴사율 (최근 12개월) | `turnover_rate_12m` | `metrics/퇴사율_12개월.json` |

산출 기준과 값은 이 파일에 옮겨 적지 않습니다(정의서를 바꾸면 어긋나기 때문). 화면의 «지표 사전» 또는 `docs/검증결과.md` 를 봅니다.

## 돌려보기 · 올리기

```
python -m http.server 8001
```

처음 열 때 데이터 엔진(DuckDB-WASM)을 jsdelivr 에서 받습니다. 올릴 때는 이 폴더를 GitHub 저장소로 만들고 Vercel → Import → Application Preset: Other → Deploy. 서버 함수도 API 키도 없습니다.

## 파일

| 파일 | 하는 일 |
|---|---|
| `metrics/*.json` | ★ **정의서** — 여섯 요소, 계산 SQL, 출처, 대안 정의(활용 목적 · 미채택 사유), 포함 · 제외 세부 기준, 구성 항목 SQL. **사람이 정한다** |
| `metrics/index.json` | 화면이 읽을 정의서 파일 이름 목록 (정적 사이트라 폴더 목록을 읽을 수 없어 따로 적는다) |
| `dashboard.json` | 대시보드 배치. `top` 주요 지표 · `trend` 월별 추이 — 지표 id 만 적는다 |
| `app.js` · `index.html` · `style.css` | 화면(대시보드 · 지표 사전 · 데이터 계보 · 이용 안내). 지표 이름도 «무엇을 셀지»도 들어 있지 않다 |
| `calc.js` | SQL 결과를 화면 값으로 바꾸는 규칙(배율 · 데이터 없음 · 분모 0 · 최소 표본 · 전월 대비)과 SQL 에서 계보를 뽑는 규칙. 화면과 테스트가 같이 쓴다 |
| `tests/run_tests.py` · `tests/calc_check.mjs` · `tests/fixtures/` | 검증. 별도 테스트 데이터로 경계값 · 중복 · JOIN · 데이터 없음 · 분모 0 을, 원천 데이터로 SQL 과 독립 계산을 비교한다. 결과는 `docs/검증결과.md` (배포 제외) |
| `docs/검증/개선전_산출결과.json` | 화면 개선 전 산출 결과. 전후 비교 기준 |
| `data/*.parquet` · `schema.json` | 인사 데이터 6개 테이블(강사 CSV를 parquet 으로 바꾼 것)과 테이블 설명 |
| `docs/데이터_사전.md` | 강사가 준 데이터 사전 |
| `erd.html` | 테이블 관계도(Mermaid). 선은 값이 실제로 이어지는 것만 그었다 |
| `tools/check_metrics.py` | 정의서를 파이썬으로 다시 계산해 화면의 숫자와 맞춰 본다 (배포 제외) |
| `tools/build_my_data_db.py` · `tools/my_data_schema.sql` | `data/` 로 SQLite `my_data.db` 를 만든다 (기본 키 · 외래 키 · 검사 포함). DB 파일은 저장소 · 배포에서 뺀다 |
| `tools/duckdb_mcp.py` · `.mcp.json` | Claude Code가 이 폴더의 데이터에 직접 SQL을 돌리는 연결 (읽기 전용) |
| `.claude/skills/my-hr-data/` | 이 데이터를 조회할 때 쓰는 데이터 스킬 (용어 · 키 · 주의) |

`tools/` 의 `telco_*` · `build_telco_db.py` 는 metric-dictionary 에서 같이 따라온 통신사용 파일로, 이 데이터에는 쓰지 않습니다.

## 데이터에서 주의할 것

- `payroll` 은 직원 × 월 × **급여 항목** 한 행이라, 인원은 `COUNT(DISTINCT emp_id)` 로 셉니다.
- 수당급여는 **전월 초과근로분**이 다음 달에 지급됩니다. 상여는 2024-09 · 2025-01 · 2025-10 의 기타급여에 들어 있습니다.
- `dept` 는 지금 소속만 있어 지난 달의 부서별 값은 셀 수 없습니다.
- 입사 처리된 지원자 127명 중 6명(`hired_emp_id`)은 `employees` 에 없습니다. `my_data.db` 의 외래 키 검사에서도 이 6건이 나옵니다.

## 정의서 한 장의 모양

```json
{
  "id": "new_customers",
  "name": "신규 가입 고객 수",
  "purpose": "무엇을 재려는지 한 문장",
  "kind": "base",
  "unit": "명",
  "elements": {
    "numerator": "…", "denominator": "…", "period": "…", "filter": "…", "exclusion": "…",
    "min_sample": { "value": null, "reason": "…" }
  },
  "sql": "SELECT COUNT(*) AS numerator FROM … WHERE … BETWEEN DATE '{month_start}' AND DATE '{month_end}'",
  "sources": ["customers.signup_date"],
  "rejected": [ { "name": "대안 정의", "sql": "…", "use": "활용 목적", "reason": "미채택 사유" } ],
  "handling": [ { "case": "월중 퇴사자", "rule": "SQL 이 실제로 어떻게 처리하는지", "basis": "SQL 확인 | 구분 불가" } ],
  "breakdown": { "title": "급여 구성", "sql": "SELECT … AS item, SUM(…) AS amount …", "order": [], "notes": {}, "unavailable": [] },
  "unanswerable": "이 지표로 답할 수 없는 것"
}
```

- SQL은 `numerator` 열(비율이면 `denominator` 열도)을 돌려줍니다. `{month}` · `{month_start}` · `{month_end}`는 화면의 기준월로 바뀝니다.
- 비율 지표는 `numerator ÷ denominator × 100`으로 계산하고, 분모가 `min_sample` 미만이면 값을 표시하지 않습니다.
- `"kind": "derived"`는 다른 지표를 가져다 씁니다: `"inputs": {"a": "monthly_revenue", "b": "retained_customers"}`, `"formula": "a / b"`.
- 요소가 비어 있으면 지표 사전에 **미정의**로 표시되고, 어느 항목이 비었는지 알려 줍니다.

## 지키는 것

- **읽기만 합니다.** SELECT · WITH로 시작하는 한 문장만 실행합니다. 정의서에 바꾸는 명령이 들어 있으면 그 지표만 «산출 오류»가 됩니다. 이 검사는 실수 방지용이며 보안 기능이 아닙니다.
- 모든 숫자의 SQL은 지표 사전의 «기술 정보 → 산출 SQL»에 있습니다.
- 분자가 NULL(조회할 데이터 없음)이면 0이 아니라 «해당 기간의 데이터가 없습니다.»로 표시합니다. 분모 0, 최소 표본 미만도 따로 표시합니다.
- 계산은 브라우저 안에서만 합니다. 데이터는 밖으로 나가지 않습니다.

## 검증

```
python -X utf8 tests/run_tests.py     # 결과: docs/검증결과.md
python -X utf8 tools/check_metrics.py # 정의서를 파이썬 DuckDB로 다시 계산
```

- 테스트 데이터(`tests/fixtures/`)로 경계값 · 중복 · JOIN · 데이터 없음 · 분모 0 을 확인합니다. 기대값은 사람이 세어 적었습니다.
- 원천 데이터에서 정의서 SQL 결과를 SQL 없이 파이썬 반복문으로 다시 센 값과 12개월 모두 비교합니다.
- 정의서의 `sources`(수동)와 SQL 에서 찾은 컬럼(자동)을 대조합니다.
- `my_data.db`(SQLite)에서 정의서 SQL(방언만 바꿈)을 돌려 같은 값이 나오는 것도 확인했습니다(수동).
