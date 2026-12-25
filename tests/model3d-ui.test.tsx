// @vitest-environment jsdom
import { act } from 'react';
import * as client from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Model3d from '../src/Model3d';
import examples from '../src/lib/model3d-samples.json';
import type { User } from '../src/lib/api';
import { parseScene, type Model3dJob, type ModelScene } from '../shared/model3d';

vi.mock('react-dom/client', { spy: true });
vi.mock('../src/Model3dPreview', () => ({
  default: ({ scene }: { scene: ModelScene }) => <output>{scene.title}</output>,
}));

const user: User = { id: 'alice', email: 'a@example.com', credits: 120, singleVideoGenerations: 1, plan: null, subscriptionStatus: null };
const queued: Model3dJob = { id: 'first', prompt: 'Oak desk', status: 'queued', cost: 60, createdAt: '2026-12-25' };
const finished: Model3dJob = {
  ...queued, status: 'completed', scene: { ...parseScene(examples[0].scene), title: 'Private desk' },
};
const signIn = vi.fn();
const refresh = vi.fn(async () => user);
const load = vi.fn(async () => Response.json({ jobs: [] }));
const post = vi.fn(async (_body: { prompt: string; previousId?: string; idempotencyKey: string }) => Response.json(queued));
let root: client.Root;
let session: User | null;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  session = user;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/me') return Response.json({ user: session });
    if (url !== '/api/models3d') throw new Error('Unexpected request ' + url);
    return init?.method === 'POST' ? post(JSON.parse(String(init.body))) : load();
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(account: User | null = user) {
  root = client.createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(<Model3d user={account} signIn={signIn} refresh={refresh} />));
}
function button(text: string) {
  const item = [...document.querySelectorAll('button')].find(b => b.textContent?.includes(text));
  if (!item) throw new Error('Missing button: ' + text);
  return item;
}
const click = (text: string) => act(async () => button(text).click());
const prompt = () => document.querySelector('textarea')!;
const preview = () => document.querySelector('output')?.textContent;
const enter = (text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(prompt(), text);
  prompt().dispatchEvent(new Event('input', { bubbles: true }));
});

it('realigns a shared example link after the lazy workbench mounts', async () => {
  const section = document.body.appendChild(document.createElement('section'));
  section.className = 'model3d-page';
  const card = section.appendChild(document.createElement('article'));
  card.id = 'bottle';
  card.scrollIntoView = vi.fn();
  history.replaceState(null, '', '/3d-model-generator#bottle');
  try {
    await mount(null);
    expect(card.scrollIntoView).toHaveBeenCalledOnce();
    expect(location.hash).toBe('#bottle');
    expect(post).not.toHaveBeenCalled();
  } finally { history.replaceState(null, '', '/'); }
});

it('loads the corresponding gallery example without logging in, creating a job or opening the keyboard', async () => {
  const slot = document.body.appendChild(document.createElement('span'));
  slot.dataset.modelExample = 'island';
  await mount(null);
  await click('Try sample');
  expect(preview()).toBe(examples[2].scene.title);
  expect(prompt().value).toBe(examples[2].prompt);
  expect(document.activeElement).not.toBe(prompt());
  expect(signIn).not.toHaveBeenCalled();
  expect(load).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

it('lets guests switch samples for free and preserves their draft across sign-in without submitting it', async () => {
  await mount(null);
  const sample = examples[1];
  await click(sample.name);
  expect(preview()).toBe(sample.scene.title);
  expect(prompt().value).toBe(sample.prompt);
  await enter('Oak desk');
  await click('Generate model');
  expect(signIn).toHaveBeenCalledTimes(1);
  expect(load).not.toHaveBeenCalled();
  await act(async () => root.render(<Model3d key={user.id} user={user} signIn={signIn} refresh={refresh} />));
  expect(prompt().value).toBe('Oak desk');
  expect(preview()).toBe(sample.scene.title);
  expect(post).not.toHaveBeenCalled();
});

it('offers credits below 60 for creation and edits, even with a prepaid video', async () => {
  load.mockResolvedValueOnce(Response.json({ jobs: [finished] }));
  await mount({ ...user, credits: 59 });
  for (const selection of ['Private desk', examples[1].name]) {
    await click(selection);
    const link = [...document.links].find(a => a.textContent?.includes('60 needed'));
    expect(link?.getAttribute('href')).toBe('/pricing');
    expect(document.body.textContent).not.toMatch(/Generate model|Apply AI edit/);
  }
  expect(post).not.toHaveBeenCalled();
});

it('polls a queued generation and sends only the saved model ID when editing for another 60 credits', async () => {
  vi.useFakeTimers();
  await mount();
  await enter('  Oak desk  ');
  load.mockResolvedValueOnce(Response.json({ jobs: [queued] })).mockResolvedValueOnce(Response.json({ jobs: [finished] }));
  await click('Generate model · 60 credits');
  expect(post.mock.calls[0][0]).toEqual({ prompt: 'Oak desk', idempotencyKey: expect.any(String) });
  expect(prompt().disabled).toBe(true);
  expect(button(examples[1].name).disabled).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  expect(preview()).toBe('Private desk');
  expect(button('Apply AI edit · 60 credits').disabled).toBe(true);
  await enter('Make it red');
  const edited = { ...finished, id: 'second', prompt: 'Make it red', scene: { ...finished.scene, title: 'Red desk' } };
  post.mockResolvedValueOnce(Response.json({ ...queued, id: 'second' }));
  load.mockResolvedValueOnce(Response.json({ jobs: [edited, finished] }));
  await click('Apply AI edit');
  expect(post.mock.calls[1][0]).toEqual({ prompt: 'Make it red', previousId: 'first', idempotencyKey: expect.any(String) });
  expect(preview()).toBe('Red desk');
  await click('Private desk');
  expect(preview()).toBe('Private desk');
  expect(refresh).toHaveBeenCalled();
});

it('uses the same billing key after an interrupted request and suppresses simultaneous clicks', async () => {
  await mount({ ...user, credits: 60 });
  post.mockRejectedValueOnce(new TypeError('Network lost'));
  const submit = button('Generate model');
  await act(async () => { submit.click(); submit.click(); });
  expect(post).toHaveBeenCalledTimes(1);
  expect(document.querySelector('[role=alert]')?.textContent).toMatch(/interrupted/i);
  await click('Generate model');
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[1][0]).toEqual(post.mock.calls[0][0]);
});

it('uses a fresh key after an explicitly refunded workflow startup failure', async () => {
  await mount();
  post.mockResolvedValueOnce(Response.json({ code: 'GENERATION_UNAVAILABLE', error: 'Refunded' }, { status: 503 }));
  await click('Generate model');
  await click('Generate model');
  expect(post.mock.calls[1][0].idempotencyKey).not.toBe(post.mock.calls[0][0].idempotencyKey);
});

it('shows a refunded failure, retains the prompt and allows an intentional fresh attempt', async () => {
  await mount();
  await enter('Oak desk');
  load.mockResolvedValueOnce(Response.json({ jobs: [{ ...queued, status: 'failed', error: 'Generation failed.' }] }));
  await click('Generate model');
  expect(document.querySelector('[role=alert]')?.textContent).toContain('Generation failed');
  expect(button('Failed · refunded').disabled).toBe(true);
  expect(prompt().value).toBe('Oak desk');
  await click('Generate model');
  expect(post.mock.calls[1][0].idempotencyKey).not.toBe(post.mock.calls[0][0].idempotencyKey);
});

it('recovers a failed history read without submitting any paid request', async () => {
  load.mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce(Response.json({ jobs: [finished] }));
  await mount();
  await click('Refresh');
  await click('Private desk');
  expect(preview()).toBe('Private desk');
  expect(document.querySelector('[role=alert]')).toBeNull();
  expect(post).not.toHaveBeenCalled();
});

it('clears the active preview and ignores late history on account changes and sign-out in the real portal', async () => {
  // 真实入口根据当前账号挂载工作台，测试中不手动重置组件状态。
  document.body.innerHTML = '<div id="cmv-model3d"></div>';
  load.mockResolvedValueOnce(Response.json({ jobs: [finished] }));
  await act(async () => { await import('../src/reference-main'); });
  root = vi.mocked(client.createRoot).mock.results[0].value;
  await click('Private desk');
  expect(preview()).toBe('Private desk');
  let resolve!: (response: Response) => void;
  load.mockReturnValueOnce(new Promise<Response>(done => { resolve = done; }));
  const focus = () => act(async () => { window.dispatchEvent(new Event('focus')); });
  session = { ...user, id: 'bob' };
  await focus();
  expect(document.body.textContent).not.toContain('Private desk');
  session = null;
  await focus();
  await act(async () => resolve(Response.json({ jobs: [finished] })));
  expect(document.body.textContent).not.toMatch(/Private desk|Recent models/);
  expect(preview()).toBe(examples[0].scene.title);
});
