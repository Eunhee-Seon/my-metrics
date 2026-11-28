-- my_data.db 설계 (tools/build_my_data_db.py 가 읽는다)
-- 원본: data/*.parquet · 뜻: docs/데이터_사전.md · 관계: erd.html
-- STRICT: 선언한 타입이 아닌 값은 넣지 못한다. 날짜는 'YYYY-MM-DD' 문자, 지급월은 'YYYY-MM' 문자로 둔다.
-- 외래 키는 «데이터를 조회해 값이 이어지는 것을 확인한 관계»만 건다 (dept · job_family 는 분류값이라 걸지 않는다).

-- 직원 1명 (퇴사자 포함)
CREATE TABLE employees (
  emp_id               TEXT    NOT NULL PRIMARY KEY,
  dept                 TEXT    NOT NULL,
  job_family           TEXT    NOT NULL,
  grade                TEXT    NOT NULL CHECK (grade IN ('사원','대리','과장','차장','부장')),
  position             TEXT    NOT NULL CHECK (position IN ('팀원','팀장','본부장')),
  employment_type      TEXT    NOT NULL CHECK (employment_type IN ('정규직','계약직')),
  hire_date            TEXT    NOT NULL CHECK (hire_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  hire_source          TEXT    NOT NULL,
  career_years_at_hire INTEGER NOT NULL CHECK (career_years_at_hire >= 0),
  leave_date           TEXT             CHECK (leave_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),  -- 재직 중이면 NULL
  leave_reason         TEXT,                                                                                    -- 퇴사자만
  CHECK (leave_date IS NULL OR leave_date >= hire_date),
  CHECK ((leave_date IS NULL) = (leave_reason IS NULL))
) STRICT;

-- 직원 1명의 근무일(평일) 하루
CREATE TABLE attendance (
  emp_id         TEXT NOT NULL REFERENCES employees(emp_id),
  work_date      TEXT NOT NULL CHECK (work_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  work_type      TEXT NOT NULL CHECK (work_type IN ('근무','연차','병가')),
  regular_hours  REAL NOT NULL CHECK (regular_hours >= 0),
  overtime_hours REAL NOT NULL CHECK (overtime_hours >= 0),
  PRIMARY KEY (emp_id, work_date)
) STRICT;

-- 직원 1명의 한 달 급여 중 항목 1개 (직원 · 월마다 3행)
CREATE TABLE payroll (
  pay_month TEXT    NOT NULL CHECK (pay_month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  emp_id    TEXT    NOT NULL REFERENCES employees(emp_id),
  pay_item  TEXT    NOT NULL CHECK (pay_item IN ('기본급여','수당급여','기타급여')),
  amount    INTEGER NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (pay_month, emp_id, pay_item)
) STRICT;

-- 채용 공고 1건
CREATE TABLE job_openings (
  opening_id      TEXT NOT NULL PRIMARY KEY,
  dept            TEXT NOT NULL,
  job_family      TEXT NOT NULL,
  opening_type    TEXT NOT NULL CHECK (opening_type IN ('결원','증원')),
  open_date       TEXT NOT NULL CHECK (open_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  close_date      TEXT          CHECK (close_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),  -- 진행중이면 NULL
  status          TEXT NOT NULL CHECK (status IN ('채용완료','진행중','취소')),
  replaced_emp_id TEXT REFERENCES employees(emp_id),                                                   -- 결원 공고만
  CHECK (close_date IS NULL OR close_date >= open_date)
) STRICT;

-- 공고 1건에 대한 지원 1건
CREATE TABLE applicants (
  applicant_id TEXT NOT NULL PRIMARY KEY,
  opening_id   TEXT NOT NULL REFERENCES job_openings(opening_id),
  apply_date   TEXT NOT NULL CHECK (apply_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  source       TEXT NOT NULL,
  last_stage   TEXT NOT NULL CHECK (last_stage IN ('서류','1차면접','2차면접','처우협의','입사')),
  hired_emp_id TEXT REFERENCES employees(emp_id),   -- 입사자만. 2025-12 마감 공고 입사자 6명은 employees 에 없다
  CHECK ((last_stage = '입사') = (hired_emp_id IS NOT NULL))
) STRICT;

-- 직원 1명의 한 해 성과 평가
CREATE TABLE reviews (
  emp_id      TEXT    NOT NULL REFERENCES employees(emp_id),
  review_year INTEGER NOT NULL,
  rating      TEXT    NOT NULL CHECK (rating IN ('S','A','B','C')),
  PRIMARY KEY (emp_id, review_year)
) STRICT;
