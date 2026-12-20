import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { index, issues, validateIssues } from '../scripts/blog/issues.mjs';
import { renderBlog, renderIssue } from '../scripts/blog/render.mjs';
import { PUBLIC_PAGE_PATHS, siteAssetPath } from '../worker/site-routes';

const source = readFileSync('reference/pages/blogs/index.html', 'utf8');
const doc = html => new JSDOM(html).window.document;
const sample = () => JSON.parse(readFileSync('scripts/blog/issues/001.json', 'utf8'));

describe('Astra video prompt articles', () => {
  it('features the latest issue, lists the archive and keeps existing articles', () => {
    const posts = [{...issues[0], path:'/blogs/next'}, ...issues];
    const listing = doc(renderBlog(source, posts));
    expect(listing.querySelector('main a').getAttribute('href')).toBe('/blogs/next');
    for (const post of posts) expect(listing.querySelectorAll('main a[href="' + post.path + '"]')).toHaveLength(1);
    for (const a of doc(source).querySelectorAll('main a')) expect(listing.querySelector('main a[href="' + a.getAttribute('href') + '"]')).toBeTruthy();
    expect(JSON.parse(readFileSync('shared/astra-posts.json', 'utf8'))).toEqual(index);
  });

  it.each(issues)('matches all five clips, credits, prompts and metadata for $path', issue => {
    const d = doc(renderIssue(source, issue));
    expect(PUBLIC_PAGE_PATHS.has(issue.path)).toBe(true);
    expect(siteAssetPath(issue.path)).toBe(issue.path + '/index.html');
    expect(d.querySelectorAll('h1')).toHaveLength(1);
    expect(d.querySelector('meta[name=referrer]').content).toBe('same-origin');
    const json = JSON.parse(d.querySelector('script[type="application/ld+json"]').textContent);
    expect(json.url).toBe('https://cmotionvideo.com' + issue.path);
    expect(json.video).toHaveLength(5);
    const sections = [...d.querySelectorAll('.astra-clip')];
    expect(sections).toHaveLength(5);
    sections.forEach((s,i) => {
      const c = issue.cases[i];
      expect(s.querySelector('video').src).toBe(c.src);
      expect(s.querySelector('video').poster).toBe(c.poster);
      expect(s.querySelector('figcaption a').href).toBe('https://x.com/' + c.author + '/status/' + c.post);
      expect(s.querySelector('.astra-actions a').href).toContain('/status/' + (c.promptPost || c.post));
      expect(s.querySelector('button').dataset.copy).toBe(c.prompt);
      expect(s.querySelector('.astra-text p').textContent).toBe(c.prompt);
      expect(json.video[i].contentUrl).toBe(c.src);
    });
  });

  it('rejects missing, reused or mismatched material, but permits a separate launch and nightly edition', () => {
    const first = {number:'001', data:sample()};
    const next = {number:'002', data:sample()};
    expect(() => validateIssues([first,next])).toThrow('Repeated Astra entry: slot:');
    next.data.edition = 'nightly';
    expect(() => validateIssues([first,next])).toThrow('Repeated Astra entry: post:');
    for (const [i, clip] of next.data.cases.entries()) {
      const mediaId = clip.src.split('/')[4];
      const newId = '900000000000000000' + i;
      clip.post = newId;
      clip.src = clip.src.replace(mediaId, newId);
      clip.poster = clip.poster.replace(mediaId, newId);
      clip.prompt += ' Another take.';
    }
    expect(validateIssues([first,next]).map(i => i.number)).toEqual(['002','001']);
    next.data.cases.pop();
    expect(() => validateIssues([next])).toThrow();
    for (const key of ['src','poster','prompt','post']) {
      const data=sample();
      data.cases[0][key]=data.cases[1][key];
      expect(() => validateIssues([{number:'003',data}])).toThrow();
    }
    const unsafe = sample();
    unsafe.cases[0].src = unsafe.cases[0].src.replace('video.twimg.com','video.twimg.com.example.org');
    expect(() => validateIssues([{number:'004',data:unsafe}])).toThrow();
  });
});
