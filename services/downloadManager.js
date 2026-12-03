import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { yandexDiskProvider, normalizePublicPath } from './yandexDiskProvider.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'downloads');
const MANIFEST_PATH = path.join(ROOT, '.index.json');
const MAX_BUNDLE_BYTES = 200 * 1024 * 1024;
const MAX_ASSETS = 128;
const MIME = new Map([
  ['.html','text/html; charset=utf-8'],['.htm','text/html; charset=utf-8'],['.css','text/css; charset=utf-8'],['.js','text/javascript; charset=utf-8'],
  ['.png','image/png'],['.jpg','image/jpeg'],['.jpeg','image/jpeg'],['.gif','image/gif'],['.svg','image/svg+xml'],['.webp','image/webp'],['.avif','image/avif'],['.bmp','image/bmp'],['.ico','image/x-icon'],
  ['.woff','font/woff'],['.woff2','font/woff2'],['.ttf','font/ttf'],['.otf','font/otf'],['.json','application/json; charset=utf-8'],['.txt','text/plain; charset=utf-8'],
  ['.mp4','video/mp4'],['.webm','video/webm'],['.mp3','audio/mpeg'],['.ogg','audio/ogg'],['.wav','audio/wav'],['.pdf','application/pdf'],['.xml','application/xml'],['.wasm','application/wasm']
]);

function safeJoin(base, relative) {
  const resolved = path.resolve(base, relative);
  if (resolved !== base && !resolved.startsWith(`${base}${path.sep}`)) throw new Error('Путь выходит за пределы папки загрузок.');
  return resolved;
}
function idFor(publicKey, remotePath) { return createHash('sha256').update(`${publicKey}\n${remotePath}`).digest('hex').slice(0, 24); }
function relativePosix(value) { return value.split('/').filter(Boolean).join('/'); }
function isExternal(value) { return /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(value.trim()); }
function cleanRef(value) { return value.trim().replace(/^['"]|['"]$/g, '').split(/[?#]/, 1)[0]; }
function resolveRemote(from, reference) {
  const ref = cleanRef(reference);
  if (!ref || isExternal(ref)) return null;
  let decoded;
  try { decoded = decodeURIComponent(ref); } catch { return null; }
  const segments = (decoded.startsWith('/') ? decoded.slice(1) : `${path.posix.dirname(from)}/${decoded}`).split('/');
  const normalized = [];
  for (const segment of segments) {
    if (!segment || segment === '.') continue;
    if (segment === '..') { if (!normalized.length) return null; normalized.pop(); }
    else normalized.push(segment);
  }
  return normalized.length ? `/${normalized.join('/')}` : null;
}
function referencesFromHtml(html) {
  const refs = [];
  for (const match of html.matchAll(/\b(?:src|href|poster|data-src)\s*=\s*(["'])(.*?)\1/gi)) refs.push(match[2]);
  for (const match of html.matchAll(/\bsrcset\s*=\s*(["'])(.*?)\1/gi)) refs.push(...match[2].split(',').map((part) => part.trim().split(/\s+/)[0]));
  for (const match of html.matchAll(/url\(\s*([^)]*?)\s*\)/gi)) refs.push(match[1]);
  return refs;
}
function referencesFromCss(css) {
  return [...[...css.matchAll(/url\(\s*([^)]*?)\s*\)/gi)].map((match) => match[1]), ...[...css.matchAll(/@import\s+(?:url\()?\s*(["'][^"']+["'])/gi)].map((match) => match[1])];
}
function rewriteOfflineRootRefs(text, currentRemotePath, downloaded) {
  const toRelative = (value) => {
    const trimmed = value.trim();
    if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return value;
    const suffix = trimmed.match(/[?#].*$/)?.[0] || '';
    const candidate = resolveRemote(currentRemotePath, cleanRef(trimmed));
    if (!candidate || !downloaded.has(candidate)) return value;
    const relative = path.posix.relative(path.posix.dirname(currentRemotePath), candidate) || path.posix.basename(candidate);
    return `${relative}${suffix}`;
  };
  let result = text.replace(/(\b(?:src|href|poster|data-src)\s*=\s*)(["'])(.*?)\2/gi, (_all, prefix, quote, value) => `${prefix}${quote}${toRelative(value)}${quote}`);
  result = result.replace(/(\bsrcset\s*=\s*)(["'])(.*?)\2/gi, (_all, prefix, quote, value) => `${prefix}${quote}${value.split(',').map((part) => { const match = part.trim().match(/^(\S+)(\s+.*)?$/); return match ? `${toRelative(match[1])}${match[2] || ''}` : part; }).join(', ')}${quote}`);
  result = result.replace(/(@import\s+)(["'])(\/[^"']+)\2/gi, (_all, prefix, quote, value) => `${prefix}${quote}${toRelative(value)}${quote}`);
  result = result.replace(/url\(\s*(["']?)(\/[^)"']+)\1\s*\)/gi, (_all, quote, value) => `url(${quote}${toRelative(value)}${quote})`);
  return result;
}

export class DownloadManager {
  #active = new Set();
  #manifestQueue = Promise.resolve();

  constructor(provider = yandexDiskProvider, root = ROOT) {
    this.provider = provider;
    this.root = path.resolve(root);
    this.manifestPath = path.join(this.root, '.index.json');
  }

  async list() {
    const manifest = await this.#manifest();
    return Object.values(manifest).sort((a,b) => b.downloadedAt.localeCompare(a.downloadedAt));
  }

  async getLocalFile(id, relativePath) {
    if (!/^[a-f0-9]{24}$/.test(id)) throw new Error('Некорректный идентификатор загрузки.');
    const manifest = await this.#manifest();
    const entry = manifest[id];
    if (!entry || !entry.files.includes(relativePosix(relativePath))) throw new Error('Локальный файл не найден.');
    const filePath = safeJoin(path.join(this.root, id), relativePosix(relativePath));
    const stat = await fs.stat(filePath);
    if (!stat.isFile() || !stat.size) throw new Error('Локальный файл отсутствует или пуст.');
    return { filePath, mimeType: MIME.get(path.extname(filePath).toLowerCase()) || 'application/octet-stream' };
  }

  async download(publicKey, note, onProgress = () => {}) {
    const remotePath = normalizePublicPath(note);
    const scan = await this.provider.getLatestScan(publicKey);
    if (!scan) throw new Error('Сначала выполните синхронизацию каталога.');
    const rootItem = scan.entries.find((item) => item.publicPath === remotePath && item.type === 'file') || (remotePath === '/' && scan.root?.type === 'file' ? scan.root : null);
    if (!rootItem || !/\.html?$/i.test(rootItem.name)) throw new Error('HTML-конспект отсутствует в последнем каталоге.');
    const id = idFor(scan.publicKey, remotePath);
    if (this.#active.has(id)) throw new Error('Этот конспект уже загружается.');
    this.#active.add(id);
    const stage = path.join(this.root, `.stage-${id}-${Date.now()}`);
    const byPath = new Map(scan.entries.filter((item) => item.type === 'file').map((item) => [item.publicPath, item]));
    const queue = [remotePath];
    const done = new Map();
    let total = 0;
    try {
      await fs.mkdir(stage, { recursive: true });
      while (queue.length) {
        const current = queue.shift();
        if (done.has(current)) continue;
        if (done.size >= MAX_ASSETS + 1) throw new Error(`Конспект ссылается более чем на ${MAX_ASSETS} файлов ресурсов.`);
        const fileInfo = byPath.get(current);
        if (!fileInfo) continue;
        const data = await this.provider.fetchFile(publicKey, current, (progress) => onProgress({ phase: 'file', path: current, ...progress }));
        total += data.length;
        if (total > MAX_BUNDLE_BYTES) throw new Error('Комплект превышает лимит 200 МБ.');
        const relative = relativePosix(current === '/' ? rootItem.name : current);
        const target = safeJoin(stage, relative);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, data, { flag: 'wx' });
        done.set(current, { relative, size: data.length, remote: fileInfo });
        onProgress({ phase: 'saved', path: current, received: data.length, total: data.length, bundleReceived: total });
        const ext = path.posix.extname(current === '/' ? rootItem.name : current).toLowerCase();
        if (['.html','.htm','.css'].includes(ext)) {
          const text = data.toString('utf8');
          const refs = ext === '.css' ? referencesFromCss(text) : referencesFromHtml(text);
          for (const ref of refs) {
          const candidate = resolveRemote(current === '/' ? `/${rootItem.name}` : current, ref);
            if (candidate && byPath.has(candidate) && !done.has(candidate) && !queue.includes(candidate)) queue.push(candidate);
          }
        }
      }
      if (!done.has(remotePath)) throw new Error('HTML-конспект не удалось сохранить.');
      for (const [remoteFile, item] of done) {
        const extension = path.posix.extname(item.relative).toLowerCase();
        if (!['.html','.htm','.css'].includes(extension)) continue;
        const stageFile = safeJoin(stage, item.relative);
        const content = await fs.readFile(stageFile, 'utf8');
        const sourceRemote = remoteFile === '/' ? `/${rootItem.name}` : remoteFile;
        await fs.writeFile(stageFile, rewriteOfflineRootRefs(content, sourceRemote, done), 'utf8');
      }
      const target = path.join(this.root, id);
      const backup = path.join(this.root, `.backup-${id}-${Date.now()}`);
      let movedOld = false;
      try {
        try { await fs.rename(target, backup); movedOld = true; } catch (error) { if (error.code !== 'ENOENT') throw error; }
        await fs.rename(stage, target);
        if (movedOld) await fs.rm(backup, { recursive: true, force: true });
      } catch (error) {
        if (movedOld) { await fs.rm(target, { recursive: true, force: true }); await fs.rename(backup, target).catch(() => {}); }
        throw error;
      }
      const record = {
        id, publicKey: scan.publicKey, remotePath, name: rootItem.name,
        modified: rootItem.modified, md5: rootItem.md5, remoteSize: rootItem.size,
        localHtmlPath: done.get(remotePath).relative, files: [...done.values()].map((item) => item.relative),
        assets: [...done.values()].filter((item) => item.relative !== done.get(remotePath).relative).length,
        size: total, downloadedAt: new Date().toISOString(),
        sizeMatches: rootItem.size == null ? null : done.get(remotePath).size === rootItem.size
      };
      await this.#saveRecord(record);
      onProgress({ phase: 'complete', record });
      return record;
    } catch (error) {
      await fs.rm(stage, { recursive: true, force: true });
      throw error;
    } finally {
      this.#active.delete(id);
    }
  }

  async clearAll() {
    if (this.#active.size) throw new Error('Дождитесь завершения активных загрузок.');
    const action = this.#manifestQueue.then(async () => {
      await fs.mkdir(this.root, { recursive: true });
      for (const name of await fs.readdir(this.root)) if (name !== '.index.json') await fs.rm(path.join(this.root, name), { recursive: true, force: true });
      await this.#saveManifest({});
    });
    this.#manifestQueue = action.catch(() => {});
    return action;
  }

  async delete(id) {
    if (!/^[a-f0-9]{24}$/.test(id)) throw new Error('Некорректный идентификатор загрузки.');
    if (this.#active.has(id)) throw new Error('Дождитесь завершения загрузки конспекта.');
    const action = this.#manifestQueue.then(async () => {
      const manifest = await this.#manifest();
      if (!manifest[id]) return;
      await fs.rm(path.join(this.root, id), { recursive: true, force: true });
      delete manifest[id];
      await this.#saveManifest(manifest);
    });
    this.#manifestQueue = action.catch(() => {});
    await action;
    return this.list();
  }

  async #manifest() {
    try {
      const data = JSON.parse(await fs.readFile(this.manifestPath, 'utf8'));
      return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    } catch (error) { if (error.code === 'ENOENT') return {}; throw new Error('Не удалось прочитать индекс локальных загрузок.'); }
  }
  async #saveManifest(manifest) {
    await fs.mkdir(this.root, { recursive: true });
    const temporary = `${this.manifestPath}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(manifest, null, 2), 'utf8');
    await fs.rename(temporary, this.manifestPath);
  }
  async #saveRecord(record) {
    const action = this.#manifestQueue.then(async () => {
      const manifest = await this.#manifest();
      manifest[record.id] = record;
      await this.#saveManifest(manifest);
    });
    this.#manifestQueue = action.catch(() => {});
    return action;
  }
}

export const downloadManager = new DownloadManager();
