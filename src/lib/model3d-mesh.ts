import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { ModelScene } from '../../shared/model3d';

const cm = 0.01;
const radians = Math.PI / 180;

function solidGeometry(part: ModelScene['parts'][number]): THREE.BufferGeometry {
  const [, shape, , , , , width, height, depth, , , , detail] = part;
  const w = width * cm, h = height * cm, d = depth * cm;
  switch (shape) {
    case 'box':
      return detail > 0
        ? new RoundedBoxGeometry(w, h, d, 3, detail * cm)
        : new THREE.BoxGeometry(w, h, d);
    case 'cylinder':
      return new THREE.CylinderGeometry(detail, 1, h, 32).scale(w / 2, 1, d / 2);
    case 'sphere':
      return new THREE.SphereGeometry(1, 32, 20).scale(w / 2, h / 2, d / 2);
    case 'torus':
      // 圆环先铺平至 XZ 平面，再按外径和管的厚度分别缩放。
      return new THREE.TorusGeometry(1, detail, 16, 48)
        .rotateX(-Math.PI / 2)
        .scale(w / (2 * (1 + detail)), h / (2 * detail), d / (2 * (1 + detail)));
  }
}

function tubeGeometry(tube: ModelScene['tubes'][number]): THREE.BufferGeometry {
  const [, , radius, path] = tube;
  const points = path.map(point => new THREE.Vector3(...point).multiplyScalar(cm));
  const closed = points.length > 3 && points[0].equals(points[points.length - 1]);
  if (closed) points.pop();
  const curve = points.length === 2
    ? new THREE.LineCurve3(points[0], points[1])
    : new THREE.CatmullRomCurve3(points, closed);
  const steps = points.length === 2 ? 1 : points.length * 10;
  const sides = 16;
  const body = new THREE.TubeGeometry(curve, steps, radius * cm, sides, closed);
  if (closed) return body;

  // 端盖与管壁共用截面坐标系，避免露缝。合成一个部件以便在建模软件中编辑。
  const caps = [0, steps].map(i => {
    const sign = i === 0 ? -1 : 1;
    const frame = new THREE.Matrix4().makeBasis(
      body.normals[i], body.binormals[i].clone().multiplyScalar(sign),
      body.tangents[i].clone().multiplyScalar(sign),
    );
    frame.setPosition(curve.getPointAt(i / steps));
    return new THREE.CircleGeometry(radius * cm, sides).applyMatrix4(frame);
  });
  return mergeGeometries([body, ...caps]);
}

export function buildModel(scene: ModelScene): THREE.Group {
  const group = new THREE.Group();
  group.name = scene.title;
  const materials = scene.materials.map(([name, color, roughness, metalness]) =>
    new THREE.MeshStandardMaterial({ name, color, roughness, metalness }));
  function add(name: string, index: number, geometry: THREE.BufferGeometry) {
    const mesh = new THREE.Mesh(geometry, materials[index]);
    mesh.name = name;
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  }
  for (const part of scene.parts) {
    const [name, , index, x, y, z, , , , rx, ry, rz] = part;
    const mesh = add(name, index, solidGeometry(part));
    mesh.position.set(x, y, z).multiplyScalar(cm);
    mesh.rotation.set(rx * radians, ry * radians, rz * radians, 'XYZ');
  }
  for (const tube of scene.tubes) add(tube[0], tube[1], tubeGeometry(tube));

  // 以旋转后的实际顶点定位，保持根节点原点位于底面中心。
  const bounds = new THREE.Box3().setFromObject(group, true);
  const origin = bounds.getCenter(new THREE.Vector3());
  origin.y = bounds.min.y;
  for (const child of group.children) child.position.sub(origin);
  group.updateMatrixWorld(true);
  return group;
}

export function disposeModel(group: THREE.Group): void {
  const materials = new Set<THREE.Material>();
  group.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return;
    node.geometry.dispose();
    for (const material of [node.material].flat()) materials.add(material);
  });
  for (const material of materials) material.dispose();
}

export async function exportModelGlb(group: THREE.Group): Promise<Blob> {
  const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
  const data = await new GLTFExporter().parseAsync(group, { binary: true });
  if (!(data instanceof ArrayBuffer)) throw new Error('Could not export a binary glTF model');
  return new Blob([data], { type: 'model/gltf-binary' });
}
