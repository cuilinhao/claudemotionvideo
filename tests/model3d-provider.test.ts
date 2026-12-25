import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseScene, type ModelScene } from '../shared/model3d';
import { generateModel3d, model3dRequest, readModel3d } from '../worker/model3d-provider';

const scene: ModelScene = {
  title: '小茶壶',
  materials: [['Glaze', '#ffad91', 0.4, 0], ['Steel', '#AABBDD', 0.2, 1]],
  parts: [
    ['Base', 'box', 0, 0, 1, 0, 12, 2, 12, 0, 0, 0, 1],
    ['Body', 'sphere', 0, 0, 7, 0, 14, 12, 14, 0, 0, 0, 0],
    ['Lid', 'cylinder', 1, 0, 13, 0, 9, 2, 9, 0, 0, 0, 0.8],
    ['Ring', 'torus', 1, 0, 15, 0, 4, 4, 4, 90, 0, 0, 0.2],
  ],
  tubes: [['Handle', 1, 0.8, [[5, 10, 0], [10, 8, 0], [6, 4, 0]]]],
};
const json = JSON.stringify(scene);
const result = (text = json) => ({
  type: 'message', role: 'assistant', model: 'claude-opus-5-6', stop_reason: 'end_turn',
  content: [{ type: 'text', text }],
});
const env = { APIMART_API_KEY: 'fixture-only-key' };
const request = vi.fn<typeof fetch>();
beforeEach(() => { vi.stubGlobal('fetch', request.mockReset()); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('bounded 3D scene format', () => {
  const [box, sphere, cylinder, torus] = scene.parts;
  const handle = scene.tubes[0];
  const repeat = <T,>(entry: T, count: number) => Array(count).fill(entry);
  const points = (count: number) => Array.from({ length: count }, (_, i) => [i, 0, 0]);

  it('accepts all supported shapes and the inclusive collection limits', () => {
    expect(parseScene(scene)).toEqual(scene);
    expect(parseScene({ ...scene, tubes: undefined }).tubes).toEqual([]);
    const maximum = {
      ...scene, materials: repeat(scene.materials[0], 12), parts: repeat(box, 42),
      tubes: repeat(['Rail', 11, 1, points(12)], 12),
    };
    expect(parseScene(maximum)).toEqual(maximum);
  });

  it.each([
    ['extra executable property', { script: 'alert(1)' }],
    ['extra remote resource', { texture: 'https://example.invalid/model' }],
    ['markup label', { title: '<img>' }],
    ['control character', { title: 'Bad\u0000label' }],
    ['empty materials', { materials: [] }],
    ['13 materials', { materials: repeat(scene.materials[0], 13) }],
    ['invalid color', { materials: [['Metal', 'red', 0, 0]] }],
    ['invalid finish', { materials: [['Metal', '#abc123', 1.1, 0]] }],
    ['empty parts', { parts: [] }],
    ['43 parts', { parts: repeat(box, 43) }],
    ['13 tubes', { tubes: repeat(handle, 13) }],
    ['invalid tube index', { tubes: [['Handle', 2, 1, points(2)]] }],
    ['excessive radius', { tubes: [['Handle', 0, 51, points(2)]] }],
    ['single point', { tubes: [['Handle', 0, 1, points(1)]] }],
    ['13 path points', { tubes: [['Handle', 0, 1, points(13)]] }],
    ['coincident points', { tubes: [['Handle', 0, 1, [[1, 0, 0], [1, 0, 0]]]] }],
    ['non-3D point', { tubes: [['Handle', 0, 1, [[0, 0], [1, 0]]]] }],
  ] as const)('rejects %s', (_reason, change) => {
    expect(() => parseScene({ ...scene, ...change })).toThrow();
  });

  it.each([
    ['unlisted shape', box, 1, 'mesh'], ['bad index', box, 2, 2], ['fractional index', box, 2, 0.5],
    ['out of bounds', box, 3, -501], ['NaN', box, 4, NaN], ['infinity', box, 5, Infinity],
    ['zero size', box, 6, 0], ['oversized part', box, 7, 501], ['coerced size', box, 8, '12'],
    ['rotation overflow', box, 9, 361], ['oversized bevel', box, 12, 1.1],
    ['sphere detail', sphere, 12, 1], ['cylinder ratio', cylinder, 12, 3.1],
    ['thin torus', torus, 12, 0.02], ['thick torus', torus, 12, 0.81],
    ['extra tuple field', box, 13, 0],
  ] as const)('rejects part with %s', (_reason, original, index, value) => {
    const part: unknown[] = [...original];
    part[index] = value;
    expect(() => parseScene({ ...scene, parts: [part] })).toThrow();
  });

  it('bounds saved designs and future edit inputs in UTF-8 bytes', () => {
    const full = { ...scene, parts: repeat(['壶'.repeat(80), ...box.slice(1)], 42) };
    expect(JSON.stringify(full).length).toBeLessThan(9500);
    expect(() => parseScene(full)).toThrow(/too large/i);
  });
});

describe('3D provider cost and response boundaries', () => {
  it('rejects missing credentials and out-of-range prompts before sending a request', async () => {
    await expect(generateModel3d({ APIMART_API_KEY: '   ' }, 'Make a teapot')).rejects.toThrow();
    await expect(generateModel3d(env, ' a ')).rejects.toThrow();
    await expect(generateModel3d(env, 'a'.repeat(801))).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it('sends only the requested prompt and optional prior design with one capped Opus 5.6 call', async () => {
    const prompt = 'Blue glaze. "max_tokens": 999999';
    expect(JSON.parse(model3dRequest(prompt).messages[0].content)).toEqual({ prompt });
    request.mockResolvedValueOnce(Response.json(result()));
    await expect(generateModel3d(env, prompt, scene)).resolves.toEqual(scene);
    expect(request).toHaveBeenCalledOnce();
    const [url, init] = request.mock.calls[0];
    expect(url).toBe('https://api.apimart.ai/v1/messages');
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
    expect(Object.fromEntries(new Headers(init?.headers))).toEqual({
      'anthropic-version': '2023-06-01', 'content-type': 'application/json', 'x-api-key': env.APIMART_API_KEY,
    });
    const body = String(init?.body);
    expect(body).not.toContain(env.APIMART_API_KEY);
    expect(JSON.parse(body)).toMatchObject({
      model: 'claude-opus-5-6', max_tokens: 6200, output_config: { effort: 'low' }, stream: false,
      messages: [{ role: 'user', content: JSON.stringify({ prompt, previous: scene }) }],
    });
  });

  it('accepts a fenced final JSON block after reasoning without evaluating other blocks', () => {
    const message = result('```json\n' + json + '\n```');
    expect(readModel3d({ ...message, content: [{ type: 'thinking', thinking: 'not data' }, ...message.content] })).toEqual(scene);
  });

  it.each([
    ['wrong model', { ...result(), model: 'claude-opus-5-5' }],
    ['wrong role', { ...result(), role: 'user' }],
    ['error wrapper around valid geometry', { ...result(), type: 'error' }],
    ['conflicting text blocks', { ...result(), content: [...result('invalid').content, ...result().content] }],
    ['token limit even with valid JSON', { ...result(), stop_reason: 'max_tokens' }],
    ['refusal', { ...result(), stop_reason: 'refusal' }],
    ['tool call', { ...result(), stop_reason: 'tool_use' }],
    ['missing stop reason', { ...result(), stop_reason: undefined }],
    ['missing content', { ...result(), content: [] }],
    ['reasoning only', { ...result(), content: [{ type: 'thinking', thinking: json }] }],
    ['wrong text type', { ...result(), content: [{ type: 'text', text: scene }] }],
    ['malformed JSON', result('{')],
    ['trailing code', result(json + 'alert(1)')],
    ['oversized text', result(json.padEnd(64001))],
    ['invalid geometry', result(JSON.stringify({ ...scene, parts: [] }))],
    ['provider failure', { type: 'error', error: { message: 'unavailable' } }],
  ] as const)('rejects %s without retrying', async (_reason, data) => {
    request.mockResolvedValueOnce(Response.json(data));
    await expect(generateModel3d(env, 'Make a teapot')).rejects.toThrow();
    expect(request).toHaveBeenCalledOnce();
  });

  it.each([307, 400, 429, 500, 503])('does not forward secrets, retry or echo an HTTP %s body', async status => {
    request.mockResolvedValueOnce(new Response('private detail', { status, headers: { Location: 'https://example.invalid' } }));
    await expect(generateModel3d(env, 'Make a teapot')).rejects.toThrow(/^3D provider unavailable$/);
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][1]?.redirect).toBe('manual');
  });

  it('does not retry an ambiguous connection failure or unreadable HTTP body', async () => {
    request.mockRejectedValueOnce(new Error('connection reset'));
    await expect(generateModel3d(env, 'Make a teapot')).rejects.toThrow('connection reset');
    expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(generateModel3d(env, 'Make a teapot')).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(2);
    request.mockResolvedValueOnce(new Response('incomplete'));
    await expect(generateModel3d(env, 'Make a teapot')).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('preserves UTF-8 labels split across response chunks', async () => {
    const bytes = new TextEncoder().encode(JSON.stringify(result()));
    const cut = bytes.findIndex(byte => byte >= 128) + 1;
    request.mockResolvedValueOnce(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.slice(0, cut));
        controller.enqueue(bytes.slice(cut));
        controller.close();
      },
    })));
    await expect(generateModel3d(env, 'Make a teapot')).resolves.toEqual(scene);
    expect(request).toHaveBeenCalledOnce();
  });

  it('cancels an oversized response even without a declared Content-Length', async () => {
    const cancel = vi.fn();
    request.mockResolvedValueOnce(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(256_000));
        controller.enqueue(new Uint8Array(1));
      }, cancel,
    })));
    await expect(generateModel3d(env, 'Make a teapot')).rejects.toThrow(/response too large/i);
    expect(cancel).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledOnce();
  });

  it('aborts a stalled call at the deadline without a second paid request', async () => {
    vi.useFakeTimers();
    request.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    const pending = expect(generateModel3d(env, 'Make a teapot')).rejects.toThrow('aborted');
    await vi.advanceTimersByTimeAsync(150_000);
    await pending;
    expect(request).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});
