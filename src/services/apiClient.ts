import type { BaseGeneratorConfig, BlockDefinition, DungeonMap } from '../types/dungeon';
import { getFirebaseIdToken } from './auth';

async function authHeaders(contentType?: string): Promise<HeadersInit> {
  const headers: Record<string, string> = {};
  const token = await getFirebaseIdToken().catch(() => null);
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (contentType) {
    headers['Content-Type'] = contentType;
  }
  return headers;
}

export async function fetchAllBlocks(): Promise<BlockDefinition[]> {
  const res = await fetch('/api/blocks', { headers: await authHeaders() });
  if (!res.ok) throw new Error(`Failed to load blocks (${res.status})`);
  const data = (await res.json()) as { blocks: BlockDefinition[] };
  return data.blocks;
}

export async function saveBlockRecord(block: BlockDefinition): Promise<BlockDefinition> {
  const res = await fetch(`/api/blocks/${encodeURIComponent(block.id)}`, {
    method: 'PUT',
    headers: await authHeaders('application/json'),
    body: JSON.stringify(block),
  });
  if (!res.ok) throw new Error(`Failed to save block (${res.status})`);
  const data = (await res.json()) as { block: BlockDefinition };
  return data.block;
}

export async function updateBlockPrintedCount(
  blockId: string,
  ownedPrintedCount: number
): Promise<void> {
  const res = await fetch(`/api/blocks/${encodeURIComponent(blockId)}/inventory`, {
    method: 'PATCH',
    headers: await authHeaders('application/json'),
    body: JSON.stringify({ ownedPrintedCount }),
  });
  if (!res.ok) throw new Error(`Failed to update printed inventory (${res.status})`);
}

export async function deleteBlockRecord(blockId: string): Promise<void> {
  const res = await fetch(`/api/blocks/${encodeURIComponent(blockId)}`, {
    method: 'DELETE',
    headers: await authHeaders(),
  });
  if (!res.ok) throw new Error(`Failed to delete block (${res.status})`);
}

export async function uploadBlockStlBinary(blockId: string, buffer: ArrayBuffer): Promise<void> {
  const res = await fetch(`/api/blocks/${encodeURIComponent(blockId)}/stl`, {
    method: 'PUT',
    headers: await authHeaders('application/octet-stream'),
    body: buffer,
  });
  if (!res.ok) throw new Error(`Failed to store STL binary (${res.status})`);
}

export async function downloadCachedBlockStl(blockId: string): Promise<ArrayBuffer | null> {
  const res = await fetch(`/api/blocks/${encodeURIComponent(blockId)}/stl`, {
    headers: await authHeaders(),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Failed to load cached STL (${res.status})`);
  return res.arrayBuffer();
}

export async function fetchAllMaps(): Promise<DungeonMap[]> {
  const res = await fetch('/api/maps', { headers: await authHeaders() });
  if (!res.ok) throw new Error(`Failed to load maps (${res.status})`);
  const data = (await res.json()) as { maps: DungeonMap[] };
  return data.maps;
}

export async function saveMapRecord(map: DungeonMap): Promise<DungeonMap> {
  const res = await fetch(`/api/maps/${encodeURIComponent(map.id)}`, {
    method: 'PUT',
    headers: await authHeaders('application/json'),
    body: JSON.stringify(map),
  });
  if (!res.ok) throw new Error(`Failed to save map (${res.status})`);
  const data = (await res.json()) as { map: DungeonMap };
  return data.map;
}

export async function deleteMapRecord(mapId: string): Promise<void> {
  const res = await fetch(`/api/maps/${encodeURIComponent(mapId)}`, {
    method: 'DELETE',
    headers: await authHeaders(),
  });
  if (!res.ok) throw new Error(`Failed to delete map (${res.status})`);
}

export interface SavedBasePreset {
  id: string;
  name: string;
  config: BaseGeneratorConfig;
  createdAt: number;
}

export async function fetchBasePresets(): Promise<SavedBasePreset[]> {
  const res = await fetch('/api/base-presets', { headers: await authHeaders() });
  if (!res.ok) throw new Error(`Failed to load base presets (${res.status})`);
  const data = (await res.json()) as { presets: SavedBasePreset[] };
  return data.presets;
}

export async function saveBasePreset(
  id: string,
  name: string,
  config: BaseGeneratorConfig
): Promise<SavedBasePreset> {
  const res = await fetch(`/api/base-presets/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: await authHeaders('application/json'),
    body: JSON.stringify({ name, config }),
  });
  if (!res.ok) throw new Error(`Failed to save base preset (${res.status})`);
  const data = (await res.json()) as { preset: SavedBasePreset };
  return data.preset;
}

export async function generateAiRoomPlan(payload: {
  roomPrompt: string;
  widthCells: number;
  depthCells: number;
  cellSizeMm: number;
  allowNewBlocks: boolean;
  availableBlocks: Array<{
    id: string;
    name: string;
    category: string;
    cellsX: number;
    cellsZ: number;
    widthMm: number;
    depthMm: number;
    heightMm: number;
  }>;
  aceSlots: Array<{ slot: 1 | 2 | 3 | 4; name: string; color: string }>;
}) {
  const res = await fetch('/api/ai/generate-room', {
    method: 'POST',
    headers: await authHeaders('application/json'),
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as {
    plan?: import('../engine/aiBlockForge').AiGeneratedRoomPlan;
    error?: string;
  };
  if (!res.ok || !data.plan) {
    throw new Error(data.error || `Gemini room generation failed (${res.status})`);
  }
  return data.plan;
}

export async function generateAiBlockBlueprint(payload: {
  prompt: string;
  cellsX: number;
  cellsZ: number;
  mode: 'auto' | 'kitbash' | 'procedural';
  cellSizeMm: number;
  availableBlocks: Array<{
    id: string;
    name: string;
    category: string;
    cellsX: number;
    cellsZ: number;
    widthMm: number;
    depthMm: number;
    heightMm: number;
  }>;
  aceSlots: Array<{ slot: 1 | 2 | 3 | 4; name: string; color: string }>;
}) {
  const res = await fetch('/api/ai/generate-block', {
    method: 'POST',
    headers: await authHeaders('application/json'),
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as {
    blueprint?: import('../engine/aiBlockForge').AiGeneratedBlockBlueprint;
    error?: string;
  };
  if (!res.ok || !data.blueprint) {
    throw new Error(data.error || `Gemini block generation failed (${res.status})`);
  }
  return data.blueprint;
}
