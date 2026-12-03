import express from 'express';
import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { yandexDiskProvider } from './services/yandexDiskProvider.js';
import { downloadManager } from './services/downloadManager.js';

const app = express();
const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT) || 3000;
const publicDirectory = path.join(root, 'public');
const MAX_JSON_BYTES = '20kb';

app.disable('x-powered-by');
app.use(express.json({ limit: MAX_JSON_BYTES }));

app.post('/api/connection', async (req, res) => {
  try {
    const resource = await yandexDiskProvider.getResource(req.body?.publicKey);
    res.json({ ok: true, name: resource.name || 'Публичный ресурс', type: resource.type, total: resource._embedded?.total ?? null });
  } catch (error) { sendError(res, error); }
});

app.post('/api/sync', async (req, res) => {
  try {
    const result = await yandexDiskProvider.scan(req.body?.publicKey);
    const downloads = await downloadManager.list();
    const localByPath = new Map(downloads.filter((item) => item.publicKey === result.publicKey).map((item) => [item.remotePath, item]));
    const notes = result.notes.map((note) => {
      const local = localByPath.get(note.publicPath);
      const changed = local && ((note.md5 && local.md5 && note.md5 !== local.md5) || (note.modified && local.modified && note.modified !== local.modified) || (note.size != null && local.remoteSize != null && note.size !== local.remoteSize));
      const parts = note.publicPath.split('/').filter(Boolean);
      return { ...note, publicKey: result.publicKey, subject: parts.length > 1 ? parts[0] : 'Без предмета', status: local ? (changed ? 'update-available' : 'downloaded') : 'cloud', local: local || null };
    });
    const subjects = [...new Set(notes.map((note) => note.subject))].sort((a,b) => a.localeCompare(b, 'ru'));
    res.json({ ok: true, root: result.root, entriesCount: result.entries.length, notes, subjects, scannedAt: result.scannedAt });
  } catch (error) { sendError(res, error); }
});

app.get('/api/downloads', async (_req, res) => {
  try { res.json({ downloads: await downloadManager.list() }); }
  catch (error) { sendError(res, error); }
});

app.post('/api/downloads/clear', async (_req, res) => {
  try { await downloadManager.clearAll(); res.json({ ok: true, downloads: [] }); }
  catch (error) { sendError(res, error); }
});

app.post('/api/downloads/delete', async (req, res) => {
  try { res.json({ ok: true, downloads: await downloadManager.delete(req.body?.id) }); }
  catch (error) { sendError(res, error); }
});

app.post('/api/download', async (req, res) => {
  res.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  try {
    const record = await downloadManager.download(req.body?.publicKey, req.body?.path, (progress) => send('progress', progress));
    send('complete', record);
  } catch (error) { send('failure', { error: error.message || 'Ошибка загрузки.' }); }
  finally { res.end(); }
});

app.get(/^\/local\/([^/]+)\/(.+)$/, async (req, res) => {
  try {
    const id = req.params[0];
    const relative = decodeURIComponent(req.params[1]);
    const file = await downloadManager.getLocalFile(id, relative);
    res.set('Content-Type', file.mimeType).set('X-Content-Type-Options', 'nosniff');
    res.send(await fs.readFile(file.filePath));
  } catch (error) { res.status(404).send(error.message || 'Локальный файл не найден.'); }
});
app.use('/local', (_req, res) => res.status(404).send('Локальный файл не найден.'));
app.use('/api', (_req, res) => res.status(404).json({ ok:false, error:'API-маршрут не найден.' }));

app.use(express.static(publicDirectory, { extensions: ['html'], maxAge: 0 }));
app.get(/.*/, (_req, res) => res.sendFile(path.join(publicDirectory, 'index.html')));

function sendError(res, error) {
  const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 400;
  res.status(status).json({ ok: false, error: error.message || 'Не удалось выполнить запрос.', code: error.code || 'request_error' });
}

app.listen(port, '127.0.0.1', () => {
  console.log(`Study Notes is running at http://127.0.0.1:${port}`);
});
