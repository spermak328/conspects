import { catalogProvider } from './catalog.js';
import { downloadManager } from './downloads.js';
import { router } from './router.js';
import { store } from './state.js';
import { storageAdapter } from './storage.js';
import { settingsManager } from './settingsManager.js';
import { mountReader } from './reader.js';
import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';
import { App } from '@capacitor/app';

const main = document.querySelector('#mainView');
const shell = document.querySelector('#appShell');
const readerMount = document.querySelector('#readerMount');
const search = document.querySelector('#globalSearch');
let route = router.current();
let catalog = store.get().cachedCatalog || { notes: [], subjects: [], scannedAt: null };
let downloads = [];
let reader = null;
let connectionMessage = 'Не проверено';
let busy = '';
let toastTimer;

async function initialize() {
  document.documentElement.classList.toggle('native-app', Capacitor.isNativePlatform());
  applyPreferences();
  try { downloads = await catalogProvider.getDownloads(); } catch (error) { notify(error.message); }
  if (store.get().publicKey) await syncCatalog(true);
  search.value = route.query || '';
  router.subscribe((next) => { route = next; search.value = route.query || ''; render(); });
  store.subscribe(() => { applyPreferences(); if (route.view !== 'read') render(); });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (store.get().theme === 'system') applyPreferences(); });
  search.addEventListener('input', () => {
    const query = search.value.trim();
    if (route.view !== 'catalog') router.go('catalog', { q: query });
    else { route.query = query; renderCatalog(); }
  });
  search.addEventListener('keydown', (event) => { if (event.key === 'Enter') main.focus(); });
  document.querySelector('#settingsButton').addEventListener('click', () => router.go('settings'));
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); search.focus(); }
    if (event.key === 'Escape' && route.view === 'read') closeReader();
  });
  main.addEventListener('click', handleClick);
  main.addEventListener('change', handleChange);
  if (Capacitor.isNativePlatform()) App.addListener('backButton', () => {
    if (route.view === 'read' || route.view === 'settings') router.go('catalog');
    else App.exitApp();
  });
  render();
}

function applyPreferences() {
  const prefs = store.get();
  const dark = prefs.theme === 'dark' || (prefs.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('theme-dark', dark);
  document.documentElement.style.setProperty('--ui-scale', String(prefs.scale / 100));
  document.querySelector('meta[name="theme-color"]').content = dark ? '#171c18' : '#f6f7f3';
  if (Capacitor.isNativePlatform()) SystemBars.setStyle({ style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light }).catch(console.warn);
  reader?.setTheme(dark);
}

function successfulSync(data) {
  catalog = { notes: data.notes, subjects: data.subjects, scannedAt: data.scannedAt };
  settingsManager.setSuccessfulSync(catalog);
}

async function syncCatalog(silent = false) {
  if (busy) return false;
  const publicKey = store.get().publicKey.trim();
  if (!publicKey) { if (!silent) notify('Сначала укажите публичную ссылку в настройках.'); return false; }
  busy = 'sync'; render();
  try {
    const data = await catalogProvider.sync(publicKey);
    successfulSync(data);
    downloads = await catalogProvider.getDownloads();
    connectionMessage = `Подключено · ${data.notes.length} конспектов`;
    if (!silent) notify('Каталог синхронизирован.');
    return true;
  } catch (error) {
    connectionMessage = `Ошибка: ${error.message}`;
    if (!silent) notify(`Синхронизация не выполнена: ${error.message}`);
    return false;
  } finally { busy = ''; render(); }
}

async function checkConnection() {
  if (busy) return;
  const input = document.querySelector('#publicKey');
  const key = input?.value.trim() || '';
  settingsManager.savePublicKey(key);
  busy = 'check'; connectionMessage = 'Проверяем…'; renderSettings();
  try {
    const result = await catalogProvider.checkConnection(key);
    connectionMessage = `Подключено · ${result.name}`;
    notify('Публичная папка доступна.');
  } catch (error) { connectionMessage = `Ошибка: ${error.message}`; notify(`Не удалось подключиться: ${error.message}`); }
  finally { busy = ''; renderSettings(); }
}

function mergedNotes() {
  const identity = (publicKey, remotePath) => `${publicKey || ''}\n${remotePath}`;
  const map = new Map(catalog.notes.map((note) => [identity(note.publicKey || store.get().publicKey, note.publicPath),
    { ...note, id: identity(note.publicKey || store.get().publicKey, note.publicPath), local: null, status: 'cloud' }]));
  for (const local of downloads) {
    const id = identity(local.publicKey, local.remotePath);
    if (!map.has(id)) map.set(id, { id, publicKey:local.publicKey, publicPath:local.remotePath, name:local.name, subject:subjectFrom(local.remotePath), size:local.remoteSize ?? local.size, modified:local.modified, status:'downloaded', local });
    else {
      const note = map.get(id);
      note.local = local;
      const changed = (note.md5 && local.md5 && note.md5 !== local.md5) ||
        (note.modified && local.modified && note.modified !== local.modified) ||
        (note.size != null && local.remoteSize != null && note.size !== local.remoteSize);
      note.status = changed ? 'update-available' : 'downloaded';
    }
  }
  return [...map.values()];
}

function render() {
  document.querySelectorAll('[data-nav]').forEach((link) => link.classList.toggle('active', link.dataset.nav === route.view));
  if (route.view === 'read') { openReader(route.noteId); return; }
  closeReader(true);
  shell.hidden = false;
  if (route.view === 'settings') renderSettings(); else renderCatalog();
}

function renderCatalog() {
  const all = mergedNotes();
  const subjects = [...new Set(all.map((note) => note.subject || 'Без предмета'))].sort((a,b) => a.localeCompare(b,'ru'));
  const q = (route.query || '').toLocaleLowerCase('ru');
  let list = all.filter((note) => !route.subject || note.subject === route.subject);
  if (q) list = list.filter((note) => `${note.name} ${note.description || ''} ${note.subject || ''}`.toLocaleLowerCase('ru').includes(q));
  if (route.filter === 'downloaded') list = list.filter((note) => note.local);
  if (route.filter === 'cloud') list = list.filter((note) => !note.local || note.status === 'update-available');
  list.sort((a,b) => a.name.localeCompare(b.name, 'ru'));
  main.innerHTML = `<div class="page-enter"><div class="catalog-heading"><div><div class="page-kicker">КАТАЛОГ</div><h1>Конспекты</h1><p>${catalog.scannedAt ? `Синхронизировано ${formatDate(catalog.scannedAt)}` : 'Список материалов из публичной папки Яндекс Диска'}</p></div><button class="btn btn-secondary" data-action="sync" ${busy ? 'disabled' : ''}>${busy === 'sync' ? 'Синхронизация…' : 'Синхронизировать'}</button></div>
    ${connectionMessage.startsWith('Ошибка:') ? `<div class="inline-notice connection-status is-error">${escapeHtml(connectionMessage)} · Можно продолжить читать ранее скачанные материалы.</div>` : ''}
    ${!store.get().publicKey && !all.length ? `<div class="inline-notice">Чтобы получить каталог, добавьте публичную ссылку в <a href="#/settings">Настройках</a>.</div>` : ''}
    <div class="catalog-controls"><div class="subject-filters"><button class="filter-pill ${!route.subject ? 'active' : ''}" data-subject="">Все предметы</button>${subjects.map((s) => `<button class="filter-pill ${route.subject === s ? 'active' : ''}" data-subject="${escapeHtml(s)}">${escapeHtml(s)}</button>`).join('')}</div><div class="filter-row" aria-label="Доступность"><button class="filter-pill ${route.filter === 'all' ? 'active' : ''}" data-filter="all">Все</button><button class="filter-pill ${route.filter === 'downloaded' ? 'active' : ''}" data-filter="downloaded">Скачанные</button><button class="filter-pill ${route.filter === 'cloud' ? 'active' : ''}" data-filter="cloud">В облаке</button></div></div>
    ${list.length ? `<div class="notes-list">${list.map(noteRow).join('')}</div>` : `<div class="empty-state"><strong>${all.length ? 'Ничего не найдено' : 'Каталог пока пуст'}</strong>${all.length ? 'Измените поиск или фильтр.' : 'Проверьте ссылку и синхронизируйте публичную папку.'}</div>`}
    ${busy === 'sync' ? '<div class="busy-line"><span></span>Получаем каталог из Яндекс Диска…</div>' : ''}</div>`;
}

function noteRow(note) {
  const status = note.status === 'update-available' ? 'Доступно обновление' : note.local ? 'Скачан' : 'Доступен в облаке';
  const action = note.local ? `<button class="btn btn-secondary btn-sm" data-action="open" data-id="${encodeURIComponent(note.id)}">Открыть</button>${note.status === 'update-available' ? `<button class="btn btn-sm" data-action="download" data-id="${encodeURIComponent(note.id)}" ${busy ? 'disabled' : ''}>Обновить</button>` : ''}<button class="btn btn-danger btn-sm" data-action="delete" data-id="${encodeURIComponent(note.id)}" ${busy ? 'disabled' : ''} aria-label="Удалить локальную копию ${escapeAttr(note.name)}">Удалить</button>` : `<button class="btn btn-sm" data-action="download" data-id="${encodeURIComponent(note.id)}" ${busy ? 'disabled' : ''}>${busy === note.id ? 'Загрузка…' : 'Скачать'}</button>`;
  return `<article class="note-row"><div class="note-row-main"><div class="note-row-title">${escapeHtml(note.name)}</div><div class="note-row-meta"><span>${escapeHtml(note.subject || 'Без предмета')}</span><span>HTML</span>${note.description ? `<span>${escapeHtml(note.description)}</span>` : ''}<span>${formatSize(note.size)}</span>${note.modified ? `<span>Изменён ${formatDate(note.modified)}</span>` : ''}</div><span class="note-status ${note.local ? 'is-local' : ''} ${note.status === 'update-available' ? 'is-update' : ''}">${status}</span>${note.progress != null || busy === note.id ? `<div class="progress-track"><span style="width:${Math.min(100,note.progress || 0)}%"></span></div>` : ''}</div><div class="note-row-actions">${action}</div></article>`;
}

async function renderSettings() {
  const prefs = store.get();
  const usage = await storageAdapter.estimate().catch(() => ({ usage:0, quota:0 }));
  const totalBytes = downloads.reduce((sum,item) => sum + (item.size || 0), 0);
  main.innerHTML = `<div class="page-enter"><div class="page-heading"><div><div class="page-kicker">ПРИЛОЖЕНИЕ</div><h1>Настройки</h1></div></div><div class="settings-v2">
    <section class="settings-card"><h2>Внешний вид</h2><div class="setting-row"><div class="setting-copy"><strong>Тема</strong><span>Светлая, тёмная или системная</span></div><div class="segmented">${[['light','Светлая'],['dark','Тёмная'],['system','Система']].map(([value,label])=>`<button data-theme="${value}" class="${prefs.theme===value?'active':''}">${label}</button>`).join('')}</div></div><div class="setting-row"><div class="setting-copy"><strong>Масштаб интерфейса</strong><span>${prefs.scale}%</span></div><div class="segmented">${[80,90,100,110,120].map((n)=>`<button data-scale="${n}" class="${prefs.scale===n?'active':''}">${n}%</button>`).join('')}</div></div><div class="setting-row"><div class="setting-copy"><strong>Размер текста конспекта</strong><span>${prefs.fontSize} px</span></div><div class="segmented"><button data-font="-1">A−</button><button data-font="1">A+</button></div></div></section>
    <section class="settings-card"><h2>Яндекс Диск</h2><p>Публичная папка читается без OAuth. Файлы загружаются только по вашему запросу.</p><label class="field-label" for="publicKey">Публичная ссылка</label><input id="publicKey" class="settings-input" type="url" placeholder="https://disk.yandex.ru/d/..." value="${escapeAttr(prefs.publicKey)}"><div class="disk-actions"><button class="btn btn-secondary" data-action="check" ${busy==='check'?'disabled':''}>${busy==='check'?'Проверяем…':'Проверить подключение'}</button><button class="btn" data-action="sync" ${busy==='sync'?'disabled':''}>${busy==='sync'?'Синхронизация…':'Синхронизировать'}</button></div><p class="connection-status ${connectionMessage.startsWith('Ошибка')?'is-error':''}">${escapeHtml(connectionMessage)}</p><p class="setting-footnote">Последняя успешная синхронизация: ${prefs.lastSyncAt ? formatDate(prefs.lastSyncAt,true) : 'ещё не выполнялась'}</p></section>
    <section class="settings-card"><h2>Локальные загрузки</h2><p>${Capacitor.isNativePlatform() ? 'Скачанные материалы сохраняются во внутреннем хранилище приложения и доступны без интернета.' : 'Скачанные материалы сохраняются на этом компьютере и доступны без интернета.'}</p><div class="storage-stats"><div><strong>${downloads.length}</strong><span>материалов</span></div><div><strong>${formatSize(totalBytes)}</strong><span>занято на диске</span></div></div><div class="storage-caption"><span>${Capacitor.isNativePlatform() ? 'Настройки приложения' : 'Настройки браузера'}</span><span>${formatSize(usage.usage || 0)}</span></div><button class="btn btn-danger btn-sm" data-action="clear" ${downloads.length?'':'disabled'}>Очистить локальные загрузки</button><p class="setting-footnote">Очистка удаляет только файлы, сохранённые этим приложением.</p></section>
    </div></div>`;
}

function handleClick(event) {
  const button = event.target.closest('button,a'); if (!button) return;
  if (button.dataset.theme) { settingsManager.setTheme(button.dataset.theme); return; }
  if (button.dataset.scale) { settingsManager.setScale(Number(button.dataset.scale)); renderSettings(); return; }
  if (button.dataset.font) { settingsManager.setFontSize(store.get().fontSize + Number(button.dataset.font)); renderSettings(); return; }
  if (button.dataset.subject !== undefined) { route.subject = button.dataset.subject; renderCatalog(); return; }
  if (button.dataset.filter) { route.filter = button.dataset.filter; renderCatalog(); return; }
  const action = button.dataset.action;
  if (action === 'sync') { const field = document.querySelector('#publicKey'); if (field) settingsManager.savePublicKey(field.value); syncCatalog(); }
  if (action === 'check') checkConnection();
  if (action === 'download') downloadNote(decodeURIComponent(button.dataset.id));
  if (action === 'open') openDownloaded(decodeURIComponent(button.dataset.id));
  if (action === 'delete') deleteDownloaded(decodeURIComponent(button.dataset.id));
  if (action === 'clear') clearDownloads();
}
function handleChange(event) { if (event.target.id === 'publicKey') settingsManager.savePublicKey(event.target.value); }

async function downloadNote(id) {
  if (busy) return;
  const note = mergedNotes().find((item) => item.id === id); if (!note) return;
  const publicKey = note.publicKey || store.get().publicKey;
  if (!publicKey) { notify('Укажите ссылку на папку в настройках.'); return; }
  busy = id; renderCatalog();
  try {
    const record = await downloadManager.download(publicKey, note.publicPath, (progress) => {
      if (progress.phase === 'file') {
        const pct = progress.total ? Math.round(progress.received / progress.total * 100) : null;
        note.progress = pct; const row = [...main.querySelectorAll('.note-row')].find((item) => item.textContent.includes(note.name));
        if (row) { const track = row.querySelector('.progress-track span'); if (track) { track.style.width = `${pct ?? 32}%`; track.classList.toggle('is-indeterminate', pct == null); } }
      }
    });
    downloads = await catalogProvider.getDownloads();
    notify(`Сохранено офлайн: ${record.name}`);
  } catch (error) { notify(`Не удалось скачать: ${error.message}`); }
  finally { busy = ''; render(); }
}

function openDownloaded(id) {
  const note = mergedNotes().find((item) => item.id === id); const record = note?.local; if (!record) { notify('Локальная копия не найдена.'); return; }
  router.go('read', { id });
}
async function openReader(id) {
  const note = mergedNotes().find((item) => item.id === id);
  if (note?.local) {
    try {
      const document = await catalogProvider.localDocument(note.local);
      if (route.view === 'read' && route.noteId === id) showReader({ id, title:note.name, subject:note.subject, ...document });
    } catch (error) { if (route.view === 'read' && route.noteId === id) { notify(error.message); router.go('catalog'); } }
    return;
  }
  main.innerHTML = '<div class="empty-state"><strong>Материал не скачан</strong>Подключитесь к сети и скачайте конспект, чтобы читать его.</div>';
}
function showReader(note) {
  if (!note?.htmlPath && !note?.html) return;
  closeReader(true);
  shell.hidden = true;
  const subject = { name:note.subject || subjectFrom(note.id) };
  reader = mountReader({ mount:readerMount, note, subject, onBack:() => router.go('catalog'), onFavorite:() => store.toggleFavorite(note.id), isFavorite:store.get().favorites.includes(note.id), onProgress:(value) => store.setReadingPosition(note.id,value), darkMode:document.documentElement.classList.contains('theme-dark') });
  store.recordOpen(note.id);
}
function closeReader(silent = false) { if (!reader) return; reader.close(); reader = null; if (!silent) shell.hidden = false; }

async function clearDownloads() {
  if (!downloads.length) return;
  if (!confirm('Удалить все скачанные конспекты и их ресурсы?')) return;
  try { await catalogProvider.clearDownloads(); downloads=[]; notify('Локальные загрузки очищены.'); renderSettings(); }
  catch (error) { notify(error.message); }
}
async function deleteDownloaded(id) {
  const record = mergedNotes().find((note) => note.id === id)?.local;
  if (!record || !confirm(`Удалить локальную копию «${record.name}»?`)) return;
  try { downloads = await catalogProvider.deleteDownload(record.id); notify('Локальная копия удалена.'); render(); }
  catch (error) { notify(error.message); }
}
function subjectFrom(remotePath) { const value = remotePath?.includes('\n') ? remotePath.split('\n').at(-1) : remotePath; const part = value?.split('/').filter(Boolean) || []; return part.length > 1 ? part[0] : 'Без предмета'; }
function formatSize(bytes) { if (!Number.isFinite(Number(bytes)) || Number(bytes) <= 0) return '—'; const units=['Б','КБ','МБ','ГБ']; let value=Number(bytes), index=0; while(value>=1024&&index<units.length-1){value/=1024;index++;} return `${value.toLocaleString('ru',{maximumFractionDigits:index?1:0})} ${units[index]}`; }
function formatDate(value, time=false) { try { return new Intl.DateTimeFormat('ru-RU',{dateStyle:'medium',...(time?{timeStyle:'short'}:{})}).format(new Date(value)); } catch { return '—'; } }
function escapeHtml(value) { return String(value ?? '').replace(/[&<>"']/g,(c)=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function escapeAttr(value) { return escapeHtml(value); }
function notify(message) { const region=document.querySelector('#toastRegion'); const node=document.createElement('div'); node.className='toast'; node.textContent=message; region.append(node); clearTimeout(toastTimer); toastTimer=setTimeout(()=>node.remove(),3800); }

initialize();
