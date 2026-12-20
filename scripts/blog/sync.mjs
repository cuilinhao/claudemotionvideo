import { readFileSync, writeFileSync } from 'node:fs';
import { issues, index } from './issues.mjs';
import { origin } from '../seo/shared.mjs';

// 只生成路由摘要及站点地图。正文和视频地址不进入 Worker 和全站浏览器包。
const manifest = new URL('../../shared/astra-posts.json', import.meta.url);
const sitemap = new URL('../../public/sitemap.xml', import.meta.url);
const xml = readFileSync(sitemap, 'utf8');
const listing = /(<loc>https:\/\/cmotionvideo\.com\/blogs<\/loc><lastmod>)[\d-]+(<\/lastmod>.*?<\/url>)/;
if (!issues.length || !listing.test(xml)) throw new Error('Missing issues or blog index');
const rows = issues.map(({path,date}) =>
  '  <url><loc>' + origin + path + '</loc><lastmod>' + date + '</lastmod><changefreq>monthly</changefreq></url>');
const updated = xml.replace(/^  <url><loc>https:\/\/cmotionvideo\.com\/blogs\/gpt-6-3-astra-video-prompts-\d+<\/loc>.*<\/url>\n/gm,'')
  .replace(listing, (_, start, end) => start + issues[0].date + end + '\n' + rows.join('\n'));
writeFileSync(manifest, JSON.stringify(index, null, 2) + '\n');
writeFileSync(sitemap, updated);
console.log('Synced ' + issues.length + ' Astra issue(s), newest ' + issues[0].path);
