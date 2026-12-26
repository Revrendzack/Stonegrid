import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export function isValidSafeId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID_REGEX.test(value);
}

const rawDataDir = process.env.DATA_DIR || './data';
export const DATA_DIR = path.resolve(process.cwd(), rawDataDir);
export const STL_ROOT_DIR = path.resolve(DATA_DIR, 'stls');
export const DB_PATH = path.resolve(DATA_DIR, 'stonegrid.db');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(STL_ROOT_DIR, { recursive: true });

export const db = new Database(DB_PATH);

// Enable WAL mode and foreign keys for reliable Docker/Unraid persistence
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS blocks (
    id TEXT NOT NULL,
    owner_uid TEXT NOT NULL,
    name TEXT NOT NULL,
    source TEXT NOT NULL,
    category TEXT NOT NULL,
    cells_x INTEGER NOT NULL DEFAULT 1,
    cells_z INTEGER NOT NULL DEFAULT 1,
    width_mm REAL NOT NULL DEFAULT 35.0,
    depth_mm REAL NOT NULL DEFAULT 35.0,
    height_mm REAL NOT NULL DEFAULT 35.0,
    volume_cm3 REAL NOT NULL DEFAULT 10,
    triangle_count INTEGER NOT NULL DEFAULT 0,
    color TEXT NOT NULL DEFAULT '#64748b',
    owned_printed_count INTEGER NOT NULL DEFAULT 0,
    drive_file_id TEXT,
    drive_modified_time TEXT,
    starter_archetype TEXT,
    base_config_json TEXT,
    has_stl_file INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (owner_uid, id)
  );

  CREATE INDEX IF NOT EXISTS idx_blocks_owner ON blocks(owner_uid);
  CREATE INDEX IF NOT EXISTS idx_blocks_drive ON blocks(owner_uid, drive_file_id);

  CREATE TABLE IF NOT EXISTS maps (
    id TEXT NOT NULL,
    owner_uid TEXT NOT NULL,
    name TEXT NOT NULL,
    cell_size_mm REAL NOT NULL DEFAULT 35.0,
    floors_json TEXT NOT NULL,
    placed_blocks_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (owner_uid, id)
  );

  CREATE INDEX IF NOT EXISTS idx_maps_owner ON maps(owner_uid, updated_at DESC);

  CREATE TABLE IF NOT EXISTS base_presets (
    id TEXT NOT NULL,
    owner_uid TEXT NOT NULL,
    name TEXT NOT NULL,
    config_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (owner_uid, id)
  );

  CREATE INDEX IF NOT EXISTS idx_base_presets_owner ON base_presets(owner_uid, created_at DESC);
`);

export const LOCAL_WORKSPACE_UID = 'local-workspace';

/**
 * In default single-tenant self-hosted mode (REQUIRE_AUTH !== 'true'),
 * consolidate any single prior signed-in user's SQLite rows & STL files into
 * LOCAL_WORKSPACE_UID when local-workspace is empty so nothing is lost when
 * Google Drive sign-in becomes optional.
 */
if (process.env.REQUIRE_AUTH !== 'true') {
  try {
    const localBlockCount = (
      db.prepare('SELECT COUNT(*) as c FROM blocks WHERE owner_uid = ?').get(LOCAL_WORKSPACE_UID) as {
        c: number;
      }
    ).c;
    const localMapCount = (
      db.prepare('SELECT COUNT(*) as c FROM maps WHERE owner_uid = ?').get(LOCAL_WORKSPACE_UID) as {
        c: number;
      }
    ).c;

    if (localBlockCount === 0 && localMapCount === 0) {
      const priorOwners = db
        .prepare(
          `SELECT DISTINCT owner_uid FROM (
            SELECT owner_uid FROM blocks
            UNION
            SELECT owner_uid FROM maps
            UNION
            SELECT owner_uid FROM base_presets
          ) WHERE owner_uid != ?`
        )
        .all(LOCAL_WORKSPACE_UID) as Array<{ owner_uid: string }>;

      if (priorOwners.length === 1 && isValidSafeId(priorOwners[0].owner_uid)) {
        const priorUid = priorOwners[0].owner_uid;
        const migrateTx = db.transaction(() => {
          db.prepare('UPDATE blocks SET owner_uid = ? WHERE owner_uid = ?').run(
            LOCAL_WORKSPACE_UID,
            priorUid
          );
          db.prepare('UPDATE maps SET owner_uid = ? WHERE owner_uid = ?').run(
            LOCAL_WORKSPACE_UID,
            priorUid
          );
          db.prepare('UPDATE base_presets SET owner_uid = ? WHERE owner_uid = ?').run(
            LOCAL_WORKSPACE_UID,
            priorUid
          );
        });
        migrateTx();

        const oldStlDir = path.resolve(STL_ROOT_DIR, priorUid);
        const newStlDir = path.resolve(STL_ROOT_DIR, LOCAL_WORKSPACE_UID);
        if (
          oldStlDir.startsWith(STL_ROOT_DIR + path.sep) &&
          newStlDir.startsWith(STL_ROOT_DIR + path.sep) &&
          fs.existsSync(oldStlDir)
        ) {
          fs.mkdirSync(newStlDir, { recursive: true });
          for (const entry of fs.readdirSync(oldStlDir)) {
            if (!entry.endsWith('.stl')) continue;
            const src = path.resolve(oldStlDir, entry);
            const dst = path.resolve(newStlDir, entry);
            if (
              src.startsWith(oldStlDir + path.sep) &&
              dst.startsWith(newStlDir + path.sep) &&
              !fs.existsSync(dst)
            ) {
              fs.renameSync(src, dst);
            }
          }
        }
      }
    }
  } catch (err) {
    console.warn('Local workspace consolidation skipped:', err);
  }
}

/**
 * Upgrade legacy pre-measurement 38.1mm maps and parametric custom bases to exact 35.0mm
 * Dungeon Blocks cell pitch so 35.0mm Dungeon Blocks touch edge-to-edge with zero gap.
 */
try {
  const allMaps = db
    .prepare('SELECT owner_uid, id, cell_size_mm, floors_json FROM maps')
    .all() as Array<{ owner_uid: string; id: string; cell_size_mm: number; floors_json: string }>;

  for (const m of allMaps) {
    const needsPitchFix = Math.abs(m.cell_size_mm - 38.1) < 0.05;
    let nextFloorsJson = m.floors_json;
    let floorsChanged = false;
    try {
      const parsed = JSON.parse(m.floors_json);
      if (Array.isArray(parsed)) {
        const updated = parsed.map((fl: { heightMm?: number }) => {
          if (
            typeof fl.heightMm === 'number' &&
            (Math.abs(fl.heightMm - 25.075) < 0.05 || Math.abs(fl.heightMm - 42) < 0.05)
          ) {
            floorsChanged = true;
            return { ...fl, heightMm: 65.0 };
          }
          return fl;
        });
        nextFloorsJson = JSON.stringify(updated);
      }
    } catch {
      // keep existing floors_json
    }
    if (needsPitchFix || floorsChanged) {
      db.prepare('UPDATE maps SET cell_size_mm = ?, floors_json = ? WHERE owner_uid = ? AND id = ?').run(
        needsPitchFix ? 35.0 : m.cell_size_mm,
        nextFloorsJson,
        m.owner_uid,
        m.id
      );
    }
  }

  const legacyBases = db
    .prepare("SELECT owner_uid, id, cells_x, cells_z, base_config_json FROM blocks WHERE source = 'custom-base' AND base_config_json IS NOT NULL")
    .all() as Array<{
      owner_uid: string;
      id: string;
      cells_x: number;
      cells_z: number;
      base_config_json: string;
    }>;

  for (const b of legacyBases) {
    try {
      const cfg = JSON.parse(b.base_config_json);
      if (cfg && cfg.sourceType !== 'stl-template' && Math.abs((cfg.cellSizeMm || 0) - 38.1) < 0.05) {
        cfg.cellSizeMm = 35.0;
        cfg.interlockNotches = false;
        cfg.magnetHoles = false;
        const wMm = Number((b.cells_x * 35.0).toFixed(1));
        const dMm = Number((b.cells_z * 35.0).toFixed(1));
        db.prepare(
          'UPDATE blocks SET width_mm = ?, depth_mm = ?, base_config_json = ? WHERE owner_uid = ? AND id = ?'
        ).run(wMm, dMm, JSON.stringify(cfg), b.owner_uid, b.id);
      }
    } catch {
      // ignore invalid JSON
    }
  }
} catch (err) {
  console.warn('Dungeon Blocks 35.0mm pitch migration skipped:', err);
}

export interface BlockRow {
  id: string;
  owner_uid: string;
  name: string;
  source: string;
  category: string;
  cells_x: number;
  cells_z: number;
  width_mm: number;
  depth_mm: number;
  height_mm: number;
  volume_cm3: number;
  triangle_count: number;
  color: string;
  owned_printed_count: number;
  drive_file_id: string | null;
  drive_modified_time: string | null;
  starter_archetype: string | null;
  base_config_json: string | null;
  has_stl_file: number;
  created_at: number;
}

export interface MapRow {
  id: string;
  owner_uid: string;
  name: string;
  cell_size_mm: number;
  floors_json: string;
  placed_blocks_json: string;
  updated_at: number;
}

export interface BasePresetRow {
  id: string;
  owner_uid: string;
  name: string;
  config_json: string;
  created_at: number;
}

/**
 * Safely resolves an STL file path inside STL_ROOT_DIR/<ownerUid>/<blockId>.stl
 * preventing any path traversal outside STL_ROOT_DIR.
 */
export function resolveUserStlPath(ownerUid: string, blockId: string): string {
  if (!isValidSafeId(ownerUid) || !isValidSafeId(blockId)) {
    throw new Error('Invalid identifier');
  }
  const userDir = path.resolve(STL_ROOT_DIR, ownerUid);
  if (!userDir.startsWith(STL_ROOT_DIR + path.sep)) {
    throw new Error('Invalid storage path');
  }
  fs.mkdirSync(userDir, { recursive: true });
  const filePath = path.resolve(userDir, `${blockId}.stl`);
  if (!filePath.startsWith(userDir + path.sep)) {
    throw new Error('Invalid storage path');
  }
  return filePath;
}

export function rowToBlockDto(row: BlockRow) {
  return {
    id: row.id,
    name: row.name,
    source: row.source,
    category: row.category,
    cellsX: row.cells_x,
    cellsZ: row.cells_z,
    widthMm: row.width_mm,
    depthMm: row.depth_mm,
    heightMm: row.height_mm,
    volumeCm3: row.volume_cm3,
    triangleCount: row.triangle_count,
    color: row.color,
    ownedPrintedCount: row.owned_printed_count,
    driveFileId: row.drive_file_id ?? undefined,
    driveModifiedTime: row.drive_modified_time ?? undefined,
    starterArchetype: row.starter_archetype ?? undefined,
    baseConfig: row.base_config_json ? JSON.parse(row.base_config_json) : undefined,
    hasCachedStl: row.has_stl_file === 1,
    createdAt: row.created_at,
  };
}

export function rowToMapDto(row: MapRow) {
  return {
    id: row.id,
    name: row.name,
    cellSizeMm: row.cell_size_mm,
    floors: JSON.parse(row.floors_json),
    placedBlocks: JSON.parse(row.placed_blocks_json),
    updatedAt: row.updated_at,
  };
}
