-- telco.db 확인 쿼리 (추가 교안 3 · 4단계)
-- 하나씩 드래그해서 고른 뒤 Ctrl+Enter 로 실행합니다. 전체 실행(Ctrl+Return)은 마지막 결과만 보여 줍니다.

-- ① 요금제별 고객 수와 해지 고객 수 → 5행, 첫 행 LTE기본 13,781 · 2,161
SELECT plan_type, COUNT(*) AS 고객_수, COUNT(churn_date) AS 해지_고객_수
FROM customers GROUP BY plan_type ORDER BY 고객_수 DESC;

-- ② 상담 팀별 문의 수 → 5행, 첫 행 요금팀 9,459
SELECT a.team, COUNT(*) AS 문의_수
FROM support_tickets t JOIN agents a ON a.agent_id = t.agent_id
GROUP BY a.team ORDER BY 문의_수 DESC;

-- ③ 외래 키 검사가 켜져 있는가 → 1
PRAGMA foreign_keys;

-- ④ 활성 고객 비율 2025-12 (정의서 SQL에서 DATE 키워드만 뺀 것) → 41395 · 42744
WITH base AS (
  SELECT c.customer_id, u.app_login_count
  FROM customers c
  LEFT JOIN usage_monthly u ON u.customer_id = c.customer_id AND u.year_month = '2025-12'
  WHERE c.signup_date <= '2025-12-31'
    AND (c.churn_date IS NULL OR c.churn_date > '2025-12-31')
)
SELECT COUNT(*) FILTER (WHERE app_login_count >= 8) AS numerator, COUNT(*) AS denominator
FROM base;
