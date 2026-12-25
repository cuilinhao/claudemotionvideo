import { z } from 'zod';

// 仅允许有明确上限的几何数据，不加载模型返回的脚本、贴图或远程资源。
const label = z.string().trim().min(1).max(80).refine(s => !/[<>\u0000-\u001f]/.test(s));
const unit = z.number().min(0).max(1);
const coordinate = z.number().min(-500).max(500);
const size = z.number().min(0.001).max(500);
const angle = z.number().min(-360).max(360);
const index = z.number().int().min(0).max(11);
const point = z.tuple([coordinate, coordinate, coordinate]);
const solid = z.tuple([
  label, z.enum(['box', 'cylinder', 'sphere', 'torus']), index,
  coordinate, coordinate, coordinate, size, size, size, angle, angle, angle, z.number().min(0).max(250),
]).refine(([, shape, , , , , w, h, d, , , , ratio]) => {
  if (shape === 'torus') return ratio >= 0.03 && ratio <= 0.8;
  if (shape === 'cylinder') return ratio <= 3;
  if (shape === 'sphere') return ratio === 0;
  return ratio <= Math.min(w, h, d) / 2 + 1e-6;
});
const tube = z.tuple([label, index, size.max(50), z.array(point).min(2).max(12)])
  .refine(([, , , path]) => path.every((p, i) =>
    i === 0 || p.some((v, k) => Math.abs(v - path[i - 1][k]) >= 0.001)));
const schema = z.strictObject({
  title: label,
  materials: z.array(z.tuple([label, z.string().regex(/^#[a-f0-9]{6}$/i), unit, unit])).min(1).max(12),
  parts: z.array(solid).min(1).max(42),
  tubes: z.array(tube).max(12).default([]),
}).refine(({materials, parts, tubes}) => parts.every(p => p[2] < materials.length)
  && tubes.every(t => t[1] < materials.length));

export type ModelScene = z.infer<typeof schema>;
export function parseScene(value: unknown): ModelScene {
  const data = schema.parse(value);
  if (new TextEncoder().encode(JSON.stringify(data)).length > 9500) throw new Error('Model too large');
  return data;
}

export const MODEL3D_COST = { create: 60, edit: 60 } as const;
export type Model3dJob = {
  id: string;
  prompt: string;
  createdAt: string;
  cost: number;
  previousId?: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  scene?: ModelScene;
  error?: string;
};
