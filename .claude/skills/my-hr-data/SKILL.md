---
name: my-hr-data
description: "이 폴더(my-metrics)의 인사 · 조직 데이터(employees · attendance · payroll · job_openings · applicants · reviews)를 DuckDB로 조회할 때 쓰는 맥락. 직원 · 재직자 정의, 식별자, 인건비 · 초과근로 · 퇴사율 계산, 신입이 자주 하는 실수를 담았다. 인원 · 인건비 · 근태 · 채용 · 퇴사 · 평가 질문, 또는 data/*.parquet 에 SQL을 쓸 때 쓴다."
---

# 인사 데이터 분석 (my-metrics)

중견 IT · 제조 회사(직원 약 570명, 부서 8개)의 인사 시스템 추출본입니다. 수업용 합성 데이터입니다.
기간은 **2024-07-01 ~ 2025-12-31** 이고, 급여는 2024-07 ~ 2025-12 지급분입니다.
원 사전은 `docs/데이터_사전.md`, 테이블 형식은 `schema.json`, 관계도는 `erd.html` 에 있습니다.

## 먼저 지킬 것

- 지표를 세 달라는 질문을 받으면 세기 전에 `metrics/` 정의서를 찾아 읽고 그대로 셉니다. 답의 첫 줄에 따른 정의서 id를 적습니다. 정의서가 없는 지표는 세지 말고, 정해야 할 가정(분모 · 기간 · 제외)을 먼저 묻습니다. (CLAUDE.md 규칙)
- 읽기만 합니다. SELECT · WITH 로 시작하는 한 문장만 씁니다.

---

## SQL 방언: DuckDB

- 데이터는 `data/<테이블>.parquet` 입니다. 이 폴더에서 Claude Code를 켜면 MCP 서버 `edata9-data`(`tools/duckdb_mcp.py`)가 테이블마다 view를 만들어 두어서 테이블 이름으로 바로 조회합니다(결과는 앞 20행까지).
- 파이썬에서 직접 볼 때: `duckdb.sql("SELECT ... FROM 'data/payroll.parquet'")`
- 날짜: `DATE '2025-12-31'`, `strftime(work_date, '%Y-%m')`, `last_day(d)`, `date_trunc('month', d)`, `d - INTERVAL 11 MONTH`
- 조건부 집계: `COUNT(*) FILTER (WHERE ...)`, `SUM(amount) FILTER (WHERE pay_item = '기본급여')`
- `payroll.pay_month` 는 날짜가 아니라 문자 `'YYYY-MM'` 입니다. 비교는 `pay_month = '2025-12'` 처럼 문자로 합니다.
- `days` 는 예약어라 별칭으로 쓰면 오류가 납니다(`ndays` 처럼 바꿉니다).

---

## 엔터티 구분

**«직원»은 `employees` 한 행입니다 (퇴사자 포함, 688명).**
- **재직자**: 기준일에 `hire_date <= 기준일` 이고 `leave_date` 가 비었거나 기준일보다 뒤인 사람.
  ```sql
  WHERE hire_date <= DATE '2025-12-31'
    AND (leave_date IS NULL OR leave_date > DATE '2025-12-31')
  ```
- **퇴사자**: `leave_date` 가 있는 사람(121명, 모두 2024-07 이후 퇴사). `leave_reason` 은 `leave_date` 와 언제나 함께 있거나 함께 비어 있습니다.
- **«그 달 급여를 받은 직원»**은 재직자와 다릅니다. 그 달 중간에 퇴사했거나 입사한 사람도 들어갑니다. 2025-12 기준으로 급여를 받은 사람은 572명, 월말 재직자는 567명이고, 차이는 12월 퇴사자 5명입니다.

**식별자**

| 엔터티 | 테이블 | 식별자 | 비고 |
|---|---|---|---|
| 직원 | `employees` | `emp_id` (예: E10001) | 근태 · 급여 · 평가가 이 키로 이어진다 |
| 채용 공고 | `job_openings` | `opening_id` (예: R5031) | |
| 지원자 | `applicants` | `applicant_id` (예: A200001) | 한 행 = 공고 1건에 대한 지원 1건. 입사하면 `hired_emp_id` 에 사번이 들어간다 |

**관계** (데이터 조회로 확인한 것만)
- `employees` 1 : N `attendance` · `payroll` · `reviews` (`emp_id`, 못 찾는 행 0)
- `job_openings` 1 : N `applicants` (`opening_id`, 못 찾는 행 0)
- `applicants.hired_emp_id` → `employees.emp_id`: 127건 중 **121건만 이어집니다**. 6건(2025-12 마감 공고 입사자)은 employees 에 없습니다. inner join 하면 입사자가 121명으로 줄어듭니다.
- `job_openings.replaced_emp_id` → `employees.emp_id`: 결원 공고 120건 모두 이어집니다(직원 1명당 최대 1건).
- `dept` · `job_family` 는 공고와 직원 테이블에 같은 이름으로 있지만 분류값이지 키가 아닙니다. 이걸로 조인하지 않습니다.

---

## 테이블 한눈에

| 테이블 | 한 행 = | 행 수 | 키 |
|---|---|---:|---|
| `employees` | 직원 1명 (퇴사자 포함) | 688 | `emp_id` |
| `attendance` | 직원 × 근무일(평일). 주말 · 공휴일 행 없음 | 207,454 | `emp_id` + `work_date` |
| `payroll` | 직원 × 지급월 × **급여 항목 1개** (직원 · 월마다 3행) | 30,633 | `pay_month` + `emp_id` + `pay_item` |
| `job_openings` | 채용 공고 1건 | 146 | `opening_id` |
| `applicants` | 공고 1건에 대한 지원 1건 | 3,312 | `applicant_id` |
| `reviews` | 직원 × 평가 연도 (2024 · 2025) | 1,085 | `emp_id` + `review_year` |

**컬럼 메모**
- `attendance.work_type`: 근무 · 연차 · 병가. 연차 · 병가 행은 `regular_hours` 0, `overtime_hours` 0. 초과근로는 0.5시간 단위.
- `payroll.pay_item`: 기본급여 · 수당급여 · 기타급여.
  - 수당급여 = 전월 초과근로 × 통상시급 × 1.5 + 직책수당.
  - 기타급여 = 식대 20만 원 + 명절 상여(2024-09 · 2025-01 · 2025-10) + 전년도 성과급(1월).
- `job_openings.status`: 채용완료 · 진행중 · 취소. 진행중이면 `close_date` 가 비어 있습니다. 취소 공고에도 `close_date` 가 있지만 지원자가 0명이라 «합격 확정일»이 아닙니다.
- `job_openings.opening_type`: 결원(`replaced_emp_id` 있음) · 증원.
- `reviews`: 그해 9/30 이전 입사 + 12/31 재직자만 평가를 받습니다(데이터와 정확히 맞음).

---

## 표준 거르기

**항상 거를 것은 없습니다.** 테스트 · 내부 계정 같은 제외 대상이 없습니다. 지표별 거르기 · 제외는 `metrics/` 정의서를 따릅니다.

---

## 자주 묻는 지표

### 월 1인당 평균 급여 (id 는 labor_cost_per_employee 그대로) — 정의서 있음
- 정의서: `metrics/직원당_월_인건비.json` (id `labor_cost_per_employee`). **계산은 반드시 이 정의서의 `sql` 을 그대로 씁니다.**
- 요지: 그 달(지급월 `pay_month`) 급여 금액 합계(세 항목 전부) ÷ 그 달 급여에 나온 사번 수(`COUNT(DISTINCT emp_id)`). 최소 표본 분모 50명.
- 2025-12: 2,675,591,500원 ÷ 572명 = **4,677,608원**.
- 이 지표로 답할 수 없는 것: 초과근로가 생긴 달 기준의 급여, 상여 · 성과급 · 식대 각각의 금액과 상여 제외 급여(모두 기타급여에 합산), 사회보험료 · 퇴직급여 비용을 포함한 인건비(payroll 에 없음).

### 월 인원 — 정의서 있음
- 정의서: `metrics/월말_재직자_수.json` (id `headcount_month_end`). **계산은 이 정의서의 `sql` 을 그대로 씁니다.**
- 요지: 그 달 말일의 재직자 수(위 «재직자» 정의). 급여 사번 수와는 다릅니다.
- 2025-12: **567명**.

### 1인당 초과근로 — 정의서 있음
- 정의서: `metrics/일인당_초과근로.json` (id `overtime_hours_per_employee`). **계산은 이 정의서의 `sql` 을 그대로 씁니다.**
- 요지: 월말 재직자의 그 달(`work_date`) 초과근로 합계 ÷ 월말 재직자 수. 데이터 사전의 정의(근태 사번 수 분모)와 다릅니다. 제외 없음, 최소 표본 50명.
- 2025-12: 8,635시간 ÷ 567명 = **15.23시간**.

### 퇴사율 (최근 12개월) — 정의서 있음
- 정의서: `metrics/퇴사율_12개월.json` (id `turnover_rate_12m`). **계산은 이 정의서의 `sql` 을 그대로 씁니다.**
- 요지: 기준월 포함 최근 12개월 퇴사자 수 ÷ 그 12개월 각 달 말일 재직자 수의 평균. 계약만료 · 계약직도 셉니다. 최소 표본 50명.
- 12개월 창이 2024-07 전으로 넘어가는 2025-01 ~ 05 는 값을 내지 않습니다.
- 2025-12: 90명 ÷ 561.33명 = **16.03%**.
- 이 정의서에 없는 퇴사율(당월 · 자발적 퇴사만 · 정규직만)을 물으면 세기 전에 묻습니다.

---

## 자주 쓰는 쿼리

### 월 인원 (급여 기준) — 행 수가 아니라 사번 수
```sql
SELECT pay_month, COUNT(DISTINCT emp_id) AS headcount
FROM payroll
GROUP BY pay_month
ORDER BY pay_month;
```

### 기준일 재직자 수 (부서별, 지금 소속 기준)
```sql
SELECT dept, COUNT(*) AS active
FROM employees
WHERE hire_date <= DATE '2025-12-31'
  AND (leave_date IS NULL OR leave_date > DATE '2025-12-31')
GROUP BY dept
ORDER BY active DESC;
```

### 초과근로와 그 수당이 실제로 지급된 달을 나란히 보기
```sql
WITH ot AS (
  SELECT strftime(work_date, '%Y-%m') AS work_month, SUM(overtime_hours) AS ot_hours
  FROM attendance GROUP BY 1
), pay AS (
  SELECT pay_month, SUM(amount) AS allowance
  FROM payroll WHERE pay_item = '수당급여' GROUP BY 1
)
SELECT ot.work_month, ot.ot_hours,
       strftime(strptime(ot.work_month || '-01', '%Y-%m-%d') + INTERVAL 1 MONTH, '%Y-%m') AS paid_in,
       pay.allowance
FROM ot
LEFT JOIN pay
  ON pay.pay_month = strftime(strptime(ot.work_month || '-01', '%Y-%m-%d') + INTERVAL 1 MONTH, '%Y-%m')
ORDER BY ot.work_month;
```

### 월별 퇴사자 수 (사유별)
```sql
SELECT strftime(leave_date, '%Y-%m') AS month, leave_reason, COUNT(*) AS leavers
FROM employees
WHERE leave_date IS NOT NULL
GROUP BY ALL
ORDER BY ALL;
```

### 채용 기간 (채용완료 공고)
```sql
SELECT dept, COUNT(*) AS filled, MEDIAN(close_date - open_date) AS median_days
FROM job_openings
WHERE status = '채용완료'
GROUP BY dept
ORDER BY median_days DESC;
```

---

## 신입이 자주 하는 실수

- **`payroll` 행 수로 인원을 센다.** 직원 한 명에 급여 항목이 세 행(기본 · 수당 · 기타)이라 인원이 세 배가 됩니다. 2025-12 는 행 1,716 / 사번 572 입니다. → 인원은 언제나 `COUNT(DISTINCT emp_id)` 로 셉니다.
- **12월 수당급여를 12월 초과근로로 읽는다.** 시간외수당은 **한 달 뒤에** 지급됩니다. 12월 `pay_month` 의 수당급여는 11월 초과근로분입니다. 2024-07 수당급여의 근거인 2024-06 근태는 데이터에 없습니다. → 초과근로와 수당을 비교할 때는 위 «나란히 보기» 쿼리처럼 한 달을 밀어서 맞춥니다.
- **부서를 과거에도 그대로 쓴다.** `employees.dept` 는 **지금(또는 퇴사 시점) 소속 하나뿐**입니다. 부서 이동 이력이 없어서 지난달 숫자도 지금 부서로 묶입니다. → 부서별 추이를 보여 줄 때는 «현재 소속 기준»이라고 밝힙니다. 직급 · 직책도 마찬가지로 현재 값만 있습니다.
- **기타급여 금액을 식대로 본다.** 상여 · 성과급 달(2024-09 · 2025-01 · 2025-10)에는 상여가 식대와 합쳐진 한 행이라 둘을 나눌 수 없습니다. 그래서 그 달의 인건비 총액이 크게 튑니다(2025-01 은 평소의 약 2배).
- **지원자를 직원에 inner join 한다.** 입사자 6명이 employees 에 없어 127명이 121명으로 줄어듭니다. → 입사자 수는 `applicants.last_stage = '입사'` 로 셉니다.
- **근태 사번 수와 급여 사번 수를 같은 «인원»으로 본다.** 휴일(1일 · 주말)에 퇴사한 사람, 일요일에 입사한 사람, 근태가 빠진 사람(E10592 · E10606의 입사 달) 때문에 몇 달은 급여 쪽이 1 ~ 4명 많습니다.

---

## 데이터 최신성

정기 갱신은 없습니다. 2025-12 까지의 고정 추출본입니다. 2026-01 까지 늘어난 파일은 `../domain-data/다음달/` 에 따로 있습니다(employees · attendance · payroll). 이 폴더의 `data/` 에는 들어 있지 않습니다.

```sql
SELECT MAX(work_date) FROM attendance;   -- 2025-12-31
SELECT MAX(pay_month) FROM payroll;      -- 2025-12
```
