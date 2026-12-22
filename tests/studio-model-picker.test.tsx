// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StudioPage } from '../src/Studio';
import type { Job, Version } from '../src/lib/api';

vi.mock('../src/AudioPanel', () => ({ AudioPanel: () => null }));

const user = { id: 'u', email: 'test@example.com', credits: 300, singleVideoGenerations: 0, plan: null, subscriptionStatus: null };
const legacy: Version = {
  id: 'v1', prompt: 'Opening title', storyboard: '[]', html: '<html><body></body></html>',
  createdAt: '2026-10-01', assetIds: [],
};
const astra: Version = { ...legacy, id: 'v2', model: 'gpt-6.3-astra', createdAt: '2026-10-02' };
const queued: Job = { id: 'job', projectId: 'p', model: 'gpt-6.3-astra', status: 'queued', progress: 'Queued' };

let root: Root;
let posts: Record<string, unknown>[];
let versions: Version[];
let jobs: Job[];
let acceptRequest: boolean;
let status: Job;
const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!;
const model = () => button('[aria-label^="Animation model:"]');
const brief = () => document.querySelector<HTMLTextAreaElement>('#brief')!;
const options = () => [...document.querySelectorAll<HTMLButtonElement>('.cmv-model-options button')];
const click = async (element: HTMLElement) => act(async () => { element.click(); });
const press = async (element: HTMLElement, key: string) => act(async () => {
  element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
});
const typeBrief = async (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(brief(), value);
  brief().dispatchEvent(new Event('input', { bubbles: true }));
});

async function mount(path = '/studio?view=new', singleVideoGenerations = 0) {
  await act(async () => root.render(<MemoryRouter initialEntries={[path]}>
    <StudioPage user={{ ...user, singleVideoGenerations }} onAuth={vi.fn()} onCredits={vi.fn()} onLogout={vi.fn()} />
  </MemoryRouter>));
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) });
  posts = [];
  versions = [];
  jobs = [];
  acceptRequest = false;
  status = queued;
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/projects') return Response.json({ projects: [] });
    if (url === '/api/projects/p') return Response.json({
      project: { id: 'p', title: 'Promo', aspect: '16:9', duration: 15, latestVersionId: versions.at(-1)?.id },
      versions, jobs,
    });
    if (url === '/api/jobs') {
      posts.push(JSON.parse(String(init?.body)));
      if (acceptRequest) return Response.json({ jobId: 'job', projectId: 'p', cost: 100 });
      return Response.json({ error: 'Please try again.' }, { status: 503 });
    }
    if (url === '/api/jobs/job') return Response.json(status);
    if (url === '/api/assets') return Response.json({ asset: { id: 'img', name: 'test.png', url: '' } });
    throw new Error('Unexpected request ' + url);
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
});

it('defaults to Opus for unknown preferences and supports keyboard selection, cancellation and focus return', async () => {
  localStorage.setItem('cmv.studio.model', 'unknown');
  await mount();
  expect(model().textContent).toContain('Opus 5.5');
  await press(model(), 'ArrowDown');
  expect(document.activeElement).toBe(options()[0]);
  expect(options()[0].getAttribute('aria-pressed')).toBe('true');
  expect(document.querySelector('.cmv-model-options')?.textContent).toContain('100 credits');
  await press(options()[0], 'ArrowDown');
  expect(document.activeElement).toBe(options()[1]);
  await press(options()[1], 'Escape');
  expect(document.activeElement).toBe(model());
  expect(model().getAttribute('aria-expanded')).toBe('false');
  await typeBrief('Use a white logo');
  await press(brief(), 'Enter');
  expect(posts[0]).toMatchObject({ model: 'claude-opus-5-5', paymentType: 'credits' });
});

it('keeps prefilled text and a reference image on model change and failed submissions', async () => {
  await mount('/studio?prompt=Fade');
  const original = brief().value;
  vi.stubGlobal('FileReader', class {
    result = 'data:image/png;base64,AA==';
    onload?: () => void;
    readAsDataURL() { this.onload?.(); }
  });
  const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
  Object.defineProperty(input, 'files', { value: [new File(['image'], 'test.png', { type: 'image/png' })] });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(model().disabled).toBe(false);
  await click(model());
  expect(document.querySelector('.cmv-model-options')?.textContent).toContain('160 credits');
  await click(options()[1]);
  expect(brief().value).toBe(original);
  expect(document.activeElement).toBe(model());
  expect(localStorage.getItem('cmv.studio.model')).toBe('gpt-6.3-astra');
  await click(button('[aria-label=Send]'));
  expect(posts[0]).toMatchObject({ model: 'gpt-6.3-astra', assetIds: ['img'], prompt: expect.stringContaining(original) });
  expect(brief().value).toBe(original);
  expect(model().textContent).toContain('GPT-6.3 Astra');
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('Please try again');
});

it('preserves single-video pricing when changing models and restores text after a failed job', async () => {
  await mount('/studio?view=new', 1);
  await typeBrief('Promo video');
  await click(model());
  expect(document.querySelector('.cmv-model-options')?.textContent).toContain('1 video generation');
  await click(options()[1]);
  acceptRequest = true;
  jobs = [queued];
  status = { ...queued, status: 'failed', error: 'Could not finish' };
  await click(button('[aria-label=Send]'));
  expect(posts[0]).toMatchObject({ model: 'gpt-6.3-astra', paymentType: 'single_video' });
  expect(brief().value).toBe('Promo video');
  expect(model().disabled).toBe(false);
  expect(model().textContent).toContain('GPT-6.3 Astra');
});

it('keeps the submitted model while the new project has no readable version or job snapshot yet', async () => {
  await mount();
  await typeBrief('Animate my title');
  await click(model());
  await click(options()[1]);
  acceptRequest = true;
  jobs = [];
  status = { ...queued, status: 'running' };
  await click(button('[aria-label=Send]'));
  expect(model().textContent).toContain('GPT-6.3 Astra');
  expect(model().disabled).toBe(true);
  expect(posts).toHaveLength(1);
});

it('follows each version, keeps history intact on cross-model edits and remembers the last manual choice', async () => {
  versions = [legacy, astra];
  await mount('/studio/v/p', 2);
  expect(model().textContent).toContain('GPT-6.3 Astra');
  expect(document.querySelector('.cmv-edit-cost')?.textContent).toBe('20 credits');
  await click(button('.ed-vtabs button'));
  expect(model().textContent).toContain('Opus 5.5');
  await typeBrief('Move the title');
  await click(model());
  await click(options()[1]);
  await press(brief(), 'Enter');
  expect(posts[0]).toMatchObject({ model: 'gpt-6.3-astra', projectId: 'p', versionId: 'v1', paymentType: 'credits' });
  expect([...document.querySelectorAll('.ws-turn .ed-chips')].map(x => x.textContent)).toEqual([
    expect.stringContaining('Claude Opus 5.5'), expect.stringContaining('GPT-6.3 Astra'),
  ]);
  await click(button('.ed-vtabs button:nth-child(2)'));
  await click(button('.ed-vtabs button'));
  await click(button('[aria-label="New video"]'));
  expect(model().textContent).toContain('GPT-6.3 Astra');
});

it('locks the restored model while an edit is running', async () => {
  versions = [legacy];
  jobs = [queued];
  await mount('/studio/v/p');
  expect(model().disabled).toBe(true);
  expect(model().textContent).toContain('GPT-6.3 Astra');
  await click(model());
  expect(options()).toHaveLength(0);
});
