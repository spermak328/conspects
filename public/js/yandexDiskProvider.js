import { Capacitor } from '@capacitor/core';
import { nativeYandexDiskProvider } from './nativeYandexDiskProvider.js';

export class YandexDiskProvider {
  async check(publicKey) {
    if (Capacitor.isNativePlatform()) {
      const resource = await nativeYandexDiskProvider.getResource(publicKey);
      return { ok: true, name: resource.name || 'Публичный ресурс', type: resource.type, total: resource._embedded?.total ?? null };
    }
    const response = await fetch('/api/connection', { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify({ publicKey }) });
    const data = await response.json(); if (!response.ok || data.ok === false) throw new Error(data.error || 'Проверка соединения не выполнена.'); return data;
  }
  async sync(publicKey) {
    if (Capacitor.isNativePlatform()) {
      const result = await nativeYandexDiskProvider.scan(publicKey);
      const downloads = await nativeDownloadRecords();
      const localByPath = new Map(downloads.filter((item) => item.publicKey === result.publicKey).map((item) => [item.remotePath, item]));
      const notes = result.notes.map((note) => {
        const local = localByPath.get(note.publicPath);
        const changed = local && ((note.md5 && local.md5 && note.md5 !== local.md5) ||
          (note.modified && local.modified && note.modified !== local.modified) ||
          (note.size != null && local.remoteSize != null && note.size !== local.remoteSize));
        const parts = note.publicPath.split('/').filter(Boolean);
        return { ...note, publicKey: result.publicKey, subject: parts.length > 1 ? parts[0] : 'Без предмета',
          status: local ? (changed ? 'update-available' : 'downloaded') : 'cloud', local: local || null };
      });
      return { ok: true, root: result.root, entriesCount: result.entries.length, notes,
        subjects: [...new Set(notes.map((note) => note.subject))].sort((a, b) => a.localeCompare(b, 'ru')), scannedAt: result.scannedAt };
    }
    const response = await fetch('/api/sync', { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify({ publicKey }) });
    const data = await response.json(); if (!response.ok || data.ok === false) throw new Error(data.error || 'Синхронизация не выполнена.'); return data;
  }
}
async function nativeDownloadRecords() {
  const { nativeDownloadManager } = await import('./nativeDownloads.js');
  return nativeDownloadManager.list();
}
export const yandexDiskProvider = new YandexDiskProvider();
