// calc.js(화면이 쓰는 계산 규칙)를 node 로 검사한다. tests/run_tests.py 가 실행한다.
// 입력(stdin, JSON): { metrics: [정의서], dash, schema, cases: [{id, metric, num, den, state, value}] }
// 출력(stdout, JSON): 검사 결과 목록
import * as C from "../calc.js";

const input = JSON.parse(await new Promise(r => { let s = ""; process.stdin.on("data", d => s += d); process.stdin.on("end", () => r(s)); }));
const byId = Object.fromEntries(input.metrics.map(m => [m.id, m]));
const out = [];
const near = (a, b) => (a == null && b == null) || (a != null && b != null && Math.abs(a - b) < 1e-9);

// 1) 테스트 데이터로 SQL 이 돌려준 분자 · 분모를 화면 규칙으로 바꿨을 때
for (const c of input.cases) {
  const r = C.evaluate(byId[c.metric], c.num, c.den);
  out.push({ kind: "evaluate", id: c.id, actual: r, pass: r.state === c.state && near(r.value, c.value) });
}

// 2) 규칙 단위 검사 — 기대값은 손으로 정한 것
const unit = (id, actual, expected) => out.push({ kind: "unit", id, actual, expected, pass: JSON.stringify(actual) === JSON.stringify(expected) });
unit("delta_prev_zero", C.delta(10, 0, "명"), { available: true, diff: 10, pct: null, pointUnit: "명" });
unit("delta_percent_unit", C.delta(16, 15, "%"), { available: true, diff: 1, pct: null, pointUnit: "%p" });
unit("delta_prev_missing", C.delta(5, null, "명"), { available: false });
unit("month_end_leap", C.monthParts("2024-02"), { start: "2024-02-01", end: "2024-02-29" });
unit("month_end_dec", C.monthParts("2025-12"), { start: "2025-12-01", end: "2025-12-31" });
unit("readonly_blocks_two_statements", C.readOnly("SELECT 1; DROP TABLE x"), null);
unit("readonly_blocks_update", C.readOnly("UPDATE employees SET x = 1"), null);
unit("readonly_allows_select", C.readOnly("SELECT 1 AS numerator;"), "SELECT 1 AS numerator");

unit("rounding_gap", C.roundingGap([0.4, 0.4, 0.4], 1.2, 0), -1);   // 0+0+0 − 1 = −1

// 2b) 구성 항목 — 입력과 기대값은 run_tests.py 가 독립적으로 계산해 넘긴다
for (const k of input.compositions || []) {
  const c = C.composition(k.rows, k.num, k.den, k.order);
  const e = k.expect;
  const pass = c.totalMatches && c.avgMatches && near(c.total, e.total) && near(c.avg, e.avg)
    && c.items.length === e.items.length
    && c.items.every((it, i) => it.item === e.items[i].item && near(it.amount, e.items[i].amount) && near(it.avg, e.items[i].avg) && Math.abs(it.share - e.items[i].share) < 1e-9);
  out.push({ kind: "composition", id: k.id, actual: { total: c.total, avg: c.avg, items: c.items, totalMatches: c.totalMatches, avgMatches: c.avgMatches, gap: C.roundingGap(c.items.map(i => i.avg), c.avg, k.decimals ?? 0) }, pass });
}

// 3) 계보: 정의서 sources(수동) 와 SQL 에서 찾은 컬럼(자동) 대조
for (const m of input.metrics) {
  if (m.kind === "derived" || !m.sql) continue;
  const lin = C.lineageOf(m.sql, input.schema);
  const cmp = C.compareSources(m.sources, lin.columns);
  out.push({ kind: "lineage", id: m.id, actual: { ...lin, ...cmp }, pass: !cmp.onlyInSql.length && !cmp.onlyInDefinition.length });
}

// 4) 구성 점검: id 중복, dashboard.json 의 id 가 정의서에 있는지, 미정의 항목
out.push({ kind: "config", id: "config", actual: C.configIssues(input.metrics, input.dash), pass: C.configIssues(input.metrics, input.dash).length === 0 });
for (const m of input.metrics) { const p = C.problems(m, byId); out.push({ kind: "problems", id: m.id, actual: p, pass: p.length === 0 }); }

process.stdout.write(JSON.stringify(out));
