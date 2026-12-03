import test from 'node:test';
import assert from 'node:assert/strict';
import { relativePath, resolveRemote, referencesFromHtml, referencesFromCss, rewriteOfflineRootRefs } from '../public/js/offlineBundle.js';

test('finds HTML and CSS assets in nested folders', () => {
  const html = '<link href="../styles/note.css"><img src="images/figure.png"><img srcset="images/a.png 1x, images/b.png 2x">';
  assert.deepEqual(referencesFromHtml(html), ['../styles/note.css', 'images/figure.png', 'images/a.png', 'images/b.png']);
  assert.equal(resolveRemote('/Biology/Cell/index.html', '../styles/note.css'), '/Biology/styles/note.css');
  assert.deepEqual(referencesFromCss('@import "base.css"; .x{background:url(../images/figure.png)}'), ['../images/figure.png', '"base.css"']);
});

test('rewrites bundled root references and keeps relative references intact', () => {
  const bundled = new Map([['/notes/lesson.css', true], ['/notes/images/a.png', true]]);
  const html = '<link href="/notes/lesson.css"><img src="/notes/images/a.png?x=1"><img src="images/local.png">';
  assert.equal(rewriteOfflineRootRefs(html, '/notes/biology/cell.html', bundled),
    '<link href="../lesson.css"><img src="../images/a.png?x=1"><img src="images/local.png">');
});

test('rejects paths outside the public folder', () => {
  assert.equal(resolveRemote('/a/note.html', '../../secret.css'), null);
  assert.equal(resolveRemote('/a/note.html', 'https://other.example/x.css'), null);
  assert.throws(() => relativePath('/a/../secret.css'));
});
