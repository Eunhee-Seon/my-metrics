/* METRICS — 화면.
 *
 * 이 파일에는 지표 이름도, «무엇을 셀지»도 없다. metrics/ 의 정의서(JSON)를 읽고 그 SQL을 기준월마다 실행한다.
 * SQL 결과(numerator · denominator)를 화면 값으로 바꾸는 규칙은 calc.js 에 있다 (테스트가 같은 파일을 검사한다).
 *
 * 흐름: schema.json · metrics/index.json · 정의서 · dashboard.json 읽기
 *     → DuckDB-WASM 시작 → 지표마다 12개월 SQL 실행(seriesOf) → S.series 에 저장
 *     → 대시보드 · 지표 사전 · 데이터 계보가 모두 S.series 와 같은 정의서를 읽어 그린다 (계산은 한 곳에서만)
 */
import * as duckdb from "https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.32.0/+esm";
import * as C from "./calc.js";

const $ = s => document.querySelector(s);
const esc = v => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const { MONTHS } = C;
const S = { db: null, conn: null, loaded: new Set(), schema: null, metrics: [], byId: {}, series: {}, month: "2025-12",
  dash: null, dashError: null, status: "loading", statusText: "데이터 불러오는 중", page: "dashboard", sel: null, q: "", bd: {} };

// ── 엔진 ─────────────────────────────────────────────
async function startEngine() {
  const bundle = await duckdb.selectBundle(duckdb.getJsDelivrBundles());
  const workerUrl = URL.createObjectURL(new Blob([`importScripts("${bundle.mainWorker}");`], { type: "text/javascript" }));
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), new Worker(workerUrl));
  await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
  S.db = db;
  S.conn = await db.connect();
}

// SQL에 나온 테이블의 parquet 만 내려받아 VIEW 로 등록한다
async function ensureTables(sql) {
  for (const t of C.tablesIn(sql, S.schema)) {
    if (S.loaded.has(t)) continue;
    const res = await fetch(`data/${t}.parquet`);
    if (!res.ok) throw new Error(`data/${t}.parquet 을 받지 못했습니다 (${res.status})`);
    await S.db.registerFileBuffer(`${t}.parquet`, new Uint8Array(await res.arrayBuffer()));
    await S.conn.query(`CREATE VIEW ${t} AS SELECT * FROM '${t}.parquet'`);
    S.loaded.add(t);
  }
}

// 정의의 SQL 한 번 = 한 달의 분자(와 분모)
async function runDef(sql, m) {
  const safe = C.readOnly(C.fill(sql, m));
  if (!safe) throw new Error("SELECT · WITH 한 문장만 실행합니다.");
  await ensureTables(safe);
  const t = await S.conn.query(safe);
  const names = t.schema.fields.map(f => f.name.toLowerCase());
  if (!names.includes("numerator")) throw new Error("SQL 결과에 numerator 열이 없습니다.");
  const r = t.toArray()[0] ?? {};
  const get = k => { const f = t.schema.fields.find(x => x.name.toLowerCase() === k); return f ? r[f.name] : null; };
  const num = get("numerator"), den = names.includes("denominator") ? get("denominator") : null;
  return { num: num == null ? null : Number(num), den: den == null ? null : Number(den) };
}

// 구성 항목 SQL(정의서 breakdown.sql) — 여러 행 [{item, amount}] 을 돌려준다. 상세 화면에서 기준월마다 한 번 실행
async function runRows(sql, m) {
  const safe = C.readOnly(C.fill(sql, m));
  if (!safe) throw new Error("SELECT · WITH 한 문장만 실행합니다.");
  await ensureTables(safe);
  return (await S.conn.query(safe)).toArray().map(r => ({ item: String(r.item), amount: r.amount == null ? null : Number(r.amount) }));
}

function breakdownOf(m) {
  const key = `${m.id}|${S.month}`;
  if (S.bd[key] || !S.conn || !m.breakdown?.sql) return S.bd[key];
  S.bd[key] = { loading: true };
  runRows(m.breakdown.sql, S.month)
    .then(rows => { S.bd[key] = { rows }; })
    .catch(err => { S.bd[key] = { error: err.message }; })
    .finally(() => { if (S.page === "dictionary" && S.sel === m.id) renderDictionary(); });
  return S.bd[key];
}

// ── 정의서 읽기 ───────────────────────────────────────
async function loadJson(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path} (${res.status})`);
  return res.json();
}

async function loadMetrics() {
  const names = await loadJson("metrics/index.json");
  const out = [];
  for (const n of names) {
    try { const raw = await loadJson(`metrics/${encodeURIComponent(n)}`); out.push({ ...raw, raw, file: n }); }
    catch (err) { out.push({ id: n, name: n, file: n, loadError: `정의서 파일을 읽지 못했습니다: ${err.message}` }); }
  }
  S.metrics = out;
  S.byId = Object.fromEntries(out.map(m => [m.id, m]));
}

// ── 계산 (한 곳에서만) ─────────────────────────────────
async function seriesOf(id, stack = []) {
  if (S.series[id]) return S.series[id];
  const m = S.byId[id];
  if (stack.includes(id)) throw new Error(`지표가 서로를 참조합니다: ${[...stack, id].join(" → ")}`);
  const res = { months: {}, rej: [], error: null };
  S.series[id] = res;
  if (m.loadError || C.problems(m, S.byId).some(p => /SQL 미정의|계산식|사전에 없음/.test(p))) {
    res.error = "정의서가 완성되지 않아 계산하지 않았습니다.";
    return res;
  }
  try {
    if (m.kind === "derived") {
      const inp = {};
      for (const [k, sid] of Object.entries(m.inputs)) inp[k] = await seriesOf(sid, [...stack, id]);
      for (const mo of MONTHS) {
        const vars = {};
        let ok = true;
        for (const [k, s] of Object.entries(inp)) { const v = s.months[mo]?.value; if (v == null) ok = false; vars[k] = v; }
        const value = ok ? evalFormula(m.formula, vars) : null;
        res.months[mo] = { value, state: value == null ? "nodata" : "ok", parts: vars };
      }
    } else {
      for (const mo of MONTHS) {
        const { num, den } = await runDef(m.sql, mo);
        res.months[mo] = { num, den, ...C.evaluate(m, num, den) };
      }
      for (const r of m.rejected || []) {
        if (C.blank(r.sql)) continue;
        const row = { name: r.name, months: {} };
        for (const mo of MONTHS) { const { num, den } = await runDef(r.sql, mo); row.months[mo] = C.evaluateRaw(m, num, den); }
        res.rej.push(row);
      }
    }
  } catch (err) {
    res.error = err.message;
  }
  return res;
}

function evalFormula(f, vars) {
  if (!/^[a-z0-9_+\-*/().\s]+$/i.test(f)) throw new Error("계산식에는 변수 · 숫자 · + − × ÷ ( )만 쓸 수 있습니다.");
  for (const id of f.match(/[a-z_][a-z0-9_]*/gi) || []) if (!(id in vars)) throw new Error(`계산식의 «${id}»가 inputs에 없습니다.`);
  const v = Function(...Object.keys(vars), `"use strict"; return (${f});`)(...Object.values(vars));
  return Number.isFinite(v) ? v : null;
}

// ── 공통 표시 ─────────────────────────────────────────
const months = m => S.series[m.id]?.months;
const unit = m => C.unitOf(m, months(m));
const dec = m => C.decimalsOf(m, months(m));
const fmt = (v, m) => C.formatNumber(v, dec(m));
const n0 = v => v == null ? "—" : v.toLocaleString("ko-KR", { maximumFractionDigits: 2 });
const undef = `<span class="undef">미정의</span>`;
const text = v => C.blank(v) ? undef : esc(v);
const placement = id => [["top", "주요 지표"], ["trend", "월별 추이"]].filter(([k]) => (S.dash?.[k] || []).includes(id)).map(([, l]) => l);

// 값 한 칸 — 대시보드와 지표 사전이 같이 쓴다. 데이터 없음 · 분모 0 · 최소 표본 · 오류를 실제 0과 구분한다
function valueHtml(m, mo = S.month) {
  const s = S.series[m.id];
  if (!s) return `<div class="val"><span class="state">${S.status === "error" ? "불러오기 실패" : "데이터 불러오는 중"}</span></div>`;
  if (s.error) return `<div class="val"><span class="state err">산출 오류</span></div><p class="sub">${esc(s.error)}</p>`;
  const c = s.months[mo];
  const parts = c?.den != null ? `<p class="sub">${n0(c.num)} ÷ ${n0(c.den)}</p>` : "";
  switch (c?.state) {
    case "ok": return `<div class="val"><span class="num">${fmt(c.value, m)}</span><span class="unit">${esc(unit(m))}</span></div>${parts}`;
    case "hidden": return `<div class="val"><span class="state">최소 표본 미만</span></div><p class="sub">분모 ${n0(c.den ?? c.num)} · 최소 ${n0(m.elements.min_sample.value)}</p>`;
    case "zero_den": return `<div class="val"><span class="state">분모 0</span></div><p class="sub">비율을 계산하지 않았습니다.</p>`;
    default: return `<div class="val"><span class="state">해당 기간의 데이터가 없습니다.</span></div>`;
  }
}

function deltaHtml(m) {
  const s = S.series[m.id], i = MONTHS.indexOf(S.month);
  if (!s || s.error) return "";
  if (i < 1) return `<p class="delta">전월 대비 — <span class="muted">(${MONTHS[0]} 이전 월은 조회 범위 밖)</span></p>`;
  const d = C.delta(s.months[MONTHS[i]]?.value, s.months[MONTHS[i - 1]]?.value, unit(m));
  if (!d.available) return `<p class="delta">전월 대비 — <span class="muted">(비교할 값 없음)</span></p>`;
  const sign = d.diff > 0 ? "+" : d.diff < 0 ? "−" : "±";
  const abs = C.formatNumber(Math.abs(d.diff), dec(m));  // 차이도 지표와 같은 소수 자리
  return `<p class="delta">전월 대비 <b>${sign}${abs}${esc(d.pointUnit)}</b>${d.pct == null ? "" : ` (${sign}${Math.abs(d.pct).toFixed(1)}%)`}</p>`;
}

// 월별 추이 선 — 값이 없는 달은 선을 끊는다
function lineSvg(vals, m, { W = 300, H = 120, cls = "trend", labels = true } = {}) {
  const nums = vals.filter(v => v != null);
  if (nums.length < 2) return "";
  const lo = Math.min(...nums), hi = Math.max(...nums);
  const L = 6, R = 6, T = 18, B = 20;
  const x = i => L + (i / 11) * (W - L - R), y = v => hi === lo ? (T + H - B) / 2 : T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const segs = [];
  let cur = [];
  vals.forEach((v, i) => { if (v == null) { if (cur.length) segs.push(cur); cur = []; } else cur.push(`${x(i).toFixed(1)},${y(v).toFixed(1)}`); });
  if (cur.length) segs.push(cur);
  const ci = MONTHS.indexOf(S.month), cv = vals[ci];
  return `<svg class="${cls}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(m.name)} 2025년 1~12월 추이">
    ${labels ? `<text x="${L}" y="12">최고 ${esc(fmt(hi, m))}</text><text x="${W - R}" y="12" text-anchor="end">최저 ${esc(fmt(lo, m))}</text>` : ""}
    ${segs.map(p => p.length === 1 ? `<circle class="pt" cx="${p[0].split(",")[0]}" cy="${p[0].split(",")[1]}" r="2"/>` : `<polyline points="${p.join(" ")}"/>`).join("")}
    ${cv == null ? "" : `<circle class="cur" cx="${x(ci).toFixed(1)}" cy="${y(cv).toFixed(1)}" r="4"/>`}
    <text x="${L}" y="${H - 4}">1월</text><text x="${W - R}" y="${H - 4}" text-anchor="end">12월</text></svg>`;
}

// ── 대시보드 ──────────────────────────────────────────
function tileHtml(id, withTrend) {
  const m = S.byId[id];
  if (!m) return `<article class="tile"><h3>${esc(id)}</h3><p class="state err">정의서 없음</p><p class="sub">dashboard.json 의 지표 ID 를 확인하세요.</p></article>`;
  const s = S.series[id];
  const vals = s && !s.error ? MONTHS.map(mo => s.months[mo]?.value ?? null) : [];
  return `<article class="tile">
    <h3>${esc(m.name)}</h3>
    ${valueHtml(m)}
    ${deltaHtml(m)}
    ${withTrend ? lineSvg(vals, m) : ""}
    <a class="link" href="#dictionary/${encodeURIComponent(id)}">산출 기준</a>
  </article>`;
}

function renderDashboard() {
  const el = $("#dashboard");
  if (S.dashError) { el.innerHTML = `<p class="notice err">dashboard.json 을 읽지 못했습니다: ${esc(S.dashError)}</p>`; return; }
  if (!S.dash) { el.innerHTML = `<p class="state">데이터 불러오는 중</p>`; return; }
  const issues = C.configIssues(S.metrics, S.dash);
  const sec = (title, ids, withTrend) => `<section class="block"><h2>${title}</h2>${(ids || []).length
    ? `<div class="tiles ${withTrend ? "wide" : ""}">${ids.map(id => tileHtml(id, withTrend)).join("")}</div>`
    : `<p class="muted">dashboard.json 에 지정된 지표가 없습니다.</p>`}</section>`;
  el.innerHTML = (issues.length ? `<div class="notice err"><b>구성 점검</b><ul>${issues.map(i => `<li>${esc(i)}</li>`).join("")}</ul></div>` : "")
    + sec("주요 지표", S.dash.top, false) + sec("월별 추이", S.dash.trend, true);
}

// ── 지표 사전 ─────────────────────────────────────────
function renderList() {
  const q = S.q.trim().toLowerCase();
  const hits = S.metrics.filter(m => !q || [m.name, m.id, m.purpose].some(v => String(v || "").toLowerCase().includes(q)));
  $("#metric-list").innerHTML = hits.length
    ? hits.map(m => `<li><a href="#dictionary/${encodeURIComponent(m.id)}" class="${m.id === S.sel ? "on" : ""}" ${m.id === S.sel ? 'aria-current="true"' : ""}>${esc(m.name)}<span class="mid">${esc(m.id)}</span></a></li>`).join("")
    : `<li class="muted">검색 결과가 없습니다.</li>`;
}

// 산출 기준별 비교 — 채택 기준과 대안 정의(정의서의 rejected)를 같은 기준월로 계산한 값.
// 차이 = 대안 값 − 채택 값. 반올림 전 값으로 뺀 뒤 표시 자리수로 반올림한다.
function comparisonHtml(m) {
  const s = S.series[m.id];
  if (!s || s.error || !(m.rejected || []).length) return "";
  const cur = s.months[S.month];
  const mine = cur?.state === "ok" ? cur.value : null;
  const rows = [`<tr class="adopt"><td>채택 기준</td><td class="n">${fmt(mine, m)}</td><td class="n">—</td><td>${text(m.use || m.purpose)}</td><td>—</td></tr>`]
    .concat(m.rejected.map(r => {
      const v = s.rej.find(x => x.name === r.name)?.months[S.month];
      const diff = v != null && mine != null ? v - mine : null;
      return `<tr><td>${esc(r.name)}</td><td class="n">${fmt(v ?? null, m)}</td><td class="n">${diff == null ? "—" : (diff > 0 ? "+" : "") + fmt(diff, m)}</td><td>${text(r.use)}</td><td>${text(r.reason)}</td></tr>`;
    })).join("");
  const lines = [{ name: "채택 기준", vals: MONTHS.map(mo => s.months[mo]?.value ?? null) }, ...s.rej.map(r => ({ name: r.name, vals: MONTHS.map(mo => r.months[mo] ?? null) }))];
  return `<section><h3>산출 기준별 비교 <span class="muted small">${S.month}</span></h3>
    <div class="scroll"><table class="t cmpt"><thead><tr><th>산출 기준</th><th class="n">값 (${esc(unit(m))})</th><th class="n">채택 기준 대비 차이</th><th>활용 목적</th><th>미채택 사유</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="small muted">차이는 반올림 전 값으로 계산한 뒤 표시 자리수로 반올림합니다. 표시 기준(최소 표본)은 채택 기준에만 적용합니다.</p>
    ${compareChart(m, lines)}</section>`;
}

// 구성 항목 (정의서에 breakdown 이 있을 때만) — 항목별 1인당 평균은 채택 기준과 같은 분모로 나눈다
function breakdownHtml(m) {
  const b = m.breakdown;
  if (!b) return "";
  const head = `<h3>${esc(b.title || "구성")} <span class="muted small">${S.month}</span></h3>`;
  const cur = S.series[m.id]?.months[S.month];
  if (!S.conn || !cur) return `<section>${head}<p class="state">데이터 불러오는 중</p></section>`;
  if (cur.num == null || !cur.den) return `<section>${head}<p class="state">해당 기간의 데이터가 없습니다.</p></section>`;
  const st = breakdownOf(m);
  if (!st || st.loading) return `<section>${head}<p class="state">데이터 불러오는 중</p></section>`;
  if (st.error) return `<section>${head}<p class="notice err">산출 오류: ${esc(st.error)}</p></section>`;
  const c = C.composition(st.rows, cur.num, cur.den, b.order || []);
  const d = dec(m), u = esc(unit(m)), money = v => `${C.formatNumber(v, d)}${u}`;
  const gap = C.roundingGap(c.items.map(i => i.avg), c.avg, d);
  const summary = `<table class="kv"><tbody>
      <tr><th>지급 총액</th><td>${money(c.total)}</td></tr>
      <tr><th>지급 대상 인원</th><td>${n0(c.den)}명 (채택 기준 분모)</td></tr>
      <tr><th>1인당 평균</th><td><b>${money(c.avg)}</b></td></tr>
      ${(b.unavailable || []).map(x => `<tr><th>${esc(x.name)}</th><td><span class="undef">구분 불가</span> — ${esc(x.reason)}</td></tr>`).join("")}
    </tbody></table>`;
  const rows = c.items.map(i => `<tr><td>${esc(i.item)}${b.notes?.[i.item] ? `<span class="small muted"> · ${esc(b.notes[i.item])}</span>` : ""}</td>
      <td class="n">${money(i.amount)}</td><td class="n">${money(i.avg)}</td><td class="n">${C.formatNumber(i.share, 1)}%</td></tr>`).join("");
  const checks = [
    c.totalMatches ? "항목 합계 = 지급 총액(분자) 일치" : `<span class="warn-t">항목 합계가 분자와 다름 (${money(c.total)} ≠ ${money(cur.num)})</span>`,
    c.avgMatches ? "항목별 1인당 평균의 합 = 1인당 평균 일치" : `<span class="warn-t">항목별 1인당 평균의 합이 1인당 평균과 다름</span>`,
    gap ? `표시값 기준 합계는 반올림으로 ${gap > 0 ? "+" : ""}${C.formatNumber(gap, d)}${u} 차이` : "",
  ].filter(Boolean).join(" · ");
  return `<section>${head}${summary}
    <div class="scroll"><table class="t"><thead><tr><th>항목</th><th class="n">지급 총액</th><th class="n">1인당 평균 (÷ ${n0(c.den)}명)</th><th class="n">구성비</th></tr></thead>
    <tbody>${rows}<tr class="adopt"><td>합계</td><td class="n">${money(c.total)}</td><td class="n">${money(c.avg)}</td><td class="n">100.0%</td></tr></tbody></table></div>
    <p class="small muted">${checks}. 항목별 1인당 평균은 해당 항목 지급자가 아니라 전체 지급 대상 인원으로 나눈 값입니다.</p></section>`;
}

function handlingHtml(m) {
  if (!(m.handling || []).length) return "";
  return `<section><h3>포함 · 제외 세부 기준</h3><div class="scroll"><table class="t"><thead><tr><th>상황</th><th>처리</th><th class="src">근거</th></tr></thead>
    <tbody>${m.handling.map(h => `<tr><th>${esc(h.case)}</th><td>${esc(h.rule)}</td><td class="src">${esc(h.basis || "")}</td></tr>`).join("")}</tbody></table></div></section>`;
}

function compareChart(m, lines) {
  const all = lines.flatMap(l => l.vals).filter(v => v != null);
  if (all.length < 2) return "";
  const hi = Math.max(...all), lo = Math.min(...all, 0);
  const W = 640, H = 200, L = 64, R = 12, T = 12, B = 26;
  const x = i => L + (i / 11) * (W - L - R), y = v => T + (1 - (v - lo) / ((hi - lo) || 1)) * (H - T - B);
  const grid = [lo, (lo + hi) / 2, hi].map(v => `<line class="g" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${esc(fmt(v, m))}</text>`).join("");
  const xs = MONTHS.map((mo, i) => `<text x="${x(i)}" y="${H - 8}" text-anchor="middle">${i + 1}</text>`).join("");
  const ci = MONTHS.indexOf(S.month);
  const paths = lines.map((l, k) => {
    const segs = []; let cur = [];
    l.vals.forEach((v, i) => { if (v == null) { if (cur.length) segs.push(cur); cur = []; } else cur.push(`${x(i).toFixed(1)},${y(v).toFixed(1)}`); });
    if (cur.length) segs.push(cur);
    return segs.map(p => `<polyline class="ln l${k}" points="${p.join(" ")}"/>`).join("");
  }).reverse().join("");  // 채택한 정의(l0)를 마지막에 그려 다른 선 위에 보이게
  const legend = lines.map((l, k) => `<span class="lg"><i class="sw l${k}"></i>${esc(l.name)}</span>`).join("");
  return `<svg class="cmp" viewBox="0 0 ${W} ${H}" role="img" aria-label="월별 값 — 채택 기준과 대안 정의">${grid}${xs}<line class="curx" x1="${x(ci)}" x2="${x(ci)}" y1="${T}" y2="${H - B}"/>${paths}</svg><div class="legend">${legend}</div>`;
}

function detailHtml(m) {
  if (!m) return `<p class="muted">지표를 선택하세요.</p>`;
  if (m.loadError) return `<h2>${esc(m.name)}</h2><p class="notice err">${esc(m.loadError)}</p>`;
  const e = m.elements || {};
  const probs = C.problems(m, S.byId);
  const lin = m.kind === "derived" ? null : C.lineageOf(m.sql, S.schema);
  const cmp = lin ? C.compareSources(m.sources, lin.columns) : null;
  const ms = e.min_sample;
  const msText = !ms || C.blank(ms.reason) ? undef : `${ms.value == null ? "적용하지 않음" : `분모 ${n0(ms.value)} 미만이면 표시하지 않음`} — ${esc(ms.reason)}`;
  const place = placement(m.id);
  const s = S.series[m.id];
  const unitNote = s && !s.error ? `${esc(unit(m) || "없음")} · 소수 ${dec(m)}자리${m.decimals == null ? " (기본값)" : ""}` : "데이터 불러오는 중";
  return `
    <header class="dh"><h2>${esc(m.name)}</h2><p>${text(m.purpose)}</p></header>
    ${probs.length ? `<div class="notice warn"><b>정의서 미정의 항목 ${probs.length}건</b><ul>${probs.map(p => `<li>${esc(p)}</li>`).join("")}</ul></div>` : ""}
    <section class="now"><h3>기준월 값 <span class="muted small">${S.month}</span></h3>${valueHtml(m)}</section>
    <section><h3>산출 기준</h3>
      <table class="kv"><tbody>
        <tr><th>산출 공식</th><td><b>${esc(C.formulaOf(m, months(m)))}</b></td></tr>
        <tr><th>분자</th><td>${text(e.numerator)}</td></tr>
        <tr><th>분모</th><td>${text(e.denominator)}</td></tr>
        <tr><th>측정 단위</th><td>${unitNote}</td></tr>
        <tr><th>집계 주기</th><td>${text(e.period)}</td></tr>
        <tr><th>포함 기준</th><td>${text(e.filter)}</td></tr>
        <tr><th>제외 기준</th><td>${text(e.exclusion)}</td></tr>
        <tr><th>데이터 출처</th><td>${lin ? lin.tables.map(t => `<code>${esc(t)}</code> ${esc(S.schema.tables[t]?.grain || "")}`).join("<br>") : Object.values(m.inputs || {}).map(id => esc(S.byId[id]?.name || id)).join(", ") || undef}</td></tr>
      </tbody></table>
    </section>
    <section><h3>표시 기준</h3>
      <table class="kv"><tbody>
        <tr><th>최소 표본</th><td>${msText}</td></tr>
        <tr><th>적용 범위</th><td>채택 기준의 값에만 적용합니다. 미달 시에도 분모 인원은 표시되며, 산출 기준별 비교의 대안 정의 값과 분자 · 분모 수치는 가리지 않습니다.</td></tr>
      </tbody></table>
    </section>
    ${handlingHtml(m)}
    ${breakdownHtml(m)}
    ${comparisonHtml(m)}
    ${m.unanswerable ? `<section><h3>이 지표로 답할 수 없는 것</h3><p>${esc(m.unanswerable)}</p></section>` : ""}
    <section class="tech"><h3>기술 정보</h3>
      <table class="kv"><tbody>
        <tr><th>지표 ID</th><td><code>${esc(m.id)}</code></td></tr>
        <tr><th>정의서 파일</th><td><code>metrics/${esc(m.file)}</code></td></tr>
        <tr><th>참조 컬럼</th><td>${lin ? lin.columns.map(c => `<code>${esc(c)}</code>`).join(" ") : "—"}
          ${cmp && (cmp.onlyInSql.length || cmp.onlyInDefinition.length) ? `<p class="small warn-t">정의서 sources 와 다름 — ${cmp.onlyInSql.length ? `sources 에 없음: ${cmp.onlyInSql.map(esc).join(", ")}. ` : ""}${cmp.onlyInDefinition.length ? `SQL 에서 찾지 못함: ${cmp.onlyInDefinition.map(esc).join(", ")}` : ""}</p>` : cmp ? `<p class="small muted">정의서 sources 와 일치</p>` : ""}</td></tr>
        <tr><th>대시보드</th><td>${place.length ? place.join(", ") : "사용하지 않음"}</td></tr>
        <tr><th>데이터 계보</th><td><a href="#lineage/${encodeURIComponent(m.id)}">이 지표의 계보 보기</a></td></tr>
      </tbody></table>
      ${m.sql ? `<details><summary>산출 SQL</summary><pre>${esc(m.sql)}</pre></details>` : ""}
      ${m.breakdown?.sql ? `<details><summary>${esc(m.breakdown.title || "구성")} SQL</summary><pre>${esc(m.breakdown.sql)}</pre></details>` : ""}
      ${(m.rejected || []).some(r => r.sql) ? `<details><summary>대안 정의 SQL</summary>${m.rejected.map(r => `<p class="small"><b>${esc(r.name)}</b></p><pre>${esc(r.sql || "")}</pre>`).join("")}</details>` : ""}
      <details><summary>JSON 정의서 원문</summary><pre>${esc(JSON.stringify(m.raw, null, 2))}</pre></details>
    </section>`;
}

function renderDictionary() {
  if (!S.sel || !S.byId[S.sel]) S.sel = S.metrics[0]?.id ?? null;
  renderList();
  $("#metric-detail").innerHTML = S.metrics.length ? detailHtml(S.byId[S.sel]) : `<p class="muted">metrics/index.json 에 등록된 정의서가 없습니다.</p>`;
}

// ── 데이터 계보 ───────────────────────────────────────
// 원천 테이블 · 컬럼 · 결합 · 집계는 SQL 에서 자동으로 찾고(calc.lineageOf), 대시보드 위치는 dashboard.json 에서 읽는다.
// 정의서의 sources 는 사람이 적은 것이라 SQL 에서 찾은 것과 대조만 한다. 화면에 없는 관계를 만들어 그리지 않는다.
function edgesOf(m) {
  if (m.kind === "derived") return { tables: [], inputs: Object.values(m.inputs || {}) };
  return { tables: m.sql ? C.tablesIn(m.sql, S.schema) : [], inputs: [] };
}

function overviewSvg(selId) {
  const tables = [...new Set(S.metrics.flatMap(m => edgesOf(m).tables))].sort();
  const secs = [["top", "대시보드 · 주요 지표"], ["trend", "대시보드 · 월별 추이"]].filter(([k]) => (S.dash?.[k] || []).length);
  const W = 190, H = 40, GX = 70, GY = 12;
  const col = [0, W + GX, 2 * (W + GX)];
  const pos = {};
  tables.forEach((t, i) => pos["t:" + t] = { x: col[0], y: i * (H + GY) });
  S.metrics.forEach((m, i) => pos["m:" + m.id] = { x: col[1], y: i * (H + GY) });
  secs.forEach(([k], i) => pos["d:" + k] = { x: col[2], y: i * (H + GY) });
  const rows = Math.max(tables.length, S.metrics.length, secs.length, 1);
  const width = 3 * W + 2 * GX, height = rows * (H + GY);
  const edge = (a, b, on) => { const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2, c = (x2 - x1) / 2;
    return `<path class="edge${on ? " on" : ""}" d="M${x1},${y1} C${x1 + c},${y1} ${x2 - c},${y2} ${x2},${y2}"/>`; };
  let edges = "";
  const rel = new Set([selId]);
  for (const m of S.metrics) {
    const on = m.id === selId;
    for (const t of edgesOf(m).tables) { edges += edge(pos["t:" + t], pos["m:" + m.id], on); if (on) rel.add("t:" + t); }
    for (const [k] of secs) if (S.dash[k].includes(m.id)) { edges += edge(pos["m:" + m.id], pos["d:" + k], on); if (on) rel.add("d:" + k); }
  }
  const node = (key, label, sub, href) => { const p = pos[key], on = rel.has(key) || key === "m:" + selId;
    const g = `<g class="nd${on ? " on" : ""}" transform="translate(${p.x},${p.y})"><rect width="${W}" height="${H}"/><text x="10" y="17" class="n1">${esc(label)}</text><text x="10" y="32" class="n2">${esc(sub)}</text></g>`;
    return href ? `<a href="${href}">${g}</a>` : g; };
  const nodes = tables.map(t => node("t:" + t, t, "원천 테이블"))
    .concat(S.metrics.map(m => node("m:" + m.id, m.name, m.id, `#lineage/${encodeURIComponent(m.id)}`)))
    .concat(secs.map(([k, l]) => node("d:" + k, l, "dashboard.json")));
  return `<div class="scroll"><svg class="lin" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="원천 테이블 → 지표 → 대시보드 계보">${edges}${nodes.join("")}</svg></div>`;
}

function renderLineage() {
  const el = $("#lineage");
  if (!S.metrics.length) { el.innerHTML = `<p class="muted">등록된 정의서가 없습니다.</p>`; return; }
  if (!S.sel || !S.byId[S.sel]) S.sel = S.metrics[0].id;
  const m = S.byId[S.sel];
  const pick = `<div class="pick"><label for="lin-sel">지표</label><select id="lin-sel">${S.metrics.map(x => `<option value="${esc(x.id)}"${x.id === S.sel ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select>
    <a class="link" href="#dictionary/${encodeURIComponent(m.id)}">지표 사전에서 보기</a></div>`;
  let body = "";
  if (m.kind === "derived") {
    body = `<table class="t"><tbody><tr><th>입력 지표</th><td>${Object.entries(m.inputs || {}).map(([k, id]) => `${esc(k)} = <a href="#lineage/${encodeURIComponent(id)}">${esc(S.byId[id]?.name || id)}</a>`).join("<br>")}</td><td class="src">정의서</td></tr>
      <tr><th>계산식</th><td><code>${esc(m.formula || "")}</code></td><td class="src">정의서</td></tr></tbody></table>`;
  } else if (!m.sql) {
    body = `<p class="notice warn">산출 SQL 이 없어 계보를 만들 수 없습니다.</p>`;
  } else {
    const lin = C.lineageOf(m.sql, S.schema);
    const cmp = C.compareSources(m.sources, lin.columns);
    const e = m.elements || {};
    const place = placement(m.id);
    const colRows = lin.tables.map(t => {
      const cols = lin.columns.filter(c => c.startsWith(t + "."));
      return `<tr><th><code>${esc(t)}</code><span class="small muted">${esc(S.schema.tables[t]?.grain || "")}</span></th>
        <td>${cols.map(c => `<code>${esc(c.split(".")[1])}</code>${cmp.onlyInSql.includes(c) ? ` <span class="warn-t small">sources 에 없음</span>` : ""}`).join(" ")}</td><td class="src">SQL 추출</td></tr>`;
    }).join("");
    body = `<table class="t lt"><thead><tr><th>항목</th><th>내용</th><th class="src">출처</th></tr></thead><tbody>
      ${colRows}
      <tr><th>테이블 결합</th><td>${lin.joins.length ? lin.joins.map(j => `<code>${esc(j.table)}</code> ON <code>${esc(j.on)}</code>`).join("<br>") : "JOIN 없음"}</td><td class="src">SQL 추출</td></tr>
      <tr><th>집계</th><td>${lin.aggregates.map(a => `<code>${esc(a)}</code>`).join(" ") || "—"}</td><td class="src">SQL 추출</td></tr>
      <tr><th>집계 주기</th><td>${text(e.period)}</td><td class="src">정의서 기재</td></tr>
      <tr><th>포함 기준</th><td>${text(e.filter)}</td><td class="src">정의서 기재</td></tr>
      <tr><th>제외 기준</th><td>${text(e.exclusion)}</td><td class="src">정의서 기재</td></tr>
      <tr><th>정의서 sources</th><td>${(m.sources || []).map(c => `<code>${esc(c)}</code>`).join(" ") || undef}
        ${cmp.onlyInDefinition.length ? `<p class="warn-t small">SQL 에서 찾지 못함: ${cmp.onlyInDefinition.map(esc).join(", ")}</p>` : ""}
        ${cmp.onlyInSql.length ? `<p class="warn-t small">SQL 에는 있으나 sources 에 없음: ${cmp.onlyInSql.map(esc).join(", ")}</p>` : ""}
        ${!cmp.onlyInDefinition.length && !cmp.onlyInSql.length ? `<p class="small muted">SQL 추출 결과와 일치</p>` : ""}</td><td class="src">정의서 기재</td></tr>
      <tr><th>산출 지표</th><td>${esc(m.name)} <code>${esc(m.id)}</code> — ${esc(C.formulaOf(m, months(m)))}</td><td class="src">정의서</td></tr>
      <tr><th>대시보드</th><td>${place.length ? place.join(", ") : "사용하지 않음"}</td><td class="src">dashboard.json</td></tr>
      ${m.breakdown?.sql ? `<tr><th>${esc(m.breakdown.title || "구성")} (상세 화면)</th><td>${C.lineageOf(m.breakdown.sql, S.schema).columns.map(c => `<code>${esc(c)}</code>`).join(" ")}<p class="small muted">지표 값이 아니라 지표 사전의 구성 표에만 쓰입니다.</p></td><td class="src">SQL 추출</td></tr>` : ""}
    </tbody></table>
    <details><summary>산출 SQL</summary><pre>${esc(m.sql)}</pre></details>
    ${m.breakdown?.sql ? `<details><summary>${esc(m.breakdown.title || "구성")} SQL</summary><pre>${esc(m.breakdown.sql)}</pre></details>` : ""}`;
  }
  el.innerHTML = `${pick}
    <section><h2>전체 흐름</h2><p class="small muted">원천 테이블과 지표 사이의 선은 산출 SQL 에 나오는 테이블로 그립니다. 지표를 누르면 선택됩니다. 테이블 사이의 관계는 <a href="erd.html">테이블 관계도(ERD)</a>를 봅니다.</p>${overviewSvg(m.id)}</section>
    <section><h2>${esc(m.name)}</h2>${body}</section>`;
  $("#lin-sel").addEventListener("change", ev => { location.hash = `#lineage/${encodeURIComponent(ev.target.value)}`; });
}

// ── 화면 전환 ─────────────────────────────────────────
function route() {
  const [page, id] = location.hash.slice(1).split("/");
  S.page = ["dashboard", "dictionary", "lineage", "guide"].includes(page) ? page : "dashboard";
  if (id) S.sel = decodeURIComponent(id);
  render();
  if (id) window.scrollTo(0, 0);
}

function render() {
  document.querySelectorAll(".menu a").forEach(a => a.classList.toggle("on", a.dataset.page === S.page));
  document.querySelectorAll(".menu a").forEach(a => a.toggleAttribute("aria-current", a.dataset.page === S.page));
  for (const p of ["dashboard", "dictionary", "lineage", "guide"]) $(`#page-${p}`).hidden = p !== S.page;
  document.querySelectorAll("[data-month]").forEach(x => x.textContent = `기준월 ${S.month}`);
  const st = $("#engine");
  st.textContent = S.statusText;
  st.className = `status ${S.status}`;
  if (S.page === "dashboard") renderDashboard();
  if (S.page === "dictionary") renderDictionary();
  if (S.page === "lineage") renderLineage();
}

function setStatus(status, text) { S.status = status; S.statusText = text; render(); }

$("#month").innerHTML = MONTHS.map(m => `<option value="${m}"${m === S.month ? " selected" : ""}>${m}</option>`).join("");
$("#month").addEventListener("change", e => { S.month = e.target.value; render(); });
$("#q").addEventListener("input", e => { S.q = e.target.value; renderList(); });
window.addEventListener("hashchange", route);

(async () => {
  try {
    S.schema = await loadJson("schema.json");
    await loadMetrics();
    try { S.dash = await loadJson("dashboard.json"); } catch (err) { S.dashError = err.message; }
    route();
    setStatus("loading", "데이터 불러오는 중");
    await startEngine();
    let done = 0;
    for (const m of S.metrics) {
      setStatus("loading", `산출 중 ${++done}/${S.metrics.length}`);
      await seriesOf(m.id);
    }
    const failed = S.metrics.filter(m => S.series[m.id]?.error).length;
    setStatus(failed ? "warn" : "ready", failed ? `산출 오류 ${failed}건` : `지표 ${S.metrics.length}개 산출 완료`);
    document.body.dataset.ready = "1";
  } catch (err) {
    setStatus("error", `불러오기 실패: ${err.message}`);
    document.body.dataset.ready = "error";
  }
})();
