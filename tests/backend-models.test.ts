import { describe, expect, it, vi } from 'vitest';
import { app } from '../worker/app';
import { createSession, digest } from '../worker/auth';
import { executeGeneration } from '../worker/workflow-runner';
import { makeDb, seedUser } from './backend-db';
import type { Env } from '../worker/types';

const claude = 'claude-opus-5-5';
const opus56 = 'claude-opus-5-6';
const astra = 'gpt-6.3-astra';
const legacy = { prompt: 'Animate a title', aspect: '16:9', duration: 10, assetIds: [], idempotencyKey: 'studio-model-test' };
const step = {
  do: async (_name: string, optionsOrCallback: unknown, callback?: () => Promise<unknown>) =>
    (callback ?? optionsOrCallback as () => Promise<unknown>)(),
};

// 使用内存 SQLite 和注入的生成函数，所有路径均不访问上游、不产生真实费用。
async function setup() {
  const { db, sqlite } = makeDb();
  await seedUser(db, 'alice', 200);
  const origin = 'https://cmotionvideo.com';
  const cookie = `cmv_session=${await createSession(db, 'alice')}`;
  const dispatch = vi.fn(async () => ({}));
  const env = { DB: db, APP_URL: origin, APIMART_API_KEY: 'fixture', GENERATION: { create: dispatch } } as unknown as Env;
  const request = (path: string, body?: object) => app.request(origin + path, {
    headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  }, env);
  const post = (extra: object) => request('/api/jobs', { ...legacy, ...extra });
  const balance = () => db.prepare("SELECT credits FROM users WHERE id='alice'").first('credits');
  return { db, sqlite, env, request, post, balance, dispatch };
}

describe('animation model selection', () => {
  it('rejects unsupported models before dispatch or payment, including lookalike IDs', async () => {
    const { post, db, balance, dispatch } = await setup();
    for (const model of ['unknown', 'claude-opus-5.6', 'claude-opus-5-6 ', 'gpt-6.3-astra ', 'GPT-6.3-ASTRA', null, ['gpt-6.3-astra'], '']) {
      expect((await post({ model })).status).toBe(400);
    }
    expect(await db.prepare('SELECT COUNT(*) AS n FROM generation_payments').first('n')).toBe(0);
    expect(await balance()).toBe(200);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('fails before charging when the provider key or configured default is invalid', async () => {
    const { env, post, balance, dispatch } = await setup();
    env.APIMART_MODEL = 'unlisted-model';
    expect((await post({})).status).toBe(503);
    env.APIMART_API_KEY = '';
    expect((await post({ model: astra })).status).toBe(503);
    expect(await balance()).toBe(200);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([astra, opus56])('pins %s across retries and refuses to reuse a key for another model', async model => {
    const { post, request, dispatch, balance } = await setup();
    const first = await post({ model });
    expect(first.status).toBe(202);
    const result = await first.json();
    expect(result).toMatchObject({ model, paymentType: 'credits', cost: 80 });
    expect(await (await post({ model })).json()).toEqual(result);
    expect((await post({ model: claude })).status).toBe(409);
    const pending = await (await request('/api/jobs/' + result.jobId)).json();
    expect(pending).toMatchObject({ model, status: 'queued' });
    expect(pending).not.toHaveProperty('versionId');
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(await balance()).toBe(120);
  });

  it('dispatches and charges only one of two simultaneous model choices for the same key', async () => {
    const { post, dispatch, balance, request } = await setup();
    const responses = await Promise.all([post({ model: claude }), post({ model: astra })]);
    expect(responses.map(response => response.status).sort()).toEqual([202, 409]);
    const winner = await responses.find(response => response.status === 202)!.json();
    expect(await (await request('/api/jobs/' + winner.jobId)).json()).toMatchObject({ model: winner.model });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(await balance()).toBe(120);
  });

  it.each([[astra, 'version_g63_'], [opus56, 'version_o56_']])('reserves the %s output ID without changing job IDs, request hashes or accounting keys', async (model, prefix) => {
    const { env, db, post, request } = await setup();
    const job = await (await post({ model })).json();
    const hash = await digest(JSON.stringify({ ...legacy, model }));
    const suffix = (await digest('alice:' + legacy.idempotencyKey)).slice(0, 48);
    const versionId = prefix + suffix;
    expect(job).toMatchObject({ jobId: 'job_' + suffix, projectId: 'project_' + suffix });
    expect(job).not.toHaveProperty('versionId');
    expect(await db.prepare('SELECT version_id,request_hash FROM jobs').first()).toEqual({ version_id: versionId, request_hash: hash });
    expect(await db.prepare('SELECT job_id,request_hash FROM generation_payments').first()).toEqual({ job_id: job.jobId, request_hash: hash });
    expect(await db.prepare('SELECT external_key FROM credit_ledger WHERE amount<0').first('external_key')).toBe('job:' + job.jobId);
    const view = async () => (await request('/api/jobs/' + job.jobId)).json();
    let running;
    await executeGeneration(env, step, job.jobId, async () => {
      running = await view();
      return { html: 'anim', storyboard: '[]', usage: {} };
    });
    expect(running).toMatchObject({ status: 'running', model });
    expect(running).not.toHaveProperty('versionId');
    expect(await view()).toMatchObject({ model, status: 'completed', versionId });
    expect(await db.prepare('SELECT latest_version_id FROM projects').first('latest_version_id')).toBe(versionId);
    expect(await db.prepare('SELECT id FROM versions').first('id')).toBe(versionId);
  });

  it('keeps reference images and the existing image charge when switching from Claude to GPT', async () => {
    const { env, db, post, balance } = await setup();
    await db.prepare("INSERT INTO assets(id,user_id,name,media_type,size,r2_key,created_at) VALUES ('asset','alice','sample.png','image/png',3,'image','now')").run();
    env.BUCKET = { get: async () => ({ arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }) } as unknown as R2Bucket;
    const generate = vi.fn(async () => ({ html: 'saved HTML', storyboard: '[]', usage: {} }));
    const original = await (await post({ model: claude, assetIds: ['asset'] })).json();
    expect(original.cost).toBe(140);
    const { versionId } = await executeGeneration(env, step, original.jobId, generate);
    const edit = await (await post({
      projectId: original.projectId, versionId, model: astra, assetIds: ['asset'], idempotencyKey: 'edit-image',
    })).json();
    expect(edit.cost).toBe(40);
    await executeGeneration(env, step, edit.jobId, generate);
    expect(generate).toHaveBeenLastCalledWith(env, expect.objectContaining({
      model: astra, previousHtml: 'saved HTML', assets: [{ id: 'asset', mediaType: 'image/png', base64: 'AQID' }],
    }));
    expect(await balance()).toBe(20);
  });

  it.each([astra, opus56])('saves %s, inherits it on legacy edits and allows explicit cross-model shot edits', async model => {
    const { env, post, request, balance } = await setup();
    env.APIMART_MODEL = model;
    const original = await (await post({})).json();
    expect(original.model).toBe(model);
    env.APIMART_MODEL = claude;
    const generate = vi.fn(async () => ({ html: 'saved HTML', storyboard: '[]', usage: {} }));
    const { versionId } = await executeGeneration(env, step, original.jobId, generate);
    expect(generate).toHaveBeenCalledWith(env, expect.objectContaining({ model }));
    const edit = { projectId: original.projectId, versionId, prompt: 'Move title up', selectedShot: 'shot-1' };
    const cross = await (await post({ ...edit, model: claude, idempotencyKey: 'explicit-change' })).json();
    expect(cross).toMatchObject({ model: claude, cost: 20 });
    const changed = await executeGeneration(env, step, cross.jobId, generate);
    expect(generate).toHaveBeenLastCalledWith(env, expect.objectContaining({
      model: claude, previousHtml: 'saved HTML', selectedShot: 'shot-1',
    }));
    const inherited = await (await post({ ...edit, idempotencyKey: 'inherited-change' })).json();
    expect(inherited).toMatchObject({ model, cost: 20 });
    const project = await (await request('/api/projects/' + original.projectId)).json();
    expect(project.versions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: versionId, model }),
      expect.objectContaining({ id: changed.versionId, model: claude }),
    ]));
    expect(project.jobs).toContainEqual(expect.objectContaining({ id: inherited.jobId, model }));
    expect(await balance()).toBe(80);
  });

  it.each([
    [astra, 'credits'], [astra, 'single_video'],
    [opus56, 'credits'], [opus56, 'single_video'],
  ])('refunds a failed %s request once to its original %s balance', async (model, paymentType) => {
    const { db, env, post, balance, request } = await setup();
    const single = paymentType === 'single_video';
    if (single) await db.prepare("INSERT INTO single_video_ledger(id,user_id,amount,reason,external_key,created_at) VALUES ('one','alice',1,'test','grant','now')").run();
    const job = await (await post({ model })).json();
    expect(job).toMatchObject({ paymentType, cost: single ? 0 : 80 });
    const fail = vi.fn(async () => { throw new Error('fixture'); });
    expect(await executeGeneration(env, step, job.jobId, fail)).toEqual({ failed: true });
    expect(await executeGeneration(env, step, job.jobId, fail)).toEqual({ skipped: true });
    expect(fail).toHaveBeenCalledTimes(1);
    const jobStatus = await (await request('/api/jobs/' + job.jobId)).json();
    expect(jobStatus).toMatchObject({ model, status: 'failed' });
    expect(jobStatus).not.toHaveProperty('versionId');
    const project = await (await request('/api/projects/' + job.projectId)).json();
    expect(project.jobs[0]).not.toHaveProperty('versionId');
    expect(project.project).not.toHaveProperty('latestVersionId');
    expect(await balance()).toBe(200);
    if (single) expect(await db.prepare("SELECT balance FROM single_video_balances WHERE user_id='alice'").first('balance')).toBe(1);
    expect(await db.prepare('SELECT COUNT(*) AS n FROM versions').first('n')).toBe(0);
  });

  it('runs on the old schema and keeps legacy requests and exports stable after the default changes', async () => {
    const { sqlite, db, post, env, request, balance, dispatch } = await setup();
    for (const table of ['jobs', 'versions']) {
      expect(sqlite.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name)).not.toContain('model');
    }
    const job = await (await post({})).json();
    expect(job.model).toBe(claude);
    expect(await db.prepare('SELECT version_id FROM jobs').first('version_id')).toBeNull();
    env.APIMART_MODEL = astra;
    const generate = vi.fn(async () => ({ html: 'old HTML', storyboard: '[]', usage: {} }));
    const { versionId } = await executeGeneration(env, step, job.jobId, generate);
    expect(generate).toHaveBeenCalledWith(env, expect.objectContaining({ model: claude }));
    expect(versionId).toBe('version_' + job.jobId.slice(4));
    sqlite.exec("UPDATE versions SET mp4_key='old.mp4'");
    expect(await db.prepare('SELECT request_hash FROM jobs').first('request_hash')).toBe(await digest(JSON.stringify(legacy)));
    expect(await (await post({})).json()).toEqual(job);
    const project = await (await request('/api/projects/' + job.projectId)).json();
    expect(project.jobs[0]).toMatchObject({ model: claude, status: 'completed' });
    expect(project.versions[0]).toMatchObject({ model: claude, html: 'old HTML' });
    expect(await db.prepare('SELECT mp4_key FROM versions').first('mp4_key')).toBe('old.mp4');
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(await balance()).toBe(120);
    const edit = await (await post({ projectId: job.projectId, versionId, idempotencyKey: 'legacy-edit' })).json();
    expect(edit).toMatchObject({ model: claude, cost: 20 });
  });
});
