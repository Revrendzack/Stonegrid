import * as THREE from 'three';
import { DUNGEON_BLOCKS_SPEC } from './baseGenerator';
import {
  computeGeometryVolumeCm3,
  getTriangleCount,
  safeMergeGeometries,
} from './proceduralBlocks';

export interface AiKitbashPartSpec {
  sourceBlockId: string;
  rotation: 0 | 1 | 2 | 3;
  offsetXMm: number;
  offsetYMm: number;
  offsetZMm: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
}

export interface AiProceduralPartSpec {
  shape: 'box' | 'cylinder' | 'cone' | 'arch' | 'stairs' | 'dome';
  xMm: number;
  yMm: number;
  zMm: number;
  widthMm: number;
  heightMm: number;
  depthMm: number;
  rotYDeg?: number;
  rotXDeg?: number;
}

export interface AiGeneratedBlockBlueprint {
  tempId: string;
  name: string;
  category: 'floor' | 'wall' | 'corner' | 'doorway' | 'stairs' | 'prop' | 'custom';
  cellsX: number;
  cellsZ: number;
  defaultFilamentSlot: 1 | 2 | 3 | 4;
  buildMode: 'kitbash' | 'procedural';
  includeDungeonBasePlug: boolean;
  kitbashParts?: AiKitbashPartSpec[];
  proceduralParts?: AiProceduralPartSpec[];
}

export interface AiRoomPlacementSpec {
  blockRef: string;
  lx: number;
  lz: number;
  rotation: 0 | 1 | 2 | 3;
  filamentSlot: 1 | 2 | 3 | 4;
}

export interface AiGeneratedRoomPlan {
  roomTitle: string;
  architectNotes: string;
  newBlocks: AiGeneratedBlockBlueprint[];
  placements: AiRoomPlacementSpec[];
}

export interface ForgedBlockMetrics {
  geometry: THREE.BufferGeometry;
  widthMm: number;
  depthMm: number;
  heightMm: number;
  volumeCm3: number;
  triangleCount: number;
}

/**
 * Creates a clean tapered frustum geometry connecting a bottom rectangle (bw x bd at y0)
 * to a top rectangle (tw x td at y1), watertight and outward-facing.
 */
function createRectFrustumGeometry(
  bw: number,
  bd: number,
  tw: number,
  td: number,
  y0: number,
  y1: number
): THREE.BufferGeometry {
  const bx = bw / 2;
  const bz = bd / 2;
  const tx = tw / 2;
  const tz = td / 2;

  const B: Array<[number, number, number]> = [
    [-bx, y0, -bz],
    [-bx, y0, bz],
    [bx, y0, bz],
    [bx, y0, -bz],
  ];
  const T: Array<[number, number, number]> = [
    [-tx, y1, -tz],
    [-tx, y1, tz],
    [tx, y1, tz],
    [tx, y1, -tz],
  ];

  const pos: number[] = [];
  const pushTri = (a: [number, number, number], b: [number, number, number], c: [number, number, number]) => {
    pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  };
  const pushQuad = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number]
  ) => {
    pushTri(a, b, c);
    pushTri(a, c, d);
  };

  // Sides
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    pushQuad(B[i], B[j], T[j], T[i]);
  }
  // Top (+Y)
  pushQuad(T[0], T[1], T[2], T[3]);
  // Bottom (-Y)
  pushQuad(B[0], B[3], B[2], B[1]);

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

/**
 * Builds the official Dungeon Blocks drop-in tapered plug + 35mm flagstone slab
 * so forged AI blocks seat cleanly inside official Dungeon Blocks bases with zero clipping.
 */
function buildDungeonBlockBaseParts(
  cellsX: number,
  cellsZ: number,
  cellSizeMm: number
): { parts: THREE.BufferGeometry[]; floorTopY: number } {
  const parts: THREE.BufferGeometry[] = [];
  const fullW = cellsX * cellSizeMm;
  const fullD = cellsZ * cellSizeMm;
  const stemW = Math.max(12, fullW - 9.15);
  const stemD = Math.max(12, fullD - 9.15);
  const mouthW = Math.max(16, fullW - 4.15);
  const mouthD = Math.max(16, fullD - 4.15);

  // 1. Lower drop-in stem (0..4.0mm)
  const stem = new THREE.BoxGeometry(stemW, 4.0, stemD);
  stem.translate(0, 2.0, 0);
  parts.push(stem);

  // 2. 45-degree beveled transition frustum (4.0..6.5mm)
  parts.push(createRectFrustumGeometry(stemW, stemD, mouthW, mouthD, 4.0, 6.5));

  // 3. Full 35mm/105mm structural floor slab (6.5..11.2mm)
  const slab = new THREE.BoxGeometry(fullW, 4.7, fullD);
  slab.translate(0, 6.5 + 4.7 / 2, 0);
  parts.push(slab);

  // 4. Subtle sculpted flagstone paving tiles (+0.8mm relief across the walkable surface)
  const tilesX = Math.max(2, cellsX * 2);
  const tilesZ = Math.max(2, cellsZ * 2);
  const tileW = fullW / tilesX;
  const tileD = fullD / tilesZ;
  const grout = 1.1;
  const tileH = 0.85;
  for (let ix = 0; ix < tilesX; ix++) {
    for (let iz = 0; iz < tilesZ; iz++) {
      const stone = new THREE.BoxGeometry(tileW - grout, tileH, tileD - grout);
      const tx = -fullW / 2 + (ix + 0.5) * tileW;
      const tz = -fullD / 2 + (iz + 0.5) * tileD;
      stone.translate(tx, 11.2 + tileH / 2 - 0.1, tz);
      parts.push(stone);
    }
  }

  return { parts, floorTopY: 11.2 };
}

/**
 * Builds a single 3D-printable CAD primitive from Gemini's procedural part spec.
 */
function buildProceduralPrimitive(
  spec: AiProceduralPartSpec,
  floorTopY: number
): THREE.BufferGeometry[] {
  const w = Math.max(1.5, spec.widthMm);
  const h = Math.max(1.0, spec.heightMm);
  const d = Math.max(1.5, spec.depthMm);
  const out: THREE.BufferGeometry[] = [];

  if (spec.shape === 'box') {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(0, h / 2, 0);
    out.push(g);
  } else if (spec.shape === 'cylinder') {
    const r = Math.max(1, Math.min(w, d) / 2);
    const g = new THREE.CylinderGeometry(r, r, h, 20);
    if (Math.abs(w - d) > 0.5) {
      g.scale(w / (r * 2), 1, d / (r * 2));
    }
    g.translate(0, h / 2, 0);
    out.push(g);
  } else if (spec.shape === 'cone') {
    const r = Math.max(1, Math.min(w, d) / 2);
    const g = new THREE.ConeGeometry(r, h, 20);
    if (Math.abs(w - d) > 0.5) {
      g.scale(w / (r * 2), 1, d / (r * 2));
    }
    g.translate(0, h / 2, 0);
    out.push(g);
  } else if (spec.shape === 'dome') {
    const r = Math.max(1, Math.min(w, d) / 2);
    const g = new THREE.SphereGeometry(r, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2);
    g.scale(w / (r * 2), h / r, d / (r * 2));
    out.push(g);
  } else if (spec.shape === 'stairs') {
    const stepCount = Math.max(4, Math.min(8, Math.round(h / 4)));
    const stepD = d / stepCount;
    for (let i = 0; i < stepCount; i++) {
      const stepH = ((i + 1) / stepCount) * h;
      const tread = new THREE.BoxGeometry(w, stepH, stepD + 0.15);
      const zPos = d / 2 - (i + 0.5) * stepD;
      tread.translate(0, stepH / 2, zPos);
      out.push(tread);
    }
  } else if (spec.shape === 'arch') {
    // True arched stone portal: left & right solid jambs + extruded semicircular arch header
    const pierW = Math.max(2.2, w * 0.24);
    const openingW = Math.max(4, w - pierW * 2);
    const archR = openingW / 2;
    const springY = Math.max(h * 0.45, h - archR - 3.5);

    const leftPier = new THREE.BoxGeometry(pierW, h, d);
    leftPier.translate(-w / 2 + pierW / 2, h / 2, 0);
    out.push(leftPier);

    const rightPier = new THREE.BoxGeometry(pierW, h, d);
    rightPier.translate(w / 2 - pierW / 2, h / 2, 0);
    out.push(rightPier);

    // Extruded arch lintel above springY spanning the opening
    const shape = new THREE.Shape();
    const halfSpan = openingW / 2 + 0.4;
    shape.moveTo(-halfSpan, springY);
    shape.lineTo(-halfSpan, h);
    shape.lineTo(halfSpan, h);
    shape.lineTo(halfSpan, springY);
    // Semicircular opening carved smoothly underneath
    const segs = 14;
    for (let i = 0; i <= segs; i++) {
      const theta = (i / segs) * Math.PI;
      const ax = Math.cos(theta) * (openingW / 2);
      const ay = springY + Math.sin(theta) * Math.min(archR, Math.max(2, h - springY - 2.2));
      shape.lineTo(ax, ay);
    }
    shape.closePath();

    const archHeader = new THREE.ExtrudeGeometry(shape, {
      depth: d,
      bevelEnabled: false,
      curveSegments: 12,
    });
    archHeader.translate(0, 0, -d / 2);
    out.push(archHeader);
  }

  const rotYRad = ((spec.rotYDeg || 0) * Math.PI) / 180;
  const rotXRad = ((spec.rotXDeg || 0) * Math.PI) / 180;
  for (const g of out) {
    if (Math.abs(rotXRad) > 1e-4) g.rotateX(rotXRad);
    if (Math.abs(rotYRad) > 1e-4) g.rotateY(rotYRad);
    g.translate(spec.xMm, floorTopY + spec.yMm, spec.zMm);
  }
  return out;
}

/**
 * Forges a real, watertight, millimeter-accurate Three.js BufferGeometry from a
 * Gemini AI block blueprint (either Kitbashing existing STL meshes or sculpting
 * a brand-new composite Dungeon Block).
 */
export function buildAiBlockGeometry(
  blueprint: AiGeneratedBlockBlueprint,
  geometryMap: Map<string, THREE.BufferGeometry>,
  cellSizeMm: number = DUNGEON_BLOCKS_SPEC.cellPitchMm
): ForgedBlockMetrics {
  const parts: THREE.BufferGeometry[] = [];
  const cellsX = Math.max(1, Math.min(3, Math.round(blueprint.cellsX || 1)));
  const cellsZ = Math.max(1, Math.min(3, Math.round(blueprint.cellsZ || 1)));

  if (blueprint.buildMode === 'kitbash' && blueprint.kitbashParts && blueprint.kitbashParts.length > 0) {
    for (const kp of blueprint.kitbashParts) {
      const src = geometryMap.get(kp.sourceBlockId);
      if (!src) continue;
      const clone = src.clone();
      if (kp.scaleX !== 1 || kp.scaleY !== 1 || kp.scaleZ !== 1) {
        clone.scale(kp.scaleX || 1, kp.scaleY || 1, kp.scaleZ || 1);
      }
      if (kp.rotation) {
        clone.rotateY(-kp.rotation * (Math.PI / 2));
      }
      clone.translate(kp.offsetXMm || 0, kp.offsetYMm || 0, kp.offsetZMm || 0);
      parts.push(clone);
    }
  }

  // Procedural mode (or fallback if kitbash source STLs were unavailable)
  if (parts.length === 0) {
    let floorTopY = 0;
    if (blueprint.includeDungeonBasePlug !== false) {
      const base = buildDungeonBlockBaseParts(cellsX, cellsZ, cellSizeMm);
      parts.push(...base.parts);
      floorTopY = base.floorTopY;
    }

    if (blueprint.proceduralParts && blueprint.proceduralParts.length > 0) {
      for (const spec of blueprint.proceduralParts) {
        parts.push(...buildProceduralPrimitive(spec, floorTopY));
      }
    }
  }

  // Safety fallback: ensure at least a valid Dungeon Blocks floor slab exists
  if (parts.length === 0) {
    const base = buildDungeonBlockBaseParts(cellsX, cellsZ, cellSizeMm);
    parts.push(...base.parts);
  }

  const merged = safeMergeGeometries(parts);
  parts.forEach((p) => p.dispose());

  // Normalize so bottom rests cleanly at Y = 0 and X/Z centered on footprint
  merged.computeBoundingBox();
  const box = merged.boundingBox!;
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);

  merged.translate(-center.x, -box.min.y, -center.z);
  merged.computeVertexNormals();
  merged.computeBoundingBox();
  merged.computeBoundingSphere();

  const finalSize = new THREE.Vector3();
  merged.boundingBox!.getSize(finalSize);

  return {
    geometry: merged,
    widthMm: Number(finalSize.x.toFixed(1)),
    depthMm: Number(finalSize.z.toFixed(1)),
    heightMm: Number(finalSize.y.toFixed(1)),
    volumeCm3: Number(computeGeometryVolumeCm3(merged).toFixed(2)),
    triangleCount: getTriangleCount(merged),
  };
}
