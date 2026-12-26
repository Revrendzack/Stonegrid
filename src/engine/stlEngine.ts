import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js';
import type {
  AceFilamentSlot,
  AceSlotId,
  BaseGeneratorConfig,
  BlockCategory,
  BlockDefinition,
  DungeonFloor,
  PlacedBlock,
  PrintChunk,
} from '../types/dungeon';
import { DEFAULT_ACE_SLOTS } from '../types/dungeon';
import {
  computeGeometryVolumeCm3,
  getTriangleCount,
  safeMergeGeometries,
} from './proceduralBlocks';
import {
  buildCustomBaseGeometry,
  buildTiledTemplateBaseGeometry,
  computeBlockSeatYOnBase,
  DUNGEON_BLOCKS_SPEC,
  type BaseFootprintCell,
} from './baseGenerator';

const stlLoader = new STLLoader();
const stlExporter = new STLExporter();

export interface ParsedStlMetrics {
  geometry: THREE.BufferGeometry;
  widthMm: number;
  depthMm: number;
  heightMm: number;
  cellsX: number;
  cellsZ: number;
  volumeCm3: number;
  triangleCount: number;
}

/**
 * Parses an STL ArrayBuffer (binary or ASCII), converts Z-up slicer coordinates
 * to Three.js Y-up, centers bottom-center on (0, 0, 0), and calculates real-world mm metrics
 * snapped cleanly to the official 35.0mm Dungeon Blocks grid (1x1 = 35mm, XL 3x3 = 105mm).
 */
export function parseStlArrayBuffer(
  buffer: ArrayBuffer,
  gridCellSizeMm: number = DUNGEON_BLOCKS_SPEC.cellPitchMm,
  convertZUpToYUp = true
): ParsedStlMetrics {
  const geometry = stlLoader.parse(buffer);

  if (convertZUpToYUp) {
    // Standard 3D print STLs are Z-up; rotate -90 deg around X to bring Z-up to Three.js +Y-up
    geometry.rotateX(-Math.PI / 2);
  }

  geometry.computeBoundingBox();
  const box = geometry.boundingBox!;
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);

  // If STL appears to be exported in meters (tiny dimensions < 1.5), auto-scale to mm
  if (Math.max(size.x, size.y, size.z) < 1.5 && Math.max(size.x, size.y, size.z) > 0.001) {
    geometry.scale(1000, 1000, 1000);
    geometry.computeBoundingBox();
    geometry.boundingBox!.getCenter(center);
    geometry.boundingBox!.getSize(size);
  }

  // Center X and Z around origin, rest bottom flush on Y = 0
  geometry.translate(-center.x, -geometry.boundingBox!.min.y, -center.z);
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  const finalSize = new THREE.Vector3();
  geometry.boundingBox!.getSize(finalSize);

  const cellsX = Math.max(1, Math.min(12, Math.round(finalSize.x / gridCellSizeMm)));
  const cellsZ = Math.max(1, Math.min(12, Math.round(finalSize.z / gridCellSizeMm)));

  return {
    geometry,
    widthMm: Number(finalSize.x.toFixed(1)),
    depthMm: Number(finalSize.z.toFixed(1)),
    heightMm: Number(finalSize.y.toFixed(1)),
    cellsX,
    cellsZ,
    volumeCm3: Number(computeGeometryVolumeCm3(geometry).toFixed(2)),
    triangleCount: getTriangleCount(geometry),
  };
}

/**
 * Infers a helpful dungeon block category from an STL filename.
 */
export function inferCategoryFromFilename(filename: string): BlockCategory {
  const lower = filename.toLowerCase();
  if (/base|grid|tray|frame|holder|adaptor|adapter|border/.test(lower)) return 'base';
  if (/stair|step|ladder|slope/.test(lower)) return 'stairs';
  if (/door|arch|gate|portcullis|entry|entrance/.test(lower)) return 'doorway';
  if (/corner|bend|turn|angle/.test(lower)) return 'corner';
  if (/wall|corridor|passage|hall|ruins/.test(lower)) return 'wall';
  if (/floor|tile|ground|cobble|flagstone|grass|snow|water|dirt|ice/.test(lower)) return 'floor';
  if (/pillar|column|trap|pit|altar|autel|brazier|chest|table|prop|statue|torch|fountain|bed|well|cage/.test(lower)) {
    return 'prop';
  }
  return 'custom';
}

export function pickCategoryColor(category: BlockCategory): string {
  switch (category) {
    case 'floor':
      return '#78808c';
    case 'wall':
      return '#5c6675';
    case 'corner':
      return '#525b68';
    case 'doorway':
      return '#a89a84';
    case 'stairs':
      return '#9a8c76';
    case 'prop':
      return '#5d6b52';
    case 'base':
      return '#3f4756';
    default:
      return '#7c8594';
  }
}

export interface CombineExportOptions {
  filename: string;
  cellSizeMm: number;
  floors: DungeonFloor[];
  fuseCustomBase?: boolean;
  baseConfig?: BaseGeneratorConfig;
  templateBaseGeometry?: THREE.BufferGeometry;
  scaleMultiplier?: number;
  /** Anycubic ACE Pro 4-color filament slot definitions (used for 3MF multi-color export) */
  aceSlots?: AceFilamentSlot[];
  /** Filament slot (1-4) assigned to the fused base tray when exporting 3MF */
  baseFilamentSlot?: AceSlotId;
}

interface PositionedPart {
  geometry: THREE.BufferGeometry;
  slot: AceSlotId;
}

function buildPositionedAssembly(
  placedBlocks: PlacedBlock[],
  blockMap: Map<string, BlockDefinition>,
  geometryMap: Map<string, THREE.BufferGeometry>,
  options: CombineExportOptions
): PositionedPart[] {
  const floorHeightOffsets = new Map<string, number>();
  const sortedFloors = [...options.floors].sort((a, b) => a.levelIndex - b.levelIndex);
  let cumulativeY = 0;
  for (const fl of sortedFloors) {
    floorHeightOffsets.set(fl.id, cumulativeY);
    cumulativeY += fl.heightMm;
  }

  const parts: PositionedPart[] = [];
  const footprintBays: BaseFootprintCell[] = [];
  // Track cells already covered by a manually placed base block (floorId:gx,gz -> top height mm)
  const placedBaseTopByCell = new Map<string, number>();

  let minGx = Infinity;
  let maxGx = -Infinity;
  let minGz = Infinity;
  let maxGz = -Infinity;

  for (const pb of placedBlocks) {
    const def = blockMap.get(pb.blockId);
    if (!def) continue;
    const effX = pb.rotation % 2 === 0 ? def.cellsX : def.cellsZ;
    const effZ = pb.rotation % 2 === 0 ? def.cellsZ : def.cellsX;
    if (pb.gx < minGx) minGx = pb.gx;
    if (pb.gx + effX - 1 > maxGx) maxGx = pb.gx + effX - 1;
    if (pb.gz < minGz) minGz = pb.gz;
    if (pb.gz + effZ - 1 > maxGz) maxGz = pb.gz + effZ - 1;

    if (def.category === 'base') {
      const baseH = def.heightMm > 0 ? def.heightMm : DUNGEON_BLOCKS_SPEC.gridHeightMm;
      for (let dx = 0; dx < effX; dx++) {
        for (let dz = 0; dz < effZ; dz++) {
          const key = `${pb.floorId}:${pb.gx + dx},${pb.gz + dz}`;
          placedBaseTopByCell.set(key, Math.max(placedBaseTopByCell.get(key) ?? 0, baseH));
        }
      }
    } else {
      footprintBays.push({ gx: pb.gx, gz: pb.gz, spanX: effX, spanZ: effZ });
    }
  }

  const centerGx = Number.isFinite(minGx) ? (minGx + maxGx + 1) / 2 : 0;
  const centerGz = Number.isFinite(minGz) ? (minGz + maxGz + 1) / 2 : 0;
  const minFloorY = placedBlocks.reduce((acc, pb) => {
    const y = floorHeightOffsets.get(pb.floorId) ?? 0;
    return Math.min(acc, y);
  }, Infinity);
  const baseFloorOffset = Number.isFinite(minFloorY) ? minFloorY : 0;

  let fusedBaseTopMm = 0;
  let stepX = options.cellSizeMm;
  let stepZ = options.cellSizeMm;

  if (options.fuseCustomBase && options.baseConfig && footprintBays.length > 0) {
    const fusedConfig: BaseGeneratorConfig = {
      ...options.baseConfig,
      mode: 'footprint',
      systemType: options.baseConfig.systemType ?? 'hybrid',
      cellSizeMm: options.cellSizeMm,
      interlockNotches: false,
      magnetHoles: false,
    };
    const baseRes = options.templateBaseGeometry
      ? buildTiledTemplateBaseGeometry(options.templateBaseGeometry, fusedConfig, footprintBays)
      : buildCustomBaseGeometry(fusedConfig, footprintBays);
    parts.push({
      geometry: baseRes.geometry,
      slot: options.baseFilamentSlot ?? 1,
    });
    if (!options.templateBaseGeometry) {
      stepX = baseRes.effectivePitchXMm;
      stepZ = baseRes.effectivePitchZMm;
    }
    // Sit blocks cleanly on top of the generated base frame with zero clipping
    fusedBaseTopMm = baseRes.heightMm > 0 ? baseRes.heightMm : DUNGEON_BLOCKS_SPEC.gridHeightMm;
  }

  for (const pb of placedBlocks) {
    const def = blockMap.get(pb.blockId);
    const baseGeom = geometryMap.get(pb.blockId);
    if (!def || !baseGeom) continue;

    const clone = baseGeom.clone();
    clone.rotateY(-pb.rotation * (Math.PI / 2));

    const effX = pb.rotation % 2 === 0 ? def.cellsX : def.cellsZ;
    const effZ = pb.rotation % 2 === 0 ? def.cellsZ : def.cellsX;
    const worldX = (pb.gx + effX / 2 - centerGx) * stepX;
    const worldZ = (pb.gz + effZ / 2 - centerGz) * stepZ;

    // Seat non-base blocks into/flush on top of any placed base or fused base (zero clipping, zero floating)
    let supportLiftMm = 0;
    if (def.category !== 'base') {
      let placedBaseH = 0;
      for (let dx = 0; dx < effX; dx++) {
        for (let dz = 0; dz < effZ; dz++) {
          const h = placedBaseTopByCell.get(`${pb.floorId}:${pb.gx + dx},${pb.gz + dz}`) ?? 0;
          if (h > placedBaseH) placedBaseH = h;
        }
      }
      const targetBaseH = Math.max(placedBaseH, fusedBaseTopMm);
      if (targetBaseH > 0) {
        supportLiftMm = computeBlockSeatYOnBase(
          baseGeom,
          def.cellsX,
          def.cellsZ,
          options.cellSizeMm,
          targetBaseH
        );
      }
    }

    const worldY =
      (floorHeightOffsets.get(pb.floorId) ?? 0) -
      baseFloorOffset +
      (pb.elevationOffsetMm ?? 0) +
      supportLiftMm;

    clone.translate(worldX, worldY, worldZ);
    parts.push({
      geometry: clone,
      slot: pb.filamentSlot ?? def.defaultFilamentSlot ?? 1,
    });
  }

  return parts;
}

/**
 * Combines an arbitrary set of placed blocks (across one or multiple floors)
 * into a single merged, Z-up, millimeter-accurate binary STL file and downloads it.
 */
export function exportCombinedBlocksToStl(
  placedBlocks: PlacedBlock[],
  blockMap: Map<string, BlockDefinition>,
  geometryMap: Map<string, THREE.BufferGeometry>,
  options: CombineExportOptions
): { triangleCount: number; volumeCm3: number; byteLength: number } {
  const parts = buildPositionedAssembly(placedBlocks, blockMap, geometryMap, options);
  if (parts.length === 0) {
    throw new Error('No printable geometry available for the selected blocks.');
  }

  const merged = safeMergeGeometries(parts.map((p) => p.geometry));
  parts.forEach((p) => p.geometry.dispose());

  if (options.scaleMultiplier && options.scaleMultiplier !== 1) {
    merged.scale(options.scaleMultiplier, options.scaleMultiplier, options.scaleMultiplier);
  }

  const volumeCm3 = Number(computeGeometryVolumeCm3(merged).toFixed(2));
  const triangleCount = getTriangleCount(merged);

  // Convert Three.js Y-up back to standard 3D-print Z-up (+90 deg around X)
  merged.rotateX(Math.PI / 2);
  merged.computeBoundingBox();
  if (merged.boundingBox) {
    const center = new THREE.Vector3();
    merged.boundingBox.getCenter(center);
    merged.translate(-center.x, -center.y, -merged.boundingBox.min.z);
  }

  const exportMesh = new THREE.Mesh(merged);
  const stlData = stlExporter.parse(exportMesh, { binary: true }) as DataView;
  const bytes = new Uint8Array(stlData.buffer, stlData.byteOffset, stlData.byteLength);
  triggerBinaryDownload(
    bytes,
    options.filename.endsWith('.stl') ? options.filename : `${options.filename}.stl`
  );

  merged.dispose();
  return {
    triangleCount,
    volumeCm3,
    byteLength: bytes.byteLength,
  };
}

// -----------------------------------------------------------------------------
// ZERO-DEPENDENCY STORE ZIP + 4-COLOR ANYCUBIC ACE PRO .3MF EXPORTER
// -----------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildStoreZip(files: Array<{ path: string; data: Uint8Array }>): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.path);
    const data = file.data;
    const crc = crc32(data);

    // Local file header (30 bytes + name)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0, true); // flags
    lv.setUint16(8, 0, true); // method 0 = STORE
    lv.setUint16(10, 0, true); // time
    lv.setUint16(12, 0, true); // date
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, data);

    // Central directory header (46 bytes + name)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);
    centralParts.push(centralHeader);

    offset += localHeader.length + data.length;
  }

  const centralSize = centralParts.reduce((a, b) => a + b.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLen = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let cursor = 0;
  for (const p of localParts) {
    out.set(p, cursor);
    cursor += p.length;
  }
  for (const p of centralParts) {
    out.set(p, cursor);
    cursor += p.length;
  }
  out.set(eocd, cursor);
  return out;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Exports placed blocks (with optional fused Dungeon Blocks base) into a multi-color
 * .3mf archive with up to 4 Anycubic ACE Pro filament color objects, ready for
 * Anycubic Slicer Next / OrcaSlicer / PrusaSlicer.
 */
export function exportCombinedBlocksTo3mf(
  placedBlocks: PlacedBlock[],
  blockMap: Map<string, BlockDefinition>,
  geometryMap: Map<string, THREE.BufferGeometry>,
  options: CombineExportOptions
): { triangleCount: number; volumeCm3: number; byteLength: number; colorCount: number } {
  const parts = buildPositionedAssembly(placedBlocks, blockMap, geometryMap, options);
  if (parts.length === 0) {
    throw new Error('No printable geometry available for the selected blocks.');
  }

  const slots = options.aceSlots && options.aceSlots.length === 4 ? options.aceSlots : DEFAULT_ACE_SLOTS;
  const scale = options.scaleMultiplier && options.scaleMultiplier !== 1 ? options.scaleMultiplier : 1;

  // Group geometries by ACE Pro filament slot (1..4)
  const grouped = new Map<AceSlotId, THREE.BufferGeometry[]>();
  for (const p of parts) {
    const list = grouped.get(p.slot) || [];
    list.push(p.geometry);
    grouped.set(p.slot, list);
  }

  // Merge each color slot & convert to Z-up
  const slotMeshes: Array<{ slot: AceSlotId; geom: THREE.BufferGeometry }> = [];
  const overallBox = new THREE.Box3();
  let totalTris = 0;
  let totalVol = 0;

  for (const [slot, geoms] of grouped.entries()) {
    const merged = safeMergeGeometries(geoms);
    geoms.forEach((g) => g.dispose());
    if (scale !== 1) merged.scale(scale, scale, scale);
    totalVol += computeGeometryVolumeCm3(merged);
    totalTris += getTriangleCount(merged);

    merged.rotateX(Math.PI / 2);
    merged.computeBoundingBox();
    if (merged.boundingBox) overallBox.union(merged.boundingBox);
    slotMeshes.push({ slot, geom: merged });
  }

  // Center entire multi-color assembly on Anycubic Kobra 3 bed (125, 125) with Z-min flush at Z=0
  const center = new THREE.Vector3();
  overallBox.getCenter(center);
  const shiftX = DUNGEON_BLOCKS_SPEC.kobra3BedXMm / 2 - center.x;
  const shiftY = DUNGEON_BLOCKS_SPEC.kobra3BedZMm / 2 - center.y;
  const shiftZ = -overallBox.min.z;

  const xmlChunks: string[] = [];
  xmlChunks.push('<?xml version="1.0" encoding="UTF-8"?>');
  xmlChunks.push(
    '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
  );
  xmlChunks.push('  <metadata name="Application">Stonegrid Dungeon Blocks Forge (Anycubic Kobra 3 ACE Pro)</metadata>');
  xmlChunks.push('  <resources>');
  xmlChunks.push('    <basematerials id="1">');
  for (const s of slots) {
    const hex = s.color.startsWith('#') ? s.color.toUpperCase() : `#${s.color.toUpperCase()}`;
    xmlChunks.push(`      <base name="${escapeXml(s.name)}" displaycolor="${hex}" />`);
  }
  xmlChunks.push('    </basematerials>');

  const objectIds: number[] = [];
  let nextObjId = 2;

  for (const { slot, geom } of slotMeshes) {
    geom.translate(shiftX, shiftY, shiftZ);
    const pos = geom.attributes.position;
    const objId = nextObjId++;
    objectIds.push(objId);
    const pindex = slot - 1;
    const slotInfo = slots.find((s) => s.slot === slot);

    xmlChunks.push(
      `    <object id="${objId}" name="${escapeXml(slotInfo?.name || `ACE Slot ${slot}`)}" type="model" pid="1" pindex="${pindex}">`
    );
    xmlChunks.push('      <mesh>');
    xmlChunks.push('        <vertices>');

    // Deduplicate vertices per slot object for compact 3MF size
    const vertIndexMap = new Map<string, number>();
    const triIndices: number[] = [];
    let vCount = 0;

    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i).toFixed(3);
      const vy = pos.getY(i).toFixed(3);
      const vz = pos.getZ(i).toFixed(3);
      const key = `${vx},${vy},${vz}`;
      let idx = vertIndexMap.get(key);
      if (idx === undefined) {
        idx = vCount++;
        vertIndexMap.set(key, idx);
        xmlChunks.push(`          <vertex x="${vx}" y="${vy}" z="${vz}" />`);
      }
      triIndices.push(idx);
    }

    xmlChunks.push('        </vertices>');
    xmlChunks.push('        <triangles>');
    for (let t = 0; t + 2 < triIndices.length; t += 3) {
      xmlChunks.push(
        `          <triangle v1="${triIndices[t]}" v2="${triIndices[t + 1]}" v3="${triIndices[t + 2]}" pid="1" p1="${pindex}" />`
      );
    }
    xmlChunks.push('        </triangles>');
    xmlChunks.push('      </mesh>');
    xmlChunks.push('    </object>');
    geom.dispose();
  }

  // Group all color parts into one composite assembly object so Anycubic Slicer Next keeps them locked together
  const assemblyId = nextObjId;
  xmlChunks.push(`    <object id="${assemblyId}" name="Dungeon_Blocks_Assembly" type="model">`);
  xmlChunks.push('      <components>');
  for (const cid of objectIds) {
    xmlChunks.push(`        <component objectid="${cid}" />`);
  }
  xmlChunks.push('      </components>');
  xmlChunks.push('    </object>');
  xmlChunks.push('  </resources>');
  xmlChunks.push('  <build>');
  xmlChunks.push(`    <item objectid="${assemblyId}" />`);
  xmlChunks.push('  </build>');
  xmlChunks.push('</model>');

  const encoder = new TextEncoder();
  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml" />
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml" />
</Types>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />
</Relationships>`;

  const zipBytes = buildStoreZip([
    { path: '[Content_Types].xml', data: encoder.encode(contentTypesXml) },
    { path: '_rels/.rels', data: encoder.encode(relsXml) },
    { path: '3D/3dmodel.model', data: encoder.encode(xmlChunks.join('\n')) },
  ]);

  const cleanName = options.filename.replace(/\.(stl|3mf)$/i, '') + '.3mf';
  triggerBinaryDownload(zipBytes, cleanName);

  return {
    triangleCount: totalTris,
    volumeCm3: Number(totalVol.toFixed(2)),
    byteLength: zipBytes.byteLength,
    colorCount: slotMeshes.length,
  };
}

/**
 * Serializes a BufferGeometry into a Z-up binary STL ArrayBuffer (e.g. for SQLite vault persistence).
 */
export function geometryToStlArrayBuffer(geometry: THREE.BufferGeometry): ArrayBuffer {
  const clone = geometry.clone();
  clone.rotateX(Math.PI / 2);
  clone.computeBoundingBox();
  if (clone.boundingBox) {
    const center = new THREE.Vector3();
    clone.boundingBox.getCenter(center);
    clone.translate(-center.x, -center.y, -clone.boundingBox.min.z);
  }

  const mesh = new THREE.Mesh(clone);
  const stlData = stlExporter.parse(mesh, { binary: true }) as DataView;
  const copy = new Uint8Array(stlData.byteLength);
  copy.set(new Uint8Array(stlData.buffer, stlData.byteOffset, stlData.byteLength));
  clone.dispose();
  return copy.buffer;
}

/**
 * Exports a single standalone BufferGeometry (e.g., custom base or single block) as Z-up binary STL.
 */
export function exportGeometryToStl(geometry: THREE.BufferGeometry, filename: string): number {
  const buffer = geometryToStlArrayBuffer(geometry);
  const bytes = new Uint8Array(buffer);
  triggerBinaryDownload(bytes, filename.endsWith('.stl') ? filename : `${filename}.stl`);
  return bytes.byteLength;
}

export function triggerBinaryDownload(bytes: Uint8Array, filename: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Partitions placed blocks on each floor into rectangular build-plate-sized chunks
 * (defaulting to Anycubic Kobra 3 250x250mm bed) so large dungeons can be combined cleanly.
 */
export function computePrintBedChunks(
  placedBlocks: PlacedBlock[],
  floors: DungeonFloor[],
  cellSizeMm: number,
  bedWidthMm: number,
  bedDepthMm: number,
  blockMap?: Map<string, BlockDefinition>
): PrintChunk[] {
  const maxCellsX = Math.max(1, Math.floor((bedWidthMm - 4) / cellSizeMm));
  const maxCellsZ = Math.max(1, Math.floor((bedDepthMm - 4) / cellSizeMm));
  const floorMap = new Map(floors.map((f) => [f.id, f]));

  const byFloor = new Map<string, PlacedBlock[]>();
  for (const pb of placedBlocks) {
    const list = byFloor.get(pb.floorId) || [];
    list.push(pb);
    byFloor.set(pb.floorId, list);
  }

  const chunks: PrintChunk[] = [];
  for (const [floorId, blocks] of byFloor.entries()) {
    if (blocks.length === 0) continue;
    const floor = floorMap.get(floorId);
    const floorName = floor?.name || 'Floor';

    let minGx = Infinity;
    let minGz = Infinity;
    for (const b of blocks) {
      if (b.gx < minGx) minGx = b.gx;
      if (b.gz < minGz) minGz = b.gz;
    }

    const bucketMap = new Map<string, PlacedBlock[]>();
    for (const b of blocks) {
      const cx = Math.floor((b.gx - minGx) / maxCellsX);
      const cz = Math.floor((b.gz - minGz) / maxCellsZ);
      const key = `${cx}_${cz}`;
      const list = bucketMap.get(key) || [];
      list.push(b);
      bucketMap.set(key, list);
    }

    let idx = 1;
    for (const [bucketKey, list] of bucketMap.entries()) {
      let bMinX = Infinity;
      let bMaxX = -Infinity;
      let bMinZ = Infinity;
      let bMaxZ = -Infinity;
      for (const item of list) {
        const def = blockMap?.get(item.blockId);
        const effX = def ? (item.rotation % 2 === 0 ? def.cellsX : def.cellsZ) : 1;
        const effZ = def ? (item.rotation % 2 === 0 ? def.cellsZ : def.cellsX) : 1;
        if (item.gx < bMinX) bMinX = item.gx;
        if (item.gx + effX - 1 > bMaxX) bMaxX = item.gx + effX - 1;
        if (item.gz < bMinZ) bMinZ = item.gz;
        if (item.gz + effZ - 1 > bMaxZ) bMaxZ = item.gz + effZ - 1;
      }
      chunks.push({
        id: `${floorId}-${bucketKey}`,
        floorId,
        floorName,
        chunkIndex: idx++,
        minGx: bMinX,
        maxGx: bMaxX,
        minGz: bMinZ,
        maxGz: bMaxZ,
        widthMm: Number(((bMaxX - bMinX + 1) * cellSizeMm).toFixed(1)),
        depthMm: Number(((bMaxZ - bMinZ + 1) * cellSizeMm).toFixed(1)),
        blockIds: list.map((b) => b.id),
        placedBlocks: list,
      });
    }
  }

  return chunks;
}
