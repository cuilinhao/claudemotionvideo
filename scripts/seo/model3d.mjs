import { MODEL3D_COST } from '../../shared/model3d.ts';
import { pageShell } from './pages.mjs';
import { linkModelNavigation } from './navigation.mjs';
import { escapeHtml as e, faqSchema, origin } from './shared.mjs';
import { model3dPage, modelExamples } from './model3d-content.mjs';
export { model3dPage } from './model3d-content.mjs';

function example({id, name, count, alt, glb, video, poster, observation, prompt}) {
  return `<article id="${id}">
    <figure>
      <video playsinline controls preload="none" width="768" height="640" poster="${poster}" src="${video}" aria-label="${e(name)} rotating through 360 degrees"><img loading="lazy" src="${poster}" width="768" height="640" alt="${e(alt)}"></video>
      <figcaption><a href="${poster}" aria-label="${e(alt)}">Blender render</a> · <a href="${video}" download aria-label="Download ${e(name)} MP4">8s MP4</a></figcaption>
    </figure>
    <h3>${e(name)} <span>${count} parts</span></h3>
    <p>${e(observation)}</p>
    <p class="model3d-prompt"><strong>Original prompt</strong>${e(prompt)}</p>
    <div class="model3d-actions"><a href="${glb}" download aria-label="Download ${e(name)} GLB">Download GLB</a><span data-model-example="${id}"></span></div>
  </article>`;
}

function renderQuestion({question, answer, link: [label, href]}) {
  if (!answer.includes(label)) throw new Error('Missing 3D FAQ reference for ' + question);
  const linked = e(answer).replace(e(label), `<a href="${e(href)}">${e(label)}</a>`);
  return `<details><summary><h3>${e(question)}</h3></summary><p>${linked}</p></details>`;
}

export function renderModel3dPage(source) {
  const page = model3dPage;
  const body = `<header class="model3d-heading"><h1>${page.h1}</h1><div>
    <p>${e(page.introduction)}</p>
    <p><a href="#examples">Try ${modelExamples.length} free samples</a> · AI generation costs ${MODEL3D_COST.create} credits. Failed requests are refunded.</p>
  </div></header>
<div id="cmv-model3d" tabindex="-1"></div>
<noscript><p>Enable JavaScript to build and rotate a model. You can still watch the videos and download the sample files below.</p></noscript>
<section id="examples" class="model3d-examples">
  <h2>What you can make</h2>
  <p>Each sample pairs the original prompt with a GLB we opened in Blender. Play the video to see the same model turn in the browser.</p>
  <div class="model3d-gallery">${modelExamples.map(example).join('')}</div>
</section>
<div class="model3d-info">
<section id="how-it-works">
  <h2>How it works</h2>
  <ol class="model3d-steps">
    <li><strong>Describe one object.</strong> Start with its shape, material and one detail that matters. For a bottle, specify the cap and how far the emblem should stand out.</li>
    <li><strong>Inspect it from every side.</strong> Drag to check the back and the base. Compare the joins and overall proportions with what you asked for.</li>
    <li><strong>Choose a file.</strong> Download the GLB to keep the editable parts. Export a turntable MP4 to show the object in motion.</li>
  </ol>
</section>
<section id="text-to-3d"><h2>Text to 3D with Claude Opus 5.6</h2>
  <p>Claude Opus 5.6 turns your prompt into a list of parts, their dimensions and their materials. Claude Motion Video assembles the mesh in your browser. In the <a href="#chair">chair example</a>, curved tubes form the armrests and tapered cylinders form the legs.</p>
</section>
<section id="adjust"><h2>Recolor and resize in your browser</h2>
  <p>Open the chair, pick the green swatch and choose Burnt orange. The cushions change together. The size slider changes the dimensions of the GLB while the camera keeps the whole model in view. Download your version before switching samples.</p>
</section>
<section id="exports"><h2>GLB, Blender and 360° MP4 exports</h2>
  <dl>
    <dt>3D model</dt><dd>A GLB with separate parts and materials. In Blender, choose File → Import → glTF 2.0 and select your file.</dd>
    <dt>Turntable video</dt><dd>One 8-second rotation in a silent H.264 MP4 at 1080 × 1080 and 30 fps. The camera circles the model at a fixed height and distance, regardless of your preview zoom.</dd>
    <dt>Browser support</dt><dd>Interactive preview requires WebGL 2. Video export also needs H.264 encoding through WebCodecs. The sample files are available as direct downloads.</dd>
  </dl>
</section>
<section id="limits"><h2>Modeling limits</h2>
  <p>Use this text to 3D model generator for stylized products, furniture and small low-poly scenes. Look closely at the <a href="#chair">chair’s piping</a> or the <a href="#island">cottage roof</a> and you may see small gaps. Check each joint before using a model in another project.</p>
  <p>The tool accepts text prompts only. It does not reconstruct photos, create photorealistic people, produce precision CAD or export print-ready STL files.</p>
</section>
<section id="faq" class="faq"><h2>Questions about 3D models</h2>${page.faqs.map(renderQuestion).join('')}</section>
<nav class="model3d-tools" aria-labelledby="model3d-more"><h2 id="model3d-more">Other tools</h2>
<a href="/opus-5-5-video-generator">Opus 5.5 video generator</a>
<a href="/text-animation-generator">Text animation generator</a>
<a href="/animated-title-generator">Animated title generator</a></nav>
</div>`;
  const application = {
    '@type': 'WebApplication', name: page.h1, url: origin + page.path,
    applicationCategory: 'DesignApplication', operatingSystem: 'Web',
    description: page.description, image: origin + '/og/' + page.path.slice(1) + '.png',
    browserRequirements: 'WebGL 2 for preview. WebCodecs with H.264 encoding for MP4 export.',
    featureList: ['Text to 3D with Claude Opus 5.6', 'Material colors and proportional scaling', 'GLB download', '360° turntable MP4'],
  };
  const html = pageShell(source, page, body, [application, faqSchema(page.faqs)], 'model3d-page');
  return linkModelNavigation(html, true)
    .replace('</head>', '<link rel="stylesheet" href="/model3d/guide.css"></head>')
    .replace(/<a href="mailto:[^"]+">[^<]+<\/a>/, '<a href="mailto:hello@cmotionvideo.com">hello@cmotionvideo.com</a>');
}
