import type { AttachmentKind, ChatAttachment, LibraryItem, LibrarySource } from '../types/cylone';

// Browser IndexedDB storage for guest (signed-out) library files.
// Signed-in users store files persistently on the server with per-account isolation.

const DB_NAME = 'cylone_ai_library_v1';
const DB_VERSION = 1;
const STORE_NAME = 'files';

interface StoredLocalLibraryRecord extends Omit<LibraryItem, 'previewUrl' | 'storage'> {
  data: string; // raw base64 without data: prefix
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Could not open local library storage.'));
  });
}

export async function listLocalLibrary(): Promise<LibraryItem[]> {
  try {
    const db = await openDb();
    return await new Promise<LibraryItem[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const records = (req.result ?? []) as StoredLocalLibraryRecord[];
        const items: LibraryItem[] = records
          .sort((a, b) => b.createdAt - a.createdAt)
          .map((r) => ({
            id: r.id,
            name: r.name,
            kind: r.kind,
            source: r.source,
            mimeType: r.mimeType,
            size: r.size,
            createdAt: r.createdAt,
            ...(r.prompt ? { prompt: r.prompt } : {}),
            ...(r.aspectRatio ? { aspectRatio: r.aspectRatio } : {}),
            ...(r.style ? { style: r.style } : {}),
            ...(r.sourceMode ? { sourceMode: r.sourceMode } : {}),
            ...(r.extractedText !== undefined ? { extractedText: r.extractedText } : {}),
            storage: 'local',
            ...(r.kind === 'image' && r.data
              ? { previewUrl: `data:${r.mimeType};base64,${r.data}` }
              : {}),
          }));
        resolve(items);
      };
      req.onerror = () => reject(req.error ?? new Error('Failed to read local library.'));
    });
  } catch {
    return [];
  }
}

export async function saveLocalLibraryItem(input: {
  id?: string;
  name: string;
  kind: AttachmentKind;
  source: LibrarySource;
  mimeType: string;
  size: number;
  data: string;
  prompt?: string;
  aspectRatio?: '1:1' | '16:9' | '9:16' | '4:3' | '3:4';
  style?: string;
  sourceMode?: 'text-to-image' | 'image-to-image';
  extractedText?: string;
}): Promise<LibraryItem> {
  const cleanBase64 = input.data.includes(',')
    ? input.data.slice(input.data.indexOf(',') + 1)
    : input.data;
  const record: StoredLocalLibraryRecord = {
    id: input.id || crypto.randomUUID(),
    name: input.name,
    kind: input.kind,
    source: input.source,
    mimeType: input.mimeType,
    size: input.size,
    createdAt: Date.now(),
    data: cleanBase64,
    ...(input.prompt ? { prompt: input.prompt } : {}),
    ...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}),
    ...(input.style ? { style: input.style } : {}),
    ...(input.sourceMode ? { sourceMode: input.sourceMode } : {}),
    ...(input.extractedText !== undefined ? { extractedText: input.extractedText } : {}),
  };

  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to save file locally.'));
  });

  return {
    id: record.id,
    name: record.name,
    kind: record.kind,
    source: record.source,
    mimeType: record.mimeType,
    size: record.size,
    createdAt: record.createdAt,
    ...(record.prompt ? { prompt: record.prompt } : {}),
    ...(record.aspectRatio ? { aspectRatio: record.aspectRatio } : {}),
    ...(record.style ? { style: record.style } : {}),
    ...(record.sourceMode ? { sourceMode: record.sourceMode } : {}),
    ...(record.extractedText !== undefined ? { extractedText: record.extractedText } : {}),
    storage: 'local',
    ...(record.kind === 'image' && record.data
      ? { previewUrl: `data:${record.mimeType};base64,${record.data}` }
      : {}),
  };
}

export async function getLocalLibraryBlob(id: string): Promise<Blob | null> {
  const db = await openDb();
  const record = await new Promise<StoredLocalLibraryRecord | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(id);
    req.onsuccess = () => resolve(req.result as StoredLocalLibraryRecord | undefined);
    req.onerror = () => reject(req.error);
  });
  if (!record?.data) return null;
  const binary = atob(record.data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: record.mimeType });
}

export async function getLocalLibraryAsAttachment(id: string): Promise<ChatAttachment | null> {
  const db = await openDb();
  const record = await new Promise<StoredLocalLibraryRecord | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(id);
    req.onsuccess = () => resolve(req.result as StoredLocalLibraryRecord | undefined);
    req.onerror = () => reject(req.error);
  });
  if (!record) return null;
  return {
    id: record.id,
    name: record.name,
    kind: record.kind,
    mimeType: record.mimeType,
    size: record.size,
    ...(record.kind === 'image' || record.kind === 'pdf' ? { data: record.data } : {}),
    ...(record.kind === 'image' ? { previewUrl: `data:${record.mimeType};base64,${record.data}` } : {}),
    ...(record.extractedText !== undefined ? { extractedText: record.extractedText } : {}),
  };
}

export async function deleteLocalLibraryItem(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to delete local file.'));
  });
}
