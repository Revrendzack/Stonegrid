import React, { useMemo, useState } from 'react';
import * as THREE from 'three';
import { Combine, Download, Grid2x2, Layers, Palette, Printer, X } from 'lucide-react';
import type {
  AceFilamentSlot,
  BaseGeneratorConfig,
  BlockDefinition,
  DungeonFloor,
  PlacedBlock,
} from '../types/dungeon';
import {
  computePrintBedChunks,
  exportCombinedBlocksTo3mf,
  exportCombinedBlocksToStl,
  exportGeometryToStl,
} from '../engine/stlEngine';
import {
  buildCustomBaseGeometry,
  buildTiledTemplateBaseGeometry,
  DUNGEON_BLOCKS_SPEC,
  type BaseFootprintCell,
} from '../engine/baseGenerator';

export type ExportTab = 'chunks' | 'selection' | 'full' | 'unprinted';

interface ExportModalProps {
  isOpen: boolean;
  initialTab?: ExportTab;
  onClose: () => void;
  mapName: string;
  cellSizeMm: number;
  floors: DungeonFloor[];
  activeFloorId: string;
  placedBlocks: PlacedBlock[];
  selectedBlockIds: Set<string>;
  blockMap: Map<string, BlockDefinition>;
  geometryMap: Map<string, THREE.BufferGeometry>;
  activeBaseConfig: BaseGeneratorConfig;
  aceSlots: AceFilamentSlot[];
}

export const ExportModal: React.FC<ExportModalProps> = ({
  isOpen,
  initialTab = 'chunks',
  onClose,
  mapName,
  cellSizeMm,
  floors,
  activeFloorId,
  placedBlocks,
  selectedBlockIds,
  blockMap,
  geometryMap,
  activeBaseConfig,
  aceSlots,
}) => {
  const [tab, setTab] = useState<ExportTab>(initialTab);
  // Defaulted specifically to the user's Anycubic Kobra 3 (250x250x260mm)
  const [bedWidthMm, setBedWidthMm] = useState<number>(DUNGEON_BLOCKS_SPEC.kobra3BedXMm);
  const [bedDepthMm, setBedDepthMm] = useState<number>(DUNGEON_BLOCKS_SPEC.kobra3BedZMm);
  const [exportFormat, setExportFormat] = useState<'3mf' | 'stl'>('3mf');
  const [scaleMultiplier, setScaleMultiplier] = useState(1);
  const [fullScope, setFullScope] = useState<'active-floor' | 'all-floors'>('active-floor');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  React.useEffect(() => {
    if (isOpen) {
      setTab(initialTab);
      setStatusMessage(null);
      setErrorMsg(null);
    }
  }, [isOpen, initialTab]);

  // Separate dungeon blocks from base grids so joined block chunks NEVER include bases
  const dungeonBlocksOnly = useMemo(
    () => placedBlocks.filter((b) => blockMap.get(b.blockId)?.category !== 'base'),
    [placedBlocks, blockMap]
  );

  const placedBasesOnly = useMemo(
    () => placedBlocks.filter((b) => blockMap.get(b.blockId)?.category === 'base'),
    [placedBlocks, blockMap]
  );

  const selectedBlocks = useMemo(
    () => placedBlocks.filter((b) => selectedBlockIds.has(b.id)),
    [placedBlocks, selectedBlockIds]
  );

  const selectedDungeonBlocks = useMemo(
    () => selectedBlocks.filter((b) => blockMap.get(b.blockId)?.category !== 'base'),
    [selectedBlocks, blockMap]
  );

  const chunks = useMemo(
    () =>
      computePrintBedChunks(
        dungeonBlocksOnly,
        floors,
        cellSizeMm,
        bedWidthMm,
        bedDepthMm,
        blockMap
      ),
    [dungeonBlocksOnly, floors, cellSizeMm, bedWidthMm, bedDepthMm, blockMap]
  );

  const unprintedSummary = useMemo(() => {
    const usedCounts = new Map<string, number>();
    for (const pb of placedBlocks) {
      usedCounts.set(pb.blockId, (usedCounts.get(pb.blockId) || 0) + 1);
    }
    const items: Array<{ block: BlockDefinition; needed: number }> = [];
    for (const [blockId, used] of usedCounts.entries()) {
      const def = blockMap.get(blockId);
      if (!def) continue;
      const needed = Math.max(0, used - (def.ownedPrintedCount || 0));
      if (needed > 0) items.push({ block: def, needed });
    }
    return items;
  }, [placedBlocks, blockMap]);

  if (!isOpen) return null;

  const safeMapSlug = mapName.trim().replace(/[^a-zA-Z0-9_-]+/g, '_') || 'dungeon_map';

  const activeTemplateBlock =
    activeBaseConfig.sourceType === 'stl-template' && activeBaseConfig.templateBlockId
      ? blockMap.get(activeBaseConfig.templateBlockId)
      : undefined;
  const activeTemplateGeometry = activeTemplateBlock
    ? geometryMap.get(activeTemplateBlock.id)
    : undefined;

  /**
   * Exports ONLY the joined dungeon blocks (never fuses or bundles any base grid with them).
   */
  const runBlocksOnlyExport = (blocksToMerge: PlacedBlock[], baseFilename: string) => {
    setErrorMsg(null);
    setStatusMessage(null);
    const nonBase = blocksToMerge.filter((b) => blockMap.get(b.blockId)?.category !== 'base');
    const target = nonBase.length > 0 ? nonBase : blocksToMerge;
    if (target.length === 0) {
      setErrorMsg('No blocks available to export.');
      return;
    }

    try {
      const opts = {
        filename: baseFilename,
        cellSizeMm,
        floors,
        fuseCustomBase: false,
        scaleMultiplier,
        aceSlots,
      };

      if (exportFormat === '3mf') {
        const res = exportCombinedBlocksTo3mf(target, blockMap, geometryMap, opts);
        setStatusMessage(
          `Exported ${baseFilename}.3mf (blocks only · ${res.colorCount} ACE Pro color slot(s) · ${res.triangleCount.toLocaleString()} tris · ${(res.byteLength / 1024).toFixed(1)} KB).`
        );
      } else {
        const res = exportCombinedBlocksToStl(target, blockMap, geometryMap, opts);
        setStatusMessage(
          `Exported ${baseFilename}.stl (blocks only · ${res.triangleCount.toLocaleString()} tris · ${(res.byteLength / 1024).toFixed(1)} KB).`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Export failed');
    }
  };

  /**
   * Exports a standalone base grid STL as its own completely separate print item.
   */
  const runSeparateBaseExport = (
    forBlocks: PlacedBlock[],
    baseFilename: string,
    preferPlacedBases?: PlacedBlock[]
  ) => {
    setErrorMsg(null);
    setStatusMessage(null);
    try {
      // If user explicitly placed base blocks on this scope, export those exact placed bases as one standalone STL
      if (preferPlacedBases && preferPlacedBases.length > 0) {
        const res = exportCombinedBlocksToStl(preferPlacedBases, blockMap, geometryMap, {
          filename: baseFilename,
          cellSizeMm,
          floors,
          fuseCustomBase: false,
          scaleMultiplier,
        });
        setStatusMessage(
          `Exported separate base ${baseFilename}.stl (${preferPlacedBases.length} placed base(s) · ${(res.byteLength / 1024).toFixed(1)} KB).`
        );
        return;
      }

      // Otherwise generate a clean, tab-free standalone base grid matching the footprint of these blocks
      const footprint: BaseFootprintCell[] = [];
      for (const pb of forBlocks) {
        const def = blockMap.get(pb.blockId);
        if (!def || def.category === 'base') continue;
        const effX = pb.rotation % 2 === 0 ? def.cellsX : def.cellsZ;
        const effZ = pb.rotation % 2 === 0 ? def.cellsZ : def.cellsX;
        footprint.push({ gx: pb.gx, gz: pb.gz, spanX: effX, spanZ: effZ });
      }
      if (footprint.length === 0) {
        setErrorMsg('No block footprint found to build a matching base.');
        return;
      }

      const cfg: BaseGeneratorConfig = {
        ...activeBaseConfig,
        mode: 'footprint',
        systemType: 'hybrid',
        cellSizeMm,
        interlockNotches: false,
        magnetHoles: false,
      };
      const baseRes = activeTemplateGeometry
        ? buildTiledTemplateBaseGeometry(activeTemplateGeometry, cfg, footprint)
        : buildCustomBaseGeometry(cfg, footprint);

      if (scaleMultiplier !== 1) {
        baseRes.geometry.scale(scaleMultiplier, scaleMultiplier, scaleMultiplier);
      }
      const bytes = exportGeometryToStl(baseRes.geometry, `${baseFilename}.stl`);
      baseRes.geometry.dispose();
      setStatusMessage(
        `Exported separate base ${baseFilename}.stl (${baseRes.widthMm} × ${baseRes.depthMm} × ${baseRes.heightMm} mm · ${(bytes / 1024).toFixed(1)} KB).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Base export failed');
    }
  };

  const handleExportMissingPlate = () => {
    setErrorMsg(null);
    setStatusMessage(null);
    if (unprintedSummary.length === 0) return;

    const syntheticPlaced: PlacedBlock[] = [];
    const cols = Math.max(2, Math.floor((bedWidthMm - 10) / (cellSizeMm + 3)));
    let idx = 0;
    for (const item of unprintedSummary) {
      for (let k = 0; k < item.needed; k++) {
        syntheticPlaced.push({
          id: `missing-${idx}`,
          blockId: item.block.id,
          floorId: activeFloorId,
          gx: idx % cols,
          gz: Math.floor(idx / cols),
          rotation: 0,
          filamentSlot: item.block.defaultFilamentSlot ?? 1,
        });
        idx++;
      }
    }

    try {
      const opts = {
        filename: `${safeMapSlug}_missing_blocks_plate`,
        cellSizeMm: cellSizeMm + 3.0,
        floors,
        fuseCustomBase: false,
        scaleMultiplier,
        aceSlots,
      };
      if (exportFormat === '3mf') {
        const res = exportCombinedBlocksTo3mf(syntheticPlaced, blockMap, geometryMap, opts);
        setStatusMessage(
          `Exported ${syntheticPlaced.length} unprinted piece(s) as 4-color .3mf plate (${(res.byteLength / 1024).toFixed(1)} KB).`
        );
      } else {
        const res = exportCombinedBlocksToStl(syntheticPlaced, blockMap, geometryMap, opts);
        setStatusMessage(
          `Exported ${syntheticPlaced.length} unprinted piece(s) onto a single slicer plate (${(res.byteLength / 1024).toFixed(1)} KB).`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Export failed');
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-4xl max-h-[88vh] bg-[#15171C] border border-white/10 rounded-xl flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/[0.08] flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-white">
              Anycubic Kobra 3 Export &amp; Part Combiner
            </h2>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              Joined block chunks export cleanly without bases attached — bases always download as separate standalone <code className="text-white">.stl</code> files.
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

        {/* Export Mode Tabs + Format Switch */}
        <div className="px-6 py-3 bg-[#121419] border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-[#0D0E11] rounded-lg border border-white/[0.06]">
            {(
              [
                ['chunks', 'Kobra 3 Bed Chunks'],
                ['selection', `Selected (${selectedDungeonBlocks.length})`],
                ['full', 'Floor / Full Map'],
                ['unprinted', `Unprinted (${unprintedSummary.reduce((a, b) => a + b.needed, 0)})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  tab === key ? 'bg-[#222630] text-white' : 'text-[#9CA3AF] hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 p-1 bg-[#0D0E11] rounded-lg border border-white/[0.06] text-xs">
            <button
              type="button"
              onClick={() => setExportFormat('3mf')}
              className={`px-2.5 py-1 rounded flex items-center gap-1.5 transition-colors ${
                exportFormat === '3mf'
                  ? 'bg-[#F59E0B] text-[#0D0E11] font-semibold'
                  : 'text-[#9CA3AF] hover:text-white'
              }`}
            >
              <Palette className="w-3.5 h-3.5" />
              <span>4-Color .3MF (ACE Pro)</span>
            </button>
            <button
              type="button"
              onClick={() => setExportFormat('stl')}
              className={`px-2.5 py-1 rounded transition-colors ${
                exportFormat === 'stl'
                  ? 'bg-[#222630] text-white font-medium'
                  : 'text-[#9CA3AF] hover:text-white'
              }`}
            >
              Single .STL
            </button>
          </div>
        </div>

        {/* Scale & Separation Notice Bar */}
        <div className="px-6 py-2.5 bg-[#101217] border-b border-white/[0.06] flex flex-wrap items-center justify-between gap-4 text-xs">
          <span className="text-[#9CA3AF]">
            Blocks and bases export as separate parts ({dungeonBlocksOnly.length} dungeon block(s)
            {placedBasesOnly.length > 0 ? ` · ${placedBasesOnly.length} placed base(s)` : ''}).
          </span>

          <label className="flex items-center gap-1.5 text-[#9CA3AF]">
            <span>Scale</span>
            <select
              value={scaleMultiplier}
              onChange={(e) => setScaleMultiplier(Number(e.target.value))}
              className="bg-[#0D0E11] border border-white/10 rounded px-2 py-1 text-white font-mono-tabular"
            >
              <option value={1}>100% (Official 35mm / 105mm)</option>
              <option value={0.5}>50% (Mini Scale)</option>
              <option value={1.15}>115% (Oversized)</option>
            </select>
          </label>
        </div>

        {/* Status / Error */}
        {(statusMessage || errorMsg) && (
          <div className="px-6 pt-4">
            {statusMessage && (
              <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-300">
                {statusMessage}
              </div>
            )}
            {errorMsg && (
              <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300">
                {errorMsg}
              </div>
            )}
          </div>
        )}

        {/* Tab Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {tab === 'chunks' && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-white/[0.06]">
                <div>
                  <p className="text-sm font-medium text-white">
                    Anycubic Kobra 3 Build Plate Partitioning
                  </p>
                  <p className="text-xs text-[#9CA3AF]">
                    250×250mm fits up to 7×7 Original cells (245mm) or 2×2 XL grids (210mm) per combined block chunk.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {[
                    { label: 'Kobra 3 (250×250)', w: 250, d: 250 },
                    { label: '2×2 XL (210×210)', w: 215, d: 215 },
                    { label: '1×1 XL (105×105)', w: 110, d: 110 },
                  ].map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        setBedWidthMm(preset.w);
                        setBedDepthMm(preset.d);
                      }}
                      className={`px-2.5 py-1.5 text-xs font-mono-tabular rounded-lg border transition-colors ${
                        bedWidthMm === preset.w && bedDepthMm === preset.d
                          ? 'bg-amber-500/15 border-[#F59E0B] text-amber-200'
                          : 'bg-[#0D0E11] border-white/10 text-[#9CA3AF] hover:text-white'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              {chunks.length === 0 ? (
                <p className="py-10 text-center text-sm text-[#9CA3AF]">
                  Place dungeon blocks on your map to generate Kobra 3 combined chunks.
                </p>
              ) : (
                <div className="divide-y divide-white/[0.06] border border-white/[0.08] rounded-lg overflow-hidden">
                  {chunks.map((chunk) => (
                    <div
                      key={chunk.id}
                      className="px-4 py-3 bg-[#121419] flex flex-wrap items-center justify-between gap-4"
                    >
                      <div>
                        <p className="text-sm font-medium text-white">
                          {chunk.floorName} — Blocks Chunk #{chunk.chunkIndex}
                        </p>
                        <p className="text-xs text-[#9CA3AF] font-mono-tabular mt-0.5">
                          {chunk.placedBlocks.length} blocks (no base attached) · {chunk.widthMm} ×{' '}
                          {chunk.depthMm} mm
                          {chunk.widthMm <= 250 && chunk.depthMm <= 250
                            ? ' · Fits Kobra 3'
                            : ' · Exceeds 250mm'}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            runSeparateBaseExport(
                              chunk.placedBlocks,
                              `${safeMapSlug}_${chunk.floorName.replace(/\s+/g, '_')}_chunk_${chunk.chunkIndex}_base`
                            )
                          }
                          className="px-3 py-2 text-xs font-medium bg-[#222630] hover:bg-[#2C313E] text-white rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                          title="Download matching base grid as its own separate STL"
                        >
                          <Grid2x2 className="w-3.5 h-3.5 text-[#F59E0B]" />
                          <span>Base Only .STL</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            runBlocksOnlyExport(
                              chunk.placedBlocks,
                              `${safeMapSlug}_${chunk.floorName.replace(/\s+/g, '_')}_chunk_${chunk.chunkIndex}_blocks`
                            )
                          }
                          className="px-3.5 py-2 text-xs font-semibold bg-[#F59E0B] hover:bg-[#D97706] text-[#0D0E11] rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <Combine className="w-3.5 h-3.5" />
                          <span>
                            Blocks {exportFormat === '3mf' ? '4-Color .3MF' : 'Combined .STL'}
                          </span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Separate Placed Bases Export Section (if user manually placed bases on the map) */}
              {placedBasesOnly.length > 0 && (
                <div className="p-4 rounded-lg bg-[#121419] border border-white/[0.08] flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <p className="text-sm font-medium text-white">
                      Placed Bases ({placedBasesOnly.length}) — Separate Print Item
                    </p>
                    <p className="text-xs text-[#9CA3AF] mt-0.5">
                      Export the base grids placed on your map independently from your dungeon blocks.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      runSeparateBaseExport(
                        [],
                        `${safeMapSlug}_placed_bases`,
                        placedBasesOnly
                      )
                    }
                    className="px-3.5 py-2 text-xs font-medium bg-[#222630] hover:bg-[#2C313E] text-white rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5 text-[#F59E0B]" />
                    <span>Download Placed Bases .STL</span>
                  </button>
                </div>
              )}
            </>
          )}

          {tab === 'selection' && (
            <div className="space-y-4">
              {selectedBlocks.length === 0 ? (
                <div className="py-12 text-center border border-dashed border-white/10 rounded-lg">
                  <Combine className="w-8 h-8 text-[#6B7280] mx-auto mb-2.5" />
                  <p className="text-sm font-medium text-white">No blocks currently selected</p>
                  <p className="text-xs text-[#9CA3AF] mt-1 max-w-md mx-auto">
                    Use the Select tool in 2D Grid or Shift-click blocks in 3D View to pick parts to merge into one solid Kobra 3 print.
                  </p>
                </div>
              ) : (
                <div className="p-5 rounded-lg bg-[#121419] border border-white/[0.08] flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <p className="text-base font-semibold text-white">
                      Merge {selectedDungeonBlocks.length || selectedBlocks.length} Selected{' '}
                      {selectedDungeonBlocks.length > 0 ? 'Blocks' : 'Bases'}
                    </p>
                    <p className="text-xs text-[#9CA3AF] mt-1">
                      Outputs a Z-up {exportFormat === '3mf' ? '4-color ACE Pro .3mf' : 'binary .stl'} with blocks only — download the matching base grid separately if needed.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {selectedDungeonBlocks.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          runSeparateBaseExport(
                            selectedDungeonBlocks,
                            `${safeMapSlug}_selection_base`
                          )
                        }
                        className="px-3.5 py-2.5 text-xs font-medium bg-[#222630] hover:bg-[#2C313E] text-white rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Grid2x2 className="w-4 h-4 text-[#F59E0B]" />
                        <span>Base Only .STL</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        runBlocksOnlyExport(selectedBlocks, `${safeMapSlug}_combined_selection`)
                      }
                      className="px-4 py-2.5 text-sm font-semibold bg-[#F59E0B] hover:bg-[#D97706] text-[#0D0E11] rounded-lg flex items-center gap-2 whitespace-nowrap"
                    >
                      <Combine className="w-4 h-4" />
                      <span>Export {exportFormat === '3mf' ? '4-Color .3MF' : 'Combined .STL'}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'full' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setFullScope('active-floor')}
                  className={`p-4 rounded-lg border text-left transition-colors ${
                    fullScope === 'active-floor'
                      ? 'bg-amber-500/10 border-[#F59E0B]'
                      : 'bg-[#121419] border-white/[0.08] hover:border-white/20'
                  }`}
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-white">
                    <Layers className="w-4 h-4 text-[#F59E0B]" />
                    <span>Active Floor Blocks</span>
                  </div>
                  <p className="text-xs text-[#9CA3AF] mt-1 font-mono-tabular">
                    {dungeonBlocksOnly.filter((b) => b.floorId === activeFloorId).length} blocks (base excluded)
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setFullScope('all-floors')}
                  className={`p-4 rounded-lg border text-left transition-colors ${
                    fullScope === 'all-floors'
                      ? 'bg-amber-500/10 border-[#F59E0B]'
                      : 'bg-[#121419] border-white/[0.08] hover:border-white/20'
                  }`}
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-white">
                    <Combine className="w-4 h-4 text-[#F59E0B]" />
                    <span>All Floors Blocks</span>
                  </div>
                  <p className="text-xs text-[#9CA3AF] mt-1 font-mono-tabular">
                    {dungeonBlocksOnly.length} blocks across {floors.length} floor(s) (bases excluded)
                  </p>
                </button>
              </div>

              <div className="flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  disabled={dungeonBlocksOnly.length === 0 && placedBasesOnly.length === 0}
                  onClick={() => {
                    const targetBlocks =
                      fullScope === 'active-floor'
                        ? dungeonBlocksOnly.filter((b) => b.floorId === activeFloorId)
                        : dungeonBlocksOnly;
                    const targetBases =
                      fullScope === 'active-floor'
                        ? placedBasesOnly.filter((b) => b.floorId === activeFloorId)
                        : placedBasesOnly;
                    runSeparateBaseExport(
                      targetBlocks,
                      `${safeMapSlug}_${fullScope === 'active-floor' ? 'floor' : 'full'}_base`,
                      targetBases
                    );
                  }}
                  className="px-4 py-2.5 text-sm font-medium bg-[#222630] hover:bg-[#2C313E] text-white rounded-lg flex items-center gap-2 disabled:opacity-40"
                >
                  <Grid2x2 className="w-4 h-4 text-[#F59E0B]" />
                  <span>Export Separate Base .STL</span>
                </button>
                <button
                  type="button"
                  disabled={dungeonBlocksOnly.length === 0}
                  onClick={() => {
                    const target =
                      fullScope === 'active-floor'
                        ? dungeonBlocksOnly.filter((b) => b.floorId === activeFloorId)
                        : dungeonBlocksOnly;
                    runBlocksOnlyExport(
                      target,
                      `${safeMapSlug}_${fullScope === 'active-floor' ? 'floor' : 'full_dungeon'}_blocks`
                    );
                  }}
                  className="px-4 py-2.5 text-sm font-semibold bg-[#F59E0B] hover:bg-[#D97706] text-[#0D0E11] rounded-lg flex items-center gap-2 disabled:opacity-40"
                >
                  <Download className="w-4 h-4" />
                  <span>Export Blocks {exportFormat === '3mf' ? '4-Color .3MF' : 'Combined .STL'}</span>
                </button>
              </div>
            </div>
          )}

          {tab === 'unprinted' && (
            <div className="space-y-4">
              {unprintedSummary.length === 0 ? (
                <div className="py-12 text-center border border-white/[0.08] rounded-lg bg-[#121419]">
                  <p className="text-sm font-medium text-emerald-400">
                    Nothing left to print for this map.
                  </p>
                  <p className="text-xs text-[#9CA3AF] mt-1">
                    Your owned/printed inventory already covers every placed piece across all floors.
                  </p>
                </div>
              ) : (
                <>
                  <div className="p-4 rounded-lg bg-[#121419] border border-white/[0.08] flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <p className="text-sm font-semibold text-white">
                        Export All Missing Pieces on One Kobra 3 Plate
                      </p>
                      <p className="text-xs text-[#9CA3AF] mt-0.5">
                        Automatically excludes pieces you already own/printed and spaces the remaining{' '}
                        {unprintedSummary.reduce((a, b) => a + b.needed, 0)} piece(s) 3mm apart.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleExportMissingPlate}
                      className="px-4 py-2 text-xs font-semibold bg-[#F59E0B] hover:bg-[#D97706] text-[#0D0E11] rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>Download Missing Plate {exportFormat === '3mf' ? '.3MF' : '.STL'}</span>
                    </button>
                  </div>

                  <div className="divide-y divide-white/[0.06] border border-white/[0.08] rounded-lg overflow-hidden">
                    {unprintedSummary.map(({ block, needed }) => (
                      <div
                        key={block.id}
                        className="px-4 py-3 bg-[#121419] flex items-center justify-between gap-4"
                      >
                        <div>
                          <p className="text-sm font-medium text-white">{block.name}</p>
                          <p className="text-xs text-[#9CA3AF] font-mono-tabular">
                            Print {needed} copy(ies) · Owned: {block.ownedPrintedCount}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            const g = geometryMap.get(block.id);
                            if (g) {
                              exportGeometryToStl(
                                g,
                                `${block.name.replace(/[^a-zA-Z0-9_-]+/g, '_')}_x${needed}.stl`
                              );
                            }
                          }}
                          className="px-3 py-1.5 text-xs font-medium bg-[#222630] hover:bg-[#2B303D] text-white rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Single STL</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
