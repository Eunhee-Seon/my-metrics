# -*- coding: utf-8 -*-
"""csv/ 폴더의 CSV 12개로 telco.db(SQLite)를 만든다.

    python tools/build_telco_db.py                 # csv/ → telco.db
    python tools/build_telco_db.py --csv 다른폴더 --out 다른.db

설계(타입 · 빈 칸 → NULL · 기본 키 · 외래 키 · STRICT · CHECK)는 tools/telco_schema.sql 에 있다.
CSV의 컬럼이 바뀌면 그 파일을 먼저 고친다. true/false 컬럼은 이름이 is_ 로 시작한다고 보고 1/0 으로 바꾼다.

넣는 동안은 외래 키 검사를 끄고, 다 넣은 뒤 PRAGMA foreign_key_check 로 어긴 행을 테이블마다 센다.
임시 파일에 먼저 만들고, 행 수가 CSV 와 같고 외래 키 위반이 0 일 때만 telco.db 와 바꿔 끼운다.
위반이 있거나 도중에 실패하면 예전 telco.db 는 그대로 남는다.
DB Browser 같은 프로그램이 telco.db 를 열고 있으면 Windows 에서 교체가 실패할 수 있다 — 닫고 실행한다.
"""
import argparse
import csv
import os
import sqlite3
import sys

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCHEMA = os.path.join(HERE, "tools", "telco_schema.sql")   # 설계는 이 파일 하나에만 둔다

# 부모 테이블부터
ORDER = ["campaigns", "agents", "experiments", "customers", "sessions", "support_tickets",
         "csat_survey", "usage_monthly", "voc", "ad_spend", "funnel_events", "experiment_assignments"]

BOOL = {"true": 1, "false": 0}


def converter(col, sqltype):
    def conv(v):
        if v.strip() == "":
            return None                     # 빈 칸 → NULL
        if col.startswith("is_"):
            return BOOL[v.strip().lower()]  # true/false → 1/0 (다른 값이면 멈춘다)
        if sqltype == "INTEGER":
            return int(v)
        if sqltype == "REAL":
            return float(v)
        return v
    return conv


def load_table(con, table, path):
    types = {r[1]: r[2] for r in con.execute(f"PRAGMA table_info({table})")}
    with open(path, encoding="utf-8-sig", newline="") as f:
        rd = csv.reader(f)
        head = next(rd)
        if set(head) != set(types):
            missing, extra = set(types) - set(head), set(head) - set(types)
            raise SystemExit(f"[{table}] CSV 컬럼이 설계와 다릅니다. 없는 컬럼: {sorted(missing)} · 모르는 컬럼: {sorted(extra)}")
        convs = [converter(c, types[c]) for c in head]
        rows = []
        for n, r in enumerate(rd, start=2):
            try:
                rows.append(tuple(cv(v) for cv, v in zip(convs, r)))
            except (ValueError, KeyError) as e:
                raise SystemExit(f"[{table}] {n}번째 줄 값을 설계한 타입으로 바꾸지 못했습니다: {e}")
    sql = f"INSERT INTO {table} ({','.join(head)}) VALUES ({','.join('?' * len(head))})"
    try:
        con.executemany(sql, rows)
    except sqlite3.IntegrityError as e:
        raise SystemExit(f"[{table}] 기본 키 · NOT NULL · CHECK · 타입(STRICT)을 어기는 행이 있어 멈췄습니다: {e}")
    return len(rows)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--csv", default=os.path.join(HERE, "csv"))
    ap.add_argument("--out", default=os.path.join(HERE, "telco.db"))
    a = ap.parse_args()

    tmp = a.out + ".building"
    if os.path.exists(tmp):
        os.remove(tmp)
    con = sqlite3.connect(tmp)
    con.execute("PRAGMA foreign_keys = OFF")   # 넣는 동안은 끄고, 다 넣은 뒤 한꺼번에 센다
    con.executescript(open(SCHEMA, encoding="utf-8").read())

    csv_rows = {}
    try:
        for t in ORDER:
            path = os.path.join(a.csv, f"{t}.csv")
            if not os.path.exists(path):
                raise SystemExit(f"{path} 가 없습니다.")
            csv_rows[t] = load_table(con, t, path)
    except SystemExit:
        con.close()
        os.remove(tmp)
        print(f"{a.out} 는 바꾸지 않았습니다.", file=sys.stderr)
        raise
    con.commit()

    # 외래 키를 어기는 행: 테이블마다 몇 행인가 (한 행이 두 키를 어기면 한 번만 센다)
    bad = {t: set() for t in ORDER}
    example = {}
    for table, rowid, parent, _ in con.execute("PRAGMA foreign_key_check"):
        bad[table].add(rowid)
        if table not in example:
            row = con.execute(f"SELECT * FROM {table} WHERE rowid = ?", (rowid,)).fetchone()
            example[table] = f"{parent} 에 없는 값을 가리킴 — 예: {row[:4]}"
    fk_count = {t: len({r[0] for r in con.execute(f"PRAGMA foreign_key_list({t})")}) for t in ORDER}
    db_rows = {t: con.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in ORDER}
    ok = con.execute("PRAGMA integrity_check").fetchone()[0]
    con.close()

    print("| 테이블 | CSV 행 수 | DB 행 수 | 외래 키 | 외래 키를 어기는 행 |")
    print("|---|---:|---:|---:|---:|")
    for t in ORDER:
        print(f"| {t} | {csv_rows[t]:,} | {db_rows[t]:,} | {fk_count[t]} | {len(bad[t]):,} |")
    print(f"| 합계 | {sum(csv_rows.values()):,} | {sum(db_rows.values()):,} | {sum(fk_count.values())} | {sum(len(v) for v in bad.values()):,} |")
    print(f"\nintegrity_check: {ok}")

    passed = not any(bad.values()) and all(csv_rows[t] == db_rows[t] for t in ORDER) and ok == "ok"
    if passed:
        os.replace(tmp, a.out)   # 모든 검사를 통과한 뒤에만 바꿔 끼운다
        print(f"통과 — {a.out} 를 새로 만들었습니다 ({os.path.getsize(a.out) / 1e6:.1f} MB)")
        return
    for t, msg in example.items():
        print(f"  {t}: {msg}")
    os.remove(tmp)
    print(f"검사를 통과하지 못해 {a.out} 를 바꾸지 않았습니다. 예전 파일이 그대로 있습니다.")
    sys.exit(1)


if __name__ == "__main__":
    main()
