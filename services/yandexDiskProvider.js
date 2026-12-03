import { createHash } from 'node:crypto';

const API_ROOT = 'https://cloud-api.yandex.net/v1/disk/public/resources';
const PAGE_LIMIT = 1000;
const MAX_RESOURCES = 20000;
const MAX_DEPTH = 24;
const MAX_FILE_BYTES = 100 * 1024 * 1024;

export class YandexApiError extends Error {
  constructor(message, status = 502, code = 'yandex_api_error') {
    super(message);
    this.name = 'YandexApiError';
    this.status = status;
    this.code = code;
  }
}

export function validatePublicKey(value) {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 4096) {
    throw new Error('Укажите ссылку на публичную папку Яндекс Диска.');
  }
  let url;
  try { url = new URL(value.trim()); } catch { throw new Error('Ссылка должна быть корректным URL.'); }
  const hostAllowed = /^(?:disk\.yandex\.(?:ru|com|by|kz|uz)|yadi\.sk)$/i.test(url.hostname);
  if (url.protocol !== 'https:' || !hostAllowed) throw new Error('Поддерживается HTTPS-ссылка на публичный ресурс Яндекс Диска.');
  return value.trim();
}

export function normalizePublicPath(value = '/') {
  if (typeof value !== 'string' || value.includes('\0') || value.includes('\\')) throw new Error('Некорректный путь в публичной папке.');
  const segments = value.split('/').filter(Boolean);
  if (segments.some((part) => part === '.' || part === '..')) throw new Error('Путь выходит за пределы публичной папки.');
  return segments.length ? `/${segments.join('/')}` : '/';
}

export class YandexDiskProvider {
  #latestScans = new Map();

  async getResource(publicKey, path = '/', options = {}) {
    const key = validatePublicKey(publicKey);
    const normalizedPath = normalizePublicPath(path);
    const params = { public_key: key, ...options };
    if (normalizedPath !== '/') params.path = normalizedPath;
    else delete params.path;
    const url = new URL(API_ROOT);
    for (const [name, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(name, String(value));
    }
    return this.#requestJson(url);
  }

  async getDownloadHref(publicKey, path = '/') {
    const key = validatePublicKey(publicKey);
    const normalizedPath = normalizePublicPath(path);
    const params = new URLSearchParams({ public_key: key });
    if (normalizedPath !== '/') params.set('path', normalizedPath);
    const result = await this.#requestJson(new URL(`${API_ROOT}/download?${params}`));
    if (typeof result.href !== 'string') throw new YandexApiError('API не вернул временную ссылку скачивания.');
    let href;
    try { href = new URL(result.href); } catch { throw new YandexApiError('API вернул некорректную ссылку скачивания.'); }
    const hostAllowed = href.protocol === 'https:' && /^(?:[a-z0-9-]+\.)*yandex\.(?:ru|com|net|by|kz|uz)$/i.test(href.hostname);
    if (!hostAllowed) throw new YandexApiError('API вернул ссылку на неизвестный домен.');
    return href.toString();
  }

  async scan(publicKey) {
    const key = validatePublicKey(publicKey);
    const rootPage = await this.getResource(key, '/', { limit: PAGE_LIMIT, offset: 0 });
    if (!['dir', 'file'].includes(rootPage.type)) throw new YandexApiError('API вернул ресурс неизвестного типа.');
    if (rootPage.type !== 'dir') {
      const single = [{ ...this.#normalizeItem(rootPage, '/'), publicPath: '/' }];
      const result = this.#makeResult(key, rootPage, single);
      this.#latestScans.set(this.#cacheKey(key), result);
      return result;
    }

    const entries = [];
    const queue = [{ path: '/', depth: 0, page: rootPage }];
    while (queue.length) {
      const current = queue.shift();
      const children = await this.#listDirectory(key, current.path, current.page);
      for (const raw of children) {
        const remotePath = current.path === '/' ? `/${raw.name}` : `${current.path}/${raw.name}`;
        const item = { ...this.#normalizeItem(raw, remotePath), publicPath: remotePath };
        entries.push(item);
        if (entries.length > MAX_RESOURCES) throw new Error(`В папке больше ${MAX_RESOURCES} элементов; сканирование остановлено с защитой от чрезмерного обхода.`);
        if (item.type === 'dir') {
          if (current.depth >= MAX_DEPTH) throw new Error(`Вложенность папок превышает безопасный предел ${MAX_DEPTH}; каталог не отмечен как полностью просканированный.`);
          queue.push({ path: remotePath, depth: current.depth + 1 });
        }
      }
    }
    const result = this.#makeResult(key, rootPage, entries);
    this.#latestScans.set(this.#cacheKey(key), result);
    return result;
  }

  async getLatestScan(publicKey) { return this.#latestScans.get(this.#cacheKey(validatePublicKey(publicKey))) || null; }

  async fetchFile(publicKey, path, onProgress = () => {}) {
    const href = await this.getDownloadHref(publicKey, path);
    let response;
    try { response = await this.#fetchDownload(href); }
    catch (error) { throw new Error(`Не удалось скачать файл с Яндекс Диска: ${error.message}`); }
    if (!response.ok || !response.body) throw new Error(`Яндекс Диск вернул HTTP ${response.status} при скачивании.`);
    const length = Number(response.headers.get('content-length'));
    if (Number.isFinite(length) && length > MAX_FILE_BYTES) throw new Error(`Файл превышает лимит ${MAX_FILE_BYTES / 1024 / 1024} МБ.`);
    const chunks = [];
    let received = 0;
    for await (const chunk of response.body) {
      received += chunk.length;
      if (received > MAX_FILE_BYTES) throw new Error(`Файл превысил лимит ${MAX_FILE_BYTES / 1024 / 1024} МБ.`);
      chunks.push(Buffer.from(chunk));
      onProgress({ received, total: Number.isFinite(length) ? length : null });
    }
    if (!received) throw new Error('Скачанный файл пустой.');
    return Buffer.concat(chunks, received);
  }

  async #fetchDownload(initialHref) {
    let current = new URL(initialHref);
    for (let redirectCount = 0; redirectCount <= 5; redirectCount++) {
      if (current.protocol !== 'https:' || !/^(?:[a-z0-9-]+\.)*yandex\.(?:ru|com|net|by|kz|uz)$/i.test(current.hostname)) throw new Error('Ссылка скачивания перенаправила на неизвестный домен.');
      const response = await fetch(current, { signal: AbortSignal.timeout(120000), redirect: 'manual' });
      if (![301,302,303,307,308].includes(response.status)) return response;
      const location = response.headers.get('location');
      if (!location || redirectCount === 5) throw new Error('Слишком много перенаправлений при скачивании.');
      current = new URL(location, current);
    }
    throw new Error('Слишком много перенаправлений при скачивании.');
  }

  #makeResult(publicKey, root, entries) {
    const files = entries.filter((entry) => entry.type === 'file');
    const notes = files.filter((entry) => this.#isNote(entry));
    const subjects = [...new Set(notes.map((note) => this.#subjectFor(note.publicPath)))].sort((a, b) => a.localeCompare(b, 'ru'));
    return { publicKey, root: this.#normalizeItem(root, '/'), entries, notes, subjects, scannedAt: new Date().toISOString() };
  }

  async #listDirectory(publicKey, path, firstPage) {
    const items = [];
    let response = firstPage || await this.getResource(publicKey, path, { limit: PAGE_LIMIT, offset: 0 });
    let offset = 0;
    let total = Number(response?._embedded?.total);
    while (true) {
      const embedded = response?._embedded;
      if (!embedded || !Array.isArray(embedded.items) || !Number.isFinite(Number(embedded.total))) throw new YandexApiError('API вернул неполный список содержимого папки.');
      items.push(...embedded.items);
      offset += embedded.items.length;
      if (offset >= total || embedded.items.length === 0 || embedded.items.length < PAGE_LIMIT) break;
      response = await this.getResource(publicKey, path, { limit: PAGE_LIMIT, offset });
      total = Number(response?._embedded?.total ?? total);
    }
    return items;
  }

  #normalizeItem(item, publicPath) {
    const name = String(item.name || '').replace(/[\x00-\x1f]/g, '').trim();
    return {
      name,
      type: item.type === 'dir' ? 'dir' : 'file',
      mimeType: item.mime_type || null,
      size: Number.isFinite(Number(item.size)) ? Number(item.size) : null,
      created: item.created || null,
      modified: item.modified || null,
      md5: item.md5 || null,
      publicPath
    };
  }

  #isNote(item) {
    if (item.type !== 'file' || !/\.html?$/i.test(item.name)) return false;
    const segments = item.publicPath.toLocaleLowerCase('ru').split('/').filter(Boolean);
    const supportDirs = new Set(['assets', 'asset', 'images', 'image', 'css', 'js', 'fonts', 'font', 'media', 'resources', 'scripts', 'styles', '_files']);
    return !segments.slice(0, -1).some((segment) => supportDirs.has(segment) || segment.endsWith('_files'));
  }

  #subjectFor(publicPath) {
    const parts = publicPath.split('/').filter(Boolean);
    return parts.length > 1 ? parts[0] : 'Без предмета';
  }

  #cacheKey(publicKey) { return createHash('sha256').update(publicKey).digest('hex'); }

  async #requestJson(url) {
    let response;
    try { response = await fetch(url, { signal: AbortSignal.timeout(30000) }); }
    catch (error) { throw new YandexApiError(`Не удалось связаться с API Яндекс Диска: ${error.message}`, 502, 'network_error'); }
    let data;
    try { data = await response.json(); } catch { data = {}; }
    if (!response.ok) {
      const message = data.message || data.description || data.error_description || data.error || `API вернул HTTP ${response.status}`;
      throw new YandexApiError(String(message), response.status, data.error || 'yandex_api_error');
    }
    return data;
  }
}

export const yandexDiskProvider = new YandexDiskProvider();
