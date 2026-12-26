import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import {
  DATA_DIR,
  DB_PATH,
  db,
  isValidSafeId,
  resolveUserStlPath,
  rowToBlockDto,
  rowToMapDto,
  type BasePresetRow,
  type BlockRow,
  type MapRow,
} from './server/db.ts';
import { requireAuth, type AuthenticatedRequest } from './server/authMiddleware.ts';
import {
  generateDungeonRoomWithGemini,
  generateSingleBlockWithGemini,
  type AiAceSlotSummary,
  type AiAvailableBlockSummary,
} from './server/geminiService.ts';

function readCliArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return undefined;
}

const PORT = Number(readCliArg('--port') || process.env.PORT) || 3000;
const HOST = readCliArg('--host') || '0.0.0.0';
const IS_PROD = process.env.NODE_ENV === 'production';

const VALID_SOURCES = new Set(['drive', 'local', 'starter', 'custom-base']);
const VALID_CATEGORIES = new Set([
  'floor',
  'wall',
  'corner',
  'doorway',
  'stairs',
  'prop',
  'base',
  'custom',
]);

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '15mb' }));

  // Health check for Docker / Unraid
  app.get('/api/health', (_req, res) => {
    try {
      db.prepare('SELECT 1').get();
      res.json({ ok: true, database: 'sqlite', dataDir: path.basename(DATA_DIR) });
    } catch {
      res.status(500).json({ ok: false });
    }
  });

  // ---------------------------------------------------------------------------
  // BLOCKS & PRINTED INVENTORY ROUTES
  // ---------------------------------------------------------------------------
  app.get('/api/blocks', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const rows = db
      .prepare('SELECT * FROM blocks WHERE owner_uid = ? ORDER BY created_at DESC')
      .all(uid) as BlockRow[];
    res.json({ blocks: rows.map(rowToBlockDto) });
  });

  app.put('/api/blocks/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const { id } = req.params;
    if (!isValidSafeId(id)) {
      res.status(400).json({ error: 'Invalid block ID' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 160) : '';
    const source = typeof body.source === 'string' && VALID_SOURCES.has(body.source) ? body.source : '';
    const category =
      typeof body.category === 'string' && VALID_CATEGORIES.has(body.category)
        ? body.category
        : 'custom';

    if (!name || !source) {
      res.status(400).json({ error: 'Valid name and source are required' });
      return;
    }

    const cellsX = Math.max(1, Math.min(24, Math.round(Number(body.cellsX) || 1)));
    const cellsZ = Math.max(1, Math.min(24, Math.round(Number(body.cellsZ) || 1)));
    const widthMm = Math.max(1, Math.min(2000, Number(body.widthMm) || 38.1));
    const depthMm = Math.max(1, Math.min(2000, Number(body.depthMm) || 38.1));
    const heightMm = Math.max(1, Math.min(2000, Number(body.heightMm) || 38.1));
    const volumeCm3 = Math.max(0, Math.min(50000, Number(body.volumeCm3) || 0));
    const triangleCount = Math.max(0, Math.min(5000000, Math.round(Number(body.triangleCount) || 0)));
    const color =
      typeof body.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(body.color)
        ? body.color
        : '#737a87';
    const ownedPrintedCount = Math.max(
      0,
      Math.min(100000, Math.round(Number(body.ownedPrintedCount) || 0))
    );
    const driveFileId =
      typeof body.driveFileId === 'string' ? body.driveFileId.slice(0, 256) : null;
    const driveModifiedTime =
      typeof body.driveModifiedTime === 'string' ? body.driveModifiedTime.slice(0, 64) : null;
    const starterArchetype =
      typeof body.starterArchetype === 'string' ? body.starterArchetype.slice(0, 64) : null;
    const baseConfigJson =
      body.baseConfig && typeof body.baseConfig === 'object'
        ? JSON.stringify(body.baseConfig)
        : null;
    const hasStlFile = body.hasCachedStl ? 1 : 0;
    const createdAt = Number(body.createdAt) || Date.now();

    db.prepare(
      `INSERT INTO blocks (
        id, owner_uid, name, source, category, cells_x, cells_z,
        width_mm, depth_mm, height_mm, volume_cm3, triangle_count, color,
        owned_printed_count, drive_file_id, drive_modified_time,
        starter_archetype, base_config_json, has_stl_file, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(owner_uid, id) DO UPDATE SET
        name = excluded.name,
        category = excluded.category,
        cells_x = excluded.cells_x,
        cells_z = excluded.cells_z,
        width_mm = excluded.width_mm,
        depth_mm = excluded.depth_mm,
        height_mm = excluded.height_mm,
        volume_cm3 = excluded.volume_cm3,
        triangle_count = excluded.triangle_count,
        color = excluded.color,
        owned_printed_count = excluded.owned_printed_count,
        drive_file_id = COALESCE(excluded.drive_file_id, blocks.drive_file_id),
        drive_modified_time = COALESCE(excluded.drive_modified_time, blocks.drive_modified_time),
        base_config_json = COALESCE(excluded.base_config_json, blocks.base_config_json),
        has_stl_file = MAX(blocks.has_stl_file, excluded.has_stl_file)`
    ).run(
      id,
      uid,
      name,
      source,
      category,
      cellsX,
      cellsZ,
      widthMm,
      depthMm,
      heightMm,
      volumeCm3,
      triangleCount,
      color,
      ownedPrintedCount,
      driveFileId,
      driveModifiedTime,
      starterArchetype,
      baseConfigJson,
      hasStlFile,
      createdAt
    );

    const saved = db
      .prepare('SELECT * FROM blocks WHERE owner_uid = ? AND id = ?')
      .get(uid, id) as BlockRow;
    res.json({ block: rowToBlockDto(saved) });
  });

  app.patch('/api/blocks/:id/inventory', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const { id } = req.params;
    if (!isValidSafeId(id)) {
      res.status(400).json({ error: 'Invalid block ID' });
      return;
    }

    const count = Math.max(0, Math.min(100000, Math.round(Number(req.body?.ownedPrintedCount))));
    if (Number.isNaN(count)) {
      res.status(400).json({ error: 'ownedPrintedCount must be a non-negative integer' });
      return;
    }

    const result = db
      .prepare('UPDATE blocks SET owned_printed_count = ? WHERE owner_uid = ? AND id = ?')
      .run(count, uid, id);
    if (result.changes === 0) {
      res.status(404).json({ error: 'Block not found' });
      return;
    }
    res.json({ id, ownedPrintedCount: count });
  });

  app.delete('/api/blocks/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const { id } = req.params;
    if (!isValidSafeId(id)) {
      res.status(400).json({ error: 'Invalid block ID' });
      return;
    }

    db.prepare('DELETE FROM blocks WHERE owner_uid = ? AND id = ?').run(uid, id);
    try {
      const stlPath = resolveUserStlPath(uid, id);
      if (fs.existsSync(stlPath)) {
        fs.unlinkSync(stlPath);
      }
    } catch {
      // Ignore cleanup errors
    }
    res.json({ deleted: true, id });
  });

  // Upload binary STL into persistent Docker/Unraid volume
  app.put(
    '/api/blocks/:id/stl',
    requireAuth,
    express.raw({ type: 'application/octet-stream', limit: '50mb' }),
    (req: AuthenticatedRequest, res) => {
      const uid = req.user!.uid;
      const { id } = req.params;
      if (!isValidSafeId(id)) {
        res.status(400).json({ error: 'Invalid block ID' });
        return;
      }

      const buf = req.body;
      if (!Buffer.isBuffer(buf) || buf.length < 84) {
        res.status(400).json({ error: 'Invalid STL binary payload' });
        return;
      }

      try {
        const stlPath = resolveUserStlPath(uid, id);
        fs.writeFileSync(stlPath, buf);
        db.prepare('UPDATE blocks SET has_stl_file = 1 WHERE owner_uid = ? AND id = ?').run(
          uid,
          id
        );
        res.json({ stored: true, bytes: buf.length });
      } catch (err) {
        console.error('Failed to store STL file:', err);
        res.status(500).json({ error: 'Failed to store STL file' });
      }
    }
  );

  // Download cached binary STL from persistent Docker/Unraid volume
  app.get('/api/blocks/:id/stl', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const { id } = req.params;
    if (!isValidSafeId(id)) {
      res.status(400).json({ error: 'Invalid block ID' });
      return;
    }

    try {
      const stlPath = resolveUserStlPath(uid, id);
      if (!fs.existsSync(stlPath)) {
        res.status(404).json({ error: 'STL file not found' });
        return;
      }
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.sendFile(stlPath);
    } catch {
      res.status(400).json({ error: 'Invalid STL path' });
    }
  });

  // ---------------------------------------------------------------------------
  // MULTI-FLOOR DUNGEON MAPS ROUTES
  // ---------------------------------------------------------------------------
  app.get('/api/maps', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const rows = db
      .prepare('SELECT * FROM maps WHERE owner_uid = ? ORDER BY updated_at DESC')
      .all(uid) as MapRow[];
    res.json({ maps: rows.map(rowToMapDto) });
  });

  app.put('/api/maps/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const { id } = req.params;
    if (!isValidSafeId(id)) {
      res.status(400).json({ error: 'Invalid map ID' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 140) : 'Untitled Dungeon';
    const cellSizeMm = Math.max(10, Math.min(200, Number(body.cellSizeMm) || 38.1));
    const floors = Array.isArray(body.floors) ? body.floors.slice(0, 32) : [];
    const placedBlocks = Array.isArray(body.placedBlocks) ? body.placedBlocks.slice(0, 20000) : [];
    const updatedAt = Date.now();

    db.prepare(
      `INSERT INTO maps (id, owner_uid, name, cell_size_mm, floors_json, placed_blocks_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(owner_uid, id) DO UPDATE SET
         name = excluded.name,
         cell_size_mm = excluded.cell_size_mm,
         floors_json = excluded.floors_json,
         placed_blocks_json = excluded.placed_blocks_json,
         updated_at = excluded.updated_at`
    ).run(id, uid, name, cellSizeMm, JSON.stringify(floors), JSON.stringify(placedBlocks), updatedAt);

    res.json({
      map: {
        id,
        name,
        cellSizeMm,
        floors,
        placedBlocks,
        updatedAt,
      },
    });
  });

  app.delete('/api/maps/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const { id } = req.params;
    if (!isValidSafeId(id)) {
      res.status(400).json({ error: 'Invalid map ID' });
      return;
    }
    db.prepare('DELETE FROM maps WHERE owner_uid = ? AND id = ?').run(uid, id);
    res.json({ deleted: true, id });
  });

  // ---------------------------------------------------------------------------
  // CUSTOM BASE PRESETS ROUTES
  // ---------------------------------------------------------------------------
  app.get('/api/base-presets', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const rows = db
      .prepare('SELECT * FROM base_presets WHERE owner_uid = ? ORDER BY created_at DESC')
      .all(uid) as BasePresetRow[];
    res.json({
      presets: rows.map((r) => ({
        id: r.id,
        name: r.name,
        config: JSON.parse(r.config_json),
        createdAt: r.created_at,
      })),
    });
  });

  app.put('/api/base-presets/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const { id } = req.params;
    if (!isValidSafeId(id)) {
      res.status(400).json({ error: 'Invalid preset ID' });
      return;
    }

    const name =
      typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 120) : 'Custom Base';
    const config = req.body?.config;
    if (!config || typeof config !== 'object') {
      res.status(400).json({ error: 'Preset config is required' });
      return;
    }
    const createdAt = Date.now();
    db.prepare(
      `INSERT INTO base_presets (id, owner_uid, name, config_json, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(owner_uid, id) DO UPDATE SET
         name = excluded.name,
         config_json = excluded.config_json`
    ).run(id, uid, name, JSON.stringify(config), createdAt);

    res.json({ preset: { id, name, config, createdAt } });
  });

  app.delete('/api/base-presets/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const { id } = req.params;
    if (!isValidSafeId(id)) {
      res.status(400).json({ error: 'Invalid preset ID' });
      return;
    }
    db.prepare('DELETE FROM base_presets WHERE owner_uid = ? AND id = ?').run(uid, id);
    res.json({ deleted: true, id });
  });

  // ---------------------------------------------------------------------------
  // SHARED GOOGLE DRIVE FOLDER PROXY (No OAuth required for shared STL folders)
  // Strict Drive ID validation + fixed Google hosts prevent SSRF.
  // ---------------------------------------------------------------------------
  const DRIVE_ID_REGEX = /^[a-zA-Z0-9_-]{10,80}$/;

  app.get('/api/drive-public/folder/:folderId', requireAuth, async (req, res) => {
    const { folderId } = req.params;
    if (!DRIVE_ID_REGEX.test(folderId)) {
      res.status(400).json({ error: 'Invalid Google Drive folder ID' });
      return;
    }

    try {
      const targetUrl = `https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folderId)}#list`;
      const upstream = await fetch(targetUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
      });
      if (!upstream.ok) {
        res.status(upstream.status).json({ error: 'Could not read shared Google Drive folder' });
        return;
      }

      const html = await upstream.text();
      const items: Array<{ id: string; name: string; mimeType: string }> = [];
      const regex =
        /<div class="flip-entry" id="entry-([^"]+)"[\s\S]*?<a href="([^"]+)"[\s\S]*?<div class="flip-entry-title">([^<]+)<\/div>/g;
      let m: RegExpExecArray | null;
      while ((m = regex.exec(html)) !== null) {
        const entryId = m[1];
        const href = m[2];
        const rawTitle = m[3]
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&#39;/g, "'")
          .replace(/&quot;/g, '"');
        const isFolder = href.includes('/folders/');
        if (isFolder || rawTitle.toLowerCase().endsWith('.stl')) {
          items.push({
            id: entryId,
            name: rawTitle,
            mimeType: isFolder ? 'application/vnd.google-apps.folder' : 'application/octet-stream',
          });
        }
      }

      res.json({ items });
    } catch (err) {
      console.error('Shared Drive folder list error:', err);
      res.status(502).json({ error: 'Failed to connect to shared Google Drive folder' });
    }
  });

  app.get('/api/drive-public/file/:fileId', requireAuth, async (req, res) => {
    const { fileId } = req.params;
    if (!DRIVE_ID_REGEX.test(fileId)) {
      res.status(400).json({ error: 'Invalid Google Drive file ID' });
      return;
    }

    try {
      const targetUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`;
      const upstream = await fetch(targetUrl, { redirect: 'follow' });
      if (!upstream.ok) {
        res.status(upstream.status).json({ error: 'Failed to download shared STL file' });
        return;
      }

      const contentType = upstream.headers.get('content-type') || '';
      if (contentType.includes('text/html')) {
        res.status(403).json({
          error: 'Google Drive file is not publicly shared. Set folder access to Anyone with the link.',
        });
        return;
      }

      const arrayBuf = await upstream.arrayBuffer();
      if (arrayBuf.byteLength > 85 * 1024 * 1024) {
        res.status(413).json({ error: 'STL file exceeds 85MB limit' });
        return;
      }

      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(Buffer.from(arrayBuf));
    } catch (err) {
      console.error('Shared Drive file download error:', err);
      res.status(502).json({ error: 'Failed to download file from Google Drive' });
    }
  });

  // ---------------------------------------------------------------------------
  // SERVER-SIDE GEMINI AI ROOM ARCHITECT & BLOCK FORGE ROUTES
  // ---------------------------------------------------------------------------
  const sanitizeAvailableBlocks = (raw: unknown): AiAvailableBlockSummary[] => {
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === 'object'))
      .slice(0, 200)
      .map((b) => ({
        id: String(b.id || '').slice(0, 128),
        name: String(b.name || 'Block').slice(0, 120),
        category: String(b.category || 'custom').slice(0, 32),
        cellsX: Math.max(1, Math.min(6, Math.round(Number(b.cellsX) || 1))),
        cellsZ: Math.max(1, Math.min(6, Math.round(Number(b.cellsZ) || 1))),
        widthMm: Math.max(10, Math.min(300, Number(b.widthMm) || 35)),
        depthMm: Math.max(10, Math.min(300, Number(b.depthMm) || 35)),
        heightMm: Math.max(4, Math.min(200, Number(b.heightMm) || 35)),
      }))
      .filter((b) => b.id.length > 0 && b.category !== 'base');
  };

  const sanitizeAceSlots = (raw: unknown): AiAceSlotSummary[] => {
    if (!Array.isArray(raw) || raw.length === 0) {
      return [
        { slot: 1, name: 'Slot 1 · Stone Gray', color: '#78808c' },
        { slot: 2, name: 'Slot 2 · Aged Limestone', color: '#a89a84' },
        { slot: 3, name: 'Slot 3 · Moss / Timber', color: '#5d6b52' },
        { slot: 4, name: 'Slot 4 · Forge Bronze', color: '#b46a2c' },
      ];
    }
    return raw
      .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
      .slice(0, 4)
      .map((s, idx) => ({
        slot: ([1, 2, 3, 4].includes(Number(s.slot)) ? Number(s.slot) : idx + 1) as 1 | 2 | 3 | 4,
        name: String(s.name || `Slot ${idx + 1}`).slice(0, 64),
        color: String(s.color || '#78808c').slice(0, 16),
      }));
  };

  app.post('/api/ai/generate-room', requireAuth, async (req, res) => {
    const roomPrompt =
      typeof req.body?.roomPrompt === 'string' ? req.body.roomPrompt.trim().slice(0, 800) : '';
    if (!roomPrompt) {
      res.status(400).json({ error: 'Please describe what this room should be.' });
      return;
    }

    const widthCells = Math.max(1, Math.min(16, Math.round(Number(req.body?.widthCells) || 3)));
    const depthCells = Math.max(1, Math.min(16, Math.round(Number(req.body?.depthCells) || 3)));
    const cellSizeMm = Math.max(15, Math.min(100, Number(req.body?.cellSizeMm) || 35.0));
    const allowNewBlocks = req.body?.allowNewBlocks !== false;
    const availableBlocks = sanitizeAvailableBlocks(req.body?.availableBlocks);
    const aceSlots = sanitizeAceSlots(req.body?.aceSlots);

    if (!allowNewBlocks && availableBlocks.length === 0) {
      res.status(400).json({
        error:
          'No dungeon blocks in library yet. Enable "Generate missing blocks with Gemini" or import STLs from Google Drive first.',
      });
      return;
    }

    try {
      const plan = await generateDungeonRoomWithGemini({
        roomPrompt,
        widthCells,
        depthCells,
        cellSizeMm,
        allowNewBlocks,
        availableBlocks,
        aceSlots,
      });
      res.json({ plan });
    } catch (err) {
      console.error('Gemini room generation error:', err);
      const message = err instanceof Error ? err.message : 'Gemini room generation failed';
      const status = message.includes('GEMINI_API_KEY') ? 503 : 502;
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/ai/generate-block', requireAuth, async (req, res) => {
    const prompt =
      typeof req.body?.prompt === 'string' ? req.body.prompt.trim().slice(0, 800) : '';
    if (!prompt) {
      res.status(400).json({ error: 'Please describe the block you want Gemini to create.' });
      return;
    }

    const cellsX = Math.max(1, Math.min(3, Math.round(Number(req.body?.cellsX) || 1)));
    const cellsZ = Math.max(1, Math.min(3, Math.round(Number(req.body?.cellsZ) || 1)));
    const rawMode = req.body?.mode;
    const mode: 'auto' | 'kitbash' | 'procedural' =
      rawMode === 'kitbash' || rawMode === 'procedural' ? rawMode : 'auto';
    const cellSizeMm = Math.max(15, Math.min(100, Number(req.body?.cellSizeMm) || 35.0));
    const availableBlocks = sanitizeAvailableBlocks(req.body?.availableBlocks);
    const aceSlots = sanitizeAceSlots(req.body?.aceSlots);

    try {
      const blueprint = await generateSingleBlockWithGemini({
        prompt,
        cellsX,
        cellsZ,
        mode,
        cellSizeMm,
        availableBlocks,
        aceSlots,
      });
      res.json({ blueprint });
    } catch (err) {
      console.error('Gemini block forge error:', err);
      const message = err instanceof Error ? err.message : 'Gemini block generation failed';
      const status = message.includes('GEMINI_API_KEY') ? 503 : 502;
      res.status(status).json({ error: message });
    }
  });

  // ---------------------------------------------------------------------------
  // VITE DEV MIDDLEWARE OR PRODUCTION STATIC ASSETS
  // ---------------------------------------------------------------------------
  const httpServer = http.createServer(app);
  let viteServer: { close: () => Promise<void> } | null = null;

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    viteServer = vite;
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, HOST, () => {
    console.log(`Stonegrid server listening on http://${HOST}:${PORT} (SQLite: ${DB_PATH})`);
  });

  const shutdown = () => {
    httpServer.close(() => {
      Promise.resolve(viteServer?.close())
        .catch(() => {})
        .finally(() => {
          try {
            db.close();
          } catch {
            // Ignore close errors
          }
          process.exit(0);
        });
    });
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('Failed to start Stonegrid server:', err);
  process.exit(1);
});
