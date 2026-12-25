// 仅供公开的短转台示例使用。静态资源服务可能忽略 Range，原生播放器需要能从任意字节开始读取。
export async function serveExampleVideo(request: Request, response: Response): Promise<Response> {
  if (response.status !== 200 || !/^video\/mp4\b/i.test(response.headers.get('content-type') ?? '')
      || response.headers.has('content-encoding')) return response;
  const headers = new Headers(response.headers);
  headers.set('Accept-Ranges', 'bytes');
  const full = () => new Response(response.body, { headers });
  const range = request.headers.get('Range')?.match(/^bytes=(\d*)-(\d*)$/i);
  const validator = request.headers.get('If-Range');
  if (request.method !== 'GET' || !range || !(range[1] || range[2])
      || (validator && (validator.startsWith('W/') || validator !== headers.get('ETag')))) return full();

  // ASSETS 在本地不带 Content-Length。仅分段请求、且缺少长度时才提前读取这三份小文件。
  const length = Number(headers.get('Content-Length'));
  const bytes = length ? null : await response.arrayBuffer();
  const size = bytes?.byteLength ?? length;
  const start = range[1] ? Number(range[1]) : Math.max(size - Number(range[2]), 0);
  const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start > end) {
    if (!bytes) await response.body?.cancel();
    headers.set('Content-Range', 'bytes */' + size);
    headers.delete('Content-Length');
    return new Response(null, { status: 416, headers });
  }
  headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  headers.set('Content-Length', String(end - start + 1));
  const body = !bytes && start === 0 && end === size - 1 ? response.body
    : new Uint8Array(bytes ?? await response.arrayBuffer(), start, end - start + 1);
  return new Response(body, { status: 206, headers });
}
