import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { nativeYandexDiskProvider, normalizePublicPath, validatePublicKey } from './nativeYandexDiskProvider.js';
import { relativePath, resolveRemote, referencesFromHtml, referencesFromCss, rewriteOfflineRootRefs } from './offlineBundle.js';

const ROOT = 'study-notes';
const INDEX = `${ROOT}/downloads.json`;
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_BUNDLE_BYTES = 200 * 1024 * 1024;
const MAX_ASSETS = 128;
const active = new Set();
let manifestQueue = Promise.resolve();

function filePath(id, relative) { return `${ROOT}/${id}/${relative}`; }
function extension(path) { return path.slice(path.lastIndexOf('.')).toLowerCase(); }
async function exists(path) {
  try { return await Filesystem.stat({ path, directory: Directory.Data }); } catch { return null; }
}
async function remove(path) {
  if (await exists(path)) await Filesystem.rmdir({ path, directory: Directory.Data, recursive: true });
}
async function mkdir(path) {
  try { await Filesystem.mkdir({ path, directory: Directory.Data, recursive: true }); }
  catch (error) {
    const existing = await exists(path);
    if (existing?.type === 'directory') return;
    throw error;
  }
}
async function move(from, to) { await Filesystem.rename({ from, to, directory: Directory.Data, toDirectory: Directory.Data }); }
async function readText(path) {
  const result = await Filesystem.readFile({ path, directory: Directory.Data, encoding: Encoding.UTF8 });
  return String(result.data);
}
async function writeText(path, data) { await Filesystem.writeFile({ path, data, directory: Directory.Data, encoding: Encoding.UTF8, recursive: true }); }
async function manifest() {
  if (!await exists(INDEX) && await exists(`${INDEX}.bak`)) await move(`${INDEX}.bak`, INDEX);
  if (!await exists(INDEX)) return {};
  try {
    const data = JSON.parse(await readText(INDEX));
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch { /* Report a corrupt index instead of silently losing downloads. */ }
  throw new Error('Не удалось прочитать индекс локальных загрузок.');
}
async function saveManifest(data) {
  await mkdir(ROOT);
  await writeText(`${INDEX}.tmp`, JSON.stringify(data));
  const backup = `${INDEX}.bak`;
  await Filesystem.deleteFile({ path: backup, directory: Directory.Data }).catch(() => {});
  const hadPrevious = Boolean(await exists(INDEX));
  if (hadPrevious) await move(INDEX, backup);
  try { await move(`${INDEX}.tmp`, INDEX); }
  catch (error) {
    if (hadPrevious) await move(backup, INDEX).catch(() => {});
    throw error;
  }
  if (hadPrevious) await Filesystem.deleteFile({ path: backup, directory: Directory.Data }).catch(() => {});
}
function queueManifest(action) {
  const pending = manifestQueue.then(action);
  manifestQueue = pending.catch(() => {});
  return pending;
}
async function idFor(publicKey, remotePath) {
  const bytes = new TextEncoder().encode(`${publicKey}\n${remotePath}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, 24);
}

export class NativeDownloadManager {
  async list() {
    const records = Object.values(await manifest());
    const valid = await Promise.all(records.map(async (record) => {
      try { return await exists(filePath(record.id, relativePath(record.localHtmlPath))) ? record : null; }
      catch { return null; }
    }));
    return valid.filter(Boolean).sort((a, b) => b.downloadedAt.localeCompare(a.downloadedAt));
  }

  async getLocalDocument(record) {
    if (!record || !/^[a-f0-9]{24}$/.test(record.id) || !record.files?.includes(record.localHtmlPath)) throw new Error('Локальный конспект не найден.');
    const path = filePath(record.id, relativePath(record.localHtmlPath));
    if (!await exists(path)) throw new Error('Локальный конспект отсутствует.');
    const { uri } = await Filesystem.getUri({ path, directory: Directory.Data });
    return { html: await readText(path), baseUrl: new URL('.', Capacitor.convertFileSrc(uri)).href };
  }

  async download(publicKey, notePath, onProgress = () => {}) {
    const key = validatePublicKey(publicKey);
    const remotePath = normalizePublicPath(notePath);
    const scan = nativeYandexDiskProvider.latestScans.get(key);
    if (!scan) throw new Error('Сначала выполните синхронизацию каталога.');
    const rootItem = scan.entries.find((item) => item.publicPath === remotePath && item.type === 'file');
    if (!rootItem || !/\.html?$/i.test(rootItem.name)) throw new Error('HTML-конспект отсутствует в последнем каталоге.');
    const id = await idFor(key, remotePath);
    if (active.has(id)) throw new Error('Этот конспект уже загружается.');
    active.add(id);
    const stage = `${ROOT}/.stage-${id}-${Date.now()}`;
    const target = `${ROOT}/${id}`;
    const backup = `${ROOT}/.backup-${id}-${Date.now()}`;
    const byPath = new Map(scan.entries.filter((item) => item.type === 'file').map((item) => [item.publicPath, item]));
    const queue = [remotePath];
    const done = new Map();
    let total = 0;
    let movedOld = false;
    let movedNew = false;
    try {
      await mkdir(stage);
      while (queue.length) {
        const current = queue.shift();
        if (done.has(current)) continue;
        if (done.size >= MAX_ASSETS + 1) throw new Error(`Конспект ссылается более чем на ${MAX_ASSETS} файлов ресурсов.`);
        const info = byPath.get(current);
        if (!info) continue;
        if (info.size != null && info.size > MAX_FILE_BYTES) throw new Error('Файл превышает лимит 100 МБ.');
        if (info.size != null && total + info.size > MAX_BUNDLE_BYTES) throw new Error('Комплект превышает лимит 200 МБ.');
        const relative = relativePath(current === '/' ? `/${rootItem.name}` : current);
        const path = `${stage}/${relative}`;
        await mkdir(path.slice(0, path.lastIndexOf('/')));
        const href = await nativeYandexDiskProvider.getDownloadHref(key, current);
        const listener = await Filesystem.addListener('progress', (progress) => {
          onProgress({ phase: 'file', path: current, received: progress.bytes, total: progress.contentLength || null });
        });
        try { await Filesystem.downloadFile({ url: href, path, directory: Directory.Data, progress: true, connectTimeout: 30000, readTimeout: 120000 }); }
        catch (error) { throw new Error(`Не удалось скачать ${current}: ${error.message}`); }
        finally { await listener.remove(); }
        const saved = await exists(path);
        if (!saved?.size) throw new Error(`Файл ${current} не сохранился или пуст.`);
        if (saved.size > MAX_FILE_BYTES) throw new Error('Файл превысил лимит 100 МБ.');
        total += saved.size;
        if (total > MAX_BUNDLE_BYTES) throw new Error('Комплект превысил лимит 200 МБ.');
        done.set(current, { relative, size: saved.size });
        onProgress({ phase: 'saved', path: current, received: saved.size, total: saved.size, bundleReceived: total });
        const ext = extension(relative);
        if (['.html', '.htm', '.css'].includes(ext)) {
          const text = await readText(path);
          const refs = ext === '.css' ? referencesFromCss(text) : referencesFromHtml(text);
          for (const ref of refs) {
            const candidate = resolveRemote(current === '/' ? `/${rootItem.name}` : current, ref);
            if (candidate && byPath.has(candidate) && !done.has(candidate) && !queue.includes(candidate)) queue.push(candidate);
          }
        }
      }
      if (!done.has(remotePath)) throw new Error('HTML-конспект не удалось сохранить.');
      for (const [remoteFile, item] of done) {
        if (!['.html', '.htm', '.css'].includes(extension(item.relative))) continue;
        const stageFile = `${stage}/${item.relative}`;
        const content = await readText(stageFile);
        await writeText(stageFile, rewriteOfflineRootRefs(content, remoteFile === '/' ? `/${rootItem.name}` : remoteFile, done));
      }
      const main = done.get(remotePath);
      const record = {
        id, publicKey: key, remotePath, name: rootItem.name,
        modified: rootItem.modified, md5: rootItem.md5, remoteSize: rootItem.size,
        localHtmlPath: main.relative, files: [...done.values()].map((item) => item.relative),
        assets: done.size - 1, size: total, downloadedAt: new Date().toISOString(),
        sizeMatches: rootItem.size == null ? null : main.size === rootItem.size
      };
      if (await exists(target)) { await move(target, backup); movedOld = true; }
      await move(stage, target); movedNew = true;
      await queueManifest(async () => { const data = await manifest(); data[id] = record; await saveManifest(data); });
      if (movedOld) await remove(backup).catch(() => {});
      onProgress({ phase: 'complete', record });
      return record;
    } catch (error) {
      if (movedNew) await remove(target).catch(() => {});
      if (movedOld) await move(backup, target).catch(() => {});
      await remove(stage).catch(() => {});
      throw error;
    } finally { active.delete(id); }
  }

  async delete(id) {
    if (!/^[a-f0-9]{24}$/.test(id)) throw new Error('Некорректный идентификатор загрузки.');
    if (active.has(id)) throw new Error('Дождитесь завершения загрузки конспекта.');
    await queueManifest(async () => {
      const data = await manifest();
      if (!data[id]) return;
      await remove(`${ROOT}/${id}`);
      delete data[id];
      await saveManifest(data);
    });
    return this.list();
  }

  async clearAll() {
    if (active.size) throw new Error('Дождитесь завершения активных загрузок.');
    await queueManifest(async () => { await remove(ROOT); await mkdir(ROOT); await saveManifest({}); });
    return [];
  }
}

export const nativeDownloadManager = new NativeDownloadManager();
