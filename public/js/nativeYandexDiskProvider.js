import { CapacitorHttp } from '@capacitor/core';

const API_ROOT = 'https://cloud-api.yandex.net/v1/disk/public/resources';
const PAGE_LIMIT = 1000;
const MAX_RESOURCES = 20000;
const MAX_DEPTH = 24;
const YANDEX_HOST = /^(?:[a-z0-9-]+\.)*yandex\.(?:ru|com|net|by|kz|uz)$/i;

export function validatePublicKey(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096) throw new Error('Укажите ссылку на публичную папку Яндекс Диска.');
  let url;
  try { url = new URL(value.trim()); } catch { throw new Error('Ссылка должна быть корректным URL.'); }
  if (url.protocol !== 'https:' || !/^(?:disk\.yandex\.(?:ru|com|by|kz|uz)|yadi\.sk)$/i.test(url.hostname)) {
    throw new Error('Поддерживается HTTPS-ссылка на публичный ресурс Яндекс Диска.');
  }
  return value.trim();
}

export function normalizePublicPath(value = '/') {
  if (typeof value !== 'string' || value.includes('\0') || value.includes('\\')) throw new Error('Некорректный путь в публичной папке.');
  const segments = value.split('/').filter(Boolean);
  if (segments.some((part) => part === '.' || part === '..')) throw new Error('Путь выходит за пределы публичной папки.');
  return segments.length ? `/${segments.join('/')}` : '/';
}

function normalizedItem(item, publicPath) {
  return {
    name: String(item.name || '').replace(/[\x00-\x1f]/g, '').trim(),
    type: item.type === 'dir' ? 'dir' : 'file',
    mimeType: item.mime_type || null,
    size: Number.isFinite(Number(item.size)) ? Number(item.size) : null,
    created: item.created || null,
    modified: item.modified || null,
    md5: item.md5 || null,
    publicPath
  };
}

function isNote(item) {
  if (item.type !== 'file' || !/\.html?$/i.test(item.name)) return false;
  const supportDirs = new Set(['assets', 'asset', 'images', 'image', 'css', 'js', 'fonts', 'font', 'media', 'resources', 'scripts', 'styles', '_files']);
  return !item.publicPath.toLocaleLowerCase('ru').split('/').filter(Boolean).slice(0, -1)
    .some((segment) => supportDirs.has(segment) || segment.endsWith('_files'));
}

function subjectFor(publicPath) {
  const parts = publicPath.split('/').filter(Boolean);
  return parts.length > 1 ? parts[0] : 'Без предмета';
}

async function requestJson(url) {
  let response;
  try { response = await CapacitorHttp.get({ url: url.toString(), responseType: 'json', connectTimeout: 30000, readTimeout: 30000 }); }
  catch (error) { throw new Error(`Не удалось связаться с API Яндекс Диска: ${error.message}`); }
  const data = typeof response.data === 'string' ? JSON.parse(response.data) : response.data || {};
  if (response.status < 200 || response.status >= 300) {
    throw new Error(String(data.message || data.description || data.error_description || data.error || `API вернул HTTP ${response.status}`));
  }
  return data;
}

export class NativeYandexDiskProvider {
  latestScans = new Map();

  async getResource(publicKey, path = '/', options = {}) {
    const url = new URL(API_ROOT);
    url.searchParams.set('public_key', validatePublicKey(publicKey));
    const normalized = normalizePublicPath(path);
    if (normalized !== '/') url.searchParams.set('path', normalized);
    for (const [key, value] of Object.entries(options)) if (value != null) url.searchParams.set(key, String(value));
    return requestJson(url);
  }

  async getDownloadHref(publicKey, path) {
    const url = new URL(`${API_ROOT}/download`);
    url.searchParams.set('public_key', validatePublicKey(publicKey));
    const normalized = normalizePublicPath(path);
    if (normalized !== '/') url.searchParams.set('path', normalized);
    const result = await requestJson(url);
    let href;
    try { href = new URL(result.href); } catch { throw new Error('API вернул некорректную ссылку скачивания.'); }
    if (href.protocol !== 'https:' || !YANDEX_HOST.test(href.hostname)) throw new Error('API вернул ссылку на неизвестный домен.');
    return href.toString();
  }

  async scan(publicKey) {
    const key = validatePublicKey(publicKey);
    const rootPage = await this.getResource(key, '/', { limit: PAGE_LIMIT, offset: 0 });
    if (!['dir', 'file'].includes(rootPage.type)) throw new Error('API вернул ресурс неизвестного типа.');
    const entries = [];
    if (rootPage.type !== 'dir') entries.push(normalizedItem(rootPage, '/'));
    else {
      const queue = [{ path: '/', depth: 0, page: rootPage }];
      while (queue.length) {
        const current = queue.shift();
        for (const raw of await this.listDirectory(key, current.path, current.page)) {
          const remotePath = current.path === '/' ? `/${raw.name}` : `${current.path}/${raw.name}`;
          normalizePublicPath(remotePath);
          const item = normalizedItem(raw, remotePath);
          entries.push(item);
          if (entries.length > MAX_RESOURCES) throw new Error(`В папке больше ${MAX_RESOURCES} элементов; сканирование остановлено.`);
          if (item.type === 'dir') {
            if (current.depth >= MAX_DEPTH) throw new Error(`Вложенность папок превышает предел ${MAX_DEPTH}.`);
            queue.push({ path: remotePath, depth: current.depth + 1 });
          }
        }
      }
    }
    const notes = entries.filter(isNote);
    const result = { publicKey: key, root: normalizedItem(rootPage, '/'), entries, notes,
      subjects: [...new Set(notes.map((note) => subjectFor(note.publicPath)))].sort((a, b) => a.localeCompare(b, 'ru')),
      scannedAt: new Date().toISOString() };
    this.latestScans.set(key, result);
    return result;
  }

  async listDirectory(publicKey, path, firstPage) {
    const items = [];
    let page = firstPage || await this.getResource(publicKey, path, { limit: PAGE_LIMIT, offset: 0 });
    while (true) {
      const embedded = page?._embedded;
      if (!embedded || !Array.isArray(embedded.items) || !Number.isFinite(Number(embedded.total))) throw new Error('API вернул неполный список содержимого папки.');
      items.push(...embedded.items);
      if (items.length >= Number(embedded.total) || embedded.items.length === 0) break;
      page = await this.getResource(publicKey, path, { limit: PAGE_LIMIT, offset: items.length });
    }
    return items;
  }
}

export const nativeYandexDiskProvider = new NativeYandexDiskProvider();
