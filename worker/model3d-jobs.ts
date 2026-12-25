import type { WorkflowStep } from 'cloudflare:workers';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { MODEL3D_COST, parseScene, type Model3dJob } from '../shared/model3d';
import { rateLimit } from './auth';
import { creditStatement } from './credits';
import { ApiError } from './errors';
import { generateModel3d } from './model3d-provider';
import type { ApiEnv, Env } from './types';

export const MODEL3D_PREFIX = 'model3d_';
const inputSchema = z.object({
  prompt: z.string().trim().min(3).max(800),
  idempotencyKey: z.string().min(8).max(100).regex(/^[A-Za-z0-9_-]+$/),
  previousId: z.string().min(1).max(100).optional(),
}).strict();

type Row = Pick<Model3dJob, 'id' | 'prompt' | 'cost' | 'status'> & {
  user_id: string; previous_id: string | null; scene: string | null;
  error: string | null; created_at: string;
};

function publicJob(row: Row): Model3dJob {
  return {
    id: row.id, prompt: row.prompt, createdAt: row.created_at, cost: row.cost, status: row.status,
    ...(row.previous_id ? { previousId: row.previous_id } : {}),
    ...(row.scene ? { scene: parseScene(JSON.parse(row.scene)) } : {}),
    ...(row.error ? { error: row.error } : {}),
  };
}

async function previousScene(db: D1Database, userId: string, id: string) {
  const scene = await db.prepare("SELECT scene FROM model3d_jobs WHERE id=? AND user_id=? AND status='completed'")
    .bind(id, userId).first<string>('scene');
  if (!scene) throw new ApiError(404, 'Completed 3D model not found.', 'NOT_FOUND');
  return parseScene(JSON.parse(scene));
}

// 每笔退款只恢复这次实际动用的购买积分。任务状态与流水一起提交，超时和完成只能有一个生效。
async function refund(db: D1Database, id: string, error: string, guard: { queuedOnly?: boolean; cutoff?: string } = {}) {
  const now = new Date().toISOString();
  const [update] = await db.batch([
    db.prepare(`UPDATE model3d_jobs SET status='failed',error=?,updated_at=?
      WHERE id=? AND status IN ('queued','running') AND (?=0 OR status='queued')
        AND (? IS NULL OR updated_at<?)`)
      .bind(error, now, id, guard.queuedOnly ? 1 : 0, guard.cutoff ?? null, guard.cutoff ?? null),
    db.prepare(`INSERT INTO credit_ledger (id,user_id,amount,reason,external_key,created_at,purchased_grant)
      SELECT ?,j.user_id,-d.amount,'Failed 3D model refund',?,?,COALESCE(p.amount,0) FROM model3d_jobs j
      JOIN credit_ledger d ON d.user_id=j.user_id AND d.external_key=? AND d.amount<0
      LEFT JOIN purchased_credit_debits p ON p.debit_id=d.id
      WHERE j.id=? AND j.status='failed' ON CONFLICT(external_key) DO NOTHING`)
      .bind(crypto.randomUUID(), `refund:${id}`, now, `job:${id}`, id),
  ]);
  return update.meta.changes > 0;
}

async function create(env: Env, userId: string, input: z.infer<typeof inputSchema>): Promise<Model3dJob> {
  const { prompt, previousId, idempotencyKey } = input;
  const lookup = async () => {
    const row = await env.DB.prepare('SELECT * FROM model3d_jobs WHERE user_id=? AND idempotency_key=?')
      .bind(userId, idempotencyKey).first<Row>();
    if (!row) return null;
    if (row.prompt !== prompt || row.previous_id !== (previousId ?? null)) {
      throw new ApiError(409, 'This request key was used for a different model.', 'IDEMPOTENCY_CONFLICT');
    }
    return publicJob(row);
  };
  const existing = await lookup();
  if (existing) return existing;
  if (!env.APIMART_API_KEY) throw new ApiError(503, '3D generation is currently unavailable.', 'AI_UNAVAILABLE');
  if (previousId) await previousScene(env.DB, userId, previousId);
  const cost = previousId ? MODEL3D_COST.edit : MODEL3D_COST.create;
  const id = MODEL3D_PREFIX + crypto.randomUUID();
  const now = new Date().toISOString();
  try {
    // 唯一请求键先占位，积分不足整批回滚。3D 不使用单视频次数。
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO model3d_jobs (id,user_id,prompt,previous_id,cost,status,idempotency_key,created_at,updated_at)
        VALUES (?,?,?,?,?,'queued',?,?,?)`).bind(id, userId, prompt, previousId ?? null, cost, idempotencyKey, now, now),
      creditStatement(env.DB, userId, -cost, previousId ? '3D model edit' : '3D model generation', `job:${id}`, false),
    ]);
  } catch (error) {
    if (String(error).includes('INSUFFICIENT_CREDITS')) {
      throw new ApiError(402, `This 3D model needs ${cost} credits. Buy a credit pack or choose a subscription.`, 'INSUFFICIENT_CREDITS');
    }
    const concurrent = await lookup();
    if (concurrent) return concurrent;
    throw error;
  }
  try {
    await env.GENERATION.create({ id, params: { jobId: id } });
  } catch {
    // 创建的响应可能丢失，先确认实际工作流，再决定是否退款。
    let state = 'unknown';
    try { state = (await (await env.GENERATION.get(id)).status()).status; } catch { /* 再检查数据库是否已开始。 */ }
    if (['errored', 'terminated', 'unknown', 'complete'].includes(state)) {
      const message = '3D generation could not start. Your credits were returned.';
      if (await refund(env.DB, id, message, { queuedOnly: true })) throw new ApiError(503, message, 'GENERATION_UNAVAILABLE');
    }
    const stored = await lookup();
    if (stored) return stored;
  }
  return { id, prompt, createdAt: now, cost, status: 'queued', ...(previousId ? { previousId } : {}) };
}

export const model3dRoutes = new Hono<ApiEnv>();
model3dRoutes.post('/api/models3d', bodyLimit({ maxSize: 8192, onError: c => c.json({ error: 'Request too large.' }, 413) }), async c => {
  const parsed = inputSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new ApiError(400, 'Describe your 3D model in 3 to 800 characters.', 'INVALID_INPUT');
  const userId = c.get('user')!.id;
  if (!await rateLimit(c.env.DB, `models3d:${userId}`, 10, 60)) throw new ApiError(429, 'Please wait before submitting more 3D models.', 'RATE_LIMITED');
  return c.json(await create(c.env, userId, parsed.data), 202);
});
model3dRoutes.get('/api/models3d', async c => {
  const rows = await c.env.DB.prepare('SELECT * FROM model3d_jobs WHERE user_id=? ORDER BY created_at DESC,rowid DESC LIMIT 30')
    .bind(c.get('user')!.id).all<Row>();
  return c.json({ jobs: rows.results.map(publicJob) });
});
model3dRoutes.get('/api/models3d/:id', async c => {
  const row = await c.env.DB.prepare('SELECT * FROM model3d_jobs WHERE user_id=? AND id=?')
    .bind(c.get('user')!.id, c.req.param('id')).first<Row>();
  if (!row) throw new ApiError(404, '3D model not found.', 'NOT_FOUND');
  return c.json(publicJob(row));
});

export async function executeModel3d(env: Env, step: Pick<WorkflowStep, 'do'>, id: string) {
  try {
    const scene = await step.do('Generate 3D model', { retries: { limit: 0, delay: '1 second' }, timeout: '5 minutes' }, async () => {
      // 在同一个不可重试的步骤里抢占并调用，工作流重放也不会二次计费。
      const job = await env.DB.prepare("UPDATE model3d_jobs SET status='running',updated_at=? WHERE id=? AND status='queued' RETURNING *")
        .bind(new Date().toISOString(), id).first<Row>();
      if (!job) return null;
      const previous = job.previous_id ? await previousScene(env.DB, job.user_id, job.previous_id) : undefined;
      return JSON.stringify(parseScene(await generateModel3d(env, job.prompt, previous)));
    });
    if (!scene) return { skipped: true };
    const saved = await step.do('Save 3D model', async () => {
      const result = await env.DB.prepare("UPDATE model3d_jobs SET status='completed',scene=?,updated_at=? WHERE id=? AND status='running'")
        .bind(scene, new Date().toISOString(), id).run();
      return result.meta.changes > 0;
    });
    return saved ? { jobId: id } : { skipped: true };
  } catch {
    await step.do('Refund failed 3D model', () => refund(env.DB, id, 'We could not create your 3D model. Your credits were returned.'));
    return { failed: true };
  }
}

export async function recoverStaleModels(env: Env, cutoff: string) {
  const stale = await env.DB.prepare("SELECT id FROM model3d_jobs WHERE status IN ('queued','running') AND updated_at<? LIMIT 100")
    .bind(cutoff).all<{ id: string }>();
  for (const { id } of stale.results) {
    if (await refund(env.DB, id, '3D generation timed out. Your credits were returned.', { cutoff })) {
      try { await (await env.GENERATION.get(id)).terminate(); } catch { /* 工作流可能已经结束。 */ }
    }
  }
}
