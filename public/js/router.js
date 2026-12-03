function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [view = 'catalog', query = ''] = raw.split('?');
  const params = new URLSearchParams(query);
  if (view.startsWith('read/')) return { view: 'read', noteId: decodeURIComponent(view.slice(5)) };
  if (view === 'settings') return { view: 'settings' };
  return { view: 'catalog', query: params.get('q') || '', subject: params.get('subject') || '', filter: params.get('filter') || 'all' };
}
const listeners = new Set();
window.addEventListener('hashchange', () => listeners.forEach((listener) => listener(parseHash())));
export const router = {
  current: parseHash,
  subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  go(view, params = {}) {
    const root = view === 'read' ? `read/${encodeURIComponent(params.id)}` : view;
    const query = new URLSearchParams(Object.entries(params).filter(([key, value]) => key !== 'id' && value !== '' && value != null)).toString();
    const hash = `#/${root}${query ? `?${query}` : ''}`;
    if (location.hash === hash) listeners.forEach((listener) => listener(parseHash())); else location.hash = hash;
  }
};
if (!location.hash) location.replace('#/catalog');
