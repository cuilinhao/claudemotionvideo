import { issueVideos } from './issues.mjs';
import { escapeHtml as e, jsonLd, metadata, origin } from '../seo/shared.mjs';

const date = value => `<time datetime="${value}">${new Date(value).toLocaleDateString('en-US',
  { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}</time>`;
const link = (item, id = item.post) => `https://x.com/${item.author}/status/${id}`;
const duration = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const withStyle = html => html.replace('</head>', '<link rel="stylesheet" href="/astra-blog.css"></head>');

export function renderBlog(source, [latest, ...previous]) {
  const lead = latest.cases[0];
  const page = {
    path: '/blogs',
    title: 'AI Video Prompts and Motion Design Guides · Claude Motion Video',
    description: 'Explore GPT-6.3 Astra video prompts with clips from their creators, plus guides to making motion graphics with Claude Opus 5.5.',
  };
  const heading = `<div class="page-head"><h1>Video prompts and guides</h1><p>Watch the results, copy the prompts and see how creators direct each shot.</p></div>
<a class="post-feature" href="${latest.path}">
  <img class="astra-cover" referrerpolicy="no-referrer" src="${e(lead.poster)}" alt="${e(lead.alt)}" width="1280" height="720" fetchpriority="high">
  <div class="post-body"><p class="post-meta">GPT-6.3 Astra · Issue ${latest.number} · ${date(latest.date)}${latest.spotlight ? ' · Bonus video' : ''}</p>
  <h2>${e(latest.title)}</h2><p>${e(latest.description)}</p></div>
</a>
${previous.length ? `<details class="astra-archive" open><summary>Previous Astra issues</summary>
  ${previous.map(item => `<a href="${item.path}">${date(item.date)}<span>${e(item.title)}</span></a>`).join('')}
</details>` : ''}
<h2 class="astra-guides">Motion design guides</h2>`;
  const marker = /<div class="page-head">[\s\S]*?<\/div>/;
  if (!marker.test(source)) throw new Error('Blog heading missing');
  return withStyle(metadata(source, page).replace(marker, () => heading));
}

function renderPrompt(item) {
  return `<div class="astra-text"><strong>${e(item.label)}</strong><p lang="${item.lang || 'en'}">${e(item.prompt)}</p></div>
      <div class="astra-actions">
        <button type="button" class="btn" data-copy="${e(item.prompt)}" aria-label="Copy prompt for ${e(item.title)}">Copy prompt</button>
        <a href="${link(item, item.promptPost)}" target="_blank" rel="noopener noreferrer">${item.article ? 'Read the full template' : item.promptPost ? 'Read the original prompt' : 'View original post'} ↗</a>
      </div>`;
}

function renderClip(item, i) {
  const id = item.model ? 'spotlight' : 'clip-' + (i + 1);
  const credit = item.model ? `<p class="post-meta">Bonus video · ${e(item.model)}</p>` : '';
  const byline = `@${item.author} · ${item.likes.toLocaleString('en-US')} ${item.article ? 'article ' : ''}likes`;
  return `<section class="astra-clip" id="${id}" aria-labelledby="name-${i + 1}">
    <figure>
      <video controls playsinline preload="none"${item.vertical ? ' class="portrait"' : ''} poster="${e(item.poster)}" src="${e(item.src)}" aria-label="${e(item.title)}"></video>
      <figcaption><a href="${link(item)}" target="_blank" rel="noopener noreferrer">${byline} ↗</a>
        <span>${date(item.published)} · ${duration(item.duration)}</span></figcaption>
    </figure>
    <div class="astra-brief">
      ${credit}<h2 id="name-${i+1}">${e(item.title)}</h2>
      <p>${e(item.note)}</p>
      ${item.prompt ? renderPrompt(item) : `<div class="astra-actions"><a href="${link(item)}" target="_blank" rel="noopener noreferrer">View original post ↗</a></div>`}
    </div>
  </section>`;
}

export function renderIssue(source, issue) {
  const {path, title, description, cases} = issue;
  const url = origin + path;
  const image = cases[0].poster;
  const videos = issueVideos(issue);
  const credits = issue.spotlight
    ? 'The first five examples use GPT-6.3 Astra. The bonus video lists its own model credits.'
    : 'The creators used GPT-6.3 Astra in their own workflows. Each adaptation links to the creator’s full instructions.';
  const posting = {
    '@type': 'BlogPosting', headline: title, url, mainEntityOfPage: url, description, image,
    inLanguage: 'en', datePublished: issue.date, author: {'@type':'Organization', name:'Claude Motion Video', url:origin + '/'},
    video: videos.map(c => ({
      '@type':'VideoObject', name:c.title, description:c.model ? c.model + ' · ' + c.note : c.note, thumbnailUrl:c.poster, uploadDate:c.published,
      duration:`PT${c.duration}S`, contentUrl:c.src, url:link(c), author:{'@type':'Person', name:'@' + c.author},
    })),
  };
  const main = `<main class="wrap astra-post"><article>
    <header class="astra-head">
      <div class="astra-date"><a href="/blogs">All articles</a> / Issue ${issue.number} · ${date(issue.date)}</div>
      <h1>${e(title)}</h1><p>${e(issue.intro)}</p>
    </header>
    ${videos.map(renderClip).join('\n')}
    <footer class="astra-end"><h2>Try one change</h2><p>${e(issue.closing)}</p>
      <p>Video credits and like counts come from the linked X posts, checked on ${date(issue.date)}. ${credits}</p>
      <a href="/blogs">Browse all articles</a>
    </footer>
  </article></main>`;
  if (!/<main\b[^>]*>[\s\S]*?<\/main>/.test(source)) throw new Error('Missing blog shell');
  // 复用官网导航、页脚和复制按钮。带 $ 的提示词须按原文插入，不能当 replace 模板执行。
  return withStyle(metadata(source, { path, title, description })
    .replace('<head>', '<head><meta name="referrer" content="same-origin">')
    .replace('property="og:type" content="website"', 'property="og:type" content="article"')
    .replace(/<meta property="og:image"[^>]*>/, () => `<meta property="og:image" content="${e(image)}"><meta name="twitter:image" content="${e(image)}">`)
    .replace('</head>', () => jsonLd(posting) + '</head>')
    .replace(/<main\b[^>]*>[\s\S]*?<\/main>/, () => main));
}
