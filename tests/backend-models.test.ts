import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { app } from '../worker/app';
import { createSession, digest } from '../worker/auth';
import { executeGeneration } from '../worker/workflow-runner';
import { makeDb, seedUser } from './backend-db';
import type { Env } from '../worker/types';

const claude = 'claude-opus-5-5';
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
    for (const model of ['unknown', 'gpt-6.3-astra ', 'GPT-6.3-ASTRA', null, ['gpt-6.3-astra'], '']) {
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

  it('pins the requested model across retries and refuses to reuse a key for another model', async () => {
    const { post, request, dispatch, balance } = await setup();
    const first = await post({ model: astra });
    expect(first.status).toBe(202);
    const result = await first.json();
    expect(result).toMatchObject({ model: astra, paymentType: 'credits', cost: 80 });
    expect(await (await post({ model: astra })).json()).toEqual(result);
    expect((await post({ model: claude })).status).toBe(409);
    expect(await (await request('/api/jobs/' + result.jobId)).json()).toMatchObject({ model: astra, status: 'queued' });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(await balance()).toBe(120);
  });

  it('dispatches and charges only one of two simultaneous model choices for the same key', async () => {
    const { post, dispatch, balance, db } = await setup();
    const responses = await Promise.all([post({ model: claude }), post({ model: astra })]);
    expect(responses.map(response => response.status).sort()).toEqual([202, 409]);
    const winner = await responses.find(response => response.status === 202)!.json();
    expect(await db.prepare('SELECT model FROM jobs').first('model')).toBe(winner.model);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(await balance()).toBe(120);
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

  it('saves each model, inherits the chosen version on legacy edits and allows explicit cross-model shot edits', async () => {
    const { env, post, request, balance } = await setup();
    env.APIMART_MODEL = astra;
    const original = await (await post({})).json();
    expect(original.model).toBe(astra);
    env.APIMART_MODEL = claude;
    const generate = vi.fn(async () => ({ html: 'saved HTML', storyboard: '[]', usage: {} }));
    const { versionId } = await executeGeneration(env, step, original.jobId, generate);
    expect(generate).toHaveBeenCalledWith(env, expect.objectContaining({ model: astra }));
    const edit = { projectId: original.projectId, versionId, prompt: 'Move title up', selectedShot: 'shot-1' };
    const cross = await (await post({ ...edit, model: claude, idempotencyKey: 'explicit-change' })).json();
    expect(cross).toMatchObject({ model: claude, cost: 20 });
    const changed = await executeGeneration(env, step, cross.jobId, generate);
    expect(generate).toHaveBeenLastCalledWith(env, expect.objectContaining({
      model: claude, previousHtml: 'saved HTML', selectedShot: 'shot-1',
    }));
    const inherited = await (await post({ ...edit, idempotencyKey: 'inherited-change' })).json();
    expect(inherited).toMatchObject({ model: astra, cost: 20 });
    const project = await (await request('/api/projects/' + original.projectId)).json();
    expect(project.versions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: versionId, model: astra }),
      expect.objectContaining({ id: changed.versionId, model: claude }),
    ]));
    expect(project.jobs).toContainEqual(expect.objectContaining({ id: inherited.jobId, model: astra }));
    expect(await balance()).toBe(80);
  });

  it.each(['credits', 'single_video'])('refunds a failed GPT request once to its original %s balance', async paymentType => {
    const { db, env, post, balance } = await setup();
    const single = paymentType === 'single_video';
    if (single) await db.prepare("INSERT INTO single_video_ledger(id,user_id,amount,reason,external_key,created_at) VALUES ('one','alice',1,'test','grant','now')").run();
    const job = await (await post({ model: astra })).json();
    expect(job).toMatchObject({ paymentType, cost: single ? 0 : 80 });
    const fail = vi.fn(async () => { throw new Error('fixture'); });
    expect(await executeGeneration(env, step, job.jobId, fail)).toEqual({ failed: true });
    expect(await executeGeneration(env, step, job.jobId, fail)).toEqual({ skipped: true });
    expect(fail).toHaveBeenCalledTimes(1);
    expect(await balance()).toBe(200);
    if (single) expect(await db.prepare("SELECT balance FROM single_video_balances WHERE user_id='alice'").first('balance')).toBe(1);
    expect(await db.prepare('SELECT COUNT(*) AS n FROM versions').first('n')).toBe(0);
  });

  it('migrates existing rows without changing the old request hash, payment or export', async () => {
    const { sqlite, db, post, env, request, balance, dispatch } = await setup();
    const job = await (await post({})).json();
    expect(job.model).toBe(claude);
    await executeGeneration(env, step, job.jobId, async () => ({ html: 'old HTML', storyboard: '[]', usage: {} }));
    sqlite.exec(`ALTER TABLE jobs DROP COLUMN model;
      ALTER TABLE versions DROP COLUMN model;
      UPDATE versions SET mp4_key='old.mp4';`);
    expect(await db.prepare('SELECT request_hash FROM jobs').first('request_hash')).toBe(await digest(JSON.stringify(legacy)));
    sqlite.exec(readFileSync(new URL('../migrations/0012_animation_models.sql', import.meta.url), 'utf8'));
    env.APIMART_MODEL = astra;
    expect(await (await post({})).json()).toEqual(job);
    const project = await (await request('/api/projects/' + job.projectId)).json();
    expect(project.jobs[0]).toMatchObject({ model: claude, status: 'completed' });
    expect(project.versions[0]).toMatchObject({ model: claude, html: 'old HTML' });
    expect(await db.prepare('SELECT mp4_key FROM versions').first('mp4_key')).toBe('old.mp4');
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(await balance()).toBe(120);
  });
});
