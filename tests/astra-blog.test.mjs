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
    expect(json.video).toHaveLength(issue.spotlight ? 6 : 5);
    const sections = [...d.querySelectorAll('.astra-clip:not(#spotlight)')];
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

  function withSpotlight(model = 'Claude Opus 5.6') {
    const data = sample();
    const clip = JSON.parse(readFileSync('scripts/blog/issues/002.json', 'utf8')).cases[0];
    data.edition = 'nightly';
    data.spotlight = { ...clip, model };
    return { number: '020', data };
  }

  it.each([
    'GPT-6.3 Astra', 'Claude Opus 5.6',
    'GPT-6.3 Astra vs Claude Opus 5.6', 'GPT-6.3 Astra + Claude Opus 5.6',
  ])(
    'credits the extra video separately for %s and includes its copyable prompt', model => {
      const [issue] = validateIssues([withSpotlight(model)]);
      const d = doc(renderIssue(source, issue));
      const bonus = d.querySelector('#spotlight');
      expect(d.querySelectorAll('video')).toHaveLength(6);
      expect(d.querySelectorAll('[data-copy]')).toHaveLength(6);
      expect(bonus.querySelector('[data-copy]').dataset.copy).toBe(issue.spotlight.prompt);
      expect(bonus.querySelector('.astra-text strong').textContent).toBe(issue.spotlight.label);
      expect(bonus.textContent).toContain(model);
      expect(bonus.querySelector('figcaption a').href).toBe('https://x.com/' + issue.spotlight.author + '/status/' + issue.spotlight.post);
      expect(bonus.querySelector('video').poster).toBe(issue.spotlight.poster);
      expect(bonus.querySelector('video').src).toBe(issue.spotlight.src);
      expect(d.querySelector('.astra-end').textContent).not.toContain('The creators used GPT-6.3 Astra');
      const json = JSON.parse(d.querySelector('script[type="application/ld+json"]').textContent);
      expect(json.video).toHaveLength(6);
      expect(json.video[5].contentUrl).toBe(issue.spotlight.src);
      expect(doc(renderBlog(source, [issue])).querySelector('.post-feature').textContent).toContain('Bonus video');
    });

  it('requires a nonblank prompt and label for all new videos, including the optional bonus', () => {
    for (const fields of [{}, {prompt:'Only text'}, {label:'Only label'},
      {prompt:'   ', label:'Studio adaptation'}, {prompt:'A brief', label:'  '}]) {
      for (const target of ['case', 'spotlight']) {
        const entry = withSpotlight();
        const clip = target === 'case' ? entry.data.cases[0] : entry.data.spotlight;
        for (const key of ['prompt', 'label', 'promptPost', 'lang']) delete clip[key];
        Object.assign(clip, fields);
        expect(() => validateIssues([entry])).toThrow();
      }
    }
    const entry = withSpotlight();
    delete entry.data.spotlight;
    const [issue] = validateIssues([entry]);
    expect(doc(renderIssue(source, issue)).querySelectorAll('[data-copy]')).toHaveLength(5);
  });

  it('preserves only the original promptless video in the published issue 005', () => {
    const data = JSON.parse(readFileSync('scripts/blog/issues/005.json', 'utf8'));
    const [archive] = validateIssues([{number:'005', data}]);
    expect(doc(renderIssue(source, archive)).querySelector('#spotlight [data-copy]')).toBeNull();
    expect(() => validateIssues([{number:'006', data}])).toThrow();
    for (const change of [
      d => { d.date = '2026-12-25'; },
      d => { d.spotlight.post = '2135331713165431138'; },
      d => { d.spotlight.author = 'another_author'; },
      d => {
        const other = withSpotlight().data.spotlight;
        d.spotlight.src = other.src;
        d.spotlight.poster = other.poster;
      },
    ]) {
      const copy = structuredClone(data);
      change(copy);
      expect(() => validateIssues([{number:'005', data:copy}])).toThrow();
    }
  });

  it('checks the bonus prompt against the five main prompts', () => {
    const entry = withSpotlight();
    entry.data.spotlight.prompt = entry.data.cases[0].prompt;
    expect(() => validateIssues([entry])).toThrow('Repeated Astra entry: prompt:');
  });

  it('keeps five required prompts and permits only one distinct, credited spotlight', () => {
    for (const change of [
      d => d.cases.pop(), d => d.cases.push(d.cases[0]), d => { d.spotlight = [d.spotlight]; },
      d => { d.spotlight.model = 'Opus 5.5'; }, d => { delete d.spotlight.model; },
      d => { d.spotlight.post = d.cases[0].post; },
      d => { d.spotlight.src = d.cases[0].src; d.spotlight.poster = d.cases[0].poster; },
      d => { d.spotlight.published = '2099-12-31'; }, d => { d.spotlight.poster = d.cases[2].poster; },
    ]) {
      const entry = withSpotlight();
      change(entry.data);
      expect(() => validateIssues([entry])).toThrow();
    }
    const previous = {number:'002',data:JSON.parse(readFileSync('scripts/blog/issues/002.json','utf8'))};
    const entry = withSpotlight();
    entry.data.date = '2026-12-23';
    expect(() => validateIssues([previous,entry])).toThrow('Repeated Astra entry: post:');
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
