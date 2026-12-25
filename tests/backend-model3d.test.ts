import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MODEL3D_COST, type Model3dJob, type ModelScene } from '../shared/model3d';
import { app } from '../worker/app';
import { createSession } from '../worker/auth';
import { purchasedCreditStatement } from '../worker/credits';
import { generateModel3d } from '../worker/model3d-provider';
import type { Env } from '../worker/types';
import { executeGeneration, recoverStaleJobs } from '../worker/workflow-runner';
import { makeDb, seedUser } from './backend-db';

vi.mock('../worker/model3d-provider', () => ({ generateModel3d: vi.fn() }));
const scene: ModelScene = {
  title: 'Tray', materials: [['Oak', '#bb7945', 0.55, 0]],
  parts: [['Tray', 'box', 0, 0, 2, 0, 30, 4, 20, 0, 0, 0, 1]], tubes: [],
};
const provider = vi.mocked(generateModel3d);
beforeEach(() => { provider.mockReset().mockResolvedValue(scene); });
const step = { do: async (_name: string, opts: unknown, run?: () => Promise<unknown>) => (run ?? opts as () => Promise<unknown>)() };
const input = { prompt: 'Small wooden tray', idempotencyKey: 'request_1' };
const path = '/api/models3d';
const { create: price, edit } = MODEL3D_COST;

async function setup(credits = price + edit) {
  const { db, sqlite } = makeDb();
  await seedUser(db, 'alice', credits);
  await seedUser(db, 'bob', credits);
  sqlite.exec("INSERT INTO single_video_ledger VALUES('video','alice',1,'test','video','2026-01-01')");
  const alice = await createSession(db, 'alice');
  const bob = await createSession(db, 'bob');
  const create = vi.fn().mockResolvedValue({});
  const terminate = vi.fn();
  const get = vi.fn().mockResolvedValue({ status: async () => ({ status: 'queued' }), terminate });
  const env = { DB: db, APP_URL: 'https://cmotionvideo.com', APIMART_API_KEY: 'fixture', GENERATION: { create, get } } as unknown as Env;
  const headers = (token: string) => ({ Cookie: `cmv_session=${token}`, Origin: env.APP_URL, 'Content-Type': 'application/json' });
  const post = (data: object = input, token = alice) => app.request(path, { method: 'POST', headers: headers(token), body: JSON.stringify(data) }, env);
  const read = (id = '', token = alice) => app.request(id ? path + '/' + id : path, { headers: headers(token) }, env);
  const submit = async (data: typeof input & { previousId?: string } = input): Promise<Model3dJob> => {
    const response = await post(data);
    expect(response.status).toBe(202);
    return response.json();
  };
  const balance = () => sqlite.prepare("SELECT credits,purchased_credits FROM users WHERE id='alice'").get();
  const run = (id: string) => executeGeneration(env, step, id);
  return { db, sqlite, env, post, read, submit, run, balance, bob, create, get, terminate };
}

describe('3D model jobs', () => {
  it('charges only credits, lists the saved model and edits the owned server copy without altering it', async () => {
    const { sqlite, read, submit, run, balance, create, env } = await setup();
    const job = await submit();
    expect(job).toEqual({ id: expect.stringMatching(/^model3d_/), createdAt: expect.any(String), prompt: input.prompt, cost: price, status: 'queued' });
    expect(create).toHaveBeenCalledWith({ id: job.id, params: { jobId: job.id } });
    expect(balance()?.credits).toBe(edit);
    await Promise.all([run(job.id), run(job.id)]);
    expect(provider).toHaveBeenCalledTimes(1);
    expect(provider).toHaveBeenCalledWith(env, input.prompt, undefined);
    const original = { ...job, status: 'completed', scene };
    expect(await (await read(job.id)).json()).toEqual(original);
    const change = { prompt: 'Make it blue', previousId: job.id, idempotencyKey: 'request_2' };
    const edited = await submit(change);
    expect(edited).toMatchObject({ previousId: job.id, cost: edit });
    expect(balance()?.credits).toBe(0);
    const blue = { ...scene, title: 'Blue tray' };
    provider.mockResolvedValueOnce(blue);
    await run(edited.id);
    expect(provider).toHaveBeenLastCalledWith(env, change.prompt, scene);
    expect(await (await read()).json()).toEqual({ jobs: [{ ...edited, status: 'completed', scene: blue }, original] });
    expect(sqlite.prepare('SELECT balance FROM single_video_balances').get()?.balance).toBe(1);
    for (const table of ['jobs', 'versions', 'projects', 'generation_payments']) {
      expect(sqlite.prepare('SELECT * FROM ' + table).all()).toHaveLength(0);
    }
  });

  it('requires login, same-origin POSTs, a valid prompt and a server-side previous version', async () => {
    const { env, read, post, balance, create } = await setup();
    expect((await read('', '')).status).toBe(401);
    expect((await post(input, '')).status).toBe(401);
    expect((await app.request(path, { method: 'POST', headers: { Origin: 'https://evil.invalid' } }, env)).status).toBe(403);
    for (const bad of [{ prompt: '  xx ' }, { prompt: 'x'.repeat(801) }, { idempotencyKey: 'bad key' }, { scene }, { cost: 0 }, { model: 'other' }]) {
      expect((await post({ ...input, ...bad })).status).toBe(400);
    }
    expect((await post({ ...input, prompt: 'x'.repeat(9000) })).status).toBe(413);
    env.APIMART_API_KEY = '';
    expect((await post()).status).toBe(503);
    expect(create).not.toHaveBeenCalled();
    expect(balance()?.credits).toBe(price + edit);
  });

  it('hides other accounts and will not edit a missing, unfinished or foreign design', async () => {
    const { read, post, run, submit, bob, create, balance } = await setup();
    const job = await submit();
    const change = { ...input, idempotencyKey: 'request_2', previousId: job.id };
    expect((await post(change)).status).toBe(404);
    expect((await post({ ...change, previousId: 'missing' })).status).toBe(404);
    await run(job.id);
    expect((await read(job.id, bob)).status).toBe(404);
    expect(await (await read('', bob)).json()).toEqual({ jobs: [] });
    expect((await post(change, bob)).status).toBe(404);
    expect(create).toHaveBeenCalledTimes(1);
    expect(balance()?.credits).toBe(edit);
  });

  it('deduplicates concurrent submissions and rejects key reuse with a changed prompt or parent', async () => {
    const { submit, post, create, run, balance } = await setup(price);
    const [job, duplicate] = await Promise.all([submit(), submit()]);
    expect(duplicate).toEqual(job);
    expect((await post({ ...input, prompt: 'Another model' })).status).toBe(409);
    await run(job.id);
    expect((await post({ ...input, previousId: job.id })).status).toBe(409);
    expect(await submit()).toMatchObject({ id: job.id, status: 'completed', scene });
    expect(create).toHaveBeenCalledTimes(1);
    expect(balance()?.credits).toBe(0);
  });

  it('rolls back a losing debit even when a paid video is available', async () => {
    const { post, read, balance, create, sqlite } = await setup(price);
    const responses = await Promise.all([post(), post({ ...input, idempotencyKey: 'request_2' })]);
    expect(responses.map(r => r.status).sort()).toEqual([202, 402]);
    expect((await (await read()).json()).jobs).toHaveLength(1);
    expect(balance()?.credits).toBe(0);
    expect(sqlite.prepare('SELECT balance FROM single_video_balances').get()?.balance).toBe(1);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('limits submissions separately per user and leaves retries free', async () => {
    const { post, bob, create } = await setup();
    for (let n = 0; n < 10; n++) expect((await post()).status).toBe(202);
    expect((await post()).status).toBe(429);
    expect((await post(input, bob)).status).toBe(202);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('refunds a failed workflow start once but keeps a confirmed queued workflow', async () => {
    const { post, submit, create, get, balance } = await setup(price);
    create.mockRejectedValue(new Error('network'));
    get.mockRejectedValueOnce(new Error('missing'));
    expect((await post()).status).toBe(503);
    expect(await submit()).toMatchObject({ status: 'failed' });
    expect(balance()?.credits).toBe(price);
    expect(await submit({ ...input, idempotencyKey: 'request_2' })).toMatchObject({ status: 'queued' });
    expect(balance()?.credits).toBe(0);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('keeps a running workflow when the start and status responses both go missing', async () => {
    const { sqlite, submit, create, get, balance } = await setup(price);
    create.mockImplementationOnce(async ({ id }) => {
      sqlite.prepare("UPDATE model3d_jobs SET status='running' WHERE id=?").run(id);
      throw new Error('network');
    });
    get.mockRejectedValueOnce(new Error('network'));
    expect(await submit()).toMatchObject({ status: 'running' });
    expect(balance()?.credits).toBe(0);
  });

  it('refunds an edit at its own price and leaves its original model untouched', async () => {
    const { db, read, submit, run, balance, post } = await setup(price);
    const original = await submit();
    await run(original.id);
    await purchasedCreditStatement(db, 'alice', edit, 'Credit pack', 'pack').run();
    const change = await submit({ ...input, idempotencyKey: 'request_2', previousId: original.id });
    provider.mockRejectedValueOnce(new Error('upstream error'));
    await run(change.id);
    expect(balance()).toEqual({ credits: edit, purchased_credits: edit });
    expect(await (await read(original.id)).json()).toMatchObject({ status: 'completed', scene });
    expect((await post({ ...input, idempotencyKey: 'request_3', previousId: change.id })).status).toBe(404);
  });

  it.each(['provider error', 'invalid scene'])('restores the exact purchased split once on %s', async reason => {
    const { db, sqlite, read, submit, run, balance } = await setup(1);
    await purchasedCreditStatement(db, 'alice', price, 'Credit pack', 'pack').run();
    const job = await submit();
    expect(balance()).toEqual({ credits: 1, purchased_credits: 1 });
    if (reason === 'provider error') provider.mockRejectedValueOnce(new Error('private upstream key'));
    else provider.mockResolvedValueOnce({ ...scene, parts: [], html: '<script>private</script>' } as unknown as ModelScene);
    await run(job.id);
    await run(job.id);
    const result = await (await read(job.id)).json();
    expect(result.status).toBe('failed');
    expect(result.error).not.toContain('private');
    expect(result.scene).toBeUndefined();
    expect(balance()).toEqual({ credits: price + 1, purchased_credits: price });
    expect(sqlite.prepare("SELECT * FROM credit_ledger WHERE external_key LIKE 'refund:%'").all()).toHaveLength(1);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('recovers stale work without recharging, publishing a late result or canceling a recent request', async () => {
    const { env, sqlite, read, submit, run, balance, terminate } = await setup(2 * price);
    const old = await submit();
    const fresh = await submit({ ...input, idempotencyKey: 'request_2' });
    provider.mockImplementationOnce(async () => {
      sqlite.prepare("UPDATE model3d_jobs SET updated_at='2020-01-01' WHERE id=?").run(old.id);
      await recoverStaleJobs(env);
      return scene;
    });
    await run(old.id);
    await recoverStaleJobs(env);
    expect(await (await read(old.id)).json()).toEqual({ ...old, status: 'failed', error: expect.stringMatching(/timed out/) });
    expect(await (await read(fresh.id)).json()).toEqual(fresh);
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(balance()?.credits).toBe(price);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('refunds a stale queued job even if the workflow is missing and skips later delivery', async () => {
    const { env, sqlite, submit, get, run, balance } = await setup(price);
    const job = await submit();
    sqlite.exec("UPDATE model3d_jobs SET updated_at='2020-01-01'");
    get.mockRejectedValueOnce(new Error('missing'));
    await recoverStaleJobs(env);
    expect(await run(job.id)).toEqual({ skipped: true });
    expect(balance()?.credits).toBe(price);
    expect(provider).not.toHaveBeenCalled();
  });

  it('applies the additive migration repeatedly without changing prior balances or schema definitions', async () => {
    const { db, sqlite } = makeDb();
    await seedUser(db, 'alice', 10);
    await purchasedCreditStatement(db, 'alice', 400, 'Credit pack', 'pack').run();
    const definitions = () => sqlite.prepare('SELECT type,name,sql FROM sqlite_master ORDER BY name').all();
    const fresh = definitions();
    sqlite.exec('DROP TABLE model3d_jobs');
    const migration = readFileSync(new URL('../migrations/0012_model3d.sql', import.meta.url), 'utf8');
    sqlite.exec(migration);
    sqlite.exec(migration);
    expect(definitions()).toEqual(fresh);
    expect(sqlite.prepare('SELECT credits,purchased_credits FROM users').get()).toEqual({ credits: 410, purchased_credits: 400 });
    expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });
});
