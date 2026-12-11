import test from 'node:test';
import assert from 'node:assert/strict';
import { VaultAgent, validateJournal } from '../dist/vault-agent.js';

function fixture(initial = { 'Notes/Plan.md': '# Plan\nOriginal', 'Notes/Other.md': '# Other\nRelevant study', 'Private/Key.md': 'sk-proj-' + 'A'.repeat(40) }) {
  const files = new Map(Object.entries(initial).map(([path, text]) => [path, { identity: {}, path, title: path.split('/').at(-1).slice(0, -3), size: text.length, text }]));
  const backups = new Map(), records = [], trace = [];
  const host = {
    files: () => [...files.values()], read: async f => files.get(f.path)?.identity === f.identity ? files.get(f.path).text : null,
    replace: async (f, expected, text) => { assert.equal(files.get(f.path).text, expected); trace.push('write'); files.get(f.path).text = text; },
    create: async (path, text) => { if (files.has(path)) throw Error('Exists'); const f = { identity: {}, path, title: path.slice(0, -3), size: text.length, text }; files.set(path, f); return f; },
    rename: async (f, path) => { if (files.has(path)) throw Error('Exists'); const item = files.get(f.path); files.delete(f.path); item.path = path; f.path = path; files.set(path, item); },
    folder: async () => true, renderProperties: (expected, values) => '---\n' + JSON.stringify(values) + '\n---\n' + expected,
    affected: () => [], trash: async f => { files.delete(f.path); },
    backup: async (path, text) => { trace.push('backup'); const p = `Yoofloe AI/Backups/${crypto.randomUUID()}.md`; backups.set(p, text); return p; },
    readBackup: async p => backups.get(p), persist: async j => { records.push(structuredClone(j)); trace.push('journal'); },
  };
  const policy = { sourcePath: 'Notes/Plan.md', folder: 'Notes', readScope: 'folder', writeScope: 'folder', mode: 'organize', configDir: '.obsidian', excluded: [] };
  const agent = new VaultAgent(host, policy, () => true);
  return { agent, host, files, backups, records, trace, policy };
}
test('a change to the second note during review blocks the entire approved batch', async () => {
  const f = fixture();
  const names = ['Notes/Plan.md', 'Notes/Other.md'];
  let confirm, show;
  const pending = new Promise(resolve => { show = resolve; });
  const work = new VaultAgent(f.host, f.policy, () => true, changes => {
    show(changes);
    return new Promise(resolve => { confirm = resolve; });
  });
  const list = await work.execute('search_notes', { query: 'Plan Other', limit: 10, offset: 0 });
  const read = await work.execute('read_notes', { notes: list.notes.map(note => ({ reference: note.reference, from_line: 1, through_line: 0 })) });
  const writing = work.execute('apply_changes', { changes: read.notes.map(note => ({ reference: note.reference, version: note.version, action: 'append', markdown: 'Review addition' })) });
  const changes = await pending;
  assert.deepEqual(changes.map(change => change.path).sort(), names.sort());
  assert(changes.every(change => change.kind === 'append' && change.after.includes('Review addition')));
  assert.equal(f.trace.length, 0);
  f.files.get('Notes/Other.md').text = 'Newer external edit';
  confirm('approve');
  await assert.rejects(writing, /out of date/);
  assert.equal(f.files.get('Notes/Plan.md').text, '# Plan\nOriginal');
  assert.equal(f.files.get('Notes/Other.md').text, 'Newer external edit');
  assert.equal(f.trace.length, 0);
});

test('property changes, moves, folders and generated assets wait before any write', async () => {
  const f = fixture(), approvals = [];
  const data = { id: crypto.randomUUID(), name: 'Image.png', mime: 'image/png', extension: 'png', bytes: 20, sha256: 'a'.repeat(64) };
  let assetHash = null;
  f.host.assetHash = async () => assetHash;
  f.host.createAsset = async () => { assetHash = data.sha256; };
  const a = new VaultAgent(f.host, f.policy, () => true, async proposals => { approvals.push(proposals[0]); return 'approve'; });
  const initial = await a.initialContext();
  await a.execute('update_properties', { reference: 'N1', version: initial.version, properties: [{ key: 'status', value: '"reviewed"' }] });
  const path = 'Notes/Plan.md';
  assert.equal(approvals[0].before, '# Plan\nOriginal');
  assert.equal(approvals[0].after, f.files.get(path).text);
  const updated = await a.execute('read_notes', { notes: [{ reference: 'N1', from_line: 1, through_line: 0 }] });
  await a.execute('rename_note', { reference: 'N1', version: updated.notes[0].version, path: 'Notes/Renamed.md' });
  assert.deepEqual(approvals[1], { kind: 'rename', path, target: 'Notes/Renamed.md' });
  await a.execute('create_folder', { path: 'Notes/New' });
  assert.deepEqual(approvals[2], { kind: 'folder', path: 'Notes/New' });
  a.research([], [data]);
  await a.execute('save_generated_file', { reference: data.id, path: 'Notes/New/Image.png' });
  assert.deepEqual(approvals[3], { kind: 'asset', path: 'Notes/New/Image.png', name: data.name, bytes: data.bytes });
  await a.execute('propose_trash', { references: ['N1'] });
  assert(f.files.has('Notes/Renamed.md'));
  assert.equal(a.pendingTrash[0].path, 'Notes/Renamed.md');
  await a.confirmTrash();
  assert(!f.files.has('Notes/Renamed.md'));
  assert.equal(approvals.length, 4);
});

test('a backlink outside the permitted scope invalidates a pending rename', async () => {
  const f = fixture(), plans = [];
  let release, pending;
  const ready = new Promise(resolve => { pending = resolve; });
  const agent = new VaultAgent(f.host, f.policy, () => true, changes => {
    plans.push(...changes); pending(); return new Promise(resolve => { release = resolve; });
  });
  const note = await agent.initialContext();
  const move = agent.execute('rename_note', { reference: 'N1', version: note.version, path: 'Notes/New.md' });
  await ready;
  assert.equal(plans[0].target, 'Notes/New.md');
  f.host.affected = () => ['Outside/Linked.md'];
  release('approve');
  await assert.rejects(move, /out of date/);
  assert(f.files.has('Notes/Plan.md'));
  assert(!f.files.has('Notes/New.md'));
  assert.equal(f.records.length, 0);
});

test('rename rechecks backlink scope after the final host read', async () => {
  const f = fixture();
  f.host.rename = async (_file, _path, before, verifyBeforeMove) => {
    assert.equal(before, f.files.get('Notes/Plan.md').text);
    f.host.affected = () => ['Outside/Link.md'];
    verifyBeforeMove();
    assert.fail('Rename should not start');
  };
  const agent = new VaultAgent(f.host, f.policy, () => true, async () => 'approve');
  const source = await agent.initialContext();
  await assert.rejects(agent.execute('rename_note', { reference: 'N1', version: source.version, path: 'Notes/Renamed.md' }), /out of date/);
  assert(f.files.has('Notes/Plan.md'));
  assert.deepEqual(f.records.map(record => record.operations.length), [1, 0]);
});

test('parents shown with a new folder are journaled before each directory is created', async () => {
  const f = fixture(), completed = [], reviewed = [];
  f.host.missingFolders = () => ['Notes/One', 'Notes/One/Two'];
  f.host.folder = async path => {
    assert.equal(f.records.at(-1).operations.at(-1).path, path);
    assert.equal(f.records.at(-1).operations.at(-1).status, 'pending');
    completed.push(path);
    return true;
  };
  const agent = new VaultAgent(f.host, f.policy, () => true, async changes => {
    assert.equal(f.records.length, 0);
    reviewed.push(...changes.map(change => change.path));
    return 'approve';
  });
  await agent.execute('create_folder', { path: 'Notes/One/Two' });
  assert.deepEqual(completed, reviewed);
  assert.deepEqual(agent.operations.map(op => [op.path, op.status]), reviewed.map(path => [path, 'done']));
});

test('web source lists do not break an inline selection and remain attached to whole-note writes',async()=>{
 const f=fixture({'Notes/Plan.md':'Left old right'});f.policy.readScope='current';f.policy.writeScope='current';f.policy.selection={from:5,to:8};
 const a=new VaultAgent(f.host,f.policy,()=>true),source=await a.initialContext();a.research([{url:'https://example.org/source',title:'Source'}],[]);
 await a.execute('apply_changes',{changes:[{reference:'N1',version:source.version,action:'replace_selection',markdown:'new'}]});assert.equal(f.files.get('Notes/Plan.md').text,'Left new right');
 const whole=fixture({'Notes/Plan.md':'Old text\nSources:\nhttps://example.org/source'});const b=await whole.agent.initialContext();whole.agent.research([{url:'https://example.org/source',title:'Source'}],[]);await whole.agent.execute('apply_changes',{changes:[{reference:'N1',version:b.version,action:'replace',markdown:'New researched text'}]});assert(whole.files.get('Notes/Plan.md').text.includes('https://example.org/source'));
});
test('rewriting a note preserves its existing safe local images but cannot introduce arbitrary embeds',async()=>{
 const f=fixture({'Notes/Plan.md':'# Original\n![[Notes/diagram.png]]'});f.policy.writeScope='current';f.policy.readScope='current';f.policy.folder='Other output';const source=await f.agent.initialContext();
 await f.agent.execute('apply_changes',{changes:[{reference:'N1',version:source.version,action:'replace',markdown:'# Revised\n![[Notes/diagram.png]]\n![[Notes/unreviewed.png]]'}]});
 const text=f.files.get('Notes/Plan.md').text;assert(text.includes('\n![[Notes/diagram.png]]'));assert(text.includes('\\![[Notes/unreviewed.png]]'));
});
test('Write and edit renames the document file/title in place without changing body text or broadening folder scope',async()=>{
 const f=fixture();f.policy.mode='edit';f.policy.readScope='current';f.policy.writeScope='current';f.policy.folder='Other output';
 const a=new VaultAgent(f.host,f.policy,()=>true),before=await a.initialContext();
 const result=await a.execute('rename_note',{reference:'N1',version:before.version,path:'Notes/A clear title.md'});
 assert.equal(result.status,'renamed');assert(!f.files.has('Notes/Plan.md'));assert.equal(f.files.get('Notes/A clear title.md').text,'# Plan\nOriginal');assert.equal(f.policy.sourcePath,'Notes/A clear title.md');assert.equal(a.journal.operations[0].kind,'rename');
 await a.undo();assert(f.files.has('Notes/Plan.md'));assert.equal(f.policy.sourcePath,'Notes/Plan.md');
 const g=fixture();g.policy.mode='edit';const b=new VaultAgent(g.host,g.policy,()=>true),source=await b.initialContext();await assert.rejects(b.execute('rename_note',{reference:'N1',version:source.version,path:'Notes/Sub/Title.md'}),/organizing mode|change scope/);assert(g.files.has('Notes/Plan.md'));
});
test('Recovery backlinks do not block an allowed rename, while links from other live notes keep their protection', async () => {
  const f = fixture();
  const backup = await f.host.create(`Yoofloe AI/Backups/${crypto.randomUUID()}.md`, '[[Notes/Plan]]');
  const peer = await f.host.create('Notes/Peer.md', '[[Notes/Plan]]');
  const other = await f.host.create('Outside/Peer.md', '[[Notes/Plan]]');
  const before = await f.agent.initialContext();
  const rename = () => f.agent.execute('rename_note', { reference: 'N1', version: before.version, path: 'Notes/Renamed.md' });

  f.host.affected = () => [backup.path, peer.path, other.path];
  await assert.rejects(rename(), /linked note is outside the allowed edit scope/i);
  assert(f.files.has('Notes/Plan.md'));

  f.host.affected = () => [backup.path, peer.path];
  const result = await rename();
  assert.deepEqual(result.links_to_review, [peer.path]);
  assert.equal(f.files.get('Notes/Renamed.md').text, '# Plan\nOriginal');
  assert.equal(backup.text, '[[Notes/Plan]]');
  assert.equal(peer.text, '[[Notes/Plan]]');
  assert.equal(other.text, '[[Notes/Plan]]');
});
test('more than two hundred mutations split into independently valid recoverable journals',async()=>{
 const f=fixture(),saved=new Map();f.host.persist=async journal=>{validateJournal(journal);saved.set(journal.id,structuredClone(journal));};
 for(let i=0;i<201;i++)await f.agent.execute('create_note',{path:`Notes/Bulk ${i}.md`,markdown:'# Synthetic'});
 assert.equal(f.agent.journals.length,2);assert.equal(f.agent.operations.length,201);assert.equal(saved.size,2);
 for(const journal of f.agent.journals){validateJournal(journal);assert(journal.operations.length<=200);}
 let restored=0;for(const journal of [...f.agent.journals].reverse())restored+=(await f.agent.undo(journal)).restored;
 assert.equal(restored,201);assert(![...f.files.keys()].some(path=>path.startsWith('Notes/Bulk ')));
});
test('a batched edit starts a fresh recovery segment before its prepared writes cross the boundary',async()=>{
 const f=fixture();const first=await f.agent.initialContext();let last;
 for(let i=0;i<199;i++)last=await f.agent.execute('create_note',{path:`Notes/Batch ${i}.md`,markdown:'# Synthetic'});
 await f.agent.execute('read_notes',{notes:[{reference:last.reference,from_line:1,through_line:0}]});
 await f.agent.execute('apply_changes',{changes:[{reference:'N1',version:first.version,action:'append',markdown:'First'},{reference:last.reference,version:last.version,action:'append',markdown:'Second'}]});
 assert.equal(f.agent.journals.length,2);assert.equal(f.agent.journals[0].operations.length,199);assert.equal(f.agent.journals[1].operations.length,2);for(const j of f.agent.journals)validateJournal(j);
});
test('edits require a read version, verified backup and durable journal before writing; Undo preserves newer user edits', async () => {
  const f = fixture(), original = await f.agent.initialContext();
  await assert.rejects(f.agent.execute('apply_changes', { changes: [{ reference: 'N1', version: 'stale', action: 'replace', markdown: 'Bad' }] }), /changed/);
  assert.equal(f.backups.size, 0);
  await f.agent.execute('apply_changes', { changes: [{ reference: 'N1', version: original.version, action: 'replace', markdown: '# Changed\n```mermaid\ngraph TD; A-->B\n```' }] });
  assert.deepEqual(f.trace.slice(0, 3), ['backup', 'journal', 'write']);
  assert.equal(f.records[0].operations[0].status, 'pending');
  assert.deepEqual(await f.agent.undo(), { restored: 1, kept: 0 });
  assert.equal(f.files.get('Notes/Plan.md').text, '# Plan\nOriginal');
  const g = fixture(), before = await g.agent.initialContext();
  await g.agent.execute('apply_changes', { changes: [{ reference: 'N1', version: before.version, action: 'append', markdown: 'AI text' }] });
  g.files.get('Notes/Plan.md').text += '\nHuman edit';
  assert.deepEqual(await g.agent.undo(), { restored: 0, kept: 1 });
  assert.match(g.files.get('Notes/Plan.md').text, /Human edit/);
});
test('selection stays bounded and a partial excerpt cannot replace an entire document', async () => {
  const f = fixture(); f.policy.selection = { from: 7, to: 15 }; f.policy.readScope = 'current';
  const a = new VaultAgent(f.host, f.policy, () => true), initial = await a.initialContext();
  assert.equal(initial.text, 'Original'); assert.equal(initial.selection_only, true);
  await assert.rejects(a.execute('apply_changes', { changes: [{ reference: 'N1', version: initial.version, action: 'replace', markdown: 'Bad' }] }), /complete/);
  await a.execute('apply_changes', { changes: [{ reference: 'N1', version: initial.version, action: 'replace_selection', markdown: 'Revised' }] });
  assert.equal(f.files.get('Notes/Plan.md').text, '# Plan\nRevised');
  const large = fixture({ 'Notes/Plan.md': 'x'.repeat(40000) });
  assert.equal((await large.agent.initialContext()).partial, true);
});
test('long Unicode selections can be read to the end without exposing surrounding text or repeating pages', async () => {
  const selected = '한글 😀 and Polish łódź\n'.repeat(2600) + 'SELECTED END';
  const full = 'PRIVATE PREFIX\n' + selected + '\nPRIVATE SUFFIX';
  const f = fixture({ 'Notes/Plan.md': full });
  f.policy.readScope = 'current';
  f.policy.selection = { from: 'PRIVATE PREFIX\n'.length, to: 'PRIVATE PREFIX\n'.length + selected.length };
  const agent = new VaultAgent(f.host, f.policy, () => true);
  let page = await agent.initialContext(), combined = page.text;
  while (page.next_cursor !== null) {
    const next = await agent.execute('read_next', { reference: page.reference, version: page.version, cursor: page.next_cursor });
    page = next.notes[0];
    assert(page.text.length > 0);
    combined += page.text;
  }
  assert.equal(combined, selected);
  assert.equal(page.read_characters, selected.length);
  assert.equal(page.total_characters, selected.length);
  assert(!combined.includes('PRIVATE'));
});
test('a single long line is paged with a versioned cursor and a complete read permits replacement', async () => {
  const original = 'a'.repeat(70000) + 'END';
  const f = fixture({ 'Notes/Plan.md': original });
  let page = await f.agent.initialContext(), text = page.text;
  await assert.rejects(f.agent.execute('read_next', { reference: 'N1', version: page.version, cursor: 1 }), /next_cursor/);
  while (page.next_cursor !== null) {
    page = (await f.agent.execute('read_next', { reference: 'N1', version: page.version, cursor: page.next_cursor })).notes[0];
    text += page.text;
  }
  assert.equal(text, original);
  assert.equal(page.partial, false);
  await f.agent.execute('apply_changes', { changes: [{ reference: 'N1', version: page.version, action: 'replace', markdown: 'Revised' }] });
  assert.equal(f.files.get('Notes/Plan.md').text, 'Revised');
});
test('continuation rejects an external edit before reading another page', async () => {
  const f = fixture({ 'Notes/Plan.md': 'a'.repeat(50000) });
  const page = await f.agent.initialContext();
  f.files.get('Notes/Plan.md').text += 'Human change';
  await assert.rejects(f.agent.execute('read_next', { reference: 'N1', version: page.version, cursor: page.next_cursor }), /changed/);
});
test('a selected reference guides the task while Access allows edits elsewhere in the note and vault', async () => {
  const f = fixture({ 'Notes/Plan.md': 'Focus\nOther paragraph', 'Notes/Other.md': 'Another note' });
  f.policy.readScope = 'vault'; f.policy.writeScope = 'vault';
  const agent = new VaultAgent(f.host, f.policy, () => true);
  const source = await agent.initialContext();
  const ref = await agent.addReference({ id: crypto.randomUUID(), path: 'Notes/Plan.md', version: source.version, from: 0, to: 5, firstLine: 1, lastLine: 1 });
  assert.equal(ref.text, 'Focus');
  assert.equal(ref.note_reference, 'N1');
  const focused = await agent.initialContext();
  assert.equal(focused.text, undefined, 'the initial note is not duplicated beside its selected reference');
  const note = (await agent.execute('read_notes', { notes: [{ reference: ref.note_reference, from_line: 1, through_line: 0 }] })).notes[0];
  assert(note.text.includes('Other paragraph'));
  await agent.execute('apply_changes', { changes: [{ reference: 'N1', version: note.version, action: 'replace', markdown: 'Focus\nRevised elsewhere' }] });
  const found = await agent.execute('search_notes', { query: 'Other', limit: 4, offset: 0 });
  const other = found.notes.find(n => n.path === 'Notes/Other.md');
  const read = (await agent.execute('read_notes', { notes: [{ reference: other.reference, from_line: 1, through_line: 0 }] })).notes[0];
  await agent.execute('apply_changes', { changes: [{ reference: other.reference, version: read.version, action: 'append', markdown: 'Revised too' }] });
  assert.equal(f.files.get('Notes/Plan.md').text, 'Focus\nRevised elsewhere');
  assert(f.files.get('Notes/Other.md').text.includes('Revised too'));
});
test('an explicit reference outside Current note can be read but cannot grant edits to that other note', async () => {
  const f = fixture({ 'Notes/Plan.md': 'Current', 'Notes/Other.md': 'Reference\nPrivate tail' });
  f.policy.readScope = 'current'; f.policy.writeScope = 'current';
  const temp = new VaultAgent(f.host, { ...f.policy, sourcePath: 'Notes/Other.md' }, () => true);
  const other = await temp.initialContext();
  const agent = new VaultAgent(f.host, f.policy, () => true);
  const ref = await agent.addReference({ id: crypto.randomUUID(), path: 'Notes/Other.md', version: other.version, from: 0, to: 9, firstLine: 1, lastLine: 1 });
  assert.equal(ref.text, 'Reference');
  assert.equal(ref.note_reference, undefined);
  await assert.rejects(agent.execute('apply_changes', { changes: [{ reference: ref.reference, version: ref.version, action: 'replace_selection', markdown: 'No' }] }), /scope/);
  assert.equal(f.files.get('Notes/Other.md').text, 'Reference\nPrivate tail');
});
test('an excerpt from another readable note exposes its normal reference and respects the write target', async () => {
  const path = 'Notes/Other.md';
  const body = '# Before\nFirst paragraph\n# After\nLast paragraph';
  const f = fixture({ 'Notes/Plan.md': 'Current note', [path]: body });
  const policy = { ...f.policy, writeScope: 'current', mode: 'edit' };
  const source = await new VaultAgent(f.host, { ...policy, sourcePath: path }, () => true).initialContext();
  const agent = new VaultAgent(f.host, policy, () => true);
  const quote = await agent.addReference({ id: crypto.randomUUID(), path, version: source.version, from: 0, to: body.length, firstLine: 1, lastLine: 1, quote: 'First paragraph' });
  assert.equal(quote.text, 'First paragraph');
  assert.match(quote.note_reference, /^N\d+$/);
  assert.notEqual(quote.note_reference, 'N1');
  const [note, selected] = (await agent.execute('read_notes', { notes: [
    { reference: quote.note_reference, from_line: 1, through_line: 0 },
    { reference: quote.reference, from_line: 1, through_line: 0 },
  ] })).notes;
  assert.equal(note.text, body);
  assert.equal(selected.text, 'First paragraph');
  await assert.rejects(agent.execute('apply_changes', { changes: [
    { reference: quote.note_reference, version: note.version, action: 'append', markdown: 'Cannot write here' },
  ] }), /edit scope/);
  const restricted = new VaultAgent(f.host, { ...policy, excluded: [path] }, () => true);
  await assert.rejects(restricted.addReference({ id: crypto.randomUUID(), path, version: source.version, from: 0, to: 8, firstLine: 1, lastLine: 1 }), /permitted note paths/);
});
test('reading-view reference tools only reveal the quoted selection', async () => {
  const f=fixture({ 'Notes/Plan.md': '# Private heading\nHidden note body' });
  const note=await f.agent.initialContext();
  const quote='# Selected heading\nVisible quote';
  const ref=await f.agent.addReference({id:crypto.randomUUID(),path:note.path,version:note.version,from:0,to:note.text.length,firstLine:1,lastLine:2,quote});
  assert.equal(ref.text,quote);
  assert.equal(ref.note_reference,'N1');
  const outline=await f.agent.execute('read_outline',{reference:ref.reference});
  assert.deepEqual(outline.headings.map(heading=>heading.text),['# Selected heading']);
  await assert.rejects(f.agent.execute('apply_changes',{changes:[{reference:ref.reference,version:ref.version,action:'replace_selection',markdown:'No'}]}),/scope/);
});
test('selected outline line numbers can be used to read the original note range', async () => {
  const prefix = 'Title\n\nAnother section\n\n';
  const selection = '## Target\nText in selected passage.\n';
  const f = fixture({ 'Notes/Plan.md': prefix + selection + '\nPrivate tail' });
  const note = await f.agent.initialContext();
  const ref = await f.agent.addReference({ id: crypto.randomUUID(), path: note.path, version: note.version, from: prefix.length, to: prefix.length + selection.length, firstLine: 5, lastLine: 6 });
  const outline = await f.agent.execute('read_outline', { reference: ref.reference });
  assert.deepEqual(outline.headings, [{ line: 5, text: '## Target' }]);
  const result = await f.agent.execute('read_notes', { notes: [{ reference: ref.reference, from_line: outline.headings[0].line, through_line: 6 }] });
  assert.equal(result.notes[0].text, selection);
});
test('whole-note and bounded replacements preserve the original trailing line breaks', async () => {
  const whole = fixture({ 'Notes/Plan.md': 'Before\n\n' });
  const full = await whole.agent.initialContext();
  await whole.agent.execute('apply_changes', { changes: [{ reference: full.reference, version: full.version, action: 'replace', markdown: 'Updated' }] });
  assert.equal(whole.files.get('Notes/Plan.md').text, 'Updated\n\n');

  const f = fixture({ 'Notes/Plan.md': '# Title\n\nOld paragraph\n\n## Next heading\n' });
  await f.agent.initialContext();
  const read = await f.agent.execute('read_notes', { notes: [{ reference: 'N1', from_line: 3, through_line: 4 }] });
  await f.agent.execute('apply_changes', { changes: [{ reference: 'N1', version: read.notes[0].version, action: 'replace_selection', markdown: 'Updated' }] });
  assert.equal(f.files.get('Notes/Plan.md').text, '# Title\n\nUpdated\n\n## Next heading\n');
});
test('create collision, excluded secrets, corrupted backups and uncertain journals cannot overwrite an original', async () => {
  const f = fixture();
  await assert.rejects(f.agent.execute('create_note', { path: 'Notes/Plan.md', markdown: 'Bad' }), /exists/);
  f.policy.readScope = 'vault';
  const hits = await f.agent.execute('search_notes', { query: 'Key', limit: 4, offset: 0 });
  await assert.rejects(f.agent.execute('read_notes', { notes: [{ reference: hits.notes[0].reference, from_line: 1, through_line: 0 }] }), /possible API key/);
  const original = await f.agent.initialContext();
  await f.agent.execute('apply_changes', { changes: [{ reference: 'N1', version: original.version, action: 'replace', markdown: 'Changed' }] });
  f.backups.set(f.agent.journal.operations[0].backup, 'Corrupted');
  assert.deepEqual(await f.agent.undo(), { restored: 0, kept: 1 });
  assert.equal(f.files.get('Notes/Plan.md').text, 'Changed');
  const malformed = structuredClone(f.agent.journal); malformed.operations[0].backup = '../Private.md';
  assert.throws(() => validateJournal(malformed));
});
test('Trash requires a separate user action; a new file with the same name survives Undo', async () => {
  const f = fixture(); await f.agent.initialContext();
  await f.agent.execute('propose_trash', { references: ['N1'] }); assert.ok(f.files.has('Notes/Plan.md'));
  await f.agent.confirmTrash(); assert.equal(f.files.has('Notes/Plan.md'), false);
  await f.host.create('Notes/Plan.md', 'New user note');
  assert.deepEqual(await f.agent.undo(), { restored: 0, kept: 1 });
  assert.equal(f.files.get('Notes/Plan.md').text, 'New user note');
});
test('repeated selection edits retain the authorized range, including deletion, while external changes still invalidate it',async()=>{
 const f=fixture();f.policy.selection={from:7,to:15};f.policy.readScope='current';const a=new VaultAgent(f.host,f.policy,()=>true);let current=await a.initialContext();
 await a.execute('apply_changes',{changes:[{reference:'N1',version:current.version,action:'replace_selection',markdown:'A longer revision'}]});
 current=(await a.execute('read_notes',{notes:[{reference:'N1',from_line:1,through_line:0}]})).notes[0];assert.equal(current.text,'A longer revision');assert.equal(f.policy.selection.to,7+current.text.length);
 await a.execute('apply_changes',{changes:[{reference:'N1',version:current.version,action:'replace_selection',markdown:''}]});
 current=(await a.execute('read_notes',{notes:[{reference:'N1',from_line:1,through_line:0}]})).notes[0];assert.equal(current.text,'');assert.equal(f.policy.selection.to,7);assert.equal(f.files.get('Notes/Plan.md').text,'# Plan\n');
 f.files.get('Notes/Plan.md').text+='Human edit';await assert.rejects(a.execute('read_notes',{notes:[{reference:'N1',from_line:1,through_line:0}]}),/selected note changed/);
});

test("Vault search ranks permitted notes beyond the first 2,000 entries without unbounded content reads", async () => {
  const { host, policy } = fixture({});
  const agent = new VaultAgent(host, { ...policy, sourcePath: null, readScope: "vault" }, () => true);
  for (let index = 0; index < 2010; index++) await host.create("Old/Note " + index + ".md", "Background.");
  const tail = await host.create("Extra/Distinct Vault Target.md", "The content has a tail-keyword.");
  const named = await agent.execute("search_notes", { query: "Distinct Vault Target", limit: 8, offset: 0 });
  assert(named.notes.some(note => note.path === tail.path));
  assert(named.content_scanned <= 32);
  const page = await agent.execute("search_notes", { query: "tail-keyword", limit: 8, offset: 2010 });
  assert.deepEqual(page.notes.map(note => note.path), [tail.path]);
  assert.equal(page.next_offset, null);
});

test('unreviewed paths and duplicate targets cannot enter a current edit proposal', async()=>{
  const f=fixture();
  let reviews=0;
  const agent=new VaultAgent(f.host,f.policy,()=>true,async()=>{reviews++;return 'approve'});
  const read=await agent.execute('read_notes',{notes:[{reference:'N1',from_line:1,through_line:0}]});
  const valid={reference:'N1',version:read.notes[0].version,action:'replace',markdown:'Reviewed'};
  for(const changes of [[valid,valid],[{...valid,reference:'../../private.md'}],[{...valid,reference:'N500'}],
    [{...valid,action:'delete'}],[{...valid,path:'Elsewhere.md'}]]){
    await assert.rejects(agent.execute('apply_changes',{changes}));
  }
  assert.equal(f.files.get('Notes/Plan.md').text,'# Plan\nOriginal');
  assert.equal(reviews,0); assert.equal(f.trace.length,0);
});
test('a reviewed multi-note proposal preserves both originals for recovery', async()=>{
  const f=fixture();let approvals=0;
  const agent=new VaultAgent(f.host,f.policy,()=>true,async changes=>{
    assert.equal(f.trace.length,0);
    assert.deepEqual(changes.map(item=>item.path).sort(),['Notes/Other.md','Notes/Plan.md']);
    approvals++; return 'approve';
  });
  const targets=await agent.execute('search_notes',{query:'Plan Other',limit:10,offset:0});
  const before=await agent.execute('read_notes',{notes:targets.notes.map(n=>({reference:n.reference,from_line:1,through_line:0}))});
  await agent.execute('apply_changes',{changes:before.notes.map(n=>({reference:n.reference,version:n.version,action:'append',markdown:'Saved once'}))});
  assert.equal(approvals,1);
  assert.deepEqual([...f.backups.values()].sort(),['# Other\nRelevant study','# Plan\nOriginal']);
  assert.equal(f.trace.filter(x=>x==='write').length,2);
});
