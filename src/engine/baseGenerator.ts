import * as THREE from 'three';
import type { BaseGeneratorConfig } from '../types/dungeon';
import {
  computeGeometryVolumeCm3,
  getTriangleCount,
  safeMergeGeometries,
} from './proceduralBlocks';

/**
 * Official Dungeon Blocks mechanical dimensions measured directly from the user's
 * Google Drive STL files (Grid 3X3.stl, XL Grid Without Lock.stl, Grid 3X3 Lock.stl,
 * UD-016-NL-Ground Stones 1.stl, CD-168-UD Ground XL.stl, UD-911/933 Level Grids).
 */
export const DUNGEON_BLOCKS_SPEC = {
  /** Standard 1x1 cell pitch (3 x 35.0mm = 105.0mm 3x3 grid) */
  cellPitchMm: 35.0,
  /** XL 3x3 single bay pitch */
  xlBayPitchMm: 105.0,
  /** Exact height of Grid 3X3.stl, XL Grid Without Lock.stl, and Grid 3X3 Lock.stl */
  gridHeightMm: 13.754,
  /** Outer perimeter wall width at Z=0..11.754mm (internal divider = 2 x 4.0mm = 8.0mm) */
  outerWallMm: 4.0,
  /** 45-degree inner pocket lead-in bevel from Z=11.754mm to Z=13.754mm */
  chamferMm: 2.0,
  /** Block bottom seating elevation sitting cleanly on top of the 13.754mm base frame */
  blockSeatYOffsetMm: 13.754,
  /** Standard Dungeon Blocks single riser grid step (UD-911/933 & MN-182/183/184) */
  levelStepMm: 25.075,
  /** Full story floor-to-floor height clearing ~50mm half-height Dungeon Blocks walls & 28-32mm miniatures */
  defaultFloorHeightMm: 65.0,
  /** Anycubic Kobra 3 build plate dimensions */
  kobra3BedXMm: 250,
  kobra3BedZMm: 250,
  kobra3BedYMm: 260,
} as const;

export const DEFAULT_BASE_CONFIG: BaseGeneratorConfig = {
  name: '3x3 Original Dungeon Blocks Grid',
  sourceType: 'parametric',
  systemType: 'original',
  wallOverlapMm: 0,
  mode: 'grid',
  cellsX: 3,
  cellsZ: 3,
  cellSizeMm: DUNGEON_BLOCKS_SPEC.cellPitchMm, // 35.0mm exact Dungeon Blocks cell
  wallThicknessMm: DUNGEON_BLOCKS_SPEC.outerWallMm, // 4.0mm outer wall -> 8.0mm internal rib
  floorThicknessMm: 0, // Official bottomless open-pocket Dungeon Blocks grid
  lipHeightMm: DUNGEON_BLOCKS_SPEC.gridHeightMm, // 13.754mm exact grid height
  chamferMm: DUNGEON_BLOCKS_SPEC.chamferMm, // 2.0mm x 2.0mm 45-deg top funnel bevel
  clearanceMm: 0,
  magnetHoles: false,
  magnetDiameterMm: 5.2,
  interlockNotches: false, // Clean flush perimeter with no locking tabs
  undersideCutouts: true, // True = authentic open bottomless frame
};

export interface BaseFootprintCell {
  gx: number;
  gz: number;
  /** Optional span in 35mm cells (1x1 for Original, 3x3 for XL blocks) */
  spanX?: number;
  spanZ?: number;
}

const seatYCache = new WeakMap<THREE.BufferGeometry, Map<string, number>>();

/**
 * Physically computes the exact Y elevation (mm) at which a block geometry (bottom at Y=0)
 * comes to rest when dropped vertically into a Dungeon Blocks beveled open-pocket base of
 * height `baseTopHeightMm`.
 *
 * - Real tall Dungeon Blocks STLs (e.g. UD-001 Wall, 14mm drop-in stem) -> seats at ~0.0mm
 * - Real ground Dungeon Blocks STLs (e.g. UD-016 Ground, 7mm drop-in stem) -> seats at ~6.75mm
 * - Starter blocks (6.5mm tapered drop-in plug) -> seats at ~7.25mm (35mm rim flush on 13.754mm base)
 * - Flat-bottomed custom STLs (full width at Y=0) -> seats at baseTopHeightMm (13.754mm)
 *
 * Guarantees zero clipping into base walls AND zero floating above the base!
 */
export function computeBlockSeatYOnBase(
  geometry: THREE.BufferGeometry,
  cellsX: number,
  cellsZ: number,
  cellPitchMm: number = DUNGEON_BLOCKS_SPEC.cellPitchMm,
  baseTopHeightMm: number = DUNGEON_BLOCKS_SPEC.gridHeightMm,
  wallMm: number = DUNGEON_BLOCKS_SPEC.outerWallMm,
  chamferMm: number = DUNGEON_BLOCKS_SPEC.chamferMm
): number {
  const cacheKey = `${cellsX}x${cellsZ}:${cellPitchMm.toFixed(2)}:${baseTopHeightMm.toFixed(2)}:${wallMm.toFixed(2)}:${chamferMm.toFixed(2)}`;
  let geomCache = seatYCache.get(geometry);
  if (geomCache?.has(cacheKey)) {
    return geomCache.get(cacheKey)!;
  }

  const pos = geometry.attributes.position;
  if (!pos || pos.count < 3) return baseTopHeightMm;

  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const box = geometry.boundingBox!;
  const maxCheckY = Math.min(box.max.y, baseTopHeightMm + 3.0);

  // Inner pocket opening dimensions matching createBeveledPocketBayGeometry
  const shaftX = Math.max(4, cellsX * cellPitchMm - 2 * wallMm);
  const shaftZ = Math.max(4, cellsZ * cellPitchMm - 2 * wallMm);
  const mouthX = Math.max(4, cellsX * cellPitchMm - 2 * Math.max(0, wallMm - chamferMm));
  const mouthZ = Math.max(4, cellsZ * cellPitchMm - 2 * Math.max(0, wallMm - chamferMm));

  // Sample horizontal cross-sections from Y = 0..maxCheckY at 0.25mm resolution
  const step = 0.25;
  const numSlices = Math.max(1, Math.floor(maxCheckY / step) + 1);
  const sliceMinX = new Float32Array(numSlices).fill(Infinity);
  const sliceMaxX = new Float32Array(numSlices).fill(-Infinity);
  const sliceMinZ = new Float32Array(numSlices).fill(Infinity);
  const sliceMaxZ = new Float32Array(numSlices).fill(-Infinity);

  const index = geometry.index;
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
  const baseMinY = box.min.y;

  const p0x = new Float32Array(3);
  const p0y = new Float32Array(3);
  const p0z = new Float32Array(3);

  for (let t = 0; t < triCount; t++) {
    const i0 = index ? index.getX(t * 3) : t * 3;
    const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;

    p0y[0] = pos.getY(i0) - baseMinY;
    p0y[1] = pos.getY(i1) - baseMinY;
    p0y[2] = pos.getY(i2) - baseMinY;

    const triMinY = Math.min(p0y[0], p0y[1], p0y[2]);
    if (triMinY > maxCheckY) continue;
    const triMaxY = Math.max(p0y[0], p0y[1], p0y[2]);
    if (triMaxY < 0) continue;

    p0x[0] = pos.getX(i0);
    p0x[1] = pos.getX(i1);
    p0x[2] = pos.getX(i2);
    p0z[0] = pos.getZ(i0);
    p0z[1] = pos.getZ(i1);
    p0z[2] = pos.getZ(i2);

    const sStart = Math.max(0, Math.floor(triMinY / step));
    const sEnd = Math.min(numSlices - 1, Math.ceil(triMaxY / step));

    for (let s = sStart; s <= sEnd; s++) {
      const y = s * step;
      for (let e = 0; e < 3; e++) {
        const a = e;
        const b = (e + 1) % 3;
        const ya = p0y[a];
        const yb = p0y[b];
        if ((ya <= y + 1e-4 && yb >= y - 1e-4) || (yb <= y + 1e-4 && ya >= y - 1e-4)) {
          const dy = yb - ya;
          const frac = Math.abs(dy) < 1e-6 ? 0 : Math.max(0, Math.min(1, (y - ya) / dy));
          const ix = p0x[a] + frac * (p0x[b] - p0x[a]);
          const iz = p0z[a] + frac * (p0z[b] - p0z[a]);
          if (ix < sliceMinX[s]) sliceMinX[s] = ix;
          if (ix > sliceMaxX[s]) sliceMaxX[s] = ix;
          if (iz < sliceMinZ[s]) sliceMinZ[s] = iz;
          if (iz > sliceMaxZ[s]) sliceMaxZ[s] = iz;
        }
      }
    }
  }

  let minSeatY = 0;
  const tol = 0.2;
  for (let s = 0; s < numSlices; s++) {
    if (sliceMaxX[s] < sliceMinX[s]) continue;
    const y = s * step;
    const w = sliceMaxX[s] - sliceMinX[s];
    const d = sliceMaxZ[s] - sliceMinZ[s];
    if (w > shaftX + tol || d > shaftZ + tol) {
      minSeatY = Math.max(minSeatY, baseTopHeightMm - chamferMm - y);
    }
    if (w > mouthX + tol || d > mouthZ + tol) {
      minSeatY = Math.max(minSeatY, baseTopHeightMm - y);
    }
  }

  const result = Number(Math.max(0, Math.min(baseTopHeightMm, minSeatY)).toFixed(3));
  if (!geomCache) {
    geomCache = new Map();
    seatYCache.set(geometry, geomCache);
  }
  geomCache.set(cacheKey, result);
  return result;
}

export interface GeneratedBaseResult {
  geometry: THREE.BufferGeometry;
  widthMm: number;
  depthMm: number;
  heightMm: number;
  volumeCm3: number;
  estimatedGramsPla: number;
  triangleCount: number;
  cellsX: number;
  cellsZ: number;
  effectivePitchXMm: number;
  effectivePitchZMm: number;
}

/**
 * Builds a single watertight, manifold open-pocket Dungeon Blocks frame bay spanning
 * [x0..x1] x [z0..z1] in XZ and [0..heightMm] in Y, with exact 45-degree inner top chamfers.
 *
 * When placed side-by-side at 35.0mm pitch with wallMm=4.0 and chamferMm=2.0:
 * - Outer wall = 4.0mm bottom, 2.0mm flat top, 2.0mm 45° inner bevel
 * - Adjacent walls meet flush to form an 8.0mm bottom / 4.0mm flat top internal divider rib
 * - Inner 1x1 pocket = 27.0x27.0mm vertical shaft flaring to 31.0x31.0mm at top
 * - Inner XL 3x3 bay = 97.0x97.0mm vertical shaft flaring to 101.0x101.0mm at top
 */
function createBeveledPocketBayGeometry(
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  heightMm: number,
  wallMm: number,
  chamferMm: number,
  solidFloorMm = 0
): THREE.BufferGeometry {
  const h = Math.max(4, heightMm);
  const w = Math.max(1.2, Math.min(wallMm, (x1 - x0) * 0.35, (z1 - z0) * 0.35));
  const c = Math.max(0, Math.min(chamferMm, w - 0.4, h - 1.0));
  const yMid = h - c;

  // Outer perimeter corners (CCW from above: +Y up -> [x0,z0], [x0,z1], [x1,z1], [x1,z0])
  const ox0 = x0;
  const ox1 = x1;
  const oz0 = z0;
  const oz1 = z1;

  // Inner vertical shaft corners (at Y = 0..yMid)
  const ix0 = x0 + w;
  const ix1 = x1 - w;
  const iz0 = z0 + w;
  const iz1 = z1 - w;

  // Top inner bevel opening corners (at Y = h)
  const tx0 = x0 + w - c;
  const tx1 = x1 - w + c;
  const tz0 = z0 + w - c;
  const tz1 = z1 - w + c;

  const positions: number[] = [];

  const pushTri = (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number
  ) => {
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
  };

  // Helper: quad from 4 points ordered CCW when viewed from outside
  const pushQuad = (
    a: [number, number, number],
    b: [number, number, number],
    cPt: [number, number, number],
    d: [number, number, number]
  ) => {
    pushTri(a[0], a[1], a[2], b[0], b[1], b[2], cPt[0], cPt[1], cPt[2]);
    pushTri(a[0], a[1], a[2], cPt[0], cPt[1], cPt[2], d[0], d[1], d[2]);
  };

  // 4 outer corners in CCW order when looking down from +Y:
  // 0: NW (ox0, oz0), 1: SW (ox0, oz1), 2: SE (ox1, oz1), 3: NE (ox1, oz0)
  const O: Array<[number, number]> = [
    [ox0, oz0],
    [ox0, oz1],
    [ox1, oz1],
    [ox1, oz0],
  ];
  const I: Array<[number, number]> = [
    [ix0, iz0],
    [ix0, iz1],
    [ix1, iz1],
    [ix1, iz0],
  ];
  const T: Array<[number, number]> = [
    [tx0, tz0],
    [tx0, tz1],
    [tx1, tz1],
    [tx1, tz0],
  ];

  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;

    // 1. Outer vertical wall (faces outward)
    pushQuad(
      [O[i][0], 0, O[i][1]],
      [O[j][0], 0, O[j][1]],
      [O[j][0], h, O[j][1]],
      [O[i][0], h, O[i][1]]
    );

    // 2. Top flat rim (faces +Y)
    pushQuad(
      [O[i][0], h, O[i][1]],
      [O[j][0], h, O[j][1]],
      [T[j][0], h, T[j][1]],
      [T[i][0], h, T[i][1]]
    );

    // 3. Inner 45-deg funnel chamfer (faces inward & upward)
    if (c > 0.01) {
      pushQuad(
        [T[i][0], h, T[i][1]],
        [T[j][0], h, T[j][1]],
        [I[j][0], yMid, I[j][1]],
        [I[i][0], yMid, I[i][1]]
      );
    }

    // 4. Inner vertical pocket wall (faces inward)
    pushQuad(
      [I[i][0], yMid, I[i][1]],
      [I[j][0], yMid, I[j][1]],
      [I[j][0], solidFloorMm, I[j][1]],
      [I[i][0], solidFloorMm, I[i][1]]
    );

    // 5. Bottom flat ring (faces -Y)
    if (solidFloorMm <= 0.01) {
      pushQuad(
        [I[i][0], 0, I[i][1]],
        [I[j][0], 0, I[j][1]],
        [O[j][0], 0, O[j][1]],
        [O[i][0], 0, O[i][1]]
      );
    }
  }

  // Optional solid bottom floor plate if user disabled open bottomless frame
  if (solidFloorMm > 0.01) {
    // Bottom cap (faces -Y)
    pushQuad(
      [ox0, 0, oz0],
      [ox1, 0, oz0],
      [ox1, 0, oz1],
      [ox0, 0, oz1]
    );
    // Inner floor top cap (faces +Y)
    pushQuad(
      [ix0, solidFloorMm, iz0],
      [ix0, solidFloorMm, iz1],
      [ix1, solidFloorMm, iz1],
      [ix1, solidFloorMm, iz0]
    );
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.computeVertexNormals();
  return geom;
}

/**
 * Generates an authentic 3D-printable Dungeon Blocks grid base (clean flush perimeter, no locking tabs):
 * - Official Original (35mm 1x1 pockets, 27mm shaft / 31mm chamfered opening)
 * - Official XL (105mm 3x3 open bays, 97mm shaft / 101mm chamfered opening)
 * - Hybrid Floor Footprint (automatically mixes 1x1 pockets and 3x3 XL open bays!)
 *
 * Geometry is in millimeters with bottom resting at Y = 0 and centered on X/Z.
 */
export function buildCustomBaseGeometry(
  config: BaseGeneratorConfig,
  footprintCells?: BaseFootprintCell[]
): GeneratedBaseResult {
  const parts: THREE.BufferGeometry[] = [];
  const systemType = config.systemType ?? 'original';
  const cellPitch = Math.max(15, config.cellSizeMm || DUNGEON_BLOCKS_SPEC.cellPitchMm);
  const wallMm = Math.max(1.6, Math.min(config.wallThicknessMm || DUNGEON_BLOCKS_SPEC.outerWallMm, 8.0));
  const totalH = Math.max(4.0, config.lipHeightMm || DUNGEON_BLOCKS_SPEC.gridHeightMm);
  const chamferMm = Math.max(0, config.chamferMm ?? DUNGEON_BLOCKS_SPEC.chamferMm);
  const solidFloorMm = config.undersideCutouts ? 0 : Math.max(1.6, config.floorThicknessMm || 2.0);

  interface BaySpec {
    gx0: number;
    gz0: number;
    spanX: number;
    spanZ: number;
  }

  const bays: BaySpec[] = [];

  if (config.mode === 'footprint' && footprintCells && footprintCells.length > 0) {
    // Deduplicate & preserve multi-cell bays (e.g. 3x3 XL blocks get open 3x3 bays in hybrid/XL mode)
    const occupied = new Set<string>();
    const sorted = [...footprintCells].sort(
      (a, b) => (b.spanX || 1) * (b.spanZ || 1) - (a.spanX || 1) * (a.spanZ || 1)
    );

    for (const c of sorted) {
      const sx = systemType === 'original' ? 1 : Math.max(1, c.spanX || 1);
      const sz = systemType === 'original' ? 1 : Math.max(1, c.spanZ || 1);

      if (systemType === 'original') {
        // Subdivide into individual 1x1 pockets
        const rawSpanX = Math.max(1, c.spanX || 1);
        const rawSpanZ = Math.max(1, c.spanZ || 1);
        for (let dx = 0; dx < rawSpanX; dx++) {
          for (let dz = 0; dz < rawSpanZ; dz++) {
            const key = `${c.gx + dx},${c.gz + dz}`;
            if (!occupied.has(key)) {
              occupied.add(key);
              bays.push({ gx0: c.gx + dx, gz0: c.gz + dz, spanX: 1, spanZ: 1 });
            }
          }
        }
      } else {
        // Check if bay cells are free
        let conflict = false;
        for (let dx = 0; dx < sx; dx++) {
          for (let dz = 0; dz < sz; dz++) {
            if (occupied.has(`${c.gx + dx},${c.gz + dz}`)) conflict = true;
          }
        }
        if (!conflict) {
          for (let dx = 0; dx < sx; dx++) {
            for (let dz = 0; dz < sz; dz++) {
              occupied.add(`${c.gx + dx},${c.gz + dz}`);
            }
          }
          bays.push({ gx0: c.gx, gz0: c.gz, spanX: sx, spanZ: sz });
        }
      }
    }
  } else if (systemType === 'xl') {
    // Rectangular grid of 3x3 XL open bays (each 105x105mm)
    const xlCols = Math.max(1, Math.min(4, Math.round(config.cellsX)));
    const xlRows = Math.max(1, Math.min(4, Math.round(config.cellsZ)));
    for (let bx = 0; bx < xlCols; bx++) {
      for (let bz = 0; bz < xlRows; bz++) {
        bays.push({ gx0: bx * 3, gz0: bz * 3, spanX: 3, spanZ: 3 });
      }
    }
  } else {
    // Rectangular grid of Original 1x1 pockets (each 35x35mm)
    const nx = Math.max(1, Math.min(10, Math.round(config.cellsX)));
    const nz = Math.max(1, Math.min(10, Math.round(config.cellsZ)));
    for (let x = 0; x < nx; x++) {
      for (let z = 0; z < nz; z++) {
        bays.push({ gx0: x, gz0: z, spanX: 1, spanZ: 1 });
      }
    }
  }

  let minGx = Infinity;
  let maxGx = -Infinity;
  let minGz = Infinity;
  let maxGz = -Infinity;
  const coveredCells = new Set<string>();

  for (const b of bays) {
    if (b.gx0 < minGx) minGx = b.gx0;
    if (b.gx0 + b.spanX - 1 > maxGx) maxGx = b.gx0 + b.spanX - 1;
    if (b.gz0 < minGz) minGz = b.gz0;
    if (b.gz0 + b.spanZ - 1 > maxGz) maxGz = b.gz0 + b.spanZ - 1;
    for (let dx = 0; dx < b.spanX; dx++) {
      for (let dz = 0; dz < b.spanZ; dz++) {
        coveredCells.add(`${b.gx0 + dx},${b.gz0 + dz}`);
      }
    }
  }

  const spanX = Math.max(1, maxGx - minGx + 1);
  const spanZ = Math.max(1, maxGz - minGz + 1);
  const centerGx = (minGx + maxGx + 1) / 2;
  const centerGz = (minGz + maxGz + 1) / 2;

  for (const b of bays) {
    const x0 = (b.gx0 - centerGx) * cellPitch;
    const x1 = (b.gx0 + b.spanX - centerGx) * cellPitch;
    const z0 = (b.gz0 - centerGz) * cellPitch;
    const z1 = (b.gz0 + b.spanZ - centerGz) * cellPitch;

    parts.push(
      createBeveledPocketBayGeometry(x0, z0, x1, z1, totalH, wallMm, chamferMm, solidFloorMm)
    );
  }

  const geometry = safeMergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();

  const size = new THREE.Vector3();
  geometry.boundingBox!.getSize(size);
  const volumeCm3 = computeGeometryVolumeCm3(geometry);
  // Realistic PLA weight for open frame walls (~0.72 effective density * 1.24 g/cm3)
  const estimatedGramsPla = Number((volumeCm3 * 1.24 * 0.72).toFixed(1));

  return {
    geometry,
    widthMm: Number(size.x.toFixed(1)),
    depthMm: Number(size.z.toFixed(1)),
    heightMm: Number(size.y.toFixed(1)),
    volumeCm3: Number(volumeCm3.toFixed(2)),
    estimatedGramsPla,
    triangleCount: getTriangleCount(geometry),
    cellsX: spanX,
    cellsZ: spanZ,
    effectivePitchXMm: Number(cellPitch.toFixed(2)),
    effectivePitchZMm: Number(cellPitch.toFixed(2)),
  };
}

/**
 * Tiles and merges a real user-uploaded base grid STL geometry across either
 * a rectangular W x D grid OR an exact floor footprint.
 */
export function buildTiledTemplateBaseGeometry(
  templateGeometry: THREE.BufferGeometry,
  config: BaseGeneratorConfig,
  footprintCells?: BaseFootprintCell[]
): GeneratedBaseResult {
  const source = templateGeometry.clone();
  source.computeBoundingBox();
  const box = source.boundingBox!;
  const center = new THREE.Vector3();
  const srcSize = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(srcSize);

  // Normalize template so it is bottom-centered on (0, 0, 0)
  source.translate(-center.x, -box.min.y, -center.z);

  const overlap = Math.max(-10, Math.min(Math.min(srcSize.x, srcSize.z) * 0.45, config.wallOverlapMm ?? 0));
  const stepX = Math.max(4, srcSize.x - overlap);
  const stepZ = Math.max(4, srcSize.z - overlap);

  let cells: BaseFootprintCell[] = [];
  if (config.mode === 'footprint' && footprintCells && footprintCells.length > 0) {
    // If template is a 3x3 grid (~105mm), quantize footprint to 3x3 macro tiles!
    const macroCells = Math.max(1, Math.round(stepX / DUNGEON_BLOCKS_SPEC.cellPitchMm));
    const seen = new Set<string>();
    for (const c of footprintCells) {
      const mx = Math.floor(c.gx / macroCells);
      const mz = Math.floor(c.gz / macroCells);
      const k = `${mx},${mz}`;
      if (!seen.has(k)) {
        seen.add(k);
        cells.push({ gx: mx, gz: mz });
      }
    }
  } else {
    const nx = Math.max(1, Math.min(10, Math.round(config.cellsX)));
    const nz = Math.max(1, Math.min(10, Math.round(config.cellsZ)));
    for (let x = 0; x < nx; x++) {
      for (let z = 0; z < nz; z++) {
        cells.push({ gx: x, gz: z });
      }
    }
  }

  let minGx = Infinity;
  let maxGx = -Infinity;
  let minGz = Infinity;
  let maxGz = -Infinity;
  for (const c of cells) {
    if (c.gx < minGx) minGx = c.gx;
    if (c.gx > maxGx) maxGx = c.gx;
    if (c.gz < minGz) minGz = c.gz;
    if (c.gz > maxGz) maxGz = c.gz;
  }

  const spanX = maxGx - minGx + 1;
  const spanZ = maxGz - minGz + 1;
  const centerGx = (minGx + maxGx) / 2;
  const centerGz = (minGz + maxGz) / 2;

  const parts: THREE.BufferGeometry[] = [];
  for (const { gx, gz } of cells) {
    const clone = source.clone();
    clone.translate((gx - centerGx) * stepX, 0, (gz - centerGz) * stepZ);
    parts.push(clone);
  }
  source.dispose();

  const geometry = safeMergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();

  const size = new THREE.Vector3();
  geometry.boundingBox!.getSize(size);
  const volumeCm3 = computeGeometryVolumeCm3(geometry);
  const estimatedGramsPla = Number((volumeCm3 * 1.24 * 0.72).toFixed(1));

  return {
    geometry,
    widthMm: Number(size.x.toFixed(1)),
    depthMm: Number(size.z.toFixed(1)),
    heightMm: Number(size.y.toFixed(1)),
    volumeCm3: Number(volumeCm3.toFixed(2)),
    estimatedGramsPla,
    triangleCount: getTriangleCount(geometry),
    cellsX: spanX,
    cellsZ: spanZ,
    effectivePitchXMm: Number(stepX.toFixed(2)),
    effectivePitchZMm: Number(stepZ.toFixed(2)),
  };
}
