import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Tag } from 'lucide-react';
import type {
  AceFilamentSlot,
  AceSlotId,
  BlockDefinition,
  DungeonFloor,
  FloorVisibilityMode,
  PlacedBlock,
  ToolMode,
} from '../types/dungeon';
import { getTopDownBlockSprite } from '../engine/topDownSpriteRenderer';

interface Viewport2DProps {
  cellSizeMm: number;
  floors: DungeonFloor[];
  activeFloorId: string;
  floorVisibility: FloorVisibilityMode;
  placedBlocks: PlacedBlock[];
  blockMap: Map<string, BlockDefinition>;
  geometryMap: Map<string, THREE.BufferGeometry>;
  geometryVersion: number;
  aceSlots: AceFilamentSlot[];
  activeFilamentSlot: AceSlotId;
  activeBlockId: string | null;
  activeRotation: 0 | 1 | 2 | 3;
  toolMode: ToolMode;
  selectedBlockIds: Set<string>;
  onPlaceCells: (cells: Array<{ gx: number; gz: number }>) => void;
  onEraseCells: (cells: Array<{ gx: number; gz: number }>) => void;
  onSelectIds: (ids: Set<string>, additive?: boolean) => void;
  onEyedropper: (blockId: string, rotation: 0 | 1 | 2 | 3) => void;
  onFinishAiRoomBox?: (box: { minGx: number; maxGx: number; minGz: number; maxGz: number }) => void;
}

export const Viewport2D: React.FC<Viewport2DProps> = ({
  cellSizeMm,
  floors,
  activeFloorId,
  floorVisibility,
  placedBlocks,
  blockMap,
  geometryMap,
  geometryVersion,
  aceSlots,
  activeFilamentSlot,
  activeBlockId,
  activeRotation,
  toolMode,
  selectedBlockIds,
  onPlaceCells,
  onEraseCells,
  onSelectIds,
  onEyedropper,
  onFinishAiRoomBox,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [camera, setCamera] = useState({ offsetX: 0, offsetY: 0, zoom: 76 });
  const [showLabels, setShowLabels] = useState(false);
  const [hoverCell, setHoverCell] = useState<{ gx: number; gz: number } | null>(null);
  const [dragState, setDragState] = useState<{
    kind: 'pan' | 'paint' | 'erase' | 'rect' | 'line' | 'marquee' | 'ai-room';
    startScreenX: number;
    startScreenY: number;
    startOffsetX: number;
    startOffsetY: number;
    startCell: { gx: number; gz: number };
    currentCell: { gx: number; gz: number };
  } | null>(null);

  const paintedThisStrokeRef = useRef<Set<string>>(new Set());

  const aceColorBySlot = useMemo(
    () => new Map(aceSlots.map((s) => [s.slot, s.color])),
    [aceSlots]
  );

  // Identify block currently under cursor (preferring dungeon blocks over bases underneath)
  const hoveredPlacedBlock = useMemo(() => {
    if (!hoverCell) return null;
    let baseHit: PlacedBlock | null = null;
    for (const pb of placedBlocks) {
      if (pb.floorId !== activeFloorId) continue;
      const def = blockMap.get(pb.blockId);
      if (!def) continue;
      const effX = pb.rotation % 2 === 0 ? def.cellsX : def.cellsZ;
      const effZ = pb.rotation % 2 === 0 ? def.cellsZ : def.cellsX;
      if (
        hoverCell.gx >= pb.gx &&
        hoverCell.gx < pb.gx + effX &&
        hoverCell.gz >= pb.gz &&
        hoverCell.gz < pb.gz + effZ
      ) {
        if (def.category !== 'base') return pb;
        baseHit = pb;
      }
    }
    return baseHit;
  }, [hoverCell, placedBlocks, activeFloorId, blockMap]);

  const screenToCell = useCallback(
    (clientX: number, clientY: number): { gx: number; gz: number } => {
      const canvas = canvasRef.current;
      if (!canvas) return { gx: 0, gz: 0 };
      const rect = canvas.getBoundingClientRect();
      const cx = rect.width / 2 + camera.offsetX;
      const cy = rect.height / 2 + camera.offsetY;
      const localX = clientX - rect.left - cx;
      const localY = clientY - rect.top - cy;
      return {
        gx: Math.floor(localX / camera.zoom),
        gz: Math.floor(localY / camera.zoom),
      };
    },
    [camera]
  );

  const getLineCells = (
    a: { gx: number; gz: number },
    b: { gx: number; gz: number }
  ): Array<{ gx: number; gz: number }> => {
    const dx = Math.abs(b.gx - a.gx);
    const dz = Math.abs(b.gz - a.gz);
    const out: Array<{ gx: number; gz: number }> = [];
    if (dx >= dz) {
      const step = b.gx >= a.gx ? 1 : -1;
      for (let x = a.gx; step > 0 ? x <= b.gx : x >= b.gx; x += step) {
        out.push({ gx: x, gz: a.gz });
      }
    } else {
      const step = b.gz >= a.gz ? 1 : -1;
      for (let z = a.gz; step > 0 ? z <= b.gz : z >= b.gz; z += step) {
        out.push({ gx: a.gx, gz: z });
      }
    }
    return out;
  };

  const getRectCells = (
    a: { gx: number; gz: number },
    b: { gx: number; gz: number }
  ): Array<{ gx: number; gz: number }> => {
    const minX = Math.min(a.gx, b.gx);
    const maxX = Math.max(a.gx, b.gx);
    const minZ = Math.min(a.gz, b.gz);
    const maxZ = Math.max(a.gz, b.gz);
    const out: Array<{ gx: number; gz: number }> = [];
    for (let x = minX; x <= maxX; x++) {
      for (let z = minZ; z <= maxZ; z++) {
        out.push({ gx: x, gz: z });
      }
    }
    return out;
  };

  // Draw detailed orthographic top-down 2D canvas using real shaded STL part renders
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (width === 0 || height === 0) return;

    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    // Background drafting surface
    ctx.fillStyle = '#0D0E11';
    ctx.fillRect(0, 0, width, height);

    const originX = width / 2 + camera.offsetX;
    const originY = height / 2 + camera.offsetY;
    const cellPx = camera.zoom;

    // Visible cell bounds
    const startCol = Math.floor(-originX / cellPx) - 1;
    const endCol = Math.ceil((width - originX) / cellPx) + 1;
    const startRow = Math.floor(-originY / cellPx) - 1;
    const endRow = Math.ceil((height - originY) / cellPx) + 1;

    // Grid lines (major lines every 3 cells = 105mm Dungeon Blocks 3x3 / XL grid)
    ctx.lineWidth = 1;
    for (let col = startCol; col <= endCol; col++) {
      const x = Math.round(originX + col * cellPx) + 0.5;
      ctx.strokeStyle = col % 3 === 0 ? 'rgba(255,255,255,0.11)' : 'rgba(255,255,255,0.04)';
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let row = startRow; row <= endRow; row++) {
      const y = Math.round(originY + row * cellPx) + 0.5;
      ctx.strokeStyle = row % 3 === 0 ? 'rgba(255,255,255,0.11)' : 'rgba(255,255,255,0.04)';
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    // Origin crosshairs
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.28)';
    ctx.beginPath();
    ctx.moveTo(originX, 0);
    ctx.lineTo(originX, height);
    ctx.moveTo(0, originY);
    ctx.lineTo(width, originY);
    ctx.stroke();

    // Helper to draw a real orthographic top-down shaded render of each placed STL/base part
    const drawBlockCell = (
      pb: { gx: number; gz: number; rotation: 0 | 1 | 2 | 3; filamentSlot?: AceSlotId },
      def: BlockDefinition,
      alpha: number,
      isSelected: boolean,
      isPreview = false,
      isGhostBelow = false
    ) => {
      const effX = pb.rotation % 2 === 0 ? def.cellsX : def.cellsZ;
      const effZ = pb.rotation % 2 === 0 ? def.cellsZ : def.cellsX;
      const x = originX + pb.gx * cellPx;
      const y = originY + pb.gz * cellPx;
      const w = effX * cellPx;
      const h = effZ * cellPx;

      // Viewport culling for snappy panning/zooming on large maps
      if (x + w < -cellPx || x > width + cellPx || y + h < -cellPx || y > height + cellPx) {
        return;
      }

      const colorHex =
        def.category === 'base'
          ? def.color || '#465063'
          : aceColorBySlot.get(pb.filamentSlot ?? def.defaultFilamentSlot ?? 1) ??
            def.color ??
            '#78808c';

      const geom = geometryMap.get(def.id);
      const sprite = geom
        ? getTopDownBlockSprite(geom, def.cellsX, def.cellsZ, cellSizeMm, colorHex)
        : null;

      ctx.save();
      ctx.globalAlpha = alpha;

      // Rotate around tile center matching 3D clockwise rotation (rotation * 90deg)
      ctx.translate(x + w / 2, y + h / 2);
      ctx.rotate((pb.rotation * Math.PI) / 2);

      const rw = def.cellsX * cellPx;
      const rh = def.cellsZ * cellPx;

      if (sprite) {
        // Draw full millimeter-accurate top-down shaded mesh flush edge-to-edge
        ctx.drawImage(sprite, -rw / 2, -rh / 2, rw, rh);
      } else {
        // Fallback while geometry is loading from disk
        ctx.fillStyle = colorHex;
        ctx.fillRect(-rw / 2 + 1, -rh / 2 + 1, rw - 2, rh - 2);
      }

      // Restore unrotated coordinate frame centered on tile for crisp borders & optional labels
      ctx.rotate(-(pb.rotation * Math.PI) / 2);

      if (isSelected) {
        ctx.fillStyle = 'rgba(245, 158, 11, 0.16)';
        ctx.fillRect(-w / 2, -h / 2, w, h);
        ctx.strokeStyle = '#F59E0B';
        ctx.lineWidth = 2.5;
        ctx.strokeRect(-w / 2 + 1.25, -h / 2 + 1.25, w - 2.5, h - 2.5);
      } else if (isPreview) {
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.9)';
        ctx.lineWidth = 1.75;
        ctx.setLineDash([5, 3]);
        ctx.strokeRect(-w / 2 + 1, -h / 2 + 1, w - 2, h - 2);
        ctx.setLineDash([]);
      } else if (isGhostBelow) {
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(-w / 2 + 0.5, -h / 2 + 0.5, w - 1, h - 1);
        ctx.setLineDash([]);
      } else {
        // Subtle seam hairline so grid alignment stays clear without obscuring stonework
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
        ctx.lineWidth = 0.75;
        ctx.strokeRect(-w / 2 + 0.5, -h / 2 + 0.5, w - 1, h - 1);
      }

      // Optional crisp label badge (only when toggled on and zoomed in enough)
      if (showLabels && !isGhostBelow && cellPx >= 48) {
        const shortName = def.name.length > 14 ? `${def.name.slice(0, 13)}…` : def.name;
        ctx.font = '600 10px "Plus Jakarta Sans", sans-serif';
        const textW = ctx.measureText(shortName).width;
        const padX = 5;
        const pillW = Math.min(w - 6, textW + padX * 2);
        const pillH = 16;
        ctx.fillStyle = 'rgba(13, 14, 17, 0.78)';
        ctx.fillRect(-pillW / 2, h / 2 - pillH - 4, pillW, pillH);
        ctx.fillStyle = 'rgba(241, 243, 245, 0.92)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(shortName, 0, h / 2 - pillH / 2 - 4, pillW - 4);
      }

      ctx.restore();
    };

    // Render floor below ghosting with actual top-down STL shapes so multi-floor walls align cleanly
    const sortedFloors = [...floors].sort((a, b) => a.levelIndex - b.levelIndex);
    const activeFloorIdx = sortedFloors.findIndex((f) => f.id === activeFloorId);
    const belowFloor = activeFloorIdx > 0 ? sortedFloors[activeFloorIdx - 1] : null;

    if (belowFloor && floorVisibility !== 'active') {
      const belowBlocks = placedBlocks
        .filter((b) => b.floorId === belowFloor.id)
        .sort((a, b) => {
          const aIsBase = blockMap.get(a.blockId)?.category === 'base' ? 0 : 1;
          const bIsBase = blockMap.get(b.blockId)?.category === 'base' ? 0 : 1;
          return aIsBase - bIsBase;
        });
      for (const pb of belowBlocks) {
        const def = blockMap.get(pb.blockId);
        if (!def) continue;
        drawBlockCell(pb, def, 0.28, false, false, true);
      }
    }

    // Draw active floor blocks (bases underneath, dungeon blocks on top)
    const activeBlocks = placedBlocks
      .filter((b) => b.floorId === activeFloorId)
      .sort((a, b) => {
        const aIsBase = blockMap.get(a.blockId)?.category === 'base' ? 0 : 1;
        const bIsBase = blockMap.get(b.blockId)?.category === 'base' ? 0 : 1;
        return aIsBase - bIsBase;
      });
    for (const pb of activeBlocks) {
      const def = blockMap.get(pb.blockId);
      if (!def) continue;
      drawBlockCell(pb, def, 1, selectedBlockIds.has(pb.id), false, false);
    }

    // Draw interactive tool preview (hover ghost, rect fill, line, marquee) with actual top-down part shape
    const activeDef = activeBlockId ? blockMap.get(activeBlockId) : undefined;
    if (dragState && (dragState.kind === 'rect' || dragState.kind === 'line') && activeDef) {
      const previewCells =
        dragState.kind === 'rect'
          ? getRectCells(dragState.startCell, dragState.currentCell)
          : getLineCells(dragState.startCell, dragState.currentCell);
      for (const cell of previewCells) {
        drawBlockCell(
          { gx: cell.gx, gz: cell.gz, rotation: activeRotation, filamentSlot: activeFilamentSlot },
          activeDef,
          0.72,
          false,
          true,
          false
        );
      }
    } else if (dragState && dragState.kind === 'marquee') {
      const minX = Math.min(dragState.startCell.gx, dragState.currentCell.gx);
      const maxX = Math.max(dragState.startCell.gx, dragState.currentCell.gx);
      const minZ = Math.min(dragState.startCell.gz, dragState.currentCell.gz);
      const maxZ = Math.max(dragState.startCell.gz, dragState.currentCell.gz);
      const rx = originX + minX * cellPx;
      const ry = originY + minZ * cellPx;
      const rw = (maxX - minX + 1) * cellPx;
      const rh = (maxZ - minZ + 1) * cellPx;
      ctx.fillStyle = 'rgba(245, 158, 11, 0.14)';
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = '#F59E0B';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(rx, ry, rw, rh);
    } else if (dragState && dragState.kind === 'ai-room') {
      const minX = Math.min(dragState.startCell.gx, dragState.currentCell.gx);
      const maxX = Math.max(dragState.startCell.gx, dragState.currentCell.gx);
      const minZ = Math.min(dragState.startCell.gz, dragState.currentCell.gz);
      const maxZ = Math.max(dragState.startCell.gz, dragState.currentCell.gz);
      const cols = Math.min(16, maxX - minX + 1);
      const rows = Math.min(16, maxZ - minZ + 1);
      const rx = originX + minX * cellPx;
      const ry = originY + minZ * cellPx;
      const rw = cols * cellPx;
      const rh = rows * cellPx;

      ctx.fillStyle = 'rgba(245, 158, 11, 0.18)';
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = '#F59E0B';
      ctx.lineWidth = 2.25;
      ctx.setLineDash([7, 4]);
      ctx.strokeRect(rx + 1, ry + 1, rw - 2, rh - 2);
      ctx.setLineDash([]);

      // Dimension badge centered inside drawn room box
      const label = `AI Room: ${cols}×${rows} (${Math.round(cols * cellSizeMm)}×${Math.round(rows * cellSizeMm)} mm)`;
      ctx.font = '600 12px "Plus Jakarta Sans", sans-serif';
      const tw = ctx.measureText(label).width;
      const bw = tw + 18;
      const bh = 26;
      const bx = rx + rw / 2 - bw / 2;
      const by = ry + rh / 2 - bh / 2;
      ctx.fillStyle = 'rgba(13, 14, 17, 0.92)';
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.7)';
      ctx.lineWidth = 1;
      ctx.strokeRect(bx, by, bw, bh);
      ctx.fillStyle = '#FDE68A';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, rx + rw / 2, ry + rh / 2);
    } else if (hoverCell && toolMode === 'ai-room') {
      const x = originX + hoverCell.gx * cellPx;
      const y = originY + hoverCell.gz * cellPx;
      ctx.fillStyle = 'rgba(245, 158, 11, 0.16)';
      ctx.fillRect(x, y, cellPx, cellPx);
      ctx.strokeStyle = '#F59E0B';
      ctx.lineWidth = 1.75;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(x + 1, y + 1, cellPx - 2, cellPx - 2);
      ctx.setLineDash([]);
    } else if (
      hoverCell &&
      activeDef &&
      (toolMode === 'paint' || toolMode === 'rect' || toolMode === 'line')
    ) {
      drawBlockCell(
        {
          gx: hoverCell.gx,
          gz: hoverCell.gz,
          rotation: activeRotation,
          filamentSlot: activeFilamentSlot,
        },
        activeDef,
        0.72,
        false,
        true,
        false
      );
    } else if (hoverCell && toolMode === 'erase') {
      const x = originX + hoverCell.gx * cellPx;
      const y = originY + hoverCell.gz * cellPx;
      ctx.fillStyle = 'rgba(239, 68, 68, 0.24)';
      ctx.fillRect(x, y, cellPx, cellPx);
      ctx.strokeStyle = '#EF4444';
      ctx.lineWidth = 1.75;
      ctx.strokeRect(x + 1, y + 1, cellPx - 2, cellPx - 2);
    }

    ctx.restore();
  }, [
    camera,
    cellSizeMm,
    floors,
    activeFloorId,
    floorVisibility,
    placedBlocks,
    blockMap,
    geometryMap,
    geometryVersion,
    aceColorBySlot,
    activeFilamentSlot,
    activeBlockId,
    activeRotation,
    toolMode,
    selectedBlockIds,
    hoverCell,
    dragState,
    showLabels,
  ]);

  // Resize observer to keep canvas sharp
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setCamera((c) => ({ ...c }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Zoom smoothly toward the mouse cursor so inspecting fine part detail is effortless
  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left - rect.width / 2;
    const my = e.clientY - rect.top - rect.height / 2;
    const factor = e.deltaY < 0 ? 1.14 : 0.88;

    setCamera((prev) => {
      const nextZoom = Math.max(24, Math.min(240, prev.zoom * factor));
      const ratio = nextZoom / prev.zoom;
      return {
        zoom: nextZoom,
        offsetX: mx - (mx - prev.offsetX) * ratio,
        offsetY: my - (my - prev.offsetY) * ratio,
      };
    });
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore InvalidStateError for inactive or synthetic pointer IDs
    }
    const cell = screenToCell(e.clientX, e.clientY);

    // Middle click or Right click -> Pan
    if (e.button === 1 || e.button === 2) {
      setDragState({
        kind: 'pan',
        startScreenX: e.clientX,
        startScreenY: e.clientY,
        startOffsetX: camera.offsetX,
        startOffsetY: camera.offsetY,
        startCell: cell,
        currentCell: cell,
      });
      return;
    }

    if (toolMode === 'eyedropper') {
      let baseHit: PlacedBlock | null = null;
      let topHit: PlacedBlock | null = null;
      for (const b of placedBlocks) {
        if (b.floorId !== activeFloorId) continue;
        const def = blockMap.get(b.blockId);
        if (!def) continue;
        const effX = b.rotation % 2 === 0 ? def.cellsX : def.cellsZ;
        const effZ = b.rotation % 2 === 0 ? def.cellsZ : def.cellsX;
        if (
          cell.gx >= b.gx &&
          cell.gx < b.gx + effX &&
          cell.gz >= b.gz &&
          cell.gz < b.gz + effZ
        ) {
          if (def.category === 'base') baseHit = b;
          else topHit = b;
        }
      }
      const hit = topHit || baseHit;
      if (hit) {
        onEyedropper(hit.blockId, hit.rotation);
      }
      return;
    }

    if (toolMode === 'paint') {
      paintedThisStrokeRef.current = new Set([`${cell.gx},${cell.gz}`]);
      onPlaceCells([cell]);
      setDragState({
        kind: 'paint',
        startScreenX: e.clientX,
        startScreenY: e.clientY,
        startOffsetX: camera.offsetX,
        startOffsetY: camera.offsetY,
        startCell: cell,
        currentCell: cell,
      });
    } else if (toolMode === 'erase') {
      paintedThisStrokeRef.current = new Set([`${cell.gx},${cell.gz}`]);
      onEraseCells([cell]);
      setDragState({
        kind: 'erase',
        startScreenX: e.clientX,
        startScreenY: e.clientY,
        startOffsetX: camera.offsetX,
        startOffsetY: camera.offsetY,
        startCell: cell,
        currentCell: cell,
      });
    } else if (toolMode === 'rect' || toolMode === 'line') {
      setDragState({
        kind: toolMode,
        startScreenX: e.clientX,
        startScreenY: e.clientY,
        startOffsetX: camera.offsetX,
        startOffsetY: camera.offsetY,
        startCell: cell,
        currentCell: cell,
      });
    } else if (toolMode === 'ai-room') {
      setDragState({
        kind: 'ai-room',
        startScreenX: e.clientX,
        startScreenY: e.clientY,
        startOffsetX: camera.offsetX,
        startOffsetY: camera.offsetY,
        startCell: cell,
        currentCell: cell,
      });
    } else if (toolMode === 'select') {
      setDragState({
        kind: 'marquee',
        startScreenX: e.clientX,
        startScreenY: e.clientY,
        startOffsetX: camera.offsetX,
        startOffsetY: camera.offsetY,
        startCell: cell,
        currentCell: cell,
      });
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const cell = screenToCell(e.clientX, e.clientY);
    setHoverCell(cell);

    if (!dragState) return;

    if (dragState.kind === 'pan') {
      setCamera((prev) => ({
        ...prev,
        offsetX: dragState.startOffsetX + (e.clientX - dragState.startScreenX),
        offsetY: dragState.startOffsetY + (e.clientY - dragState.startScreenY),
      }));
      return;
    }

    if (dragState.kind === 'paint') {
      const key = `${cell.gx},${cell.gz}`;
      if (!paintedThisStrokeRef.current.has(key)) {
        paintedThisStrokeRef.current.add(key);
        onPlaceCells([cell]);
      }
      return;
    }

    if (dragState.kind === 'erase') {
      const key = `${cell.gx},${cell.gz}`;
      if (!paintedThisStrokeRef.current.has(key)) {
        paintedThisStrokeRef.current.add(key);
        onEraseCells([cell]);
      }
      return;
    }

    setDragState((prev) => (prev ? { ...prev, currentCell: cell } : null));
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (!dragState) return;

    if (dragState.kind === 'rect') {
      onPlaceCells(getRectCells(dragState.startCell, dragState.currentCell));
    } else if (dragState.kind === 'line') {
      onPlaceCells(getLineCells(dragState.startCell, dragState.currentCell));
    } else if (dragState.kind === 'ai-room') {
      const minGx = Math.min(dragState.startCell.gx, dragState.currentCell.gx);
      const maxGx = Math.min(minGx + 15, Math.max(dragState.startCell.gx, dragState.currentCell.gx));
      const minGz = Math.min(dragState.startCell.gz, dragState.currentCell.gz);
      const maxGz = Math.min(minGz + 15, Math.max(dragState.startCell.gz, dragState.currentCell.gz));
      onFinishAiRoomBox?.({ minGx, maxGx, minGz, maxGz });
    } else if (dragState.kind === 'marquee') {
      const minX = Math.min(dragState.startCell.gx, dragState.currentCell.gx);
      const maxX = Math.max(dragState.startCell.gx, dragState.currentCell.gx);
      const minZ = Math.min(dragState.startCell.gz, dragState.currentCell.gz);
      const maxZ = Math.max(dragState.startCell.gz, dragState.currentCell.gz);
      const matched = placedBlocks
        .filter((b) => {
          if (b.floorId !== activeFloorId) return false;
          const def = blockMap.get(b.blockId);
          const effX = def ? (b.rotation % 2 === 0 ? def.cellsX : def.cellsZ) : 1;
          const effZ = def ? (b.rotation % 2 === 0 ? def.cellsZ : def.cellsX) : 1;
          return (
            b.gx + effX - 1 >= minX &&
            b.gx <= maxX &&
            b.gz + effZ - 1 >= minZ &&
            b.gz <= maxZ
          );
        })
        .map((b) => b.id);
      onSelectIds(new Set(matched), e.shiftKey);
    }

    setDragState(null);
  };

  const hoveredDef = hoveredPlacedBlock ? blockMap.get(hoveredPlacedBlock.blockId) : null;

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full overflow-hidden select-none bg-[#0D0E11]"
      onContextMenu={(e) => e.preventDefault()}
    >
      <canvas
        ref={canvasRef}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => setHoverCell(null)}
        className="block w-full h-full cursor-crosshair"
      />

      {/* Minimal top-right coordinate, hovered part readout & label toggle */}
      <div className="absolute top-4 right-4 flex items-center gap-2">
        <div className="pointer-events-none px-3 py-1.5 rounded-lg bg-[#15171C]/95 border border-white/[0.08] text-xs font-mono-tabular text-[#9CA3AF] flex items-center gap-3">
          {hoveredDef && hoveredPlacedBlock && (
            <>
              <span className="text-amber-200 font-sans font-medium max-w-[180px] truncate">
                {hoveredDef.name} ({hoveredPlacedBlock.rotation * 90}°)
              </span>
              <span aria-hidden="true">·</span>
            </>
          )}
          <span>
            Cell: {hoverCell ? `${hoverCell.gx}, ${hoverCell.gz}` : '—'}
          </span>
          <span aria-hidden="true">·</span>
          <span>{cellSizeMm}mm Grid</span>
          <span aria-hidden="true">·</span>
          <span>Scroll: Zoom · Right-drag: Pan</span>
        </div>

        <button
          type="button"
          onClick={() => setShowLabels((v) => !v)}
          className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 transition-colors ${
            showLabels
              ? 'bg-amber-500/20 border-amber-500/40 text-amber-200'
              : 'bg-[#15171C]/95 border-white/[0.08] text-[#9CA3AF] hover:text-white'
          }`}
          title="Toggle part name labels on 2D tiles"
        >
          <Tag className="w-3.5 h-3.5" />
          <span>Labels</span>
        </button>
      </div>
    </div>
  );
};
