const size = 1080;
const fps = 30;
const frameCount = 8 * fps;
const active = new WeakSet<HTMLCanvasElement>();

export async function exportTurntable(
  canvas: HTMLCanvasElement,
  draw: (angleRadians: number) => void,
  progress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<Blob> {
  const checkStopped = () => {
    if (signal?.aborted) throw new DOMException('MP4 export stopped.', 'AbortError');
  };
  const checkSize = () => {
    if (canvas.width !== size || canvas.height !== size) {
      throw new Error('MP4 export requires a 1080 × 1080 canvas.');
    }
  };
  checkStopped();
  checkSize();
  if (!globalThis.isSecureContext || typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    throw new Error('MP4 export needs WebCodecs. Open this page over HTTPS in a recent version of Chrome or Edge.');
  }
  if (active.has(canvas)) throw new Error('An MP4 export is already running for this model.');
  active.add(canvas);

  let output: import('mediabunny').Output | undefined;
  let wakeOnAbort: (() => void) | undefined;
  try {
    const { Output, Mp4OutputFormat, BufferTarget, CanvasSource, Quality, canEncodeVideo } = await import('mediabunny');
    checkStopped();
    const quality = new Quality({ bitrate: 8_000_000 });
    const supported = await canEncodeVideo('avc', { width: size, height: size, frameRate: fps, quality });
    checkStopped();
    if (!supported) {
      throw new Error('This device cannot encode H.264 at 1080 × 1080 and 30 fps. Try Chrome or Edge on another device.');
    }
    const target = new BufferTarget();
    output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
    const video = new CanvasSource(canvas, { codec: 'avc', quality, keyFrameInterval: 2 });
    output.addVideoTrack(video, { frameRate: fps });
    progress(0);
    checkStopped();
    await output.start();
    checkStopped();

    // 编码队列阻塞时也要能取消。整个导出只挂一个监听器。
    const stopped = signal && new Promise<void>(resolve => {
      wakeOnAbort = () => resolve();
      signal.addEventListener('abort', wakeOnAbort, { once: true });
    });
    for (let i = 0; i < frameCount; i++) {
      checkStopped();
      // 终点 2π 与首帧相同，循环播放时只保留首帧。绘制后立即捕获 WebGL 缓冲区。
      draw(2 * Math.PI * i / frameCount);
      checkStopped();
      checkSize();
      const encoding = video.add(i / fps, 1 / fps);
      await (stopped ? Promise.race([encoding, stopped]) : encoding);
      checkStopped();
      progress((i + 1) / frameCount * 0.97);
    }
    checkStopped();
    video.close();
    await output.finalize();
    checkStopped();
    if (!target.buffer?.byteLength) throw new Error('No MP4 data was produced. Try exporting again.');
    const blob = new Blob([target.buffer], { type: 'video/mp4' });
    progress(1);
    return blob;
  } catch (error) {
    if (output && output.state !== 'finalized' && output.state !== 'canceled') {
      await output.cancel().catch(() => undefined);
    }
    checkStopped();
    throw error;
  } finally {
    if (wakeOnAbort) signal?.removeEventListener('abort', wakeOnAbort);
    active.delete(canvas);
  }
}
