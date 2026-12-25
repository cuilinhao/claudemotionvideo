import { z } from 'zod';
import { DEFAULT_MODEL, MODEL_IDS, isAnimationModel, type AnimationModel } from '../shared/models';
import { digest } from './auth';
import { generationCost, refundJob } from './credits';
import { ApiError } from './errors';
import type { Env, JobRow, ProjectRow, UserRow, VersionRow } from './types';

export const jobInputSchema = z.object({
  prompt: z.string().trim().min(3).max(10_000),
  aspect: z.enum(['16:9', '9:16', '1:1']), duration: z.union([z.literal(10), z.literal(15), z.literal(30)]),
  assetIds: z.array(z.string().min(1).max(100)).max(4).default([]),
  projectId: z.string().min(1).max(100).optional(), versionId: z.string().min(1).max(100).optional(),
  selectedShot: z.string().max(2000).optional(), idempotencyKey: z.string().min(8).max(100).regex(/^[A-Za-z0-9_-]+$/),
  // 保留字段缺省状态，让旧请求重试时仍能匹配原始请求哈希。
  model: z.enum(MODEL_IDS).optional(),
});
export type JobInput = z.infer<typeof jobInputSchema>;

// 旧版本是 version_ 加十六进制摘要。新模型使用独立且永久固定的前缀，
// 在原有 version_id 字段预留输出 ID，不改变任务 ID、支付流水或请求摘要。
const VERSION_PREFIX: Record<AnimationModel, string | null> = {
  'claude-opus-5-5': null, // 旧任务成功前没有版本 ID，完成后沿用 version_<摘要>。
  'claude-opus-5-6': 'version_o56_',
  'gpt-6.3-astra': 'version_g63_',
};

export function modelForVersion(versionId: string | null): AnimationModel {
  for (const model of MODEL_IDS) {
    const prefix = VERSION_PREFIX[model];
    if (prefix && versionId?.startsWith(prefix)) return model;
  }
  // 旧任务必须始终归属 5.5，不受当前默认模型的影响。
  return 'claude-opus-5-5';
}

function reserveVersionId(jobId: string, model: AnimationModel): string | null {
  const prefix = VERSION_PREFIX[model];
  return prefix ? prefix + jobId.slice(4) : null;
}

export const publicJob = (job: JobRow) => ({
  id: job.id, projectId: job.project_id, model: modelForVersion(job.version_id),
  status: job.status, progress: job.progress, ...(job.error ? { error: job.error } : {}),
  // 预留 ID 不能作为成片返回，失败时只用于识别原请求的模型。
  ...(job.status === 'completed' && job.version_id ? { versionId: job.version_id } : {}),
});

async function chargeResult(db: D1Database, job: JobRow) {
  const payment = await db.prepare('SELECT payment_type,charged_cost FROM generation_payments WHERE job_id=?').bind(job.id).first<{ payment_type: 'single_video' | 'credits'; charged_cost: number }>();
  return { jobId: job.id, projectId: job.project_id, model: modelForVersion(job.version_id), cost: payment?.charged_cost ?? job.cost, paymentType: payment?.payment_type ?? 'credits' as const };
}

export async function createJob(env: Env, user: UserRow, input: JobInput) {
  const requestHash = await digest(JSON.stringify(input));
  const existing = await env.DB.prepare('SELECT * FROM jobs WHERE user_id=? AND idempotency_key=?').bind(user.id, input.idempotencyKey).first<JobRow>();
  if (existing) {
    if (existing.request_hash !== requestHash) throw new ApiError(409, 'This request key has already been used for different work.', 'IDEMPOTENCY_CONFLICT');
    return chargeResult(env.DB, existing);
  }
  const tombstone = await env.DB.prepare('SELECT job_id FROM generation_payments WHERE user_id=? AND idempotency_key=?').bind(user.id, input.idempotencyKey).first();
  if (tombstone) throw new ApiError(409, 'This request key has already been used. Start a new request.', 'IDEMPOTENCY_CONFLICT');
  if (new Set(input.assetIds).size !== input.assetIds.length) throw new ApiError(400, 'Each image may appear only once.');
  let project: ProjectRow | null = null;
  if (input.projectId) {
    project = await env.DB.prepare('SELECT * FROM projects WHERE id=? AND user_id=?').bind(input.projectId, user.id).first<ProjectRow>();
    if (!project) throw new ApiError(404, 'Project not found.');
    if (project.aspect !== input.aspect || project.duration !== input.duration) throw new ApiError(400, 'Start a new project to change the aspect ratio or duration.', 'PROJECT_FORMAT_FIXED');
  }
  let previous: VersionRow | null = null;
  if (input.versionId) {
    if (!project) throw new ApiError(400, 'Choose the project for this version.');
    previous = await env.DB.prepare('SELECT * FROM versions WHERE id=? AND project_id=? AND user_id=?').bind(input.versionId, project.id, user.id).first<VersionRow>();
    if (!previous) throw new ApiError(404, 'Version not found.');
  }
  if (input.selectedShot && !previous) throw new ApiError(400, 'Shot edits require an existing version.');
  for (const id of input.assetIds) {
    if (!await env.DB.prepare('SELECT id FROM assets WHERE id=? AND user_id=?').bind(id, user.id).first()) throw new ApiError(404, 'Image not found.');
  }
  // 改稿默认沿用选中版本的模型。扣款时就固定本次选择，排队期间配置变化不影响任务。
  const model = input.model ?? (previous ? modelForVersion(previous.id) : env.APIMART_MODEL ?? DEFAULT_MODEL);
  if (!env.APIMART_API_KEY || !isAnimationModel(model)) throw new ApiError(503, 'AI generation is being configured. Please try again later.', 'AI_UNAVAILABLE');
  const previousAssets: string[] = previous ? JSON.parse(previous.asset_ids) : [];
  const cost = generationCost({ duration: input.duration, assetCount: input.assetIds.length, edit: !!previous, newAssetCount: input.assetIds.filter(id => !previousAssets.includes(id)).length });
  const id = `job_${(await digest(`${user.id}:${input.idempotencyKey}`)).slice(0, 48)}`;
  const projectId = project?.id ?? `project_${id.slice(4)}`;
  const now = new Date().toISOString();
  try {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO projects (id,user_id,title,aspect,duration,created_at,updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING')
        .bind(projectId, user.id, input.prompt.slice(0, 80), input.aspect, input.duration, now, now),
      // Select the payment inside the same transaction as both debit and job.
      // The request tombstone survives project deletion and prevents switching
      // payment sources from making a duplicate request payable again.
      env.DB.prepare(`INSERT INTO generation_payments(job_id,user_id,idempotency_key,request_hash,payment_type,charged_cost,created_at)
        SELECT ?,?,?,?,CASE WHEN ?=0 AND COALESCE((SELECT balance FROM single_video_balances WHERE user_id=?),0)>0 THEN 'single_video' ELSE 'credits' END,
        CASE WHEN ?=0 AND COALESCE((SELECT balance FROM single_video_balances WHERE user_id=?),0)>0 THEN 0 ELSE ? END,?`)
        .bind(id, user.id, input.idempotencyKey, requestHash, previous ? 1 : 0, user.id, previous ? 1 : 0, user.id, cost, now),
      env.DB.prepare(`INSERT INTO single_video_ledger(id,user_id,amount,reason,external_key,created_at)
        SELECT ?,user_id,-1,'Animation generation',?,? FROM generation_payments WHERE job_id=? AND payment_type='single_video'`)
        .bind(crypto.randomUUID(), `job:${id}`, now, id),
      env.DB.prepare(`INSERT INTO credit_ledger(id,user_id,amount,reason,external_key,created_at)
        SELECT ?,user_id,-charged_cost,?,?,? FROM generation_payments WHERE job_id=? AND payment_type='credits'`)
        .bind(crypto.randomUUID(), previous ? 'Animation edit' : 'Animation generation', `job:${id}`, now, id),
      // Keep the nominal legacy credit cost for compatibility with deployed
      // jobs CHECK(cost>0). generation_payments is the charged-cost authority.
      env.DB.prepare(`INSERT INTO jobs (id,user_id,project_id,prompt,aspect,duration,asset_ids,previous_version_id,selected_shot,cost,status,idempotency_key,request_hash,created_at,updated_at,version_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,'queued',?,?,?,?,?) ON CONFLICT(user_id,idempotency_key) DO NOTHING`)
        .bind(id, user.id, projectId, input.prompt, input.aspect, input.duration, JSON.stringify(input.assetIds), previous?.id ?? null, input.selectedShot ?? null, cost, input.idempotencyKey, requestHash, now, now, reserveVersionId(id, model)),
    ]);
  } catch (error) {
    if (String(error).includes('INSUFFICIENT_CREDITS')) throw new ApiError(402, previous ? `This edit needs ${cost} credits. Buy a credit pack or choose a subscription to continue.` : `Buy one video for $5, buy a credit pack, or choose a subscription to cover ${cost} credits.`, 'INSUFFICIENT_CREDITS');
    if (await env.DB.prepare('SELECT job_id FROM generation_payments WHERE job_id=?').bind(id).first() || await env.DB.prepare('SELECT id FROM credit_ledger WHERE external_key=?').bind(`job:${id}`).first()) {
      const concurrent = await env.DB.prepare('SELECT * FROM jobs WHERE id=? AND user_id=?').bind(id, user.id).first<JobRow>();
      if (concurrent && concurrent.request_hash === requestHash) return chargeResult(env.DB, concurrent);
      throw new ApiError(409, 'This request key has already been used. Start a new request.', 'IDEMPOTENCY_CONFLICT');
    }
    throw error;
  }
  const stored = await env.DB.prepare('SELECT * FROM jobs WHERE id=?').bind(id).first<JobRow>();
  if (!stored || stored.request_hash !== requestHash) throw new ApiError(409, 'This request key has already been used for different work.', 'IDEMPOTENCY_CONFLICT');
  if (stored.status === 'queued') {
    try { await env.GENERATION.create({ id, params: { jobId: id } }); }
    catch {
      try { const instance = await env.GENERATION.get(id); await instance.status(); }
      catch {
        await refundJob(env.DB, id, 'The generation service could not start. Your credits or purchased generation were returned.');
        throw new ApiError(503, 'The generation service could not start. Your credits or purchased generation were returned.', 'GENERATION_UNAVAILABLE');
      }
    }
  }
  return chargeResult(env.DB, stored);
}

export async function completeJob(db: D1Database, job: JobRow, result: { html: string; storyboard: string }) {
  const versionId = job.version_id ?? `version_${job.id.slice(4)}`;
  const now = new Date().toISOString();
  await db.batch([
    db.prepare(`INSERT INTO versions (id,project_id,user_id,html,storyboard,prompt,asset_ids,created_at)
      SELECT ?,project_id,user_id,?,?,prompt,asset_ids,? FROM jobs WHERE id=? AND status='running'
      ON CONFLICT(id) DO NOTHING`).bind(versionId, result.html, result.storyboard, now, job.id),
    db.prepare("UPDATE jobs SET status='completed',progress='Ready to preview and export',version_id=?,updated_at=? WHERE id=? AND status='running'")
      .bind(versionId, now, job.id),
    db.prepare("UPDATE projects SET latest_version_id=?,aspect=?,duration=?,updated_at=? WHERE id=? AND EXISTS (SELECT 1 FROM jobs WHERE id=? AND status='completed' AND version_id=?)")
      .bind(versionId, job.aspect, job.duration, now, job.project_id, job.id, versionId),
  ]);
  return versionId;
}
