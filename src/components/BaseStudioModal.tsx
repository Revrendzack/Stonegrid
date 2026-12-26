import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  Check,
  Download,
  FileBox,
  FolderPlus,
  Plus,
  Printer,
  RotateCcw,
  Ruler,
  Upload,
  X,
} from 'lucide-react';
import type {
  BaseGeneratorConfig,
  BlockDefinition,
  DungeonBlocksSystem,
  PlacedBlock,
} from '../types/dungeon';
import {
  buildCustomBaseGeometry,
  buildTiledTemplateBaseGeometry,
  DEFAULT_BASE_CONFIG,
  DUNGEON_BLOCKS_SPEC,
  type BaseFootprintCell,
} from '../engine/baseGenerator';
import { exportGeometryToStl } from '../engine/stlEngine';

interface BaseStudioModalProps {
  isOpen: boolean;
  onClose: () => void;
  cellSizeMm: number;
  activeFloorName: string;
  activeFloorBlocks: PlacedBlock[];
  blocks: BlockDefinition[];
  blockMap: Map<string, BlockDefinition>;
  geometryMap: Map<string, THREE.BufferGeometry>;
  geometryVersion: number;
  activeBaseConfig: BaseGeneratorConfig;
  onChangeActiveBaseConfig: (config: BaseGeneratorConfig) => void;
  onOpenDriveBrowser: () => void;
  onImportTemplateStl: (params: {
    name: string;
    buffer: ArrayBuffer;
    source: 'local';
  }) => Promise<string>;
  onSyncMapCellSize: (cellSizeMm: number) => void;
  onSaveBaseToLibrary: (
    config: BaseGeneratorConfig,
    generatedGeometry: THREE.BufferGeometry,
    footprintCells?: BaseFootprintCell[]
  ) => Promise<void>;
}

export const BaseStudioModal: React.FC<BaseStudioModalProps> = ({
  isOpen,
  onClose,
  cellSizeMm,
  activeFloorName,
  activeFloorBlocks,
  blocks,
  blockMap,
  geometryMap,
  geometryVersion,
  activeBaseConfig,
  onChangeActiveBaseConfig,
  onOpenDriveBrowser,
  onImportTemplateStl,
  onSyncMapCellSize,
  onSaveBaseToLibrary,
}) => {
  const [config, setConfig] = useState<BaseGeneratorConfig>({
    ...DEFAULT_BASE_CONFIG,
    ...activeBaseConfig,
    sourceType: activeBaseConfig.sourceType ?? 'parametric',
    systemType: activeBaseConfig.systemType ?? 'original',
    chamferMm: activeBaseConfig.chamferMm ?? DUNGEON_BLOCKS_SPEC.chamferMm,
    wallOverlapMm: activeBaseConfig.wallOverlapMm ?? 0,
    interlockNotches: false,
    magnetHoles: false,
    cellSizeMm: cellSizeMm || DUNGEON_BLOCKS_SPEC.cellPitchMm,
  });
  const [isSaving, setIsSaving] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const previewRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Eligible imported STL templates (Drive or Local meshes)
  const stlCandidates = useMemo(() => {
    const imported = blocks.filter(
      (b) => (b.source === 'drive' || b.source === 'local') && geometryMap.has(b.id)
    );
    return [...imported].sort((a, b) => {
      const aIsBase = a.category === 'base' || /base|grid|tray|frame|lock/i.test(a.name) ? 0 : 1;
      const bIsBase = b.category === 'base' || /base|grid|tray|frame|lock/i.test(b.name) ? 0 : 1;
      return aIsBase - bIsBase || b.createdAt - a.createdAt;
    });
  }, [blocks, geometryMap, geometryVersion]);

  useEffect(() => {
    if (!isOpen) return;
    setExportNotice(null);
    setUploadError(null);
    setConfig((prev) => {
      const hasValidTemplate =
        prev.templateBlockId && stlCandidates.some((c) => c.id === prev.templateBlockId);
      const defaultTemplateId = hasValidTemplate
        ? prev.templateBlockId
        : stlCandidates[0]?.id;
      return {
        ...prev,
        cellSizeMm,
        templateBlockId: defaultTemplateId,
      };
    });
  }, [isOpen, cellSizeMm, stlCandidates]);

  // Keep parent's activeBaseConfig synced in an effect (never inside a setState updater)
  const updateConfig = (updater: (prev: BaseGeneratorConfig) => BaseGeneratorConfig) => {
    setConfig(updater);
  };

  useEffect(() => {
    onChangeActiveBaseConfig(config);
  }, [config, onChangeActiveBaseConfig]);

  // Include XL block spans (e.g. 3x3) so Hybrid footprint bases carve 97mm XL bays + 27mm Original pockets
  const footprintCells = useMemo<BaseFootprintCell[]>(() => {
    return activeFloorBlocks.map((b) => {
      const def = blockMap.get(b.blockId);
      const rawSpanX = def?.cellsX || 1;
      const rawSpanZ = def?.cellsZ || 1;
      const rotated = b.rotation % 2 === 1;
      return {
        gx: b.gx,
        gz: b.gz,
        spanX: rotated ? rawSpanZ : rawSpanX,
        spanZ: rotated ? rawSpanX : rawSpanZ,
      };
    });
  }, [activeFloorBlocks, blockMap]);

  const xlCountOnFloor = useMemo(
    () => footprintCells.filter((c) => (c.spanX || 1) >= 3 || (c.spanZ || 1) >= 3).length,
    [footprintCells]
  );

  const selectedTemplateBlock = useMemo(
    () => stlCandidates.find((b) => b.id === config.templateBlockId) || null,
    [stlCandidates, config.templateBlockId]
  );

  const selectedTemplateGeometry = useMemo(
    () => (config.templateBlockId ? geometryMap.get(config.templateBlockId) || null : null),
    [config.templateBlockId, geometryMap, geometryVersion]
  );

  const generated = useMemo(() => {
    if (!isOpen) return null;
    const effectiveMode =
      config.mode === 'footprint' && footprintCells.length > 0 ? 'footprint' : 'grid';
    const nextCfg: BaseGeneratorConfig = { ...config, mode: effectiveMode };

    if (config.sourceType === 'stl-template') {
      if (!selectedTemplateGeometry) return null;
      return buildTiledTemplateBaseGeometry(
        selectedTemplateGeometry,
        nextCfg,
        effectiveMode === 'footprint' ? footprintCells : undefined
      );
    }

    return buildCustomBaseGeometry(
      nextCfg,
      effectiveMode === 'footprint' ? footprintCells : undefined
    );
  }, [isOpen, config, footprintCells, selectedTemplateGeometry]);

  // Dispose preview geometry when replaced
  useEffect(() => {
    return () => {
      generated?.geometry.dispose();
    };
  }, [generated]);

  // Embedded Three.js 3D preview of generated custom base
  useEffect(() => {
    if (!isOpen || !previewRef.current || !generated) return;
    const mount = previewRef.current;
    const w = mount.clientWidth || 440;
    const h = mount.clientHeight || 360;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#0E1015');

    const camera = new THREE.PerspectiveCamera(42, w / h, 1, 3500);
    const maxDim = Math.max(generated.widthMm, generated.depthMm, 60);
    camera.position.set(maxDim * 0.92, maxDim * 0.85, maxDim * 0.92);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(w, h);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    mount.innerHTML = '';
    mount.appendChild(renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envTarget.texture;
    pmrem.dispose();

    const hemi = new THREE.HemisphereLight('#d6e4ff', '#2b2520', 0.95);
    scene.add(hemi);
    const key = new THREE.DirectionalLight('#fff2df', 1.65);
    key.position.set(160, 240, 140);
    scene.add(key);

    const mat = new THREE.MeshStandardMaterial({
      color: '#4b5563',
      roughness: 0.58,
      metalness: 0.16,
    });
    const mesh = new THREE.Mesh(generated.geometry, mat);
    scene.add(mesh);

    // Kobra 3 250x250mm reference build plate outline
    const bedOutline = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-125, 0.1, -125),
        new THREE.Vector3(125, 0.1, -125),
        new THREE.Vector3(125, 0.1, 125),
        new THREE.Vector3(-125, 0.1, 125),
      ]),
      new THREE.LineBasicMaterial({
        color:
          generated.widthMm <= DUNGEON_BLOCKS_SPEC.kobra3BedXMm &&
          generated.depthMm <= DUNGEON_BLOCKS_SPEC.kobra3BedZMm
            ? '#10b981'
            : '#ef4444',
        transparent: true,
        opacity: 0.45,
      })
    );
    scene.add(bedOutline);

    const grid = new THREE.GridHelper(Math.max(maxDim * 1.8, 250), 16, '#374151', '#1b202a');
    grid.position.y = -0.2;
    scene.add(grid);

    const domEl = renderer.domElement;
    const rawSetCapture = domEl.setPointerCapture?.bind(domEl);
    if (rawSetCapture) {
      domEl.setPointerCapture = (pointerId: number) => {
        try {
          rawSetCapture(pointerId);
        } catch {
          // Ignore InvalidStateError for inactive or synthetic pointer IDs
        }
      };
    }
    const rawReleaseCapture = domEl.releasePointerCapture?.bind(domEl);
    if (rawReleaseCapture) {
      domEl.releasePointerCapture = (pointerId: number) => {
        try {
          if (domEl.hasPointerCapture?.(pointerId)) {
            rawReleaseCapture(pointerId);
          }
        } catch {
          // Ignore InvalidStateError on pointer release
        }
      };
    }

    const controls = new OrbitControls(camera, domEl);
    controls.enableDamping = false;
    controls.target.set(0, generated.heightMm / 2, 0);
    controls.update();

    let rafId = 0;
    const render = () => {
      rafId = requestAnimationFrame(() => {
        controls.update();
        renderer.render(scene, camera);
      });
    };
    controls.addEventListener('change', render);
    render();

    return () => {
      cancelAnimationFrame(rafId);
      controls.removeEventListener('change', render);
      controls.dispose();
      mat.dispose();
      bedOutline.geometry.dispose();
      (bedOutline.material as THREE.Material).dispose();
      envTarget.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === mount) {
        mount.removeChild(renderer.domElement);
      }
    };
  }, [isOpen, generated]);

  if (!isOpen) return null;

  const handleUploadTemplateFile = async (file: File | undefined) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.stl')) {
      setUploadError('Please select a valid .stl file.');
      return;
    }
    setUploadError(null);
    setIsUploading(true);
    try {
      const buffer = await file.arrayBuffer();
      const baseName = file.name.replace(/\.stl$/i, '');
      const newBlockId = await onImportTemplateStl({
        name: baseName,
        buffer,
        source: 'local',
      });
      updateConfig((prev) => ({
        ...prev,
        sourceType: 'stl-template',
        templateBlockId: newBlockId,
        name: `${prev.cellsX}x${prev.cellsZ} ${baseName}`,
      }));
      setExportNotice(`Loaded "${baseName}.stl" as your base cell template.`);
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : 'Could not parse that STL file.'
      );
    } finally {
      setIsUploading(false);
    }
  };

  const handleSelectSystem = (system: DungeonBlocksSystem) => {
    if (system === 'original') {
      updateConfig((prev) => ({
        ...prev,
        sourceType: 'parametric',
        systemType: 'original',
        mode: 'grid',
        cellsX: Math.min(7, Math.max(1, prev.cellsX)),
        cellsZ: Math.min(7, Math.max(1, prev.cellsZ)),
        name: `${Math.min(7, Math.max(1, prev.cellsX))}x${Math.min(7, Math.max(1, prev.cellsZ))} Original Dungeon Blocks Grid`,
      }));
    } else if (system === 'xl') {
      updateConfig((prev) => ({
        ...prev,
        sourceType: 'parametric',
        systemType: 'xl',
        mode: 'grid',
        cellsX: Math.min(2, Math.max(1, prev.cellsX > 3 ? 2 : prev.cellsX)),
        cellsZ: Math.min(2, Math.max(1, prev.cellsZ > 3 ? 2 : prev.cellsZ)),
        name: `${Math.min(2, Math.max(1, prev.cellsX > 3 ? 2 : prev.cellsX))}x${Math.min(2, Math.max(1, prev.cellsZ > 3 ? 2 : prev.cellsZ))} XL Dungeon Blocks Grid`,
      }));
    } else {
      updateConfig((prev) => ({
        ...prev,
        sourceType: 'parametric',
        systemType: 'hybrid',
        mode: footprintCells.length > 0 ? 'footprint' : 'grid',
        name: `${activeFloorName} Hybrid Base Grid`,
      }));
    }
  };

  const handleResetOfficialSpec = () => {
    updateConfig((prev) => ({
      ...prev,
      cellSizeMm: DUNGEON_BLOCKS_SPEC.cellPitchMm,
      lipHeightMm: DUNGEON_BLOCKS_SPEC.gridHeightMm,
      wallThicknessMm: DUNGEON_BLOCKS_SPEC.outerWallMm,
      chamferMm: DUNGEON_BLOCKS_SPEC.chamferMm,
      floorThicknessMm: 0,
      undersideCutouts: true,
      interlockNotches: false,
      magnetHoles: false,
    }));
    onSyncMapCellSize(DUNGEON_BLOCKS_SPEC.cellPitchMm);
    setExportNotice('Reset to exact measured Dungeon Blocks dimensions (35.0mm pitch · 13.754mm height).');
  };

  const handleDownloadStl = () => {
    if (!generated) return;
    const safeName =
      config.name.trim().replace(/[^a-zA-Z0-9_-]+/g, '_') || 'dungeon_blocks_base';
    const bytes = exportGeometryToStl(generated.geometry, `${safeName}.stl`);
    setExportNotice(
      `Downloaded ${safeName}.stl (${(bytes / 1024).toFixed(1)} KB · Anycubic Kobra 3 Z-up mm)`
    );
  };

  const handleSaveToLibrary = async () => {
    if (!generated) return;
    setIsSaving(true);
    try {
      await onSaveBaseToLibrary(
        config,
        generated.geometry,
        config.mode === 'footprint' && footprintCells.length > 0 ? footprintCells : undefined
      );
      setExportNotice(`Saved "${config.name}" to your block catalog & SQLite vault.`);
    } finally {
      setIsSaving(false);
    }
  };

  const isTemplateMode = config.sourceType === 'stl-template';
  const systemType: DungeonBlocksSystem = config.systemType ?? 'original';
  const fitsKobra3 =
    !generated ||
    (generated.widthMm <= DUNGEON_BLOCKS_SPEC.kobra3BedXMm &&
      generated.depthMm <= DUNGEON_BLOCKS_SPEC.kobra3BedZMm);

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-5xl max-h-[90vh] bg-[#15171C] border border-white/10 rounded-xl flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/[0.08] flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-white">
              Dungeon Blocks Base Studio
            </h2>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              Measured from your official STLs — 35.0mm Original (1×1), 105.0mm XL (3×3), and Hybrid frames sized for your Anycubic Kobra 3.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-[#9CA3AF] hover:text-white rounded-lg hover:bg-white/[0.06]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body: 2-Column Split */}
        <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 overflow-y-auto">
          {/* Controls */}
          <div className="lg:col-span-5 p-6 border-b lg:border-b-0 lg:border-r border-white/[0.08] space-y-5 overflow-y-auto">
            {/* Source Switcher: Official Dungeon Blocks Spec vs Custom STL Template */}
            <div>
              <label className="block text-xs font-medium text-[#9CA3AF] mb-1.5">
                Base Generator Source
              </label>
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-[#0D0E11] rounded-lg border border-white/[0.06]">
                <button
                  type="button"
                  onClick={() =>
                    updateConfig((prev) => ({ ...prev, sourceType: 'parametric' }))
                  }
                  className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
                    !isTemplateMode
                      ? 'bg-[#F59E0B] text-[#0D0E11] font-semibold'
                      : 'text-[#9CA3AF] hover:text-white'
                  }`}
                >
                  Official DB Spec
                </button>
                <button
                  type="button"
                  onClick={() =>
                    updateConfig((prev) => ({ ...prev, sourceType: 'stl-template' }))
                  }
                  className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
                    isTemplateMode
                      ? 'bg-[#F59E0B] text-[#0D0E11] font-semibold'
                      : 'text-[#9CA3AF] hover:text-white'
                  }`}
                >
                  Tile Imported STL
                </button>
              </div>
            </div>

            {/* Official Dungeon Blocks System Selector */}
            {!isTemplateMode && (
              <div className="space-y-2">
                <label className="block text-xs font-medium text-[#9CA3AF]">
                  Dungeon Blocks System
                </label>
                <div className="grid grid-cols-3 gap-1.5 p-1 bg-[#0D0E11] rounded-lg border border-white/[0.06]">
                  <button
                    type="button"
                    onClick={() => handleSelectSystem('original')}
                    className={`py-1.5 px-2 text-xs font-medium rounded-md transition-colors ${
                      systemType === 'original'
                        ? 'bg-[#222630] text-white'
                        : 'text-[#9CA3AF] hover:text-white'
                    }`}
                  >
                    Original 1×1
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectSystem('xl')}
                    className={`py-1.5 px-2 text-xs font-medium rounded-md transition-colors ${
                      systemType === 'xl'
                        ? 'bg-[#222630] text-white'
                        : 'text-[#9CA3AF] hover:text-white'
                    }`}
                  >
                    XL 3×3
                  </button>
                  <button
                    type="button"
                    disabled={footprintCells.length === 0}
                    onClick={() => handleSelectSystem('hybrid')}
                    className={`py-1.5 px-2 text-xs font-medium rounded-md transition-colors disabled:opacity-40 ${
                      systemType === 'hybrid'
                        ? 'bg-[#222630] text-white'
                        : 'text-[#9CA3AF] hover:text-white'
                    }`}
                  >
                    Hybrid Floor
                  </button>
                </div>
                <p className="text-[11px] text-[#6B7280] leading-relaxed">
                  {systemType === 'original' &&
                    '35.0mm pockets (27mm shaft -> 31mm beveled mouth). Standard 3×3 grid is 105×105×13.75mm.'}
                  {systemType === 'xl' &&
                    '105.0mm open bays (97mm shaft -> 101mm beveled mouth). Same outer footprint as 3×3 Original, built for XL blocks.'}
                  {systemType === 'hybrid' &&
                    `Matches "${activeFloorName}" (${footprintCells.length} blocks${
                      xlCountOnFloor > 0 ? `, incl. ${xlCountOnFloor} XL` : ''
                    }) — carves 97mm bays for XL blocks & 27mm pockets for 1×1 blocks.`}
                </p>
              </div>
            )}

            {/* Template STL Picker & Upload */}
            {isTemplateMode && (
              <div className="space-y-3 p-3.5 rounded-lg bg-[#101217] border border-white/[0.08]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white">
                    Base Cell STL Template
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenDriveBrowser();
                    }}
                    className="text-[11px] text-[#F59E0B] hover:text-amber-300 flex items-center gap-1"
                  >
                    <FolderPlus className="w-3.5 h-3.5" />
                    <span>Pick from Drive</span>
                  </button>
                </div>

                {stlCandidates.length > 0 && (
                  <select
                    value={config.templateBlockId || ''}
                    onChange={(e) => {
                      const chosen = stlCandidates.find((c) => c.id === e.target.value);
                      updateConfig((prev) => ({
                        ...prev,
                        templateBlockId: e.target.value,
                        name: chosen
                          ? `${prev.cellsX}x${prev.cellsZ} ${chosen.name}`
                          : prev.name,
                      }));
                    }}
                    className="w-full px-3 py-2 text-xs bg-[#0D0E11] border border-white/10 rounded-lg text-white focus:outline-none focus:border-[#F59E0B]"
                  >
                    {stlCandidates.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.widthMm}×{b.depthMm}×{b.heightMm}mm)
                      </option>
                    ))}
                  </select>
                )}

                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDraggingFile(true);
                  }}
                  onDragLeave={() => setIsDraggingFile(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDraggingFile(false);
                    handleUploadTemplateFile(e.dataTransfer.files?.[0]);
                  }}
                  className={`p-3 rounded-lg border border-dashed text-center transition-colors ${
                    isDraggingFile
                      ? 'border-[#F59E0B] bg-amber-500/10'
                      : 'border-white/15 bg-[#0D0E11]'
                  }`}
                >
                  <button
                    type="button"
                    disabled={isUploading}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-white hover:text-[#F59E0B]"
                  >
                    <Upload className="w-3.5 h-3.5 text-[#F59E0B]" />
                    <span>
                      {isUploading
                        ? 'Importing STL...'
                        : 'Upload a Base Grid .STL to tile'}
                    </span>
                  </button>
                  <p className="text-[11px] text-[#6B7280] mt-1">
                    Saves to your SQLite vault and tiles into any size below
                  </p>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".stl,.STL"
                    className="hidden"
                    onChange={(e) => {
                      handleUploadTemplateFile(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                </div>

                {uploadError && (
                  <p className="text-xs text-red-400">{uploadError}</p>
                )}

                {selectedTemplateBlock && (
                  <div className="space-y-3 pt-2 border-t border-white/[0.06]">
                    <div className="flex items-center justify-between text-[11px] text-[#9CA3AF] font-mono-tabular">
                      <span>Template cell size</span>
                      <span className="text-white">
                        {selectedTemplateBlock.widthMm} × {selectedTemplateBlock.depthMm} ×{' '}
                        {selectedTemplateBlock.heightMm} mm
                      </span>
                    </div>

                    <div>
                      <div className="flex justify-between text-xs mb-1">
                        <span className="text-[#9CA3AF]">Shared Wall Overlap</span>
                        <span className="font-mono-tabular text-white">
                          {(config.wallOverlapMm ?? 0).toFixed(1)} mm
                        </span>
                      </div>
                      <input
                        type="range"
                        min={-2.0}
                        max={8.0}
                        step={0.1}
                        value={config.wallOverlapMm ?? 0}
                        onChange={(e) =>
                          updateConfig((prev) => ({
                            ...prev,
                            wallOverlapMm: Number(e.target.value),
                          }))
                        }
                        className="w-full accent-[#F59E0B]"
                      />
                    </div>

                    {generated && (
                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/[0.06]">
                        <span className="text-[11px] text-[#9CA3AF] font-mono-tabular">
                          Tiled pitch: {generated.effectivePitchXMm}mm
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            onSyncMapCellSize(generated.effectivePitchXMm);
                            setExportNotice(
                              `Synced active map grid to ${generated.effectivePitchXMm}mm.`
                            );
                          }}
                          className="px-2.5 py-1 text-[11px] font-medium bg-[#222630] hover:bg-[#2C313E] text-white rounded flex items-center gap-1 transition-colors"
                        >
                          <Ruler className="w-3 h-3 text-[#F59E0B]" />
                          <span>Sync Map Grid</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Name */}
            <div>
              <label className="block text-xs font-medium text-[#9CA3AF] mb-1.5">
                Output Base Name
              </label>
              <input
                type="text"
                value={config.name}
                onChange={(e) =>
                  updateConfig((prev) => ({ ...prev, name: e.target.value }))
                }
                className="w-full px-3 py-2 text-sm bg-[#0D0E11] border border-white/10 rounded-lg text-white focus:outline-none focus:border-[#F59E0B]"
              />
            </div>

            {/* Grid Size Presets + Sliders (when in Rectangular Grid mode) */}
            {(isTemplateMode || systemType !== 'hybrid') && (
              <div className="space-y-3">
                {/* Tray Shape Mode for Template or Original */}
                {isTemplateMode && (
                  <div className="grid grid-cols-2 gap-1.5 p-1 bg-[#0D0E11] rounded-lg border border-white/[0.06]">
                    <button
                      type="button"
                      onClick={() => updateConfig((prev) => ({ ...prev, mode: 'grid' }))}
                      className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
                        config.mode === 'grid'
                          ? 'bg-[#222630] text-white'
                          : 'text-[#9CA3AF] hover:text-white'
                      }`}
                    >
                      Rectangular Grid
                    </button>
                    <button
                      type="button"
                      disabled={footprintCells.length === 0}
                      onClick={() =>
                        updateConfig((prev) => ({
                          ...prev,
                          mode: 'footprint',
                          name: `${activeFloorName} Fitted Base`,
                        }))
                      }
                      className={`py-1.5 text-xs font-medium rounded-md transition-colors disabled:opacity-40 ${
                        config.mode === 'footprint'
                          ? 'bg-[#222630] text-white'
                          : 'text-[#9CA3AF] hover:text-white'
                      }`}
                    >
                      Fit Floor ({footprintCells.length})
                    </button>
                  </div>
                )}

                {config.mode === 'grid' && (
                  <>
                    {/* Kobra 3 Quick Size Presets */}
                    {!isTemplateMode && (
                      <div className="flex flex-wrap gap-1.5">
                        {systemType === 'original' ? (
                          <>
                            {[
                              { label: '3×3 Official (105mm)', x: 3, z: 3 },
                              { label: '6×6 (210mm)', x: 6, z: 6 },
                              { label: '7×7 Kobra Max (245mm)', x: 7, z: 7 },
                            ].map((p) => (
                              <button
                                key={p.label}
                                type="button"
                                onClick={() =>
                                  updateConfig((prev) => ({
                                    ...prev,
                                    cellsX: p.x,
                                    cellsZ: p.z,
                                    name: `${p.x}x${p.z} Original Dungeon Blocks Grid`,
                                  }))
                                }
                                className={`px-2 py-1 text-[11px] font-mono-tabular rounded border transition-colors ${
                                  config.cellsX === p.x && config.cellsZ === p.z
                                    ? 'bg-amber-500/15 border-[#F59E0B] text-amber-200'
                                    : 'bg-[#0D0E11] border-white/10 text-[#9CA3AF] hover:text-white'
                                }`}
                              >
                                {p.label}
                              </button>
                            ))}
                          </>
                        ) : (
                          <>
                            {[
                              { label: '1×1 XL (105mm)', x: 1, z: 1 },
                              { label: '2×1 XL (210×105mm)', x: 2, z: 1 },
                              { label: '2×2 XL Kobra 3 (210mm)', x: 2, z: 2 },
                            ].map((p) => (
                              <button
                                key={p.label}
                                type="button"
                                onClick={() =>
                                  updateConfig((prev) => ({
                                    ...prev,
                                    cellsX: p.x,
                                    cellsZ: p.z,
                                    name: `${p.x}x${p.z} XL Dungeon Blocks Grid`,
                                  }))
                                }
                                className={`px-2 py-1 text-[11px] font-mono-tabular rounded border transition-colors ${
                                  config.cellsX === p.x && config.cellsZ === p.z
                                    ? 'bg-amber-500/15 border-[#F59E0B] text-amber-200'
                                    : 'bg-[#0D0E11] border-white/10 text-[#9CA3AF] hover:text-white'
                                }`}
                              >
                                {p.label}
                              </button>
                            ))}
                          </>
                        )}
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <div className="flex justify-between text-xs mb-1">
                          <span className="text-[#9CA3AF]">
                            {systemType === 'xl' && !isTemplateMode ? 'XL Bays (X)' : 'Columns (X)'}
                          </span>
                          <span className="font-mono-tabular text-white">{config.cellsX}</span>
                        </div>
                        <input
                          type="range"
                          min={1}
                          max={systemType === 'xl' && !isTemplateMode ? 3 : 7}
                          value={config.cellsX}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            updateConfig((prev) => ({
                              ...prev,
                              cellsX: val,
                              name: `${val}x${prev.cellsZ} ${
                                selectedTemplateBlock && isTemplateMode
                                  ? selectedTemplateBlock.name
                                  : systemType === 'xl'
                                  ? 'XL Dungeon Blocks Grid'
                                  : 'Original Dungeon Blocks Grid'
                              }`,
                            }));
                          }}
                          className="w-full accent-[#F59E0B]"
                        />
                      </div>
                      <div>
                        <div className="flex justify-between text-xs mb-1">
                          <span className="text-[#9CA3AF]">
                            {systemType === 'xl' && !isTemplateMode ? 'XL Bays (Z)' : 'Rows (Z)'}
                          </span>
                          <span className="font-mono-tabular text-white">{config.cellsZ}</span>
                        </div>
                        <input
                          type="range"
                          min={1}
                          max={systemType === 'xl' && !isTemplateMode ? 3 : 7}
                          value={config.cellsZ}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            updateConfig((prev) => ({
                              ...prev,
                              cellsZ: val,
                              name: `${prev.cellsX}x${val} ${
                                selectedTemplateBlock && isTemplateMode
                                  ? selectedTemplateBlock.name
                                  : systemType === 'xl'
                                  ? 'XL Dungeon Blocks Grid'
                                  : 'Original Dungeon Blocks Grid'
                              }`,
                            }));
                          }}
                          className="w-full accent-[#F59E0B]"
                        />
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Official Dungeon Blocks Mechanical Spec Controls */}
            {!isTemplateMode && (
              <>
                <div className="space-y-3 pt-2 border-t border-white/[0.06]">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-[#D1D5DB]">
                      Mechanical Spec (Measured)
                    </span>
                    <button
                      type="button"
                      onClick={handleResetOfficialSpec}
                      className="text-[11px] text-[#F59E0B] hover:text-amber-300 flex items-center gap-1"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Official Spec</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <div className="flex justify-between text-xs mb-1">
                        <span className="text-[#9CA3AF]">Grid Height</span>
                        <span className="font-mono-tabular text-white">
                          {config.lipHeightMm.toFixed(2)} mm
                        </span>
                      </div>
                      <input
                        type="range"
                        min={10.0}
                        max={18.0}
                        step={0.05}
                        value={config.lipHeightMm}
                        onChange={(e) =>
                          updateConfig((prev) => ({
                            ...prev,
                            lipHeightMm: Number(e.target.value),
                          }))
                        }
                        className="w-full accent-[#F59E0B]"
                      />
                    </div>
                    <div>
                      <div className="flex justify-between text-xs mb-1">
                        <span className="text-[#9CA3AF]">Outer Wall</span>
                        <span className="font-mono-tabular text-white">
                          {config.wallThicknessMm.toFixed(1)} mm
                        </span>
                      </div>
                      <input
                        type="range"
                        min={2.4}
                        max={5.0}
                        step={0.1}
                        value={config.wallThicknessMm}
                        onChange={(e) =>
                          updateConfig((prev) => ({
                            ...prev,
                            wallThicknessMm: Number(e.target.value),
                          }))
                        }
                        className="w-full accent-[#F59E0B]"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <div className="flex justify-between text-xs mb-1">
                        <span className="text-[#9CA3AF]">45° Inner Bevel</span>
                        <span className="font-mono-tabular text-white">
                          {(config.chamferMm ?? 2.0).toFixed(1)} mm
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={3.2}
                        step={0.1}
                        value={config.chamferMm ?? 2.0}
                        onChange={(e) =>
                          updateConfig((prev) => ({
                            ...prev,
                            chamferMm: Number(e.target.value),
                          }))
                        }
                        className="w-full accent-[#F59E0B]"
                      />
                    </div>
                    <div>
                      <div className="flex justify-between text-xs mb-1">
                        <span className="text-[#9CA3AF]">Cell Pitch</span>
                        <span className="font-mono-tabular text-white">
                          {config.cellSizeMm.toFixed(1)} mm
                        </span>
                      </div>
                      <div className="flex gap-1">
                        {[35.0, 38.1].map((v) => (
                          <button
                            key={v}
                            type="button"
                            onClick={() =>
                              updateConfig((prev) => ({ ...prev, cellSizeMm: v }))
                            }
                            className={`flex-1 py-1 text-[11px] font-mono-tabular rounded border transition-colors ${
                              Math.abs(config.cellSizeMm - v) < 0.05
                                ? 'bg-amber-500/15 border-[#F59E0B] text-amber-200'
                                : 'bg-[#0D0E11] border-white/10 text-[#9CA3AF] hover:text-white'
                            }`}
                          >
                            {v}mm
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="space-y-2.5 pt-2 border-t border-white/[0.06]">
                  <label className="flex items-center justify-between text-xs text-[#D1D5DB] cursor-pointer">
                    <span>Authentic Open Bottomless Frame</span>
                    <input
                      type="checkbox"
                      checked={config.undersideCutouts}
                      onChange={(e) =>
                        updateConfig((prev) => ({
                          ...prev,
                          undersideCutouts: e.target.checked,
                          floorThicknessMm: e.target.checked ? 0 : 2.0,
                        }))
                      }
                      className="accent-[#F59E0B] w-4 h-4"
                    />
                  </label>
                </div>
              </>
            )}
          </div>

          {/* Right: Live 3D Base Viewport + Specs */}
          <div className="lg:col-span-7 flex flex-col bg-[#0E1015]">
            {generated ? (
              <div ref={previewRef} className="flex-1 min-h-[340px] relative" />
            ) : (
              <div className="flex-1 min-h-[340px] flex flex-col items-center justify-center p-8 text-center">
                <FileBox className="w-10 h-10 text-[#F59E0B] mb-3" />
                <p className="font-display text-base font-semibold text-white">
                  Select or Upload a Base Grid STL
                </p>
                <p className="text-xs text-[#9CA3AF] mt-1.5 max-w-sm leading-relaxed">
                  Import a base `.stl` from your Dungeon Blocks Drive folder or computer, or switch to Official DB Spec to generate authentic Original/XL frames directly.
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="px-4 py-2 text-xs font-semibold bg-[#F59E0B] hover:bg-[#D97706] text-[#0D0E11] rounded-lg flex items-center gap-1.5"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Upload Base STL</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenDriveBrowser();
                    }}
                    className="px-4 py-2 text-xs font-medium bg-[#222630] hover:bg-[#2C313E] text-white rounded-lg flex items-center gap-1.5"
                  >
                    <FolderPlus className="w-3.5 h-3.5 text-[#F59E0B]" />
                    <span>Browse Dungeon Blocks Drive</span>
                  </button>
                </div>
              </div>
            )}

            <div className="px-6 py-4 bg-[#121419] border-t border-white/[0.08] space-y-3">
              {generated && (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                    <div>
                      <p className="text-[#6B7280]">Outer Footprint</p>
                      <p className="font-mono-tabular text-white font-medium mt-0.5">
                        {generated.widthMm} × {generated.depthMm} mm
                      </p>
                    </div>
                    <div>
                      <p className="text-[#6B7280]">Frame Height</p>
                      <p className="font-mono-tabular text-white font-medium mt-0.5">
                        {generated.heightMm} mm
                      </p>
                    </div>
                    <div>
                      <p className="text-[#6B7280]">Est. Filament</p>
                      <p className="font-mono-tabular text-white font-medium mt-0.5">
                        {generated.estimatedGramsPla} g PLA
                      </p>
                    </div>
                    <div>
                      <p className="text-[#6B7280]">Kobra 3 Bed (250mm)</p>
                      <p
                        className={`font-mono-tabular font-medium mt-0.5 flex items-center gap-1 ${
                          fitsKobra3 ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        <Printer className="w-3 h-3 shrink-0" />
                        <span>{fitsKobra3 ? 'Fits 1 plate' : 'Exceeds 250mm'}</span>
                      </p>
                    </div>
                  </div>
                </>
              )}

              {exportNotice && (
                <p className="text-xs text-emerald-400 flex items-center gap-1.5">
                  <Check className="w-3.5 h-3.5 shrink-0" />
                  <span>{exportNotice}</span>
                </p>
              )}

              <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
                <button
                  type="button"
                  onClick={handleSaveToLibrary}
                  disabled={!generated || isSaving}
                  className="px-4 py-2 text-sm font-medium bg-[#222630] hover:bg-[#2B303D] text-white rounded-lg flex items-center gap-2 transition-colors whitespace-nowrap disabled:opacity-40"
                >
                  <Plus className="w-4 h-4 text-[#F59E0B]" />
                  <span>{isSaving ? 'Saving...' : 'Save to Block Catalog'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadStl}
                  disabled={!generated}
                  className="px-4 py-2 text-sm font-semibold bg-[#F59E0B] hover:bg-[#D97706] text-[#0D0E11] rounded-lg flex items-center gap-2 transition-colors whitespace-nowrap disabled:opacity-40"
                >
                  <Download className="w-4 h-4" />
                  <span>Download Base STL</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
