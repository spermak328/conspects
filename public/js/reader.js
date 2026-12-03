import { store } from './state.js';

const iconButton = (label, text, action, className = 'icon-button') => `<button class="${className}" type="button" data-reader-action="${action}" aria-label="${label}" title="${label}">${text}</button>`;

export function mountReader({ mount, note, subject, onBack, onFavorite, isFavorite, onProgress, darkMode }) {
  const state = store.get();
  mount.innerHTML = `
    <section class="reader-screen" aria-label="Чтение конспекта">
      <header class="reader-toolbar">
        <button class="reader-back" type="button" data-reader-action="back">Назад</button>
        <div class="reader-head"><small>${escapeHtml(subject?.name || 'Конспект')}</small><strong>${escapeHtml(note.title)}</strong></div>
        <div class="reader-tool-actions">
          ${iconButton('Уменьшить текст', 'A−', 'smaller')}
          ${iconButton('Увеличить текст', 'A+', 'larger')}
          ${iconButton(isFavorite ? 'Убрать из избранного' : 'В избранное', isFavorite ? '♥' : '♡', 'favorite', 'favorite-button' + (isFavorite ? ' is-favorite' : ''))}
        </div>
      </header>
      <div class="reader-content"><iframe class="reader-frame" sandbox="allow-same-origin" title="${escapeHtml(note.title)}"></iframe></div>
      <div class="reader-status" role="status">Позиция чтения сохранена</div>
    </section>`;

  const screen = mount.querySelector('.reader-screen');
  const frame = mount.querySelector('.reader-frame');
  let fontSize = state.fontSize;
  let saveTimer;
  const applyPosition = () => {
    try {
      const doc = frame.contentDocument;
      if (!doc?.documentElement) return;
      if (!doc.querySelector('meta[name="viewport"]')) {
        const viewport = doc.createElement('meta');
        viewport.name = 'viewport'; viewport.content = 'width=device-width, initial-scale=1';
        doc.head?.append(viewport);
      }
      const mobileFix = doc.createElement('style');
      mobileFix.textContent = '@media(max-width:680px){img,svg,video{max-width:100%;height:auto}table{max-width:100%;display:block;overflow-x:auto}}';
      doc.head?.append(mobileFix);
      doc.documentElement.style.fontSize = `${fontSize}px`;
      doc.documentElement.classList.toggle('reader-dark', darkMode);
      const max = Math.max(0, doc.documentElement.scrollHeight - frame.clientHeight);
      frame.contentWindow.scrollTo(0, store.readingPosition(note.id) * max);
      doc.addEventListener('scroll', () => {
        const range = Math.max(1, doc.documentElement.scrollHeight - frame.clientHeight);
        onProgress(frame.contentWindow.scrollY / range);
        const status = mount.querySelector('.reader-status');
        status.classList.add('visible');
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => status.classList.remove('visible'), 900);
      }, { passive: true });
    } catch { /* The reader page is local and same-origin; retain the screen if an embed is blocked. */ }
  };
  frame.addEventListener('load', applyPosition);
  if (note.html != null) {
    const parsed = new DOMParser().parseFromString(note.html, 'text/html');
    parsed.querySelectorAll('base').forEach((base) => base.remove());
    const base = parsed.createElement('base');
    base.href = note.baseUrl;
    parsed.head.prepend(base);
    frame.srcdoc = `<!doctype html>${parsed.documentElement.outerHTML}`;
  } else frame.src = note.htmlPath;
  const handleClick = (event) => {
    const button = event.target.closest('[data-reader-action]');
    if (!button) return;
    switch (button.dataset.readerAction) {
      case 'back': onBack(); break;
      case 'favorite': onFavorite(); break;
      case 'smaller': fontSize = Math.max(15, fontSize - 1); store.setFontSize(fontSize); applyFontSize(); break;
      case 'larger': fontSize = Math.min(24, fontSize + 1); store.setFontSize(fontSize); applyFontSize(); break;
    }
  };
  mount.addEventListener('click', handleClick);
  function applyFontSize() { try { frame.contentDocument.documentElement.style.fontSize = `${fontSize}px`; } catch {} }
  return { close() { clearTimeout(saveTimer); mount.removeEventListener('click', handleClick); mount.replaceChildren(); }, setTheme(dark) { darkMode = dark; try { frame.contentDocument?.documentElement.classList.toggle('reader-dark', dark); } catch {} }, setFavorite(favorite) {
    const button = mount.querySelector('[data-reader-action="favorite"]');
    if (!button) return;
    button.textContent = favorite ? '♥' : '♡';
    button.classList.toggle('is-favorite', favorite);
    button.setAttribute('aria-label', favorite ? 'Убрать из избранного' : 'В избранное');
  } };
}

function escapeHtml(value) { return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]); }
