export const LOW_DATA_STORAGE_KEY = 'krikbuzz.lowData';

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function readLowDataPreference(storage: KeyValueStorage | null = getStorage()): boolean {
  if (!storage) {
    return false;
  }
  try {
    return storage.getItem(LOW_DATA_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeLowDataPreference(
  enabled: boolean,
  storage: KeyValueStorage | null = getStorage(),
): void {
  if (!storage) {
    return;
  }
  try {
    storage.setItem(LOW_DATA_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

function getStorage(): KeyValueStorage | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
