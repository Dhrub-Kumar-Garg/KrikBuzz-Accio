export const LOW_DATA_STORAGE_KEY = 'krikbuzz.lowData';
export const EFFECTS_STORAGE_KEY = 'krikbuzz.effects';
export const VOICE_LANG_STORAGE_KEY = 'krikbuzz.voiceLang';

export type StoredVoiceLang = 'en-IN' | 'hi-IN';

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

/** Celebration effects default to ON unless the user explicitly turns them off. */
export function readEffectsPreference(storage: KeyValueStorage | null = getStorage()): boolean {
  if (!storage) {
    return true;
  }
  try {
    const raw = storage.getItem(EFFECTS_STORAGE_KEY);
    if (raw === 'false') {
      return false;
    }
    return true;
  } catch {
    return true;
  }
}

export function writeEffectsPreference(
  enabled: boolean,
  storage: KeyValueStorage | null = getStorage(),
): void {
  if (!storage) {
    return;
  }
  try {
    storage.setItem(EFFECTS_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export function readVoiceLangPreference(
  storage: KeyValueStorage | null = getStorage(),
): StoredVoiceLang {
  if (!storage) {
    return 'en-IN';
  }
  try {
    return storage.getItem(VOICE_LANG_STORAGE_KEY) === 'hi-IN' ? 'hi-IN' : 'en-IN';
  } catch {
    return 'en-IN';
  }
}

export function writeVoiceLangPreference(
  lang: StoredVoiceLang,
  storage: KeyValueStorage | null = getStorage(),
): void {
  if (!storage) {
    return;
  }
  try {
    storage.setItem(VOICE_LANG_STORAGE_KEY, lang);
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
