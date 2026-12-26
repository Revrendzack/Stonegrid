import { GoogleGenAI } from '@google/genai';

export interface AiAvailableBlockSummary {
  id: string;
  name: string;
  category: string;
  cellsX: number;
  cellsZ: number;
  widthMm: number;
  depthMm: number;
  heightMm: number;
}

export interface AiAceSlotSummary {
  slot: 1 | 2 | 3 | 4;
  name: string;
  color: string;
}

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
  /** Center X in mm relative to block center (within [-cellsX*cellSizeMm/2 .. +cellsX*cellSizeMm/2]) */
  xMm: number;
  /** Bottom Y in mm above the 11.2mm floor slab surface (0 = resting right on top of the floor slab) */
  yMm: number;
  /** Center Z in mm relative to block center (-Z = North, +Z = South) */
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

let cachedAi: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Add your Gemini API key in Settings > Secrets.'
    );
  }
  if (!cachedAi) {
    cachedAi = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedAi;
}

const BLOCK_BLUEPRINT_SCHEMA = {
  type: 'object',
  properties: {
    tempId: {
      type: 'string',
      description: 'Short lowercase slug ID starting with ai- (e.g. ai-corner-wall, ai-stone-altar).',
    },
    name: {
      type: 'string',
      description: 'Short descriptive name for this Dungeon Block (e.g. Carved Corner Wall, Stone Brazier Pillar).',
    },
    category: {
      type: 'string',
      enum: ['floor', 'wall', 'corner', 'doorway', 'stairs', 'prop', 'custom'],
    },
    cellsX: { type: 'integer', description: 'Width in 35mm grid cells (1, 2, or 3).' },
    cellsZ: { type: 'integer', description: 'Depth in 35mm grid cells (1, 2, or 3).' },
    defaultFilamentSlot: { type: 'integer', description: 'ACE Pro filament slot 1, 2, 3, or 4.' },
    buildMode: {
      type: 'string',
      enum: ['kitbash', 'procedural'],
      description:
        'Use kitbash to combine existing library blocks (e.g. two walls at 0 and 90 deg for a corner) or procedural to sculpt a brand new composite 3D printable block.',
    },
    includeDungeonBasePlug: {
      type: 'boolean',
      description: 'True to include the official Dungeon Blocks drop-in tapered base stem + 35mm flagstone slab underneath.',
    },
    kitbashParts: {
      type: 'array',
      description: 'Required when buildMode is kitbash. Combines existing library block IDs.',
      items: {
        type: 'object',
        properties: {
          sourceBlockId: { type: 'string' },
          rotation: { type: 'integer', description: '0, 1, 2, or 3 (90-degree clockwise steps).' },
          offsetXMm: { type: 'number' },
          offsetYMm: { type: 'number' },
          offsetZMm: { type: 'number' },
          scaleX: { type: 'number' },
          scaleY: { type: 'number' },
          scaleZ: { type: 'number' },
        },
        required: [
          'sourceBlockId',
          'rotation',
          'offsetXMm',
          'offsetYMm',
          'offsetZMm',
          'scaleX',
          'scaleY',
          'scaleZ',
        ],
      },
    },
    proceduralParts: {
      type: 'array',
      description:
        'Required when buildMode is procedural. 4 to 18 watertight 3D CAD primitives placed on top of the floor slab (yMm=0 is the floor surface).',
      items: {
        type: 'object',
        properties: {
          shape: { type: 'string', enum: ['box', 'cylinder', 'cone', 'arch', 'stairs', 'dome'] },
          xMm: { type: 'number' },
          yMm: { type: 'number' },
          zMm: { type: 'number' },
          widthMm: { type: 'number' },
          heightMm: { type: 'number' },
          depthMm: { type: 'number' },
          rotYDeg: { type: 'number' },
          rotXDeg: { type: 'number' },
        },
        required: ['shape', 'xMm', 'yMm', 'zMm', 'widthMm', 'heightMm', 'depthMm'],
      },
    },
  },
  required: [
    'tempId',
    'name',
    'category',
    'cellsX',
    'cellsZ',
    'defaultFilamentSlot',
    'buildMode',
    'includeDungeonBasePlug',
  ],
} as const;

const ROOM_PLAN_SCHEMA = {
  type: 'object',
  properties: {
    roomTitle: { type: 'string', description: 'Evocative short title for the generated room.' },
    architectNotes: {
      type: 'string',
      description: '1-2 concise sentences describing the layout and any newly forged/kitbashed blocks.',
    },
    newBlocks: {
      type: 'array',
      description:
        '0 to 6 newly forged or kitbashed Dungeon Blocks needed to complete the room cleanly (only when allowNewBlocks is true).',
      items: BLOCK_BLUEPRINT_SCHEMA,
    },
    placements: {
      type: 'array',
      description: 'Every block placed inside the room grid box [0..widthCells-1] x [0..depthCells-1].',
      items: {
        type: 'object',
        properties: {
          blockRef: {
            type: 'string',
            description: 'Exact ID of an available block OR tempId of a block in newBlocks.',
          },
          lx: { type: 'integer', description: 'Local grid X coordinate (0 = West, widthCells-1 = East).' },
          lz: { type: 'integer', description: 'Local grid Z coordinate (0 = North, depthCells-1 = South).' },
          rotation: { type: 'integer', description: '0, 1, 2, or 3 clockwise 90-degree turns.' },
          filamentSlot: { type: 'integer', description: 'ACE Pro filament slot 1, 2, 3, or 4.' },
        },
        required: ['blockRef', 'lx', 'lz', 'rotation', 'filamentSlot'],
      },
    },
  },
  required: ['roomTitle', 'architectNotes', 'newBlocks', 'placements'],
} as const;

function sanitizeBlueprint(
  raw: AiGeneratedBlockBlueprint,
  validBlockIds: Set<string>,
  cellSizeMm: number
): AiGeneratedBlockBlueprint {
  const cellsX = Math.max(1, Math.min(3, Math.round(Number(raw.cellsX) || 1)));
  const cellsZ = Math.max(1, Math.min(3, Math.round(Number(raw.cellsZ) || 1)));
  const maxHalfX = (cellsX * cellSizeMm) / 2;
  const maxHalfZ = (cellsZ * cellSizeMm) / 2;
  const validCategories = new Set(['floor', 'wall', 'corner', 'doorway', 'stairs', 'prop', 'custom']);
  const category = validCategories.has(raw.category) ? raw.category : 'custom';
  const defaultFilamentSlot = ([1, 2, 3, 4].includes(Number(raw.defaultFilamentSlot))
    ? Number(raw.defaultFilamentSlot)
    : 1) as 1 | 2 | 3 | 4;

  const validKitbash = Array.isArray(raw.kitbashParts)
    ? raw.kitbashParts
        .filter((p) => p && typeof p.sourceBlockId === 'string' && validBlockIds.has(p.sourceBlockId))
        .slice(0, 12)
        .map((p) => ({
          sourceBlockId: p.sourceBlockId,
          rotation: ((((Math.round(Number(p.rotation) || 0) % 4) + 4) % 4) as 0 | 1 | 2 | 3),
          offsetXMm: Math.max(-maxHalfX, Math.min(maxHalfX, Number(p.offsetXMm) || 0)),
          offsetYMm: Math.max(0, Math.min(60, Number(p.offsetYMm) || 0)),
          offsetZMm: Math.max(-maxHalfZ, Math.min(maxHalfZ, Number(p.offsetZMm) || 0)),
          scaleX: Math.max(0.25, Math.min(2.5, Number(p.scaleX) || 1)),
          scaleY: Math.max(0.25, Math.min(2.5, Number(p.scaleY) || 1)),
          scaleZ: Math.max(0.25, Math.min(2.5, Number(p.scaleZ) || 1)),
        }))
    : [];

  const validShapes = new Set(['box', 'cylinder', 'cone', 'arch', 'stairs', 'dome']);
  const validProcedural = Array.isArray(raw.proceduralParts)
    ? raw.proceduralParts
        .filter((p) => p && validShapes.has(p.shape))
        .slice(0, 24)
        .map((p) => ({
          shape: p.shape,
          xMm: Math.max(-maxHalfX, Math.min(maxHalfX, Number(p.xMm) || 0)),
          yMm: Math.max(0, Math.min(55, Number(p.yMm) || 0)),
          zMm: Math.max(-maxHalfZ, Math.min(maxHalfZ, Number(p.zMm) || 0)),
          widthMm: Math.max(1.5, Math.min(cellsX * cellSizeMm, Number(p.widthMm) || 8)),
          heightMm: Math.max(1.0, Math.min(50, Number(p.heightMm) || 10)),
          depthMm: Math.max(1.5, Math.min(cellsZ * cellSizeMm, Number(p.depthMm) || 8)),
          rotYDeg: Math.max(-360, Math.min(360, Number(p.rotYDeg) || 0)),
          rotXDeg: Math.max(-90, Math.min(90, Number(p.rotXDeg) || 0)),
        }))
    : [];

  const buildMode: 'kitbash' | 'procedural' =
    raw.buildMode === 'kitbash' && validKitbash.length > 0 ? 'kitbash' : 'procedural';

  return {
    tempId: String(raw.tempId || `ai-block-${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48),
    name: String(raw.name || 'AI Dungeon Block').trim().slice(0, 72),
    category,
    cellsX,
    cellsZ,
    defaultFilamentSlot,
    buildMode,
    includeDungeonBasePlug: raw.includeDungeonBasePlug !== false,
    kitbashParts: buildMode === 'kitbash' ? validKitbash : undefined,
    proceduralParts: buildMode === 'procedural' ? validProcedural : undefined,
  };
}

export async function generateDungeonRoomWithGemini(params: {
  roomPrompt: string;
  widthCells: number;
  depthCells: number;
  cellSizeMm: number;
  allowNewBlocks: boolean;
  availableBlocks: AiAvailableBlockSummary[];
  aceSlots: AiAceSlotSummary[];
}): Promise<AiGeneratedRoomPlan> {
  const ai = getGeminiClient();

  const systemInstruction = `You are Stonegrid's master tabletop Dungeon Blocks architect and 3D CAD designer for 28-32mm D&D terrain printed on an Anycubic Kobra 3 with 4-color ACE Pro.

PHYSICAL DUNGEON BLOCKS SYSTEM RULES:
- Each 1x1 cell is exactly ${params.cellSizeMm} mm x ${params.cellSizeMm} mm (Original system). XL blocks are 3x3 (${params.cellSizeMm * 3} mm).
- Every block rests on an official 11.2 mm thick floor slab + tapered drop-in base plug (so in proceduralParts, yMm = 0 is the walkable floor surface, and standard half-height dungeon walls rise heightMm = 34 to 38 mm above yMm = 0, matching real ~49.6 mm Dungeon Blocks walls!).
- Coordinate convention inside each block (at rotation = 0):
  - X runs from -${params.cellSizeMm / 2} (West) to +${params.cellSizeMm / 2} (East).
  - Z runs from -${params.cellSizeMm / 2} (North) to +${params.cellSizeMm / 2} (South).
  - Straight wall at rotation=0 sits along the NORTH edge (zMm ≈ -${(params.cellSizeMm / 2 - 4).toFixed(1)}, widthMm = ${params.cellSizeMm}, depthMm = 8, heightMm = 36).
  - Corner wall at rotation=0 sits along the NORTH and WEST edges.
  - Doorway at rotation=0 sits along the NORTH edge with an open arch in the middle.
- Room Grid Rotation Convention (90° clockwise per step):
  - Straight wall along North edge (lz = 0): rotation = 0
  - Straight wall along East edge (lx = widthCells - 1): rotation = 1
  - Straight wall along South edge (lz = depthCells - 1): rotation = 2
  - Straight wall along West edge (lx = 0): rotation = 3
  - Corner wall: NW (0,0) -> rot 0, NE (W-1,0) -> rot 1, SE (W-1,D-1) -> rot 2, SW (0,D-1) -> rot 3.

DESIGN RULES:
1. Fill EVERY cell of the ${params.widthCells}x${params.depthCells} room cleanly with zero overlapping placements (one block per cell, respecting multi-cell spans).
2. Always enclose the room perimeter with walls/corners and include at least 1 doorway entrance (unless the prompt explicitly asks for an open plaza/courtyard/cavern).
3. Prioritize using existing blocks from availableBlocks whenever they fit!
4. When allowNewBlocks is true, creatively generate up to 6 missing blocks needed for an awesome, accurate room:
   - Prefer "kitbash" when you can cleanly combine an existing wall block (e.g. combining an existing straight wall at rot 0 + rot 1 to make a perfectly matching Corner Wall!).
   - Use "procedural" to sculpt missing floor tiles, arched doorways, stairs, pillars, altars, tables, bookshelves, prison bars, braziers, thrones, treasure chests, fountains, etc. Make every procedural block rich and sculptural using 5 to 16 composite primitives (stone bases, pillars, trim caps, arches, props) all fitting cleanly inside [-cellsX*${params.cellSizeMm / 2}, +cellsX*${params.cellSizeMm / 2}] and [-cellsZ*${params.cellSizeMm / 2}, +cellsZ*${params.cellSizeMm / 2}].
5. When allowNewBlocks is false, return an empty newBlocks array and ONLY reference block IDs from availableBlocks.
6. Assign thoughtful Anycubic ACE Pro filamentSlot (1-4) values matching the user's loaded spools (e.g. stone walls/floors on slot 1/2, wood/moss/props on slot 3, bronze/gold/brazier accents on slot 4).`;

  const userPayload = {
    roomDescription: params.roomPrompt,
    roomDimensionsCells: { widthCells: params.widthCells, depthCells: params.depthCells },
    allowNewBlocks: params.allowNewBlocks,
    aceFilamentSlots: params.aceSlots,
    availableBlocks: params.availableBlocks,
  };

  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    system_instruction: systemInstruction,
    input: `Design this Dungeon Blocks room and return the structured JSON plan:\n${JSON.stringify(userPayload, null, 2)}`,
    generation_config: {
      thinking_level: 'medium',
    },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: ROOM_PLAN_SCHEMA as unknown as Record<string, unknown>,
    },
    store: false,
  });

  const rawText = interaction.output_text?.trim();
  if (!rawText) {
    throw new Error('Gemini returned an empty response for the room layout.');
  }

  const parsed = JSON.parse(rawText) as AiGeneratedRoomPlan;
  const existingIdSet = new Set(params.availableBlocks.map((b) => b.id));

  const newBlocks = params.allowNewBlocks && Array.isArray(parsed.newBlocks)
    ? parsed.newBlocks
        .slice(0, 6)
        .map((nb) => sanitizeBlueprint(nb, existingIdSet, params.cellSizeMm))
    : [];

  const validRefs = new Set<string>([...existingIdSet, ...newBlocks.map((b) => b.tempId)]);
  const spanByRef = new Map<string, { cx: number; cz: number }>();
  for (const b of params.availableBlocks) spanByRef.set(b.id, { cx: b.cellsX, cz: b.cellsZ });
  for (const b of newBlocks) spanByRef.set(b.tempId, { cx: b.cellsX, cz: b.cellsZ });

  // Deduplicate placements and clamp cleanly to the drawn room box
  const occupied = new Set<string>();
  const cleanPlacements: AiRoomPlacementSpec[] = [];
  if (Array.isArray(parsed.placements)) {
    for (const p of parsed.placements) {
      if (!p || typeof p.blockRef !== 'string' || !validRefs.has(p.blockRef)) continue;
      const rotation = ((((Math.round(Number(p.rotation) || 0) % 4) + 4) % 4) as 0 | 1 | 2 | 3);
      const span = spanByRef.get(p.blockRef) || { cx: 1, cz: 1 };
      const effX = rotation % 2 === 0 ? span.cx : span.cz;
      const effZ = rotation % 2 === 0 ? span.cz : span.cx;
      const lx = Math.round(Number(p.lx));
      const lz = Math.round(Number(p.lz));
      if (
        !Number.isFinite(lx) ||
        !Number.isFinite(lz) ||
        lx < 0 ||
        lz < 0 ||
        lx + effX > params.widthCells ||
        lz + effZ > params.depthCells
      ) {
        continue;
      }

      let conflict = false;
      for (let dx = 0; dx < effX; dx++) {
        for (let dz = 0; dz < effZ; dz++) {
          if (occupied.has(`${lx + dx},${lz + dz}`)) conflict = true;
        }
      }
      if (conflict) continue;

      for (let dx = 0; dx < effX; dx++) {
        for (let dz = 0; dz < effZ; dz++) {
          occupied.add(`${lx + dx},${lz + dz}`);
        }
      }

      const filamentSlot = ([1, 2, 3, 4].includes(Number(p.filamentSlot))
        ? Number(p.filamentSlot)
        : 1) as 1 | 2 | 3 | 4;

      cleanPlacements.push({
        blockRef: p.blockRef,
        lx,
        lz,
        rotation,
        filamentSlot,
      });
    }
  }

  return {
    roomTitle: String(parsed.roomTitle || 'Generated Room').trim().slice(0, 80),
    architectNotes: String(parsed.architectNotes || '').trim().slice(0, 400),
    newBlocks,
    placements: cleanPlacements,
  };
}

export async function generateSingleBlockWithGemini(params: {
  prompt: string;
  cellsX: number;
  cellsZ: number;
  mode: 'auto' | 'kitbash' | 'procedural';
  cellSizeMm: number;
  availableBlocks: AiAvailableBlockSummary[];
  aceSlots: AiAceSlotSummary[];
}): Promise<AiGeneratedBlockBlueprint> {
  const ai = getGeminiClient();
  const fullW = params.cellsX * params.cellSizeMm;
  const fullD = params.cellsZ * params.cellSizeMm;

  const systemInstruction = `You are Stonegrid's 3D-printable Dungeon Blocks CAD sculptor for FDM printing on an Anycubic Kobra 3.

EXACT DIMENSIONS:
- Target footprint: ${params.cellsX}x${params.cellsZ} cells = ${fullW} mm (X) x ${fullD} mm (Z).
- X spans [-${fullW / 2}, +${fullW / 2}], Z spans [-${fullD / 2}, +${fullD / 2}].
- When includeDungeonBasePlug is true, an official 11.2 mm thick Dungeon Blocks flagstone floor + drop-in tapered base plug is built automatically underneath.
- Therefore, proceduralParts use yMm = 0 as the walkable top of the floor slab!
- Standard Dungeon Blocks half-height walls rise 34 to 38 mm above yMm = 0 (total ~48-50 mm). Tabletop props (altars, tables, chests, braziers, bookshelves, barrels, statues, thrones) should be sculpted to authentic 28-32mm miniature scale (8 to 36 mm tall above yMm = 0).
- Build mode requested: "${params.mode}".
  - If "kitbash" (or "auto" when existing blocks clearly combine into the requested block, such as combining two straight walls into a corner or corridor), use buildMode="kitbash" referencing exact sourceBlockId values from availableBlocks.
  - Otherwise use buildMode="procedural" and craft a richly detailed, composite 3D printable model using 6 to 18 overlapping watertight primitives (box, cylinder, cone, arch, stairs, dome) with real architectural layers (plinths, moldings, trim, stepped detail, props) that print cleanly without floating parts.`;

  const userPayload = {
    blockPrompt: params.prompt,
    footprintCells: { cellsX: params.cellsX, cellsZ: params.cellsZ },
    mode: params.mode,
    aceFilamentSlots: params.aceSlots,
    availableBlocks: params.availableBlocks,
  };

  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    system_instruction: systemInstruction,
    input: `Design this 3D-printable Dungeon Block and return the JSON blueprint:\n${JSON.stringify(userPayload, null, 2)}`,
    generation_config: {
      thinking_level: 'medium',
    },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: BLOCK_BLUEPRINT_SCHEMA as unknown as Record<string, unknown>,
    },
    store: false,
  });

  const rawText = interaction.output_text?.trim();
  if (!rawText) {
    throw new Error('Gemini returned an empty response for the custom block.');
  }

  const parsed = JSON.parse(rawText) as AiGeneratedBlockBlueprint;
  const existingIdSet = new Set(params.availableBlocks.map((b) => b.id));
  const sanitized = sanitizeBlueprint(parsed, existingIdSet, params.cellSizeMm);

  return {
    ...sanitized,
    cellsX: params.cellsX,
    cellsZ: params.cellsZ,
  };
}
