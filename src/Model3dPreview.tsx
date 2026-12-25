import { useEffect, useRef, useState } from 'react';
import { Box3, Mesh, Vector3 } from 'three';
import { Box, Film, Minus, Pause, Plus, Rotate3D, RotateCcw, Scan } from 'lucide-react';
import type { ModelScene } from '../shared/model3d';
import { buildModel, disposeModel, exportModelGlb } from './lib/model3d-mesh';
import { createViewer } from './lib/model3d-viewer';

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const finishes = [
  ['Forest', '#1f4d33'], ['Burnt orange', '#c8560f'], ['Cobalt', '#1a3fa0'],
  ['Rose', '#b94965'], ['Honey', '#dca532'], ['Ivory', '#f3ebd9'], ['Charcoal', '#242825'],
];

type Props = { scene: ModelScene; sample?: string; onBusy: (value: boolean) => void };
export default function Model3dPreview({ scene, sample, onBusy }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<ReturnType<typeof createViewer> | null>(null);
  const group = useRef<ReturnType<typeof buildModel> | null>(null);
  const controller = useRef<AbortController | null>(null);
  const [working, setWorking] = useState<'glb' | 'mp4' | null>(null);
  const [progress, setProgress] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const [error, setError] = useState('');
  const [unavailable, setUnavailable] = useState(false);
  const [dimensions, setDimensions] = useState<number[]>([]);
  const [scale, setScale] = useState(100);
  const [material, setMaterial] = useState<number | null>(null);
  const [colors, setColors] = useState(() => scene.materials.map(m => m[1]));
  const busy = !!working;

  useEffect(() => {
    const model = buildModel(scene);
    group.current = model;
    const element = canvas.current!;
    setDimensions(new Box3().setFromObject(model, true).getSize(new Vector3()).toArray());
    function lost() {
      controller.current?.abort();
      view.current?.setSpin(false);
      setUnavailable(true);
    }
    element.addEventListener('webglcontextlost', lost);
    try { view.current = createViewer(element, model, () => setSpinning(false)); }
    catch { setUnavailable(true); }
    return () => {
      element.removeEventListener('webglcontextlost', lost);
      controller.current?.abort();
      view.current?.dispose();
      view.current = null;
      disposeModel(model);
      group.current = null;
    };
  }, [scene]);

  useEffect(() => {
    group.current?.children.forEach((mesh, i) => {
      const index = scene.parts[i]?.[2] ?? scene.tubes[i - scene.parts.length][1];
      if (mesh instanceof Mesh) mesh.material.color.set(colors[index]);
    });
    view.current?.render();
  }, [scene, colors]);

  function paint(hex: string) {
    setColors(current => current.map((v,k) => k === material ? hex : v));
  }
  function reset() {
    setMaterial(null);
    setScale(100);
    setColors(scene.materials.map(m => m[1]));
    setSpinning(false);
    view.current?.setSpin(false);
    view.current?.reset();
  }
  async function save(format: 'glb' | 'mp4') {
    if (!group.current || controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    setWorking(format);
    onBusy(true);
    setProgress(0);
    setError('');
    try {
      let blob: Blob;
      if (format === 'glb') {
        // 预览始终适配整个模型，根节点比例只改变导出物的实际尺寸。
        const scaled = group.current.clone();
        scaled.scale.setScalar(scale / 100);
        scaled.updateMatrixWorld(true);
        blob = await exportModelGlb(scaled);
      } else {
        if (!view.current) throw new Error('Video export requires a working 3D preview.');
        blob = await view.current.video(setProgress, abort.signal);
      }
      const base = scene.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      if (!abort.signal.aborted) download(blob, (base || 'model') + '.' + format);
    } catch (reason) {
      if (!abort.signal.aborted) setError(reason instanceof Error ? reason.message : 'Could not export the file. Try again.');
    } finally {
      controller.current = null;
      setWorking(null);
      onBusy(false);
    }
  }
  return <div className="m3-preview">
    <div className={'m3-stage' + (working === 'mp4' ? ' encoding' : '')}>
      <canvas ref={canvas} tabIndex={0} aria-label={scene.title + '. Drag or use arrow keys to rotate. Use plus or minus to zoom.'} />
      <div className="m3-name"><strong>{scene.title}</strong><span>{scene.parts.length + scene.tubes.length} parts</span></div>
      {!unavailable && <div className="m3-camera">
        <button type="button" aria-label="Zoom in" title="Zoom in" disabled={busy} onClick={() => view.current?.zoom(1.2)}><Plus /></button>
        <button type="button" aria-label="Zoom out" title="Zoom out" disabled={busy} onClick={() => view.current?.zoom(1/1.2)}><Minus /></button>
        <button type="button" aria-label="Fit model" title="Fit model" disabled={busy} onClick={() => view.current?.reset()}><Scan /></button>
      </div>}
      {unavailable ? <div className="m3-fallback">
        {sample && <img src={'/model3d/' + sample + '.png'} alt={scene.title + ' sample'} />}
        <span>Enable WebGL 2 and reload to preview changes. GLB downloads still work.</span>
      </div> : <div className="m3-bottom">
        <button type="button" disabled={busy} onClick={() => { view.current?.setSpin(!spinning); setSpinning(!spinning); }}>
          {spinning ? <Pause /> : <Rotate3D />} {spinning ? 'Pause' : 'Spin'}
        </button><span>{busy ? 'Preparing your file…' : 'Drag to rotate'}</span>
      </div>}
    </div>
    <div className="m3-tools">
      <div className="m3-paint"><strong>Colors</strong><div className="m3-swatches">
        {scene.materials.map(([name], i) => <button type="button" key={i} disabled={busy} title={name}
          aria-label={'Change ' + name + ' color'} aria-expanded={material === i} style={{background: colors[i]}}
          onClick={() => setMaterial(material === i ? null : i)} />)}
      </div></div>
      <label className="m3-scale"><strong>Size</strong>
        <input aria-label="Model scale" type="range" min="25" max="200" step="5" disabled={busy} value={scale} onChange={e => setScale(+e.target.value)} />
        <output>{scale}%</output>
      </label>
      <button className="m3-reset" type="button" disabled={busy} title="Reset model and view" onClick={reset}><RotateCcw/> Reset</button>
    </div>
    {material !== null && <div className="m3-finishes">
      <strong>{scene.materials[material][0].replace(/([a-z])([A-Z])/g, '$1 $2')}</strong>
      <div className="m3-swatches">{finishes.map(([name, hex]) =>
        <button type="button" key={hex} disabled={busy} style={{background: hex}} title={name}
          aria-label={name} aria-pressed={hex === colors[material]} onClick={() => paint(hex)} />)}
      </div>
      <label>Custom <input type="color" aria-label="Custom color" disabled={busy}
        value={colors[material]} onChange={e => paint(e.target.value)} /></label>
    </div>}
    <div className="m3-dim">{dimensions.map(n => +(n * scale).toFixed(2)).join(' × ')} cm · Width × height × depth</div>
    <div className="m3-files">
      <button type="button" disabled={busy} onClick={() => void save('glb')}><Box/>{working === 'glb' ? 'Preparing…' : 'Download GLB'}</button>
      {working === 'mp4'
        ? <button type="button" onClick={() => controller.current?.abort()}>Cancel export · {Math.round(progress * 100)}%</button>
        : <button type="button" disabled={busy || unavailable} onClick={() => void save('mp4')}><Film/>Export 360° MP4</button>}
    </div>
    {error && <p role="alert">{error}</p>}
  </div>;
}
