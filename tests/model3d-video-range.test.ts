import { expect, it } from 'vitest';
import { serveExampleVideo } from '../worker/model3d-video';

const url = 'https://cmotionvideo.com/model3d/examples/chair.mp4';
const file = () => new Response('0123456789', { headers: {
  'Content-Type': 'video/mp4', 'Content-Length': '10', ETag: '"v1"',
} });

it.each([
  ['0-1', '0-1', '01'], ['3-6', '3-6', '3456'], ['5-', '5-9', '56789'],
  ['-3', '7-9', '789'], ['0-99', '0-9', '0123456789'],
])('serves video bytes %s from a full asset', async (range, bounds, expected) => {
  const response = await serveExampleVideo(new Request(url, { headers: { Range: 'bytes=' + range } }), file());
  expect(response.status).toBe(206);
  expect(response.headers.get('Content-Range')).toBe('bytes ' + bounds + '/10');
  expect(response.headers.get('Content-Length')).toBe(String(expected.length));
  expect(await response.text()).toBe(expected);
});

it('rejects a seek beyond EOF and leaves upstream partial responses alone', async () => {
  const req = new Request(url, { headers: { Range: 'bytes=11-' } });
  const response = await serveExampleVideo(req, file());
  expect(response.status).toBe(416);
  expect(response.headers.get('Content-Range')).toBe('bytes */10');
  const partial = new Response('partial', { status: 206 });
  expect(await serveExampleVideo(req, partial)).toBe(partial);
});

it('preserves downloads, multi-range fallback and changed files', async () => {
  for (const headers of [new Headers(), new Headers({ Range: 'bytes=0-1,3-5' }),
    new Headers({ Range: 'bytes=3-', 'If-Range': '"v0"' })]) {
    const response = await serveExampleVideo(new Request(url, { headers }), file());
    expect(response.status).toBe(200);
    expect(response.headers.get('Accept-Ranges')).toBe('bytes');
    expect(await response.text()).toBe('0123456789');
  }
});

it('supports local assets served without a content length', async () => {
  const asset = file();
  asset.headers.delete('Content-Length');
  const response = await serveExampleVideo(new Request(url, { headers: { Range: 'bytes=0-1' } }), asset);
  expect(response.status).toBe(206);
  expect(response.headers.get('Content-Range')).toBe('bytes 0-1/10');
  expect(await response.text()).toBe('01');
});
