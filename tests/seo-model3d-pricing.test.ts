import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { linkModelPricing } from '../scripts/seo/model3d-pricing.mjs';
import { MODEL3D_COST } from '../shared/model3d';

const template = readFileSync('reference/pages/pricing/index.html', 'utf8');
const original = new JSDOM(template).window.document;
const pricing = new JSDOM(linkModelPricing(template)).window.document;

describe('3D pricing on the public pricing page', () => {
  it('links the credit pack to the generator and explains both charges', () => {
    const pack = pricing.querySelector('#credit-pack')!;
    expect(pack.querySelector('a[href="/3d-model-generator"]')?.textContent).toBe('3D model generator');
    expect(pack.textContent).toContain(`${MODEL3D_COST.create} credits per new model and ${MODEL3D_COST.edit} per AI edit`);
    expect(pack.textContent).toContain('Purchased credits never expire');
  });

  it('distinguishes 3D edits from video edits in visible and structured answers', () => {
    const questions = Array.from(pricing.querySelectorAll('#faq details'), detail => ({
      name: detail.querySelector('h3')!.textContent,
      answer: detail.querySelector('p')!.textContent,
    }));
    expect(questions).toHaveLength(original.querySelectorAll('.faq details').length + 1);
    expect(questions.find(q => q.name === 'How many videos do I get?')?.answer)
      .toContain('Each video edit without reference images costs 20 credits.');
    const model = questions.find(q => q.name?.includes('3D model'))!.answer;
    expect(model).toContain(`Creating a 3D model with Claude Opus 5.6 costs ${MODEL3D_COST.create} credits.`);
    expect(model).toContain(`Each AI edit costs ${MODEL3D_COST.edit} credits.`);
    expect(model).toContain('A single-video pass cannot be used for 3D models.');
    const schemas = Array.from(pricing.querySelectorAll('script[type="application/ld+json"]'),
      node => JSON.parse(node.textContent!)).filter(schema => schema['@type'] === 'FAQPage');
    expect(schemas).toHaveLength(1);
    expect(schemas[0].mainEntity).toEqual(questions.map(({ name, answer }) => ({
      '@type': 'Question', name, acceptedAnswer: { '@type': 'Answer', text: answer },
    })));
  });

  it('preserves page title, all checkout controls, prices, scripts and support contact', () => {
    const preserved = (doc: Document) => Array.from(doc.querySelectorAll(
      'title, button, [data-checkout], .price, script:not([type="application/ld+json"]), a[href^="mailto:"]',
    ), node => node.outerHTML);
    expect(pricing.querySelectorAll('[data-checkout]')).toHaveLength(8);
    expect(preserved(pricing)).toEqual(preserved(original));
  });
});
