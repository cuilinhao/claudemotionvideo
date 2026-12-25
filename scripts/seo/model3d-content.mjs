import { MODEL3D_COST, parseScene } from '../../shared/model3d.ts';
import samples from '../../src/lib/model3d-samples.json' with { type: 'json' };
import { model3dPath } from './navigation.mjs';

// 只读取公开示例，和工作台共用提示词、几何数据及计费常量。
const examples = {
  chair: {
    name: 'Oak lounge chair',
    alt: 'Green upholstered lounge chair with curved oak arms and brass feet, rendered in Blender',
    observation: 'The seat and back share one green fabric. Change that color to update both cushions while keeping the oak arms.',
  },
  bottle: {
    name: 'Cobalt perfume bottle',
    alt: 'Blue perfume bottle with a gold collar and a raised sun emblem, rendered in Blender',
    observation: 'The gold sun is built from a disc and eight separate rays. Turn the bottle sideways to see the relief.',
  },
  island: {
    name: 'Lighthouse island',
    alt: 'Red and white lighthouse, cottage and two pines on a turquoise base, rendered in Blender',
    observation: 'The lighthouse, cottage and trees share a base. Rotate the island to see how the trees sit behind the tower.',
  },
};
export const modelExamples = samples.map(({ id, prompt, scene }) => {
  if (!Object.hasOwn(examples, id)) throw new Error('Missing 3D example copy for ' + id);
  const { parts, tubes } = parseScene(scene);
  const base = '/model3d/examples/' + id;
  return {
    id, prompt, ...examples[id], count: parts.length + tubes.length,
    glb: base + '.glb', video: base + '.mp4', poster: base + '.jpg',
  };
});

export const model3dPage = {
  path: model3dPath,
  h1: '3D Model Generator',
  imageAlt: 'Front and rear views of a 3D lounge chair with green cushions and a wood frame',
  title: '3D Model Generator — Text to 3D with Claude Opus 5.6, GLB & MP4',
  description: 'Turn text into a stylized 3D model with Claude Opus 5.6. Try three free samples, adjust colors and size, then download a GLB or an 8-second turntable MP4.',
  introduction: 'Describe an object to Claude Opus 5.6. Rotate the model in your browser, change its colors and size, then download a GLB or an 8-second MP4.',
  faqs: [
    {
      question: 'Can Claude Opus 5.6 make 3D models?',
      answer: 'Yes. Claude Motion Video uses Claude Opus 5.6 to describe the shapes, positions and materials in a model. Your browser builds the 3D geometry. The lounge chair shows how curved arms and cushions fit together.',
      link: ['lounge chair', '#chair'],
    },
    {
      question: 'Is this Claude 3D model generator free?',
      answer: 'You can try all three samples without signing in. Rotating, recoloring, resizing and downloading the GLB is free. Creating a new model or asking for an AI edit uses credits.',
      link: ['three samples', '#examples'],
    },
    {
      question: 'How many credits does a model cost?',
      answer: `Generating a new 3D model with AI costs ${MODEL3D_COST.create} credits. Each AI edit to a saved design costs ${MODEL3D_COST.edit} credits. You see the cost before you submit. If generation or an AI edit fails, we return your credits. A single-video pass only covers a video in Studio. See plans and credit packs.`,
      link: ['plans and credit packs', '/pricing#credit-pack'],
    },
    {
      question: 'Do I need Blender or an MCP server?',
      answer: 'No. A browser with WebGL 2 lets you preview and adjust your model. To edit it in Blender, download a GLB and choose File → Import → glTF 2.0. We reopened all three sample files in Blender and checked their parts and materials.',
      link: ['download a GLB', '#examples'],
    },
    {
      question: 'Will an AI edit keep my local changes?',
      answer: 'AI edits start from the saved design. Your local color and size changes apply to the downloaded model. Scaling preserves its proportions. Try changing the perfume bottle before downloading it.',
      link: ['perfume bottle', '#bottle'],
    },
    {
      question: 'Can I download an STL or use the model for 3D printing?',
      answer: 'The model download is a GLB. This tool does not export STL files or check whether a mesh is watertight. Inspect dimensions, gaps and intersections before fabrication. See the modeling limits.',
      link: ['modeling limits', '#limits'],
    },
    {
      question: 'How do I make a 360° turntable video?',
      answer: 'Choose Export 360° MP4 for one silent, 8-second rotation at 1080 × 1080 and 30 frames per second. Export needs WebGL 2 and H.264 encoding through WebCodecs. You can still download a GLB if encoding is unavailable. Watch the lighthouse turntable.',
      link: ['lighthouse turntable', '#island'],
    },
    {
      question: 'Is this Anthropic’s Claude 3D Builds?',
      answer: 'No. Claude Motion Video is an independent tool that uses Claude Opus 5.6. It is not affiliated with Anthropic. See how the model is built in your browser.',
      link: ['how the model is built', '#text-to-3d'],
    },
  ],
};
