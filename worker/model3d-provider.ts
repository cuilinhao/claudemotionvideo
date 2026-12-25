import { parseScene, type ModelScene } from '../shared/model3d';

export const model3dSystem = `Immediately write a compact 3D design. Keep it simple and finish in fewer than 2500 tokens. Output ONLY compact JSON with no markdown. Use this schema exactly:
{"title":"short English name","materials":[["Oak","#bb7945",0.55,0]],"parts":[["Top","box",0,0,70,0,90,5,50,0,0,0,1]],"tubes":[]}
Materials are [name,hex_color,roughness_0_to_1,metalness_0_to_1]. Parts are flat arrays [name,shape,materialIndex,x,y,z,width,height,depth,rotX,rotY,rotZ,detail]. Material indices start at 0. Coordinates are CENTER of each solid, in cm. X right, Y UP, Z towards viewer. Ground y=0, center composition at x=z=0. Use local XYZ Euler degrees. Sizes positive, before rotation. All numbers must be valid JSON (0.5 not .5). Max extent 500 cm. No text labels in the geometry.
Allowed shapes:
box: detail is edge rounding radius in cm, 0 to half smallest side.
cylinder: vertical Y axis. Width and depth are bottom DIAMETERS. detail is top/bottom diameter ratio (0 for a cone, 1 for straight, up to 3).
sphere: ellipsoid, detail=0.
torus: lies flat in XZ, sizes are outer bounding dimensions, detail is tubeRadius/majorRadius (0.03-0.8).
Optional tubes for smooth curved rods, handles, piping and continuous supports: [name,materialIndex,radiusInCm,[[x,y,z],[x,y,z],...]] using 2-12 world-space path points. Smooth curve through all points.
Design for a polished portfolio turntable. Use coherent proportions, expressive silhouettes, deliberate palette, small contrasting construction details, subtle bevels and distinct materials. Connect all supports to the object. No camera, light, ground plane or background. For dioramas include a designed base. Keep names short, no code, no URLs. Use 1-12 materials, 1-42 parts and 0-12 tubes. Aim for 12-22 meaningful components, not filler. If supplied a previous design, make the requested edits and return the entire JSON, preserving all unrelated dimensions and materials.`;

export function model3dRequest(prompt: string, previous?: ModelScene) {
  return {
    model: 'claude-opus-5-6', max_tokens: 6200, stream: false,
    output_config: { effort: 'low' }, system: model3dSystem,
    messages: [{ role: 'user', content: JSON.stringify({ prompt, previous }) }],
  };
}

export function readModel3d(payload: unknown) {
  const data = payload as { type?: string; role?: string; model?: string; stop_reason?: string; content?: {type: string; text?: string}[] };
  if (data?.model !== 'claude-opus-5-6' || data.stop_reason !== 'end_turn' || !Array.isArray(data.content)) throw new Error('Incomplete 3D response');
  const blocks = data.content.filter(block => block.type === 'text');
  if ((data.type && data.type !== 'message') || (data.role && data.role !== 'assistant') || blocks.length !== 1) throw new Error('Unexpected 3D response');
  const text = blocks[0].text;
  if (typeof text !== 'string' || text.length > 64000) throw new Error('Missing model');
  return parseScene(JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')));
}

// 和视频任务一样，失败直接走工作流退款，禁止自动重试产生二次费用。
export async function generateModel3d(env: { APIMART_API_KEY: string }, prompt: string, previous?: ModelScene): Promise<ModelScene> {
  if (!env.APIMART_API_KEY?.trim() || prompt.trim().length < 3 || prompt.length > 800) throw new Error('Invalid 3D request');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 150_000);
  try {
    const response = await fetch('https://api.apimart.ai/v1/messages', {
      method: 'POST', redirect: 'manual', signal: controller.signal,
      headers: { 'x-api-key': env.APIMART_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify(model3dRequest(prompt, previous)),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error('3D provider unavailable');
    }
    const stream = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    let body = '';
    while (true) {
      const {done, value} = await stream.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 256_000) {
        await stream.cancel();
        throw new Error('3D response too large');
      }
      body += decoder.decode(value, { stream: true });
    }
    return readModel3d(JSON.parse(body + decoder.decode()));
  } finally {
    clearTimeout(timer);
  }
}
