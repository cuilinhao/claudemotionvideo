import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportTurntable } from '../src/lib/model3d-video';

// 只模拟浏览器编码边界，同一画布的绘制、取帧顺序与取消逻辑使用生产代码。
const encoder = vi.hoisted(() => ({
  probe: vi.fn(async () => true),
  source: vi.fn(),
  track: vi.fn(),
  start: vi.fn(async () => {}),
  add: vi.fn(async (_time: number, _duration: number) => {}),
  close: vi.fn(),
  finalize: vi.fn(async () => {}),
  cancel: vi.fn(async () => {}),
  data: new ArrayBuffer(16),
}));

vi.mock('mediabunny', () => ({
  Quality: class {},
  canEncodeVideo: encoder.probe,
  BufferTarget: class { buffer = encoder.data; },
  Mp4OutputFormat: class {},
  CanvasSource: class {
    constructor(canvas: HTMLCanvasElement, config: unknown) { encoder.source(canvas, config); }
    add = encoder.add;
    close = encoder.close;
  },
  Output: class {
    state = 'pending';
    addVideoTrack = encoder.track;
    start = encoder.start;
    cancel = encoder.cancel;
    async finalize() { await encoder.finalize(); this.state = 'finalized'; }
  },
}));

const canvas = { width: 1080, height: 1080 } as HTMLCanvasElement;
const draw = vi.fn((_angle: number) => {});
const progress = vi.fn((_value: number) => {});

beforeEach(() => {
  vi.resetAllMocks();
  encoder.data = new ArrayBuffer(16);
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('VideoEncoder', class {});
  vi.stubGlobal('VideoFrame', class {});
});
afterEach(() => vi.unstubAllGlobals());

describe('3D turntable MP4 export', () => {
  it('encodes one complete 8s turn at 30 fps with no duplicate end frame', async () => {
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const blob = await exportTurntable(canvas, draw, progress, controller.signal);
    expect(blob.type).toBe('video/mp4');
    expect(blob.size).toBe(16);
    expect(encoder.probe).toHaveBeenCalledWith('avc', expect.objectContaining({
      width: 1080, height: 1080, frameRate: 30,
    }));
    expect(encoder.source).toHaveBeenCalledWith(canvas, expect.objectContaining({ codec: 'avc' }));
    expect(encoder.track).toHaveBeenCalledWith(expect.anything(), { frameRate: 30 });
    expect(draw).toHaveBeenCalledTimes(240);
    expect(encoder.add).toHaveBeenCalledTimes(240);
    for (let i = 0; i < 240; i++) {
      expect(draw.mock.calls[i][0]).toBeCloseTo(i * Math.PI / 120, 10);
      expect(encoder.add.mock.calls[i]).toEqual([i / 30, 1 / 30]);
      expect(draw.mock.invocationCallOrder[i]).toBeLessThan(encoder.add.mock.invocationCallOrder[i]);
    }
    expect(encoder.close).toHaveBeenCalledBefore(encoder.finalize);
    const fractions = progress.mock.calls.map(([value]) => value);
    expect(fractions[0]).toBe(0);
    expect(fractions.at(-1)).toBe(1);
    expect(fractions.slice(1).every((f, i) => f > fractions[i])).toBe(true);
    expect(progress.mock.invocationCallOrder.at(-1)).toBeGreaterThan(encoder.finalize.mock.invocationCallOrder[0]);
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(encoder.cancel).not.toHaveBeenCalled();
  });

  it('rejects unsupported contexts, invalid dimensions and missing H.264 before drawing', async () => {
    vi.stubGlobal('isSecureContext', false);
    await expect(exportTurntable(canvas, draw, progress)).rejects.toThrow(/WebCodecs.*HTTPS/);
    vi.stubGlobal('isSecureContext', true);
    await expect(exportTurntable({ width: 1080, height: 720 } as HTMLCanvasElement, draw, progress))
      .rejects.toThrow(/1080 × 1080/);
    encoder.probe.mockResolvedValueOnce(false);
    await expect(exportTurntable(canvas, draw, progress)).rejects.toThrow(/H\.264/);
    expect(encoder.start).not.toHaveBeenCalled();
    expect(draw).not.toHaveBeenCalled();
  });

  it('rejects already canceled work and stops after an abort from the progress callback', async () => {
    await expect(exportTurntable(canvas, draw, progress, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
    expect(encoder.probe).not.toHaveBeenCalled();
    const controller = new AbortController();
    progress.mockImplementation(value => { if (value > 0) controller.abort(); });
    await expect(exportTurntable(canvas, draw, progress, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(encoder.add).toHaveBeenCalledTimes(1);
    expect(encoder.cancel).toHaveBeenCalledTimes(1);
    expect(encoder.finalize).not.toHaveBeenCalled();
  });

  it('cancels a stalled encoder, blocks concurrent exports and frees the same canvas for a retry', async () => {
    const controller = new AbortController();
    encoder.add.mockImplementationOnce(() => new Promise<void>(() => {
      queueMicrotask(() => controller.abort());
    }));
    const pending = exportTurntable(canvas, draw, progress, controller.signal);
    await expect(exportTurntable(canvas, draw, progress)).rejects.toThrow(/already running/);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(encoder.cancel).toHaveBeenCalledTimes(1);
    await expect(exportTurntable(canvas, draw, progress)).resolves.toBeInstanceOf(Blob);
  });

  it('cleans up failed drawing and encoding without masking their errors', async () => {
    draw.mockImplementationOnce(() => { throw new Error('Lost WebGL context'); });
    encoder.cancel.mockRejectedValueOnce(new Error('Cancel failed'));
    await expect(exportTurntable(canvas, draw, progress)).rejects.toThrow('Lost WebGL context');
    encoder.add.mockRejectedValueOnce(new Error('Encoding failed'));
    await expect(exportTurntable(canvas, draw, progress)).rejects.toThrow('Encoding failed');
    expect(encoder.cancel).toHaveBeenCalledTimes(2);
    expect(progress).not.toHaveBeenCalledWith(1);
  });

  it('never returns empty data or reports success after cancellation during finalization', async () => {
    const controller = new AbortController();
    encoder.finalize.mockImplementationOnce(async () => controller.abort());
    await expect(exportTurntable(canvas, draw, progress, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    encoder.data = new ArrayBuffer(0);
    await expect(exportTurntable(canvas, draw, progress)).rejects.toThrow(/No MP4 data/);
    expect(encoder.cancel).not.toHaveBeenCalled();
    expect(progress).not.toHaveBeenCalledWith(1);
  });
});
