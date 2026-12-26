import type { DriveFileItem } from '../types/dungeon';

export class DriveAuthError extends Error {
  constructor(message = 'Google Drive session expired. Please reconnect your account.') {
    super(message);
    this.name = 'DriveAuthError';
  }
}

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3/files';

function escapeDriveQuery(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/**
 * Lists folders and .stl files inside a specific Google Drive folder.
 */
export async function listDriveFolderItems(
  accessToken: string,
  folderId: string = 'root',
  searchTerm?: string
): Promise<DriveFileItem[]> {
  const filters: string[] = [
    'trashed = false',
    "(mimeType = 'application/vnd.google-apps.folder' or name contains '.stl' or name contains '.STL')",
  ];

  if (searchTerm && searchTerm.trim().length > 0) {
    filters.push(`name contains '${escapeDriveQuery(searchTerm.trim())}'`);
  } else {
    filters.push(`'${escapeDriveQuery(folderId)}' in parents`);
  }

  const params = new URLSearchParams({
    q: filters.join(' and '),
    fields: 'files(id,name,mimeType,size,modifiedTime,parents)',
    orderBy: 'folder,name',
    pageSize: '100',
    includeItemsFromAllDrives: 'true',
    supportsAllDrives: 'true',
  });

  const res = await fetch(`${DRIVE_API_BASE}?${params.toString()}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (res.status === 401) {
    throw new DriveAuthError();
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Google Drive request failed (${res.status}): ${errText.slice(0, 140)}`);
  }

  const data = (await res.json()) as { files?: DriveFileItem[] };
  return (data.files || []).filter(
    (f) =>
      f.mimeType === 'application/vnd.google-apps.folder' ||
      f.name.toLowerCase().endsWith('.stl')
  );
}

/**
 * Searches across the user's entire Google Drive for all .stl files (e.g. Dungeon Blocks libraries).
 */
export async function searchAllDriveStls(
  accessToken: string,
  queryText?: string
): Promise<DriveFileItem[]> {
  const filters: string[] = [
    'trashed = false',
    "mimeType != 'application/vnd.google-apps.folder'",
    "(name contains '.stl' or name contains '.STL')",
  ];
  if (queryText && queryText.trim()) {
    filters.push(`name contains '${escapeDriveQuery(queryText.trim())}'`);
  }

  const params = new URLSearchParams({
    q: filters.join(' and '),
    fields: 'files(id,name,mimeType,size,modifiedTime,parents)',
    orderBy: 'modifiedTime desc,name',
    pageSize: '100',
    includeItemsFromAllDrives: 'true',
    supportsAllDrives: 'true',
  });

  const res = await fetch(`${DRIVE_API_BASE}?${params.toString()}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (res.status === 401) {
    throw new DriveAuthError();
  }
  if (!res.ok) {
    throw new Error(`Google Drive STL search failed (${res.status})`);
  }

  const data = (await res.json()) as { files?: DriveFileItem[] };
  return (data.files || []).filter((f) => f.name.toLowerCase().endsWith('.stl'));
}

/**
 * Downloads the raw binary ArrayBuffer of an .stl file directly from Google Drive.
 */
export async function downloadDriveStlBuffer(
  accessToken: string,
  fileId: string
): Promise<ArrayBuffer> {
  const url = `${DRIVE_API_BASE}/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (res.status === 401) {
    throw new DriveAuthError();
  }
  if (!res.ok) {
    throw new Error(`Failed to download STL from Google Drive (${res.status})`);
  }
  return res.arrayBuffer();
}
