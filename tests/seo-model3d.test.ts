import { readFileSync } from 'node:fs';
import examples from '../src/lib/model3d-samples.json';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { renderModel3dPage } from '../scripts/seo/model3d.mjs';
import { transformHome } from '../scripts/seo/home.mjs';
import { renderToolPage } from '../scripts/seo/pages.mjs';
import { toolPages } from '../scripts/seo/tool-content.mjs';
import { linkVideoModelTool } from '../scripts/seo/navigation.mjs';
import { generateLlmsFull } from '../scripts/seo/llms.mjs';
import { PUBLIC_PAGE_PATHS, siteAssetPath } from '../worker/site-routes';
import { applyPageSeo } from '../worker/seo';

const slug = '/3d-model-generator';
const canonical = 'https://cmotionvideo.com' + slug;
const home = readFileSync('reference/pages/index.html', 'utf8');
const html = renderModel3dPage(home);
const document = new JSDOM(html).window.document;
const schemas = Array.from(document.querySelectorAll('script[type="application/ld+json"]'),
  node => JSON.parse(node.textContent!));

describe('3D generator discovery', () => {
  it('serves one public tool without adding any private project URLs', async () => {
    expect(siteAssetPath(slug)).toBe(slug + '/index.html');
    expect(siteAssetPath(slug + '/')).toBe(slug + '/index.html');
    expect(PUBLIC_PAGE_PATHS.has(slug)).toBe(true);
    const locations = Array.from(readFileSync('public/sitemap.xml', 'utf8').matchAll(/<loc>(.*?)<\/loc>/g), m => m[1]);
    expect(locations.filter(url => url.includes(slug))).toEqual([canonical]);
    const page = () => new Response(html, { headers: { 'content-type': 'text/html' } });
    const response = await applyPageSeo(page(), new URL(canonical + '/?utm_source=sample#viewer'));
    expect(response.headers.get('X-Robots-Tag')).toBeNull();
    expect(await response.text()).toContain('rel="canonical" href="' + canonical + '"');
    const unknown = await applyPageSeo(page(), new URL(canonical + '/private'));
    expect(unknown.headers.get('X-Robots-Tag')).toBe('noindex');
  });

  it('keeps the 3D work area directly below the introduction and before the FAQ', () => {
    expect(document.documentElement.lang).toBe('en');
    expect(document.title).toBe('3D Model Generator — Text to 3D with Claude Opus 5.6, GLB & MP4');
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    expect(document.querySelector('h1')?.textContent).toBe('3D Model Generator');
    expect(document.querySelectorAll('#cmv-model3d')).toHaveLength(1);
    expect(document.querySelector('main > header + #cmv-model3d')).toBeTruthy();
    expect(html.indexOf('id="cmv-model3d"')).toBeLessThan(html.indexOf('id="faq"'));
    for (const id of ['cmv-account', 'cmv-support']) expect(document.getElementById(id)).toBeTruthy();
    expect(document.querySelector('footer a[href^="mailto:"]')?.getAttribute('href')).toBe('mailto:hello@cmotionvideo.com');
    expect(document.querySelector('main a[href="/opus-5-5-video-generator"]')).toBeTruthy();
  });

  it('offers three real, downloadable examples even without executing the viewer', () => {
    expect(document.querySelectorAll('#examples article')).toHaveLength(3);
    for (const [i, { id, prompt }] of examples.entries()) {
      const card = document.querySelector('#examples article#' + id)!;
      const base = '/model3d/examples/' + id;
      const count = [16, 23, 35][i];
      expect(card.querySelector('.model3d-prompt')?.lastChild?.textContent).toBe(prompt);
      expect(card.querySelector('h3 span')?.textContent).toBe(count + ' parts');
      expect(card.querySelector('[data-model-example]')?.getAttribute('data-model-example')).toBe(id);
      const player = card.querySelector('video[controls][playsinline][preload="none"]')!;
      expect(player.getAttribute('poster')).toBe(base + '.jpg');
      expect(player.getAttribute('src')).toBe(base + '.mp4');
      for (const ext of ['glb', 'mp4', 'jpg']) {
        const a = card.querySelector('a[href="' + base + '.' + ext + '"]');
        expect(a).toBeTruthy();
        if (ext !== 'jpg') expect(a?.hasAttribute('download')).toBe(true);
      }
      const glb = readFileSync('public' + base + '.glb');
      expect(glb.toString('ascii', 0, 4)).toBe('glTF');
      expect(glb.readUInt32LE(8)).toBe(glb.length);
      const scene = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)));
      expect(scene.meshes).toHaveLength(count);
      expect(scene.buffers).toEqual([{ byteLength: expect.any(Number) }]);
      expect(readFileSync('public' + base + '.jpg').readUInt16BE(0)).toBe(0xffd8);
      const video = readFileSync('public' + base + '.mp4');
      expect(video.toString('ascii', 4, 8)).toBe('ftyp');
      expect(video.byteLength).toBeLessThan(6 * 1024 * 1024);
    }
  });

  it('links answers to real examples, instructions and pricing', () => {
    expect(document.querySelectorAll('#faq details p a')).toHaveLength(8);
    expect(document.querySelector('#faq a[href="/pricing#credit-pack"]')).toBeTruthy();
    for (const link of document.querySelectorAll('main a[href^="#"]')) {
      expect(document.querySelectorAll(link.getAttribute('href')!)).toHaveLength(1);
    }
    expect(html).not.toMatch(/aggregateRating|api\/models3d|APIMart/i);
  });

  it('matches URL, description, sharing image and breadcrumb to the tool', () => {
    expect(document.querySelectorAll('link[rel="canonical"]')).toHaveLength(1);
    expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(canonical);
    expect(document.querySelector('meta[property="og:url"]')?.getAttribute('content')).toBe(canonical);
    const image = 'https://cmotionvideo.com/og/3d-model-generator.png';
    for (const selector of ['meta[property="og:image"]', 'meta[name="twitter:image"]']) {
      expect(document.querySelector(selector)?.getAttribute('content')).toBe(image);
    }
    const png = readFileSync('public/og/3d-model-generator.png');
    expect(png.subarray(0,8).toString('hex')).toBe('89504e470d0a1a0a');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
    expect(schemas.map(s => s['@type']).sort()).toEqual(['BreadcrumbList', 'FAQPage', 'WebApplication']);
    expect(schemas.find(s => s['@type'] === 'BreadcrumbList').itemListElement.at(-1).item).toBe(canonical);
    expect(schemas.find(s => s['@type'] === 'WebApplication')).toMatchObject({
      name: '3D Model Generator', url: canonical, image,
      description: document.querySelector('meta[name="description"]')?.getAttribute('content'),
    });
  });

  it('explains free editing, generation credits, pass limits and H.264 in the visible FAQ and schema', () => {
    const entries = Array.from(document.querySelectorAll('#faq details'), detail => ({
      '@type': 'Question', name: detail.querySelector('h3')?.textContent,
      acceptedAnswer: { '@type': 'Answer', text: detail.querySelector('p')?.textContent },
    }));
    expect(schemas.find(s => s['@type'] === 'FAQPage').mainEntity).toEqual(entries);
    const text = document.querySelector('#faq')?.textContent;
    for (const term of ['proportions', 'GLB is free', 'single-video pass', 'before you submit', 'H.264', 'Blender']) {
      expect(text).toContain(term);
    }
    expect(text).toContain('Generating a new 3D model with AI costs 60 credits');
    expect(text).toContain('Each AI edit to a saved design costs 60 credits');
    expect(text).toContain('If generation or an AI edit fails, we return your credits');
  });

  it('links to the tool from desktop and mobile menus, the homepage and relevant video tools', () => {
    const video = readFileSync('reference/pages/opus-5-5-video-generator/index.html', 'utf8');
    for (const source of [transformHome(home), linkVideoModelTool(video), html]) {
      const doc = new JSDOM(source).window.document;
      for (const menu of ['.nav', '.mnav-list']) {
        expect(doc.querySelectorAll(menu + ' a[href="' + slug + '"]')).toHaveLength(1);
      }
      if (source !== html) expect(doc.querySelector('main a[href="' + slug + '"]')).toBeTruthy();
    }
    for (const tool of toolPages) expect(renderToolPage(home, tool)).toContain('href="' + slug + '"');
  });

  it('includes the stable URL in both LLM documents and keeps the full corpus reproducible', () => {
    const full = generateLlmsFull(home);
    expect(full).toBe(readFileSync('public/llms-full.txt', 'utf8'));
    expect(full).toContain(canonical);
    const brief = readFileSync('public/llms.txt', 'utf8');
    expect(brief).toContain(canonical);
    expect(brief).toContain('60 credits');
  });
});
