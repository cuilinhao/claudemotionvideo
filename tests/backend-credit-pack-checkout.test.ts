import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';
import { app } from '../worker/app';
import { createSession } from '../worker/auth';
import type { Env } from '../worker/types';
import { makeDb, seedUser } from './backend-db';

const packPath = '/api/billing/checkout-credit-pack';
const videoPath = '/api/billing/checkout-single-video';
const subscriptionPath = '/api/billing/checkout';

async function setup() {
  const { db } = makeDb();
  await seedUser(db);
  const env = {
    DB: db, APP_URL: 'https://cmotionvideo.com', STRIPE_SECRET_KEY: 'sk_test_fixture',
    STRIPE_WEBHOOK_SECRET: 'whsec_fixture', STRIPE_CREDIT_PACK_PRICE: 'price_pack',
    STRIPE_SINGLE_VIDEO_PRICE: 'price_video',
    STRIPE_PRICES: JSON.stringify({
      starter: { month: 'price_sm', year: 'price_sy' },
      pro: { month: 'price_pm', year: 'price_py' },
      max: { month: 'price_mm', year: 'price_my' },
    }),
  } as Env;
  const cookie = `cmv_session=${await createSession(db, 'alice')}`;
  const price = { id: 'price_pack', active: true, unit_amount: 990, currency: 'usd', type: 'one_time' };
  const submissions: URLSearchParams[] = [];
  const sessions = new Map<string, Stripe.Checkout.Session>();
  const keys = new Map<string, string>();
  let customers = 0;
  let intentReads = 0;
  let beforePriceResponse: (() => Promise<void>) | undefined;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    const method = init.method ?? 'GET';
    if (path === '/v1/customers' && method === 'POST') {
      customers++;
      return Response.json({ id: 'cus_alice', object: 'customer' });
    }
    if (path === '/v1/prices/price_pack') {
      await beforePriceResponse?.();
      return Response.json(price);
    }
    if (path === '/v1/subscriptions') return Response.json({ object: 'list', data: [], has_more: false });
    if (path === '/v1/payment_intents/pi_pack') {
      intentReads++;
      return Response.json({ id: 'pi_pack', status: 'processing' });
    }
    if (path === '/v1/checkout/sessions' && method === 'POST') {
      const key = new Headers(init.headers).get('Idempotency-Key')!;
      const prior = keys.get(key);
      if (prior) return Response.json(sessions.get(prior));
      const submission = new URLSearchParams(String(init.body));
      submissions.push(submission);
      const id = `cs_${submissions.length}`;
      const mode = submission.get('mode');
      const purchaseType = submission.get('metadata[purchaseType]');
      const session = {
        id, object: 'checkout.session', url: `https://checkout.stripe.com/${id}`, status: 'open', mode,
        expires_at: Number(submission.get('expires_at')), customer: submission.get('customer'),
        client_reference_id: submission.get('client_reference_id'), currency: 'usd', payment_status: 'unpaid',
        amount_total: purchaseType === 'credit_pack' ? 990 : 500,
        payment_intent: purchaseType === 'credit_pack' ? 'pi_pack' : null,
        metadata: Object.fromEntries([...submission].filter(([field]) => field.startsWith('metadata['))
          .map(([field, value]) => [field.slice(9, -1), value])),
      } as Stripe.Checkout.Session;
      sessions.set(id, session);
      keys.set(key, id);
      return Response.json(session);
    }
    const sessionPath = /^\/v1\/checkout\/sessions\/(cs_\d+)(?:\/(expire|line_items))?$/.exec(path);
    if (sessionPath) {
      const session = sessions.get(sessionPath[1])!;
      if (sessionPath[2] === 'line_items') {
        return Response.json({ object: 'list', has_more: false, data: [{ quantity: 1, price }] });
      }
      if (sessionPath[2] === 'expire') Object.assign(session, { status: 'expired', url: null });
      return Response.json(session);
    }
    throw new Error(`Unexpected Stripe request ${method} ${path}`);
  });
  const post = (path = packPath, headers: Record<string, string> = {}, body?: object) => app.request(path, {
    method: 'POST',
    headers: { Origin: env.APP_URL, Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body && JSON.stringify(body),
  }, env);
  const buySubscription = () => post(subscriptionPath, {}, { plan: 'starter', interval: 'month' });
  const complete = (id: string, paid = true) => Object.assign(sessions.get(id)!, {
    status: 'complete', url: null, payment_status: paid ? 'paid' : 'unpaid',
  });
  const deliver = (id: string, type = 'checkout.session.completed', eventId = `evt_${id}`) => {
    const raw = JSON.stringify({ id: eventId, type, data: { object: { id } } });
    const time = Math.floor(Date.now() / 1000);
    const hash = createHmac('sha256', env.STRIPE_WEBHOOK_SECRET!).update(`${time}.${raw}`).digest('hex');
    return app.request('/api/billing/webhook', {
      method: 'POST', headers: { 'Stripe-Signature': `t=${time},v1=${hash}` }, body: raw,
    }, env);
  };
  return { db, env, post, buySubscription, complete, deliver, sessions, submissions, price,
    customerCount: () => customers, paymentIntentReads: () => intentReads,
    setBeforePriceResponse: (callback: () => Promise<void>) => { beforePriceResponse = callback; } };
}

afterEach(() => vi.unstubAllGlobals());

describe('credit pack Checkout API', () => {
  it('requires both a signed-in account and the site origin', async () => {
    const { post, submissions } = await setup();
    const unauthorized = await post(packPath, { Cookie: '' });
    expect(unauthorized.status).toBe(401);
    expect(await unauthorized.json()).toMatchObject({ code: 'AUTH_REQUIRED' });
    expect((await post(packPath, { Origin: 'https://example.com' })).status).toBe(403);
    expect(submissions).toHaveLength(0);
  });

  it('exposes pack availability separately from other billing options', async () => {
    const { env, post } = await setup();
    delete env.STRIPE_PRICES;
    delete env.STRIPE_SINGLE_VIDEO_PRICE;
    for (const path of ['/api/config', '/api/me']) {
      expect(await (await app.request(path, undefined, env)).json()).toMatchObject({
        creditPackEnabled: true, billingEnabled: false, singleVideoEnabled: false,
      });
    }
    env.STRIPE_CREDIT_PACK_PRICE = 'invalid';
    expect(await (await app.request('/api/config', undefined, env)).json()).toMatchObject({ creditPackEnabled: false });
    const response = await post();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'BILLING_UNAVAILABLE' });
  });

  it('starts one fixed-price one-time Checkout for the signed-in user', async () => {
    const { db, post, submissions } = await setup();
    await db.prepare("UPDATE users SET subscription_status='active' WHERE id='alice'").run();
    const response = await post(packPath, {}, { amount: 1, quantity: 2, credits: 900, userId: 'bob' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ url: 'https://checkout.stripe.com/cs_1' });
    const body = submissions[0];
    expect(Object.fromEntries(body)).toMatchObject({
      mode: 'payment', customer: 'cus_alice', client_reference_id: 'alice',
      'line_items[0][price]': 'price_pack', 'line_items[0][quantity]': '1',
      'metadata[userId]': 'alice', 'metadata[purchaseType]': 'credit_pack',
      'adaptive_pricing[enabled]': 'false',
    });
    expect(body.has('payment_intent_data[setup_future_usage]')).toBe(false);
    expect(await db.prepare("SELECT credits FROM users WHERE id='alice'").first('credits')).toBe(0);
  });

  it.each([{ unit_amount: 991 }, { currency: 'eur' }, { type: 'recurring' }, { active: false }])
    ('rejects an invalid configured Price before opening Checkout (%o)', async mismatch => {
      const { post, submissions, price } = await setup();
      Object.assign(price, mismatch);
      const response = await post();
      expect(response.status).toBe(503);
      expect(submissions).toHaveLength(0);
    });

  it('shares the billing rate limit with video and subscription', async () => {
    const { db, post, submissions } = await setup();
    await db.prepare("INSERT INTO rate_limits (key,count,expires_at) VALUES ('billing:alice',10,?)")
      .bind(Math.floor(Date.now() / 1000) + 60).run();
    expect((await post()).status).toBe(429);
    expect(submissions).toHaveLength(0);
  });

  it('uses the same lease so concurrent checkout requests cannot open multiple sessions', async () => {
    const { post, submissions, setBeforePriceResponse } = await setup();
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    setBeforePriceResponse(() => {
      entered.resolve();
      return resume.promise;
    });
    const first = post();
    try {
      await entered.promise;
      expect((await post(videoPath)).status).toBe(409);
    } finally {
      resume.resolve();
    }
    expect((await first).status).toBe(200);
    expect(submissions).toHaveLength(1);
  });

  it('reuses an open pack and expires open checkouts when switching products', async () => {
    const { post, buySubscription, sessions, customerCount } = await setup();
    expect(await (await post()).json()).toEqual({ url: 'https://checkout.stripe.com/cs_1' });
    expect(await (await post()).json()).toEqual({ url: 'https://checkout.stripe.com/cs_1' });
    expect(await (await post(videoPath)).json()).toEqual({ url: 'https://checkout.stripe.com/cs_2' });
    expect(sessions.get('cs_1')!.status).toBe('expired');
    expect(await (await buySubscription()).json()).toEqual({ url: 'https://checkout.stripe.com/cs_3' });
    expect(sessions.get('cs_2')!.status).toBe('expired');
    expect(await (await post()).json()).toEqual({ url: 'https://checkout.stripe.com/cs_4' });
    expect(sessions.get('cs_3')!.status).toBe('expired');
    expect(customerCount()).toBe(1);
  });

  it('waits across billing types for a paid pack to be credited, even after the Checkout deadline', async () => {
    const { db, post, complete, deliver, buySubscription, submissions } = await setup();
    expect((await post()).status).toBe(200);
    complete('cs_1');
    await db.prepare("UPDATE users SET checkout_expires_at=1 WHERE id='alice'").run();
    expect((await post()).status).toBe(409);
    expect((await post(videoPath)).status).toBe(409);
    expect((await buySubscription()).status).toBe(409);
    expect(submissions).toHaveLength(1);
    await deliver('cs_1');
    expect(await (await buySubscription()).json()).toEqual({ url: 'https://checkout.stripe.com/cs_2' });
  });

  it('lets a user buy a second pack after fulfillment', async () => {
    const { db, post, complete, deliver } = await setup();
    expect((await post()).status).toBe(200);
    complete('cs_1');
    await deliver('cs_1');
    expect(await (await post()).json()).toEqual({ url: 'https://checkout.stripe.com/cs_2' });
    complete('cs_2');
    await deliver('cs_2');
    expect(await db.prepare("SELECT credits FROM users WHERE id='alice'").first('credits')).toBe(800);
  });

  it('waits for asynchronous payment and accepts a signed terminal failure without PaymentIntent access', async () => {
    const { db, post, complete, deliver, paymentIntentReads } = await setup();
    expect((await post()).status).toBe(200);
    complete('cs_1', false);
    expect((await post()).status).toBe(409);
    expect((await deliver('cs_1', 'checkout.session.async_payment_failed')).status).toBe(200);
    expect((await deliver('cs_1', 'checkout.session.async_payment_failed')).status).toBe(200);
    expect(await db.prepare('SELECT COUNT(*) AS n FROM stripe_events').first('n')).toBe(1);
    expect(await db.prepare("SELECT credits FROM users WHERE id='alice'").first('credits')).toBe(0);
    expect(await (await post()).json()).toEqual({ url: 'https://checkout.stripe.com/cs_2' });
    complete('cs_2', false);
    expect((await deliver('cs_1', 'checkout.session.async_payment_failed', 'evt_delayed')).status).toBe(200);
    expect((await post()).status).toBe(409);
    expect(paymentIntentReads()).toBe(0);
  });

  it('keeps a paid pack pending until a separate success event credits it', async () => {
    const { db, post, complete, deliver } = await setup();
    expect((await post()).status).toBe(200);
    complete('cs_1');
    expect((await deliver('cs_1', 'checkout.session.async_payment_failed', 'evt_late_failure')).status).toBe(200);
    expect((await post()).status).toBe(409);
    expect(await db.prepare("SELECT credits FROM users WHERE id='alice'").first('credits')).toBe(0);
    expect((await deliver('cs_1', 'checkout.session.async_payment_succeeded')).status).toBe(200);
    expect(await (await post()).json()).toEqual({ url: 'https://checkout.stripe.com/cs_2' });
  });

  it('lets an existing subscriber purchase a pack after subscription Checkout completes', async () => {
    const { db, post, complete, buySubscription } = await setup();
    expect((await buySubscription()).status).toBe(200);
    complete('cs_1');
    await db.prepare("UPDATE users SET subscription_status='active' WHERE id='alice'").run();
    expect(await (await post()).json()).toEqual({ url: 'https://checkout.stripe.com/cs_2' });
  });
});
