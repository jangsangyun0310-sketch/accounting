-- 월말결산서 내역 줄 (2026-12-02): 교구 특별회계 결산서 양식처럼 통장마다 정해진 내역 줄
--   해 중간(예: 10월 중순)에 시작한 성당: 전년도 이월금 · 줄마다 개시 전 누계를 한 번 적어 그 해 결산서를 맞춘다
--   예) 본당발전기금 수입: 발전기금 · 재산조성비 · 수입이자 · 기타 / 지출: 관리 운영비 · 재산세 · 기타
-- 거래는 입력할 때 그 통장의 내역 줄 하나를 고른다 (tx_items). 고르지 않은 거래는 결산서가 내용 글자로 짐작한다.
-- 거래 표는 마감 후 잠기므로 고른 줄은 따로 둔다 → 마감한 날도 내역만 고칠 수 있다 (금액·통장·날짜는 그대로 잠김).
CREATE TABLE account_items (
  id         INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  direction  TEXT    NOT NULL CHECK (direction IN ('IN', 'OUT')),
  name       TEXT    NOT NULL CHECK (length(trim(name)) > 0 AND length(name) <= 30),
  sort_order INTEGER NOT NULL DEFAULT 0,
  -- 운영 개시일 전 누계: 그 해 1월 1일부터 개시일 전날까지 이 줄에 쌓인 금액 (개시한 해의 결산서 전월누계에만 더한다)
  opening_amount INTEGER NOT NULL DEFAULT 0
                 CHECK (typeof(opening_amount) = 'integer' AND opening_amount >= 0 AND opening_amount <= 1000000000000),
  updated_at TEXT    NOT NULL,
  updated_by TEXT    NOT NULL
);
-- 개시한 해의 전년도 이월금 (전년도 12월 잔액). NULL = 적지 않음 → 개시일 잔액을 전년도 이월금으로 본다.
-- 초기잔액 = 전년도 이월금 + 개시 전 수입 누계 − 개시 전 지출 누계 여야 결산서가 맞는다 (화면이 확인)
ALTER TABLE accounts ADD COLUMN carry_in INTEGER
  CHECK (carry_in IS NULL OR (typeof(carry_in) = 'integer' AND carry_in >= 0 AND carry_in <= 1000000000000));

CREATE INDEX ix_account_items_account ON account_items (account_id, direction, sort_order);

CREATE TABLE tx_items (
  tx_id      INTEGER PRIMARY KEY REFERENCES transactions (id) ON DELETE CASCADE,
  item_id    INTEGER NOT NULL REFERENCES account_items (id) ON DELETE CASCADE,
  updated_at TEXT    NOT NULL,
  updated_by TEXT    NOT NULL
);
CREATE INDEX ix_tx_items_item ON tx_items (item_id);

-- 외래키 설정과 상관없이: 거래 · 내역 줄 · 통장이 지워지면 이어진 것도 지운다
CREATE TRIGGER trg_tx_items_tx_ad AFTER DELETE ON transactions
BEGIN DELETE FROM tx_items WHERE tx_id = OLD.id; END;
CREATE TRIGGER trg_tx_items_item_ad AFTER DELETE ON account_items
BEGIN DELETE FROM tx_items WHERE item_id = OLD.id; END;
CREATE TRIGGER trg_account_items_account_ad AFTER DELETE ON accounts
BEGIN DELETE FROM account_items WHERE account_id = OLD.id; END;
