// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { DirectoryStrip, mountDirectoryStrip } from '../src/DirectoryStrip';
import { FidelityFooter } from '../src/FidelityChrome';
import links from '../shared/directory-links.json';

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it('renders one accessible link per directory in both static HTML and the React footer', () => {
  for (const component of [DirectoryStrip, FidelityFooter]) {
    document.body.innerHTML = renderToStaticMarkup(createElement(component));
    const nav = document.querySelector('nav.cmv-directories')!;
    const anchors = [...nav.querySelectorAll('a')];
    expect(nav.getAttribute('aria-label')).toBe('Tool directories');
    expect(anchors.map(a => a.getAttribute('href'))).toEqual(links.map(link => link.href));
    expect(new Set(anchors.map(a => a.hostname)).size).toBe(links.length);
    for (const [i, a] of anchors.entries()) {
      expect(a.target).toBe('_blank');
      expect(a.rel).toBe(links[i].rel);
      expect(a.relList.contains('noopener')).toBe(true);
      expect(a.textContent).toBe(links[i].name);
      const img = a.querySelector('img');
      expect(img?.src).toBe(links[i].badge?.src);
      if (img) {
        expect(img.alt).toBe(links[i].title);
        expect(img.getAttribute('referrerpolicy')).toBe('no-referrer');
      }
    }
  }
});

function fixture(reduce = false) {
  document.body.innerHTML = renderToStaticMarkup(createElement(DirectoryStrip));
  const nav = document.querySelector('nav')!;
  const track = nav.querySelector<HTMLElement>('.cmv-directory-track')!;
  const toggle = nav.querySelector('button')!;
  Object.defineProperties(track, { clientWidth: { value: 280 }, scrollWidth: { value: 1440 } });
  const motion = Object.assign(new EventTarget(), { matches: reduce });
  vi.stubGlobal('matchMedia', () => motion);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private change: (entries: {isIntersecting: boolean}[]) => void) {}
    observe() { this.change([{ isIntersecting: true }]); }
    disconnect() {}
  });
  let next: FrameRequestCallback | undefined;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { next = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { next = undefined; });
  const cleanup = mountDirectoryStrip(nav)!;
  const tick = () => { next?.(100); next?.(150); };
  return { nav, track, toggle, motion, cleanup, tick };
}

it('pauses and resumes at the current scroll position, stops for swipe and cancels on unmount', () => {
  const { track, toggle, tick, cleanup } = fixture();
  tick();
  expect(track.scrollLeft).toBeGreaterThan(0);
  toggle.click();
  expect(toggle.getAttribute('aria-label')).toBe('Resume scrolling');
  track.scrollLeft = 30;
  tick();
  expect(track.scrollLeft).toBe(30);
  toggle.click();
  tick();
  expect(track.scrollLeft).toBeGreaterThan(30);
  track.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerType: 'touch' }));
  track.scrollLeft = 50;
  tick();
  expect(track.scrollLeft).toBe(50);
  toggle.click();
  cleanup();
  tick();
  expect(track.scrollLeft).toBe(50);
});

it('keeps manual scrolling with reduced motion and restores text for a failed badge', () => {
  const { nav, track, toggle, motion, tick, cleanup } = fixture(true);
  tick();
  expect(track.scrollLeft).toBe(0);
  expect(toggle.hidden).toBe(true);
  motion.matches = false;
  motion.dispatchEvent(new Event('change'));
  tick();
  expect(track.scrollLeft).toBeGreaterThan(0);
  const badge = nav.querySelector('img')!;
  badge.dispatchEvent(new Event('error'));
  expect(badge.hidden).toBe(true);
  expect(badge.nextElementSibling?.textContent).toBeTruthy();
  cleanup();
});

it('does not move under the mouse or while a directory link has keyboard focus', () => {
  const { track, tick, cleanup } = fixture();
  track.dispatchEvent(Object.assign(new Event('pointerenter'), { pointerType: 'mouse' }));
  tick();
  expect(track.scrollLeft).toBe(0);
  track.dispatchEvent(new Event('pointerleave'));
  const link = track.querySelector('a')!;
  link.focus();
  tick();
  expect(track.scrollLeft).toBe(0);
  link.blur();
  tick();
  expect(track.scrollLeft).toBeGreaterThan(0);
  cleanup();
});
