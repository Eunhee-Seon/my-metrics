# -*- coding: utf-8 -*-
"""지표 산출 검증. 결과를 docs/검증결과.md 에 기록한다.

    python -X utf8 tests/run_tests.py

A. 테스트 데이터(tests/fixtures) — 경계값 · 중복 · 결합 · 데이터 없음 · 분모 0. 기대값은 사람이 세어 아래 CASES 에 적었다.
B. 원천 데이터(data/*.parquet) — 정의서 SQL 결과를 SQL 없이 파이썬 반복문으로 다시 센 값과 12개월 모두 비교한다.
C. 원천 데이터 품질 — 키 중복, 결합 누락, 필수값, 기간, 참조 관계.
D. 화면 계산 규칙(calc.js) · 계보(sources 대조) · 구성(index.json · dashboard.json) — node 로 실행.
E. 개선 전후 산출 결과 비교 — docs/검증/개선전_산출결과.json 과 tools/check_metrics.py 결과.
F. 급여 구성(항목 합계 · 항목별 1인당 평균 · 구성비), 12개월 대안 정의의 평균 방식, 비교 차이의 반올림, 표시 기준.

원천 데이터는 읽기만 한다. 실행하지 않은 검사는 기록하지 않는다.
"""
import calendar
import datetime as dt
import glob
import json
import os
import re
import subprocess
import sys

import duckdb

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIX = os.path.join(ROOT, "tests", "fixtures")
sys.path.insert(0, os.path.join(ROOT, "tools"))
from check_metrics import fill, read_only  # noqa: E402  (화면과 같은 SQL 준비 규칙)

MONTHS = [f"2025-{m:02d}" for m in range(1, 13)]
P = lambda *a: os.path.join(ROOT, *a)
load = lambda p: json.load(open(p, encoding="utf-8"))

schema = load(P("schema.json"))
dash = load(P("dashboard.json"))
index = load(P("metrics", "index.json"))
metrics = [load(P("metrics", n)) for n in index]
by_id = {m["id"]: m for m in metrics}
rows = []  # 검증 결과 한 줄씩


def record(sec, metric, purpose, data, expected, actual, status, note=""):
    rows.append(dict(sec=sec, metric=metric, purpose=purpose, data=data, expected=expected, actual=actual, status=status, note=note))


def f(v, d=4):
    if v is None:
        return "NULL"
    if isinstance(v, float):
        return f"{v:,.{d}f}".rstrip("0").rstrip(".") if v != int(v) else f"{int(v):,}"
    return f"{v:,}" if isinstance(v, int) else str(v)


def run(con, sql, month):
    safe = read_only(fill(sql, month))
    cur = con.execute(safe)
    cols = [d[0].lower() for d in cur.description]
    r = cur.fetchone()
    num = r[cols.index("numerator")]
    den = r[cols.index("denominator")] if "denominator" in cols else None
    return (None if num is None else float(num)), (None if den is None else float(den))


# ── A. 테스트 데이터 ─────────────────────────────────────
def fixture_con(empty_employees=False):
    con = duckdb.connect()
    types = {
        "employees": "{'emp_id':'VARCHAR','hire_date':'DATE','leave_date':'DATE','position':'VARCHAR'}",
        "attendance": "{'emp_id':'VARCHAR','work_date':'DATE','work_type':'VARCHAR','regular_hours':'DOUBLE','overtime_hours':'DOUBLE'}",
        "payroll": "{'pay_month':'VARCHAR','emp_id':'VARCHAR','pay_item':'VARCHAR','amount':'BIGINT'}",
    }
    for t, cols in types.items():
        p = os.path.join(FIX, f"{t}.csv").replace("\\", "/")
        where = " WHERE FALSE" if (empty_employees and t == "employees") else ""
        con.execute(f"CREATE VIEW {t} AS SELECT * FROM read_csv('{p}', header=true, columns={cols}){where}")
    return con


NO_SAMPLE = {"elements": {"min_sample": None}}  # 최소 표본 50 을 끄고 산식만 확인할 때
OT, HC, LC, TO = "overtime_hours_per_employee", "headcount_month_end", "labor_cost_per_employee", "turnover_rate_12m"
# (번호, 지표, 기준월, 빈 employees?, 기대 분자, 기대 분모, 기대 상태, 기대 값, 덮어쓸 설정, 목적, 입력 설명)
CASES = [
    ("A1", HC, "2025-12", False, 3, None, "ok", 3, None, "경계값 — 말일 입사 포함, 말일 퇴사 제외",
     "E1 재직 · E2 12-31 입사 · E3 2026-01-01 입사 · E4 12-31 퇴사 · E5 2026-01-01 퇴사 → E1 · E2 · E5"),
    ("A2", HC, "2025-05", False, 4, None, "ok", 4, None, "조회 기간 — 그 달 말일 기준",
     "05-31 재직: E1 · E4 · E5 · E6(06-15 퇴사)"),
    ("A3", OT, "2025-12", False, 4, 3, "hidden", None, None, "조회 기간 · 경계값 · JOIN · 최소 표본",
     "E1 11-30(2h) · 12-01(1h) · 12-31(3h) · 01-01(5h), E4(12-31 퇴사) 4h, E5 연차 0h, E9(직원 명단에 없음) 7h → 분자 1+3+0=4, 분모 3명 < 50"),
    ("A3b", OT, "2025-12", False, 4, 3, "ok", 4 / 3, NO_SAMPLE, "산식 — 최소 표본을 끄고 4 ÷ 3", "A3 과 같음"),
    ("A4", OT, "2025-10", False, None, 3, "nodata", None, NO_SAMPLE, "데이터 없음과 실제 0 구분",
     "10월 근태 0행, 10-31 재직 3명 → SUM 은 NULL. 개선 전 화면은 null ÷ 3 = 0 으로 «0.00시간» 표시"),
    ("A5", OT, "2025-11", False, 2, 3, "ok", 2 / 3, NO_SAMPLE, "조회 기간 — 11-30 은 11월에 포함", "E1 11-30 2h, 11-30 재직 3명"),
    ("A6", LC, "2025-12", False, 700, 2, "ok", 350, NO_SAMPLE, "중복 — 한 사람의 급여 여러 행",
     "12월 급여 5행(E1 3행 100+200+300, E4 2행 50+50). 행 수 5가 아니라 사번 2명으로 나눠야 함"),
    ("A7", LC, "2025-11", False, 999, 1, "ok", 999, NO_SAMPLE, "조회 기간 — 다른 달 급여 제외", "11월 행은 E1 999원 하나"),
    ("A8", LC, "2025-10", False, None, 0, "zero_den", None, NO_SAMPLE, "분모 0", "10월 급여 0행 → 분자 NULL, 분모 0"),
    ("A9", TO, "2025-12", False, 2, 41 / 12, "ok", 2 / (41 / 12) * 100, NO_SAMPLE, "12개월 창 · 경계값",
     "2025 퇴사 E4(12-31) · E6(06-15), E7(2024-12-31)은 창 밖. 월말 재직 1~5월 4명 · 6~11월 3명 · 12월 3명 → 평균 41/12"),
    ("A10", TO, "2025-06", False, 2, 52 / 12, "ok", 2 / (52 / 12) * 100, NO_SAMPLE, "12개월 창 — 2024-07 ~ 2025-06",
     "창 안 퇴사 E7 · E6. 월말 재직 2024-07~11 5명 · 12월 4명 · 2025-01~05 4명 · 06월 3명 → 52/12"),
    ("A11", TO, "2025-05", False, None, None, "nodata", None, NO_SAMPLE, "12개월이 데이터 시작(2024-07) 전으로 넘어가는 달", "창 2024-06 ~ 2025-05"),
    ("A12", HC, "2025-12", True, 0, None, "ok", 0, None, "실제 0 — 데이터는 있고 대상이 0명", "employees 0행"),
    ("A13", OT, "2025-12", True, None, 0, "zero_den", None, NO_SAMPLE, "분모 0 — 재직자 0명", "employees 0행, 근태는 있음"),
    ("A14", TO, "2025-12", True, 0, 0, "zero_den", None, NO_SAMPLE, "분모 0 — 12개월 평균 재직 0명", "employees 0행"),
]
REJ_CASES = [  # 버린 정의 SQL 로 같은 데이터를 세면 무엇이 달라지는지 (분자 · 분모만 비교)
    ("A15", OT, "분모를 해당 월 근태에 나온 사번 수로 (데이터 사전의 정의)", "2025-12", 15, 4, "JOIN 없이 세면 명단에 없는 사번 · 월중 퇴사자가 들어감",
     "근태 전원 1+3+4+0+7=15h, 사번 E1 · E4 · E5 · E9"),
]


def section_a():
    cons = {False: fixture_con(False), True: fixture_con(True)}
    evals = []
    for (no, mid, mo, empty, en, ed, state, val, ov, purpose, data) in CASES:
        num, den = run(cons[empty], by_id[mid]["sql"], mo)
        sql_ok = num == (None if en is None else float(en)) and (den == ed or (den is not None and ed is not None and abs(den - ed) < 1e-9))
        record("A", mid, purpose, f"{mo} · {data}", f"분자 {f(en)} · 분모 {f(ed)} → {state} {f(val)}",
               f"분자 {f(num)} · 분모 {f(den)}", "통과" if sql_ok else "실패", "" if sql_ok else "SQL 결과가 기대와 다름")
        evals.append(dict(id=no, metric=mid, override=ov, num=num, den=den, state=state, value=val, row=len(rows) - 1))
    for (no, mid, rname, mo, en, ed, purpose, data) in REJ_CASES:
        r = next(x for x in by_id[mid]["rejected"] if x["name"] == rname)
        num, den = run(cons[False], r["sql"], mo)
        ok = (num, den) == (float(en), float(ed))
        record("A", f"{mid} (버린 정의: {rname})", purpose, f"{mo} · {data}", f"분자 {en} · 분모 {ed}", f"분자 {f(num)} · 분모 {f(den)}", "통과" if ok else "실패")
    return evals


# ── B. 원천 데이터를 SQL 없이 다시 세기 ──────────────────────
def section_b(con):
    emp = con.execute("SELECT emp_id, hire_date, leave_date FROM employees").fetchall()
    pay = con.execute("SELECT pay_month, emp_id, amount FROM payroll").fetchall()
    att = con.execute("SELECT emp_id, work_date, overtime_hours FROM attendance").fetchall()

    def last_day(y, m):
        return dt.date(y, m, calendar.monthrange(y, m)[1])

    def shift(y, m, k):  # k 달 전
        t = y * 12 + (m - 1) - k
        return t // 12, t % 12 + 1

    def active(d):
        return {e for e, h, l in emp if h <= d and (l is None or l > d)}

    def expect(mid, mo):
        y, m = map(int, mo.split("-"))
        start, end = dt.date(y, m, 1), last_day(y, m)
        if mid == HC:
            return float(len(active(end))), None
        if mid == LC:
            rs = [(e, a) for pm, e, a in pay if pm == mo]
            return (float(sum(a for _, a in rs)) if rs else None), float(len({e for e, _ in rs}))
        if mid == OT:
            act = active(end)
            hrs = [o for e, d, o in att if start <= d <= end and e in act]
            return (float(sum(hrs)) if hrs else None), float(len(act))
        if mid == TO:
            wy, wm = shift(y, m, 11)
            ws = dt.date(wy, wm, 1)
            if ws < dt.date(2024, 7, 1):
                return None, None
            leavers = sum(1 for _, _, l in emp if l is not None and ws <= l <= end)
            counts = [len(active(last_day(*shift(y, m, k)))) for k in range(12)]
            return float(leavers), sum(counts) / 12
        raise KeyError(mid)

    for m in metrics:
        bad = []
        for mo in MONTHS:
            got = run(con, m["sql"], mo)
            exp = expect(m["id"], mo)
            same = all((a is None and b is None) or (a is not None and b is not None and abs(a - b) < 1e-9) for a, b in zip(got, exp))
            if not same:
                bad.append(f"{mo}: SQL {got} / 독립 {exp}")
        g, e = run(con, m["sql"], "2025-12"), expect(m["id"], "2025-12")
        record("B", m["id"], "정의서 SQL 과 독립 계산(파이썬 반복문) 비교 — 2025-01 ~ 12",
               "data/*.parquet 원천 행", f"12개월 일치 · 2025-12 분자 {f(e[0])} · 분모 {f(e[1])}",
               f"{12 - len(bad)}/12 일치 · 2025-12 분자 {f(g[0])} · 분모 {f(g[1])}", "통과" if not bad else "실패", "; ".join(bad))


# ── C. 원천 데이터 품질 ───────────────────────────────────
def section_c(con):
    q = lambda s: con.execute(s).fetchone()[0]
    checks = [
        ("중복", "employees", "직원 키 중복 — 재직자 수가 부풀지 않는지", "SELECT COUNT(*) - COUNT(DISTINCT emp_id) FROM employees", 0),
        ("중복", "attendance", "근태 키(사번 · 날짜) 중복 — 초과근로가 두 번 더해지지 않는지", "SELECT COUNT(*) - COUNT(DISTINCT (emp_id, work_date)) FROM attendance", 0),
        ("중복", "payroll", "급여 키(월 · 사번 · 항목) 중복", "SELECT COUNT(*) - COUNT(DISTINCT (pay_month, emp_id, pay_item)) FROM payroll", 0),
        ("JOIN", "attendance ⋈ employees", "결합 후 행 수 증가 — 초과근로 JOIN 전후 행 수 차이", "SELECT (SELECT COUNT(*) FROM attendance a JOIN employees e ON e.emp_id = a.emp_id) - (SELECT COUNT(*) FROM attendance)", 0),
        ("누락", "employees", "필수값 NULL — emp_id · hire_date", "SELECT COUNT(*) FILTER (WHERE emp_id IS NULL OR hire_date IS NULL) FROM employees", 0),
        ("누락", "attendance", "필수값 NULL — emp_id · work_date · overtime_hours", "SELECT COUNT(*) FILTER (WHERE emp_id IS NULL OR work_date IS NULL OR overtime_hours IS NULL) FROM attendance", 0),
        ("누락", "payroll", "필수값 NULL — pay_month · emp_id · amount", "SELECT COUNT(*) FILTER (WHERE pay_month IS NULL OR emp_id IS NULL OR amount IS NULL) FROM payroll", 0),
        ("누락", "employees", "퇴사일이 입사일보다 앞선 행", "SELECT COUNT(*) FROM employees WHERE leave_date < hire_date", 0),
        ("기간", "attendance", "근무일이 데이터 기간(2024-07-01 ~ 2025-12-31) 밖인 행", "SELECT COUNT(*) FROM attendance WHERE work_date NOT BETWEEN DATE '2024-07-01' AND DATE '2025-12-31'", 0),
        ("기간", "payroll", "pay_month 형식이 YYYY-MM 이 아닌 행 — 문자열 비교로 월을 거르므로", "SELECT COUNT(*) FROM payroll WHERE NOT regexp_matches(pay_month, '^[0-9]{4}-[0-9]{2}$')", 0),
        ("데이터 없음", "attendance · payroll", "2025년에 근태 또는 급여 행이 없는 달 수 — 있으면 그 달은 «데이터 없음»", "SELECT 12 - (SELECT COUNT(DISTINCT strftime(work_date, '%Y-%m')) FROM attendance WHERE work_date >= DATE '2025-01-01') + 12 - (SELECT COUNT(DISTINCT pay_month) FROM payroll WHERE pay_month >= '2025-01')", 0),
        ("참조", "attendance → employees", "직원 명단에 없는 사번의 근태 — 초과근로 JOIN 에서 빠짐", "SELECT COUNT(*) FROM attendance a WHERE NOT EXISTS (SELECT 1 FROM employees e WHERE e.emp_id = a.emp_id)", 0),
        ("참조", "payroll → employees", "직원 명단에 없는 사번의 급여", "SELECT COUNT(*) FROM payroll p WHERE NOT EXISTS (SELECT 1 FROM employees e WHERE e.emp_id = p.emp_id)", 0),
        ("참조", "applicants → employees", "입사 처리됐는데 직원 명단에 없는 지원자 (hired_emp_id)", "SELECT COUNT(*) FROM applicants a WHERE hired_emp_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM employees e WHERE e.emp_id = a.hired_emp_id)", 0),
    ]
    for kind, table, purpose, sql, exp in checks:
        got = q(sql)
        note = ""
        status = "통과" if got == exp else "주의"
        if table.startswith("applicants") and got:
            note = "알려진 원천 데이터 문제(E10669 등 6건). applicants 를 쓰는 지표가 없어 현재 지표 값에는 영향 없음. 데이터는 고치지 않음"
        record("C", table, f"[{kind}] {purpose}", "data/*.parquet", f"{exp}건", f"{got}건", status, note)
    boundary = q("SELECT COUNT(*) FROM employees WHERE leave_date = last_day(leave_date) AND leave_date BETWEEN DATE '2025-01-01' AND DATE '2025-12-31'")
    record("C", "employees", "[경계] 2025년 중 말일에 퇴사한 직원 수 — `leave_date > 말일` 규칙의 영향을 받는 사람", "data/*.parquet",
           "정해진 기대값 없음 (사실 확인)", f"{boundary}명", "확인",
           "이 사람들은 퇴사한 달 말일 재직자에서 빠진다. 규칙은 데이터 사전의 재직자 정의를 따른 것")


# ── D. calc.js · 계보 · 구성 (node) ─────────────────────────
def section_d(evals, comps=()):
    # 최소 표본을 끈 경우는 «변형 정의서»(id@번호)를 만들어 evaluate 에만 쓴다. 구성 · 미정의 검사에는 넣지 않는다
    cases, variants = [], []
    for ev in evals:
        mid = ev["metric"]
        if ev["override"]:
            m2 = json.loads(json.dumps(by_id[mid]))
            m2["elements"].update(ev["override"]["elements"])
            m2["id"] = mid = f"{mid}@{ev['id']}"
            variants.append(m2)
        cases.append(dict(id=ev["id"], metric=mid, num=ev["num"], den=ev["den"], state=ev["state"], value=ev["value"]))
    payload = dict(metrics=metrics + variants, dash=dash, schema=schema, cases=cases,
                   compositions=[{k: v for k, v in c.items() if not k.startswith("_")} for c in comps])
    comp_meta = {c["id"]: c for c in comps}
    out = subprocess.run(["node", P("tests", "calc_check.mjs")], input=json.dumps(payload),
                         capture_output=True, text=True, encoding="utf-8", check=True)
    res = json.loads(out.stdout)
    vids = {v["id"] for v in variants}
    row_of = {ev["id"]: ev["row"] for ev in evals}
    comp_results = []
    for r in res:
        if r["kind"] == "evaluate":  # A 의 같은 줄에 화면 규칙(calc.js) 결과를 덧붙인다
            row, a = rows[row_of[r["id"]]], r["actual"]
            row["actual"] += f" → {a['state']} {f(a['value'])}"
            if not r["pass"]:
                row["status"], row["note"] = "실패", (row["note"] + " 화면 규칙 결과가 기대와 다름").strip()
        elif r["kind"] == "composition":
            a, meta = r["actual"], comp_meta[r["id"]]
            if r["id"].startswith("F-fixture"):
                avgs = " / ".join(f(i["avg"]) for i in a["items"])
                shares = " / ".join(format(i["share"], ".1f") for i in a["items"])
                record("F", LC, "급여 구성 — 항목 합계 = 총액, 항목별 1인당 평균(같은 분모) 합 = 1인당 평균, 구성비 (calc.js)", meta["_desc"], meta["_exp"],
                       f"총액 {f(a['total'])} · 1인당 {f(a['avg'])} · 항목별 1인당 {avgs} · 구성비 {shares}%", "통과" if r["pass"] else "실패")
            else:
                comp_results.append((r["id"][7:], r["pass"], a))
        elif r["kind"] == "unit":
            record("D", "calc.js", f"계산 규칙 — {r['id']}", "고정 입력", json.dumps(r["expected"], ensure_ascii=False), json.dumps(r["actual"], ensure_ascii=False), "통과" if r["pass"] else "실패")
        elif r["kind"] == "lineage" and r["id"] not in vids:
            a = r["actual"]
            note = ""
            if not r["pass"]:
                note = (f"SQL 에서 찾지 못함: {', '.join(a['onlyInDefinition'])}. " if a["onlyInDefinition"] else "") + \
                       (f"sources 에 없음: {', '.join(a['onlyInSql'])}. " if a["onlyInSql"] else "") + "정의서는 고치지 않음 — 수정 여부는 정의서 작성자가 정함"
            record("D", r["id"], "계보 — 정의서 sources(수동)와 SQL 에서 찾은 컬럼(자동) 대조", "metrics/*.json",
                   "차이 없음", f"SQL 컬럼 {len(a['columns'])}개 · 차이 {len(a['onlyInSql']) + len(a['onlyInDefinition'])}개", "통과" if r["pass"] else "불일치", note)
        elif r["kind"] == "config":
            record("D", "구성", "dashboard.json 의 id 가 정의서에 있는지 · id 중복", "dashboard.json · metrics/index.json", "문제 없음",
                   "; ".join(r["actual"]) or "문제 없음", "통과" if r["pass"] else "실패")
        elif r["kind"] == "problems" and r["id"] not in vids:
            record("D", r["id"], "정의서 미정의 항목 (지표명 · 정의 · 여섯 요소 · SQL · 출처 · 버린 정의)", f"metrics/ 정의서", "0건",
                   f"{len(r['actual'])}건" + (f" ({'; '.join(r['actual'])})" if r["actual"] else ""), "통과" if r["pass"] else "실패")
    if comp_results:
        bad = [mo for mo, ok, _ in comp_results if not ok]
        gaps = {mo: a["gap"] for mo, _, a in comp_results}
        dec = next(a for mo, _, a in comp_results if mo == "2025-12")
        record("F", LC, "급여 구성 — 항목 합계 = 분자, 항목별 1인당 평균의 합 = 1인당 평균, 구성비 (calc.js, 12개월)", "data/payroll 2025-01 ~ 12",
               "12개월 일치 (기대값: 파이썬 독립 계산)",
               f"{12 - len(bad)}/12 일치 · 2025-12 항목별 1인당 " + " / ".join(f"{i['item']} {i['avg']:,.0f}" for i in dec["items"]) + f" = {dec['avg']:,.0f}",
               "통과" if not bad else "실패", ", ".join(bad))
        record("F", LC, "급여 구성 — 항목별 1인당 평균을 원 단위로 반올림해 더한 값과 반올림한 1인당 평균의 차이", "data/payroll 2025-01 ~ 12",
               "정해진 기대값 없음 (반올림 차이 확인)", "월별 " + ", ".join(f"{mo[5:]}월 {g:+.0f}" for mo, g in gaps.items() if g) + (" · 그 외 0원" if any(not g for g in gaps.values()) else ""),
               "확인", "화면에 «표시값 기준 합계는 반올림으로 n원 차이»로 표시")
    files = sorted(os.path.basename(x) for x in glob.glob(P("metrics", "*.json")) if not x.endswith("index.json"))
    missing = [x for x in files if x not in index]
    record("D", "구성", "metrics/ 의 정의서 파일이 모두 index.json 에 등록되었는지", "metrics/", "누락 0", f"누락 {len(missing)} {missing or ''}", "통과" if not missing else "실패")


# ── F. 급여 구성 · 산출 기준별 비교 · 표시 기준 ───────────────
def half_up(v, d):  # 화면(toLocaleString)과 같은 반올림 — 0.5 는 0 에서 먼 쪽으로
    import decimal
    q = decimal.Decimal(1).scaleb(-d)
    return float(decimal.Decimal(repr(v)).quantize(q, rounding=decimal.ROUND_HALF_UP))


def section_f(con):
    """급여 구성 검사 입력을 만들고(검사 자체는 node 의 calc.js 가 D 단계에서 실행), 나머지 F 검사를 기록한다."""
    lc = by_id[LC]
    b = lc["breakdown"]
    order = b["order"]
    comps = []

    # (1) 테스트 데이터 — 기대값은 사람이 셈: 기본 100+50, 수당 200, 기타 300+50, 2명
    fx = fixture_con(False)
    rows = [dict(item=r[0], amount=float(r[1])) for r in fx.execute(fill(b["sql"], "2025-12")).fetchall()]
    exp_items = [("기본급여", 150), ("수당급여", 200), ("기타급여", 350)]
    comps.append(dict(id="F-fixture-2025-12", rows=rows, num=700.0, den=2.0, order=order, decimals=0,
                      expect=dict(total=700, avg=350, items=[dict(item=i, amount=a, avg=a / 2, share=a / 700 * 100) for i, a in exp_items]),
                      _desc="tests/fixtures 2025-12 · E1 100/200/300 · E4 기본 50 · 기타 50",
                      _exp="총액 700 · 1인당 350 · 항목별 1인당 75 / 100 / 175 · 구성비 21.4 / 28.6 / 50.0%"))

    # (2) 원천 데이터 12개월 — 기대값은 파이썬 반복문으로 따로 셈
    pay = con.execute("SELECT pay_month, emp_id, pay_item, amount FROM payroll").fetchall()
    bad_sql, bad_set = [], []
    for mo in MONTHS:
        mine = [r for r in pay if r[0] == mo]
        den = len({r[1] for r in mine})
        sums = {}
        for _, _, it, a in mine:
            sums[it] = sums.get(it, 0) + a
        total = sum(sums.values())
        rows = [dict(item=r[0], amount=float(r[1])) for r in con.execute(fill(b["sql"], mo)).fetchall()]
        if {r["item"]: r["amount"] for r in rows} != {k: float(v) for k, v in sums.items()}:
            bad_sql.append(mo)
        num_sql, den_sql = run(con, lc["sql"], mo)
        if {r[1] for r in mine} != {r[1] for r in mine if r[1] is not None} or den_sql != den:
            bad_set.append(mo)
        items = [dict(item=i, amount=float(sums[i]), avg=sums[i] / den, share=sums[i] / total * 100) for i in order if i in sums]
        comps.append(dict(id=f"F-real-{mo}", rows=rows, num=num_sql, den=den_sql, order=order, decimals=0,
                          expect=dict(total=float(total), avg=total / den, items=items), _desc=f"data/payroll {mo}", _exp=""))
    record("F", LC, "급여 구성 SQL(breakdown) 항목별 합계 = 원천 행을 파이썬으로 항목별 합산한 값", "data/payroll 2025-01 ~ 12",
           "12개월 일치", f"{12 - len(bad_sql)}/12 일치", "통과" if not bad_sql else "실패", ", ".join(bad_sql))
    record("F", LC, "분자 · 분모 집계 대상 일치 — 분자에 합산된 행의 사번 집합 = 분모로 센 사번 (사번 NULL 없음)", "data/payroll 2025-01 ~ 12",
           "12개월 일치", f"{12 - len(bad_set)}/12 일치", "통과" if not bad_set else "실패", ", ".join(bad_set))

    # (3) 최근 12개월 대안 정의 — SQL 이 가중평균인지 단순평균인지
    alt = next(r for r in lc["rejected"] if "12개월" in r["name"])
    num_a, den_a = run(con, alt["sql"], "2025-12")
    months_2025 = [[r for r in pay if r[0] == mo] for mo in MONTHS]
    tot = sum(a for m_ in months_2025 for *_, a in m_)
    pm = sum(len({r[1] for r in m_}) for m_ in months_2025)
    simple = sum(sum(r[3] for r in m_) / len({r[1] for r in m_}) for m_ in months_2025) / 12
    weighted = tot / pm
    is_w = abs(num_a / den_a - weighted) < 1e-6
    record("F", f"{LC} (대안: {alt['name']})", "12개월 평균의 계산 방식 — 가중평균(총액 ÷ 연인원)인지 단순평균(월별 1인당 평균의 평균)인지",
           "data/payroll 2025-01 ~ 12 (기준월 2025-12)", f"가중평균 {weighted:,.2f} · 단순평균 {simple:,.2f} (독립 계산)",
           f"SQL {num_a / den_a:,.2f} = {'가중평균' if is_w else '가중평균 아님'} (분모 {den_a:,.0f} = 연인원)", "통과" if is_w else "실패",
           "정의서 «활용 목적»에 가중평균으로 기재함")

    # (4) 산출 기준별 비교의 «채택 기준 대비 차이» 반올림 — 반올림 전 차이를 반올림한 값과, 반올림한 값끼리의 차이
    out = subprocess.run([sys.executable, "-X", "utf8", P("tools", "check_metrics.py"), "--json"], capture_output=True, text=True, encoding="utf-8", check=True)
    cm = json.loads(out.stdout)
    for m in metrics:
        d = m.get("decimals")
        if d is None:
            d = 1 if any(x.get("den") is not None for x in cm[m["id"]]["months"].values()) else 0
        worst, n = 0.0, 0
        for mo in MONTHS:
            c = cm[m["id"]]["months"][mo]
            mine = c["value"] if not c.get("hidden") else None
            for v in (c.get("rejected") or {}).values():
                if v is None or mine is None:
                    continue
                n += 1
                worst = max(worst, abs(half_up(v - mine, d) - (half_up(v, d) - half_up(mine, d))))
        unit_ = 10 ** -d
        record("F", m["id"], f"산출 기준별 비교 — 차이를 반올림 전 값으로 계산(소수 {d}자리 표시). 표시된 두 값의 차와의 최대 차이", "tools/check_metrics.py 12개월 × 대안 정의",
               f"최대 {unit_:g} 이하 (반올림 1단위)", f"{n}개 비교 · 최대 {worst:g}", "통과" if worst <= unit_ + 1e-9 else "실패",
               "표시값끼리 빼면 끝자리 1이 다를 수 있음. 화면은 반올림 전 차이를 표시")

    # (5) 표시 기준(최소 표본)
    hidden = sum(1 for m in metrics for c in cm[m["id"]]["months"].values() if c.get("hidden"))
    record("F", "전체", "표시 기준(최소 표본 50) — 2025년 전사 기준에서 가려진 월 수", "tools/check_metrics.py", "정해진 기대값 없음 (사실 확인)",
           f"{hidden}개월", "확인", "가려진 달이 있어도 분자 · 분모와 대안 정의 값은 화면에 표시되어 값 = 분자 ÷ 분모로 역산된다. 정보 보호 목적이라면 추가 조치가 필요함")
    return comps


# ── E. 개선 전후 비교 ─────────────────────────────────────
def section_e():
    before = load(P("docs", "검증", "개선전_산출결과.json"))
    out = subprocess.run([sys.executable, "-X", "utf8", P("tools", "check_metrics.py"), "--json"], capture_output=True, text=True, encoding="utf-8", check=True)
    after = json.loads(out.stdout)
    for mid in before:
        diffs = []
        for mo in MONTHS:
            b, a = before[mid]["months"][mo], after[mid]["months"][mo]
            for k in ("num", "den", "value"):
                if b.get(k) != a.get(k):
                    diffs.append(f"{mo} {k}: {b.get(k)} → {a.get(k)}")
            # 대안 정의는 이름 문구가 바뀔 수 있어(«그 달» → «해당 월») 순서대로 값만 비교한다
            if list((b.get("rejected") or {}).values()) != list((a.get("rejected") or {}).values()):
                diffs.append(f"{mo} 대안 정의 값 변경")
        v = after[mid]["months"]["2025-12"]["value"]
        record("E", mid, "개선 전후 산출 결과 비교 — 12개월 분자 · 분모 · 값 · 버린 정의 값", "tools/check_metrics.py 출력",
               "모두 같음 (산출 기준을 바꾸지 않았으므로)", f"차이 {len(diffs)}건 · 2025-12 값 {f(v)}", "통과" if not diffs else "실패", "; ".join(diffs[:5]))


MANUAL = """
## 수작업 검증 (엑셀)

원천 CSV: `C:\\edata9-work\\domain-data\\data\\*.csv` (UTF-8 BOM, 엑셀에서 바로 열림). `payroll.csv` 는 **데이터 → 텍스트/CSV에서** 로 가져오며 `pay_month` 열을 «텍스트»로 지정한다(그냥 열면 날짜로 바뀐다).

| 지표 (2025-12) | 엑셀에서 | 기대값 |
|---|---|---|
| 월 인원 | employees: `=COUNTIFS(G:G,"<="&DATE(2025,12,31),J:J,"")+COUNTIFS(G:G,"<="&DATE(2025,12,31),J:J,">"&DATE(2025,12,31))` (G=hire_date, J=leave_date) | 567 |
| 1인당 인건비 | payroll: 분자 `=SUMIFS(D:D,A:A,"2025-12")`, 분모 `=COUNTIFS(A:A,"2025-12",C:C,"기본급여")` (1인 1행 항목으로 사람 수) | 2,675,591,500 ÷ 572 |
| 1인당 초과근로 | attendance 를 2025-12 로 필터 → `XLOOKUP` 으로 employees 의 leave_date 를 붙여 12월 퇴사자 행 제외 → 합계 | 8,635 ÷ 567 = 15.23 |
| 퇴사율 12개월 | 분자 `=COUNTIFS(J:J,">="&DATE(2025,1,1),J:J,"<="&DATE(2025,12,31))`, 분모는 월 인원 식으로 2025년 12개 말일을 세어 `AVERAGE` | 90 ÷ 561.33 = 16.03% |

일부러 틀려 보기: payroll 에서 `=COUNTIFS(A:A,"2025-12")` 는 1,716 — 행 수로 사람을 세면 3배가 된다.
"""


def main():
    con = duckdb.connect()
    for t in schema["tables"]:
        con.execute(f"CREATE VIEW {t} AS SELECT * FROM read_parquet('{P('data', t + '.parquet').replace(chr(92), '/')}')")
    evals = section_a()
    section_b(con)
    section_c(con)
    comps = section_f(con)
    section_d(evals, comps)
    section_e()

    counts = {}
    for r in rows:
        counts[r["status"]] = counts.get(r["status"], 0) + 1
    titles = {"A": "A. 테스트 데이터 (tests/fixtures) — 경계값 · 중복 · JOIN · 데이터 없음 · 분모 0",
              "B": "B. 원천 데이터 — 정의서 SQL vs 독립 계산",
              "C": "C. 원천 데이터 품질",
              "D": "D. 화면 계산 규칙(calc.js) · 계보 · 구성",
              "E": "E. 개선 전후 산출 결과",
              "F": "F. 급여 구성 · 산출 기준별 비교 · 표시 기준"}
    esc = lambda s: str(s).replace("|", "\\|").replace("\n", " ")
    lines = ["# 지표 산출 검증 결과", "",
             f"- 실행: `python -X utf8 tests/run_tests.py` · {dt.datetime.now():%Y-%m-%d %H:%M}",
             f"- 결과: " + " · ".join(f"{k} {v}" for k, v in sorted(counts.items())),
             "- 상태 뜻: **통과** 기대와 같음 · **실패** 기대와 다름 · **불일치** 정의서 문서와 SQL 이 다름(값에는 영향 없음) · **주의** 원천 데이터 문제 발견 · **확인** 기대값 없이 사실만 기록",
             "- 기대값은 SQL 과 독립적으로 정했다: A 는 사람이 테스트 데이터를 세어 적음, B 는 파이썬 반복문으로 다시 셈, D 는 손으로 정한 값.",
             "- 실행한 검사만 적었다. 브라우저 화면 확인은 이 파일에 포함되지 않는다.", ""]
    n = 0
    for sec in "ABCDEF":
        lines += [f"## {titles[sec]}", "", "| # | 대상 지표 | 검증 목적 | 입력 데이터 | 예상 결과 | 실제 결과 | 결과 | 발견된 문제 · 조치 |", "|---|---|---|---|---|---|---|---|"]
        for r in [x for x in rows if x["sec"] == sec]:
            n += 1
            lines.append(f"| {n} | {esc(r['metric'])} | {esc(r['purpose'])} | {esc(r['data'])} | {esc(r['expected'])} | {esc(r['actual'])} | **{r['status']}** | {esc(r['note'])} |")
        lines.append("")
    lines.append(MANUAL)
    open(P("docs", "검증결과.md"), "w", encoding="utf-8").write("\n".join(lines))
    print(" · ".join(f"{k} {v}" for k, v in sorted(counts.items())))
    for r in rows:
        if r["status"] not in ("통과", "확인"):
            print(f"[{r['status']}] {r['sec']} {r['metric']} — {r['purpose']}: {r['actual']} {r['note']}")
    return 1 if counts.get("실패") else 0


if __name__ == "__main__":
    sys.exit(main())
