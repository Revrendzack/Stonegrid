import React, { useState } from 'react';
import type { User } from 'firebase/auth';
import {
  CheckCircle2,
  Database,
  FolderOpen,
  HardDrive,
  Link2,
  LogOut,
  Palette,
  Ruler,
  X,
} from 'lucide-react';
import type { AceFilamentSlot, AceSlotId } from '../types/dungeon';
import { extractDriveFolderId } from './DriveBrowserModal';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: User | null;
  isDriveConnected: boolean;
  isSigningIn: boolean;
  authNotice: string | null;
  sharedFolderId: string;
  onChangeSharedFolderId: (folderId: string) => void;
  onConnectDrive: () => Promise<void>;
  onDisconnectDrive: () => Promise<void>;
  onOpenDriveBrowser: () => void;
  cellSizeMm: number;
  onChangeCellSizeMm: (mm: number) => void;
  aceSlots: AceFilamentSlot[];
  onChangeAceSlot: (slot: AceSlotId, updates: Partial<Pick<AceFilamentSlot, 'name' | 'color'>>) => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  user,
  isDriveConnected,
  isSigningIn,
  authNotice,
  sharedFolderId,
  onChangeSharedFolderId,
  onConnectDrive,
  onDisconnectDrive,
  onOpenDriveBrowser,
  cellSizeMm,
  onChangeCellSizeMm,
  aceSlots,
  onChangeAceSlot,
}) => {
  const [customCellMm, setCustomCellMm] = useState(String(cellSizeMm));
  const [folderInput, setFolderInput] = useState(sharedFolderId);

  React.useEffect(() => {
    if (isOpen) {
      setCustomCellMm(String(cellSizeMm));
      setFolderInput(sharedFolderId);
    }
  }, [isOpen, cellSizeMm, sharedFolderId]);

  if (!isOpen) return null;

  const applyCustomCellSize = () => {
    const parsed = Number(customCellMm);
    if (Number.isFinite(parsed) && parsed >= 10 && parsed <= 150) {
      onChangeCellSizeMm(parsed);
    }
  };

  const applySharedFolder = () => {
    if (!folderInput.trim()) return;
    const extracted = extractDriveFolderId(folderInput);
    onChangeSharedFolderId(extracted);
    setFolderInput(extracted);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-2xl max-h-[88vh] bg-[#15171C] border border-white/10 rounded-xl flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/[0.08] flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-white">Studio Settings</h2>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              Anycubic Kobra 3 + ACE Pro 4-color spools, Dungeon Blocks Drive folder, and grid scale.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-[#9CA3AF] hover:text-white rounded-lg hover:bg-white/[0.06]"
            aria-label="Close settings"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Anycubic ACE Pro 4-Color Spools */}
          <section className="p-4 rounded-lg bg-[#101217] border border-white/[0.08] space-y-3.5">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-amber-500/10 border border-amber-500/20 flex items-center justify-center shrink-0">
                <Palette className="w-4 h-4 text-[#F59E0B]" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-white">
                  Anycubic Kobra 3 · ACE Pro 4-Color Spools
                </h3>
                <p className="text-xs text-[#9CA3AF] mt-0.5">
                  Configure the 4 filament spools loaded in your ACE Pro. Assigned colors preview live in 3D and export directly into multi-color <code className="text-white">.3mf</code> files for Anycubic Slicer Next.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {aceSlots.map((slot) => (
                <div
                  key={slot.slot}
                  className="p-2.5 rounded-lg bg-[#15171C] border border-white/[0.08] flex items-center gap-2.5"
                >
                  <input
                    type="color"
                    value={slot.color}
                    onChange={(e) => onChangeAceSlot(slot.slot, { color: e.target.value })}
                    className="w-8 h-8 rounded cursor-pointer bg-transparent border-0 shrink-0"
                    title={`Pick color for ACE Pro Slot ${slot.slot}`}
                  />
                  <div className="flex-1 min-w-0">
                    <span className="text-[10px] uppercase tracking-wider text-[#6B7280] font-mono-tabular">
                      ACE Slot {slot.slot}
                    </span>
                    <input
                      type="text"
                      value={slot.name}
                      onChange={(e) => onChangeAceSlot(slot.slot, { name: e.target.value })}
                      className="w-full bg-transparent text-xs font-medium text-white focus:outline-none border-b border-transparent focus:border-[#F59E0B]"
                    />
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Shared Dungeon Blocks Drive Folder Link */}
          <section className="p-4 rounded-lg bg-[#101217] border border-white/[0.08] space-y-3">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-white/[0.05] border border-white/10 flex items-center justify-center shrink-0">
                <Link2 className="w-4 h-4 text-[#F59E0B]" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-white">
                  Shared Dungeon Blocks Google Drive Folder
                </h3>
                <p className="text-xs text-[#9CA3AF] mt-0.5">
                  Directly browses your Dungeon Blocks Original &amp; XL folders with no Google login needed.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={folderInput}
                onChange={(e) => setFolderInput(e.target.value)}
                placeholder="Paste Google Drive folder share link or folder ID..."
                className="flex-1 px-3 py-1.5 text-xs font-mono-tabular bg-[#0D0E11] border border-white/10 rounded-lg text-white focus:outline-none focus:border-[#F59E0B]"
              />
              <button
                type="button"
                onClick={applySharedFolder}
                className="px-3 py-1.5 text-xs font-medium bg-[#222630] hover:bg-[#2C313E] text-white rounded-lg whitespace-nowrap"
              >
                Save Link
              </button>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenDriveBrowser();
                }}
                className="px-3 py-1.5 text-xs font-semibold bg-[#F59E0B] hover:bg-[#D97706] text-[#0D0E11] rounded-lg whitespace-nowrap"
              >
                Browse
              </button>
            </div>
          </section>

          {/* Optional Personal Google Drive OAuth */}
          <section className="p-4 rounded-lg bg-[#101217] border border-white/[0.08] space-y-3.5">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-white/[0.05] border border-white/10 flex items-center justify-center shrink-0">
                <HardDrive className="w-4 h-4 text-[#9CA3AF]" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-white">
                  Private Google Drive Sign-In (Optional)
                </h3>
                <p className="text-xs text-[#9CA3AF] mt-0.5">
                  Only needed if you want to browse unshared private folders from your Google account.
                </p>
              </div>
            </div>

            {isDriveConnected ? (
              <div className="p-3 rounded-lg bg-[#15171C] border border-emerald-500/25 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <p className="text-xs font-medium text-white truncate">
                    Connected as {user?.email || 'Google Account'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenDriveBrowser();
                    }}
                    className="px-3 py-1.5 text-xs font-medium bg-[#222630] hover:bg-[#2C313E] text-white rounded-md flex items-center gap-1.5"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-[#F59E0B]" />
                    <span>Open Drive</span>
                  </button>
                  <button
                    type="button"
                    onClick={onDisconnectDrive}
                    className="px-3 py-1.5 text-xs font-medium bg-red-500/10 hover:bg-red-500/20 text-red-300 rounded-md flex items-center gap-1.5"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Disconnect</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={onConnectDrive}
                  disabled={isSigningIn}
                  className="gsi-material-button"
                  aria-label="Sign in with Google to connect private Google Drive"
                >
                  <div className="gsi-material-button-state" />
                  <div className="gsi-material-button-content-wrapper">
                    <div className="gsi-material-button-icon">
                      <svg
                        version="1.1"
                        xmlns="http://www.w3.org/2000/svg"
                        viewBox="0 0 48 48"
                        style={{ display: 'block' }}
                      >
                        <path
                          fill="#EA4335"
                          d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                        />
                        <path
                          fill="#4285F4"
                          d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                        />
                        <path
                          fill="#FBBC05"
                          d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                        />
                        <path
                          fill="#34A853"
                          d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                        />
                        <path fill="none" d="M0 0h48v48H0z" />
                      </svg>
                    </div>
                    <span className="gsi-material-button-contents">
                      {isSigningIn ? 'Connecting...' : 'Sign in with Google'}
                    </span>
                  </div>
                </button>
                <span className="text-[11px] text-[#6B7280]">Optional · Read-only access</span>
              </div>
            )}

            {authNotice && (
              <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-200">
                {authNotice}
              </div>
            )}
          </section>

          {/* Active Map Grid Scale */}
          <section className="p-4 rounded-lg bg-[#101217] border border-white/[0.08] space-y-3">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-white/[0.05] border border-white/10 flex items-center justify-center shrink-0">
                <Ruler className="w-4 h-4 text-[#F59E0B]" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-white">Dungeon Blocks Cell Pitch</h3>
                <p className="text-xs text-[#9CA3AF] mt-0.5">
                  Official Dungeon Blocks Original 1×1 cell = <strong className="text-white">35.0 mm</strong> (3×3 / XL = <strong className="text-white">105.0 mm</strong>).
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {[
                { label: '35.0mm (Official DB)', val: 35.0 },
                { label: '25.4mm (1")', val: 25.4 },
                { label: '38.1mm (1.5")', val: 38.1 },
              ].map((opt) => (
                <button
                  key={opt.val}
                  type="button"
                  onClick={() => onChangeCellSizeMm(opt.val)}
                  className={`px-3 py-1.5 text-xs font-mono-tabular rounded-lg border transition-colors ${
                    Math.abs(cellSizeMm - opt.val) < 0.05
                      ? 'bg-amber-500/15 border-[#F59E0B] text-amber-200'
                      : 'bg-[#0D0E11] border-white/10 text-[#9CA3AF] hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
              <div className="flex items-center gap-1.5 ml-auto">
                <input
                  type="number"
                  step={0.1}
                  min={10}
                  max={150}
                  value={customCellMm}
                  onChange={(e) => setCustomCellMm(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') applyCustomCellSize();
                  }}
                  className="w-20 px-2.5 py-1.5 text-xs font-mono-tabular bg-[#0D0E11] border border-white/10 rounded-lg text-white focus:outline-none focus:border-[#F59E0B]"
                />
                <button
                  type="button"
                  onClick={applyCustomCellSize}
                  className="px-2.5 py-1.5 text-xs font-medium bg-[#222630] hover:bg-[#2C313E] text-white rounded-lg"
                >
                  Apply mm
                </button>
              </div>
            </div>
          </section>

          {/* Local SQLite Storage Info */}
          <section className="p-4 rounded-lg bg-[#101217] border border-white/[0.08] flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg bg-white/[0.05] border border-white/10 flex items-center justify-center shrink-0">
              <Database className="w-4 h-4 text-emerald-400" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-white">Local Unraid SQLite Vault</h3>
              <p className="text-xs text-[#9CA3AF] mt-0.5 leading-relaxed">
                All maps, imported Original/XL <code className="font-mono-tabular text-[#D1D5DB]">.stl</code> meshes, custom bases, and owned printed inventory counts persist automatically to your local SQLite volume.
              </p>
            </div>
          </section>
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-white/[0.08] bg-[#121419] flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-semibold bg-[#F59E0B] hover:bg-[#D97706] text-[#0D0E11] rounded-lg"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
