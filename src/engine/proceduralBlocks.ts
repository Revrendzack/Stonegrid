import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BlockDefinition, StarterArchetype } from '../types/dungeon';

/**
 * Normalizes a BufferGeometry so mergeGeometries never fails across mixed primitives
 * or imported STLs (converts to non-indexed, retains only position + normal).
 */
export function normalizeForMerge(raw: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = raw.index ? raw.toNonIndexed() : raw.clone();
  if (!g.attributes.normal) {
    g.computeVertexNormals();
  }
  const clean = new THREE.BufferGeometry();
  clean.setAttribute('position', g.attributes.position.clone());
  clean.setAttribute('normal', g.attributes.normal.clone());
  g.dispose();
  return clean;
}

export function safeMergeGeometries(geometries: THREE.BufferGeometry[]): THREE.BufferGeometry {
  if (geometries.length === 0) {
    return new THREE.BoxGeometry(1, 1, 1);
  }
  const normalized = geometries.map((g) => normalizeForMerge(g));
  const merged = mergeGeometries(normalized, false);
  normalized.forEach((g) => g.dispose());
  if (!merged) {
    throw new Error('Unable to merge geometries');
  }
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Computes closed-mesh signed volume in cm^3 assuming geometry units are millimeters.
 */
export function computeGeometryVolumeCm3(geometry: THREE.BufferGeometry): number {
  const pos = geometry.attributes.position;
  if (!pos) return 0;

  const index = geometry.index;
  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const cross = new THREE.Vector3();
  let volumeMm3 = 0;

  if (index) {
    for (let i = 0; i < index.count; i += 3) {
      v0.fromBufferAttribute(pos, index.getX(i));
      v1.fromBufferAttribute(pos, index.getX(i + 1));
      v2.fromBufferAttribute(pos, index.getX(i + 2));
      cross.crossVectors(v1, v2);
      volumeMm3 += v0.dot(cross) / 6.0;
    }
  } else {
    for (let i = 0; i < pos.count; i += 3) {
      v0.fromBufferAttribute(pos, i);
      v1.fromBufferAttribute(pos, i + 1);
      v2.fromBufferAttribute(pos, i + 2);
      cross.crossVectors(v1, v2);
      volumeMm3 += v0.dot(cross) / 6.0;
    }
  }

  return Math.max(0.2, Math.abs(volumeMm3) / 1000.0);
}

export function getTriangleCount(geometry: THREE.BufferGeometry): number {
  if (geometry.index) return Math.floor(geometry.index.count / 3);
  const pos = geometry.attributes.position;
  return pos ? Math.floor(pos.count / 3) : 0;
}

/**
 * Builds composite multi-part Dungeon Blocks geometries in true millimeter scale
 * pivoted bottom-center at (0, 0, 0).
 */
export function buildStarterGeometry(
  archetype: StarterArchetype,
  cellMm = 35.0
): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const isXl = archetype === 'xl-chamber-floor';
  const span = isXl ? 3 : 1;
  const fullW = cellMm * span; // 35.0mm Original or 105.0mm XL
  const baseH = 12.5; // Official Dungeon Blocks floor top (~12.5mm from stem bottom; seats 6.35mm inside 13.754mm grid)
  const wallH = 34.0; // Wall rise above floor (total ~46.5mm matching UD-001-NL-Wall)
  const wallT = 7.6; // Thick sculpted dungeon masonry wall (mm)
  const w = fullW;
  const half = w / 2;

  const addBox = (
    bw: number,
    bh: number,
    bd: number,
    x: number,
    y: number,
    z: number,
    rotY = 0
  ) => {
    const b = new THREE.BoxGeometry(bw, bh, bd);
    if (rotY !== 0) b.rotateY(rotY);
    b.translate(x, y, z);
    parts.push(b);
  };

  /**
   * Authentic Dungeon Blocks drop-in tapered base plug matching UD-016 & CD-168:
   * - Y=0..4.0mm: 25.85mm stem (or 95.85mm XL) fits cleanly inside 27mm / 97mm grid shaft
   * - Y=4.0..6.5mm: smooth 45-degree frustum flaring from 25.85mm -> 30.85mm to nest in base bevel
   * - Y=6.5..11.2mm: full 35.0mm / 105.0mm floor slab resting dead flush on top of the 13.754mm base rim
   */
  const addDungeonBlockBasePlug = () => {
    const stemW = fullW - 9.15; // 25.85mm for 1x1, 95.85mm for XL
    const mouthW = fullW - 4.15; // 30.85mm for 1x1, 100.85mm for XL (fits inside 31mm / 101mm base mouth)

    // 1. Lower stem (0..4.0mm)
    addBox(stemW, 4.0, stemW, 0, 2.0, 0);

    // 2. Smooth 45-degree tapered frustum (4.0..6.5mm) using a 4-sided cylinder rotated 45 deg
    const rBottom = (stemW * Math.SQRT2) / 2;
    const rTop = (mouthW * Math.SQRT2) / 2;
    const frustum = new THREE.CylinderGeometry(rTop, rBottom, 2.5, 4, 1);
    frustum.rotateY(Math.PI / 4);
    frustum.translate(0, 5.25, 0);
    parts.push(frustum);

    // 3. Full-width upper floor slab (6.5..11.2mm) resting cleanly on top of the base frame
    addBox(fullW, 4.7, fullW, 0, 8.85, 0);
  };

  const addFlagstoneFloor = (omitCenterHole = false) => {
    addDungeonBlockBasePlug();
    // Individual flagstone slabs on top (3x3 for Original, 6x6 for XL)
    const tiles = isXl ? 6 : 3;
    const tileStep = w / tiles;
    const gap = 0.75;
    for (let ix = 0; ix < tiles; ix++) {
      for (let iz = 0; iz < tiles; iz++) {
        if (omitCenterHole && ix === 1 && iz === 1) continue;
        const hJitter = ((ix * 7 + iz * 13) % 3) * 0.22;
        const tx = -half + tileStep * (ix + 0.5);
        const tz = -half + tileStep * (iz + 0.5);
        addBox(
          tileStep - gap,
          1.3 + hJitter,
          tileStep - gap,
          tx,
          11.2 + (1.3 + hJitter) / 2,
          tz
        );
      }
    }
  };

  const addBrickWall = (length: number, x: number, z: number, rotY = 0) => {
    // Core structural wall
    addBox(length, wallH, wallT - 0.8, x, baseH + wallH / 2, z, rotY);
    // Sculpted stone courses (protruding ashlar blocks for authentic 3D print relief)
    const courses = 4;
    const courseH = (wallH - 3.0) / courses;
    const cols = Math.max(2, Math.round(length / 11));
    const colW = length / cols;
    const dirX = Math.cos(rotY);
    const dirZ = -Math.sin(rotY);

    for (let c = 0; c < courses; c++) {
      const stagger = c % 2 === 0 ? 0 : colW * 0.35;
      for (let k = 0; k < cols; k++) {
        const localX = -length / 2 + colW * (k + 0.5) + (k === 0 ? 0 : stagger * 0.2);
        const clampedX = Math.max(-length / 2 + colW * 0.45, Math.min(length / 2 - colW * 0.45, localX));
        const bw = colW - 1.0;
        const bh = courseH - 0.7;
        const bt = wallT + (((c + k) % 2) * 0.55);
        const wx = x + clampedX * dirX;
        const wz = z + clampedX * dirZ;
        const wy = baseH + 1.0 + c * courseH + bh / 2;
        addBox(bw, bh, bt, wx, wy, wz, rotY);
      }
    }
    // Capstone coping stone along top edge
    addBox(length + 0.3, 2.2, wallT + 0.9, x, baseH + wallH - 0.6, z, rotY);
  };

  switch (archetype) {
    case 'floor-flagstone': {
      addFlagstoneFloor();
      break;
    }

    case 'wall-straight': {
      addFlagstoneFloor();
      addBrickWall(w, 0, -half + wallT / 2, 0);
      break;
    }

    case 'wall-corner': {
      addFlagstoneFloor();
      addBrickWall(w, 0, -half + wallT / 2, 0);
      addBrickWall(w - wallT, -half + wallT / 2, wallT / 2, Math.PI / 2);
      // Corner pilaster stone
      addBox(wallT + 1.4, wallH + 1.2, wallT + 1.4, -half + wallT / 2, baseH + (wallH + 1.2) / 2, -half + wallT / 2);
      break;
    }

    case 'wall-tee': {
      addFlagstoneFloor();
      addBrickWall(w, 0, -half + wallT / 2, 0);
      addBrickWall(w / 2, 0, 0, Math.PI / 2);
      addBox(wallT + 1.2, wallH + 1.0, wallT + 1.2, 0, baseH + (wallH + 1.0) / 2, -half + wallT / 2);
      break;
    }

    case 'doorway-arch': {
      addFlagstoneFloor();
      const openingW = w * 0.48;
      const sideW = (w - openingW) / 2;
      const wallZ = -half + wallT / 2;
      // Left and right jamb piers
      addBrickWall(sideW, -half + sideW / 2, wallZ, 0);
      addBrickWall(sideW, half - sideW / 2, wallZ, 0);
      // Doorframe stone jamb moldings
      const archSpringY = baseH + wallH * 0.56;
      addBox(2.4, wallH * 0.58, wallT + 1.6, -openingW / 2 - 0.4, baseH + wallH * 0.29, wallZ);
      addBox(2.4, wallH * 0.58, wallT + 1.6, openingW / 2 + 0.4, baseH + wallH * 0.29, wallZ);
      // Segmented Romanesque stone arch voussoirs
      const archSegs = 7;
      const radius = openingW / 2 + 1.2;
      for (let i = 0; i < archSegs; i++) {
        const angle = Math.PI - ((i + 0.5) / archSegs) * Math.PI;
        const ax = Math.cos(angle) * radius;
        const ay = archSpringY + Math.sin(angle) * (radius * 0.85);
        const voussoir = new THREE.BoxGeometry(3.8, 4.4, wallT + 2.0);
        voussoir.rotateZ(angle - Math.PI / 2);
        voussoir.translate(ax, ay, wallZ);
        parts.push(voussoir);
      }
      // Top lintel above arch
      addBox(w, 5.2, wallT + 0.8, 0, baseH + wallH - 2.2, wallZ);
      // Threshold sill step
      addBox(openingW + 2, 1.4, wallT + 2.4, 0, baseH + 0.7, wallZ);
      break;
    }

    case 'stairs-straight': {
      addDungeonBlockBasePlug();
      const steps = 6;
      const stepD = w / steps;
      const totalRise = 25.0; // Exact 1-level Dungeon Blocks step!
      for (let i = 0; i < steps; i++) {
        const h = ((i + 1) / steps) * totalRise;
        const zPos = half - stepD * (i + 0.5);
        addBox(w - 4.8, h, stepD - 0.3, 0, baseH + h / 2, zPos);
      }
      // Stepped stone side stringers / parapets
      for (let side of [-1, 1]) {
        const sx = side * (half - 1.5);
        addBox(3.0, totalRise * 0.72, w, sx, baseH + (totalRise * 0.72) / 2, 0);
        addBox(3.4, 2.2, w + 0.2, sx, baseH + totalRise * 0.72 + 1.0, 0);
      }
      break;
    }

    case 'stairs-spiral': {
      addFlagstoneFloor();
      const totalH = 36.0;
      // Central stone newel column
      const col = new THREE.CylinderGeometry(4.2, 4.6, totalH, 12);
      col.translate(0, baseH + totalH / 2, 0);
      parts.push(col);
      // Finial cap
      const cap = new THREE.CylinderGeometry(5.2, 4.4, 2.5, 12);
      cap.translate(0, baseH + totalH + 1.25, 0);
      parts.push(cap);
      // 10 radial spiral treads climbing 270 degrees
      const treads = 10;
      for (let i = 0; i < treads; i++) {
        const angle = (i / treads) * Math.PI * 1.65;
        const treadY = baseH + 2.2 + (i / treads) * (totalH - 4.0);
        const treadLen = half - 2.6;
        const tread = new THREE.BoxGeometry(treadLen, 3.0, 7.2);
        tread.translate(treadLen / 2 + 2.4, 0, 0);
        tread.rotateY(angle);
        tread.translate(0, treadY, 0);
        parts.push(tread);
      }
      break;
    }

    case 'pillar-vault': {
      addFlagstoneFloor();
      // Plinth
      addBox(14.0, 3.4, 14.0, 0, baseH + 1.7, 0);
      // Molded torus collar
      const lowerRing = new THREE.CylinderGeometry(5.8, 6.6, 2.4, 8);
      lowerRing.translate(0, baseH + 4.6, 0);
      parts.push(lowerRing);
      // Octagonal fluted column shaft
      const shaft = new THREE.CylinderGeometry(4.8, 5.2, 24.0, 8);
      shaft.translate(0, baseH + 17.8, 0);
      parts.push(shaft);
      // Upper capital & abacus
      const cap = new THREE.CylinderGeometry(7.0, 5.0, 3.4, 8);
      cap.translate(0, baseH + 31.5, 0);
      parts.push(cap);
      addBox(14.8, 2.6, 14.8, 0, baseH + 34.5, 0);
      break;
    }

    case 'pit-grate': {
      // Recessed stone rim with iron grate bars across center pit
      addFlagstoneFloor(true);
      const rimDepth = 4.0;
      const barCount = 5;
      const pitSpan = w * 0.44;
      for (let i = 0; i < barCount; i++) {
        const offset = -pitSpan / 2 + (i / (barCount - 1)) * pitSpan;
        addBox(1.3, 1.3, pitSpan + 2.4, offset, baseH - 0.6, 0);
      }
      addBox(pitSpan + 2.4, 1.2, 1.4, 0, baseH - 0.6, 0);
      // Raised stone curb around pit
      const curbOffset = pitSpan / 2 + 1.4;
      addBox(pitSpan + 4.6, rimDepth * 0.5, 2.0, 0, baseH + 0.6, -curbOffset);
      addBox(pitSpan + 4.6, rimDepth * 0.5, 2.0, 0, baseH + 0.6, curbOffset);
      addBox(2.0, rimDepth * 0.5, pitSpan + 2.0, -curbOffset, baseH + 0.6, 0);
      addBox(2.0, rimDepth * 0.5, pitSpan + 2.0, curbOffset, baseH + 0.6, 0);
      break;
    }

    case 'alcove-brazier': {
      addFlagstoneFloor();
      addBrickWall(w, 0, -half + wallT / 2, 0);
      // Central stone altar/brazier pedestal
      const ped = new THREE.CylinderGeometry(4.4, 5.8, 9.0, 8);
      ped.translate(0, baseH + 4.5, 4.0);
      parts.push(ped);
      // Brazier firebowl
      const bowl = new THREE.CylinderGeometry(6.8, 3.6, 4.2, 8);
      bowl.translate(0, baseH + 11.1, 4.0);
      parts.push(bowl);
      // Rim ring
      const rim = new THREE.TorusGeometry(6.4, 0.85, 6, 8);
      rim.rotateX(Math.PI / 2);
      rim.translate(0, baseH + 13.0, 4.0);
      parts.push(rim);
      break;
    }

    case 'xl-chamber-floor': {
      addFlagstoneFloor();
      // Carved central arcane medallion ring in the 3x3 XL chamber tile
      const ring = new THREE.TorusGeometry(24.0, 1.4, 6, 20);
      ring.rotateX(Math.PI / 2);
      ring.translate(0, baseH + 0.6, 0);
      parts.push(ring);
      // 4 subtle corner stone plinth markers
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          addBox(12.0, 2.2, 12.0, sx * (half - 10), baseH + 1.1, sz * (half - 10));
        }
      }
      break;
    }
  }

  const merged = safeMergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  merged.computeVertexNormals();
  merged.computeBoundingBox();
  return merged;
}

export function createStarterBlockCatalog(cellMm = 35.0): BlockDefinition[] {
  const specs: Array<{
    id: string;
    name: string;
    category: BlockDefinition['category'];
    archetype: StarterArchetype;
    color: string;
    cellsX?: number;
    cellsZ?: number;
    defaultFilamentSlot?: 1 | 2 | 3 | 4;
  }> = [
    {
      id: 'starter-floor-flagstone',
      name: 'Flagstone Floor (1×1)',
      category: 'floor',
      archetype: 'floor-flagstone',
      color: '#78808c',
      defaultFilamentSlot: 1,
    },
    {
      id: 'starter-xl-chamber-floor',
      name: 'XL Chamber Floor (3×3)',
      category: 'floor',
      archetype: 'xl-chamber-floor',
      color: '#a89a84',
      cellsX: 3,
      cellsZ: 3,
      defaultFilamentSlot: 2,
    },
    {
      id: 'starter-wall-straight',
      name: 'Masonry Wall (1×1)',
      category: 'wall',
      archetype: 'wall-straight',
      color: '#78808c',
      defaultFilamentSlot: 1,
    },
    {
      id: 'starter-wall-corner',
      name: 'Corner Wall (1×1)',
      category: 'corner',
      archetype: 'wall-corner',
      color: '#78808c',
      defaultFilamentSlot: 1,
    },
    {
      id: 'starter-wall-tee',
      name: 'T-Junction Wall (1×1)',
      category: 'wall',
      archetype: 'wall-tee',
      color: '#78808c',
      defaultFilamentSlot: 1,
    },
    {
      id: 'starter-doorway-arch',
      name: 'Arched Doorway (1×1)',
      category: 'doorway',
      archetype: 'doorway-arch',
      color: '#a89a84',
      defaultFilamentSlot: 2,
    },
    {
      id: 'starter-stairs-straight',
      name: 'Stone Stairs (1×1)',
      category: 'stairs',
      archetype: 'stairs-straight',
      color: '#a89a84',
      defaultFilamentSlot: 2,
    },
    {
      id: 'starter-stairs-spiral',
      name: 'Spiral Stairwell (1×1)',
      category: 'stairs',
      archetype: 'stairs-spiral',
      color: '#a89a84',
      defaultFilamentSlot: 2,
    },
    {
      id: 'starter-pillar-vault',
      name: 'Vaulted Pillar (1×1)',
      category: 'prop',
      archetype: 'pillar-vault',
      color: '#5d6b52',
      defaultFilamentSlot: 3,
    },
    {
      id: 'starter-pit-grate',
      name: 'Iron Pit Grate (1×1)',
      category: 'prop',
      archetype: 'pit-grate',
      color: '#5d6b52',
      defaultFilamentSlot: 3,
    },
    {
      id: 'starter-alcove-brazier',
      name: 'Brazier Alcove (1×1)',
      category: 'prop',
      archetype: 'alcove-brazier',
      color: '#b46a2c',
      defaultFilamentSlot: 4,
    },
  ];

  const now = Date.now();
  return specs.map((spec, idx) => {
    const geom = buildStarterGeometry(spec.archetype, cellMm);
    const box = geom.boundingBox!;
    const size = new THREE.Vector3();
    box.getSize(size);
    const vol = computeGeometryVolumeCm3(geom);
    const tris = getTriangleCount(geom);
    geom.dispose();

    return {
      id: spec.id,
      name: spec.name,
      source: 'starter',
      category: spec.category,
      cellsX: spec.cellsX ?? 1,
      cellsZ: spec.cellsZ ?? 1,
      widthMm: Number(size.x.toFixed(1)),
      depthMm: Number(size.z.toFixed(1)),
      heightMm: Number(size.y.toFixed(1)),
      volumeCm3: Number(vol.toFixed(2)),
      triangleCount: tris,
      color: spec.color,
      defaultFilamentSlot: spec.defaultFilamentSlot ?? 1,
      ownedPrintedCount: 0,
      starterArchetype: spec.archetype,
      createdAt: now - idx * 1000,
    };
  });
}

/**
 * Procedural 2D Canvas stone/resin micro-grain texture for high-craft PBR rendering.
 */
export function createStoneTextures(maxAnisotropy: number): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const size = 256;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d')!;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;

  cCtx.fillStyle = '#9ca3af';
  cCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#c8c8c8';
  rCtx.fillRect(0, 0, size, size);

  // Deterministic pseudo-random mineral speckle + FDM micro-grain
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < 4200; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 0.6 + rand() * 2.4;
    const shade = Math.floor(128 + (rand() - 0.5) * 48);
    cCtx.fillStyle = `rgba(${shade}, ${shade + 2}, ${shade + 5}, 0.22)`;
    cCtx.fillRect(x, y, r, r);

    const rough = Math.floor(175 + (rand() - 0.5) * 65);
    rCtx.fillStyle = `rgba(${rough}, ${rough}, ${rough}, 0.35)`;
    rCtx.fillRect(x, y, r * 1.4, r * 1.4);
  }

  const map = new THREE.CanvasTexture(colorCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = maxAnisotropy;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.anisotropy = maxAnisotropy;

  return { map, roughnessMap };
}
