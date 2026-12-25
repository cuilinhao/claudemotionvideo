import { afterEach, expect, it, vi } from 'vitest';
import { app } from '../worker/app';
import { createSession } from '../worker/auth';
import type { Env } from '../worker/types';
import { executeGeneration } from '../worker/workflow-runner';
import { makeDb, seedUser } from './backend-db';

const opus = 'claude-opus-5-5';
const opus56 = 'claude-opus-5-6';
const astra = 'gpt-6.3-astra';
const step = {
  do: async (_name: string, optionsOrCallback: unknown, callback?: () => Promise<unknown>) =>
    (callback ?? optionsOrCallback as () => Promise<unknown>)(),
};

function animation(title: string) {
  return JSON.stringify({
    storyboard: [{ id: 'shot-1', title, start: 0, end: 10, description: 'Move the logo' }],
    html: `<html><body><canvas id="stage" width="1920" height="1080"></canvas><script>
      const ctx = document.getElementById("stage").getContext("2d");
      const logo = new Image(); logo.src = window.ASSETS.logo; window.READY = logo.decode();
      window.DURATION = 10;
      window.seek = t => { ctx.drawImage(logo, t, 0); ctx.fillText("${title}", 10, 40); };
    </script></body></html>`,
  });
}
const messages = (title: string, model: string) => Response.json({
  model, stop_reason: 'end_turn', content: [{ type: 'text', text: animation(title) }],
});
const responses = (title: string, status = 'completed') => Response.json({
  model: astra, status, output: [{ type: 'message', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: animation(title) }] }],
});

afterEach(() => { vi.unstubAllGlobals(); });

it.each([[opus, opus], [opus56, opus], [opus, opus56]])('preserves images and versions across %s → Astra → %s and refunds a truncated edit once', async (initial, final) => {
  // 仅模拟外部传输，每一步都使用真实路由、数据库语句、工作流和模型请求解析。
  const upstream = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(messages('FirstDraft', initial))
    .mockResolvedValueOnce(responses('SecondDraft'))
    .mockResolvedValueOnce(messages('ThirdDraft', final))
    .mockResolvedValueOnce(responses('NeverPublished', 'incomplete'));
  vi.stubGlobal('fetch', upstream);
  const { db, sqlite } = makeDb();
  await seedUser(db, 'alice', 300);
  sqlite.exec("INSERT INTO assets (id,user_id,name,media_type,size,r2_key,created_at) VALUES ('logo','alice','logo.png','image/png',4,'logo.png','now')");
  const origin = 'https://cmotionvideo.com';
  const cookie = `cmv_session=${await createSession(db, 'alice')}`;
  const dispatch = vi.fn(async () => ({}));
  const env = {
    DB: db, APP_URL: origin, APIMART_API_KEY: 'fixture', GENERATION: { create: dispatch },
    BUCKET: { get: async () => new Blob(['logo']) },
  } as unknown as Env;
  const request = (path: string, body?: object) => app.request(origin + path, {
    headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  }, env);
  async function run(model: string, prompt: string, previous?: { projectId: string; versionId: string }) {
    const input = {
      model, prompt, aspect: '16:9', duration: 10, assetIds: ['logo'], idempotencyKey: crypto.randomUUID(),
      ...(previous && { projectId: previous.projectId, versionId: previous.versionId, selectedShot: 'shot-1' }),
    };
    const response = await request('/api/jobs', input);
    expect(response.status).toBe(202);
    const job = await response.json();
    expect(job.cost).toBe(previous ? 40 : 140);
    await executeGeneration(env, step, job.jobId);
    // 重复交付任务、重复提交同一请求都不应产生第二次上游调用或扣款。
    expect(await executeGeneration(env, step, job.jobId)).toEqual({ skipped: true });
    expect(await (await request('/api/jobs', input)).json()).toEqual(job);
    return (await request('/api/jobs/' + job.jobId)).json();
  }
  const first = await run(initial, 'Animate the logo');
  expect(first).toMatchObject({ model: initial, status: 'completed' });
  const second = await run(astra, 'Move it left', first);
  expect(second).toMatchObject({ model: astra, status: 'completed' });
  const third = await run(final, 'Move it right', second);
  expect(third).toMatchObject({ model: final, status: 'completed' });
  const failed = await run(astra, 'Slow it down', third);
  expect(failed).toMatchObject({ model: astra, status: 'failed' });

  expect(dispatch).toHaveBeenCalledTimes(4);
  const calls = upstream.mock.calls.map(([url, init]) => ({ url, body: JSON.parse(String(init?.body)) }));
  expect(calls.map(({ url, body }) => [url, body.model])).toEqual([
    ['https://api.apimart.ai/v1/messages', initial], ['https://api.apimart.ai/v1/responses', astra],
    ['https://api.apimart.ai/v1/messages', final], ['https://api.apimart.ai/v1/responses', astra],
  ]);
  for (const { body } of calls) expect(JSON.stringify(body)).toContain('bG9nbw==');
  for (const [messages, title] of [[calls[1].body.input, 'FirstDraft'], [calls[2].body.messages, 'SecondDraft']]) {
    expect(messages.find((message: { role: string }) => message.role === 'assistant').content).toContain(title);
    expect(JSON.parse(messages.at(-1).content.at(-1).text)).toMatchObject({ selectedShot: 'shot-1', assetIds: ['logo'] });
  }
  const project = await (await request('/api/projects/' + first.projectId)).json();
  expect(project.project.latestVersionId).toBe(third.versionId);
  expect(project.versions).toHaveLength(3);
  expect(project.versions).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: first.versionId, model: initial, html: expect.stringContaining('FirstDraft') }),
    expect.objectContaining({ id: second.versionId, model: astra, html: expect.stringContaining('SecondDraft') }),
    expect.objectContaining({ id: third.versionId, model: final, html: expect.stringContaining('ThirdDraft') }),
  ]));
  expect((await (await request('/api/credits')).json()).credits).toBe(80);
  expect(sqlite.prepare("SELECT amount FROM credit_ledger WHERE external_key LIKE 'refund:%'").all()).toEqual([{ amount: 40 }]);
  sqlite.close();
});
