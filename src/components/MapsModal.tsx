import React, { useState } from 'react';
import { Copy, FolderOpen, Plus, Trash2, X } from 'lucide-react';
import type { DungeonMap } from '../types/dungeon';

interface MapsModalProps {
  isOpen: boolean;
  onClose: () => void;
  maps: DungeonMap[];
  activeMapId: string;
  onSelectMap: (mapId: string) => void;
  onCreateMap: (name: string) => void;
  onDuplicateMap: (map: DungeonMap) => void;
  onDeleteMap: (mapId: string) => void;
}

export const MapsModal: React.FC<MapsModalProps> = ({
  isOpen,
  onClose,
  maps,
  activeMapId,
  onSelectMap,
  onCreateMap,
  onDuplicateMap,
  onDeleteMap,
}) => {
  const [newName, setNewName] = useState('');

  if (!isOpen) return null;

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim() || `Dungeon ${maps.length + 1}`;
    onCreateMap(trimmed);
    setNewName('');
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-2xl max-h-[82vh] bg-[#15171C] border border-white/10 rounded-xl flex flex-col overflow-hidden shadow-2xl">
        <div className="px-6 py-4 border-b border-white/[0.08] flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-white">
              Saved Dungeon Maps (SQLite)
            </h2>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              All multi-floor maps save automatically to your SQLite database volume.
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

        <form
          onSubmit={handleCreate}
          className="px-6 py-4 bg-[#121419] border-b border-white/[0.08] flex items-center gap-3"
        >
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="New dungeon map name (e.g. Crypt of the Iron Lich)..."
            className="flex-1 px-3 py-2 text-sm bg-[#0D0E11] border border-white/10 rounded-lg text-white placeholder-[#6B7280] focus:outline-none focus:border-[#F59E0B]"
          />
          <button
            type="submit"
            className="px-4 py-2 text-sm font-semibold bg-[#F59E0B] hover:bg-[#D97706] text-[#0D0E11] rounded-lg flex items-center gap-1.5 whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>New Map</span>
          </button>
        </form>

        <div className="flex-1 overflow-y-auto p-6 space-y-2.5">
          {maps.map((m) => {
            const isCurrent = m.id === activeMapId;
            return (
              <div
                key={m.id}
                className={`px-4 py-3 rounded-lg border flex items-center justify-between gap-4 transition-colors ${
                  isCurrent
                    ? 'bg-amber-500/10 border-[#F59E0B]/50'
                    : 'bg-[#121419] border-white/[0.06] hover:border-white/15'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-white truncate">{m.name}</span>
                    {isCurrent && (
                      <span className="text-xs text-[#F59E0B] font-medium">Active</span>
                    )}
                  </div>
                  <p className="text-xs text-[#9CA3AF] font-mono-tabular mt-0.5">
                    {m.floors.length} floor(s) · {m.placedBlocks.length} blocks · {m.cellSizeMm}mm
                    grid
                  </p>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {!isCurrent && (
                    <button
                      type="button"
                      onClick={() => {
                        onSelectMap(m.id);
                        onClose();
                      }}
                      className="px-3 py-1.5 text-xs font-medium bg-[#222630] hover:bg-[#2B303D] text-white rounded-lg flex items-center gap-1.5"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>Open</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onDuplicateMap(m)}
                    className="p-2 text-[#9CA3AF] hover:text-white rounded-lg hover:bg-white/[0.06]"
                    title="Duplicate map"
                  >
                    <Copy className="w-4 h-4" />
                  </button>
                  {maps.length > 1 && (
                    <button
                      type="button"
                      onClick={() => onDeleteMap(m.id)}
                      className="p-2 text-[#9CA3AF] hover:text-red-400 rounded-lg hover:bg-red-500/10"
                      title="Delete map"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
