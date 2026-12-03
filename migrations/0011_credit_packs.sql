-- 历史余额、流水与外部幂等键原样保留，新增的购买部分默认为零。
ALTER TABLE users ADD COLUMN purchased_credits INTEGER NOT NULL DEFAULT 0 CHECK(purchased_credits BETWEEN 0 AND credits);
ALTER TABLE credit_ledger ADD COLUMN purchased_grant INTEGER NOT NULL DEFAULT 0 CHECK(purchased_grant BETWEEN 0 AND MAX(0,amount));

-- 只记录实际用到的购买积分。没有这条记录的扣款（包括迁移前的记录）全部来自原有余额。
CREATE TABLE IF NOT EXISTS purchased_credit_debits (
  debit_id TEXT PRIMARY KEY REFERENCES credit_ledger(id), amount INTEGER NOT NULL CHECK(amount>0)
);
CREATE TRIGGER IF NOT EXISTS purchased_debit_no_update BEFORE UPDATE ON purchased_credit_debits
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_LEDGER'); END;
CREATE TRIGGER IF NOT EXISTS purchased_debit_no_delete BEFORE DELETE ON purchased_credit_debits
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_LEDGER'); END;

DROP TRIGGER credit_balance_apply;
CREATE TRIGGER IF NOT EXISTS credit_balance_apply AFTER INSERT ON credit_ledger
BEGIN
  -- 原有余额先花。按扣款前的余额计算购买部分，与主流水和余额更新同时提交。
  INSERT INTO purchased_credit_debits(debit_id,amount)
    SELECT NEW.id,-NEW.amount-(credits-purchased_credits) FROM users
    WHERE id=NEW.user_id AND NEW.amount<0 AND -NEW.amount>credits-purchased_credits;
  UPDATE users SET credits=credits+NEW.amount,
    purchased_credits=purchased_credits+NEW.purchased_grant
      -COALESCE((SELECT amount FROM purchased_credit_debits WHERE debit_id=NEW.id),0)
    WHERE id=NEW.user_id;
END;
