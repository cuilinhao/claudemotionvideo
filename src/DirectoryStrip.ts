import { createElement as h } from 'react';
import links from '../shared/directory-links.json' with { type: 'json' };

// 静态构建与 React 路由共用同一份标记，每站只有一个真实链接和一个键盘焦点。
export function DirectoryStrip() {
  return h('nav', { className: 'wrap cmv-directories', 'aria-label': 'Tool directories', ref: mountDirectoryStrip },
    h('button', { type: 'button', hidden: true, 'aria-label': 'Pause scrolling' },
      h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'currentColor', 'aria-hidden': true },
        h('path', { d: 'M3 2h4v12H3zm6 0h4v12H9z' }),
        h('path', { d: 'M4 1.5v13L15 8z' }))),
    h('div', { className: 'cmv-directory-track' }, links.map(({ name, href, title, rel, badge }) =>
      h('a', { key: href, href, title, rel, target: '_blank' },
        badge && h('img', { ...badge, className: 'cmv-directory-badge', alt: title ?? name,
          loading: 'lazy', decoding: 'async', referrerPolicy: 'no-referrer' }),
        h('span', null, name)))));
}

// 直接滚动原生横向列表，到达两端时折返。暂停后可从原处手动滑动，无需复制徽章。
export function mountDirectoryStrip(nav: HTMLElement | null) {
  if (!nav) return;
  const track = nav.querySelector<HTMLElement>('.cmv-directory-track')!;
  const button = nav.querySelector('button')!;
  const controller = new AbortController();
  const { signal } = controller;
  for (const img of nav.querySelectorAll('img')) {
    const fallback = () => { img.hidden = true; };
    img.addEventListener('error', fallback, { signal });
    if (img.complete && !img.naturalWidth) fallback();
  }
  if (!window.matchMedia || !window.IntersectionObserver || !window.ResizeObserver) {
    return () => controller.abort();
  }

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let visible = false;
  let paused = false;
  let hovering = false;
  let direction = 1;
  let frame = 0;
  let lastTime = 0;
  let position = 0;
  let end = 0;
  function step(time: number) {
    if (lastTime) position += direction * Math.min(time - lastTime, 60) * 0.032;
    lastTime = time;
    if (position >= end || position <= 0) {
      direction = position >= end ? -1 : 1;
      position = Math.max(0, Math.min(position, end));
    }
    track.scrollLeft = position;
    frame = requestAnimationFrame(step);
  }
  function update() {
    cancelAnimationFrame(frame);
    end = track.scrollWidth - track.clientWidth;
    button.hidden = reduced.matches || end <= 0;
    button.setAttribute('aria-label', paused ? 'Resume scrolling' : 'Pause scrolling');
    button.toggleAttribute('data-paused', paused);
    if (button.hidden || paused || hovering || !visible || track.matches(':focus-within')) return;
    position = track.scrollLeft;
    lastTime = 0;
    frame = requestAnimationFrame(step);
  }
  function pause() { paused = true; update(); }
  button.addEventListener('click', () => { paused = !paused; update(); }, { signal });
  track.addEventListener('pointerenter', e => { hovering = e.pointerType === 'mouse'; update(); }, { signal });
  track.addEventListener('pointerleave', () => { hovering = false; update(); }, { signal });
  track.addEventListener('pointerdown', e => { if (e.pointerType !== 'mouse') pause(); }, { signal });
  track.addEventListener('wheel', e => { if (e.deltaX || e.shiftKey) pause(); }, { passive: true, signal });
  track.addEventListener('focusin', update, { signal });
  track.addEventListener('focusout', update, { signal });
  reduced.addEventListener('change', update, { signal });
  const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; update(); });
  const resize = new ResizeObserver(update);
  observer.observe(nav);
  resize.observe(track);
  return () => {
    controller.abort();
    observer.disconnect();
    resize.disconnect();
    cancelAnimationFrame(frame);
  };
}
