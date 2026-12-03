import { store } from './state.js';
export class SettingsManager {
  get() { return store.get(); }
  setTheme(value) { store.setTheme(value); }
  setScale(value) { store.setScale(value); }
  setFontSize(value) { store.setFontSize(value); }
  savePublicKey(value) { store.set('publicKey', value.trim()); }
  setSuccessfulSync(catalog) { store.set('cachedCatalog', catalog); store.set('lastSyncAt', catalog.scannedAt); }
}
export const settingsManager = new SettingsManager();
