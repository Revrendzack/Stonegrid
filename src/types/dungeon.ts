export type BlockSource = 'drive' | 'local' | 'starter' | 'custom-base';

export type BlockCategory =
  | 'floor'
  | 'wall'
  | 'corner'
  | 'doorway'
  | 'stairs'
  | 'prop'
  | 'base'
  | 'custom';

export type ViewMode = '2d' | '3d' | 'fp';

export type ToolMode = 'paint' | 'rect' | 'line' | 'ai-room' | 'select' | 'erase' | 'eyedropper';

export type FloorVisibilityMode = 'active' | 'ghost-below' | 'stack' | 'exploded';

export type DungeonBlocksSystem = 'original' | 'xl' | 'hybrid';

export type AceSlotId = 1 | 2 | 3 | 4;

export interface AceFilamentSlot {
  slot: AceSlotId;
  name: string;
  color: string;
}

export const DEFAULT_ACE_SLOTS: AceFilamentSlot[] = [
  { slot: 1, name: 'Slot 1 · Stone Gray', color: '#78808c' },
  { slot: 2, name: 'Slot 2 · Aged Limestone', color: '#a89a84' },
  { slot: 3, name: 'Slot 3 · Moss / Timber', color: '#5d6b52' },
  { slot: 4, name: 'Slot 4 · Forge Bronze', color: '#b46a2c' },
];

export type StarterArchetype =
  | 'floor-flagstone'
  | 'wall-straight'
  | 'wall-corner'
  | 'wall-tee'
  | 'doorway-arch'
  | 'stairs-straight'
  | 'stairs-spiral'
  | 'pillar-vault'
  | 'pit-grate'
  | 'alcove-brazier'
  | 'xl-chamber-floor';

export interface BaseGeneratorConfig {
  name: string;
  sourceType?: 'parametric' | 'stl-template';
  /** Official Dungeon Blocks grid format: Original (35mm 1x1 pockets), XL (105mm 3x3 open bays), or Hybrid (auto-fit floor blocks) */
  systemType?: DungeonBlocksSystem;
  templateBlockId?: string;
  /** Millimeters to overlap adjacent tiled STL base cells so shared outer walls merge cleanly */
  wallOverlapMm?: number;
  mode: 'grid' | 'footprint';
  /** Number of 1x1 cells in X (Original) or 3x3 XL bays in X (XL mode) */
  cellsX: number;
  /** Number of 1x1 cells in Z (Original) or 3x3 XL bays in Z (XL mode) */
  cellsZ: number;
  cellSizeMm: number;
  /** Outer perimeter wall thickness at base (official Dungeon Blocks = 4.0mm) */
  wallThicknessMm: number;
  /** Solid bottom plate thickness (official Dungeon Blocks = 0mm bottomless open frame) */
  floorThicknessMm: number;
  /** Total frame height (official Dungeon Blocks = 13.754mm) */
  lipHeightMm: number;
  /** Top 45-deg pocket lead-in bevel (official Dungeon Blocks = 2.0mm) */
  chamferMm?: number;
  clearanceMm: number;
  magnetHoles: boolean;
  magnetDiameterMm: number;
  /** Official XL_Grid_3X3_Lock perimeter interlocking dovetail locks */
  interlockNotches: boolean;
  /** Open bottomless Dungeon Blocks frame (true = official open frame; false = solid bottom) */
  undersideCutouts: boolean;
}

export interface BlockDefinition {
  id: string;
  name: string;
  source: BlockSource;
  category: BlockCategory;
  /** Footprint width in 35mm grid cells (1 for Original, 3 for XL) */
  cellsX: number;
  /** Footprint depth in 35mm grid cells (1 for Original, 3 for XL) */
  cellsZ: number;
  /** Real-world bounding dimensions in mm */
  widthMm: number;
  depthMm: number;
  heightMm: number;
  /** Estimated volume in cubic centimeters */
  volumeCm3: number;
  /** Triangle count for slicer awareness */
  triangleCount: number;
  /** Color swatch for 2D blueprint & default 3D material tint */
  color: string;
  /** Default Anycubic ACE Pro 4-color filament slot (1-4) */
  defaultFilamentSlot?: AceSlotId;
  /** Number of physical copies the user already owns / has printed */
  ownedPrintedCount: number;
  /** Google Drive file ID if source === 'drive' */
  driveFileId?: string;
  driveModifiedTime?: string;
  /** Starter procedural archetype if source === 'starter' */
  starterArchetype?: StarterArchetype;
  /** Parametric config if source === 'custom-base' */
  baseConfig?: BaseGeneratorConfig;
  /** Whether the STL binary is cached on server */
  hasCachedStl?: boolean;
  createdAt: number;
}

export interface PlacedBlock {
  id: string;
  blockId: string;
  floorId: string;
  /** Grid X coordinate (integer 35mm cell) */
  gx: number;
  /** Grid Z coordinate (integer 35mm cell) */
  gz: number;
  /** Rotation in 90-degree increments: 0, 1, 2, 3 */
  rotation: 0 | 1 | 2 | 3;
  /** Optional vertical offset in mm relative to floor base */
  elevationOffsetMm?: number;
  /** Anycubic ACE Pro filament slot (1-4) for multi-color 3MF export & 3D preview */
  filamentSlot?: AceSlotId;
}

export interface DungeonFloor {
  id: string;
  name: string;
  levelIndex: number;
  heightMm: number;
}

export interface DungeonMap {
  id: string;
  name: string;
  cellSizeMm: number;
  floors: DungeonFloor[];
  placedBlocks: PlacedBlock[];
  updatedAt: number;
}

export interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  parents?: string[];
}

export interface PrintChunk {
  id: string;
  floorId: string;
  floorName: string;
  chunkIndex: number;
  minGx: number;
  maxGx: number;
  minGz: number;
  maxGz: number;
  widthMm: number;
  depthMm: number;
  blockIds: string[];
  placedBlocks: PlacedBlock[];
}
