import astraPosts from '../shared/astra-posts.json' with { type: 'json' };

export const PUBLIC_PAGE_PATHS = new Set([
  ...astraPosts.map(post => post.path),
  '/effects/letter-drop-animation', '/effects/masked-rise-animation',
  '/effects/typewriter-cursor-animation', '/effects/stretch-slide-in-animation',
  '/effects/squash-and-stretch-animation', '/effects/outline-echo-effect',
  '/effects/decode-scramble-text-effect', '/effects/skewed-wipe-transition',
  '/text-animation-generator', '/animated-title-generator', '/3d-model-generator',
  '/', '/pricing', '/examples', '/effects', '/blogs', '/contact', '/terms', '/privacy', '/refunds',
  '/featured', '/opus-5-5-video-generator',
  '/blogs/opus-5-5-video-prompt-guide', '/blogs/opus-5-5-video-examples',
  '/blogs/ai-motion-video-guide', '/blogs/ai-motion-video-guide/en',
]);
const APP_PAGE_PATHS = new Set(['/studio', '/my-videos', '/account', '/sign-in', '/reset-password']);

/** Resolve known pages only. Unknown paths must stay 404, never fall back to home. */
export function siteAssetPath(pathname: string) {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  if (PUBLIC_PAGE_PATHS.has(normalized) || APP_PAGE_PATHS.has(normalized)) {
    return `${normalized === '/' ? '' : normalized}/index.html`;
  }
  if (/^\/studio\/v\/[\w-]{1,160}$/.test(normalized)) return '/studio/index.html';
  return pathname;
}
