// Meshing profiles: named sets of deflections, the one place their values and the default are defined (the package's
// README.md; why: docs/dev-notes.md). Every consumer (tessellateScene, stepconv, the viewer) takes them from here. Each
// has a distance, an angle between faces' normals (angularDeflection) and an angle along edges (edgeAngularDeflection),
// the edges' half the faces': tess-kerne takes both, OCCT the faces' angle and SMLib the edges' (each backend's one
// angle means a different turn per chord; those choices match OCCT's density along edges at about its triangle count).
// The two are independent: overriding one keeps the profile's other. Only deflections with no edge angle at all (a
// backend's request made without a profile, an older recording) get edges at the profiles' ratio of the faces' angle
// (EDGE_ANGLE_RATIO, edgeAngle).

export type MeshProfile = 'coarse' | 'medium' | 'fine';

/**
 * A mesh's tolerances: the distance from the surface in millimetres, the angle between faces' normals and the angle
 * an edge's tangent may turn across a chord, in radians (absent: edgeAngle's default; the profiles and
 * meshDeflections always give it).
 */
export interface Deflections {
  linearDeflection: number;
  angularDeflection: number;
  edgeAngularDeflection?: number;
}

/** Deflections with the edges' angle stated. */
export type FullDeflections = Required<Deflections>;

/** An edge angle not given: this times the faces' angle (the profiles' ratio). */
export const EDGE_ANGLE_RATIO = 0.5;

/** The edges' angle of deflections or a request: its own, else EDGE_ANGLE_RATIO times the faces' angle. */
export function edgeAngle(d: { angularDeflection: number; edgeAngularDeflection?: number }): number {
  return d.edgeAngularDeflection ?? EDGE_ANGLE_RATIO * d.angularDeflection;
}

const deg = (d: number) => (d * Math.PI) / 180;

export const MESH_PROFILES: Readonly<Record<MeshProfile, Readonly<FullDeflections>>> = {
  coarse: { linearDeflection: 0.2, angularDeflection: deg(30), edgeAngularDeflection: deg(15) },
  medium: { linearDeflection: 0.1, angularDeflection: deg(15), edgeAngularDeflection: deg(7.5) },
  fine: { linearDeflection: 0.05, angularDeflection: deg(7.5), edgeAngularDeflection: deg(3.75) },
};

export const MESH_PROFILE_NAMES = Object.keys(MESH_PROFILES) as readonly MeshProfile[];

/** The profile when none is named (the viewer's on phones and tablets is coarse: see its device.ts). */
export const DEFAULT_MESH_PROFILE: MeshProfile = 'medium';

/**
 * The deflections for a profile (default DEFAULT_MESH_PROFILE), each replaced by the value given, if any: so
 * `{ profile: 'fine', linearDeflection: 0.03 }` is fine's angles with a 0.03 mm distance. The angles are independent:
 * an angularDeflection given alone keeps the profile's edge angle, and an edgeAngularDeflection alone its faces'.
 */
export function meshDeflections(o: { profile?: MeshProfile; linearDeflection?: number; angularDeflection?: number;
  edgeAngularDeflection?: number } = {}): FullDeflections {
  const p = MESH_PROFILES[o.profile ?? DEFAULT_MESH_PROFILE];
  if (!p) throw new Error(`unknown meshing profile: ${o.profile}`);
  const angular = o.angularDeflection ?? p.angularDeflection;
  return { linearDeflection: o.linearDeflection ?? p.linearDeflection, angularDeflection: angular,
    edgeAngularDeflection: o.edgeAngularDeflection ?? p.edgeAngularDeflection };
}

/** The profile whose deflections these are exactly, if any (else they're custom). */
export function meshProfileOf(d: Deflections): MeshProfile | undefined {
  return MESH_PROFILE_NAMES.find((n) => MESH_PROFILES[n].linearDeflection === d.linearDeflection &&
    MESH_PROFILES[n].angularDeflection === d.angularDeflection &&
    MESH_PROFILES[n].edgeAngularDeflection === edgeAngle(d));
}
