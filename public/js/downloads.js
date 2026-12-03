import { Capacitor } from '@capacitor/core';
import { nativeDownloadManager } from './nativeDownloads.js';

export class DownloadManager {
  async download(publicKey, notePath, onProgress = () => {}) {
    if (Capacitor.isNativePlatform()) return nativeDownloadManager.download(publicKey, notePath, onProgress);
    const response = await fetch('/api/download', { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify({ publicKey, path:notePath }) });
    if (!response.ok || !response.body) throw new Error('Сервер загрузок недоступен.');
    const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = '';
    while (true) {
      const { value, done } = await reader.read(); buffer += decoder.decode(value || new Uint8Array(), { stream:!done });
      const events = buffer.split('\n\n'); buffer = events.pop() || '';
      for (const raw of events) {
        const type = raw.match(/^event:\s*(.+)$/m)?.[1]; const payload = raw.match(/^data:\s*(.+)$/m)?.[1]; if (!payload) continue;
        const data = JSON.parse(payload);
        if (type === 'progress') onProgress(data);
        if (type === 'failure') throw new Error(data.error || 'Ошибка загрузки.');
        if (type === 'complete') return data;
      }
      if (done) break;
    }
    throw new Error('Загрузка завершилась без подтверждения сервера.');
  }
}
export const downloadManager = new DownloadManager();
