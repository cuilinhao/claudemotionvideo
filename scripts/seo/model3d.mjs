import { MODEL3D_COST } from '../../shared/model3d.ts';
import { pageShell } from './pages.mjs';
import { linkModelNavigation, model3dPath } from './navigation.mjs';
import { escapeHtml as e, faqSchema, origin } from './shared.mjs';

export const model3dPage = {
  path: model3dPath,
  h1: '3D Model Generator',
  imageAlt: 'Front and rear views of a 3D lounge chair with green cushions and a wood frame',
  title: '3D Model Generator with Claude Opus 5.6 – GLB & MP4',
  description: 'Turn text into a 3D model with Claude Opus 5.6. Rotate it, change colors and adjust its size, then download a GLB or export a 360° MP4 on supported devices.',
  introduction: 'Describe a product or piece of furniture to Claude Opus 5.6. Rotate your model, adjust its colors and size, then download a GLB or a 360° video.',
  faqs: [
    {
      question: 'What can I make from a text prompt?',
      answer: 'Start with a single object, such as a lounge chair, a desk lamp or a bottle. Describe the shape, materials and how the parts fit together. This tool works best for stylized products, furniture and small low-poly scenes. Check dimensions and geometry separately before fabrication or 3D printing.',
    },
    {
      question: 'Can I change the colors and size for free?',
      answer: 'Yes. Rotate the sample, change a material color or scale the whole model while keeping its proportions. These edits run in your browser and use no credits. Downloading the GLB is free too.',
    },
    {
      question: 'When do I need credits?',
      answer: `Generating a new 3D model with AI costs ${MODEL3D_COST.create} credits. Each AI edit to a saved design costs ${MODEL3D_COST.edit} credits. You see the cost before you submit. If generation or an AI edit fails, we return your credits. A single-video pass covers a video in Studio and cannot be used for 3D models.`,
    },
    {
      question: 'How do I open the model in Blender?',
      answer: 'Download the GLB. In Blender, choose File → Import → glTF 2.0 and select your file. The model keeps its 3D parts and materials, so you can inspect the back, adjust the lighting or place it in a scene.',
    },
    {
      question: 'Can I export a 360° MP4?',
      answer: 'Yes, if your browser and device support H.264 video encoding through WebCodecs. The MP4 shows one full rotation of the model. If video export is unavailable, you can still download the GLB.',
    },
  ],
};

// 标题和说明在宽屏并排，首屏留给实际模型。样式只作用于此工具页。
const styles = `<style>
.seo-page.model3d-page{width:min(1200px,calc(100% - 80px));max-width:none;padding:10px 0 64px;color:var(--text)}
.model3d-page .seo-breadcrumbs ol{margin:0 0 5px;font-size:12px;line-height:1.35;color:var(--text-2)}
.model3d-page .model3d-heading{display:flex;align-items:center;gap:clamp(24px,4vw,64px);padding-bottom:16px}
.model3d-page .model3d-heading h1{margin:0;flex:none;font-size:clamp(32px,3vw,40px);line-height:1.1;letter-spacing:-.035em}
.model3d-page .model3d-heading p{margin:0;max-width:76ch;font-size:15px;line-height:1.4;color:var(--text-2)}
.model3d-page .model3d-info{max-width:900px;margin:56px auto 0}
.model3d-page .model3d-info h2{margin:0 0 14px;letter-spacing:-.025em;font-size:clamp(25px,3vw,33px);line-height:1.15}
.model3d-page .model3d-info .faq details p{max-width:78ch;padding-left:0}
.model3d-page .model3d-tools{display:flex;align-items:baseline;gap:12px 26px;flex-wrap:wrap;margin-top:36px}
.model3d-page .model3d-tools h2{margin:0;font-size:24px}
@media(max-width:1000px){.seo-page.model3d-page{width:calc(100% - 48px)}}
@media(max-width:820px){
  .seo-page.model3d-page{width:calc(100% - 32px)}
  .model3d-page .model3d-heading{display:block;padding-bottom:14px}
  .model3d-page .model3d-heading h1{font-size:clamp(27px,7vw,34px);margin-bottom:5px}
  .model3d-page .model3d-heading p{font-size:14px}
  .model3d-page .model3d-info{margin-top:38px}
  .model3d-page .model3d-tools{flex-direction:column}
}
</style>`;

export function renderModel3dPage(source) {
  const page = model3dPage;
  const questions = page.faqs.map(({question, answer}) =>
    `<details><summary><h3>${e(question)}</h3></summary><p>${e(answer)}</p></details>`).join('');
  const body = `<header class="model3d-heading"><h1>${e(page.h1)}</h1><p>${e(page.introduction)}</p></header>
<div id="cmv-model3d"></div>
<noscript><p>Enable JavaScript to rotate the sample, generate a model and download your files.</p></noscript>
<div class="model3d-info">
<section id="faq" class="faq"><h2>Questions about 3D models</h2>${questions}</section>
<nav class="model3d-tools" aria-labelledby="model3d-more"><h2 id="model3d-more">Other tools</h2>
<a href="/opus-5-5-video-generator">Opus 5.5 video generator</a>
<a href="/text-animation-generator">Text animation generator</a>
<a href="/animated-title-generator">Animated title generator</a></nav>
</div>`;
  const application = {
    '@type': 'WebApplication', name: page.h1, url: origin + page.path,
    applicationCategory: 'DesignApplication', operatingSystem: 'Web',
    description: page.description, image: origin + '/og/' + page.path.slice(1) + '.png',
  };
  const html = pageShell(source, page, body, [application, faqSchema(page.faqs)], 'model3d-page');
  return linkModelNavigation(html, true)
    .replace('</head>', styles + '</head>')
    .replace(/<a href="mailto:[^"]+">[^<]+<\/a>/, '<a href="mailto:hello@cmotionvideo.com">hello@cmotionvideo.com</a>');
}
