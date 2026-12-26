import React, { useMemo, useState } from 'react';
import { CheckCircle2, Download, Minus, Plus, Printer, X } from 'lucide-react';
import type { BlockDefinition, PlacedBlock } from '../types/dungeon';

interface InventoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  blocks: BlockDefinition[];
  placedBlocks: PlacedBlock[];
  onUpdateOwnedCount: (blockId: string, nextCount: number) => Promise<void>;
  onOpenExportUnprinted: () => void;
}

export const InventoryModal: React.FC<InventoryModalProps> = ({
  isOpen,
  onClose,
  blocks,
  placedBlocks,
  onUpdateOwnedCount,
  onOpenExportUnprinted,
}) => {
  const [filterMode, setFilterMode] = useState<'in-map' | 'to-print' | 'all'>('in-map');

  const usageMap = useMemo(() => {
    const counts = new Map<string, number>();
    for (const pb of placedBlocks) {
      counts.set(pb.blockId, (counts.get(pb.blockId) || 0) + 1);
    }
    return counts;
  }, [placedBlocks]);

  const rows = useMemo(() => {
    return blocks
      .map((block) => {
        const usedInMap = usageMap.get(block.id) || 0;
        const owned = block.ownedPrintedCount || 0;
        const toPrint = Math.max(0, usedInMap - owned);
        const estGramsEach = Number((block.volumeCm3 * 1.24 * 0.58).toFixed(1));
        return {
          block,
          usedInMap,
          owned,
          toPrint,
          estGramsEach,
          neededGrams: Number((toPrint * estGramsEach).toFixed(1)),
        };
      })
      .filter((r) => {
        if (filterMode === 'to-print') return r.toPrint > 0;
        if (filterMode === 'in-map') return r.usedInMap > 0 || r.owned > 0;
        return true;
      })
      .sort((a, b) => b.toPrint - a.toPrint || b.usedInMap - a.usedInMap);
  }, [blocks, usageMap, filterMode]);

  const summary = useMemo(() => {
    let totalUsed = 0;
    let totalAlreadyCovered = 0;
    let totalToPrint = 0;
    let totalGrams = 0;
    for (const block of blocks) {
      const used = usageMap.get(block.id) || 0;
      const owned = block.ownedPrintedCount || 0;
      const toPrint = Math.max(0, used - owned);
      totalUsed += used;
      totalAlreadyCovered += Math.min(used, owned);
      totalToPrint += toPrint;
      totalGrams += toPrint * block.volumeCm3 * 1.24 * 0.58;
    }
    return {
      totalUsed,
      totalAlreadyCovered,
      totalToPrint,
      totalGrams: Number(totalGrams.toFixed(0)),
    };
  }, [blocks, usageMap]);

  if (!isOpen) return null;

  const handleMarkAllMapPrinted = async () => {
    for (const row of rows) {
      if (row.toPrint > 0) {
        await onUpdateOwnedCount(row.block.id, row.usedInMap);
      }
    }
  };

  const handleDownloadCsv = () => {
    const header = ['Block Name', 'Source', 'Used in Map', 'Already Owned/Printed', 'Still To Print', 'Est PLA (g)'];
    const lines = [
      header.join(','),
      ...rows.map((r) =>
        [
          `"${r.block.name.replace(/"/g, '""')}"`,
          r.block.source,
          r.usedInMap,
          r.owned,
          r.toPrint,
          r.neededGrams,
        ].join(',')
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'stonegrid_print_inventory.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-5xl max-h-[88vh] bg-[#15171C] border border-white/10 rounded-xl flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/[0.08] flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-white">
              Printed &amp; Owned Block Inventory
            </h2>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              Track blocks you already own or have printed in SQLite so Stonegrid never queues duplicates.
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

        {/* Summary Strip */}
        <div className="px-6 py-4 bg-[#121419] border-b border-white/[0.08] grid grid-cols-2 sm:grid-cols-4 gap-6">
          <div>
            <p className="text-xs text-[#6B7280]">Blocks in Current Map</p>
            <p className="text-2xl font-display font-bold text-white font-mono-tabular mt-0.5">
              {summary.totalUsed}
            </p>
          </div>
          <div>
            <p className="text-xs text-[#6B7280]">Already Owned / Printed</p>
            <p className="text-2xl font-display font-bold text-emerald-400 font-mono-tabular mt-0.5">
              {summary.totalAlreadyCovered}
            </p>
          </div>
          <div>
            <p className="text-xs text-[#6B7280]">Still Needed to Print</p>
            <p className="text-2xl font-display font-bold text-[#F59E0B] font-mono-tabular mt-0.5">
              {summary.totalToPrint}
            </p>
          </div>
          <div>
            <p className="text-xs text-[#6B7280]">Remaining Filament</p>
            <p className="text-2xl font-display font-bold text-white font-mono-tabular mt-0.5">
              {summary.totalGrams} g
            </p>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="px-6 py-3 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-[#0D0E11] rounded-lg border border-white/[0.06]">
            {(
              [
                ['in-map', 'In Map or Owned'],
                ['to-print', 'Still Needed to Print'],
                ['all', 'Full Catalog'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilterMode(key)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  filterMode === key
                    ? 'bg-[#222630] text-white'
                    : 'text-[#9CA3AF] hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadCsv}
              className="px-3 py-1.5 text-xs font-medium text-[#D1D5DB] hover:text-white bg-[#1B1E26] border border-white/10 rounded-lg flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export CSV</span>
            </button>
            <button
              type="button"
              disabled={summary.totalToPrint === 0}
              onClick={handleMarkAllMapPrinted}
              className="px-3 py-1.5 text-xs font-medium text-emerald-200 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 rounded-lg flex items-center gap-1.5 disabled:opacity-40"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Mark All Map Blocks Printed</span>
            </button>
          </div>
        </div>

        {/* Tabular Inventory Table */}
        <div className="flex-1 overflow-y-auto px-6 py-3">
          {rows.length === 0 ? (
            <div className="py-14 text-center text-sm text-[#9CA3AF]">
              {filterMode === 'to-print'
                ? 'All blocks used in this map are already covered by your owned printed stock.'
                : 'No blocks match this filter yet. Place blocks on your map or import STLs from Google Drive.'}
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-white/[0.08] text-xs text-[#6B7280]">
                  <th className="py-2.5 pr-4 font-medium">Block</th>
                  <th className="py-2.5 px-3 font-medium">Source</th>
                  <th className="py-2.5 px-3 font-medium text-right">Used in Map</th>
                  <th className="py-2.5 px-3 font-medium text-center">Owned / Printed</th>
                  <th className="py-2.5 px-3 font-medium text-right">To Print</th>
                  <th className="py-2.5 pl-3 font-medium text-right">Est. PLA</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06] text-sm">
                {rows.map(({ block, usedInMap, owned, toPrint, neededGrams }) => (
                  <tr key={block.id} className="hover:bg-white/[0.02]">
                    <td className="py-3 pr-4">
                      <div className="font-medium text-white">{block.name}</div>
                      <div className="text-xs text-[#6B7280] font-mono-tabular">
                        {block.widthMm}×{block.depthMm}×{block.heightMm}mm · {block.cellsX}×
                        {block.cellsZ} cell
                      </div>
                    </td>
                    <td className="py-3 px-3 text-xs text-[#9CA3AF] capitalize">
                      {block.source.replace('-', ' ')}
                    </td>
                    <td className="py-3 px-3 text-right font-mono-tabular text-white">
                      {usedInMap}
                    </td>
                    <td className="py-3 px-3">
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onUpdateOwnedCount(block.id, Math.max(0, owned - 1))}
                          className="w-7 h-7 rounded bg-[#222630] hover:bg-[#2C313E] flex items-center justify-center text-white"
                          aria-label={`Decrease owned count for ${block.name}`}
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <input
                          type="number"
                          min={0}
                          max={9999}
                          value={owned}
                          onChange={(e) =>
                            onUpdateOwnedCount(
                              block.id,
                              Math.max(0, Math.round(Number(e.target.value) || 0))
                            )
                          }
                          className="w-16 text-center py-1 bg-[#0D0E11] border border-white/10 rounded text-sm font-mono-tabular text-white focus:outline-none focus:border-[#F59E0B]"
                        />
                        <button
                          type="button"
                          onClick={() => onUpdateOwnedCount(block.id, owned + 1)}
                          className="w-7 h-7 rounded bg-[#222630] hover:bg-[#2C313E] flex items-center justify-center text-white"
                          aria-label={`Increase owned count for ${block.name}`}
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                    <td className="py-3 px-3 text-right font-mono-tabular font-semibold">
                      {toPrint === 0 ? (
                        <span className="text-emerald-400">0 · Ready</span>
                      ) : (
                        <span className="text-[#F59E0B]">{toPrint} needed</span>
                      )}
                    </td>
                    <td className="py-3 pl-3 text-right font-mono-tabular text-[#9CA3AF]">
                      {toPrint > 0 ? `${neededGrams} g` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-white/[0.08] bg-[#121419] flex items-center justify-between gap-4">
          <p className="text-xs text-[#9CA3AF]">
            Owned counts save immediately to SQLite and apply across all maps.
          </p>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm text-[#9CA3AF] hover:text-white"
            >
              Close
            </button>
            <button
              type="button"
              disabled={summary.totalToPrint === 0}
              onClick={() => {
                onClose();
                onOpenExportUnprinted();
              }}
              className="px-4 py-2 text-sm font-semibold bg-[#F59E0B] hover:bg-[#D97706] text-[#0D0E11] rounded-lg flex items-center gap-2 disabled:opacity-40 whitespace-nowrap"
            >
              <Printer className="w-4 h-4" />
              <span>Export {summary.totalToPrint} Unprinted Blocks</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
