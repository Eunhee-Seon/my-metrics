# -*- coding: utf-8 -*-
"""data/ 의 parquet 6개로 my_data.db(SQLite)를 만든다. 앱은 계속 data/ 를 읽는다 — 이 DB는 따로 쓰는 사본이다.

    python tools/build_my_data_db.py                    # data/ → my_data.db
    python tools/build_my_data_db.py --out 다른.db

설계(타입 · 기본 키 · 외래 키 · STRICT · CHECK)는 tools/my_data_schema.sql 에 있다.

1. 넣기 전에 parquet 을 DuckDB 로 조회해, 기본 키 중복과 외래 키가 가리키는 값이 상대 테이블에 있는지 센다.
2. 외래 키 검사를 끈 채 넣는다. 기본 키 · NOT NULL · CHECK · 타입을 어기면 그 자리에서 멈춘다.
3. 다 넣은 뒤 PRAGMA foreign_key_check 로 외래 키를 어기는 행을 테이블마다 센다.
4. 임시 파일에 먼저 만들고, 테이블마다 행 수가 원본과 같을 때만 my_data.db 와 바꿔 끼운다.
   외래 키 위반은 행을 지우거나 고치지 않고 그대로 두고 표로 알린다
   (applicants.hired_emp_id 6건 — 2025-12 마감 공고 입사자가 employees 에 아직 없다).
   이 DB 에서 PRAGMA foreign_keys = ON 을 켜고 그 6행을 고치려 하면 거부된다.
"""
import argparse
import os
import sqlite3

import duckdb

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCHEMA = os.path.join(HERE, "tools", "my_data_schema.sql")
DATA = os.path.join(HERE, "data")

ORDER = ["employees", "job_openings", "attendance", "payroll", "reviews", "applicants"]   # 부모 테이블부터

PK = {
    "employees": ["emp_id"],
    "attendance": ["emp_id", "work_date"],
    "payroll": ["pay_month", "emp_id", "pay_item"],
    "job_openings": ["opening_id"],
    "applicants": ["applicant_id"],
    "reviews": ["emp_id", "review_year"],
}
FK = [  # (자식, 컬럼, 부모, 부모 컬럼)
    ("attendance", "emp_id", "employees", "emp_id"),
    ("payroll", "emp_id", "employees", "emp_id"),
    ("reviews", "emp_id", "employees", "emp_id"),
    ("job_openings", "replaced_emp_id", "employees", "emp_id"),
    ("applicants", "opening_id", "job_openings", "opening_id"),
    ("applicants", "hired_emp_id", "employees", "emp_id"),
]


def precheck(dk):
    print("== 넣기 전 확인 (parquet)")
    for t, cols in PK.items():
        k = ", ".join(cols)
        dup, nul = dk.execute(f"SELECT (SELECT COUNT(*) FROM {t}) - (SELECT COUNT(*) FROM (SELECT DISTINCT {k} FROM {t})),"
                              f" (SELECT COUNT(*) FROM {t} WHERE {' OR '.join(c + ' IS NULL' for c in cols)})").fetchone()
        print(f"  기본 키 {t}({k}): 중복 {dup} · 빈 값 {nul}")
    for ch, c, pa, pc in FK:
        n, miss = dk.execute(f"SELECT COUNT({c}), COUNT({c}) FILTER (WHERE {c} NOT IN (SELECT {pc} FROM {pa})) FROM {ch}").fetchone()
        print(f"  외래 키 {ch}.{c} → {pa}.{pc}: 값 있는 행 {n:,} · 상대에 없는 행 {miss:,}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(HERE, "my_data.db"))
    a = ap.parse_args()

    dk = duckdb.connect()
    for t in ORDER:
        p = os.path.join(DATA, f"{t}.parquet").replace("\\", "/")
        dk.execute(f"CREATE VIEW {t} AS SELECT * FROM read_parquet('{p}')")
    precheck(dk)

    tmp = a.out + ".building"
    if os.path.exists(tmp):
        os.remove(tmp)
    con = sqlite3.connect(tmp)
    con.execute("PRAGMA foreign_keys = OFF")
    con.executescript(open(SCHEMA, encoding="utf-8").read())

    src = {}
    for t in ORDER:
        cols = [r[1] for r in con.execute(f"PRAGMA table_info({t})")]
        # 날짜는 'YYYY-MM-DD' 문자로, 나머지는 그대로. NULL 은 NULL.
        types = dict(dk.execute(f"SELECT column_name, column_type FROM (DESCRIBE {t})").fetchall())
        sel = ", ".join(f"strftime({c}, '%Y-%m-%d')" if types[c] == "DATE" else c for c in cols)
        rows = dk.execute(f"SELECT {sel} FROM {t}").fetchall()
        src[t] = len(rows)
        try:
            con.executemany(f"INSERT INTO {t} ({','.join(cols)}) VALUES ({','.join('?' * len(cols))})", rows)
        except sqlite3.IntegrityError as e:
            con.close(); os.remove(tmp)
            raise SystemExit(f"[{t}] 기본 키 · NOT NULL · CHECK · 타입(STRICT)을 어기는 행이 있어 멈췄습니다: {e}")
    con.commit()

    viol = {t: 0 for t in ORDER}
    for t, _rowid, _parent, _fkid in con.execute("PRAGMA foreign_key_check"):
        viol[t] += 1
    db = {t: con.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in ORDER}
    con.close()

    print("\n== 만든 뒤")
    print(f"  {'테이블':14} {'원본 행':>9} {'DB 행':>9} {'외래 키 위반':>10}")
    for t in ORDER:
        print(f"  {t:14} {src[t]:>9,} {db[t]:>9,} {viol[t]:>10,}")

    if any(src[t] != db[t] for t in ORDER):
        os.remove(tmp)
        raise SystemExit("행 수가 원본과 달라 바꿔 끼우지 않았습니다. 예전 DB 는 그대로입니다.")
    os.replace(tmp, a.out)
    print(f"\n{a.out} 를 만들었습니다." + (" 외래 키 위반 행은 지우지 않고 그대로 두었습니다." if any(viol.values()) else ""))


if __name__ == "__main__":
    main()
