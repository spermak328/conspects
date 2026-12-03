import { yandexDiskProvider } from './yandexDiskProvider.js';
import { Capacitor } from '@capacitor/core';
import { nativeDownloadManager } from './nativeDownloads.js';
export class CatalogProvider {
  async checkConnection(publicKey) { return yandexDiskProvider.check(publicKey); }
  async sync(publicKey) { return yandexDiskProvider.sync(publicKey); }
  async getDownloads() { if (Capacitor.isNativePlatform()) return nativeDownloadManager.list(); const response = await fetch('/api/downloads'); const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Не удалось получить локальные загрузки.'); return data.downloads; }
  async clearDownloads() { if (Capacitor.isNativePlatform()) return nativeDownloadManager.clearAll(); const response = await fetch('/api/downloads/clear', { method:'POST' }); const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Не удалось очистить загрузки.'); return data.downloads; }
  async deleteDownload(id) { if (Capacitor.isNativePlatform()) return nativeDownloadManager.delete(id); const response = await fetch('/api/downloads/delete', { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify({ id }) }); const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Не удалось удалить конспект.'); return data.downloads; }
  async localDocument(record) { return Capacitor.isNativePlatform() ? nativeDownloadManager.getLocalDocument(record) : { htmlPath: `/local/${record.id}/${record.localHtmlPath.split('/').map(encodeURIComponent).join('/')}` }; }
}
export const catalogProvider = new CatalogProvider();
