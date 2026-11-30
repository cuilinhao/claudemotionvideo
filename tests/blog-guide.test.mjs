import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

const origin = 'https://cmotionvideo.com';
const chinese = '/blogs/ai-motion-video-guide';
const english = `${chinese}/en`;
const readPage = path => new JSDOM(readFileSync(`reference/pages${path}/index.html`, 'utf8'), {
  url: origin + path,
}).window.document;

describe('localized AI motion video guide', () => {
  it.each([
    ['zh-CN', chinese, 'en', english],
    ['en', english, 'zh-CN', chinese],
  ])('identifies the %s guide and links to its translation', (language, path, otherLanguage, otherPath) => {
    const page = readPage(path);
    expect(page.documentElement.lang).toBe(language);
    expect(page.querySelector('link[rel="canonical"]').href).toBe(origin + path);
    expect(Object.fromEntries(
      Array.from(page.querySelectorAll('head link[rel="alternate"][hreflang]'), link => [link.hreflang, link.href]),
    )).toEqual({ 'zh-CN': origin + chinese, en: origin + english, 'x-default': origin + english });
    expect(page.querySelector(`header.post-head a[hreflang="${otherLanguage}"]`).href).toBe(origin + otherPath);
    const posting = [...page.querySelectorAll('script[type="application/ld+json"]')]
      .map(script => JSON.parse(script.textContent)).find(schema => schema['@type'] === 'BlogPosting');
    expect(posting).toMatchObject({ url: origin + path, inLanguage: language });
  });

  it('keeps the translation complete and makes both languages discoverable from the blog index', () => {
    const original = readPage(chinese);
    const translation = readPage(english);
    const listing = readPage('/blogs');
    expect(listing.querySelector(`main a[href="${chinese}"]`)).not.toBeNull();
    expect(listing.querySelector(`main a[href="${english}"]`)).not.toBeNull();
    const structure = page => ({
      headings: [...page.querySelectorAll('.prose :is(h2, h3, h4)')].map(heading => [heading.tagName, heading.id]),
      tables: [...page.querySelectorAll('.prose table')].map(table => [...table.rows].map(row => row.cells.length)),
      links: [...page.querySelectorAll('.prose a')].map(link => link.getAttribute('href')),
    });
    expect(structure(translation)).toEqual(structure(original));
  });
});
