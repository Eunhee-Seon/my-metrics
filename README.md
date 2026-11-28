# 내 지표 사전 — 인사 · 조직 (5주 토요일 과제 1)

강사가 준 **인사 · 조직 합성 데이터**(직원 · 근태 · 급여 · 채용 · 성과, 2024-07 ~ 2025-12)에 5주차 지표 사전 앱을 붙였습니다.
지표마다 **정의서 한 장**이 있고, 카드와 대시보드는 정의서대로만 값을 계산합니다. 실제 회사 · 사람과 관계없는 데이터입니다.

## 지표 (기준월 2025-12)

| 지표 | id | 정의 요지 | 2025-12 |
|---|---|---|---:|
| 월 인원 | `headcount_month_end` | 그 달 말일 재직자 수 | 567명 |
| 직원 한 명당 월 인건비 | `labor_cost_per_employee` | 지급월 급여 합계(세 항목) ÷ 그 달 급여 사번 수 | 4,677,608원 |
| 1인당 초과근로 | `overtime_hours_per_employee` | 월말 재직자의 그 달 초과근로 합 ÷ 월말 재직자 수 | 15.23시간 |
| 퇴사율 (최근 12개월) | `turnover_rate_12m` | 12개월 퇴사자 ÷ 12개 월말 재직자 평균 (2025-01 ~ 05 는 표시 안 함) | 16.03% |

정의서마다 버린 정의와 그 이유, 이 지표로 답할 수 없는 것이 함께 들어 있습니다(카드의 «정의 보기»).

## 돌려보기 · 올리기

```
python -m http.server 8001
```

처음 열 때 데이터 엔진(DuckDB-WASM)을 jsdelivr 에서 받습니다. 올릴 때는 이 폴더를 GitHub 저장소로 만들고 Vercel → Import → Application Preset: Other → Deploy. 서버 함수도 API 키도 없습니다.

## 파일

| 파일 | 하는 일 |
|---|---|
| `metrics/*.json` | ★ **정의서** — 여섯 요소, 계산 SQL, 출처, 버린 정의와 이유. **사람이 정한다** |
| `metrics/index.json` | 카드로 보여 줄 정의서 파일 이름 목록 |
| `dashboard.json` | «대시보드» 탭 배치. `top`(지금 상태): 월 인원 · 인건비 / `trend`(월별 추이): 초과근로 · 퇴사율 |
| `app.js` · `index.html` · `style.css` | 화면. 지표 이름도 «무엇을 셀지»도 들어 있지 않다 |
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
  "rejected": [ { "name": "버린 정의", "sql": "…", "reason": "버린 이유" } ],
  "unanswerable": "이 지표로 답할 수 없는 것"
}
```

- SQL은 `numerator` 열(비율이면 `denominator` 열도)을 돌려줍니다. `{month}` · `{month_start}` · `{month_end}`는 화면의 기준월로 바뀝니다.
- 비율 지표는 `numerator ÷ denominator × 100`으로 계산하고, 분모가 `min_sample` 미만이면 값을 표시하지 않습니다.
- `"kind": "derived"`는 다른 지표를 가져다 씁니다: `"inputs": {"a": "monthly_revenue", "b": "retained_customers"}`, `"formula": "a / b"`.
- 요소가 비어 있으면 카드에 **정의 미완성**이 뜨고, 어느 요소가 비었는지 알려 줍니다.

## 지키는 것

- **읽기만 합니다.** SELECT · WITH로 시작하는 한 문장만 실행합니다. 정의서에 바꾸는 명령이 들어 있으면 그 카드만 «계산 오류»가 됩니다.
- 모든 숫자 옆에 SQL이 있습니다(카드의 «SQL 보기»).
- 계산은 브라우저 안에서만 합니다. 데이터는 밖으로 나가지 않습니다.

## 확인한 것

- 파이썬 DuckDB(`tools/check_metrics.py`)로 네 정의서 모두 «정의서 완성», 12개월 값 계산을 확인했습니다.
- 인건비 정의서의 분자 · 분모를 원본 CSV에서 따로 세어 중복 없이 같은 값임을 확인했습니다.
- `my_data.db`(SQLite)에서 정의서 SQL(방언만 바꿈)을 돌려 같은 값이 나오는 것을 확인했습니다.
