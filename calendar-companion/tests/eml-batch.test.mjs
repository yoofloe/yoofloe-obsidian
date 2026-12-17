import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const bundle = await build({
  absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
  entryPoints: ['src/eml-rename.ts'], external: ['obsidian'], platform: 'browser',
  bundle: true, write: false, format: 'cjs', target: 'es2022',
});

function fixture() {
  const entries = new Map(), reads = [], moves = [], writes = [], failWrites = new Set();
  const resolvedLinks = {}, unresolvedLinks = {};
  class TFolder {
    constructor(path) {
      this.path = path;
      this.name = path.split('/').at(-1);
      this.children = [];
      this.parent = path === '/' ? null : folder(path.slice(0, path.lastIndexOf('/') + 1).replace(/\/$/, '') || '/');
      this.parent?.children.push(this);
      entries.set(path, this);
    }
    isRoot() { return this.path === '/'; }
  }
  function folder(path) { return entries.get(path) ?? new TFolder(path); }
  class TFile {
    constructor(parent, name, text = '') {
      this.parent = parent;
      this.name = name;
      this.path = (parent.isRoot() ? '' : parent.path + '/') + name;
      this.basename = name.slice(0, name.lastIndexOf('.'));
      this.extension = name.split('.').at(-1);
      this.text = text;
      this.stat = { size: Buffer.byteLength(text), mtime: 1, ctime: 1 };
      parent.children.push(this);
      entries.set(this.path, this);
      if (this.extension === 'md') index(this);
    }
  }
  function index(file) {
    const cache = file.cache = { links: [], embeds: [] };
    const resolved = resolvedLinks[file.path] = {};
    const missing = unresolvedLinks[file.path] = {};
    for (const [original, embed, link] of file.text.matchAll(/(!?)\[\[([^\]]+)\]\]/g)) {
      cache[embed ? 'embeds' : 'links'].push({ original, link });
      const target = entries.has(link) ? resolved : missing;
      target[link] = (target[link] ?? 0) + 1;
    }
  }
  const root = folder('/'), inbox = folder('Inbox');
  let serial = 0;
  function email(title, parent = inbox, incomplete = false) {
    const hash = (++serial).toString(16).padStart(24, '0');
    const from = parent.path + '/Email files/' + hash;
    const dir = folder(from);
    const photo = new TFile(dir, '001-visual.png');
    if (!incomplete) new TFile(dir, '002-sheet.xlsb');
    const text = '# ' + title + '\n\n## Message\n\n![[' + photo.path + ']]\nRepeated ![[' + photo.path + ']]\n' +
      '\n## Attachments\n\n[[' + from + '/002-sheet.xlsb]]\n';
    const note = new TFile(parent, 'Mail ' + serial + '.md', text);
    return { from, dir, note, text, photo };
  }
  const read = async file => { reads.push(file.path); return file.text; };
  const vault = {
    configDir: '.obsidian', getRoot: () => root,
    getAllFolders: (includeRoot = false) => [...entries.values()].filter(item => item instanceof TFolder && (includeRoot || item !== root)),
    getMarkdownFiles: () => [...entries.values()].filter(item => item.extension === 'md'),
    getFileByPath: path => entries.get(path) instanceof TFile ? entries.get(path) : null,
    getFolderByPath: path => entries.get(path) instanceof TFolder ? entries.get(path) : null,
    getAbstractFileByPath: path => entries.get(path) ?? null,
    adapter: { exists: async path => entries.has(path) }, read, cachedRead: read,
    async rename(dir, to) {
      assert(dir instanceof TFolder && !entries.has(to));
      assert.equal(dir.parent.path, to.slice(0, to.lastIndexOf('/')));
      moves.push([dir.path, to]);
      entries.delete(dir.path);
      dir.path = to;
      dir.name = to.split('/').at(-1);
      entries.set(to, dir);
      for (const child of dir.children) {
        entries.delete(child.path);
        child.path = to + '/' + child.name;
        entries.set(child.path, child);
      }
    },
    async process(file, change) {
      assert.equal(file.extension, 'md');
      if (failWrites.has(file.path)) throw Error('Simulated storage error');
      file.text = change(file.text);
      file.stat.mtime++;
      writes.push(file.path);
      index(file);
      return file.text;
    },
  };
  const listeners = new Map();
  const app = {
    vault, workspace: { getLeavesOfType: () => [] },
    metadataCache: { getFileCache: file => file.cache, resolvedLinks, unresolvedLinks,
      getFirstLinkpathDest: link => entries.get(link),
      on(name, fn) { listeners.set(name, fn); return name; },
      offref(name) { listeners.delete(name); },
    },
  };
  const context = {
    module: { exports: {} }, exports: {}, TextEncoder, TextDecoder, crypto, setTimeout, clearTimeout,
    window: { setTimeout, clearTimeout },
    require: name => { assert.equal(name, 'obsidian'); return { TFile, TFolder, MarkdownView: class {} }; },
  };
  vm.runInNewContext(bundle.outputFiles[0].text, context);
  const plan = (scope, live = () => true) => context.module.exports.planEmailBatch(app, live, scope);
  const single = note => context.module.exports.planEmailRename(app, note, () => true);
  return { app, entries, reads, moves, writes, failWrites, plan, single, email, folder, TFile, inbox, root, listeners };
}

test('batch preview reads only legacy email candidates and reserves duplicate subjects before any write', async () => {
  const f = fixture();
  const a = f.email('RE: Łódź'), b = f.email('RE: Łódź');
  const unrelated = new f.TFile(f.inbox, 'Journal.md', '## Message\nMy own note');
  const newer = new f.TFile(f.inbox, 'New.md', '![[Inbox/Email files/Invoice/001-photo.png]]');
  const { items, skipped } = await f.plan();
  assert.equal(items.length, 2);
  assert.equal(skipped.length, 0);
  assert.deepEqual(new Set(items.map(item => item.to)), new Set(['Inbox/Email files/RE_ Łódź', 'Inbox/Email files/RE_ Łódź (2)']));
  assert(!f.reads.includes(unrelated.path) && !f.reads.includes(newer.path));
  assert.equal(f.moves.length + f.writes.length, 0);
  assert.equal(a.note.text, a.text);
  assert.equal(b.note.text, b.text);
  for (const item of items) {
    const source = item.path === a.note.path ? a : b;
    assert.equal(item.from, source.from);
    assert.equal(item.count, 2);
    assert.equal(await item.apply(), 'ok');
    assert.equal(source.note.text, source.text.replaceAll(source.from, item.to));
    assert.equal(f.entries.get(item.to + '/001-visual.png'), source.photo);
  }
  assert.equal(f.moves.length, 2);
  assert.equal(f.writes.length, 2);
  assert.equal((await f.plan()).items.length, 0);
});

test('folder-scoped preview skips shared and incomplete folders and leaves unrelated folders alone', async () => {
  const f = fixture();
  const mail = f.email('Ready'), shared = f.email('Shared'), missing = f.email('Pending', f.inbox, true);
  const other = f.email('Elsewhere', f.folder('Outside'));
  const orphan = f.folder('Inbox/Email files/ffffffffffffffffffffffff');
  new f.TFile(orphan, '001-missing.png');
  new f.TFile(f.root, 'External.md', '![[' + shared.photo.path + ']]');
  const { items, skipped } = await f.plan(f.inbox);
  assert.deepEqual(Array.from(items, item => item.path), [mail.note.path]);
  const excluded = new Set(skipped.filter(item => item.reason.trim()).map(item => item.path));
  for (const row of [shared, missing]) assert(excluded.has(row.note.path) || excluded.has(row.from));
  assert(excluded.has(orphan.path));
  assert(!f.reads.includes(other.note.path));
  assert.equal(f.moves.length + f.writes.length, 0);
});

test('an edit, a new link, a late conflict or closing the workspace invalidates a reviewed rename', async () => {
  for (const event of ['edit', 'share', 'conflict', 'close']) {
    let active = true;
    const f = fixture(), mail = f.email('Receipt');
    const { items: [item] } = await f.plan(undefined, () => active);
    if (event === 'edit') mail.note.text += 'New text';
    if (event === 'share') new f.TFile(f.root, 'Elsewhere.md', '![[' + mail.photo.path + ']]');
    if (event === 'conflict') f.folder(item.to);
    if (event === 'close') active = false;
    const expected = mail.note.text;
    assert.equal(await item.apply(), 'stale', event);
    assert.equal(mail.note.text, expected);
    assert.equal(f.moves.length + f.writes.length, 0);
  }
});

test('a failed link write rolls back its own folder and the next approved rename still works', async () => {
  const f = fixture();
  const first = f.email('Broken'), next = f.email('Ready');
  const { items } = await f.plan();
  const broken = items.find(row => row.path === first.note.path);
  const good = items.find(row => row.path === next.note.path);
  f.failWrites.add(first.note.path);
  assert.equal(await broken.apply(), 'stale');
  assert.equal(first.note.text, first.text);
  assert.equal(first.dir.path, first.from);
  assert.equal(f.entries.get(first.photo.path), first.photo);
  assert.equal(await good.apply(), 'ok');
  assert.equal(next.note.text, next.text.replaceAll(next.from, good.to));
  assert.deepEqual(f.writes, [next.note.path]);
});

test('unloading mid-rename restores only the known folder and never starts another rename', async () => {
  for (const change of ['unload', 'replacement vault', 'original occupied', 'note edited']) {
    let active = true;
    const f = fixture(), mail = f.email('A');
    f.email('B');
    const { items } = await f.plan(undefined, () => active);
    const move = f.app.vault.rename;
    f.app.vault.rename = async (dir, to) => {
      await move(dir, to);
      if (!active) return;
      active = false;
      if (change === 'replacement vault') f.app.vault = {};
      if (change === 'original occupied') f.folder(mail.from);
      if (change === 'note edited') mail.note.text += 'unsynced';
    };
    const safe = change === 'unload';
    assert.equal(await items[0].apply(), safe ? 'stale' : 'review');
    assert.equal(mail.dir.path, safe ? mail.from : items[0].to);
    assert.equal(await items[1].apply(), 'stale');
    assert.equal(f.moves.length, safe ? 2 : 1);
    assert.equal(f.writes.length, 0);
  }
});

test('the batch index rechecks sharing at approval and observes new references until stopped', async () => {
  const f = fixture();
  const early = f.email('A'), during = f.email('B'), later = f.email('C'), ok = f.email('D');
  const plan = await f.plan();
  new f.TFile(f.root, 'Before.md', '![[' + early.photo.path + ']]');
  const stop = plan.watchLinks();
  try {
    const changed = new f.TFile(f.root, 'Changed.md', '![[' + during.photo.path + ']]');
    f.listeners.get('changed')(changed, changed.text, changed.cache);
    const added = new f.TFile(f.root, 'Added.md', '![[' + later.photo.path + ']]');
    f.listeners.get('resolve')(added);
    for (const item of plan.items) assert.equal(await item.apply(), item.path === ok.note.path ? 'ok' : 'stale');
    assert.deepEqual(f.writes, [ok.note.path]);
  } finally { stop(); }
  assert.equal(f.listeners.size, 0);
});

test('a shared link added before, during or after the note write rolls the move back', async () => {
  for (const phase of ['rename', 'process', 'after write']) {
    const f = fixture(), source = f.email('In transit');
    const plan = await f.plan(), stop = plan.watchLinks();
    const operation = phase === 'after write' ? 'process' : phase;
    const prior = f.app.vault[operation];
    let injected = false;
    const share = () => {
      if (injected) return;
      injected = true;
      const link = source.from + '/001-visual.png';
      const changed = new f.TFile(f.root, 'Changed.md', '![[' + link + ']]');
      f.listeners.get('changed')(changed, changed.text, changed.cache);
    };
    f.app.vault[operation] = async (...args) => {
      if (phase === 'process') share();
      const result = await prior(...args);
      if (phase !== 'process') share();
      return result;
    };
    try {
      assert.equal(await plan.items[0].apply(), 'stale');
      assert(injected);
      assert.equal(source.dir.path, source.from);
      assert.equal(source.note.text, source.text);
      assert.equal(f.moves.length, 2);
      assert.equal(f.writes.length, phase === 'after write' ? 2 : 0);
    } finally { stop(); }
  }
});

test('a conflicting edit after the write is preserved and marked for review', async () => {
  const f = fixture(), mail = f.email('Reviewed');
  const plan = await f.plan(), stop = plan.watchLinks();
  const prior = f.app.vault.process;
  f.app.vault.process = async (...args) => {
    const saved = await prior(...args);
    mail.note.text += 'concurrent edit';
    const changed = new f.TFile(f.root, 'Changed.md', '![[' + mail.from + '/001-visual.png]]');
    f.listeners.get('changed')(changed, changed.text, changed.cache);
    return saved;
  };
  try {
    assert.equal(await plan.items[0].apply(), 'review');
    assert(mail.note.text.endsWith('concurrent edit'));
    assert.equal(f.writes.length, 1);
    assert.equal(mail.dir.path, plan.items[0].to);
  } finally { stop(); }
});

test('a single rename protects new unresolved links to the old path during the write', async () => {
  const f = fixture(), mail = f.email('Original');
  const item = await f.single(mail.note);
  const prior = f.app.vault.process;
  f.app.vault.process = async (...args) => {
    const saved = await prior(...args);
    const other = new f.TFile(f.root, 'Linked.md', '![[' + mail.from + '/001-visual.png]]');
    f.listeners.get('changed')(other, other.text, other.cache);
    return saved;
  };
  assert.equal(await item.apply(), 'stale');
  assert.equal(mail.dir.path, mail.from);
  assert.equal(mail.note.text, mail.text);
  assert.equal(f.listeners.size, 0);
});

test('do not undo a destination that acquired a new reference before the index caught up', async () => {
  for (const batch of [false, true]) {
    const f = fixture(), mail = f.email('Confirmed');
    const plan = batch ? await f.plan() : null;
    const item = plan ? plan.items[0] : await f.single(mail.note);
    const stop = plan?.watchLinks();
    const prior = f.app.vault.process;
    f.app.vault.process = async (...args) => {
      const saved = await prior(...args);
      for (const dir of [item.from, item.to]) {
        f.listeners.get('changed')({ path: 'New link.md' }, '', { embeds: [{ link: dir + '/001-visual.png' }] });
      }
      return saved;
    };
    try {
      assert.equal(await item.apply(), 'review');
      assert.equal(mail.dir.path, item.to);
      assert.equal(mail.note.text, mail.text.replaceAll(item.from, item.to));
      assert.equal(f.moves.length, 1);
      assert.equal(f.writes.length, 1);
    } finally { stop?.(); }
  }
});
