import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';
import { app } from '../worker/app';
import { applyAnnualRefills, applySubscriptionEvent, processStripeEvent } from '../worker/billing';
import type { Env } from '../worker/types';
import { makeDb, seedUser } from './backend-db';

async function setup() {
  const { db, sqlite } = makeDb();
  await seedUser(db, 'alice', 50);
  await seedUser(db, 'bob');
  await db.prepare("UPDATE users SET stripe_customer_id='cus_alice',checkout_session_id='cs_pack',checkout_expires_at=9999999999 WHERE id='alice'").run();
  await db.prepare("UPDATE users SET stripe_customer_id='cus_bob' WHERE id='bob'").run();
  const env = {
    DB: db, APP_URL: 'https://cmotionvideo.com', STRIPE_SECRET_KEY: 'sk_test_fixture',
    STRIPE_WEBHOOK_SECRET: 'whsec_fixture', STRIPE_CREDIT_PACK_PRICE: 'price_pack',
  } as Env;
  const session = {
    id: 'cs_pack', status: 'complete', mode: 'payment', payment_status: 'paid',
    amount_total: 990, currency: 'usd', customer: 'cus_alice', client_reference_id: 'alice',
    metadata: { purchaseType: 'credit_pack', userId: 'alice' },
  };
  const price = { id: 'price_pack', currency: 'usd', unit_amount: 990, type: 'one_time' };
  const lines = { object: 'list', has_more: false, data: [{ id: 'li_pack', quantity: 1, price }] };
  vi.stubGlobal('fetch', async (url: string) => {
    const path = new URL(url).pathname;
    if (path === '/v1/checkout/sessions/cs_pack') return Response.json(session);
    if (path === '/v1/checkout/sessions/cs_pack/line_items') return Response.json(lines);
    throw new Error(`Unexpected Stripe request ${path}`);
  });
  const event = (id: string, type = 'checkout.session.completed') => ({
    id, type, data: { object: { id: session.id, payment_status: 'paid', amount_total: 990 } },
  }) as Stripe.Event;
  const deliver = (id: string, type?: string) => processStripeEvent(env, event(id, type));
  const credits = (id = 'alice') => db.prepare('SELECT credits FROM users WHERE id=?').bind(id).first<number>('credits');
  return { db, sqlite, env, session, price, lines, event, deliver, credits };
}

afterEach(() => vi.unstubAllGlobals());

describe('credit pack fulfillment', () => {
  it('credits 400 purchased credits once across repeated and different event IDs', async () => {
    const { db, deliver, credits } = await setup();
    await Promise.all([deliver('evt_first'), deliver('evt_first'), deliver('evt_later', 'checkout.session.async_payment_succeeded')]);
    expect(await credits()).toBe(450);
    expect(await db.prepare("SELECT purchased_credits FROM users WHERE id='alice'").first('purchased_credits')).toBe(400);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM credit_ledger WHERE amount=400").first('n')).toBe(1);
    expect(await db.prepare('SELECT COUNT(*) AS n FROM stripe_events').first('n')).toBe(2);
    expect(await db.prepare("SELECT checkout_expires_at FROM users WHERE id='alice'").first('checkout_expires_at')).toBe(0);
  });

  it('waits for canonical payment and fulfills after a signed async success', async () => {
    const { env, session, deliver, event, credits } = await setup();
    session.payment_status = 'unpaid';
    await deliver('evt_unpaid');
    expect(await credits()).toBe(50);
    session.payment_status = 'paid';
    const now = Math.floor(Date.now() / 1000);
    const raw = JSON.stringify(event('evt_paid', 'checkout.session.async_payment_succeeded'));
    const hash = createHmac('sha256', env.STRIPE_WEBHOOK_SECRET!).update(`${now}.${raw}`).digest('hex');
    const response = await app.request('/api/billing/webhook', {
      method: 'POST', headers: { 'Stripe-Signature': `t=${now},v1=${hash}` }, body: raw,
    }, env);
    expect(response.status).toBe(200);
    expect(await credits()).toBe(450);
  });

  it('preserves a fulfilled pack if an out-of-order failed event shows unpaid', async () => {
    const { db, session, deliver, credits } = await setup();
    await deliver('evt_paid');
    session.payment_status = 'unpaid';
    await db.prepare("UPDATE users SET checkout_expires_at=9999999999 WHERE id='alice'").run();
    await deliver('evt_failed', 'checkout.session.async_payment_failed');
    expect(await credits()).toBe(450);
    expect(await db.prepare("SELECT checkout_expires_at FROM users WHERE id='alice'").first('checkout_expires_at')).toBe(9999999999);
  });

  it.each([
    ['still open', { status: 'open' }], ['unpaid', { payment_status: 'unpaid' }],
    ['payment not required', { payment_status: 'no_payment_required' }], ['wrong mode', { mode: 'setup' }],
    ['session currency', { currency: 'eur' }], ['session total', { amount_total: 991 }],
    ['mismatched metadata user', { metadata: { userId: 'bob', purchaseType: 'credit_pack' } }],
    ['mismatched customer', { customer: 'cus_bob' }],
    ['matching metadata for a different user', { client_reference_id: 'bob', metadata: { userId: 'bob', purchaseType: 'credit_pack' } }],
  ] as const)('rejects a canonical Checkout with %s', async (_, mismatch) => {
    const { session, deliver, credits } = await setup();
    Object.assign(session, mismatch);
    await deliver('evt_bad');
    expect(await credits()).toBe(50);
    expect(await credits('bob')).toBe(0);
  });

  it.each([
    { id: 'price_wrong' }, { unit_amount: 999 }, { currency: 'eur' }, { type: 'recurring' },
  ])('rejects a canonical line with an invalid Price (%o)', async mismatch => {
    const { price, deliver, credits } = await setup();
    Object.assign(price, mismatch);
    await deliver('evt_bad');
    expect(await credits()).toBe(50);
  });

  it.each(['quantity', 'multiple', 'paginated'] as const)('rejects an invalid line count or %s', async invalid => {
    const { lines, deliver, credits } = await setup();
    if (invalid === 'quantity') lines.data[0].quantity = 2;
    if (invalid === 'multiple') lines.data.push({ ...lines.data[0], id: 'li_more' });
    if (invalid === 'paginated') lines.has_more = true;
    await deliver('evt_bad');
    expect(await credits()).toBe(50);
  });

  it('rolls back the Stripe event if the credit ledger insert fails', async () => {
    const { db, sqlite, deliver, credits } = await setup();
    sqlite.exec("CREATE TRIGGER fail_ledger BEFORE INSERT ON credit_ledger WHEN NEW.amount=400 BEGIN SELECT RAISE(ABORT, 'test credit failure'); END");
    await expect(deliver('evt_retry')).rejects.toThrow('test credit failure');
    expect(await credits()).toBe(50);
    expect(await db.prepare("SELECT id FROM stripe_events WHERE id='evt_retry'").first()).toBeNull();
    sqlite.exec('DROP TRIGGER fail_ledger');
    await deliver('evt_retry');
    expect(await credits()).toBe(450);
  });

  it('keeps purchased credits outside the annual plan rollover cap', async () => {
    const { db, deliver, credits } = await setup();
    const start = Date.parse('2026-01-31T12:00:00Z') / 1000;
    const end = Date.parse('2027-01-31T12:00:00Z') / 1000;
    await applySubscriptionEvent(db, 'evt_annual', 'invoice.paid', {
      id: 'sub_alice', userId: 'alice', customerId: 'cus_alice', plan: 'starter', status: 'active',
      interval: 'year', periodStart: start, periodEnd: end, hasPaymentMethod: true,
    }, {
      id: 'in_alice', plan: 'starter', interval: 'year', amountPaid: 16680,
      periodStart: start, periodEnd: end, billingReason: 'subscription_create',
    });
    await deliver('evt_pack');
    await applyAnnualRefills(db, 'alice', Date.parse('2026-02-28T12:00:00Z') / 1000);
    expect(await credits()).toBe(3400);
  });
});
