'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const clientSource = fs.readFileSync(require.resolve('./github.js'), 'utf8');
const gallerySource = fs.readFileSync(require.resolve('./gallery.js'), 'utf8');

function client(responses) {
  const calls = [];
  const scope = vm.createContext({
    AbortController, DOMException, Blob, Uint8Array, atob, btoa, setTimeout, clearTimeout,
    fetch: async (url, options) => {
      calls.push({ url, options });
      const key = new URL(url).pathname.replace('/repos/owner/repo', '') + new URL(url).search;
      if (!(key in responses)) throw Error(`Unexpected API call: ${key}`);
      return { ok: true, json: async () => responses[key] };
    },
  });
  vm.runInContext(clientSource, scope);
  return { api: scope.InkTraceGitHub, calls };
}

function blob(path, sha = path) {
  return { type: 'blob', mode: '100644', path, sha };
}

class Element {
  constructor(tag = 'div') {
    this.tag = tag;
    this.children = [];
    this.attributes = {};
    this.value = '';
    this.hidden = false;
    this.classList = { toggle: (name, enabled) => { this.attributes[name] = enabled; } };
    this.listeners = {};
  }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(event, callback) { this.listeners[event] = callback; }
  showModal() { this.open = true; }
  close() { this.open = false; this.listeners.close?.(); }
}

const flush = async () => {
  for (let index = 0; index < 20; index++) await Promise.resolve();
};

async function main() {
  const entries = Array.from({ length: 1005 }, (_, index) => blob(`千字文/工整/天-${index + 1}.svg`));
  entries.push(blob('千字文/潦草/天.svg'), blob('符號/潦草/U+3F.svg'));
  entries.push(blob('千字文/工整/notes.txt'), blob('千字文/其他/天.svg'));
  entries.push({ ...blob('千字文/工整/link.svg'), mode: '120000' });
  const publicClient = client({
    '': { private: false, archived: true, permissions: { push: false } },
    '/git/trees/main': { tree: [{ type: 'tree', path: 'font_dataset', sha: 'dataset' }] },
    '/git/trees/dataset?recursive=1': { tree: entries, truncated: false },
  });
  const config = publicClient.api.configureRead('owner', 'repo');
  const result = await publicClient.api.listHandwriting(config);
  const thousand = result.papers.find(paper => paper.title === '千字文');
  assert.equal(thousand.regular.length, 1005, 'lists more than 1000 files');
  assert.equal(thousand.rough.length, 1);
  assert.equal(result.papers.length, 2);
  assert.equal(thousand.regular[1].name, '天-2.svg', 'uses numeric filename ordering');
  assert.equal(publicClient.calls[0].options.headers.Authorization, undefined);
  assert.equal(thousand.regular[0].path, 'font_dataset/千字文/工整/天-1.svg');

  const fallback = client({
    '': { private: true },
    '/git/trees/main': { tree: [{ type: 'tree', path: 'font_dataset', sha: 'dataset' }] },
    '/git/trees/dataset?recursive=1': { tree: [], truncated: true },
    '/git/trees/dataset': { tree: [{ type: 'tree', path: '千字文', sha: 'paper' }] },
    '/git/trees/paper': { tree: [{ type: 'tree', path: '工整', sha: 'regular' }] },
    '/git/trees/regular': { tree: [blob('天.svg', 'file')] },
    '/git/blobs/file': { encoding: 'base64', content: btoa('<svg xmlns="http://www.w3.org/2000/svg"/>') },
  });
  const privateConfig = fallback.api.configureRead('owner', 'repo', 'test_token_123456');
  const privateResult = await fallback.api.listHandwriting(privateConfig);
  assert.equal(privateResult.private, true);
  assert.equal(privateResult.papers[0].regular[0].path, 'font_dataset/千字文/工整/天.svg');
  const image = await fallback.api.readSvg(privateConfig, 'file');
  assert.match(await image.text(), /^<svg/);
  assert.equal(image.type, 'image/svg+xml');
  assert.ok(fallback.calls.every(call => call.options.headers.Authorization === 'Bearer test_token_123456'));
  assert.throws(() => fallback.api.configureRead('../bad', 'repo'));
  assert.throws(() => fallback.api.configure('owner', 'repo', ''));

  const emptyClient = client({ '': { private: false }, '/git/trees/main': { tree: [] } });
  assert.equal((await emptyClient.api.listHandwriting(config)).papers.length, 0);
  const truncated = client({ '': { private: false }, '/git/trees/main': { tree: [], truncated: true } });
  await assert.rejects(() => truncated.api.listHandwriting(config), /完整目錄/);

  const elements = new Map();
  const document = {
    documentElement: { dataset: {} },
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new Element());
      return elements.get(id);
    },
    createElement: tag => new Element(tag),
  };
  const publicScope = vm.createContext({
    document, URLSearchParams, URL, AbortController, setTimeout, clearTimeout,
    localStorage: { getItem: key => key === 'inktrace-github' ? JSON.stringify({ owner: 'owner', repo: 'repo' }) : null },
    window: { location: { search: '?mode=developer' }, addEventListener() {}, InkTraceBuiltInPapers: [] },
    InkTraceGitHub: { ...publicClient.api, listHandwriting: async () => result },
  });
  vm.runInContext(fs.readFileSync(require.resolve('./core.js'), 'utf8'), publicScope);
  vm.runInContext(fs.readFileSync(require.resolve('./gallery-model.js'), 'utf8'), publicScope);
  vm.runInContext(gallerySource, publicScope);
  await flush();
  assert.equal(elements.get('gallery-home').href, 'index.html?mode=developer');
  assert.equal(elements.get('gallery-chapters').children.length, 2);
  const columns = elements.get('gallery-columns');
  const regularColumn = columns.children[0];
  assert.equal(regularColumn.children[1].children.length, 48);
  regularColumn.children[2].onclick();
  assert.equal(regularColumn.children[1].children.length, 96, 'loads the next page without rebuilding earlier cards');
  const cardLink = regularColumn.children[1].children[0].children[0];
  assert.match(cardLink.href, /\/blob\/main\/font_dataset\//);
  assert.match(cardLink.children[0].src, /^https:\/\/raw.githubusercontent.com\//);
  assert.ok(!cardLink.children[0].src.includes('test_token'));

  const templates = [
    { title: '重複字', text: '天 地 天 ? 𠀀' },
    { title: '完全未寫', text: '甲乙' },
  ];
  const remote = [{
    title: '重複字',
    regular: [
      { name: '天.svg', path: 'font_dataset/重複字/工整/天.svg', sha: 'one' },
      { name: '天-2.svg', path: 'font_dataset/重複字/工整/天-2.svg', sha: 'two' },
      { name: '額外.svg', path: 'font_dataset/重複字/工整/額外.svg', sha: 'extra' },
    ],
    rough: [{ name: 'U+3F.svg', path: 'font_dataset/重複字/潦草/U+3F.svg', sha: 'punctuation' }],
  }, { title: '自訂稿紙', regular: [], rough: [{ name: '字.svg', path: 'font_dataset/自訂稿紙/潦草/字.svg', sha: 'custom' }] }];
  const reconciled = publicScope.InkTraceGallery.reconcile(remote, templates);
  assert.equal(reconciled.length, 3, 'includes default papers with zero uploads');
  assert.deepEqual(Array.from(reconciled[0].regular.slice(0, 5), file => file.name), ['天.svg', '地.svg', '天-2.svg', 'U+3F.svg', '𠀀.svg']);
  assert.equal(reconciled[0].regular[1].missing, true);
  assert.equal(reconciled[0].regular[2].missing, false, 'repeated characters match separate files');
  assert.equal(reconciled[0].rough[3].missing, false, 'escaped punctuation matches upload filename rules');
  assert.equal(reconciled[0].regular[5].extra, true, 'preserves uploads outside the template');
  assert.ok(reconciled[1].regular.every(file => file.missing));
  assert.equal(reconciled[2].known, false);
  assert.equal(reconciled[2].rough.length, 1, 'custom papers keep their existing view');

  publicScope.window.InkTraceBuiltInPapers = templates;
  publicScope.InkTraceGitHub.listHandwriting = async () => ({ papers: remote, private: false });
  vm.runInContext(gallerySource, publicScope);
  await flush();
  const chapterButtons = elements.get('gallery-chapters').children;
  assert.equal(chapterButtons.length, 3);
  assert.equal(chapterButtons[2].attributes['gallery-unmatched'], true);
  const expectedCards = columns.children[0].children[1].children;
  assert.equal(expectedCards.length, 6);
  assert.equal(expectedCards[1].children[0].textContent, '地');
  assert.equal(expectedCards[1].children.length, 2);
  assert.equal(expectedCards[1].children[1].textContent, '未上傳');
  assert.equal(expectedCards[0].children[0].children.length, 1, 'uploaded cards display only their SVG');
  assert.equal(elements.get('gallery-status').hidden, true, 'hides summary after loading');
  assert.equal(chapterButtons[2].children.length, 1, 'custom chapter shows only its title');
  assert.equal(columns.children[0].children[0].children[0].textContent, '已上傳 2 · 缺 3');
  chapterButtons[2].onclick();
  assert.equal(columns.children[1].children[1].children.length, 1);

  publicScope.window.InkTraceBuiltInPapers = [{ title: '長稿紙', text: '天'.repeat(120) }];
  publicScope.InkTraceGitHub.listHandwriting = async () => ({ papers: [], private: false });
  vm.runInContext(gallerySource, publicScope);
  await flush();
  assert.equal(columns.children[0].children[1].children.length, 120, 'shows every expected slot without pagination');
  assert.equal(columns.children[1].children[1].children.length, 120);
  assert.equal(columns.children[0].children[2].hidden, true);

  const builtInScope = vm.createContext({ window: {} });
  vm.runInContext(fs.readFileSync(require.resolve('./papers/built-in.js'), 'utf8'), builtInScope);
  const realPapers = publicScope.InkTraceGallery.reconcile([], builtInScope.window.InkTraceBuiltInPapers);
  assert.ok(realPapers.length >= 5);
  for (const [index, paper] of realPapers.entries()) {
    const expectedCount = publicScope.InkTrace.characters(builtInScope.window.InkTraceBuiltInPapers[index].text).length;
    assert.equal(paper.regular.length, expectedCount);
    assert.ok(paper.regular.every(file => file.missing));
    assert.equal(new Set(paper.regular.map(file => file.name)).size, expectedCount);
  }

  console.log('PASS: repository reads, pagination, default-paper slots, duplicates, punctuation, missing uploads, extra files and custom-paper fallback.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
