import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Folder,
  FileBox,
  Search,
  Upload,
  X,
  RefreshCw,
  ChevronRight,
  Check,
  AlertCircle,
  HardDrive,
  Link2,
} from 'lucide-react';
import type { BlockDefinition, DriveFileItem } from '../types/dungeon';
import {
  DriveAuthError,
  downloadDriveStlBuffer,
  listDriveFolderItems,
  searchAllDriveStls,
} from '../services/driveApi';

export const DEFAULT_SHARED_DUNGEON_BLOCKS_FOLDER_ID = '1QnjgStpzzNclCPQyyseIVluubHae7_VE';

export function extractDriveFolderId(input: string): string {
  const trimmed = input.trim();
  const folderMatch = trimmed.match(/\/folders\/([a-zA-Z0-9_-]{10,80})/);
  if (folderMatch) return folderMatch[1];
  const idMatch = trimmed.match(/[?&]id=([a-zA-Z0-9_-]{10,80})/);
  if (idMatch) return idMatch[1];
  if (/^[a-zA-Z0-9_-]{10,80}$/.test(trimmed)) return trimmed;
  return DEFAULT_SHARED_DUNGEON_BLOCKS_FOLDER_ID;
}

interface DriveBrowserModalProps {
  isOpen: boolean;
  onClose: () => void;
  accessToken: string | null;
  sharedFolderId: string;
  onChangeSharedFolderId: (folderId: string) => void;
  onReconnectDrive: () => Promise<void>;
  existingBlocks: BlockDefinition[];
  onImportStlBuffer: (params: {
    name: string;
    buffer: ArrayBuffer;
    source: 'drive' | 'local';
    driveFileId?: string;
    driveModifiedTime?: string;
  }) => Promise<string | void>;
}

interface Crumb {
  id: string;
  name: string;
}

function formatBytes(sizeStr?: string): string {
  const n = Number(sizeStr);
  if (!n || Number.isNaN(n)) return 'STL';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export const DriveBrowserModal: React.FC<DriveBrowserModalProps> = ({
  isOpen,
  onClose,
  accessToken,
  sharedFolderId,
  onChangeSharedFolderId,
  onReconnectDrive,
  existingBlocks,
  onImportStlBuffer,
}) => {
  // Default to the user's shared Dungeon Blocks folder (no Google login required!)
  const [mode, setMode] = useState<'shared-folder' | 'all-stls' | 'folder'>('shared-folder');
  const [crumbs, setCrumbs] = useState<Crumb[]>([
    { id: sharedFolderId || DEFAULT_SHARED_DUNGEON_BLOCKS_FOLDER_ID, name: 'Dungeon Blocks Drive' },
  ]);
  const [folderLinkInput, setFolderLinkInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [items, setItems] = useState<DriveFileItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsReauth, setNeedsReauth] = useState(false);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [importProgress, setImportProgress] = useState<{
    active: boolean;
    done: number;
    total: number;
    currentName: string;
  } | null>(null);
  const [isDraggingLocal, setIsDraggingLocal] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const importedDriveIds = new Set(
    existingBlocks.filter((b) => b.driveFileId).map((b) => b.driveFileId as string)
  );

  // Reset breadcrumbs when switching between Shared Folder and Personal OAuth Drive
  useEffect(() => {
    if (mode === 'shared-folder') {
      setCrumbs([
        {
          id: sharedFolderId || DEFAULT_SHARED_DUNGEON_BLOCKS_FOLDER_ID,
          name: 'Dungeon Blocks Drive',
        },
      ]);
    } else if (mode === 'folder') {
      setCrumbs([{ id: 'root', name: 'My Drive' }]);
    }
    setSelectedIds(new Set());
  }, [mode, sharedFolderId]);

  const currentFolderId = crumbs[crumbs.length - 1]?.id || sharedFolderId || 'root';

  const loadDriveItems = useCallback(async () => {
    if (mode === 'shared-folder') {
      setIsLoading(true);
      setError(null);
      setNeedsReauth(false);
      try {
        const res = await fetch(
          `/api/drive-public/folder/${encodeURIComponent(currentFolderId)}`
        );
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(data.error || `Could not open folder (${res.status})`);
        }
        const data = (await res.json()) as { items: DriveFileItem[] };
        const q = searchQuery.trim().toLowerCase();
        const filtered = q
          ? data.items.filter((i) => i.name.toLowerCase().includes(q))
          : data.items;
        setItems(filtered);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to read shared Drive folder.');
        setItems([]);
      } finally {
        setIsLoading(false);
      }
      return;
    }

    if (!accessToken) {
      setNeedsReauth(false);
      setError(null);
      setItems([]);
      return;
    }

    setIsLoading(true);
    setError(null);
    setNeedsReauth(false);
    try {
      const result =
        mode === 'all-stls'
          ? await searchAllDriveStls(accessToken, searchQuery)
          : await listDriveFolderItems(accessToken, currentFolderId, searchQuery);
      setItems(result);
    } catch (err) {
      if (err instanceof DriveAuthError) {
        setNeedsReauth(true);
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Unable to browse Google Drive.');
      }
      setItems([]);
    } finally {
      setIsLoading(false);
    }
  }, [accessToken, mode, currentFolderId, searchQuery]);

  useEffect(() => {
    if (isOpen) {
      loadDriveItems();
    }
  }, [isOpen, loadDriveItems]);

  if (!isOpen) return null;

  const folderItems = items.filter((i) => i.mimeType === 'application/vnd.google-apps.folder');
  const stlItems = items.filter((i) => i.mimeType !== 'application/vnd.google-apps.folder');

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllVisibleStls = () => {
    setSelectedIds(new Set(stlItems.map((i) => i.id)));
  };

  const handleImportSelectedFromDrive = async () => {
    const toImport = stlItems.filter((i) => selectedIds.has(i.id));
    if (toImport.length === 0) return;

    setError(null);
    setImportProgress({ active: true, done: 0, total: toImport.length, currentName: '' });
    let done = 0;

    for (const file of toImport) {
      setImportProgress({
        active: true,
        done,
        total: toImport.length,
        currentName: file.name,
      });
      try {
        let buffer: ArrayBuffer;
        if (mode === 'shared-folder') {
          const res = await fetch(`/api/drive-public/file/${encodeURIComponent(file.id)}`);
          if (!res.ok) {
            const errData = (await res.json().catch(() => ({}))) as { error?: string };
            throw new Error(errData.error || `Download failed (${res.status})`);
          }
          buffer = await res.arrayBuffer();
        } else {
          if (!accessToken) throw new Error('Sign in to Google Drive first.');
          buffer = await downloadDriveStlBuffer(accessToken, file.id);
        }

        await onImportStlBuffer({
          name: file.name.replace(/\.stl$/i, ''),
          buffer,
          source: 'drive',
          driveFileId: file.id,
          driveModifiedTime: file.modifiedTime,
        });
      } catch (err) {
        if (err instanceof DriveAuthError) {
          setNeedsReauth(true);
          setError(err.message);
          break;
        }
        setError(
          `Could not import ${file.name}: ${err instanceof Error ? err.message : 'parse error'}`
        );
      }
      done += 1;
    }

    setImportProgress(null);
    setSelectedIds(new Set());
  };

  const handleLocalFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const stlFiles = Array.from(fileList).filter((f) => f.name.toLowerCase().endsWith('.stl'));
    if (stlFiles.length === 0) {
      setError('Please select one or more .stl files.');
      return;
    }

    setError(null);
    setImportProgress({ active: true, done: 0, total: stlFiles.length, currentName: '' });
    let done = 0;
    for (const file of stlFiles) {
      setImportProgress({
        active: true,
        done,
        total: stlFiles.length,
        currentName: file.name,
      });
      try {
        const buffer = await file.arrayBuffer();
        await onImportStlBuffer({
          name: file.name.replace(/\.stl$/i, ''),
          buffer,
          source: 'local',
        });
      } catch (err) {
        setError(
          `Failed to import ${file.name}: ${err instanceof Error ? err.message : 'invalid STL'}`
        );
      }
      done += 1;
    }
    setImportProgress(null);
  };

  const applySharedFolderLink = () => {
    if (!folderLinkInput.trim()) return;
    const nextId = extractDriveFolderId(folderLinkInput);
    onChangeSharedFolderId(nextId);
    setCrumbs([{ id: nextId, name: 'Dungeon Blocks Drive' }]);
    setFolderLinkInput('');
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-4xl max-h-[88vh] bg-[#15171C] border border-white/10 rounded-xl flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/[0.08] flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-white">
              Import Dungeon Blocks (Google Drive &amp; Local STLs)
            </h2>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              Browse your shared Dungeon Blocks Original &amp; XL folders directly without login, or upload local .stl files to your SQLite vault.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-[#9CA3AF] hover:text-white rounded-lg hover:bg-white/[0.06] transition-colors"
            aria-label="Close library importer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Mode Tabs & Search Bar */}
        <div className="px-6 py-3.5 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3 bg-[#121419]">
          <div className="flex items-center gap-1 p-1 bg-[#0D0E11] rounded-lg border border-white/[0.06]">
            <button
              type="button"
              onClick={() => setMode('shared-folder')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'shared-folder'
                  ? 'bg-[#F59E0B] text-[#0D0E11] font-semibold'
                  : 'text-[#9CA3AF] hover:text-white'
              }`}
            >
              Dungeon Blocks Folder
            </button>
            <button
              type="button"
              onClick={() => setMode('all-stls')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'all-stls'
                  ? 'bg-[#222630] text-white'
                  : 'text-[#9CA3AF] hover:text-white'
              }`}
            >
              Signed-In Drive STLs
            </button>
            <button
              type="button"
              onClick={() => setMode('folder')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'folder'
                  ? 'bg-[#222630] text-white'
                  : 'text-[#9CA3AF] hover:text-white'
              }`}
            >
              My Drive Folders
            </button>
          </div>

          <div className="flex items-center gap-2 flex-1 max-w-md">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[#6B7280] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by block name (e.g. wall, stair, XL)..."
                className="w-full pl-9 pr-3 py-1.5 text-sm bg-[#0D0E11] border border-white/10 rounded-lg text-white placeholder-[#6B7280] focus:outline-none focus:border-[#F59E0B]"
              />
            </div>
            <button
              type="button"
              onClick={loadDriveItems}
              disabled={isLoading}
              className="p-2 text-[#9CA3AF] hover:text-white bg-[#0D0E11] border border-white/10 rounded-lg transition-colors"
              title="Refresh Drive list"
            >
              <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Folder breadcrumbs + optional link switcher */}
        {(mode === 'folder' || mode === 'shared-folder') && (
          <div className="px-6 py-2.5 border-b border-white/[0.06] flex flex-wrap items-center justify-between gap-3 text-xs text-[#9CA3AF]">
            <div className="flex items-center gap-1.5 overflow-x-auto">
              {crumbs.map((c, idx) => (
                <React.Fragment key={`${c.id}-${idx}`}>
                  {idx > 0 && <ChevronRight className="w-3.5 h-3.5 text-[#4B5563] shrink-0" />}
                  <button
                    type="button"
                    onClick={() => setCrumbs(crumbs.slice(0, idx + 1))}
                    className={`hover:text-white transition-colors whitespace-nowrap ${
                      idx === crumbs.length - 1 ? 'text-white font-medium' : ''
                    }`}
                  >
                    {c.name}
                  </button>
                </React.Fragment>
              ))}
            </div>

            {mode === 'shared-folder' && (
              <div className="flex items-center gap-1.5">
                <Link2 className="w-3.5 h-3.5 text-[#6B7280]" />
                <input
                  type="text"
                  value={folderLinkInput}
                  onChange={(e) => setFolderLinkInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') applySharedFolderLink();
                  }}
                  placeholder="Switch Drive share link..."
                  className="w-44 px-2 py-1 text-[11px] bg-[#0D0E11] border border-white/10 rounded text-white placeholder-[#6B7280] focus:outline-none focus:border-[#F59E0B]"
                />
                {folderLinkInput.trim() && (
                  <button
                    type="button"
                    onClick={applySharedFolderLink}
                    className="px-2 py-1 text-[11px] bg-[#222630] hover:bg-[#2C313E] text-white rounded"
                  >
                    Open
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Error / Re-auth Banner */}
        {error && (
          <div className="mx-6 mt-4 p-3.5 rounded-lg bg-red-500/10 border border-red-500/30 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5 text-sm text-red-200">
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
              <span>{error}</span>
            </div>
            {needsReauth && (
              <button
                type="button"
                onClick={onReconnectDrive}
                className="px-3 py-1.5 text-xs font-semibold bg-[#F59E0B] text-[#0D0E11] rounded-md hover:bg-[#D97706] whitespace-nowrap"
              >
                Reconnect Google Drive
              </button>
            )}
          </div>
        )}

        {/* Import progress bar */}
        {importProgress?.active && (
          <div className="mx-6 mt-4 p-3.5 rounded-lg bg-amber-500/10 border border-amber-500/25">
            <div className="flex items-center justify-between text-xs text-amber-200 mb-1.5">
              <span className="truncate">Importing {importProgress.currentName}...</span>
              <span className="font-mono-tabular shrink-0 ml-2">
                {importProgress.done} / {importProgress.total}
              </span>
            </div>
            <div className="h-1.5 bg-black/40 rounded-full overflow-hidden">
              <div
                className="h-full bg-[#F59E0B] transition-all duration-200"
                style={{
                  width: `${Math.round(((importProgress.done + 0.3) / Math.max(1, importProgress.total)) * 100)}%`,
                }}
              />
            </div>
          </div>
        )}

        {/* File List */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-2">
          {mode !== 'shared-folder' && !accessToken ? (
            <div className="py-10 px-4 text-center flex flex-col items-center">
              <HardDrive className="w-9 h-9 text-[#F59E0B] mb-3" />
              <p className="text-sm font-semibold text-white">
                Private Google Drive is not connected yet
              </p>
              <p className="text-xs text-[#9CA3AF] mt-1.5 max-w-md leading-relaxed">
                Your shared Dungeon Blocks folder works without login under the{' '}
                <strong className="text-white">Dungeon Blocks Folder</strong> tab. Sign in with Google only if you want to browse private folders.
              </p>
              <button
                type="button"
                onClick={onReconnectDrive}
                className="gsi-material-button mt-5"
                aria-label="Sign in with Google to connect Google Drive"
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
                  <span className="gsi-material-button-contents">Sign in with Google</span>
                </div>
              </button>
            </div>
          ) : isLoading ? (
            <div className="space-y-2.5 py-4">
              {[1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="h-12 rounded-lg bg-white/[0.04] animate-pulse" />
              ))}
            </div>
          ) : items.length === 0 ? (
            <div className="py-12 text-center">
              <HardDrive className="w-8 h-8 text-[#4B5563] mx-auto mb-3" />
              <p className="text-sm font-medium text-white">
                No folders or .stl files found in this view
              </p>
              <p className="text-xs text-[#9CA3AF] mt-1 max-w-md mx-auto">
                Clear the search filter or drop local .stl files below.
              </p>
            </div>
          ) : (
            <>
              {folderItems.length > 0 && (
                <div className="space-y-1 mb-3">
                  <p className="text-xs font-medium text-[#6B7280] mb-1.5">Folders</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {folderItems.map((folder) => (
                      <button
                        key={folder.id}
                        type="button"
                        onClick={() => setCrumbs([...crumbs, { id: folder.id, name: folder.name }])}
                        className="flex items-center gap-3 px-3.5 py-2.5 rounded-lg bg-[#1B1E26] hover:bg-[#232732] border border-white/[0.06] text-left transition-colors"
                      >
                        <Folder className="w-4 h-4 text-[#F59E0B] shrink-0" />
                        <span className="text-sm text-white truncate flex-1">{folder.name}</span>
                        <ChevronRight className="w-4 h-4 text-[#6B7280] shrink-0" />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {stlItems.length > 0 && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between mb-1.5">
                    <p className="text-xs font-medium text-[#6B7280]">
                      STL Mesh Files ({stlItems.length})
                    </p>
                    <button
                      type="button"
                      onClick={selectAllVisibleStls}
                      className="text-xs text-[#F59E0B] hover:text-amber-300 transition-colors"
                    >
                      Select all STLs
                    </button>
                  </div>
                  <div className="divide-y divide-white/[0.06] border border-white/[0.06] rounded-lg overflow-hidden">
                    {stlItems.map((file) => {
                      const alreadyImported = importedDriveIds.has(file.id);
                      const isSelected = selectedIds.has(file.id);
                      return (
                        <div
                          key={file.id}
                          onClick={() => toggleSelect(file.id)}
                          className={`px-3.5 py-2.5 flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                            isSelected ? 'bg-amber-500/10' : 'bg-[#121419] hover:bg-[#1B1E26]'
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div
                              className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                                isSelected
                                  ? 'bg-[#F59E0B] border-[#F59E0B] text-[#0D0E11]'
                                  : 'border-white/25'
                              }`}
                            >
                              {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
                            </div>
                            <FileBox className="w-4 h-4 text-[#9CA3AF] shrink-0" />
                            <span className="text-sm text-white truncate">{file.name}</span>
                          </div>
                          <div className="flex items-center gap-3 text-xs text-[#9CA3AF] shrink-0 font-mono-tabular">
                            {alreadyImported && (
                              <span className="text-emerald-400 font-sans font-medium">
                                Imported
                              </span>
                            )}
                            <span>{formatBytes(file.size)}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Local STL Dropzone & Footer */}
        <div className="px-6 py-4 border-t border-white/[0.08] bg-[#121419] flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDraggingLocal(true);
            }}
            onDragLeave={() => setIsDraggingLocal(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDraggingLocal(false);
              handleLocalFiles(e.dataTransfer.files);
            }}
            className={`flex items-center gap-3 px-4 py-2.5 rounded-lg border border-dashed transition-colors ${
              isDraggingLocal
                ? 'border-[#F59E0B] bg-amber-500/10'
                : 'border-white/15 bg-[#0D0E11]'
            }`}
          >
            <Upload className="w-4 h-4 text-[#F59E0B] shrink-0" />
            <div className="text-xs text-[#9CA3AF]">
              Drop local <code className="text-white">.stl</code> files or{' '}
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="text-[#F59E0B] hover:underline font-medium"
              >
                browse computer
              </button>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept=".stl,.STL"
              multiple
              className="hidden"
              onChange={(e) => {
                handleLocalFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </div>

          <div className="flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-[#9CA3AF] hover:text-white rounded-lg"
            >
              Close
            </button>
            <button
              type="button"
              disabled={selectedIds.size === 0 || Boolean(importProgress?.active)}
              onClick={handleImportSelectedFromDrive}
              className="px-4 py-2 text-xs font-semibold bg-[#F59E0B] hover:bg-[#D97706] text-[#0D0E11] rounded-lg disabled:opacity-40 whitespace-nowrap"
            >
              Import {selectedIds.size > 0 ? `${selectedIds.size} ` : ''}Selected to Vault
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
