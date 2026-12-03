import Stripe from 'stripe';
import { z } from 'zod';
import { addMonths, monthlyCreditStatement, PLAN_CREDITS, purchasedCreditStatement, type Plan } from './credits';
import { ApiError } from './errors';
import type { Env, UserRow } from './types';

export interface SubscriptionSnapshot {
  id: string; userId: string; customerId: string; plan: Plan; interval: 'month'|'year'; status: string;
  periodStart: number; periodEnd: number; hasPaymentMethod: boolean;
}
interface InvoiceSnapshot { id: string; plan: Plan; interval: 'month' | 'year'; amountPaid: number; periodStart: number; periodEnd: number; billingReason: string }
const pricesSchema = z.object({ starter: z.object({ month: z.string().startsWith('price_'), year: z.string().startsWith('price_') }), pro: z.object({ month: z.string().startsWith('price_'), year: z.string().startsWith('price_') }), max: z.object({ month: z.string().startsWith('price_'), year: z.string().startsWith('price_') }) });
const CREDIT_PACK_CENTS = 990;
const CREDIT_PACK_CREDITS = 400;
export function configuredPrices(env: Env) {
  try { return pricesSchema.parse(JSON.parse(env.STRIPE_PRICES ?? '{}')); } catch { return null; }
}
function pricePlan(env: Env, priceId: string | undefined) {
  const prices = configuredPrices(env);
  if (!prices || !priceId) return null;
  for (const plan of Object.keys(PLAN_CREDITS) as Plan[]) {
    for (const interval of ['month', 'year'] as const) {
      if (prices[plan][interval] === priceId) return { plan, interval };
    }
  }
  return null;
}
export const singleVideoEnabled = (env: Env) => !!(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET && /^price_[A-Za-z0-9_]+$/.test(env.STRIPE_SINGLE_VIDEO_PRICE ?? ''));
export const creditPackEnabled = (env: Env) => !!(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET && /^price_[A-Za-z0-9_]+$/.test(env.STRIPE_CREDIT_PACK_PRICE ?? ''));
export const billingEnabled = (env: Env) => !!(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET && configuredPrices(env));
function stripeClient(env: Env) {
  if (!(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET)) throw new ApiError(503, 'Billing is being configured. Please try again later.', 'BILLING_UNAVAILABLE');
  return new Stripe(env.STRIPE_SECRET_KEY!, { httpClient: Stripe.createFetchHttpClient(), maxNetworkRetries: 2, timeout: 20_000 });
}
const objectId = (value: string | { id: string } | null | undefined) => typeof value === 'string' ? value : value?.id;

export async function verifyStripeEvent(raw: string, signature: string, secret: string) {
  const stripe = new Stripe('sk_test_signature_verification', { httpClient: Stripe.createFetchHttpClient() });
  return stripe.webhooks.constructEventAsync(raw, signature, secret, 300, Stripe.createSubtleCryptoProvider());
}

/** Receives the canonical subscription fetched from Stripe, never client input.
 * Event recording and all related credit grants commit in a single transaction. */
export async function applySubscriptionEvent(db: D1Database, eventId: string, eventType: string, subscription: SubscriptionSnapshot, invoice?: InvoiceSnapshot, eventCreated = 0) {
  if (await db.prepare('SELECT id FROM stripe_events WHERE id=?').bind(eventId).first()) return;
  const user = await db.prepare('SELECT * FROM users WHERE id=?').bind(subscription.userId).first<UserRow>();
  if (!user) throw new Error('Stripe subscription references an unknown user');
  if (user.stripe_customer_id && user.stripe_customer_id !== subscription.customerId) throw new Error('Stripe customer does not match this user');
  // A delayed deletion of an old subscription must not overwrite a newer one.
  if (user.subscription_id && user.subscription_id !== subscription.id && (['active', 'trialing', 'past_due', 'unpaid'].includes(user.subscription_status) || subscription.status === 'canceled')) {
    await db.prepare('INSERT INTO stripe_events (id,type,processed_at) VALUES (?,?,?) ON CONFLICT(id) DO NOTHING').bind(eventId, eventType, new Date().toISOString()).run();
    return;
  }
  const now = new Date().toISOString();
  const statements = [
    db.prepare('INSERT INTO stripe_events (id,type,processed_at) VALUES (?,?,?) ON CONFLICT(id) DO NOTHING').bind(eventId, eventType, now),
    db.prepare(`UPDATE users SET stripe_customer_id=?,subscription_id=?,subscription_status=?,subscription_interval=?,plan=?,period_start=?,period_end=?,billing_event_created=?
      WHERE id=? AND billing_event_created<=?`)
      .bind(subscription.customerId, subscription.id, subscription.status, subscription.interval, subscription.plan, subscription.periodStart, subscription.periodEnd, eventCreated, user.id, eventCreated),
  ];
  const eligibleInvoice = eventType === 'invoice.paid' && invoice && invoice.amountPaid > 0 && subscription.status === 'active'
    && ['subscription_create', 'subscription_cycle', 'subscription_update'].includes(invoice.billingReason)
    && invoice.periodStart === subscription.periodStart && invoice.periodEnd > invoice.periodStart;
  if (eligibleInvoice && invoice) {
    // The invoice is the paid entitlement. The live subscription may already
    // have changed plans by the time a delayed webhook arrives.
    const allowance = PLAN_CREDITS[invoice.plan];
    statements.push(monthlyCreditStatement(db, user.id, allowance, `${subscription.id}:${invoice.periodStart}`));
    statements.push(db.prepare(`UPDATE users SET trial_used=1,monthly_credits=?,paid_period_start=?,paid_period_end=?,refill_index=1,next_refill_at=?
      WHERE id=? AND (paid_period_start IS NULL OR paid_period_start<?)`)
      .bind(allowance, invoice.periodStart, invoice.periodEnd, invoice.interval === 'year' ? addMonths(invoice.periodStart, 1) : null, user.id, invoice.periodStart));
  }
  await db.batch(statements);
}

export async function applyAnnualRefills(db: D1Database, userId: string, now = Math.floor(Date.now() / 1000)) {
  // A missed cron catches up at most the eleven remaining grants in a paid year.
  for (let count = 0; count < 11; count++) {
    const user = await db.prepare('SELECT * FROM users WHERE id=?').bind(userId).first<UserRow>();
    if (!user || user.subscription_interval !== 'year' || user.subscription_status !== 'active' || !user.subscription_id
      || !user.paid_period_start || !user.paid_period_end || !user.next_refill_at
      || user.next_refill_at > now || user.next_refill_at >= user.paid_period_end || user.refill_index >= 12) return;
    const index = user.refill_index; const period = user.next_refill_at;
    const next = addMonths(user.paid_period_start, index + 1);
    await db.batch([
      // Guard against a concurrent webhook cancel/renewal between SELECT and batch.
      db.prepare(`INSERT INTO credit_ledger (id,user_id,amount,reason,external_key,created_at)
        SELECT ?,id,MAX(0,MIN(monthly_credits,monthly_credits*2-(credits-purchased_credits))),'Monthly subscription credits',?,?
        FROM users WHERE id=? AND subscription_status='active' AND subscription_interval='year' AND subscription_id=? AND next_refill_at=? AND paid_period_end>?
        ON CONFLICT(external_key) DO NOTHING`)
        .bind(crypto.randomUUID(), `grant:${user.subscription_id}:${period}`, new Date().toISOString(), user.id, user.subscription_id, period, period),
      db.prepare("UPDATE users SET refill_index=?,next_refill_at=? WHERE id=? AND subscription_status='active' AND subscription_id=? AND next_refill_at=?")
        .bind(index + 1, next < user.paid_period_end ? next : null, user.id, user.subscription_id, period),
    ]);
  }
}

async function subscriptionSnapshot(env: Env, stripe: Stripe, subscription: Stripe.Subscription): Promise<SubscriptionSnapshot | null> {
  const item = subscription.items.data[0];
  if (!item) return null;
  const matched = pricePlan(env, item.price.id);
  if (!matched || subscription.items.data.length !== 1) return null;
  const customerId = objectId(subscription.customer);
  if (!customerId) return null;
  const known = await env.DB.prepare('SELECT id FROM users WHERE stripe_customer_id=?').bind(customerId).first<{ id: string }>();
  const userId = subscription.metadata.userId ?? known?.id;
  if (!userId) return null;
  const hasPaymentMethod = !!subscription.default_payment_method;
  return { id: subscription.id, userId, customerId, ...matched, status: subscription.status, periodStart: item.current_period_start, periodEnd: item.current_period_end, hasPaymentMethod };
}

export async function processStripeEvent(env: Env, event: Stripe.Event) {
  if (await env.DB.prepare('SELECT id FROM stripe_events WHERE id=?').bind(event.id).first()) return;
  const stripe = stripeClient(env);
  const asyncFailure = event.type === 'checkout.session.async_payment_failed';
  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded' || asyncFailure) {
    // Treat the signed payload only as an identifier; fulfillment uses Stripe's canonical state.
    const session = await stripe.checkout.sessions.retrieve((event.data.object as Stripe.Checkout.Session).id);
    if (asyncFailure) {
      await releaseFailedCheckout(env.DB, event, session);
      return;
    }
    if (session.mode === 'payment') {
      if (session.metadata?.purchaseType === 'credit_pack') await fulfillCreditPack(env, stripe, event, session);
      else await fulfillSingleVideo(env, stripe, event, session);
      return;
    }
  }
  let subscriptionId: string | undefined; let invoice: Stripe.Invoice | undefined;
  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    const session = event.data.object as Stripe.Checkout.Session;
    if (session.mode === 'subscription' && session.status === 'complete') subscriptionId = objectId(session.subscription);
  } else if (event.type.startsWith('customer.subscription.')) {
    subscriptionId = (event.data.object as Stripe.Subscription).id;
  } else if (['invoice.paid', 'invoice.payment_failed', 'invoice.payment_action_required'].includes(event.type)) {
    invoice = event.data.object as Stripe.Invoice;
    subscriptionId = objectId(invoice.parent?.subscription_details?.subscription);
  }
  if (!subscriptionId) {
    await env.DB.prepare('INSERT INTO stripe_events (id,type,processed_at) VALUES (?,?,?) ON CONFLICT(id) DO NOTHING').bind(event.id, event.type, new Date().toISOString()).run(); return;
  }
  // Fetch current state: Stripe can deliver lifecycle events out of order.
  const subscription = await stripe.subscriptions.retrieve(subscriptionId);
  const snapshot = await subscriptionSnapshot(env, stripe, subscription);
  if (!snapshot) {
    await env.DB.prepare('INSERT INTO stripe_events (id,type,processed_at) VALUES (?,?,?) ON CONFLICT(id) DO NOTHING').bind(event.id, event.type, new Date().toISOString()).run(); return;
  }
  let invoiceSnapshot: InvoiceSnapshot | undefined;
  if (invoice && event.type === 'invoice.paid') {
    // Prefer the actual non-proration subscription line's period.
    const line = invoice.lines.data.find(line => line.parent?.type === 'subscription_item_details'
      && line.parent.subscription_item_details?.subscription === subscriptionId && !line.parent.subscription_item_details.proration);
    const paidPrice = pricePlan(env, line ? objectId(line.pricing?.price_details?.price) : undefined);
    if (line && paidPrice) invoiceSnapshot = { id: invoice.id, ...paidPrice, amountPaid: invoice.amount_paid, billingReason: invoice.billing_reason ?? '', periodStart: line.period.start, periodEnd: line.period.end };
  }
  await applySubscriptionEvent(env.DB, event.id, event.type, snapshot, invoiceSnapshot, event.created);
}

async function withCheckoutLease(env: Env, userId: string, prepare: (user: UserRow, now: number) => Promise<{ url: string }>) {
  const now = Math.floor(Date.now() / 1000);
  const leaseUntil = now + 300;
  const lease = await env.DB.prepare('UPDATE users SET checkout_lease=? WHERE id=? AND checkout_lease<? RETURNING id').bind(leaseUntil, userId, now).first();
  if (!lease) throw new ApiError(409, 'A checkout is already being prepared. Please try again shortly.');
  try {
    const user = await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(userId).first<UserRow>();
    if (!user) throw new ApiError(401, 'Please sign in to continue.', 'AUTH_REQUIRED');
    return await prepare(user, now);
  } finally {
    await env.DB.prepare('UPDATE users SET checkout_lease=0 WHERE id=? AND checkout_lease=?').bind(userId, leaseUntil).run();
  }
}

async function checkoutCustomer(db: D1Database, stripe: Stripe, user: UserRow) {
  if (user.stripe_customer_id) return user.stripe_customer_id;
  const customer = await stripe.customers.create(
    { email: user.email, metadata: { userId: user.id } },
    { idempotencyKey: `cmv-customer:${user.id}` },
  );
  await db.prepare('UPDATE users SET stripe_customer_id=? WHERE id=? AND stripe_customer_id IS NULL').bind(customer.id, user.id).run();
  return customer.id;
}

const checkoutLedgerKey = (sessionId: string) => `checkout:${sessionId}`;

function oneTimeLedger(purchaseType: string | null | undefined) {
  if (purchaseType === 'credit_pack') return 'credit_ledger';
  if (purchaseType === 'single_video') return 'single_video_ledger';
  return null;
}

async function releaseFailedCheckout(db: D1Database, event: Stripe.Event, session: Stripe.Checkout.Session) {
  const recordEvent = db.prepare('INSERT INTO stripe_events (id,type,processed_at) VALUES (?,?,?) ON CONFLICT(id) DO NOTHING')
    .bind(event.id, event.type, new Date().toISOString());
  const ledger = oneTimeLedger(session.metadata?.purchaseType);
  const userId = session.client_reference_id;
  const customerId = objectId(session.customer);
  if (session.mode !== 'payment' || session.status !== 'complete' || session.payment_status !== 'unpaid'
    || !ledger || !userId || userId !== session.metadata?.userId || !customerId) {
    await recordEvent.run();
    return;
  }
  // 保留会话 ID 参与下一笔结账的幂等键，只解除当前失败付款的等待状态。
  await db.batch([
    recordEvent,
    db.prepare(`UPDATE users SET checkout_expires_at=0
      WHERE id=? AND stripe_customer_id=? AND checkout_session_id=?
      AND NOT EXISTS (SELECT 1 FROM ${ledger} WHERE external_key=? AND user_id=?)`)
      .bind(userId, customerId, session.id, checkoutLedgerKey(session.id), userId),
  ]);
}

async function reusableCheckout(
  db: D1Database, stripe: Stripe, user: UserRow, now: number, mode: 'subscription' | 'payment',
  matches: (session: Stripe.Checkout.Session) => boolean,
) {
  if (!user.checkout_session_id || !user.checkout_expires_at) return null;
  const existing = await stripe.checkout.sessions.retrieve(user.checkout_session_id);
  if (existing.status === 'open') {
    if (existing.url && user.checkout_expires_at > now && matches(existing)) return { url: existing.url };
    await stripe.checkout.sessions.expire(existing.id);
    return null;
  }
  if (existing.status !== 'complete') return null;
  if (existing.mode === 'payment') {
    const ledger = oneTimeLedger(existing.metadata?.purchaseType ?? user.checkout_plan);
    if (ledger && await db.prepare(`SELECT id FROM ${ledger} WHERE external_key=? AND user_id=?`).bind(checkoutLedgerKey(existing.id), user.id).first()) return null;
    if (existing.payment_status === 'no_payment_required') return null;
    // 已完成的异步付款可能超过 Checkout 期限，等待成功或失败回调解除。
  } else if (mode !== 'subscription' || user.checkout_expires_at <= now) return null;
  throw new ApiError(409, 'Your payment is processing. Refresh your account in a moment.');
}

export async function createCheckout(env: Env, user: UserRow, plan: Plan, interval: 'month' | 'year') {
  if (!billingEnabled(env)) throw new ApiError(503, 'Billing is being configured. Please try again later.', 'BILLING_UNAVAILABLE');
  const stripe = stripeClient(env);
  const prices = configuredPrices(env)!;
  return withCheckoutLease(env, user.id, async (current, now) => {
    if (['active', 'trialing', 'past_due', 'unpaid'].includes(current.subscription_status)) throw new ApiError(409, 'Manage your existing subscription in the billing portal.', 'SUBSCRIPTION_EXISTS');
    const reuse = await reusableCheckout(env.DB, stripe, current, now, 'subscription',
      existing => current.checkout_plan === plan && current.checkout_interval === interval && existing.metadata?.billingPolicy === 'no_trial_v1');
    if (reuse) return reuse;
    const customerId = await checkoutCustomer(env.DB, stripe, current);
    const active = await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 100 });
    if (active.has_more || active.data.some(item => ['active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'paused'].includes(item.status))) throw new ApiError(409, 'Manage your existing billing history in the billing portal.', 'SUBSCRIPTION_EXISTS');
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription', customer: customerId, client_reference_id: current.id,
      line_items: [{ price: prices[plan][interval], quantity: 1 }], payment_method_collection: 'always', allowed_payment_method_types: ['card'],
      subscription_data: { metadata: { userId: current.id, plan, interval } },
      metadata: { userId: current.id, billingPolicy: 'no_trial_v1' }, success_url: `${env.APP_URL}/studio?billing=success`, cancel_url: `${env.APP_URL}/pricing?billing=canceled`,
      expires_at: now + 1800,
    }, { idempotencyKey: `cmv-checkout:${current.id}:${plan}:${interval}:${current.checkout_session_id ?? 'first'}:${Math.floor(now / 1800)}` });
    if (!session.url) throw new Error('Stripe did not return a checkout URL');
    await env.DB.prepare('UPDATE users SET checkout_session_id=?,checkout_expires_at=?,checkout_plan=?,checkout_interval=? WHERE id=?').bind(session.id, session.expires_at, plan, interval, current.id).run();
    return { url: session.url };
  });
}
async function fulfillSingleVideo(env: Env, stripe: Stripe, event: Stripe.Event, session: Stripe.Checkout.Session) {
  const recordEvent = () => env.DB.prepare('INSERT INTO stripe_events (id,type,processed_at) VALUES (?,?,?) ON CONFLICT(id) DO NOTHING').bind(event.id, event.type, new Date().toISOString());
  if (!singleVideoEnabled(env) || session.mode !== 'payment' || session.status !== 'complete' || session.payment_status !== 'paid'
    || session.currency !== 'usd' || session.amount_total !== 500 || session.metadata?.purchaseType !== 'single_video'
    || !session.client_reference_id || session.client_reference_id !== session.metadata.userId) {
    await recordEvent().run(); return;
  }
  const customerId = objectId(session.customer);
  const user = await env.DB.prepare('SELECT * FROM users WHERE id=? AND stripe_customer_id=?').bind(session.client_reference_id, customerId ?? '').first<UserRow>();
  if (!user || !customerId) { await recordEvent().run(); return; }
  const lines = await stripe.checkout.sessions.listLineItems(session.id, { limit: 2 });
  const item = lines.data[0];
  if (lines.has_more || lines.data.length !== 1 || item.quantity !== 1 || !item.price || item.price.id !== env.STRIPE_SINGLE_VIDEO_PRICE
    || item.price.currency !== 'usd' || item.price.unit_amount !== 500 || item.price.type !== 'one_time') {
    await recordEvent().run(); return;
  }
  await env.DB.batch([
    recordEvent(),
    env.DB.prepare(`INSERT INTO single_video_ledger(id,user_id,amount,reason,external_key,created_at)
      SELECT ?,id,1,'Single video purchase',?,? FROM users WHERE id=? AND stripe_customer_id=?
      ON CONFLICT(external_key) DO NOTHING`)
      .bind(crypto.randomUUID(), checkoutLedgerKey(session.id), new Date().toISOString(), user.id, customerId),
    env.DB.prepare('UPDATE users SET checkout_expires_at=0 WHERE id=? AND checkout_session_id=?').bind(user.id, session.id),
  ]);
}

function matchesCreditPackPrice(price: Stripe.Price | null | undefined, env: Env) {
  return !!price && price.id === env.STRIPE_CREDIT_PACK_PRICE && price.type === 'one_time'
    && price.currency === 'usd' && price.unit_amount === CREDIT_PACK_CENTS;
}

async function fulfillCreditPack(env: Env, stripe: Stripe, event: Stripe.Event, session: Stripe.Checkout.Session) {
  const recordEvent = env.DB.prepare('INSERT INTO stripe_events (id,type,processed_at) VALUES (?,?,?) ON CONFLICT(id) DO NOTHING')
    .bind(event.id, event.type, new Date().toISOString());
  const userId = session.client_reference_id;
  const customerId = objectId(session.customer);
  if (!creditPackEnabled(env) || session.status !== 'complete' || session.payment_status !== 'paid'
    || session.currency !== 'usd' || session.amount_total !== CREDIT_PACK_CENTS
    || !userId || userId !== session.metadata?.userId || !customerId) {
    await recordEvent.run();
    return;
  }
  const user = await env.DB.prepare('SELECT id FROM users WHERE id=? AND stripe_customer_id=?').bind(userId, customerId).first();
  if (!user) {
    await recordEvent.run();
    return;
  }
  const lines = await stripe.checkout.sessions.listLineItems(session.id, { limit: 2 });
  const item = lines.data[0];
  if (lines.has_more || lines.data.length !== 1 || item.quantity !== 1 || !matchesCreditPackPrice(item.price, env)) {
    await recordEvent.run();
    return;
  }
  // 同一个结账会话可能收到多个不同的事件，账本用会话 ID 去重。
  await env.DB.batch([
    recordEvent,
    purchasedCreditStatement(env.DB, userId, CREDIT_PACK_CREDITS, 'Credit pack purchase', checkoutLedgerKey(session.id)),
    env.DB.prepare('UPDATE users SET checkout_expires_at=0 WHERE id=? AND checkout_session_id=?').bind(userId, session.id),
  ]);
}

type OneTimePurchase = 'single_video' | 'credit_pack';

async function createOneTimeCheckout(env: Env, user: UserRow, purchaseType: OneTimePurchase, priceId: string) {
  const stripe = stripeClient(env);
  return withCheckoutLease(env, user.id, async (current, now) => {
    const isCreditPack = purchaseType === 'credit_pack';
    if (isCreditPack) {
      const price = await stripe.prices.retrieve(priceId);
      if (!price.active || !matchesCreditPackPrice(price, env)) throw creditPackUnavailable();
    }
    const reuse = await reusableCheckout(env.DB, stripe, current, now, 'payment',
      existing => current.checkout_plan === purchaseType && (!isCreditPack
        || (existing.mode === 'payment' && existing.metadata?.purchaseType === purchaseType
          && existing.metadata.priceId === priceId && existing.client_reference_id === current.id
          && existing.metadata.userId === current.id && objectId(existing.customer) === current.stripe_customer_id)));
    if (reuse) return reuse;
    const customerId = await checkoutCustomer(env.DB, stripe, current);
    const bucket = Math.floor(now / 1800);
    // 同一重试时间段的请求参数保持一致，且预留 Stripe 要求的至少 30 分钟有效期。
    const expiresAt = isCreditPack ? (bucket + 2) * 1800 + 30 : now + 1800;
    const key = isCreditPack ? `cmv-credit-pack:${current.id}:${priceId}` : `cmv-video:${current.id}`;
    const session = await stripe.checkout.sessions.create({
      mode: 'payment', customer: customerId, client_reference_id: current.id,
      line_items: [{ price: priceId, quantity: 1 }], adaptive_pricing: { enabled: false },
      ...(isCreditPack ? { currency: 'usd' } : {}),
      metadata: { userId: current.id, purchaseType, ...(isCreditPack ? { priceId } : {}) },
      success_url: `${env.APP_URL}/studio?billing=success`, cancel_url: `${env.APP_URL}/pricing?billing=canceled`, expires_at: expiresAt,
    }, { idempotencyKey: `${key}:${current.checkout_session_id ?? 'first'}:${bucket}` });
    if (!session.url) throw new Error('Stripe did not return a checkout URL');
    await env.DB.prepare('UPDATE users SET checkout_session_id=?,checkout_expires_at=?,checkout_plan=?,checkout_interval=NULL WHERE id=?')
      .bind(session.id, session.expires_at, purchaseType, current.id).run();
    return { url: session.url };
  });
}

export async function createSingleVideoCheckout(env: Env, user: UserRow) {
  if (!singleVideoEnabled(env)) throw new ApiError(503, 'Single video purchases are being configured. Please try again later.', 'BILLING_UNAVAILABLE');
  return createOneTimeCheckout(env, user, 'single_video', env.STRIPE_SINGLE_VIDEO_PRICE!);
}

const creditPackUnavailable = () => new ApiError(503, 'Credit pack purchases are being configured. Please try again later.', 'BILLING_UNAVAILABLE');

export async function createCreditPackCheckout(env: Env, user: UserRow) {
  if (!creditPackEnabled(env)) throw creditPackUnavailable();
  return createOneTimeCheckout(env, user, 'credit_pack', env.STRIPE_CREDIT_PACK_PRICE!);
}

export async function createBillingPortal(env: Env, user: UserRow) {
  const stripe = stripeClient(env);
  if (!user.stripe_customer_id) throw new ApiError(400, 'Choose a plan before opening the billing portal.');
  const session = await stripe.billingPortal.sessions.create({
    customer: user.stripe_customer_id,
    return_url: `${env.APP_URL}/studio`,
    ...(env.STRIPE_PORTAL_CONFIGURATION ? { configuration: env.STRIPE_PORTAL_CONFIGURATION } : {}),
  });
  return { url: session.url };
}

export async function refillAnnualSubscribers(env: Env) {
  const now = Math.floor(Date.now() / 1000);
  const due = await env.DB.prepare("SELECT * FROM users WHERE subscription_interval='year' AND subscription_status='active' AND next_refill_at<=? ORDER BY next_refill_at LIMIT 100").bind(now).all<UserRow>();
  for (const user of due.results) {
    try {
      // Reconcile against Stripe before an annual grant; missed cancellation
      // webhooks must not issue credits for an inactive subscription.
      const stripe = stripeClient(env);
      const live = await stripe.subscriptions.retrieve(user.subscription_id!);
      const snapshot = await subscriptionSnapshot(env, stripe, live);
      if (!snapshot) continue;
      await applySubscriptionEvent(env.DB, `sync:${live.id}:${now}`, 'scheduled.sync', snapshot, undefined, now);
      await applyAnnualRefills(env.DB, user.id, now);
    } catch (error) { console.error('Annual credit sync failed', { userId: user.id, type: error instanceof Error ? error.name : 'Unknown' }); }
  }
}
