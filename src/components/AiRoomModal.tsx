import React, { useEffect, useMemo, useState } from 'react';
import * as THREE from 'three';
import { Hammer, Layers, Loader2, Sparkles, Wand2, X } from 'lucide-react';
import type { AceFilamentSlot, BlockDefinition } from '../types/dungeon';
import {
  buildAiBlockGeometry,
  type AiGeneratedBlockBlueprint,
  type AiGeneratedRoomPlan,
} from '../engine/aiBlockForge';
import { getTopDownBlockThumbnailUrl } from '../engine/topDownSpriteRenderer';
import { generateAiBlockBlueprint, generateAiRoomPlan } from '../services/apiClient';

export interface AiRoomBoxBounds {
  minGx: number;
  maxGx: number;
  minGz: number;
  maxGz: number;
}

export type AiModalTab = 'room' | 'block';

interface AiRoomModalProps {
  isOpen: boolean;
  initialTab: AiModalTab;
  roomBox: AiRoomBoxBounds | null;
  activeFloorName: string;
  cellSizeMm: number;
  blocks: BlockDefinition[];
  geometryMap: Map<string, THREE.BufferGeometry>;
  aceSlots: AceFilamentSlot[];
  onClose: () => void;
  onApplyRoomPlan: (
    roomBox: AiRoomBoxBounds,
    plan: AiGeneratedRoomPlan,
    clearExistingInBox: boolean,
    placeBasesUnderRoom: boolean
  ) => Promise<void>;
  onSaveForgedBlock: (
    blueprint: AiGeneratedBlockBlueprint,
    geometry: THREE.BufferGeometry
  ) => Promise<BlockDefinition>;
}

const ROOM_PRESETS = [
  'Dungeon Guardhouse with south entrance, stone table, and corner braziers',
  'Sunken Stone Crypt with central raised altar, 4 pillars, and north doorway',
  'Tavern Taproom with wooden bar counter, tables, hearth, and double doors',
  'Prison Cellblock with barred holding cells and central guard corridor',
  'Ancient Treasure Vault with pedestal, treasure chests, and heavy archway',
  'Wizard Arcane Study with bookshelves, alchemy table, and glowing rune floor',
];

const BLOCK_PRESETS = [
  'Carved stone corner wall matching my existing straight wall',
  'Arched dungeon doorway wall with stone keystone',
  'Stone sacrificial altar with two front steps',
  'Flaming corner brazier pedestal on flagstones',
  'Iron-barred dungeon prison wall',
  'Wooden tavern bar counter with barrels',
];

export const AiRoomModal: React.FC<AiRoomModalProps> = ({
  isOpen,
  initialTab,
  roomBox,
  activeFloorName,
  cellSizeMm,
  blocks,
  geometryMap,
  aceSlots,
  onClose,
  onApplyRoomPlan,
  onSaveForgedBlock,
}) => {
  const [tab, setTab] = useState<AiModalTab>(initialTab);

  // Room Architect state
  const [roomPrompt, setRoomPrompt] = useState('');
  const [allowNewBlocks, setAllowNewBlocks] = useState(true);
  const [placeBasesUnderRoom, setPlaceBasesUnderRoom] = useState(true);
  const [clearExistingInBox, setClearExistingInBox] = useState(true);
  const [isGeneratingRoom, setIsGeneratingRoom] = useState(false);

  // Standalone Block Forge state
  const [blockPrompt, setBlockPrompt] = useState('');
  const [blockFootprint, setBlockFootprint] = useState<'1x1' | '2x1' | '2x2' | '3x3'>('1x1');
  const [blockMode, setBlockMode] = useState<'auto' | 'kitbash' | 'procedural'>('auto');
  const [isForgingBlock, setIsForgingBlock] = useState(false);
  const [forgedPreview, setForgedPreview] = useState<{
    blueprint: AiGeneratedBlockBlueprint;
    geometry: THREE.BufferGeometry;
    thumbUrl: string | null;
    widthMm: number;
    depthMm: number;
    heightMm: number;
    volumeCm3: number;
    triangleCount: number;
  } | null>(null);
  const [isSavingBlock, setIsSavingBlock] = useState(false);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setTab(initialTab);
      setErrorMsg(null);
    }
  }, [isOpen, initialTab]);

  // Clean up un-saved preview geometry on unmount or reset
  useEffect(() => {
    return () => {
      if (forgedPreview?.geometry) {
        forgedPreview.geometry.dispose();
      }
    };
  }, [forgedPreview]);

  const nonBaseBlocks = useMemo(
    () => blocks.filter((b) => b.category !== 'base'),
    [blocks]
  );

  const availableBlockSummaries = useMemo(
    () =>
      nonBaseBlocks.map((b) => ({
        id: b.id,
        name: b.name,
        category: b.category,
        cellsX: b.cellsX,
        cellsZ: b.cellsZ,
        widthMm: b.widthMm,
        depthMm: b.depthMm,
        heightMm: b.heightMm,
      })),
    [nonBaseBlocks]
  );

  if (!isOpen) return null;

  const widthCells = roomBox ? Math.max(1, roomBox.maxGx - roomBox.minGx + 1) : 4;
  const depthCells = roomBox ? Math.max(1, roomBox.maxGz - roomBox.minGz + 1) : 4;

  const handleGenerateRoom = async () => {
    if (!roomBox) {
      setErrorMsg('Draw a room box on the 2D grid first using the AI Room tool.');
      return;
    }
    const trimmed = roomPrompt.trim();
    if (!trimmed) {
      setErrorMsg('Describe what this room should be (e.g. "Dungeon Guardhouse with south entrance").');
      return;
    }

    setErrorMsg(null);
    setIsGeneratingRoom(true);
    try {
      const plan = await generateAiRoomPlan({
        roomPrompt: trimmed,
        widthCells,
        depthCells,
        cellSizeMm,
        allowNewBlocks,
        availableBlocks: availableBlockSummaries,
        aceSlots,
      });

      await onApplyRoomPlan(roomBox, plan, clearExistingInBox, placeBasesUnderRoom);
      setRoomPrompt('');
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Room generation failed.');
    } finally {
      setIsGeneratingRoom(false);
    }
  };

  const handleForgeSingleBlock = async () => {
    const trimmed = blockPrompt.trim();
    if (!trimmed) {
      setErrorMsg('Describe the Dungeon Block you want Gemini to create.');
      return;
    }

    const [cx, cz] = blockFootprint.split('x').map(Number);
    setErrorMsg(null);
    setIsForgingBlock(true);
    try {
      const blueprint = await generateAiBlockBlueprint({
        prompt: trimmed,
        cellsX: cx,
        cellsZ: cz,
        mode: blockMode,
        cellSizeMm,
        availableBlocks: availableBlockSummaries,
        aceSlots,
      });

      const metrics = buildAiBlockGeometry(blueprint, geometryMap, cellSizeMm);
      const slotColor =
        aceSlots.find((s) => s.slot === blueprint.defaultFilamentSlot)?.color || '#78808c';
      const thumbUrl = getTopDownBlockThumbnailUrl(
        metrics.geometry,
        blueprint.cellsX,
        blueprint.cellsZ,
        cellSizeMm,
        slotColor
      );

      setForgedPreview({
        blueprint,
        geometry: metrics.geometry,
        thumbUrl,
        widthMm: metrics.widthMm,
        depthMm: metrics.depthMm,
        heightMm: metrics.heightMm,
        volumeCm3: metrics.volumeCm3,
        triangleCount: metrics.triangleCount,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Block generation failed.');
    } finally {
      setIsForgingBlock(false);
    }
  };

  const handleSavePreviewToLibrary = async () => {
    if (!forgedPreview) return;
    setIsSavingBlock(true);
    setErrorMsg(null);
    try {
      await onSaveForgedBlock(forgedPreview.blueprint, forgedPreview.geometry.clone());
      setForgedPreview(null);
      setBlockPrompt('');
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not save block to library.');
    } finally {
      setIsSavingBlock(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-2xl bg-[#15171C] border border-white/10 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/[0.08] flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-amber-500/15 border border-amber-500/35 flex items-center justify-center text-[#F59E0B]">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-display text-base font-bold text-white">
                Gemini Dungeon Architect & Block Forge
              </h2>
              <p className="text-xs text-[#8B93A1]">
                Uses your available blocks and can kitbash or sculpt brand-new 3D-printable Dungeon Blocks
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#9CA3AF] hover:text-white hover:bg-white/[0.06]"
            aria-label="Close Gemini Architect"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="px-6 pt-3 pb-0 border-b border-white/[0.08] flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setTab('room');
              setErrorMsg(null);
            }}
            className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
              tab === 'room'
                ? 'border-[#F59E0B] text-white'
                : 'border-transparent text-[#8B93A1] hover:text-white'
            }`}
          >
            <Wand2 className="w-3.5 h-3.5" />
            <span>Generate Room Box</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('block');
              setErrorMsg(null);
            }}
            className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
              tab === 'block'
                ? 'border-[#F59E0B] text-white'
                : 'border-transparent text-[#8B93A1] hover:text-white'
            }`}
          >
            <Hammer className="w-3.5 h-3.5" />
            <span>Forge New Block</span>
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5">
          {errorMsg && (
            <div className="px-3.5 py-2.5 rounded-lg bg-red-500/12 border border-red-500/35 text-xs text-red-200">
              {errorMsg}
            </div>
          )}

          {tab === 'room' ? (
            <>
              {/* Drawn Room Area Summary */}
              <div className="px-4 py-3 rounded-xl bg-[#0D0E11] border border-white/[0.08] flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2 text-white">
                  <Layers className="w-4 h-4 text-[#F59E0B]" />
                  <span className="font-semibold">
                    {roomBox
                      ? `${widthCells} × ${depthCells} cells (${Math.round(widthCells * cellSizeMm)} × ${Math.round(depthCells * cellSizeMm)} mm)`
                      : 'No room box drawn yet'}
                  </span>
                </div>
                <div className="text-[#8B93A1] font-mono-tabular">
                  {activeFloorName} · {nonBaseBlocks.length} library block(s) ready
                </div>
              </div>

              {/* Room Prompt */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-white">
                  What is this room?
                </label>
                <textarea
                  rows={3}
                  value={roomPrompt}
                  onChange={(e) => setRoomPrompt(e.target.value)}
                  placeholder="Describe the room, doors, walls, and interior details (e.g. 'Stone dungeon throne room with south doorway, flanked by pillars and a raised dais in the north')..."
                  className="w-full px-3.5 py-2.5 text-sm bg-[#0D0E11] border border-white/10 rounded-xl text-white placeholder-[#6B7280] focus:outline-none focus:border-[#F59E0B] resize-none"
                  autoFocus
                />
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {ROOM_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setRoomPrompt(preset)}
                      className="px-2.5 py-1 text-[11px] bg-[#1E222B] hover:bg-[#272C37] text-[#D1D5DB] hover:text-white rounded-md border border-white/[0.06] transition-colors text-left"
                    >
                      {preset.split(' with ')[0]}
                    </button>
                  ))}
                </div>
              </div>

              {/* Generation Options */}
              <div className="space-y-2.5 pt-1">
                <label className="flex items-start gap-2.5 cursor-pointer p-3 rounded-xl bg-[#0D0E11] border border-white/[0.07] hover:border-amber-500/35 transition-colors">
                  <input
                    type="checkbox"
                    checked={allowNewBlocks}
                    onChange={(e) => setAllowNewBlocks(e.target.checked)}
                    className="mt-0.5 accent-[#F59E0B]"
                  />
                  <div className="text-xs">
                    <div className="font-semibold text-white">
                      Allow Gemini to kitbash or sculpt missing blocks
                    </div>
                    <div className="text-[#8B93A1] mt-0.5">
                      Prioritizes your imported STLs first, then automatically creates matching corners, doorways, floors, or room props as real 3D-printable `.STL` blocks saved to your library.
                    </div>
                  </div>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer px-3 py-2 rounded-lg text-xs text-[#D1D5DB]">
                  <input
                    type="checkbox"
                    checked={placeBasesUnderRoom}
                    onChange={(e) => setPlaceBasesUnderRoom(e.target.checked)}
                    className="mt-0.5 accent-[#F59E0B]"
                  />
                  <span>
                    Place Dungeon Blocks bases under this room (aligns height &amp; grid with existing rooms)
                  </span>
                </label>

                <label className="flex items-center gap-2.5 cursor-pointer px-3 py-2 rounded-lg text-xs text-[#D1D5DB]">
                  <input
                    type="checkbox"
                    checked={clearExistingInBox}
                    onChange={(e) => setClearExistingInBox(e.target.checked)}
                    className="accent-[#F59E0B]"
                  />
                  <span>Replace existing dungeon blocks inside this drawn box (keeps placed bases underneath)</span>
                </label>
              </div>
            </>
          ) : (
            <>
              {/* Standalone Block Forge */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-white">
                  Describe the Dungeon Block to create
                </label>
                <textarea
                  rows={3}
                  value={blockPrompt}
                  onChange={(e) => setBlockPrompt(e.target.value)}
                  placeholder="Describe a single printable Dungeon Block (e.g. 'Carved stone corner wall combining two straight walls', 'Ornate altar with steps', 'Arched iron doorway')..."
                  className="w-full px-3.5 py-2.5 text-sm bg-[#0D0E11] border border-white/10 rounded-xl text-white placeholder-[#6B7280] focus:outline-none focus:border-[#F59E0B] resize-none"
                />
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {BLOCK_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setBlockPrompt(preset)}
                      className="px-2.5 py-1 text-[11px] bg-[#1E222B] hover:bg-[#272C37] text-[#D1D5DB] hover:text-white rounded-md border border-white/[0.06] transition-colors text-left"
                    >
                      {preset.length > 36 ? `${preset.slice(0, 35)}…` : preset}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[#9CA3AF]">
                    Footprint Size ({cellSizeMm}mm Grid)
                  </label>
                  <div className="grid grid-cols-4 gap-1 p-1 bg-[#0D0E11] rounded-lg border border-white/[0.08] text-xs">
                    {(['1x1', '2x1', '2x2', '3x3'] as const).map((sz) => (
                      <button
                        key={sz}
                        type="button"
                        onClick={() => setBlockFootprint(sz)}
                        className={`py-1.5 rounded-md font-mono-tabular transition-colors ${
                          blockFootprint === sz
                            ? 'bg-[#F59E0B] text-[#0D0E11] font-semibold'
                            : 'text-[#9CA3AF] hover:text-white'
                        }`}
                      >
                        {sz}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[#9CA3AF]">
                    Creation Method
                  </label>
                  <div className="grid grid-cols-3 gap-1 p-1 bg-[#0D0E11] rounded-lg border border-white/[0.08] text-xs">
                    {(
                      [
                        ['auto', 'Auto'],
                        ['kitbash', 'Kitbash'],
                        ['procedural', 'New 3D'],
                      ] as const
                    ).map(([m, label]) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setBlockMode(m)}
                        className={`py-1.5 rounded-md transition-colors ${
                          blockMode === m
                            ? 'bg-[#222630] text-white font-semibold'
                            : 'text-[#9CA3AF] hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Forged Preview Card */}
              {forgedPreview && (
                <div className="p-4 rounded-xl bg-[#0D0E11] border border-amber-500/35 flex items-center gap-4">
                  <div className="w-24 h-24 rounded-lg bg-[#15171C] border border-white/10 shrink-0 overflow-hidden flex items-center justify-center">
                    {forgedPreview.thumbUrl ? (
                      <img
                        src={forgedPreview.thumbUrl}
                        alt={forgedPreview.blueprint.name}
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <Hammer className="w-6 h-6 text-[#F59E0B]" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-white truncate">
                        {forgedPreview.blueprint.name}
                      </span>
                      <span className="text-[11px] font-mono-tabular text-amber-300">
                        {forgedPreview.blueprint.buildMode === 'kitbash' ? 'Kitbashed' : 'Sculpted'}
                      </span>
                    </div>
                    <div className="text-xs text-[#9CA3AF] font-mono-tabular">
                      {forgedPreview.widthMm} × {forgedPreview.depthMm} × {forgedPreview.heightMm} mm ·{' '}
                      {forgedPreview.volumeCm3} cm³ · {forgedPreview.triangleCount.toLocaleString()} tris
                    </div>
                    <p className="text-[11px] text-[#8B93A1]">
                      Ready to save as a printable `.STL` block in your library with official Dungeon Blocks base fit.
                    </p>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-white/[0.08] bg-[#121419] flex items-center justify-between gap-3">
          <span className="text-[11px] text-[#8B93A1]">
            Powered by Gemini · Undo any generated room with Ctrl+Z
          </span>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-[#D1D5DB] hover:text-white bg-[#222630] hover:bg-[#2C313E] rounded-lg transition-colors"
            >
              Cancel
            </button>

            {tab === 'room' ? (
              <button
                type="button"
                disabled={isGeneratingRoom || !roomBox}
                onClick={handleGenerateRoom}
                className="px-4 py-2 text-xs font-semibold text-[#0D0E11] bg-[#F59E0B] hover:bg-[#D97706] disabled:opacity-50 rounded-lg flex items-center gap-1.5 transition-colors"
              >
                {isGeneratingRoom ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Building Room…</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Generate Room</span>
                  </>
                )}
              </button>
            ) : forgedPreview ? (
              <>
                <button
                  type="button"
                  disabled={isForgingBlock || isSavingBlock}
                  onClick={handleForgeSingleBlock}
                  className="px-3.5 py-2 text-xs font-medium text-white bg-[#222630] hover:bg-[#2C313E] disabled:opacity-50 rounded-lg transition-colors"
                >
                  Regenerate
                </button>
                <button
                  type="button"
                  disabled={isSavingBlock}
                  onClick={handleSavePreviewToLibrary}
                  className="px-4 py-2 text-xs font-semibold text-[#0D0E11] bg-[#F59E0B] hover:bg-[#D97706] disabled:opacity-50 rounded-lg flex items-center gap-1.5 transition-colors"
                >
                  {isSavingBlock ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Saving STL…</span>
                    </>
                  ) : (
                    <span>Save to Block Library</span>
                  )}
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={isForgingBlock}
                onClick={handleForgeSingleBlock}
                className="px-4 py-2 text-xs font-semibold text-[#0D0E11] bg-[#F59E0B] hover:bg-[#D97706] disabled:opacity-50 rounded-lg flex items-center gap-1.5 transition-colors"
              >
                {isForgingBlock ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Forging Block…</span>
                  </>
                ) : (
                  <>
                    <Hammer className="w-3.5 h-3.5" />
                    <span>Forge with Gemini</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
