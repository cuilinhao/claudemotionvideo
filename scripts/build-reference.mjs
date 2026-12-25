import { copyFile, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DirectoryStrip } from '../src/DirectoryStrip.ts';
import { transformHome } from './seo/home.mjs';
import { toolPages } from './seo/tool-content.mjs';
import { renderToolPage } from './seo/pages.mjs';
import { effectRoutes } from './seo/effect-routes.mjs';
import { effectContent } from './seo/effect-content.mjs';
import { renderEffectPage } from './seo/effect-pages.mjs';
import { generateLlmsFull } from './seo/llms.mjs';
import { linkLibraryTool, linkVideoModelTool } from './seo/navigation.mjs';
import { model3dPage, renderModel3dPage } from './seo/model3d.mjs';
import { linkModelPricing } from './seo/model3d-pricing.mjs';
import { issues, index } from './blog/issues.mjs';
import { renderBlog, renderIssue } from './blog/render.mjs';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const templates = path.join(root, 'reference', 'pages');
const reactEntry = path.join(dist, 'index.html');
const referenceEntry = path.join(dist, 'reference.html');
const staticRoutes = [
  'index.html',
  'pricing/index.html',
  'blogs/index.html',
  'terms/index.html',
  'privacy/index.html',
  'opus-5-5-video-generator/index.html',
  'examples/index.html',
  'effects/index.html',
  'featured/index.html',
  'contact/index.html',
  'refunds/index.html',
  'blogs/opus-5-5-video-prompt-guide/index.html',
  'blogs/opus-5-5-video-examples/index.html',
  'blogs/ai-motion-video-guide/index.html',
  'blogs/ai-motion-video-guide/en/index.html',
];
const appRoutes = [
  'studio/index.html',
  'my-videos/index.html',
  'reset-password/index.html',
  'sign-in/index.html',
  'account/index.html',
  '404.html',
];

function extractAppTags(html) {
  const script = html.match(/<script\b(?=[^>]*type="module")(?=[^>]*\bsrc="[^"]+")[^>]*><\/script>/i)?.[0];
  const styles = [...html.matchAll(/<link\b(?=[^>]*rel="stylesheet")(?=[^>]*\bhref="[^"]+")[^>]*>/gi)].map((m) => m[0]);
  if (!script || styles.length === 0) {
    throw new Error('Vite reference.html must contain the built module script and stylesheet link.');
  }
  return { script, styles };
}

// 在公共页脚内生成可直接抓取的链接，博客正文也包含 footer，不能按标签替换。
const directories = renderToStaticMarkup(createElement(DirectoryStrip));
const footerStart = '<div class="wrap foot-bottom">';
function injectAppTags(html, tags) {
  if (html.includes('data-cmv-app-bundle')) return html;
  if (html.split(footerStart).length !== 2) throw new Error('Expected one site footer per public page.');
  html = html.replace(footerStart, () => directories + footerStart);
  const bundle = `${tags.styles.join('\n')}\n${tags.script.replace('<script ', '<script data-cmv-app-bundle ')}\n`;
  if (!/<\/head>/i.test(html)) throw new Error('Static page is missing </head>.');
  return html.replace(/<\/head>/i, `${bundle}</head>`);
}

async function ensureReactShells() {
  const shell = await readFile(reactEntry, 'utf8');
  for (const route of appRoutes) {
    const destination = path.join(dist, route);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(reactEntry, destination);
  }
  return shell;
}

async function build() {
  let entries;
  try {
    entries = await readdir(templates, { withFileTypes: true });
  } catch {
    throw new Error(`Reference templates not found: ${templates}`);
  }
  if (!entries.length) throw new Error('Reference template directory is empty.');
  let appHtml;
  try {
    appHtml = await readFile(referenceEntry, 'utf8');
  } catch {
    throw new Error('Expected dist/reference.html from the Vite multi-page build; refusing to build static pages without the React bridge entry.');
  }
  const tags = extractAppTags(appHtml);
  await ensureReactShells();

  const manifest = JSON.parse(await readFile(path.join(root, 'shared/astra-posts.json'), 'utf8'));
  if (JSON.stringify(manifest) !== JSON.stringify(index)) throw new Error('Run node scripts/blog/sync.mjs before building.');
  for (const route of staticRoutes) {
    const source = path.join(templates, route);
    const html = await readFile(source, 'utf8');
    if (/<script\b[^>]*(?:umami|googletagmanager|google-analytics)/i.test(html)) {
      throw new Error(`Tracking script remains in ${source}`);
    }
    if (/component-url="[^"]*(?:AccountMenu|SupportChat)/.test(html)) {
      throw new Error(`Dynamic original account/support island remains in ${source}`);
    }
    const destination = path.join(dist, route);
    await mkdir(path.dirname(destination), { recursive: true });
    let output = html;
    if (route === 'index.html') output = transformHome(html);
    if (route === 'pricing/index.html') output = linkModelPricing(html);
    if (route === 'opus-5-5-video-generator/index.html') output = linkVideoModelTool(html);
    if (['examples/index.html', 'effects/index.html'].includes(route)) output = linkLibraryTool(html);
    if (route === 'blogs/index.html') {
      for (const issue of issues) {
        const folder = path.join(dist, issue.path.slice(1));
        await mkdir(folder, { recursive: true });
        await writeFile(path.join(folder, 'index.html'), injectAppTags(renderIssue(html, issue), tags));
      }
      await writeFile(destination, injectAppTags(renderBlog(html, issues), tags));
    } else {
      await writeFile(destination, injectAppTags(output, tags));
    }
  }

  const homepageSource = await readFile(path.join(templates, 'index.html'), 'utf8');
  const modelFolder = path.join(dist, model3dPage.path.slice(1));
  await mkdir(modelFolder, { recursive: true });
  await writeFile(path.join(modelFolder, 'index.html'), injectAppTags(renderModel3dPage(homepageSource), tags));

  for (const page of toolPages) {
    const destination = path.join(dist, page.path.slice(1), 'index.html');
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, injectAppTags(renderToolPage(homepageSource, page), tags));
  }

  for (const route of effectRoutes) {
    const content = effectContent.find(effect => effect.slug === route.slug);
    if (!content) throw new Error(`Missing effect content for ${route.slug}`);
    const destination = path.join(dist, 'effects', route.slug, 'index.html');
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, injectAppTags(renderEffectPage(homepageSource, { ...route, ...content }), tags));
  }

  const llmsFull = generateLlmsFull(homepageSource);
  await writeFile(path.join(root, 'public', 'llms-full.txt'), llmsFull);
  await writeFile(path.join(dist, 'llms-full.txt'), llmsFull);

  const alias = path.join(dist, 'refund', 'index.html');
  await mkdir(path.dirname(alias), { recursive: true });
  await writeFile(alias, '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/refunds"><link rel="canonical" href="https://cmotionvideo.com/refunds"><title>Redirecting…</title></head><body><p>Redirecting to <a href="/refunds">Refund Policy</a>.</p><script>location.replace("/refunds"+location.search+location.hash)</script></body></html>\n');
  await unlink(referenceEntry);
  console.log(`Built ${staticRoutes.length} reference pages, ${issues.length} Astra posts, ${toolPages.length + 1} tool pages, ${effectRoutes.length} effect pages, ${appRoutes.length} React route shells, and /refund redirect.`);
}

build().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
