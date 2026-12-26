import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import type { User } from 'firebase/auth';
import {
  Box,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Combine,
  Compass,
  Eraser,
  FolderPlus,
  Grid2x2,
  Layers,
  Minus,
  MousePointer2,
  Paintbrush,
  Pipette,
  Plus,
  Redo2,
  RotateCw,
  Search,
  Settings,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  Upload,
} from 'lucide-react';
import type {
  AceFilamentSlot,
  AceSlotId,
  BaseGeneratorConfig,
  BlockDefinition,
  BlockSource,
  DungeonFloor,
  DungeonMap,
  FloorVisibilityMode,
  PlacedBlock,
  ToolMode,
  ViewMode,
} from './types/dungeon';
import { DEFAULT_ACE_SLOTS } from './types/dungeon';
import {
  clearDriveAccessToken,
  googleSignIn,
  initAuth,
  logout,
} from './services/auth';
import {
  deleteBlockRecord,
  deleteMapRecord,
  downloadCachedBlockStl,
  fetchAllBlocks,
  fetchAllMaps,
  saveBlockRecord,
  saveMapRecord,
  updateBlockPrintedCount,
  uploadBlockStlBinary,
} from './services/apiClient';
import {
  computeGeometryVolumeCm3,
  getTriangleCount,
} from './engine/proceduralBlocks';
import {
  buildCustomBaseGeometry,
  DEFAULT_BASE_CONFIG,
  DUNGEON_BLOCKS_SPEC,
  type BaseFootprintCell,
} from './engine/baseGenerator';
import {
  geometryToStlArrayBuffer,
  inferCategoryFromFilename,
  parseStlArrayBuffer,
  pickCategoryColor,
} from './engine/stlEngine';
import { getTopDownBlockThumbnailUrl } from './engine/topDownSpriteRenderer';
import {
  buildAiBlockGeometry,
  type AiGeneratedBlockBlueprint,
  type AiGeneratedRoomPlan,
} from './engine/aiBlockForge';
import { Viewport2D } from './components/Viewport2D';
import { Viewport3D } from './components/Viewport3D';
import {
  DEFAULT_SHARED_DUNGEON_BLOCKS_FOLDER_ID,
  DriveBrowserModal,
} from './components/DriveBrowserModal';
import { BaseStudioModal } from './components/BaseStudioModal';
import { InventoryModal } from './components/InventoryModal';
import { ExportModal, type ExportTab } from './components/ExportModal';
import { MapsModal } from './components/MapsModal';
import { SettingsModal } from './components/SettingsModal';
import {
  AiRoomModal,
  type AiModalTab,
  type AiRoomBoxBounds,
} from './components/AiRoomModal';

function makeSafeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 9);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

function createInitialMap(): DungeonMap {
  const f1Id = 'floor-1';
  return {
    id: makeSafeId('map'),
    name: 'Dungeon Map 1',
    cellSizeMm: DUNGEON_BLOCKS_SPEC.cellPitchMm,
    floors: [
      {
        id: f1Id,
        name: 'Floor 1 · Ground',
        levelIndex: 0,
        heightMm: DUNGEON_BLOCKS_SPEC.defaultFloorHeightMm,
      },
    ],
    placedBlocks: [],
    updatedAt: Date.now(),
  };
}

function loadSavedAceSlots(): AceFilamentSlot[] {
  try {
    const raw = window.localStorage.getItem('stonegrid_ace_slots');
    if (!raw) return DEFAULT_ACE_SLOTS;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length === 4) {
      return parsed;
    }
  } catch {
    // ignore invalid localStorage
  }
  return DEFAULT_ACE_SLOTS;
}

function loadSavedSharedFolderId(): string {
  try {
    const raw = window.localStorage.getItem('stonegrid_shared_drive_folder');
    if (raw && /^[a-zA-Z0-9_-]{10,80}$/.test(raw)) return raw;
  } catch {
    // ignore
  }
  return DEFAULT_SHARED_DUNGEON_BLOCKS_FOLDER_ID;
}

export default function App() {
  // Optional Google Drive OAuth state (configurable in Settings)
  const [user, setUser] = useState<User | null>(null);
  const [driveToken, setDriveToken] = useState<string | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [sharedFolderId, setSharedFolderId] = useState<string>(loadSavedSharedFolderId);

  // Anycubic Kobra 3 + ACE Pro 4-Color Spools
  const [aceSlots, setAceSlots] = useState<AceFilamentSlot[]>(loadSavedAceSlots);
  const [activeFilamentSlot, setActiveFilamentSlot] = useState<AceSlotId>(1);

  // Studio Core Data (persisted in SQLite)
  const [blocks, setBlocks] = useState<BlockDefinition[]>([]);
  const [maps, setMaps] = useState<DungeonMap[]>(() => [createInitialMap()]);
  const [activeMapId, setActiveMapId] = useState<string>('');
  const [activeFloorId, setActiveFloorId] = useState<string>('floor-1');
  const [isHydratingDb, setIsHydratingDb] = useState(false);
  const [saveToast, setSaveToast] = useState<string | null>(null);

  // Geometry Cache (Three.js BufferGeometries keyed by blockId)
  const geometryMapRef = useRef<Map<string, THREE.BufferGeometry>>(new Map());
  const [geometryVersion, setGeometryVersion] = useState(0);

  // Interactive Editor State
  const [viewMode, setViewMode] = useState<ViewMode>('3d');
  const [toolMode, setToolMode] = useState<ToolMode>('paint');
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);
  const [activeRotation, setActiveRotation] = useState<0 | 1 | 2 | 3>(0);
  const [floorVisibility, setFloorVisibility] = useState<FloorVisibilityMode>('stack');
  const [explodedFactor, setExplodedFactor] = useState<number>(0.85);
  const [selectedBlockIds, setSelectedBlockIds] = useState<Set<string>>(new Set());
  const [confirmRemoveFloorId, setConfirmRemoveFloorId] = useState<string | null>(null);

  // Undo / Redo Stacks
  const [undoStack, setUndoStack] = useState<PlacedBlock[][]>([]);
  const [redoStack, setRedoStack] = useState<PlacedBlock[][]>([]);

  // UI Panels & Modals
  const [paletteOpen, setPaletteOpen] = useState(true);
  const [dockOpen, setDockOpen] = useState(true);
  const [sourceFilter, setSourceFilter] = useState<'all' | BlockSource>('all');
  const [catalogSearch, setCatalogSearch] = useState('');
  const [driveModalOpen, setDriveModalOpen] = useState(false);
  const [baseModalOpen, setBaseModalOpen] = useState(false);
  const [inventoryModalOpen, setInventoryModalOpen] = useState(false);
  const [exportModalState, setExportModalState] = useState<{ open: boolean; tab: ExportTab }>({
    open: false,
    tab: 'chunks',
  });
  const [mapsModalOpen, setMapsModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [aiModalState, setAiModalState] = useState<{
    open: boolean;
    tab: AiModalTab;
    roomBox: AiRoomBoxBounds | null;
  }>({ open: false, tab: 'room', roomBox: null });
  const [activeBaseConfig, setActiveBaseConfig] = useState<BaseGeneratorConfig>({
    ...DEFAULT_BASE_CONFIG,
  });

  const quickUploadRef = useRef<HTMLInputElement>(null);

  const handleChangeSharedFolderId = useCallback((nextId: string) => {
    setSharedFolderId(nextId);
    try {
      window.localStorage.setItem('stonegrid_shared_drive_folder', nextId);
    } catch {
      // ignore
    }
  }, []);

  const handleChangeAceSlot = useCallback(
    (slot: AceSlotId, updates: Partial<Pick<AceFilamentSlot, 'name' | 'color'>>) => {
      setAceSlots((prev) => {
        const next = prev.map((s) => (s.slot === slot ? { ...s, ...updates } : s));
        try {
          window.localStorage.setItem('stonegrid_ace_slots', JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
    },
    []
  );

  const activeMap = useMemo(
    () => maps.find((m) => m.id === activeMapId) || maps[0],
    [maps, activeMapId]
  );

  const blockMap = useMemo(() => new Map(blocks.map((b) => [b.id, b])), [blocks]);

  const usageByBlockId = useMemo(() => {
    const counts = new Map<string, number>();
    if (!activeMap) return counts;
    for (const pb of activeMap.placedBlocks) {
      counts.set(pb.blockId, (counts.get(pb.blockId) || 0) + 1);
    }
    return counts;
  }, [activeMap]);

  // Ensure custom-base geometries without cached STLs are built in geometryMapRef
  useEffect(() => {
    let changed = false;
    for (const def of blocks) {
      if (
        def.source === 'custom-base' &&
        def.baseConfig &&
        !def.hasCachedStl &&
        !geometryMapRef.current.has(def.id)
      ) {
        const res = buildCustomBaseGeometry({
          ...def.baseConfig,
          mode: 'grid',
          interlockNotches: false,
          magnetHoles: false,
        });
        geometryMapRef.current.set(def.id, res.geometry);
        changed = true;
      }
    }
    if (changed) {
      setGeometryVersion((v) => v + 1);
    }
  }, [blocks]);

  // Optional Google Drive auth listener (never blocks entering the editor)
  useEffect(() => {
    const unsubscribe = initAuth(
      (signedInUser, accessToken) => {
        setUser(signedInUser);
        setDriveToken(accessToken);
      },
      () => {
        setUser(null);
        setDriveToken(null);
      }
    );
    return unsubscribe;
  }, []);

  // Hydrate blocks, cached STL binaries, and multi-floor maps from local SQLite vault immediately
  useEffect(() => {
    let cancelled = false;

    const hydrateFromSqlite = async () => {
      setIsHydratingDb(true);
      try {
        const [savedBlocks, savedMaps] = await Promise.all([fetchAllBlocks(), fetchAllMaps()]);
        if (cancelled) return;

        // Keep only real user blocks (Drive STLs, Local STLs, and Custom Bases) — exclude removed built-in starter kit
        const userBlocks = savedBlocks
          .filter((b) => b.source !== 'starter' && !b.id.startsWith('starter-'))
          .map((b) => {
            if (
              b.source === 'custom-base' &&
              b.baseConfig &&
              b.baseConfig.sourceType !== 'stl-template' &&
              Math.abs((b.baseConfig.cellSizeMm || 0) - 38.1) < 0.05
            ) {
              const upgradedCfg: BaseGeneratorConfig = {
                ...b.baseConfig,
                cellSizeMm: DUNGEON_BLOCKS_SPEC.cellPitchMm,
                interlockNotches: false,
                magnetHoles: false,
              };
              const upgraded: BlockDefinition = {
                ...b,
                widthMm: Number((b.cellsX * DUNGEON_BLOCKS_SPEC.cellPitchMm).toFixed(1)),
                depthMm: Number((b.cellsZ * DUNGEON_BLOCKS_SPEC.cellPitchMm).toFixed(1)),
                baseConfig: upgradedCfg,
              };
              saveBlockRecord(upgraded).catch(() => {});
              return upgraded;
            }
            return b;
          });
        setBlocks(userBlocks);
        if (userBlocks.length > 0) {
          setActiveBlockId((curr) => (curr && userBlocks.some((b) => b.id === curr) ? curr : userBlocks[0].id));
        } else {
          setActiveBlockId(null);
        }

        let effectiveCellMm: number = DUNGEON_BLOCKS_SPEC.cellPitchMm;
        if (savedMaps.length > 0) {
          // Prune any legacy starter-* placements & upgrade legacy 38.1mm pitch to exact 35.0mm Dungeon Blocks pitch
          const cleanedMaps = savedMaps.map((m) => {
            const filtered = m.placedBlocks.filter((pb) => !pb.blockId.startsWith('starter-'));
            const needsPitchFix = Math.abs(m.cellSizeMm - 38.1) < 0.05;
            let floorsUpgraded = false;
            const nextFloors = m.floors.map((fl) => {
              if (
                Math.abs(fl.heightMm - 25.075) < 0.05 ||
                Math.abs(fl.heightMm - 42) < 0.05
              ) {
                floorsUpgraded = true;
                return { ...fl, heightMm: DUNGEON_BLOCKS_SPEC.defaultFloorHeightMm };
              }
              return fl;
            });
            if (filtered.length !== m.placedBlocks.length || needsPitchFix || floorsUpgraded) {
              const cleaned: DungeonMap = {
                ...m,
                cellSizeMm: needsPitchFix ? DUNGEON_BLOCKS_SPEC.cellPitchMm : m.cellSizeMm,
                floors: nextFloors,
                placedBlocks: filtered,
                updatedAt: Date.now(),
              };
              saveMapRecord(cleaned).catch(() => {});
              return cleaned;
            }
            return m;
          });
          setMaps(cleanedMaps);
          setActiveMapId(cleanedMaps[0].id);
          setActiveFloorId(cleanedMaps[0].floors[0]?.id || 'floor-1');
          effectiveCellMm = cleanedMaps[0].cellSizeMm || DUNGEON_BLOCKS_SPEC.cellPitchMm;
        } else {
          const initialMap = createInitialMap();
          setMaps([initialMap]);
          setActiveMapId(initialMap.id);
          setActiveFloorId(initialMap.floors[0].id);
          await saveMapRecord(initialMap);
        }

        // Hydrate cached STL binary meshes from SQLite volume
        const cellMm = effectiveCellMm;
        let loadedMeshes = false;
        for (const blk of userBlocks) {
          if (
            blk.source === 'custom-base' &&
            blk.baseConfig &&
            blk.baseConfig.sourceType !== 'stl-template' &&
            blk.baseConfig.mode !== 'footprint' &&
            !geometryMapRef.current.has(blk.id)
          ) {
            const cleanBase = buildCustomBaseGeometry({
              ...blk.baseConfig,
              cellSizeMm: DUNGEON_BLOCKS_SPEC.cellPitchMm,
              interlockNotches: false,
              magnetHoles: false,
            });
            geometryMapRef.current.set(blk.id, cleanBase.geometry);
            loadedMeshes = true;
            continue;
          }
          if (
            (blk.source === 'drive' || blk.source === 'local' || blk.source === 'custom-base') &&
            blk.hasCachedStl &&
            !geometryMapRef.current.has(blk.id)
          ) {
            try {
              const buf = await downloadCachedBlockStl(blk.id);
              if (buf && !cancelled) {
                const parsed = parseStlArrayBuffer(buf, cellMm);
                geometryMapRef.current.set(blk.id, parsed.geometry);
                loadedMeshes = true;
              }
            } catch (err) {
              console.warn(`Could not restore cached STL for ${blk.name}:`, err);
            }
          }
        }
        if (loadedMeshes && !cancelled) {
          setGeometryVersion((v) => v + 1);
        }
      } catch (err) {
        console.error('SQLite hydration error:', err);
      } finally {
        if (!cancelled) setIsHydratingDb(false);
      }
    };

    hydrateFromSqlite();
    return () => {
      cancelled = true;
    };
  }, []);

  // Debounced auto-save active map to local SQLite vault
  const saveTimerRef = useRef<number | null>(null);
  const scheduleMapSave = useCallback((nextMap: DungeonMap) => {
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(async () => {
      try {
        await saveMapRecord(nextMap);
      } catch (err) {
        console.error('Auto-save map failed:', err);
      }
    }, 650);
  }, []);

  const flashToast = useCallback((msg: string) => {
    setSaveToast(msg);
    window.setTimeout(() => {
      setSaveToast((curr) => (curr === msg ? null : curr));
    }, 2800);
  }, []);

  const handleLogin = async () => {
    setIsLoggingIn(true);
    setAuthNotice(null);
    try {
      const result = await googleSignIn();
      if (result) {
        setUser(result.user);
        setDriveToken(result.accessToken);
        flashToast(`Connected Google Drive (${result.user.email || 'Google Account'})`);
      }
    } catch (err) {
      console.error('Google sign-in failed:', err);
      setAuthNotice(
        'Sign-in was cancelled or blocked. Please allow pop-ups and try connecting Google Drive again.'
      );
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleReconnectDrive = async () => {
    clearDriveAccessToken();
    await handleLogin();
  };

  const handleSignOut = async () => {
    await logout();
    setUser(null);
    setDriveToken(null);
    flashToast('Disconnected Google Drive');
  };

  // Map mutation helper with Undo/Redo history
  const mutateActiveMapBlocks = useCallback(
    (updater: (prev: PlacedBlock[]) => PlacedBlock[]) => {
      if (!activeMap) return;
      setMaps((prevMaps) =>
        prevMaps.map((m) => {
          if (m.id !== activeMap.id) return m;
          const nextPlaced = updater(m.placedBlocks);
          if (nextPlaced === m.placedBlocks) return m;
          setUndoStack((u) => [...u.slice(-39), m.placedBlocks]);
          setRedoStack([]);
          const updated: DungeonMap = { ...m, placedBlocks: nextPlaced, updatedAt: Date.now() };
          scheduleMapSave(updated);
          return updated;
        })
      );
    },
    [activeMap, scheduleMapSave]
  );

  const handlePlaceCells = useCallback(
    (cells: Array<{ gx: number; gz: number }>) => {
      if (!activeBlockId || !activeFloorId || cells.length === 0) return;
      const placingDef = blockMap.get(activeBlockId);
      const placingIsBase = placingDef?.category === 'base';

      mutateActiveMapBlocks((prev) => {
        const next = [...prev];
        for (const { gx, gz } of cells) {
          // Keep bases on the base layer and dungeon blocks on top of them (never overwrite each other)
          const existingIdx = next.findIndex((b) => {
            if (b.floorId !== activeFloorId || b.gx !== gx || b.gz !== gz) return false;
            const existingIsBase = blockMap.get(b.blockId)?.category === 'base';
            return existingIsBase === placingIsBase;
          });
          const item: PlacedBlock = {
            id: makeSafeId('pb'),
            blockId: activeBlockId,
            floorId: activeFloorId,
            gx,
            gz,
            rotation: activeRotation,
            filamentSlot: activeFilamentSlot,
          };
          if (existingIdx >= 0) next[existingIdx] = item;
          else next.push(item);
        }
        return next;
      });
    },
    [activeBlockId, activeFloorId, activeRotation, activeFilamentSlot, blockMap, mutateActiveMapBlocks]
  );

  const handleEraseCells = useCallback(
    (cells: Array<{ gx: number; gz: number }>) => {
      if (cells.length === 0) return;
      const keySet = new Set(cells.map((c) => `${c.gx},${c.gz}`));
      mutateActiveMapBlocks((prev) => {
        // Erase dungeon blocks sitting on top first; only erase underlying bases if no blocks remain on those cells
        const hasTopBlockInCells = prev.some((b) => {
          if (b.floorId !== activeFloorId) return false;
          const def = blockMap.get(b.blockId);
          if (def?.category === 'base') return false;
          const effX = b.rotation % 2 === 0 ? def?.cellsX || 1 : def?.cellsZ || 1;
          const effZ = b.rotation % 2 === 0 ? def?.cellsZ || 1 : def?.cellsX || 1;
          for (let dx = 0; dx < effX; dx++) {
            for (let dz = 0; dz < effZ; dz++) {
              if (keySet.has(`${b.gx + dx},${b.gz + dz}`)) return true;
            }
          }
          return false;
        });

        return prev.filter((b) => {
          if (b.floorId !== activeFloorId) return true;
          const def = blockMap.get(b.blockId);
          const isBase = def?.category === 'base';
          if (hasTopBlockInCells && isBase) return true;
          const effX = b.rotation % 2 === 0 ? def?.cellsX || 1 : def?.cellsZ || 1;
          const effZ = b.rotation % 2 === 0 ? def?.cellsZ || 1 : def?.cellsX || 1;
          for (let dx = 0; dx < effX; dx++) {
            for (let dz = 0; dz < effZ; dz++) {
              if (keySet.has(`${b.gx + dx},${b.gz + dz}`)) return false;
            }
          }
          return true;
        });
      });
    },
    [activeFloorId, blockMap, mutateActiveMapBlocks]
  );

  const handleSelectIds = useCallback((ids: Set<string>, additive = false) => {
    setSelectedBlockIds((prev) => {
      if (!additive) return ids;
      const next = new Set(prev);
      ids.forEach((id) => {
        if (next.has(id)) next.delete(id);
        else next.add(id);
      });
      return next;
    });
  }, []);

  const handleEyedropper = useCallback((blockId: string, rotation: 0 | 1 | 2 | 3) => {
    setActiveBlockId(blockId);
    setActiveRotation(rotation);
    setToolMode('paint');
  }, []);

  const handleUndo = useCallback(() => {
    if (!activeMap || undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1];
    setUndoStack((u) => u.slice(0, -1));
    setRedoStack((r) => [...r, activeMap.placedBlocks]);
    setMaps((prevMaps) =>
      prevMaps.map((m) => {
        if (m.id !== activeMap.id) return m;
        const updated = { ...m, placedBlocks: previous, updatedAt: Date.now() };
        scheduleMapSave(updated);
        return updated;
      })
    );
  }, [activeMap, undoStack, scheduleMapSave]);

  const handleRedo = useCallback(() => {
    if (!activeMap || redoStack.length === 0) return;
    const nextBlocks = redoStack[redoStack.length - 1];
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((u) => [...u, activeMap.placedBlocks]);
    setMaps((prevMaps) =>
      prevMaps.map((m) => {
        if (m.id !== activeMap.id) return m;
        const updated = { ...m, placedBlocks: nextBlocks, updatedAt: Date.now() };
        scheduleMapSave(updated);
        return updated;
      })
    );
  }, [activeMap, redoStack, scheduleMapSave]);

  const handleRotateSelected = () => {
    if (selectedBlockIds.size === 0) return;
    mutateActiveMapBlocks((prev) =>
      prev.map((b) =>
        selectedBlockIds.has(b.id)
          ? { ...b, rotation: (((b.rotation + 1) % 4) as 0 | 1 | 2 | 3) }
          : b
      )
    );
  };

  const handleDeleteSelected = () => {
    if (selectedBlockIds.size === 0) return;
    mutateActiveMapBlocks((prev) => prev.filter((b) => !selectedBlockIds.has(b.id)));
    setSelectedBlockIds(new Set());
  };

  const handleApplySlotToSelected = (slot: AceSlotId) => {
    if (selectedBlockIds.size === 0) return;
    setActiveFilamentSlot(slot);
    mutateActiveMapBlocks((prev) =>
      prev.map((b) => (selectedBlockIds.has(b.id) ? { ...b, filamentSlot: slot } : b))
    );
  };

  // Reset floor delete confirmation whenever active floor/map changes
  useEffect(() => {
    setConfirmRemoveFloorId(null);
  }, [activeFloorId, activeMapId]);

  // Multi-floor management
  const handleAddFloor = () => {
    if (!activeMap) return;
    const sorted = [...activeMap.floors].sort((a, b) => a.levelIndex - b.levelIndex);
    const nextIdx = sorted.length;
    // Inherit height from top-most floor (or default 65mm) so new stories match
    const inheritHeight =
      sorted[sorted.length - 1]?.heightMm || DUNGEON_BLOCKS_SPEC.defaultFloorHeightMm;
    // Pick the next clean unused floor number
    const existingNames = new Set(sorted.map((f) => f.name.toLowerCase()));
    let num = nextIdx + 1;
    while (existingNames.has(`floor ${num}`)) {
      num += 1;
    }
    const newFloor: DungeonFloor = {
      id: makeSafeId('floor'),
      name: `Floor ${num}`,
      levelIndex: nextIdx,
      heightMm: inheritHeight,
    };
    const updated: DungeonMap = {
      ...activeMap,
      floors: [...sorted, newFloor],
      updatedAt: Date.now(),
    };
    setMaps((prev) => prev.map((m) => (m.id === activeMap.id ? updated : m)));
    setActiveFloorId(newFloor.id);
    setConfirmRemoveFloorId(null);
    scheduleMapSave(updated);
    flashToast(`Added ${newFloor.name} (${Math.round(inheritHeight)} mm)`);
  };

  const handleRemoveActiveFloor = () => {
    if (!activeMap || activeMap.floors.length <= 1) return;
    const sorted = [...activeMap.floors].sort((a, b) => a.levelIndex - b.levelIndex);
    const targetIdx = sorted.findIndex((f) => f.id === activeFloorId);
    if (targetIdx < 0) return;
    const targetFloor = sorted[targetIdx];
    const blocksOnFloor = activeMap.placedBlocks.filter((b) => b.floorId === targetFloor.id);

    // If the floor has blocks on it, require a quick second click to confirm removal
    if (blocksOnFloor.length > 0 && confirmRemoveFloorId !== targetFloor.id) {
      setConfirmRemoveFloorId(targetFloor.id);
      window.setTimeout(() => {
        setConfirmRemoveFloorId((curr) => (curr === targetFloor.id ? null : curr));
      }, 4000);
      return;
    }

    const remainingFloors = sorted
      .filter((f) => f.id !== targetFloor.id)
      .map((f, idx) => ({ ...f, levelIndex: idx }));
    const removedBlockIds = new Set(blocksOnFloor.map((b) => b.id));
    const remainingBlocks = activeMap.placedBlocks.filter((b) => b.floorId !== targetFloor.id);

    const updated: DungeonMap = {
      ...activeMap,
      floors: remainingFloors,
      placedBlocks: remainingBlocks,
      updatedAt: Date.now(),
    };

    const nextActiveFloor =
      remainingFloors[Math.max(0, Math.min(targetIdx - 1, remainingFloors.length - 1))];

    setMaps((prev) => prev.map((m) => (m.id === activeMap.id ? updated : m)));
    setActiveFloorId(nextActiveFloor.id);
    setConfirmRemoveFloorId(null);
    if (removedBlockIds.size > 0) {
      setSelectedBlockIds((prev) => {
        const next = new Set(prev);
        removedBlockIds.forEach((id) => next.delete(id));
        return next;
      });
    }
    scheduleMapSave(updated);
    flashToast(`Removed ${targetFloor.name}`);
  };

  const handleAdjustActiveFloorHeight = (deltaMm: number) => {
    if (!activeMap || !activeFloorId) return;
    let nextHeightLabel = 0;
    const nextFloors = activeMap.floors.map((fl) => {
      if (fl.id !== activeFloorId) return fl;
      const clamped = Math.max(25, Math.min(180, Math.round(fl.heightMm + deltaMm)));
      nextHeightLabel = clamped;
      return { ...fl, heightMm: clamped };
    });
    const updated: DungeonMap = {
      ...activeMap,
      floors: nextFloors,
      updatedAt: Date.now(),
    };
    setMaps((prev) => prev.map((m) => (m.id === activeMap.id ? updated : m)));
    scheduleMapSave(updated);
    if (nextHeightLabel > 0) {
      flashToast(`Floor height set to ${nextHeightLabel} mm`);
    }
  };

  // Import STL (from Google Drive or Local Disk) -> parse geometry, store metadata + STL binary in SQLite volume
  const handleImportStlBuffer = async (params: {
    name: string;
    buffer: ArrayBuffer;
    source: 'drive' | 'local';
    driveFileId?: string;
    driveModifiedTime?: string;
  }): Promise<string> => {
    const cellMm = activeMap?.cellSizeMm || DUNGEON_BLOCKS_SPEC.cellPitchMm;
    const metrics = parseStlArrayBuffer(params.buffer, cellMm);
    const category = inferCategoryFromFilename(params.name);
    const blockId = params.driveFileId
      ? `drive-${params.driveFileId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48)}`
      : makeSafeId('local');

    const newDef: BlockDefinition = {
      id: blockId,
      name: params.name,
      source: params.source,
      category,
      cellsX: metrics.cellsX,
      cellsZ: metrics.cellsZ,
      widthMm: metrics.widthMm,
      depthMm: metrics.depthMm,
      heightMm: metrics.heightMm,
      volumeCm3: metrics.volumeCm3,
      triangleCount: metrics.triangleCount,
      color: pickCategoryColor(category),
      ownedPrintedCount: 0,
      driveFileId: params.driveFileId,
      driveModifiedTime: params.driveModifiedTime,
      hasCachedStl: true,
      createdAt: Date.now(),
    };

    geometryMapRef.current.set(blockId, metrics.geometry);
    setGeometryVersion((v) => v + 1);

    setBlocks((prev) => {
      const filtered = prev.filter((b) => b.id !== blockId);
      return [newDef, ...filtered];
    });
    setActiveBlockId(blockId);

    // Persist metadata + binary STL into Unraid SQLite vault
    await saveBlockRecord(newDef);
    await uploadBlockStlBinary(blockId, params.buffer);
    flashToast(`Imported "${newDef.name}" (${newDef.widthMm}×${newDef.depthMm}mm)`);
    return blockId;
  };

  const handleSyncMapCellSize = useCallback(
    (nextCellSizeMm: number) => {
      if (!activeMap || !Number.isFinite(nextCellSizeMm) || nextCellSizeMm < 10) return;
      const rounded = Number(nextCellSizeMm.toFixed(2));
      const updated: DungeonMap = {
        ...activeMap,
        cellSizeMm: rounded,
        updatedAt: Date.now(),
      };
      setMaps((prev) => prev.map((m) => (m.id === activeMap.id ? updated : m)));
      scheduleMapSave(updated);
      flashToast(`Synced map grid pitch to ${rounded} mm`);
    },
    [activeMap, scheduleMapSave, flashToast]
  );

  const handleSaveCustomBaseToLibrary = async (
    config: BaseGeneratorConfig,
    generatedGeometry: THREE.BufferGeometry,
    footprintCells?: BaseFootprintCell[]
  ) => {
    const clone = generatedGeometry.clone();
    clone.computeBoundingBox();
    const size = new THREE.Vector3();
    clone.boundingBox?.getSize(size);

    let cellsX = config.cellsX;
    let cellsZ = config.cellsZ;
    if (config.mode === 'footprint' && footprintCells && footprintCells.length > 0) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const c of footprintCells) {
        if (c.gx < minX) minX = c.gx;
        if (c.gx > maxX) maxX = c.gx;
        if (c.gz < minZ) minZ = c.gz;
        if (c.gz > maxZ) maxZ = c.gz;
      }
      cellsX = Math.max(1, maxX - minX + 1);
      cellsZ = Math.max(1, maxZ - minZ + 1);
    }

    const blockId = makeSafeId('base');
    const newDef: BlockDefinition = {
      id: blockId,
      name: config.name.trim() || `${cellsX}x${cellsZ} Custom Base`,
      source: 'custom-base',
      category: 'base',
      cellsX,
      cellsZ,
      widthMm: Number(size.x.toFixed(1)),
      depthMm: Number(size.z.toFixed(1)),
      heightMm: Number(size.y.toFixed(1)),
      volumeCm3: Number(computeGeometryVolumeCm3(clone).toFixed(2)),
      triangleCount: getTriangleCount(clone),
      color: '#465063',
      ownedPrintedCount: 0,
      baseConfig: config,
      hasCachedStl: true,
      createdAt: Date.now(),
    };

    const stlBuffer = geometryToStlArrayBuffer(clone);
    geometryMapRef.current.set(blockId, clone);
    setGeometryVersion((v) => v + 1);
    setBlocks((prev) => [newDef, ...prev]);
    setActiveBlockId(blockId);

    await saveBlockRecord(newDef);
    await uploadBlockStlBinary(blockId, stlBuffer);
    flashToast(`Saved base "${newDef.name}" to catalog`);
  };

  const handleSaveForgedBlock = async (
    blueprint: AiGeneratedBlockBlueprint,
    geometry: THREE.BufferGeometry
  ): Promise<BlockDefinition> => {
    const clone = geometry.clone();
    clone.computeBoundingBox();
    const size = new THREE.Vector3();
    clone.boundingBox?.getSize(size);

    const blockId = makeSafeId('ai');
    const newDef: BlockDefinition = {
      id: blockId,
      name: blueprint.name.trim() || 'AI Dungeon Block',
      source: 'local',
      category: blueprint.category,
      cellsX: Math.max(1, Math.min(3, Math.round(blueprint.cellsX || 1))),
      cellsZ: Math.max(1, Math.min(3, Math.round(blueprint.cellsZ || 1))),
      widthMm: Number(size.x.toFixed(1)),
      depthMm: Number(size.z.toFixed(1)),
      heightMm: Number(size.y.toFixed(1)),
      volumeCm3: Number(computeGeometryVolumeCm3(clone).toFixed(2)),
      triangleCount: getTriangleCount(clone),
      color: pickCategoryColor(blueprint.category),
      defaultFilamentSlot: blueprint.defaultFilamentSlot,
      ownedPrintedCount: 0,
      hasCachedStl: true,
      createdAt: Date.now(),
    };

    const stlBuffer = geometryToStlArrayBuffer(clone);
    geometryMapRef.current.set(blockId, clone);
    setGeometryVersion((v) => v + 1);
    setBlocks((prev) => [newDef, ...prev]);
    setActiveBlockId(blockId);

    await saveBlockRecord(newDef);
    await uploadBlockStlBinary(blockId, stlBuffer);
    flashToast(`Forged "${newDef.name}" (${newDef.widthMm}×${newDef.depthMm}mm)`);
    return newDef;
  };

  const handleApplyAiRoomPlan = async (
    roomBox: AiRoomBoxBounds,
    plan: AiGeneratedRoomPlan,
    clearExistingInBox: boolean,
    placeBasesUnderRoom = true
  ) => {
    if (!activeMap || !activeFloor) return;
    const cellMm = activeMap.cellSizeMm || DUNGEON_BLOCKS_SPEC.cellPitchMm;

    // 1. Forge and persist any newly designed/kitbashed blocks from Gemini
    const tempIdToRealId = new Map<string, string>();
    const newlyCreatedDefs: BlockDefinition[] = [];
    for (const bp of plan.newBlocks) {
      const metrics = buildAiBlockGeometry(bp, geometryMapRef.current, cellMm);
      const saved = await handleSaveForgedBlock(bp, metrics.geometry);
      tempIdToRealId.set(bp.tempId, saved.id);
      newlyCreatedDefs.push(saved);
    }

    const combinedBlockMap = new Map(blockMap);
    for (const d of newlyCreatedDefs) combinedBlockMap.set(d.id, d);

    // 2. Build PlacedBlock entries mapped into the user's drawn 2D box
    const newPlacements: PlacedBlock[] = [];
    for (const p of plan.placements) {
      const resolvedId = tempIdToRealId.get(p.blockRef) || p.blockRef;
      if (!combinedBlockMap.has(resolvedId)) continue;
      newPlacements.push({
        id: makeSafeId('pb'),
        blockId: resolvedId,
        floorId: activeFloor.id,
        gx: roomBox.minGx + p.lx,
        gz: roomBox.minGz + p.lz,
        rotation: p.rotation,
        filamentSlot: p.filamentSlot,
      });
    }

    if (newPlacements.length === 0) {
      flashToast('Gemini did not return any placeable blocks for that box.');
      return;
    }

    // 3. Place aligned Dungeon Blocks bases underneath any uncovered cells of the new room
    //    so its elevation and 3x3 grid seams line up cleanly with previous rooms.
    const newBasePlacements: PlacedBlock[] = [];
    const newlyCreatedBaseDefs: BlockDefinition[] = [];

    if (placeBasesUnderRoom) {
      const posMod = (n: number, m: number) => ((n % m) + m) % m;
      const isRectangularBase = (def: BlockDefinition | undefined): def is BlockDefinition =>
        Boolean(def && def.category === 'base' && def.baseConfig?.mode !== 'footprint');
      const isXlBaseDef = (def: BlockDefinition) =>
        def.baseConfig?.systemType === 'xl' || /\bxl\b/i.test(def.name);

      // Cells already covered by bases on the active floor (never overlap existing bases)
      const coveredByExistingBase = new Set<string>();
      const floorBasePlacements: Array<{ pb: PlacedBlock; def: BlockDefinition }> = [];
      const mapBasePlacements: Array<{ pb: PlacedBlock; def: BlockDefinition }> = [];

      for (const pb of activeMap.placedBlocks) {
        const def = combinedBlockMap.get(pb.blockId);
        if (!def || def.category !== 'base') continue;
        mapBasePlacements.push({ pb, def });
        if (pb.floorId === activeFloor.id) {
          floorBasePlacements.push({ pb, def });
          const effX = pb.rotation % 2 === 0 ? def.cellsX : def.cellsZ;
          const effZ = pb.rotation % 2 === 0 ? def.cellsZ : def.cellsX;
          for (let dx = 0; dx < effX; dx++) {
            for (let dz = 0; dz < effZ; dz++) {
              coveredByExistingBase.add(`${pb.gx + dx},${pb.gz + dz}`);
            }
          }
        }
      }

      // Collect every cell required under the room box + any placed room blocks
      const uncoveredCells = new Set<string>();
      for (let gx = roomBox.minGx; gx <= roomBox.maxGx; gx++) {
        for (let gz = roomBox.minGz; gz <= roomBox.maxGz; gz++) {
          const key = `${gx},${gz}`;
          if (!coveredByExistingBase.has(key)) uncoveredCells.add(key);
        }
      }
      const xlBlockOrigins = new Set<string>();
      for (const pb of newPlacements) {
        const def = combinedBlockMap.get(pb.blockId);
        const effX = def ? (pb.rotation % 2 === 0 ? def.cellsX : def.cellsZ) : 1;
        const effZ = def ? (pb.rotation % 2 === 0 ? def.cellsZ : def.cellsX) : 1;
        if (effX === 3 && effZ === 3) {
          xlBlockOrigins.add(`${pb.gx},${pb.gz}`);
        }
        for (let dx = 0; dx < effX; dx++) {
          for (let dz = 0; dz < effZ; dz++) {
            const key = `${pb.gx + dx},${pb.gz + dz}`;
            if (!coveredByExistingBase.has(key)) uncoveredCells.add(key);
          }
        }
      }

      if (uncoveredCells.size > 0) {
        // Match existing rooms' base style, height, and grid alignment (preferring active floor, then map, then library)
        const refPool = floorBasePlacements.length > 0 ? floorBasePlacements : mapBasePlacements;
        let refBaseDef: BlockDefinition | undefined;
        let refBaseHeightMm: number = DUNGEON_BLOCKS_SPEC.gridHeightMm;

        if (refPool.length > 0) {
          const counts = new Map<string, number>();
          for (const item of refPool) {
            if (!isRectangularBase(item.def)) continue;
            counts.set(item.def.id, (counts.get(item.def.id) || 0) + 1);
          }
          let bestCount = 0;
          for (const [id, cnt] of counts.entries()) {
            if (cnt > bestCount) {
              bestCount = cnt;
              refBaseDef = combinedBlockMap.get(id);
            }
          }
          const heightSource = refBaseDef || refPool[0].def;
          if (heightSource.heightMm > 0) {
            refBaseHeightMm = heightSource.heightMm;
          }
        } else {
          // No bases placed yet: prefer a standard 3x3 Original base from the library if present
          const libraryRectBases = Array.from(combinedBlockMap.values()).filter(isRectangularBase);
          refBaseDef =
            libraryRectBases.find((b) => b.cellsX === 3 && b.cellsZ === 3 && !isXlBaseDef(b)) ||
            libraryRectBases.find((b) => b.cellsX === 3 && b.cellsZ === 3);
          if (refBaseDef && refBaseDef.heightMm > 0) {
            refBaseHeightMm = refBaseDef.heightMm;
          }
        }

        // Determine dominant grid phase (phaseX, phaseZ) from existing placements so seams line up
        const findPhase = (bw: number, bh: number): [number, number] => {
          const phaseCounts = new Map<string, number>();
          for (const item of refPool) {
            const effX = item.pb.rotation % 2 === 0 ? item.def.cellsX : item.def.cellsZ;
            const effZ = item.pb.rotation % 2 === 0 ? item.def.cellsZ : item.def.cellsX;
            if (effX === bw && effZ === bh) {
              const pk = `${posMod(item.pb.gx, bw)},${posMod(item.pb.gz, bh)}`;
              phaseCounts.set(pk, (phaseCounts.get(pk) || 0) + 1);
            }
          }
          let bestKey: string | null = null;
          let bestCnt = 0;
          for (const [k, cnt] of phaseCounts.entries()) {
            if (cnt > bestCnt) {
              bestCnt = cnt;
              bestKey = k;
            }
          }
          if (bestKey) {
            const [px, pz] = bestKey.split(',').map(Number);
            return [px, pz];
          }
          return [posMod(roomBox.minGx, bw), posMod(roomBox.minGz, bh)];
        };

        // Pass 1: Tile phase-aligned reference bases (e.g. 3x3 Grid) wherever they fit cleanly
        if (refBaseDef && refBaseDef.cellsX >= 1 && refBaseDef.cellsZ >= 1) {
          const bw = refBaseDef.cellsX;
          const bh = refBaseDef.cellsZ;
          const [phaseX, phaseZ] = findPhase(bw, bh);

          let minX = Infinity;
          let maxX = -Infinity;
          let minZ = Infinity;
          let maxZ = -Infinity;
          for (const k of uncoveredCells) {
            const [cx, cz] = k.split(',').map(Number);
            if (cx < minX) minX = cx;
            if (cx > maxX) maxX = cx;
            if (cz < minZ) minZ = cz;
            if (cz > maxZ) maxZ = cz;
          }

          const startGx = minX - posMod(minX - phaseX, bw);
          const startGz = minZ - posMod(minZ - phaseZ, bh);
          const xlLibraryBase = Array.from(combinedBlockMap.values()).find(
            (b) => isRectangularBase(b) && b.cellsX === 3 && b.cellsZ === 3 && isXlBaseDef(b)
          );

          for (let gz = startGz; gz <= maxZ; gz += bh) {
            for (let gx = startGx; gx <= maxX; gx += bw) {
              let fits = true;
              for (let dx = 0; dx < bw && fits; dx++) {
                for (let dz = 0; dz < bh && fits; dz++) {
                  if (!uncoveredCells.has(`${gx + dx},${gz + dz}`)) fits = false;
                }
              }
              if (!fits) continue;

              const useBase =
                bw === 3 && bh === 3 && xlBlockOrigins.has(`${gx},${gz}`) && xlLibraryBase
                  ? xlLibraryBase
                  : refBaseDef;

              newBasePlacements.push({
                id: makeSafeId('pb'),
                blockId: useBase.id,
                floorId: activeFloor.id,
                gx,
                gz,
                rotation: 0,
                filamentSlot: 1,
              });

              for (let dx = 0; dx < bw; dx++) {
                for (let dz = 0; dz < bh; dz++) {
                  uncoveredCells.delete(`${gx + dx},${gz + dz}`);
                }
              }
            }
          }
        }

        // Helper to find an existing matching rectangular base or forge one flush with refBaseHeightMm
        const ensureRectangularBase = async (
          w: number,
          h: number,
          preferXl: boolean
        ): Promise<{ blockId: string; rotation: 0 | 1 }> => {
          const allRectBases = Array.from(combinedBlockMap.values()).filter(
            (b) => isRectangularBase(b) && Math.abs(b.heightMm - refBaseHeightMm) <= 0.6
          );
          const matchExact = allRectBases.find(
            (b) => b.cellsX === w && b.cellsZ === h && isXlBaseDef(b) === preferXl
          );
          if (matchExact) return { blockId: matchExact.id, rotation: 0 };

          const matchRotated = allRectBases.find(
            (b) => b.cellsX === h && b.cellsZ === w && isXlBaseDef(b) === preferXl
          );
          if (matchRotated) return { blockId: matchRotated.id, rotation: 1 };

          const config: BaseGeneratorConfig = {
            ...DEFAULT_BASE_CONFIG,
            name: preferXl ? '3x3 XL Dungeon Base' : `${w}x${h} Dungeon Base`,
            sourceType: 'parametric',
            systemType: preferXl ? 'xl' : 'original',
            mode: 'grid',
            cellsX: preferXl ? 1 : w,
            cellsZ: preferXl ? 1 : h,
            cellSizeMm: cellMm,
            lipHeightMm: refBaseHeightMm,
            interlockNotches: false,
            undersideCutouts: true,
          };
          const generated = buildCustomBaseGeometry(config);
          const blockId = makeSafeId('base');
          const newBaseDef: BlockDefinition = {
            id: blockId,
            name: config.name,
            source: 'custom-base',
            category: 'base',
            cellsX: generated.cellsX,
            cellsZ: generated.cellsZ,
            widthMm: generated.widthMm,
            depthMm: generated.depthMm,
            heightMm: generated.heightMm,
            volumeCm3: generated.volumeCm3,
            triangleCount: generated.triangleCount,
            color: '#465063',
            ownedPrintedCount: 0,
            baseConfig: config,
            hasCachedStl: true,
            createdAt: Date.now(),
          };

          const stlBuffer = geometryToStlArrayBuffer(generated.geometry);
          geometryMapRef.current.set(blockId, generated.geometry);
          combinedBlockMap.set(blockId, newBaseDef);
          newlyCreatedBaseDefs.push(newBaseDef);

          await saveBlockRecord(newBaseDef);
          await uploadBlockStlBinary(blockId, stlBuffer);
          return { blockId, rotation: 0 };
        };

        // Pass 2: Partition any remaining uncovered cells into flush Kobra-3-sized rectangular bases
        const maxBaseSpan = Math.max(1, Math.floor(DUNGEON_BLOCKS_SPEC.kobra3BedXMm / cellMm));
        while (uncoveredCells.size > 0) {
          let startX = Infinity;
          let startZ = Infinity;
          for (const k of uncoveredCells) {
            const [cx, cz] = k.split(',').map(Number);
            if (cz < startZ || (cz === startZ && cx < startX)) {
              startZ = cz;
              startX = cx;
            }
          }

          let w = 1;
          while (w < maxBaseSpan && uncoveredCells.has(`${startX + w},${startZ}`)) {
            w++;
          }
          let h = 1;
          while (h < maxBaseSpan) {
            let rowOk = true;
            for (let dx = 0; dx < w; dx++) {
              if (!uncoveredCells.has(`${startX + dx},${startZ + h}`)) {
                rowOk = false;
                break;
              }
            }
            if (!rowOk) break;
            h++;
          }

          for (let dx = 0; dx < w; dx++) {
            for (let dz = 0; dz < h; dz++) {
              uncoveredCells.delete(`${startX + dx},${startZ + dz}`);
            }
          }

          const preferXl = w === 3 && h === 3 && xlBlockOrigins.has(`${startX},${startZ}`);
          const baseChoice = await ensureRectangularBase(w, h, preferXl);
          newBasePlacements.push({
            id: makeSafeId('pb'),
            blockId: baseChoice.blockId,
            floorId: activeFloor.id,
            gx: startX,
            gz: startZ,
            rotation: baseChoice.rotation,
            filamentSlot: 1,
          });
        }

        if (newlyCreatedBaseDefs.length > 0) {
          setGeometryVersion((v) => v + 1);
          setBlocks((prev) => [...newlyCreatedBaseDefs, ...prev]);
        }
      }
    }

    // 4. Apply bases + room blocks atomically with Undo/Redo support (preserving existing bases underneath)
    mutateActiveMapBlocks((prev) => {
      const retained = clearExistingInBox
        ? prev.filter((b) => {
            if (b.floorId !== activeFloor.id) return true;
            const def = combinedBlockMap.get(b.blockId);
            if (def?.category === 'base') return true;
            const effX = def ? (b.rotation % 2 === 0 ? def.cellsX : def.cellsZ) : 1;
            const effZ = def ? (b.rotation % 2 === 0 ? def.cellsZ : def.cellsX) : 1;
            const overlapsBox =
              b.gx + effX - 1 >= roomBox.minGx &&
              b.gx <= roomBox.maxGx &&
              b.gz + effZ - 1 >= roomBox.minGz &&
              b.gz <= roomBox.maxGz;
            return !overlapsBox;
          })
        : prev;

      return [...retained, ...newBasePlacements, ...newPlacements];
    });

    const baseSummary =
      newBasePlacements.length > 0 ? ` · ${newBasePlacements.length} base(s) aligned` : '';
    const forgedSummary =
      newlyCreatedDefs.length > 0 ? ` · ${newlyCreatedDefs.length} new block(s) forged` : '';
    flashToast(`Built "${plan.roomTitle}" (${newPlacements.length} blocks${baseSummary}${forgedSummary})`);
  };

  const handleUpdateOwnedCount = async (blockId: string, nextCount: number) => {
    const clamped = Math.max(0, Math.round(nextCount));
    setBlocks((prev) =>
      prev.map((b) => (b.id === blockId ? { ...b, ownedPrintedCount: clamped } : b))
    );
    const target = blocks.find((b) => b.id === blockId);
    if (!target) return;
    try {
      await saveBlockRecord({ ...target, ownedPrintedCount: clamped });
    } catch {
      await updateBlockPrintedCount(blockId, clamped).catch(() => {});
    }
  };

  const handleDeleteCustomBlock = async (blockId: string) => {
    setBlocks((prev) => prev.filter((b) => b.id !== blockId));
    const g = geometryMapRef.current.get(blockId);
    if (g) {
      g.dispose();
      geometryMapRef.current.delete(blockId);
      setGeometryVersion((v) => v + 1);
    }
    if (activeBlockId === blockId) {
      const nextBlock = blocks.find((b) => b.id !== blockId);
      setActiveBlockId(nextBlock?.id || null);
    }
    await deleteBlockRecord(blockId).catch(() => {});
  };

  // Global keyboard shortcuts (R rotate, H zen mode, 1/2/3 view modes, Ctrl+Z/Y undo/redo)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        document.activeElement instanceof HTMLInputElement ||
        document.activeElement instanceof HTMLTextAreaElement ||
        document.activeElement instanceof HTMLSelectElement
      ) {
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }

      if (viewMode === 'fp') {
        if (e.key === 'Escape' && !document.pointerLockElement) {
          setViewMode('3d');
        }
        return;
      }

      switch (e.key.toLowerCase()) {
        case 'r':
          setActiveRotation((rot) => (((rot + 1) % 4) as 0 | 1 | 2 | 3));
          break;
        case 'h':
          setDockOpen((d) => !d);
          setPaletteOpen((p) => !p);
          break;
        case '1':
          setViewMode('2d');
          break;
        case '2':
          setViewMode('3d');
          break;
        case '3':
          setViewMode('fp');
          break;
        case 'b':
          setToolMode('paint');
          break;
        case 'v':
          setToolMode('select');
          break;
        case 'e':
          setToolMode('erase');
          break;
        case 'delete':
        case 'backspace':
          if (selectedBlockIds.size > 0) handleDeleteSelected();
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewMode, handleUndo, handleRedo, selectedBlockIds]);

  // Filtered block catalog list
  const filteredCatalog = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    return blocks.filter((b) => {
      if (sourceFilter !== 'all' && b.source !== sourceFilter) return false;
      if (q && !b.name.toLowerCase().includes(q) && !b.category.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [blocks, sourceFilter, catalogSearch]);

  // Total missing unprinted blocks count for quick header awareness
  const totalUnprintedNeeded = useMemo(() => {
    let needed = 0;
    for (const [blockId, used] of usageByBlockId.entries()) {
      const def = blockMap.get(blockId);
      if (def) needed += Math.max(0, used - (def.ownedPrintedCount || 0));
    }
    return needed;
  }, [usageByBlockId, blockMap]);

  // Cached orthographic top-down thumbnail PNGs for the Block Library cards
  const blockThumbUrls = useMemo(() => {
    const map = new Map<string, string>();
    const cellMm = activeMap?.cellSizeMm || DUNGEON_BLOCKS_SPEC.cellPitchMm;
    const activeSlotColor =
      aceSlots.find((s) => s.slot === activeFilamentSlot)?.color || '#78808c';
    for (const b of blocks) {
      const geom = geometryMapRef.current.get(b.id);
      if (!geom) continue;
      const color = b.category === 'base' ? b.color : activeSlotColor;
      const url = getTopDownBlockThumbnailUrl(geom, b.cellsX, b.cellsZ, cellMm, color);
      if (url) map.set(b.id, url);
    }
    return map;
  }, [blocks, geometryVersion, activeMap?.cellSizeMm, aceSlots, activeFilamentSlot]);

  const activeFloor =
    activeMap.floors.find((f) => f.id === activeFloorId) || activeMap.floors[0];
  const activeFloorBlocks = activeMap.placedBlocks.filter((b) => b.floorId === activeFloor?.id);

  return (
    <div className="h-screen w-screen bg-[#0D0E11] text-[#F1F3F5] flex flex-col overflow-hidden">
      {/* Strict 3-Zone Top Navigation Bar */}
      <header className="h-14 px-6 border-b border-white/[0.08] bg-[#121419] flex items-center justify-between gap-8 shrink-0 z-30">
        {/* Zone 1: Single-line Brand Wordmark */}
        <span className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0">
          Stonegrid
        </span>

        {/* Zone 2: 5 Clean Single-Line Nav Actions */}
        <nav className="flex items-center gap-6 text-sm font-medium text-[#A1A8B3] overflow-x-auto">
          <button
            type="button"
            onClick={() => setDriveModalOpen(true)}
            className="hover:text-white transition-colors whitespace-nowrap shrink-0"
          >
            Drive STLs
          </button>
          <button
            type="button"
            onClick={() => setBaseModalOpen(true)}
            className="hover:text-white transition-colors whitespace-nowrap shrink-0"
          >
            Base Studio
          </button>
          <button
            type="button"
            onClick={() => setInventoryModalOpen(true)}
            className="hover:text-white transition-colors whitespace-nowrap shrink-0"
          >
            Print Inventory{totalUnprintedNeeded > 0 ? ` (${totalUnprintedNeeded})` : ''}
          </button>
          <button
            type="button"
            onClick={() => setMapsModalOpen(true)}
            className="hover:text-white transition-colors whitespace-nowrap shrink-0"
          >
            Maps · {activeMap.name}
          </button>
          <button
            type="button"
            onClick={() => setSettingsModalOpen(true)}
            className="hover:text-white transition-colors whitespace-nowrap shrink-0"
          >
            Settings
          </button>
        </nav>

        {/* Zone 3: 1 Primary CTA */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setExportModalState({ open: true, tab: 'chunks' })}
            className="px-4 py-1.5 text-xs font-semibold text-[#0D0E11] bg-[#F59E0B] hover:bg-[#D97706] rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            Export 3MF / STL
          </button>
        </div>
      </header>

      {/* Main Studio Area */}
      <div className="flex-1 flex relative overflow-hidden">
        {/* Left Collapsible Block Library Palette (Hidden in First-Person Mode) */}
        {viewMode !== 'fp' && (
          <aside
            className={`relative z-20 bg-[#14161C] border-r border-white/[0.08] flex flex-col transition-all duration-200 shrink-0 ${
              paletteOpen ? 'w-[272px]' : 'w-0 border-r-0 overflow-hidden'
            }`}
          >
            <div className="p-3.5 border-b border-white/[0.08] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-white">Block Library</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      setAiModalState({ open: true, tab: 'block', roomBox: null })
                    }
                    className="px-2 py-1 text-[11px] font-medium bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 rounded flex items-center gap-1 transition-colors whitespace-nowrap"
                    title="Forge or kitbash a new Dungeon Block with Gemini"
                  >
                    <Sparkles className="w-3 h-3" />
                    <span>AI</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setDriveModalOpen(true)}
                    className="px-2 py-1 text-[11px] font-medium bg-[#222630] hover:bg-[#2C313E] text-[#E5E7EB] rounded flex items-center gap-1 transition-colors whitespace-nowrap"
                    title="Import STLs from Google Drive"
                  >
                    <FolderPlus className="w-3 h-3" />
                    <span>Drive</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => quickUploadRef.current?.click()}
                    className="px-2 py-1 text-[11px] font-medium bg-[#222630] hover:bg-[#2C313E] text-[#E5E7EB] rounded flex items-center gap-1 transition-colors whitespace-nowrap"
                    title="Upload local STL file"
                  >
                    <Upload className="w-3 h-3" />
                    <span>+STL</span>
                  </button>
                  <input
                    ref={quickUploadRef}
                    type="file"
                    accept=".stl,.STL"
                    multiple
                    className="hidden"
                    onChange={async (e) => {
                      const files = e.target.files;
                      if (!files) return;
                      for (const f of Array.from(files)) {
                        try {
                          const buf = await f.arrayBuffer();
                          await handleImportStlBuffer({
                            name: f.name.replace(/\.stl$/i, ''),
                            buffer: buf,
                            source: 'local',
                          });
                        } catch (err) {
                          console.error(err);
                        }
                      }
                      e.target.value = '';
                    }}
                  />
                </div>
              </div>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#6B7280] absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={catalogSearch}
                  onChange={(e) => setCatalogSearch(e.target.value)}
                  placeholder="Search blocks..."
                  className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-[#0D0E11] border border-white/10 rounded-md text-white placeholder-[#6B7280] focus:outline-none focus:border-[#F59E0B]"
                />
              </div>

              {/* Source filter segmented buttons */}
              <div className="grid grid-cols-4 gap-0.5 p-0.5 bg-[#0D0E11] rounded-md border border-white/[0.06] text-[11px]">
                {(
                  [
                    ['all', 'All'],
                    ['drive', 'Drive'],
                    ['local', 'Local'],
                    ['custom-base', 'Base'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setSourceFilter(key)}
                    className={`py-1 rounded text-center transition-colors ${
                      sourceFilter === key
                        ? 'bg-[#222630] text-white font-medium'
                        : 'text-[#8B93A1] hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Catalog List */}
            <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
              {isHydratingDb ? (
                <div className="space-y-2 p-2">
                  {[1, 2, 3, 4].map((i) => (
                    <div key={i} className="h-14 rounded-lg bg-white/[0.04] animate-pulse" />
                  ))}
                </div>
              ) : filteredCatalog.length === 0 ? (
                <div className="py-10 px-3 text-center text-xs text-[#8B93A1] space-y-3">
                  <p>
                    {blocks.length === 0
                      ? 'Your block library is empty. Import your Dungeon Blocks STLs from Google Drive or create a base grid.'
                      : 'No blocks match this filter.'}
                  </p>
                  <div className="flex flex-col gap-1.5">
                    <button
                      type="button"
                      onClick={() => setDriveModalOpen(true)}
                      className="w-full py-1.5 px-3 text-xs font-semibold bg-[#F59E0B] hover:bg-[#D97706] text-[#0D0E11] rounded-md transition-colors"
                    >
                      Browse Dungeon Blocks Drive
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setAiModalState({ open: true, tab: 'block', roomBox: null })
                      }
                      className="w-full py-1.5 px-3 text-xs font-medium bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 rounded-md transition-colors"
                    >
                      Forge Block with Gemini
                    </button>
                    <button
                      type="button"
                      onClick={() => setBaseModalOpen(true)}
                      className="w-full py-1.5 px-3 text-xs font-medium bg-[#222630] hover:bg-[#2C313E] text-white rounded-md transition-colors"
                    >
                      Open Base Studio
                    </button>
                  </div>
                </div>
              ) : (
                filteredCatalog.map((block) => {
                  const isActive = activeBlockId === block.id;
                  const used = usageByBlockId.get(block.id) || 0;
                  const owned = block.ownedPrintedCount || 0;
                  const needMore = Math.max(0, used - owned);
                  const thumbUrl = blockThumbUrls.get(block.id);

                  return (
                    <div
                      key={block.id}
                      onClick={() => {
                        setActiveBlockId(block.id);
                        if (toolMode === 'erase' || toolMode === 'select') {
                          setToolMode('paint');
                        }
                      }}
                      className={`group px-2.5 py-2 rounded-lg border cursor-pointer transition-colors flex items-center gap-2.5 ${
                        isActive
                          ? 'bg-amber-500/12 border-[#F59E0B]/60'
                          : 'bg-[#191C23] border-transparent hover:border-white/10'
                      }`}
                    >
                      {/* Accurate top-down STL part thumbnail */}
                      <div className="w-10 h-10 rounded-md bg-[#0D0E11] border border-white/10 shrink-0 overflow-hidden flex items-center justify-center">
                        {thumbUrl ? (
                          <img
                            src={thumbUrl}
                            alt={block.name}
                            className="w-full h-full object-contain"
                            draggable={false}
                          />
                        ) : (
                          <span
                            className="w-4 h-4 rounded-sm border border-white/20"
                            style={{ backgroundColor: block.color }}
                          />
                        )}
                      </div>

                      <div className="flex-1 min-w-0">
                        <div className="flex items-start justify-between gap-1.5">
                          <span className="text-xs font-medium text-white truncate">
                            {block.name}
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteCustomBlock(block.id);
                            }}
                            className="opacity-0 group-hover:opacity-100 p-0.5 text-[#6B7280] hover:text-red-400 transition-opacity shrink-0"
                            title="Remove block from library"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>

                        {/* Clean unboxed inline metadata */}
                        <div className="mt-1 flex items-center justify-between text-[11px] text-[#8B93A1] font-mono-tabular">
                          <span>
                            {block.cellsX}×{block.cellsZ} · {block.source === 'custom-base' ? 'base' : block.source}
                          </span>
                          <div
                            className="flex items-center gap-1"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <span
                              className={
                                needMore > 0
                                  ? 'text-[#F59E0B]'
                                  : used > 0
                                  ? 'text-emerald-400'
                                  : 'text-[#8B93A1]'
                              }
                              title="Owned printed stock / Used in map"
                            >
                              {owned}/{used}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleUpdateOwnedCount(block.id, Math.max(0, owned - 1))}
                              className="w-4 h-4 rounded bg-white/[0.06] hover:bg-white/[0.14] flex items-center justify-center text-white"
                              title="Decrease owned/printed count"
                            >
                              <Minus className="w-2.5 h-2.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleUpdateOwnedCount(block.id, owned + 1)}
                              className="w-4 h-4 rounded bg-white/[0.06] hover:bg-white/[0.14] flex items-center justify-center text-white"
                              title="Increase owned/printed count"
                            >
                              <Plus className="w-2.5 h-2.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Subtle Settings / Optional Drive Footer in Sidebar */}
            <button
              type="button"
              onClick={() => setSettingsModalOpen(true)}
              className="px-3.5 py-2.5 border-t border-white/[0.08] bg-[#121419] hover:bg-[#191C23] flex items-center justify-between gap-2 text-xs text-left transition-colors"
              title="Open Studio Settings & Optional Google Drive Connection"
            >
              <span className="text-[#8B93A1] truncate">
                {driveToken && user?.email ? `Drive · ${user.email}` : 'Local Vault · Settings'}
              </span>
              <Settings className="w-3.5 h-3.5 text-[#8B93A1] shrink-0" />
            </button>
          </aside>
        )}

        {/* Palette Collapse Handle */}
        {viewMode !== 'fp' && (
          <button
            type="button"
            onClick={() => setPaletteOpen((o) => !o)}
            className="absolute top-1/2 -translate-y-1/2 z-30 w-5 h-12 bg-[#15171C] hover:bg-[#1E222B] border border-white/10 rounded-r-md flex items-center justify-center text-[#9CA3AF] hover:text-white transition-all"
            style={{ left: paletteOpen ? 272 : 0 }}
            title={paletteOpen ? 'Collapse Block Library' : 'Expand Block Library'}
          >
            {paletteOpen ? (
              <ChevronLeft className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
          </button>
        )}

        {/* Primary Unobstructed 2D / 3D / First-Person Viewport */}
        <main className="flex-1 relative overflow-hidden">
          {viewMode === '2d' ? (
            <Viewport2D
              cellSizeMm={activeMap.cellSizeMm}
              floors={activeMap.floors}
              activeFloorId={activeFloor.id}
              floorVisibility={floorVisibility}
              placedBlocks={activeMap.placedBlocks}
              blockMap={blockMap}
              geometryMap={geometryMapRef.current}
              geometryVersion={geometryVersion}
              aceSlots={aceSlots}
              activeFilamentSlot={activeFilamentSlot}
              activeBlockId={activeBlockId}
              activeRotation={activeRotation}
              toolMode={toolMode}
              selectedBlockIds={selectedBlockIds}
              onPlaceCells={handlePlaceCells}
              onEraseCells={handleEraseCells}
              onSelectIds={handleSelectIds}
              onEyedropper={handleEyedropper}
              onFinishAiRoomBox={(box) =>
                setAiModalState({ open: true, tab: 'room', roomBox: box })
              }
            />
          ) : (
            <Viewport3D
              viewMode={viewMode}
              cellSizeMm={activeMap.cellSizeMm}
              floors={activeMap.floors}
              activeFloorId={activeFloor.id}
              floorVisibility={floorVisibility}
              explodedFactor={explodedFactor}
              placedBlocks={activeMap.placedBlocks}
              blockMap={blockMap}
              geometryMap={geometryMapRef.current}
              geometryVersion={geometryVersion}
              activeBlockId={activeBlockId}
              activeRotation={activeRotation}
              toolMode={toolMode}
              selectedBlockIds={selectedBlockIds}
              aceSlots={aceSlots}
              onPlaceCells={handlePlaceCells}
              onEraseCells={handleEraseCells}
              onSelectIds={handleSelectIds}
              onEyedropper={handleEyedropper}
              onChangeActiveFloor={setActiveFloorId}
            />
          )}

          {/* Contextual Selection Floating Action Bar */}
          {selectedBlockIds.size > 0 && viewMode !== 'fp' && (
            <div className="absolute top-4 left-1/2 -translate-x-1/2 z-20 px-4 py-2 rounded-xl bg-[#15171C] border border-amber-500/40 shadow-xl flex items-center gap-3 text-xs">
              <span className="font-mono-tabular font-semibold text-amber-200 whitespace-nowrap">
                {selectedBlockIds.size} selected
              </span>
              <span className="text-white/20">|</span>
              {/* Quick 4-Color ACE Pro Slot Assignment */}
              <div className="flex items-center gap-1" title="Assign Anycubic ACE Pro filament slot">
                {aceSlots.map((s) => (
                  <button
                    key={s.slot}
                    type="button"
                    onClick={() => handleApplySlotToSelected(s.slot)}
                    title={`Color selected with Slot ${s.slot}: ${s.name}`}
                    className="w-5 h-5 rounded-md border border-white/30 hover:scale-110 transition-transform flex items-center justify-center text-[10px] font-bold text-white shadow"
                    style={{ backgroundColor: s.color }}
                  >
                    {s.slot}
                  </button>
                ))}
              </div>
              <span className="text-white/20">|</span>
              <button
                type="button"
                onClick={() => setExportModalState({ open: true, tab: 'selection' })}
                className="px-2.5 py-1 bg-[#F59E0B] hover:bg-[#D97706] text-[#0D0E11] font-semibold rounded-md flex items-center gap-1.5 whitespace-nowrap"
              >
                <Combine className="w-3.5 h-3.5" />
                <span>Combine 3MF / STL</span>
              </button>
              <button
                type="button"
                onClick={handleRotateSelected}
                className="px-2 py-1 bg-[#222630] hover:bg-[#2C313E] text-white rounded-md flex items-center gap-1"
              >
                <RotateCw className="w-3.5 h-3.5" />
                <span>Rotate</span>
              </button>
              <button
                type="button"
                onClick={handleDeleteSelected}
                className="px-2 py-1 bg-red-500/15 hover:bg-red-500/25 text-red-300 rounded-md flex items-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete</span>
              </button>
              <button
                type="button"
                onClick={() => setSelectedBlockIds(new Set())}
                className="text-[#9CA3AF] hover:text-white ml-1"
              >
                Clear
              </button>
            </div>
          )}

          {/* Subtle Toast Feedback */}
          {saveToast && (
            <div className="pointer-events-none absolute top-16 left-1/2 -translate-x-1/2 z-30 px-3.5 py-2 rounded-lg bg-[#15171C] border border-emerald-500/40 text-xs text-emerald-300 shadow-lg">
              {saveToast}
            </div>
          )}

          {/* Unified Collapsible Bottom Control Dock (Solid surface, zero backdrop-blur over WebGL) */}
          <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center max-w-[95vw]">
            <button
              type="button"
              onClick={() => setDockOpen((v) => !v)}
              className="px-3 py-1 rounded-t-lg bg-[#15171C] border border-b-0 border-white/10 text-[11px] font-medium text-[#9CA3AF] hover:text-white flex items-center gap-1.5 transition-colors"
            >
              {dockOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
              <span>{dockOpen ? 'Hide Controls (H)' : 'Show Controls (H)'}</span>
            </button>

            {dockOpen && (
              <div className="px-3.5 py-2.5 rounded-xl bg-[#15171C] border border-white/10 shadow-2xl flex flex-wrap items-center justify-center gap-3">
                {/* 1. Viewport Mode Switcher: 2D | 3D | First-Person */}
                <div className="flex items-center gap-0.5 p-0.5 bg-[#0D0E11] rounded-lg border border-white/[0.06]">
                  {(
                    [
                      { id: '2d', label: '2D Grid', icon: Grid2x2 },
                      { id: '3d', label: '3D View', icon: Box },
                      { id: 'fp', label: 'First-Person', icon: Compass },
                    ] as const
                  ).map(({ id, label, icon: Icon }) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setViewMode(id)}
                      className={`px-2.5 py-1.5 text-xs font-medium rounded-md flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                        viewMode === id
                          ? 'bg-[#F59E0B] text-[#0D0E11] font-semibold'
                          : 'text-[#9CA3AF] hover:text-white'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>

                {viewMode !== 'fp' && (
                  <>
                    <div className="h-5 w-px bg-white/10 hidden sm:block" />

                    {/* 2. Fast Build Tools */}
                    <div className="flex items-center gap-0.5 p-0.5 bg-[#0D0E11] rounded-lg border border-white/[0.06]">
                      {(
                        [
                          { id: 'paint', label: 'Paint', icon: Paintbrush },
                          { id: 'rect', label: 'Room', icon: Square },
                          { id: 'line', label: 'Wall', icon: Minus },
                          { id: 'ai-room', label: 'AI Room', icon: Sparkles },
                          { id: 'select', label: 'Select', icon: MousePointer2 },
                          { id: 'erase', label: 'Erase', icon: Eraser },
                          { id: 'eyedropper', label: 'Pick', icon: Pipette },
                        ] as const
                      ).map(({ id, label, icon: Icon }) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => {
                            if (id === 'ai-room' && viewMode !== '2d') {
                              setViewMode('2d');
                              flashToast('Drag a box on the 2D grid to build a room with Gemini');
                            }
                            setToolMode(id);
                          }}
                          title={
                            id === 'ai-room'
                              ? 'AI Room Draw — Drag a box on the 2D grid to generate a room with Gemini'
                              : label
                          }
                          className={`px-2 py-1.5 text-xs rounded-md flex items-center gap-1 transition-colors whitespace-nowrap ${
                            toolMode === id
                              ? id === 'ai-room'
                                ? 'bg-amber-500/20 text-amber-200 font-semibold border border-amber-500/40'
                                : 'bg-[#222630] text-white font-medium'
                              : id === 'ai-room'
                              ? 'text-amber-300/80 hover:text-amber-200'
                              : 'text-[#9CA3AF] hover:text-white'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5" />
                          <span className="hidden xl:inline">{label}</span>
                        </button>
                      ))}
                    </div>

                    {/* 3. Rotate + Undo / Redo */}
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          setActiveRotation((r) => (((r + 1) % 4) as 0 | 1 | 2 | 3))
                        }
                        className="px-2.5 py-1.5 text-xs font-mono-tabular bg-[#0D0E11] hover:bg-[#1E222B] border border-white/10 rounded-lg text-white flex items-center gap-1.5 whitespace-nowrap"
                        title="Rotate block 90 degrees (R)"
                      >
                        <RotateCw className="w-3.5 h-3.5 text-[#F59E0B]" />
                        <span>{activeRotation * 90}°</span>
                      </button>
                      <button
                        type="button"
                        disabled={undoStack.length === 0}
                        onClick={handleUndo}
                        className="p-1.5 bg-[#0D0E11] hover:bg-[#1E222B] border border-white/10 rounded-lg text-[#D1D5DB] disabled:opacity-35"
                        title="Undo (Ctrl+Z)"
                      >
                        <Undo2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={redoStack.length === 0}
                        onClick={handleRedo}
                        className="p-1.5 bg-[#0D0E11] hover:bg-[#1E222B] border border-white/10 rounded-lg text-[#D1D5DB] disabled:opacity-35"
                        title="Redo (Ctrl+Y)"
                      >
                        <Redo2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="h-5 w-px bg-white/10 hidden sm:block" />

                    {/* 4. Anycubic ACE Pro 4-Color Spool Picker */}
                    <div className="flex items-center gap-1.5">
                      <div
                        className="flex items-center gap-1 px-1.5 py-1 bg-[#0D0E11] rounded-lg border border-white/[0.06]"
                        title="Active Anycubic ACE Pro 4-Color Spool"
                      >
                        {aceSlots.map((s) => (
                          <button
                            key={s.slot}
                            type="button"
                            onClick={() => setActiveFilamentSlot(s.slot)}
                            title={`ACE Slot ${s.slot}: ${s.name}`}
                            className={`w-5 h-5 rounded-md flex items-center justify-center text-[10px] font-bold text-white transition-all ${
                              activeFilamentSlot === s.slot
                                ? 'ring-2 ring-[#F59E0B] ring-offset-1 ring-offset-[#0D0E11] scale-105'
                                : 'opacity-70 hover:opacity-100'
                            }`}
                            style={{ backgroundColor: s.color }}
                          >
                            {s.slot}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="h-5 w-px bg-white/10 hidden sm:block" />

                    {/* 5. Multi-Floor Selector & Visibility */}
                    <div className="flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
                      <select
                        value={activeFloor.id}
                        onChange={(e) => setActiveFloorId(e.target.value)}
                        className="bg-[#0D0E11] border border-white/10 rounded-lg px-2 py-1.5 text-xs text-white focus:outline-none focus:border-[#F59E0B]"
                        aria-label="Active dungeon floor"
                      >
                        {activeMap.floors.map((fl) => (
                          <option key={fl.id} value={fl.id}>
                            {fl.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={handleAddFloor}
                        className="p-1.5 bg-[#0D0E11] hover:bg-[#1E222B] border border-white/10 rounded-lg text-white"
                        title="Add new floor above"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={activeMap.floors.length <= 1}
                        onClick={handleRemoveActiveFloor}
                        className={`px-1.5 py-1.5 rounded-lg border text-xs flex items-center gap-1 transition-colors disabled:opacity-30 disabled:cursor-not-allowed ${
                          confirmRemoveFloorId === activeFloor.id
                            ? 'bg-red-500/25 border-red-400/70 text-red-200 font-semibold'
                            : 'bg-[#0D0E11] hover:bg-red-500/15 border-white/10 hover:border-red-500/40 text-[#9CA3AF] hover:text-red-300'
                        }`}
                        title={
                          activeMap.floors.length <= 1
                            ? 'Cannot remove the only floor'
                            : confirmRemoveFloorId === activeFloor.id
                            ? `Click again to delete ${activeFloor.name} and its blocks`
                            : `Remove ${activeFloor.name}`
                        }
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        {confirmRemoveFloorId === activeFloor.id && (
                          <span className="text-[11px] whitespace-nowrap">Confirm</span>
                        )}
                      </button>

                      {/* Per-floor Story Height Stepper (mm) */}
                      <div
                        className="flex items-center bg-[#0D0E11] border border-white/10 rounded-lg overflow-hidden"
                        title="Adjust active floor story height (mm)"
                      >
                        <button
                          type="button"
                          onClick={() => handleAdjustActiveFloorHeight(-5)}
                          className="px-1.5 py-1.5 text-[#9CA3AF] hover:text-white hover:bg-[#1E222B] transition-colors"
                          title="Decrease floor height by 5 mm"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <span className="px-1.5 text-[11px] font-mono-tabular text-[#D1D5DB] whitespace-nowrap select-none">
                          {Math.round(activeFloor.heightMm)}mm
                        </span>
                        <button
                          type="button"
                          onClick={() => handleAdjustActiveFloorHeight(5)}
                          className="px-1.5 py-1.5 text-[#9CA3AF] hover:text-white hover:bg-[#1E222B] transition-colors"
                          title="Increase floor height by 5 mm"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>

                      <select
                        value={floorVisibility}
                        onChange={(e) =>
                          setFloorVisibility(e.target.value as FloorVisibilityMode)
                        }
                        className="bg-[#0D0E11] border border-white/10 rounded-lg px-2 py-1.5 text-xs text-[#D1D5DB] focus:outline-none focus:border-[#F59E0B]"
                        aria-label="Multi-floor display mode"
                      >
                        <option value="active">Active Only</option>
                        <option value="ghost-below">Ghost Below</option>
                        <option value="stack">Stack Up To Active</option>
                        <option value="exploded">Exploded Stack</option>
                      </select>

                      {floorVisibility === 'exploded' && viewMode === '3d' && (
                        <input
                          type="range"
                          min={0.15}
                          max={2.0}
                          step={0.05}
                          value={explodedFactor}
                          onChange={(e) => setExplodedFactor(Number(e.target.value))}
                          className="w-20 accent-[#F59E0B]"
                          title="Exploded floor separation"
                        />
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </main>
      </div>

      {/* Modals */}
      <DriveBrowserModal
        isOpen={driveModalOpen}
        onClose={() => setDriveModalOpen(false)}
        accessToken={driveToken}
        sharedFolderId={sharedFolderId}
        onChangeSharedFolderId={handleChangeSharedFolderId}
        onReconnectDrive={handleReconnectDrive}
        existingBlocks={blocks}
        onImportStlBuffer={handleImportStlBuffer}
      />

      <BaseStudioModal
        isOpen={baseModalOpen}
        onClose={() => setBaseModalOpen(false)}
        cellSizeMm={activeMap.cellSizeMm}
        activeFloorName={activeFloor.name}
        activeFloorBlocks={activeFloorBlocks}
        blocks={blocks}
        blockMap={blockMap}
        geometryMap={geometryMapRef.current}
        geometryVersion={geometryVersion}
        activeBaseConfig={activeBaseConfig}
        onChangeActiveBaseConfig={setActiveBaseConfig}
        onOpenDriveBrowser={() => {
          setBaseModalOpen(false);
          setDriveModalOpen(true);
        }}
        onImportTemplateStl={handleImportStlBuffer}
        onSyncMapCellSize={handleSyncMapCellSize}
        onSaveBaseToLibrary={handleSaveCustomBaseToLibrary}
      />

      <InventoryModal
        isOpen={inventoryModalOpen}
        onClose={() => setInventoryModalOpen(false)}
        blocks={blocks}
        placedBlocks={activeMap.placedBlocks}
        onUpdateOwnedCount={handleUpdateOwnedCount}
        onOpenExportUnprinted={() => setExportModalState({ open: true, tab: 'unprinted' })}
      />

      <ExportModal
        isOpen={exportModalState.open}
        initialTab={exportModalState.tab}
        onClose={() => setExportModalState((prev) => ({ ...prev, open: false }))}
        mapName={activeMap.name}
        cellSizeMm={activeMap.cellSizeMm}
        floors={activeMap.floors}
        activeFloorId={activeFloor.id}
        placedBlocks={activeMap.placedBlocks}
        selectedBlockIds={selectedBlockIds}
        blockMap={blockMap}
        geometryMap={geometryMapRef.current}
        activeBaseConfig={activeBaseConfig}
        aceSlots={aceSlots}
      />

      <MapsModal
        isOpen={mapsModalOpen}
        onClose={() => setMapsModalOpen(false)}
        maps={maps}
        activeMapId={activeMap.id}
        onSelectMap={(id) => {
          const found = maps.find((m) => m.id === id);
          if (found) {
            setActiveMapId(found.id);
            setActiveFloorId(found.floors[0]?.id || 'floor-1');
            setSelectedBlockIds(new Set());
            setUndoStack([]);
            setRedoStack([]);
          }
        }}
        onCreateMap={(name) => {
          const flId = makeSafeId('floor');
          const created: DungeonMap = {
            id: makeSafeId('map'),
            name,
            cellSizeMm: activeMap.cellSizeMm,
            floors: [
              {
                id: flId,
                name: 'Floor 1 · Ground',
                levelIndex: 0,
                heightMm: DUNGEON_BLOCKS_SPEC.defaultFloorHeightMm,
              },
            ],
            placedBlocks: [],
            updatedAt: Date.now(),
          };
          setMaps((prev) => [created, ...prev]);
          setActiveMapId(created.id);
          setActiveFloorId(flId);
          setSelectedBlockIds(new Set());
          saveMapRecord(created).catch(() => {});
          flashToast(`Created "${name}"`);
        }}
        onDuplicateMap={(src) => {
          const copy: DungeonMap = {
            ...src,
            id: makeSafeId('map'),
            name: `${src.name} (Copy)`,
            updatedAt: Date.now(),
          };
          setMaps((prev) => [copy, ...prev]);
          setActiveMapId(copy.id);
          setActiveFloorId(copy.floors[0]?.id || 'floor-1');
          saveMapRecord(copy).catch(() => {});
        }}
        onDeleteMap={(id) => {
          setMaps((prev) => {
            const next = prev.filter((m) => m.id !== id);
            if (activeMap.id === id && next.length > 0) {
              setActiveMapId(next[0].id);
              setActiveFloorId(next[0].floors[0]?.id || 'floor-1');
            }
            return next;
          });
          deleteMapRecord(id).catch(() => {});
        }}
      />

      <SettingsModal
        isOpen={settingsModalOpen}
        onClose={() => setSettingsModalOpen(false)}
        user={user}
        isDriveConnected={Boolean(driveToken)}
        isSigningIn={isLoggingIn}
        authNotice={authNotice}
        sharedFolderId={sharedFolderId}
        onChangeSharedFolderId={handleChangeSharedFolderId}
        onConnectDrive={handleLogin}
        onDisconnectDrive={handleSignOut}
        onOpenDriveBrowser={() => setDriveModalOpen(true)}
        cellSizeMm={activeMap.cellSizeMm}
        onChangeCellSizeMm={handleSyncMapCellSize}
        aceSlots={aceSlots}
        onChangeAceSlot={handleChangeAceSlot}
      />

      <AiRoomModal
        isOpen={aiModalState.open}
        initialTab={aiModalState.tab}
        roomBox={aiModalState.roomBox}
        activeFloorName={activeFloor.name}
        cellSizeMm={activeMap.cellSizeMm}
        blocks={blocks}
        geometryMap={geometryMapRef.current}
        aceSlots={aceSlots}
        onClose={() => setAiModalState((prev) => ({ ...prev, open: false }))}
        onApplyRoomPlan={handleApplyAiRoomPlan}
        onSaveForgedBlock={handleSaveForgedBlock}
      />
    </div>
  );
}
