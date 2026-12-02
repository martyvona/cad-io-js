// Test fixtures: a scene (an assembly with two placements of a subassembly holding a plate and a wireframe, a
// third placement hidden) and the parts' meshes.

import { identity, type Mat4, type Mesh, type Scene } from '@ncotb/cad-scene';
import { BrepBuilder } from '@ncotb/cad-brep';
import type { NodeModel } from '../src/model.ts';

export const translation = (x: number, y: number, z: number): Mat4 => {
  const m = identity();
  m[12] = x; m[13] = y; m[14] = z;
  return m;
};

// The plate: two triangles (faces 7 and 8) on a square an inch on a side, with normals; one shared edge and one seam.
const IN = 25.4;
export const plate = (): Mesh => ({
  origin: [IN, 0, 0],
  positions: Float32Array.of(0, 0, 0, IN, 0, 0, IN, IN, 0, 0, IN, 0.1 * IN),
  normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1),
  indices: Uint32Array.of(0, 1, 2, 0, 2, 3),
  faces: [{ source: 8, start: 0, count: 3 }, { source: 7, start: 3, count: 3 }],
  edgePositions: Float32Array.of(0, 0, 0, IN, IN, 0, IN, 0, 0, IN, IN, 0, 2 * IN, 2 * IN, 2 * IN),
  edges: [{ source: 4, start: 0, count: 2, kind: 'shared', dihedral: 0.5 },
    { source: null, start: 2, count: 3, kind: 'seam' }],
});
// A wireframe: one curve of three points, and a point.
export const wire = (): Mesh => ({
  origin: [0, 0, 0], positions: new Float32Array(0), indices: new Uint32Array(0), faces: [],
  curvePositions: Float32Array.of(0, 0, 0, 1, 0, 0, 1, 1, 0), curves: [{ source: 9, start: 0, count: 3 }],
  points: Float32Array.of(5, 5, 5), pointSources: [11],
});

// An assembly with two instances of a subassembly holding the plate (green, face 7
// blue; 50% opaque red for its second instance by override) and the wireframe; a third, hidden instance. Materials:
// 0 red half opaque, 1 green, 2 blue.
export function scene(): Scene {
  const occ = (component: number, t: Mat4, name?: string) => (
    { component, transform: t, sources: [], properties: {}, ...(name ? { name } : {}) });
  const brep = (name: string) => (
    { name, sources: [], properties: {}, origin: [0, 0, 0] as [number, number, number], lods: [],
    brep: { format: 'step' as const, model: new BrepBuilder().finish() } });
  return {
    unit: 'millimetre',
    components: [
      { name: 'asm', sources: [], properties: {}, parts: [],
        children: [occ(1, translation(100, 0, 0), 'left'), occ(1, translation(200, 0, 0)),
          occ(1, translation(300, 0, 0), 'hidden')] },
      { name: 'sub', sources: [], properties: {},
        parts: [{ part: 0, transform: identity() }, { part: 1, transform: identity() }], children: [] },
    ],
    roots: [occ(0, translation(0, 0, 5))],
    parts: [{ ...brep('plate'), material: 1, faceMaterials: [{ face: 7, material: 2 }] }, brep('wire')],
    materials: [{ name: 'red', color: [1, 0, 0], opacity: 0.5, sources: [] },
      { color: [0, 1, 0], opacity: 1, sources: [] }, { color: [0, 0, 1], opacity: 1, sources: [] }],
    layers: [],
    overrides: [{ path: [0, 1], material: 0, sources: [] }, { path: [0, 2], visible: false, sources: [] }],
    properties: {},
    diagnostics: [],
  };
}


/** A part node's detail: its groups, each followed by its nodes (model.ts). */
export const detailOf = (m: NodeModel, part: number): number[] => m.children(part).flatMap((g) =>
  [g, ...m.children(g)]);
