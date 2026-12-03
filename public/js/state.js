import { storageAdapter } from './storage.js';
let state = storageAdapter.load();
const listeners = new Set();
function update(mutator) { state = structuredClone(state); mutator(state); storageAdapter.save(state); listeners.forEach((fn) => fn(state)); }
export const store = {
  get: () => state,
  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  set(key, value) { update((next) => { next[key] = value; }); },
  setTheme(value) { this.set('theme', value); }, setScale(value) { this.set('scale', Math.max(80, Math.min(120, Number(value)))); },
  setFontSize(value) { this.set('fontSize', Math.max(14, Math.min(26, Number(value)))); },
  toggleFavorite(id) { update((next) => { next.favorites = next.favorites.includes(id) ? next.favorites.filter((item) => item !== id) : [id, ...next.favorites]; }); },
  recordOpen(id) { update((next) => { const old = next.history.find((item) => item.noteId === id); next.history = [{ noteId:id, position:old?.position || 0, openedAt:Date.now() }, ...next.history.filter((item) => item.noteId !== id)].slice(0,40); }); },
  setReadingPosition(id, position) { update((next) => { const normalized = Math.max(0, Math.min(1, position)); const item = next.history.find((entry) => entry.noteId === id); if (item) item.position = normalized; else next.history.unshift({ noteId:id, position:normalized, openedAt:Date.now() }); }); },
  readingPosition(id) { return state.history.find((entry) => entry.noteId === id)?.position || 0; }
};
