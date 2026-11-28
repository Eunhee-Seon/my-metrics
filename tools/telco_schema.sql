-- telco.db 설계 — csv/ 의 CSV 12개를 직접 읽어 확인한 뒤 정했다.
--
-- 타입      ID · 날짜 · 일시 · 월은 TEXT, 정수 · 금액은 INTEGER, 소수는 REAL, true/false 는 INTEGER 1/0
-- STRICT    모든 테이블. 선언한 타입과 다른 값(숫자 칸의 글자 등)을 거절한다 (SQLite 3.37 이상)
-- 날짜 형식  CHECK 로 YYYY-MM-DD · YYYY-MM-DD HH:MM:SS · YYYY-MM 만 받는다. SQLite 는 날짜를 글자로 비교하므로
--           형식이 하나여야 비교 결과가 날짜 순서와 같다
-- 빈 칸     NULL 로 넣는다. 빈 칸이 있던 다섯 컬럼만 NULL 을 허용한다
--           (customers.visitor_id · customers.campaign_id · customers.churn_date · sessions.campaign_id · csat_survey.comment)
-- 기본 키    테이블마다 하나 (usage_monthly · ad_spend · experiment_assignments 는 두 컬럼 묶음 = 그 테이블의 그레인)
-- 외래 키    11개. 설문 → 문의는 (ticket_id, customer_id), 퍼널 → 세션은 (session_id, visitor_id) 두 컬럼으로 건다
--           — 지금 데이터에서 전부 같은 값이고, 앞으로 어긋난 값이 들어오면 DB 가 막게 하려고
-- 걸지 않음  visitor_id → 방문자: «방문자 1명 = 1행» 테이블이 CSV 에 없다 (13번째 테이블을 지어내지 않는다)
--
-- 외래 키 검사 설정(PRAGMA foreign_keys)은 DB 파일에 저장되지 않는다. 데이터를 넣거나 고치는 연결마다 켠다.

CREATE TABLE campaigns (
  campaign_id         TEXT PRIMARY KEY,
  campaign_name       TEXT NOT NULL,
  acquisition_channel TEXT NOT NULL,
  objective           TEXT NOT NULL,
  start_date          TEXT NOT NULL CHECK (start_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  end_date            TEXT NOT NULL CHECK (end_date   GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  target_segment      TEXT NOT NULL,
  total_budget        INTEGER NOT NULL
) STRICT;

CREATE TABLE agents (
  agent_id         TEXT PRIMARY KEY,
  team             TEXT NOT NULL,
  hire_date        TEXT NOT NULL CHECK (hire_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  job_satisfaction REAL NOT NULL,
  burnout_score    REAL NOT NULL,
  training_hours   REAL NOT NULL,
  is_resigned      INTEGER NOT NULL CHECK (is_resigned IN (0,1))
) STRICT;

CREATE TABLE experiments (
  experiment_id      TEXT PRIMARY KEY,
  experiment_name    TEXT NOT NULL,
  hypothesis         TEXT NOT NULL,
  target_funnel_step TEXT NOT NULL,
  primary_metric     TEXT NOT NULL,
  guardrail_metric   TEXT NOT NULL,
  start_date         TEXT NOT NULL CHECK (start_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  end_date           TEXT NOT NULL CHECK (end_date   GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')
) STRICT;

CREATE TABLE customers (
  customer_id         TEXT PRIMARY KEY,
  customer_name       TEXT NOT NULL,
  visitor_id          TEXT UNIQUE,                                  -- 빈 칸 → NULL. 값이 있으면 고객마다 다르다
  signup_date         TEXT NOT NULL CHECK (signup_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  acquisition_channel TEXT NOT NULL,
  campaign_id         TEXT REFERENCES campaigns(campaign_id),      -- 빈 칸 → NULL
  plan_type           TEXT NOT NULL,
  monthly_fee         INTEGER NOT NULL,
  age_group           TEXT NOT NULL,
  region              TEXT NOT NULL,
  device_os           TEXT NOT NULL,
  is_churned          INTEGER NOT NULL CHECK (is_churned IN (0,1)),
  churn_date          TEXT CHECK (churn_date IS NULL OR churn_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')  -- 빈 칸 → NULL (해지 안 함)
) STRICT;

CREATE TABLE sessions (
  session_id          TEXT PRIMARY KEY,
  visitor_id          TEXT NOT NULL,
  session_date        TEXT NOT NULL CHECK (session_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  acquisition_channel TEXT NOT NULL,
  campaign_id         TEXT REFERENCES campaigns(campaign_id),      -- 빈 칸 → NULL
  device              TEXT NOT NULL,
  is_first_visit      INTEGER NOT NULL CHECK (is_first_visit IN (0,1)),
  duration_sec        INTEGER NOT NULL,
  UNIQUE (session_id, visitor_id)                                  -- funnel_events 의 두 컬럼 외래 키가 가리킬 곳
) STRICT;

CREATE TABLE support_tickets (
  ticket_id        TEXT PRIMARY KEY,
  customer_id      TEXT NOT NULL REFERENCES customers(customer_id),
  agent_id         TEXT NOT NULL REFERENCES agents(agent_id),
  created_date     TEXT NOT NULL CHECK (created_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  contact_channel  TEXT NOT NULL,
  ticket_category  TEXT NOT NULL,
  duration_min     INTEGER NOT NULL,
  resolution_hours REAL NOT NULL,
  status           TEXT NOT NULL,
  is_recontact     INTEGER NOT NULL CHECK (is_recontact IN (0,1)),
  UNIQUE (ticket_id, customer_id)                                  -- csat_survey 의 두 컬럼 외래 키가 가리킬 곳
) STRICT;

CREATE TABLE csat_survey (
  survey_id   TEXT PRIMARY KEY,
  ticket_id   TEXT NOT NULL UNIQUE,                                -- 문의 1건에 설문 최대 1건
  customer_id TEXT NOT NULL REFERENCES customers(customer_id),
  survey_date TEXT NOT NULL CHECK (survey_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  csat        INTEGER NOT NULL CHECK (csat BETWEEN 1 AND 5),
  nps         INTEGER NOT NULL CHECK (nps BETWEEN 0 AND 10),
  comment     TEXT,                                                -- 빈 칸 → NULL
  FOREIGN KEY (ticket_id, customer_id) REFERENCES support_tickets(ticket_id, customer_id)
) STRICT;

CREATE TABLE usage_monthly (
  customer_id     TEXT NOT NULL REFERENCES customers(customer_id),
  year_month      TEXT NOT NULL CHECK (year_month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  data_gb         REAL NOT NULL,
  voice_min       INTEGER NOT NULL,
  sms_count       INTEGER NOT NULL,
  billing_amount  INTEGER NOT NULL,
  app_login_count INTEGER NOT NULL,
  service_count   INTEGER NOT NULL,
  is_active       INTEGER NOT NULL CHECK (is_active IN (0,1)),     -- 지금 데이터는 전부 1 (쓸 수 없는 컬럼)
  PRIMARY KEY (customer_id, year_month)
) STRICT;

CREATE TABLE voc (
  voc_id          TEXT PRIMARY KEY,                                -- V000001 (6자리). visitor_id(V0000001, 7자리)와 다른 체계
  customer_id     TEXT NOT NULL REFERENCES customers(customer_id),
  received_date   TEXT NOT NULL CHECK (received_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  contact_channel TEXT NOT NULL,
  voc_type        TEXT NOT NULL,
  voc_category    TEXT NOT NULL,
  content         TEXT NOT NULL,
  sentiment       TEXT NOT NULL
) STRICT;

CREATE TABLE ad_spend (
  campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id),
  spend_date  TEXT NOT NULL CHECK (spend_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  impressions INTEGER NOT NULL,
  clicks      INTEGER NOT NULL,
  spend       INTEGER NOT NULL,
  PRIMARY KEY (campaign_id, spend_date)
) STRICT;

CREATE TABLE funnel_events (
  event_id        TEXT PRIMARY KEY,
  visitor_id      TEXT NOT NULL,
  session_id      TEXT NOT NULL,
  event_timestamp TEXT NOT NULL CHECK (event_timestamp GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9]'),
  event_date      TEXT NOT NULL CHECK (event_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  funnel_step     TEXT NOT NULL,
  step_order      INTEGER NOT NULL,
  FOREIGN KEY (session_id, visitor_id) REFERENCES sessions(session_id, visitor_id)
) STRICT;

CREATE TABLE experiment_assignments (
  experiment_id TEXT NOT NULL REFERENCES experiments(experiment_id),
  visitor_id    TEXT NOT NULL,
  variant       TEXT NOT NULL CHECK (variant IN ('control','treatment')),
  assigned_at   TEXT NOT NULL CHECK (assigned_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  PRIMARY KEY (experiment_id, visitor_id)
) STRICT;
