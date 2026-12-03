const STORAGE_KEY = 'study-notes.v2';
const defaults = () => ({ version: 2, theme: 'system', scale: 100, fontSize: 18, publicKey: '', lastSyncAt: null, cachedCatalog: null, favorites: [], history: [] });
export class StorageAdapter {
  load() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!saved) {
        const legacy = JSON.parse(localStorage.getItem('study-notes.prototype.v1') || 'null');
        if (legacy?.version === 1) return {
          ...defaults(),
          theme: ['light','dark','system'].includes(legacy.theme) ? legacy.theme : 'system',
          fontSize: Number.isFinite(legacy.fontSize) ? Math.max(14, Math.min(26, legacy.fontSize)) : 18,
          favorites: Array.isArray(legacy.favorites) ? legacy.favorites : [],
          history: Array.isArray(legacy.history) ? legacy.history : []
        };
        return defaults();
      }
      if (saved.version !== 2) return defaults();
      return { ...defaults(), ...saved, favorites: Array.isArray(saved.favorites) ? saved.favorites : [], history: Array.isArray(saved.history) ? saved.history : [] };
    } catch { return defaults(); }
  }
  save(data) { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); } catch (error) { console.warn('Не удалось сохранить настройки:', error); } }
  async estimate() {
    const appUsage = new Blob([JSON.stringify(this.load())]).size;
    if (navigator.storage?.estimate) { const result = await navigator.storage.estimate(); return { ...result, usage: Math.max(result.usage || 0, appUsage) }; }
    return { usage: appUsage, quota: 5 * 1024 * 1024 };
  }
}
export const storageAdapter = new StorageAdapter();
