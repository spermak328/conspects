export function relativePath(remotePath) {
  const parts = remotePath.split('/').filter(Boolean);
  if (!parts.length || parts.some((part) => part === '.' || part === '..' || part.includes('\\') || part.includes('\0'))) {
    throw new Error('Некорректный путь ресурса.');
  }
  return parts.join('/');
}

function dirname(path) { return path.slice(0, path.lastIndexOf('/') + 1); }
function external(value) { return /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(value.trim()); }
function cleanRef(value) { return value.trim().replace(/^['"]|['"]$/g, '').split(/[?#]/, 1)[0]; }

export function resolveRemote(from, reference) {
  const ref = cleanRef(reference);
  if (!ref || external(ref)) return null;
  let decoded;
  try { decoded = decodeURIComponent(ref); } catch { return null; }
  if (decoded.includes('\\') || decoded.includes('\0')) return null;
  const parts = (decoded.startsWith('/') ? decoded : `${dirname(from)}${decoded}`).split('/');
  const result = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') { if (!result.length) return null; result.pop(); }
    else result.push(part);
  }
  return result.length ? `/${result.join('/')}` : null;
}

export function referencesFromHtml(html) {
  const refs = [];
  for (const match of html.matchAll(/\b(?:src|href|poster|data-src)\s*=\s*(["'])(.*?)\1/gi)) refs.push(match[2]);
  for (const match of html.matchAll(/\bsrcset\s*=\s*(["'])(.*?)\1/gi)) refs.push(...match[2].split(',').map((part) => part.trim().split(/\s+/)[0]));
  for (const match of html.matchAll(/url\(\s*([^)]*?)\s*\)/gi)) refs.push(match[1]);
  return refs;
}

export function referencesFromCss(css) {
  return [...css.matchAll(/url\(\s*([^)]*?)\s*\)/gi)].map((match) => match[1])
    .concat([...css.matchAll(/@import\s+(?:url\()?\s*(["'][^"']+["'])/gi)].map((match) => match[1]));
}

function relativeBetween(from, to) {
  const left = from.split('/').filter(Boolean).slice(0, -1);
  const right = to.split('/').filter(Boolean);
  while (left.length && right.length && left[0] === right[0]) { left.shift(); right.shift(); }
  return [...left.map(() => '..'), ...right].join('/');
}

export function rewriteOfflineRootRefs(text, currentRemotePath, downloaded) {
  const toRelative = (value) => {
    const trimmed = value.trim();
    if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return value;
    const suffix = trimmed.match(/[?#].*$/)?.[0] || '';
    const candidate = resolveRemote(currentRemotePath, cleanRef(trimmed));
    return candidate && downloaded.has(candidate) ? `${relativeBetween(currentRemotePath, candidate)}${suffix}` : value;
  };
  let result = text.replace(/(\b(?:src|href|poster|data-src)\s*=\s*)(["'])(.*?)\2/gi,
    (_all, prefix, quote, value) => `${prefix}${quote}${toRelative(value)}${quote}`);
  result = result.replace(/(\bsrcset\s*=\s*)(["'])(.*?)\2/gi,
    (_all, prefix, quote, value) => `${prefix}${quote}${value.split(',').map((part) => {
      const match = part.trim().match(/^(\S+)(\s+.*)?$/);
      return match ? `${toRelative(match[1])}${match[2] || ''}` : part;
    }).join(', ')}${quote}`);
  result = result.replace(/(@import\s+)(["'])(\/[^"']+)\2/gi,
    (_all, prefix, quote, value) => `${prefix}${quote}${toRelative(value)}${quote}`);
  return result.replace(/url\(\s*(["']?)(\/[^)"']+)\1\s*\)/gi,
    (_all, quote, value) => `url(${quote}${toRelative(value)}${quote})`);
}
