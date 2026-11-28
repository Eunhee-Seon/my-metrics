/* 계산 규칙 — 화면(app.js)과 테스트(tests/calc.test.mjs)가 같이 쓴다.
 *
 * 이 파일에는 DOM · 네트워크 코드가 없다. 그래서 node 로 바로 테스트할 수 있다.
 * 정의서의 SQL이 돌려준 numerator · denominator 를 화면에 보일 값으로 바꾸는 규칙이 모두 여기에 있다.
 */

export const MONTHS = Array.from({ length: 12 }, (_, i) => `2025-${String(i + 1).padStart(2, "0")}`);

// ── SQL 준비 ───────────────────────────────────────────
export function monthParts(m) {
  const [y, mo] = m.split("-").map(Number);
  return { start: `${m}-01`, end: new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10) };
}

// {month} · {month_start} · {month_end} 를 기준월 날짜로 바꾼다
export function fill(sql, m) {
  const { start, end } = monthParts(m);
  return String(sql).replaceAll("{month_start}", start).replaceAll("{month_end}", end).replaceAll("{month}", m);
}

// 읽기만 하는 한 문장인지 검사한다. 단어 검사라 실수 방지용이며 보안 장치는 아니다.
export const FORBIDDEN = /\b(insert|update|delete|drop|create|alter|attach|detach|copy|pragma|install|load|export|import|call|set)\b/i;
export function readOnly(sql) {
  const s = String(sql || "").replace(/--[^\n]*/g, "").trim().replace(/;\s*$/, "").trim();
  if (!s || s.includes(";")) return null;
  if (!/^(select|with)\b/i.test(s)) return null;
  if (FORBIDDEN.test(s.replace(/'[^']*'/g, "''"))) return null;
  return s;
}

// ── 값 계산 ───────────────────────────────────────────
// 결과 상태: ok(값 있음) · nodata(조회할 데이터 없음) · zero_den(분모 0) · hidden(최소 표본 미만)
//
// 개선 전에는 분자가 NULL 이고 분모가 있으면 JS 에서 null / 567 = 0 이 되어 «0»으로 보였다.
// 이제 분자가 NULL 이면 «데이터 없음»으로 둔다. SQL이 0을 돌려준 경우에만 0을 보인다.
export function scaleOf(m, den) {
  return m.scale ?? (den != null ? 100 : 1);
}

export function evaluate(m, num, den) {
  if (num == null && den == null) return { state: "nodata", value: null };
  if (den != null) {
    if (den === 0) return { state: "zero_den", value: null };
    if (num == null) return { state: "nodata", value: null };
  }
  if (isHidden(m, num, den)) return { state: "hidden", value: null };
  const value = den != null ? (num / den) * scaleOf(m, den) : num * scaleOf(m, den);
  return { state: "ok", value };
}

// 대안 정의는 산출 기준 비교용이라 표시 기준(최소 표본)을 적용하지 않는다 (개선 전과 같다)
export function evaluateRaw(m, num, den) {
  const r = evaluate({ ...m, elements: { ...(m.elements || {}), min_sample: null } }, num, den);
  return r.value;
}

export function isHidden(m, num, den) {
  const ms = m.elements?.min_sample;
  if (!ms || ms.value == null) return false;
  const basis = ms.applies_to === "numerator" ? num : (den ?? num);
  return basis != null && basis < ms.value;
}

// ── 표시 ─────────────────────────────────────────────
export const hasDenominator = months => Object.values(months || {}).some(x => x?.den != null);
export const decimalsOf = (m, months) => m.decimals ?? (hasDenominator(months) ? 1 : 0);
export const unitOf = (m, months) => m.unit ?? (hasDenominator(months) ? "%" : "");

export function formatNumber(v, d) {
  if (v == null) return "—";
  return v.toLocaleString("ko-KR", { minimumFractionDigits: d, maximumFractionDigits: d });
}

// 산출 공식 — 정의서의 scale 과 SQL 결과에 분모가 있는지로만 정한다
export function formulaOf(m, months) {
  if (m.kind === "derived") return m.formula || "";
  const den = hasDenominator(months) || !/^없음/.test(String(m.elements?.denominator || "없음"));
  if (!den) return m.scale && m.scale !== 1 ? `분자 × ${m.scale}` : "분자";
  const s = m.scale ?? 100;
  return s === 1 ? "분자 ÷ 분모" : `분자 ÷ 분모 × ${s}`;
}

// 전월 대비 — 같은 정의서로 계산한 두 달 값만 비교한다.
// 증감에 좋고 나쁨의 뜻을 붙이지 않는다. 전월이 0 이면 증감률(%)을 내지 않는다.
export function delta(cur, prev, unit) {
  if (cur == null || prev == null) return { available: false };
  const diff = cur - prev;
  const pct = unit === "%" || prev === 0 ? null : (diff / Math.abs(prev)) * 100;
  return { available: true, diff, pct, pointUnit: unit === "%" ? "%p" : unit };
}

// ── 구성 항목 (예: 급여 항목별) ──────────────────────────
// rows: [{item, amount}] — 정의서 breakdown.sql 결과. den: 같은 달 채택 기준의 분모(지급 대상 인원).
// 항목별 1인당 평균은 모두 같은 분모로 나누므로, 항목 평균의 합 = 전체 1인당 평균(반올림 전).
export function composition(rows, num, den, order = []) {
  const rank = it => { const i = order.indexOf(it); return i < 0 ? order.length : i; };
  const list = [...rows].sort((a, b) => rank(a.item) - rank(b.item) || String(a.item).localeCompare(String(b.item)));
  const total = list.reduce((s, r) => s + (r.amount ?? 0), 0);
  const items = list.map(r => ({
    item: r.item, amount: r.amount,
    avg: den ? r.amount / den : null,
    share: total ? (r.amount / total) * 100 : null,
  }));
  const avgSum = den ? items.reduce((s, r) => s + r.avg, 0) : null;
  return {
    items, total, den,
    avg: den ? total / den : null,
    totalMatches: num != null && Math.abs(total - num) < 1e-6,       // 항목 합계 = 지표 분자
    avgMatches: den ? Math.abs(avgSum - num / den) < 1e-6 : false,   // 항목 평균 합 = 1인당 평균
  };
}

// 표시 자리에서 반올림한 값끼리 더하면 생기는 차이 (예: 항목 평균을 원 단위로 반올림해 더한 값 − 반올림한 전체 평균)
export function roundingGap(parts, whole, d) {
  const r = v => Number(v.toFixed(d));
  return r(parts.reduce((s, v) => s + r(v), 0) - r(whole));
}

// ── 계보 (SQL에서 자동으로 뽑는 부분) ─────────────────────
// schema.json 에 있는 테이블 · 컬럼 이름이 SQL 에 단어로 나오는지로 찾는다.
// 따옴표 안의 글자(날짜 · 값)는 지우고 찾는다. 같은 이름의 컬럼이 두 테이블에 있으면 두 곳 모두로 잡는다.
const strip = sql => String(sql || "").replace(/--[^\n]*/g, " ").replace(/'[^']*'/g, "''");
const word = n => new RegExp(`\\b${n}\\b`, "i");

export function tablesIn(sql, schema) {
  const s = strip(sql);
  return Object.keys(schema.tables).filter(t => word(t).test(s));
}

export function lineageOf(sql, schema) {
  const s = strip(sql);
  const tables = tablesIn(sql, schema);
  const columns = [];
  for (const t of tables) for (const c of schema.tables[t].columns) if (word(c.name).test(s)) columns.push(`${t}.${c.name}`);
  const joins = [...s.matchAll(/\bJOIN\s+(\w+)(?:\s+(?:AS\s+)?(\w+))?\s+(?:ON\s+([\s\S]+?)(?=\s+(?:WHERE|JOIN|LEFT|RIGHT|INNER|GROUP|ORDER)\b|\)|$)|USING\s*\(([^)]*)\))/gi)]
    .map(x => ({ table: x[1], on: (x[3] || `USING (${x[4]})`).replace(/\s+/g, " ").trim() }));
  const aggregates = [...new Set([...s.matchAll(/\b(COUNT|SUM|AVG|MIN|MAX)\s*\(\s*((?:DISTINCT\s+)?[^()]*)\)/gi)]
    .map(x => `${x[1].toUpperCase()}(${x[2].replace(/\s+/g, " ").trim()})`))];
  return { tables, columns, joins, aggregates };
}

// 정의서에 손으로 적은 sources 와 SQL 에서 뽑은 컬럼을 맞춰 본다
export function compareSources(declared, extracted) {
  const d = new Set(declared || []), e = new Set(extracted || []);
  return {
    both: [...e].filter(x => d.has(x)),
    onlyInSql: [...e].filter(x => !d.has(x)),
    onlyInDefinition: [...d].filter(x => !e.has(x)),
  };
}

// 정의서가 비어 있는 곳 — 화면의 «미정의» 표시와 점검에 같이 쓴다
export const ELEMENTS = [["numerator", "분자"], ["denominator", "분모"], ["period", "집계 주기"], ["filter", "포함 기준"], ["exclusion", "제외 기준"]];
export const blank = v => v == null || String(v).trim() === "";

export function problems(m, byId = {}) {
  if (m.loadError) return [m.loadError];
  const p = [], e = m.elements || {};
  if (blank(m.name)) p.push("지표명 미정의");
  if (blank(m.purpose)) p.push("지표 정의(purpose) 미정의");
  for (const [k, label] of ELEMENTS) if (blank(e[k])) p.push(`${label} 미정의`);
  if (!e.min_sample || blank(e.min_sample.reason)) p.push("최소 표본과 그 이유 미정의");
  if (m.kind === "derived") {
    if (!m.inputs || blank(m.formula)) p.push("계산식(inputs · formula) 미정의");
    else for (const id of Object.values(m.inputs)) if (!byId[id]) p.push(`입력 지표 «${id}»가 사전에 없음`);
  } else {
    if (blank(m.sql)) p.push("산출 SQL 미정의");
    if (!(m.sources || []).length) p.push("데이터 출처(sources) 미정의");
  }
  const rej = m.rejected || [];
  if (!rej.length) p.push("대안 정의 없음");
  rej.forEach((r, i) => {
    if (blank(r.name)) p.push(`대안 정의 ${i + 1}의 이름 미정의`);
    if (blank(r.reason)) p.push(`대안 정의 «${r.name || i + 1}»의 미채택 사유 미정의`);
    if (m.kind !== "derived" && blank(r.sql)) p.push(`대안 정의 «${r.name || i + 1}»의 SQL 미정의`);
  });
  return p;
}

// 구성 점검 — 지표를 추가 · 변경할 때 파일 사이에서 빠지기 쉬운 것
export function configIssues(metrics, dash) {
  const out = [], ids = new Map();
  for (const m of metrics) {
    if (!m.id) { out.push(`${m.file}: id 없음`); continue; }
    if (ids.has(m.id)) out.push(`id «${m.id}»가 ${ids.get(m.id)} 와 ${m.file} 에 중복`);
    ids.set(m.id, m.file);
  }
  for (const sec of ["top", "trend"]) for (const id of dash?.[sec] || []) if (!ids.has(id)) out.push(`dashboard.json ${sec}의 «${id}»에 해당하는 정의서가 없음`);
  return out;
}
