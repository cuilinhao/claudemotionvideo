import { readFileSync, readdirSync } from 'node:fs';
import { z } from 'zod';

const nonempty = z.string().trim().min(1);
const post = z.string().regex(/^\d{16,21}$/);
const video = z.object({
  title: nonempty, author: z.string().regex(/^\w{1,15}$/), post,
  article: z.boolean().optional(), published: z.iso.date(), likes: z.number().int().positive(),
  duration: z.number().positive(), src: nonempty, poster: nonempty, alt: nonempty,
  note: nonempty,
}).strict();
const clip = video.extend({
  promptPost: post.optional(), label: nonempty, prompt: nonempty, lang: z.string().regex(/^[a-z]{2,3}(-[A-Za-z]+)?$/).optional(),
}).strict();
// 这里只记录站外原作的制作模型，不改变工作台可选模型。
const model = z.enum([
  'GPT-6.3 Astra', 'Claude Opus 5.6',
  'GPT-6.3 Astra vs Claude Opus 5.6', 'GPT-6.3 Astra + Claude Opus 5.6',
]);
const issue = z.object({
  date: z.iso.date(), edition: z.enum(['launch', 'nightly']),
  title: nonempty, description: nonempty, intro: nonempty, closing: nonempty,
  cases: z.array(clip).length(5),
  // 精选不占五个工作案例名额。没有作者提示词时仅展示视频、出处和点评。
  spotlight: z.union([video.extend({model}), clip.extend({model})]).optional(),
}).strict();

export function issueVideos({ cases, spotlight }) {
  return spotlight ? [...cases, spotlight] : cases;
}

// 原帖、视频和提示词分别去重。换清晰度、参数或账号名不能让同一条再次入选。
export function validateIssues(entries) {
  const seen = new Set();
  function unique(key) {
    if (seen.has(key)) throw new Error('Repeated Astra entry: ' + key.slice(0, 60));
    seen.add(key);
  }
  return entries.map(({ number, data }) => {
    if (!/^\d{3,}$/.test(number)) throw new Error('Use a numeric issue filename such as 001.json');
    const entry = issue.parse(data);
    unique('slot:' + entry.date + ':' + entry.edition);
    for (const item of issueVideos(entry)) {
      const media = item.src.match(/^https:\/\/video\.twimg\.com\/(amplify_video|ext_tw_video)\/(\d+)\/vid\/(?:avc1\/)?(\d+)x(\d+)\/[\w-]+\.mp4(?:\?tag=\d+)?$/);
      if (!media || !item.poster.startsWith('https://pbs.twimg.com/' + media[1] + '_thumb/' + media[2] + '/') ||
          !/\/img\/[\w-]+\.(?:jpg|png|webp)$/.test(item.poster) || new URL(item.poster).href !== item.poster) {
        throw new Error('Unmatched video and poster for ' + item.post);
      }
      if (item.published > entry.date) throw new Error('Future post ' + item.post);
      unique('post:' + item.post);
      unique('media:' + media[2]);
      if (item.prompt) unique('prompt:' + item.prompt.normalize('NFKC').toLowerCase().replace(/\s+/g, ' '));
      item.vertical = Number(media[3]) < Number(media[4]);
    }
    return { ...entry, number, path: '/blogs/gpt-6-3-astra-video-prompts-' + number };
  }).sort((a,b) => b.date.localeCompare(a.date) || Number(b.number) - Number(a.number));
}

const folder = new URL('./issues/', import.meta.url);
export const issues = validateIssues(readdirSync(folder).filter(file => file.endsWith('.json')).map(file => ({
  number: file.slice(0, -5),
  data: JSON.parse(readFileSync(new URL(file, folder), 'utf8')),
})));
export const index = issues.map(({path, title}) => ({path, title}));
