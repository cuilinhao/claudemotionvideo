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
const opus56: Version = { ...legacy, id: 'v3', model: 'claude-opus-5-6', createdAt: '2026-10-03' };
const alternatives = [
  { id: 'claude-opus-5-6', label: 'Claude Opus 5.6', short: 'Opus 5.6' },
  { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', short: 'GPT-6.3 Astra' },
] as const;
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
function option(label: string) {
  const item = options().find(candidate => candidate.textContent?.trim() === label);
  if (!item) throw new Error('Missing model option: ' + label);
  return item;
}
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
  expect(options().map(item => item.textContent?.trim())).toEqual(['Claude Opus 5.5', 'Claude Opus 5.6', 'GPT-6.3 Astra']);
  expect(document.activeElement).toBe(option('Claude Opus 5.5'));
  expect(option('Claude Opus 5.5').getAttribute('aria-pressed')).toBe('true');
  expect(document.querySelector('.cmv-model-options')?.textContent).toContain('100 credits');
  await press(option('Claude Opus 5.5'), 'ArrowDown');
  expect(document.activeElement).toBe(option('Claude Opus 5.6'));
  await press(option('Claude Opus 5.6'), 'ArrowDown');
  expect(document.activeElement).toBe(option('GPT-6.3 Astra'));
  await press(option('GPT-6.3 Astra'), 'Escape');
  expect(document.activeElement).toBe(model());
  expect(model().getAttribute('aria-expanded')).toBe('false');
  await typeBrief('Use a white logo');
  await press(brief(), 'Enter');
  expect(posts[0]).toMatchObject({ model: 'claude-opus-5-5', paymentType: 'credits' });
});

it.each(alternatives)('restores the saved $label preference on a fresh visit', async ({ id, label, short }) => {
  localStorage.setItem('cmv.studio.model', id);
  await mount();
  expect(model().textContent?.trim()).toBe(short);
  await click(model());
  expect(option(label).getAttribute('aria-pressed')).toBe('true');
  expect(document.activeElement).toBe(option(label));
});

it.each(alternatives)('keeps prefilled text and a reference image on switching to $label and failed submissions', async ({ id, label, short }) => {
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
  await click(option(label));
  expect(brief().value).toBe(original);
  expect(document.activeElement).toBe(model());
  expect(localStorage.getItem('cmv.studio.model')).toBe(id);
  await click(button('[aria-label=Send]'));
  expect(posts[0]).toMatchObject({ model: id, assetIds: ['img'], prompt: expect.stringContaining(original) });
  expect(brief().value).toBe(original);
  expect(model().textContent?.trim()).toBe(short);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('Please try again');
});

it.each(alternatives)('preserves single-video pricing for $label and restores text after a failed job', async ({ id, label, short }) => {
  await mount('/studio?view=new', 1);
  await typeBrief('Promo video');
  await click(model());
  expect(document.querySelector('.cmv-model-options')?.textContent).toContain('1 video generation');
  await click(option(label));
  acceptRequest = true;
  jobs = [{ ...queued, model: id }];
  status = { ...queued, model: id, status: 'failed', error: 'Could not finish' };
  await click(button('[aria-label=Send]'));
  expect(posts[0]).toMatchObject({ model: id, paymentType: 'single_video' });
  expect(brief().value).toBe('Promo video');
  expect(model().disabled).toBe(false);
  expect(model().textContent?.trim()).toBe(short);
});

it.each(alternatives)('keeps $label while the new project has no readable version or job snapshot yet', async ({ id, label, short }) => {
  await mount();
  await typeBrief('Animate my title');
  await click(model());
  await click(option(label));
  acceptRequest = true;
  jobs = [];
  status = { ...queued, model: id, status: 'running' };
  await click(button('[aria-label=Send]'));
  expect(model().textContent?.trim()).toBe(short);
  expect(model().disabled).toBe(true);
  expect(posts).toHaveLength(1);
});

it.each(alternatives)('follows history and remembers the manual choice of $label after a cross-model edit', async ({ id, label, short }) => {
  versions = [legacy, astra, opus56];
  await mount('/studio/v/p', 2);
  expect(model().textContent).toContain('Opus 5.6');
  expect(document.querySelector('.cmv-edit-cost')?.textContent).toBe('20 credits');
  await click(button('.ed-vtabs button'));
  expect(model().textContent).toContain('Opus 5.5');
  await typeBrief('Move the title');
  await click(model());
  await click(option(label));
  await press(brief(), 'Enter');
  expect(posts[0]).toMatchObject({ model: id, projectId: 'p', versionId: 'v1', paymentType: 'credits' });
  expect([...document.querySelectorAll('.ws-turn .ed-chips')].map(x => x.textContent)).toEqual([
    expect.stringContaining('Claude Opus 5.5'), expect.stringContaining('GPT-6.3 Astra'), expect.stringContaining('Claude Opus 5.6'),
  ]);
  await click(button('.ed-vtabs button:nth-child(2)'));
  expect(model().textContent).toContain('GPT-6.3 Astra');
  await click(button('.ed-vtabs button'));
  expect(model().textContent).toContain('Opus 5.5');
  await click(button('[aria-label="New video"]'));
  expect(model().textContent?.trim()).toBe(short);
});

it.each(alternatives)('locks the restored $label while an edit is running', async ({ id, short }) => {
  versions = [legacy];
  status = { ...queued, model: id };
  jobs = [status];
  await mount('/studio/v/p');
  expect(model().disabled).toBe(true);
  expect(model().textContent?.trim()).toBe(short);
  await click(model());
  expect(options()).toHaveLength(0);
});
