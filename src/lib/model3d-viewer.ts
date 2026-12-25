import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { exportTurntable } from './model3d-video';

// 预览的灯光、地台和相机都放在模型之外，GLB 只导出原始部件和材质。
export function createViewer(canvas: HTMLCanvasElement, model: THREE.Group, stopSpin: () => void) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#e9ece8');
  const room = new RoomEnvironment();
  const generator = new THREE.PMREMGenerator(renderer);
  const lightMap = generator.fromScene(room, 0.04);
  scene.environment = lightMap.texture;
  scene.environmentIntensity = 0.64;
  room.dispose();
  generator.dispose();
  const box = new THREE.Box3().setFromObject(model, true);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const span = Math.max(size.x, size.y, size.z);
  const light = new THREE.DirectionalLight(0xfff7ed, 1.65);
  light.position.set(2, 4, 3).multiplyScalar(span);
  light.castShadow = true;
  light.shadow.mapSize.set(1024, 1024);
  Object.assign(light.shadow.camera, {left: -span, right: span, top: span * 1.4, bottom: -span, near: span, far: 10 * span});
  light.shadow.normalBias = span * 0.002;
  light.shadow.radius = 4;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(20 * span, 20 * span),
    new THREE.ShadowMaterial({ color: 0x354039, opacity: 0.17 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -span * 0.001;
  floor.receiveShadow = true;
  scene.add(light, floor, model, new THREE.HemisphereLight(0xfffaff, 0xffe4d2, 0.48));

  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01 * span, 15 * span);
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.target.copy(center);
  controls.maxPolarAngle = Math.PI * 0.56;
  controls.minZoom = 0.45;
  controls.maxZoom = 4;
  let spinning = false;
  let encoding = false;
  let disposed = false;
  let animation = 0;
  let last = 0;
  const render = () => {
    if (!disposed && !encoding) renderer.render(scene, camera);
  };
  function orbit(angle: number) {
    camera.position.set(Math.sin(angle), 0.34, Math.cos(angle)).multiplyScalar(4 * span).add(center);
    camera.lookAt(center);
  }
  function frame(aspect: number) {
    const width = Math.hypot(size.x, size.z);
    const half = Math.max(size.y * 0.95 + width * 0.32, width / aspect, span) * 0.61;
    Object.assign(camera, { left: -half * aspect, right: half * aspect, top: half, bottom: -half });
    camera.updateProjectionMatrix();
  }
  function reset() {
    orbit(0.62);
    camera.zoom = 1;
    camera.updateProjectionMatrix();
    controls.update();
    render();
  }
  function resize() {
    if (encoding || disposed || !canvas.clientWidth || !canvas.clientHeight) return;
    const {clientWidth: w, clientHeight: h} = canvas;
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(w, h, false);
    frame(w / h);
    render();
  }
  function spin(time: number) {
    if (!spinning || disposed || encoding) return;
    if (last) controls.rotateLeft(Math.min(time - last, 80) * Math.PI / 4000);
    last = time;
    controls.update();
    animation = requestAnimationFrame(spin);
  }
  function setSpin(value: boolean) {
    cancelAnimationFrame(animation);
    last = 0;
    spinning = value;
    if (value) animation = requestAnimationFrame(spin);
  }
  function pause() { setSpin(false); stopSpin(); }
  function zoom(factor: number) {
    camera.zoom = THREE.MathUtils.clamp(camera.zoom * factor, controls.minZoom, controls.maxZoom);
    camera.updateProjectionMatrix();
    render();
  }
  function keyboard(e: KeyboardEvent) {
    if (encoding || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','+','-','Home'].includes(e.key)) return;
    e.preventDefault();
    pause();
    if (e.key === 'Home') reset();
    else if (e.key === '+' || e.key === '-') zoom(e.key === '+' ? 1.2 : 1 / 1.2);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') controls.rotateLeft(e.key === 'ArrowLeft' ? 0.2 : -0.2);
    else controls.rotateUp(e.key === 'ArrowUp' ? 0.15 : -0.15);
    controls.update();
  }
  controls.addEventListener('change', render);
  controls.addEventListener('start', pause);
  canvas.addEventListener('keydown', keyboard);
  reset();
  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  return {
    render, reset, zoom, setSpin,
    async video(progress: (p: number) => void, signal: AbortSignal) {
      pause();
      encoding = true;
      controls.enabled = false;
      const position = camera.position.clone(), originalZoom = camera.zoom;
      try {
        renderer.setPixelRatio(1);
        renderer.setSize(1080, 1080, false);
        camera.zoom = 1;
        frame(1);
        return await exportTurntable(canvas, angle => {
          if (disposed || renderer.getContext().isContextLost()) throw new Error('Preview interrupted. Reload and try again.');
          orbit(0.62 + angle);
          renderer.render(scene, camera);
        }, progress, signal);
      } finally {
        if (!disposed) {
          camera.position.copy(position);
          camera.zoom = originalZoom;
          controls.enabled = true;
          controls.update();
          encoding = false;
          resize();
        }
      }
    },
    dispose() {
      disposed = true;
      setSpin(false);
      observer.disconnect();
      canvas.removeEventListener('keydown', keyboard);
      controls.dispose();
      light.shadow.dispose();
      lightMap.dispose();
      floor.geometry.dispose();
      floor.material.dispose();
      renderer.dispose();
    },
  };
}
