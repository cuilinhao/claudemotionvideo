import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { ModelScene } from '../shared/model3d';
import { buildModel, disposeModel, exportModelGlb } from '../src/lib/model3d-mesh';

const scene: ModelScene = {
  title: 'Kettle',
  materials: [['Steel', '#aaccee', 0.24, 0.8], ['Grip', '#442200', 0.65, 0]],
  parts: [
    ['Body', 'sphere', 0, 20, 10, 7, 40, 30, 20, 0, 0, 0, 0],
    ['Rim', 'torus', 0, 20, 23, 7, 25, 2, 14, 0, 0, 0, 0.2],
    ['Knob', 'box', 1, 20, 27, 7, 9, 6, 5, 0, 0, 0, 1],
    ['Foot', 'cylinder', 0, 20, -4, 7, 20, 5, 14, 0, 0, 0, 1.5],
  ],
  tubes: [['Handle', 1, 2, [[4, 10, 7], [-10, 15, 7], [5, 19, 7]]]],
};

const bounds = (item: THREE.Object3D) => new THREE.Box3().setFromObject(item, true);
const size = (item: THREE.Object3D) => bounds(item).getSize(new THREE.Vector3()).toArray();
const near = (...values: number[]) => values.map(n => expect.closeTo(n, 6));

afterEach(() => vi.unstubAllGlobals());

describe('3D model geometry', () => {
  it('uses meters and respects the outer axes of each primitive and the cylinder taper', () => {
    const [body, rim, knob, foot] = buildModel(scene).children;
    expect(size(body)).toEqual(near(0.4, 0.3, 0.2));
    expect(size(rim)).toEqual(near(0.25, 0.02, 0.14));
    expect(size(knob)).toEqual(near(0.09, 0.06, 0.05));
    expect((knob as THREE.Mesh).geometry.type).toBe('RoundedBoxGeometry');
    expect(size(foot)).toEqual(near(0.3, 0.05, 0.21));
    const positions = (foot as THREE.Mesh).geometry.getAttribute('position');
    const bottom = Array.from({ length: positions.count }, (_, i) => i).filter(i => positions.getY(i) < 0);
    expect(Math.max(...bottom.map(i => positions.getX(i)))).toBeCloseTo(0.1);
  });

  it('rotates locally in XYZ degrees and grounds the actual mesh without moving its pivot', () => {
    const group = buildModel({
      ...scene,
      parts: [['Support', 'box', 0, 90, -20, 30, 100, 5, 10, 90, 0, 90, 0]],
      tubes: [],
    });
    const box = bounds(group);
    expect(size(group)).toEqual(near(0.05, 0.1, 1));
    expect(box.min.toArray()).toEqual(near(-0.025, 0, -0.5));
    expect(group.position.toArray()).toEqual([0, 0, 0]);
    expect((group.children[0] as THREE.Mesh).geometry.type).toBe('BoxGeometry');
  });

  it('places curved tubes in the same coordinates as the solids and centers all their vertices', () => {
    const group = buildModel(scene);
    const box = bounds(group);
    const [body, , , , handle] = group.children;
    expect(box.getCenter(new THREE.Vector3()).toArray()).toEqual(near(0, 0.1825, 0));
    expect(box.min.y).toBeCloseTo(0, 6);
    expect(bounds(handle).min.x).toBeLessThan(body.position.x - 0.31);
    expect(size(handle)[2]).toBeCloseTo(0.04, 6);
    expect(body.position.clone().sub(handle.position).toArray()).toEqual(near(0.2, 0.1, 0.07));
  });

  it('caps straight rods at both ends and joins loops without overlapping end caps', () => {
    const group = buildModel({
      ...scene, tubes: [
        ['Rod', 1, 1, [[0, 0, 0], [0, 50, 0]]],
        ['Loop', 0, 2, [[0, 0, 0], [10, 0, 10], [20, 0, 0], [10, 0, -10], [0, 0, 0]]],
      ],
    });
    const rod = group.getObjectByName('Rod') as THREE.Mesh;
    expect(size(rod)).toEqual(near(0.02, 0.5, 0.02));
    const normals = rod.geometry.getAttribute('normal');
    const vertical = Array.from({ length: normals.count }, (_, i) => normals.getY(i));
    expect(vertical).toContain(-1);
    expect(vertical).toContain(1);
    const loop = group.getObjectByName('Loop') as THREE.Mesh<THREE.TubeGeometry>;
    expect(loop.geometry.parameters.closed).toBe(true);
    expect(size(loop)[1]).toBeCloseTo(0.04, 6);
  });

  it('retains physical materials and releases each shared material and part exactly once', () => {
    const group = buildModel(scene);
    const parts = group.children as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[];
    const steel = parts[0].material;
    expect(steel).toMatchObject({ name: 'Steel', roughness: 0.24, metalness: 0.8 });
    expect(steel.color.getHexString()).toBe('aaccee');
    expect(parts[1].material).toBe(steel);
    expect(parts[2].material).toBe(parts[4].material);
    const cleanup = [vi.spyOn(steel, 'dispose'), vi.spyOn(parts[2].material, 'dispose'),
      ...parts.map(part => vi.spyOn(part.geometry, 'dispose'))];
    disposeModel(group);
    for (const spy of cleanup) expect(spy).toHaveBeenCalledTimes(1);
  });

  it('round-trips a standalone binary glTF with part names, PBR materials and no staging', async () => {
    // Node 没有浏览器的 FileReader，仅读取导出器生成的 Blob。
    vi.stubGlobal('FileReader', class {
      result?: ArrayBuffer;
      onloadend?: () => void;
      async readAsArrayBuffer(blob: Blob) {
        this.result = await blob.arrayBuffer();
        this.onloadend?.();
      }
    });
    const group = buildModel(scene);
    const preview = new THREE.Scene();
    preview.add(group, new THREE.PerspectiveCamera(), new THREE.DirectionalLight(), new THREE.GridHelper());
    const blob = await exportModelGlb(group);
    expect(blob.type).toBe('model/gltf-binary');
    expect(group.parent).toBe(preview);
    const data = await blob.arrayBuffer();
    expect(new TextDecoder().decode(data.slice(0, 4))).toBe('glTF');
    const loaded = await new GLTFLoader().parseAsync(data, '');
    expect(loaded.scene.children).toHaveLength(1);
    const [model] = loaded.scene.children;
    expect(model.name).toBe(scene.title);
    expect(model.children.map(child => child.name)).toEqual(['Body', 'Rim', 'Knob', 'Foot', 'Handle']);
    expect(size(model)).toEqual(near(...size(group)));
    expect((model.children[0] as THREE.Mesh).material).toMatchObject({
      name: 'Steel', roughness: 0.24, metalness: 0.8,
    });
  });
});
