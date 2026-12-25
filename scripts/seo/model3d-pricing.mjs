import { MODEL3D_COST } from '../../shared/model3d.ts';
import { model3dPath } from './navigation.mjs';
import { escapeHtml, faqSchema, jsonLd, readFaqs } from './shared.mjs';

const pack = 'Use credits for new videos, edits and AI voiceover.';
const edit = 'Each chat edit costs 20.';
const schema = /<script type="application\/ld\+json">[^<]*"@type":"FAQPage"[^<]*<\/script>/;

export function linkModelPricing(html) {
  if (!html.includes(pack) || !schema.test(html)) throw new Error('Missing pricing card or FAQPage');
  const link = `<a href="${model3dPath}"><u>3D model generator</u></a>`;
  html = html
    .replace(pack, `Use credits for videos, edits and AI voiceover. The ${link} uses ${MODEL3D_COST.create} credits per new model and ${MODEL3D_COST.edit} per AI edit.`)
    .replace('<section class="block faq">', '<section class="block faq" id="faq">')
    .replaceAll(edit, 'Each video edit without reference images costs 20 credits.')
    .replaceAll('What happens if a generation fails?', 'What happens if a video generation fails?');

  // 从页面可见问答生成 FAQPage，避免两个版本的积分和退款说明出现偏差。
  const faqs = readFaqs(html);
  if (!faqs.some(({ answer }) => answer.includes('without reference images costs 20 credits'))) {
    throw new Error('Missing video edit price in pricing FAQ');
  }
  const question = 'How many credits does a 3D model cost?';
  const answer = `Creating a 3D model with Claude Opus 5.6 costs ${MODEL3D_COST.create} credits. Each AI edit costs ${MODEL3D_COST.edit} credits. A single-video pass cannot be used for 3D models. Failed requests return your credits. Color changes, scaling, GLB downloads and turntable MP4 exports are free.`;
  const number = String(faqs.length + 1).padStart(2, '0');
  const detail = `<details><summary><span class="faq-n">${number}</span><h3>${escapeHtml(question)}</h3></summary><p>${escapeHtml(answer)}</p></details>`;
  const end = '</details><p class="muted small"';
  if (!html.includes(end)) throw new Error('Missing end of pricing FAQ');
  return html
    .replace(end, `</details>${detail}<p class="muted small"`)
    .replace(schema, () => jsonLd(faqSchema([...faqs, { question, answer }])));
}
