import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { refundSpeech } from '../worker/audio';
import { creditStatement, grantMonthlyCredits, purchasedCreditStatement, refundJob } from '../worker/credits';
import { createJob } from '../worker/jobs';
import type { Env, UserRow } from '../worker/types';
import { makeDb, seedUser } from './backend-db';

function balance(db: D1Database) {
  return db.prepare("SELECT credits,purchased_credits FROM users WHERE id='alice'").first();
}

function buy(db: D1Database, key = 'checkout:one') {
  return purchasedCreditStatement(db, 'alice', 400, 'Credit pack', key).run();
}

describe('purchased credit accounting', () => {
  it('credits separate checkouts independently and counts each payment once', async () => {
    const { db } = makeDb();
    await seedUser(db, 'alice', 35);
    await Promise.all([buy(db), buy(db), buy(db, 'checkout:two')]);
    expect(await balance(db)).toEqual({ credits: 835, purchased_credits: 800 });
  });

  it.each([0, -1, 2.5, Number.MAX_SAFE_INTEGER + 1])('rejects a pack grant of %s', amount => {
    const { db } = makeDb();
    expect(() => purchasedCreditStatement(db, 'alice', amount, 'Credit pack', 'bad')).toThrow(/Invalid credit amount/);
  });

  it('tops up only the subscription balance at the rollover cap', async () => {
    const { db } = makeDb();
    await seedUser(db, 'alice', 2900);
    await buy(db);
    await grantMonthlyCredits(db, 'alice', 1500, 'first-month');
    await grantMonthlyCredits(db, 'alice', 1500, 'first-month');
    await grantMonthlyCredits(db, 'alice', 1500, 'next-month');
    expect(await balance(db)).toEqual({ credits: 3400, purchased_credits: 400 });
  });

  it('allocates concurrent debits in order and rolls back an overdrawn batch', async () => {
    const { db } = makeDb();
    await seedUser(db, 'alice', 70);
    await buy(db);
    const charges = await Promise.allSettled(['first', 'second'].map(key =>
      creditStatement(db, 'alice', -300, 'Generation', key).run()));
    expect(charges.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(await balance(db)).toEqual({ credits: 170, purchased_credits: 170 });
    await expect(db.batch([
      creditStatement(db, 'alice', -100, 'Edit', 'edit'),
      creditStatement(db, 'alice', -100, 'Voice', 'voice'),
    ])).rejects.toThrow(/INSUFFICIENT_CREDITS/);
    expect(await balance(db)).toEqual({ credits: 170, purchased_credits: 170 });
    await creditStatement(db, 'alice', -100, 'Edit', 'edit').run();
    expect(await balance(db)).toEqual({ credits: 70, purchased_credits: 70 });
  });

  it('refunds only the original purchased portion of a generated job, once, after another grant', async () => {
    const { db } = makeDb();
    await seedUser(db, 'alice', 50);
    await buy(db);
    const user = (await db.prepare("SELECT * FROM users WHERE id='alice'").first<UserRow>())!;
    const env = { DB: db, APIMART_API_KEY: 'fixture', GENERATION: { create: async () => ({}) } } as unknown as Env;
    const job = await createJob(env, user, {
      prompt: 'Local accounting fixture', aspect: '16:9', duration: 10, assetIds: [], idempotencyKey: 'pack-job',
    });
    expect(await balance(db)).toEqual({ credits: 370, purchased_credits: 370 });
    await grantMonthlyCredits(db, 'alice', 1500, 'month');
    await Promise.all([refundJob(db, job.jobId, 'Failed'), refundJob(db, job.jobId, 'Failed')]);
    expect(await balance(db)).toEqual({ credits: 1950, purchased_credits: 400 });
  });

  it('restores a mixed voice debit to its original sources after the rest of the pack is spent', async () => {
    const { db } = makeDb();
    await seedUser(db, 'alice', 8);
    await buy(db);
    await db.prepare("INSERT INTO projects(id,user_id,title,aspect,duration,created_at,updated_at) VALUES ('p','alice','Demo','16:9',10,'now','now')").run();
    await db.prepare("INSERT INTO speech_requests(id,user_id,project_id,request_hash,status,created_at,updated_at) VALUES ('v','alice','p','hash','running','now','now')").run();
    await creditStatement(db, 'alice', -20, 'Voiceover', 'speech:v').run();
    await creditStatement(db, 'alice', -388, 'Other', 'other').run();
    expect(await balance(db)).toEqual({ credits: 0, purchased_credits: 0 });
    const env = { DB: db } as Env;
    await Promise.all([refundSpeech(env, 'v'), refundSpeech(env, 'v')]);
    expect(await balance(db)).toEqual({ credits: 20, purchased_credits: 12 });
  });

  it('preserves legacy balances and debits in the production migration and makes new allocations immutable', () => {
    const sqlite = new DatabaseSync(':memory:');
    try {
      // 固定升级前的相关表，确保日后修改新库结构不会改变本测试的起点。
      sqlite.exec(`
        CREATE TABLE users (id TEXT PRIMARY KEY, credits INTEGER NOT NULL DEFAULT 0 CHECK(credits>=0));
        CREATE TABLE credit_ledger (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), amount INTEGER NOT NULL,
          reason TEXT NOT NULL, external_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL);
        CREATE TRIGGER credit_balance_apply AFTER INSERT ON credit_ledger
        BEGIN UPDATE users SET credits=credits+NEW.amount WHERE id=NEW.user_id; END;
        CREATE TRIGGER ledger_no_update BEFORE UPDATE ON credit_ledger BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_LEDGER'); END;
        INSERT INTO users VALUES ('alice',0);
        INSERT INTO credit_ledger VALUES ('grant','alice',100,'grant','legacy-grant','then'),('debit','alice',-80,'job','job:old','then');
      `);
      const before = sqlite.prepare('SELECT * FROM credit_ledger ORDER BY id').all();
      const migration = readFileSync(new URL('../migrations/0011_credit_packs.sql', import.meta.url), 'utf8');
      sqlite.exec(migration);
      expect(sqlite.prepare('SELECT credits,purchased_credits FROM users').get()).toEqual({ credits: 20, purchased_credits: 0 });
      expect(sqlite.prepare('SELECT id,user_id,amount,reason,external_key,created_at FROM credit_ledger ORDER BY id').all()).toEqual(before);
      const add = sqlite.prepare("INSERT INTO credit_ledger(id,user_id,amount,reason,external_key,created_at,purchased_grant) VALUES (?,'alice',?,'test',?,'now',?)");
      add.run('pack', 400, 'pack', 400);
      add.run('mixed', -100, 'job:mixed', 0);
      expect(sqlite.prepare('SELECT credits,purchased_credits FROM users').get()).toEqual({ credits: 320, purchased_credits: 320 });
      expect(() => sqlite.exec("UPDATE purchased_credit_debits SET amount=1 WHERE debit_id='mixed'")).toThrow(/IMMUTABLE_LEDGER/);
      expect(() => sqlite.exec("DELETE FROM purchased_credit_debits WHERE debit_id='mixed'")).toThrow(/IMMUTABLE_LEDGER/);
      expect(() => sqlite.exec("UPDATE credit_ledger SET amount=99 WHERE id='debit'")).toThrow(/IMMUTABLE_LEDGER/);
    } finally {
      sqlite.close();
    }
  });
});
