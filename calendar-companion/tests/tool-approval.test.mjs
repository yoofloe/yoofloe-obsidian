import test from 'node:test';
import assert from 'node:assert/strict';
import { AiWorkspace } from '../dist/workspace.js';
import { ToolSession } from '../dist/tool-session.js';
import { captureSelectionReference } from '../dist/selection-reference.js';

const path = 'Work/Original.md';
const original = '# Meeting\nCurrent details';
const target = 'Work/Reviewed.md';
const values = { tags: ['reviewed'], category: 'Meeting' };

async function fixture(override = {}) {
  const files = new Map(), backups = new Map(), journals = [], trace = [], proposals = [];
  const put = (name, text) => {
    const identity = { path: name, basename: name.split('/').at(-1).slice(0, -3),
      stat: { size: text.length, mtime: 1 }, extension: 'md' };
    const file = { identity, path: name, title: identity.basename, text, size: text.length };
    files.set(name, file);
    return file;
  };
  put(path, original);
  put('Work/Private/Secret.md', 'Private text');
  put('Outside/Other.md', 'Unselected');
  const app = { vault: { getFileByPath: name => files.get(name)?.identity ?? null,
    getFolderByPath: name => ({ children: [...files.values()].filter(f => f.path.startsWith(name + '/')).map(f => f.identity) }) } };
  const host = {
    file: name => files.get(name),
    files: () => [...files.values()],
    read: async f => files.get(f.path)?.identity === f.identity ? f.text : null,
    create: async (name, text) => {
      assert(!files.has(name)); trace.push('create'); return put(name, text);
    },
    replace: async (file, before, after) => {
      assert.equal(file.text, before); trace.push('replace'); file.text = after;
    },
    rename: async (file, name, before, check) => {
      assert.equal(file.text, before); assert(!files.has(name)); check?.(); trace.push('rename');
      files.delete(file.path); file.identity.path = file.path = name; files.set(name, file);
    },
    affected: () => [],
    renderProperties: (text, props) => '---\n' + JSON.stringify(props) + '\n---\n' + text,
    backup: async (_name, text) => {
      const key = 'Yoofloe AI/Backups/' + crypto.randomUUID() + '.md';
      backups.set(key, text); trace.push('backup'); return key;
    },
    readBackup: async key => backups.get(key),
    persist: async journal => { journals.push(structuredClone(journal)); trace.push(journal.operations[0]?.status); },
  };
  const gate = { busy: false };
  const work = new AiWorkspace({
    current: () => true, configDir: '.obsidian', gate, host: () => host, inboxHint: () => '',
    preferences: { read: async () => ({model: 'gpt-6-luna'}), hasKey: async () => false,
      key: async () => assert.fail('Unexpected key read'), vaultId: async () => crypto.randomUUID() },
    storage: { load: async () => null, history: async () => [], save: async () => {} },
    transport: async () => assert.fail('Unexpected network request'), ...override,
  });
  await work.initialize();
  Object.assign(work, { readScope: 'folder', writeScope: 'folder', outputFolder: 'Work', mode: 'organize',
    excluded: 'Work/Private\nWork/Archive', reviewEdits: false });
  const ui = { current: () => true, status: () => {}, open: async () => {},
    confirm: async request => { proposals.push(request); trace.push('review'); return true; } };
  const session = (ref = null) => new ToolSession(app, work, path, ref, ui);
  return { files, host, put, trace, work, gate, ui, session, proposals, backups, journals };
}

test('approved Inbox move, properties and creation review exact changes before any journal or mutation', async () => {
  for (const kind of ['properties', 'rename', 'create']) {
    const f = await fixture(), session = f.session();
    assert.equal(await session.read(path), original);
    if (kind === 'properties') {
      await session.properties(path, original, values);
      assert.deepEqual([...f.backups.values()], [original]);
      const change = f.proposals[0].changes[0];
      assert.equal(change.before, original);
      assert.equal(f.files.get(path).text, change.after);
      assert(change.after.includes('reviewed'));
      assert(f.trace.indexOf('backup') < f.trace.indexOf('replace'));
    } else if (kind === 'rename') {
      await session.move(path, original, target);
      assert.equal(f.proposals[0].changes[0].target, target);
      assert.equal(f.files.has(path), false);
      assert.equal(f.files.get(target).text, original);
    } else {
      await session.create('Reviewed.md', 'Approved report');
      assert.equal(f.proposals[0].changes[0].path, target);
      assert.equal(f.files.get(target).text, 'Approved report');
      assert.equal(f.files.get(path).text, original);
    }
    assert.equal(f.trace[0], 'review');
    assert.equal(f.proposals.length, 1);
    assert.equal(f.proposals[0].kind, 'write');
    assert.equal(f.proposals[0].changes[0].kind, kind);
    assert.equal(f.journals[0].operations[0].status, 'pending');
    assert.equal(f.journals.at(-1).operations[0].status, 'done');
    assert.equal(f.work.history.length, 1);
    assert.equal(f.gate.busy, false);
  }
});

test('tool changes always require approval, and declining does not consume any future approval', async () => {
  const f = await fixture(), session = f.session();
  let asked = 0;
  f.ui.confirm = async () => { asked++; return false; };
  await assert.rejects(session.properties(path, original, values), /cancel/i);
  await assert.rejects(session.move(path, original, target), /cancel/i);
  await assert.rejects(session.create('Reviewed.md', 'Report'), /cancel/i);
  assert.equal(asked, 3); assert.deepEqual(f.trace, []);
  assert.equal(f.files.get(path).text, original); assert.equal(f.files.has(target), false);
  assert.equal(f.work.history.length, 0); assert.equal(f.gate.busy, false);
});

test('tool read and write policies preserve full excluded folder names', async () => {
  const f = await fixture(), session = f.session();
  assert.deepEqual(session.files().map(file => file.path), [path]);
  await assert.rejects(session.read('Work/Private/Secret.md'));
  await assert.rejects(session.read('Outside/Other.md'));
  await assert.rejects(session.create('Original.md', 'Do not overwrite'));
  await assert.rejects(session.create('../Reviewed.md', 'Escape'));
  await assert.rejects(session.move(path, original, 'Work/Archive/Hidden.md'));
  await assert.rejects(session.move(path, original, 'Outside/Reviewed.md'));
  assert.equal(f.proposals.length, 0);
  assert.equal(f.files.get(path).text, original);
  assert.deepEqual(f.trace, []);
});

test('reviewing a move never grants edit access to out-of-scope backlinks', async () => {
  const f = await fixture();
  f.host.affected = () => ['Outside/Other.md'];
  await assert.rejects(f.session().move(path, original, target), /scope/);
  assert.deepEqual(f.trace, []);
  assert.equal(f.files.get(path).text, original);
});

test('stale approvals fail closed for concurrently changed notes, destinations and settings', async () => {
  for (const action of ['properties', 'move', 'create', 'scope', 'close']) {
    const f = await fixture(), session = f.session();
    f.ui.confirm = async () => {
      if (action === 'create' || action === 'move') f.put(target, 'Another editor');
      else if (action === 'scope') f.work.mode = 'ask';
      else if (action === 'close') f.ui.current = () => false;
      else f.files.get(path).text = 'Changed during review';
      return true;
    };
    if (action === 'move') await assert.rejects(session.move(path, original, target));
    else if (action === 'create') await assert.rejects(session.create('Reviewed.md', 'Draft'));
    else await assert.rejects(session.properties(path, original, values));
    assert.deepEqual(f.trace, []);
    if (f.files.has(target)) assert.equal(f.files.get(target).text, 'Another editor');
    assert.equal(f.files.get(path).text, action === 'properties' ? 'Changed during review' : original);
    assert.equal(f.gate.busy, false);
  }
});

test('selection sessions cannot move a document or update properties and stale identities are refused', async () => {
  const f = await fixture();
  const ref = await captureSelectionReference(path, original, original.indexOf('Current'), original.length);
  const selected = f.session(ref);
  await selected.prepare();
  assert.equal(selected.selection, 'Current details');
  await assert.rejects(selected.move(path, selected.selection, target));
  await assert.rejects(selected.properties(path, selected.selection, values));
  const full = f.session();
  assert.equal(await full.read(path), original);
  f.put(path, original);
  await assert.rejects(full.properties(path, original, values));
  assert.deepEqual(f.trace, []);
});

test('repeated taps on a pending approval start only one write', { timeout: 5000 }, async () => {
  const f = await fixture(), session = f.session();
  let decide, entered;
  const pending = new Promise(resolve => { entered = resolve; });
  f.ui.confirm = () => new Promise(resolve => { decide = resolve; entered(); });
  const create = session.create('Reviewed.md', 'First');
  await pending;
  await assert.rejects(session.create('Duplicate.md', 'Second'));
  assert.equal(f.trace.length, 0);
  decide(true); await create;
  assert.equal(f.files.get(target).text, 'First');
  assert.equal(f.files.has('Work/Duplicate.md'), false);
  assert.equal(f.trace.filter(action => action === 'create').length, 1);
});

test('tool requests are single, reviewed, stateless and cannot include previous chat or execute hosted tools', async()=>{
  let sends=0, keys=0;
  const f=await fixture({
    preferences:{read:async()=>({model:'gpt-6.3-astra',effort:'medium'}),hasKey:async()=>true,
      key:async()=>{keys++;return 'sk-synthetic-agent-key';},vaultId:async()=>crypto.randomUUID()},
    transport:async req=>{
      sends++;
      const body=JSON.parse(req.body);
      const review=f.proposals.at(-1);
      assert.equal(body.model,review.model);
      assert.equal(body.input,review.input);
      assert.equal(body.instructions,review.instruction);
      assert.equal(body.reasoning.effort,'medium');
      assert(!body.tools && !body.store && !body.stream);
      assert(!req.body.includes('UNSENT_DRAFT'));
      return {status:200,text:JSON.stringify({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'Approved reply'}]}]})};
    }
  });
  const session=f.session(); f.work.setPrompt('UNSENT_DRAFT');
  await assert.rejects(session.ask('x','z'.repeat(48001)));
  await assert.rejects(session.ask('x','sk-'+'z'.repeat(28)));
  assert.equal(f.proposals.length,0);
  const allow=f.ui.confirm;
  f.ui.confirm=async()=>false;
  await assert.rejects(session.ask('Summarize','Preview only'));
  assert.equal(sends,0); assert.equal(keys,0);
  f.ui.confirm=allow;
  assert.equal(await session.ask('Summarize','Preview only'),'Approved reply');
  assert.equal(sends,1); assert.equal(keys,1);
  assert.equal(f.work.prompt,'UNSENT_DRAFT');
  f.ui.visible=()=>false;
  await assert.rejects(session.ask('Summarize','Preview only')); assert.equal(sends,1);
});

test('selection binding replaces only the reviewed range and protects newer versions',async()=>{
  const f=await fixture();
  const ref=await captureSelectionReference(path,original,10,original.length);
  const s=f.session(ref);await s.prepare();
  const before=original.slice(10);
  assert.equal(s.selection,before);
  assert.equal(await s.read(path),before);
  await s.replace(path,before,'New body');
  assert.equal(f.files.get(path).text,original.slice(0,10)+'New body');
  assert.equal(f.proposals.at(-1).changes[0].kind,'selection');
  await assert.rejects(s.replace(path,before,'Repeated'));
  assert.equal(f.trace.filter(x=>x==='replace').length,1);
});

test('adding a link or text keeps existing embeds and exact surrounding Markdown',async()=>{
  const f=await fixture(); const session=f.session();
  const content='  ![[image.png]]\n<b>Existing</b>\nRead Other for details.\n';
  f.files.get(path).text=content;
  f.put('Work/Other.md','Shared topic');
  const other=session.files().find(file=>file.path==='Work/Other.md');
  await session.link(path,content,other);
  const linked=content.replace('Other','[[Work/Other|Other]]');
  assert.equal(f.files.get(path).text,linked);
  await session.append(path,linked,'A <script> and ![[image.jpg]]');
  const text=f.files.get(path).text;
  assert(text.startsWith(linked));assert(!text.includes('<script>'));
  assert.equal(f.backups.size,2);
});

test('a replaced target cannot silently take the place of a selected link', async()=>{
  const f=await fixture(); const session=f.session();
  f.put('Work/Other.md','Original');
  const other=session.files().find(file=>file.path==='Work/Other.md');
  await session.read(other.path);
  f.put(other.path,'Replacement');
  await assert.rejects(session.link(path,original,other));
  assert.equal(f.trace.length,0);
});

test('a reviewed move keeps the connected note bound to the same file through recovery',async()=>{
  const f=await fixture();
  f.work.source={path};
  await f.session().move(path,original,target);
  assert.equal(f.work.source.path,target);
  await f.work.undo(f.work.history[0]);
  assert.equal(f.work.source.path,path);
  assert.equal(f.files.get(path).text,original);
});

test('approving a request after its source moves does not send the old data',async()=>{
  let sends=0;
  const f=await fixture({
    preferences:{read:async()=>({model:'gpt-6.3-astra'}),hasKey:async()=>true,
      key:async()=> 'sk-synthetic-agent-key',vaultId:async()=>crypto.randomUUID()},
    transport:async()=>{sends++;throw Error('wrong dispatch');}
  });
  const session=f.session();
  const data=await session.read(path);
  f.ui.confirm=async()=>{f.files.delete(path);return true;};
  await assert.rejects(session.ask('Review',data),/moved|replaced/);
  assert.equal(sends,0); assert.equal(f.gate.busy,false);
});
test('source links fail closed if the same path now names a different file',async()=>{
  const f=await fixture(), s=f.session();
  await s.read(path);
  f.put(path,'A different file');
  await assert.rejects(s.open(path,2),/moved|replaced/);
});
test('the tool cannot send once its foreground approval is lost while reading a local key',async()=>{
  let sends=0,visible=true;
  const f=await fixture({
    preferences:{read:async()=>({model:'gpt-6.3-astra'}),hasKey:async()=>true,
      key:async()=> {visible=false;return 'sk-synthetic-agent-key';},vaultId:async()=>crypto.randomUUID()},
    transport:async()=>{sends++;throw Error('wrong dispatch');}
  });
  f.ui.visible=()=>visible;
  await assert.rejects(f.session().ask('Review','Given data'),/review again/);
  assert.equal(sends,0);
});

async function reviewFixture() {
  let sent = 0, onKey = () => {};
  const f = await fixture({
    preferences: { read: async () => ({ model: 'gpt-6.3-astra' }), hasKey: async () => true,
      key: async () => { onKey(); return 'sk-synthetic-agent-key'; }, vaultId: async () => crypto.randomUUID() },
    transport: async () => {
      sent++;
      return { status: 200, text: JSON.stringify({ status: 'completed', output: [
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Approved reply' }] }
      ] }) };
    }
  });
  const session = f.session();
  return { ...f, session, sent: () => sent, setKeyHook: fn => { onKey = fn; } };
}

test('a listed secondary note cannot be replaced between selection and the first body read', async () => {
  const f = await reviewFixture();
  f.put(target, 'Chosen note');
  f.session.files();
  f.put(target, 'Replacement');
  let reads = 0;
  f.host.read = async () => { reads++; return 'Replacement'; };
  await assert.rejects(f.session.read(target), /moved|replaced/);
  assert.equal(reads, 0);
});

test('same-file edits during confirmation or key retrieval invalidate a full-note send and citations', async () => {
  for (const phase of ['approval', 'key']) {
    const f = await reviewFixture();
    const data = await f.session.read(path);
    const change = () => { f.files.get(path).text = 'Changed unsaved editor text'; };
    if (phase === 'approval') f.ui.confirm = async () => { change(); return true; };
    else f.setKeyHook(change);
    await assert.rejects(f.session.ask('Review', data, [path]), /changed/);
    await assert.rejects(f.session.open(path, 2), /changed/);
    assert.equal(f.sent(), 0);
    assert.equal(f.gate.busy, false);
  }
});

test('verification checks only chosen sources and does not infer extra paths from links in their text', async () => {
  const f = await reviewFixture();
  f.put(target, 'Unselected');
  f.session.files();
  await f.session.read(target);
  f.files.get(path).text = 'A reference to [[Work/Reviewed]]';
  const data = await f.session.read(path);
  const reads = [];
  const originalRead = f.host.read;
  f.host.read = async file => { reads.push(file.path); return originalRead(file); };
  f.ui.confirm = async () => { f.files.delete(target); return true; };
  assert.equal(await f.session.ask('Summarize', data, [path]), 'Approved reply');
  assert.deepEqual(reads, [path]);
  assert.equal(f.sent(), 1);
});

test('metadata-only approval verifies chosen identities without body reads and rejects over-limit requests', async () => {
  const f = await reviewFixture();
  f.put(target, 'Hidden from the index request');
  f.session.files();
  f.host.read = async () => assert.fail('Unexpected note body read');
  await assert.rejects(f.session.ask('Index', 'Text', Array(101).fill(target), true), /smaller/);
  await assert.rejects(f.session.ask('Summarize', 'Text', Array(9).fill(target)), /smaller/);
  await assert.rejects(f.session.ask('Summarize', 'Text', [target]), /Read the selected notes/);
  assert.equal(f.proposals.length, 0);
  await f.session.ask('Index', '[[Work/Reviewed]]', [target], true);
  f.ui.confirm = async () => { f.put(target, 'Changed identity'); return true; };
  await assert.rejects(f.session.ask('Index', '[[Work/Reviewed]]', [target], true), /replaced/);
  assert.equal(f.sent(), 1);
});

test('an edit during another source check aborts dispatch and unregisters temporary listeners', async () => {
  const f = await reviewFixture();
  f.put(target, 'Second note');
  const data = await f.session.read(path) + await f.session.read(target);
  const handlers = new Map();
  const events = {
    on: (name, handler) => { handlers.set(name, handler); return name; },
    offref: name => handlers.delete(name)
  };
  Object.assign(f.session.app.vault, events);
  f.session.app.workspace = events;
  const read = f.host.read;
  f.host.read = async file => {
    if (file.path === target) handlers.get('editor-change')({}, { file: f.files.get(path).identity });
    return read(file);
  };
  await assert.rejects(f.session.ask('Compare', data, [path, target]), /changed/);
  assert.equal(handlers.size, 0);
  assert.equal(f.sent(), 0);
});

test('a background and foreground round trip while awaiting the key consumes the old approval', async () => {
  const f = await reviewFixture();
  const data = await f.session.read(path);
  let revision = 0;
  f.ui.visible = () => true;
  f.ui.visibilityRevision = () => revision;
  f.setKeyHook(() => { revision += 2; });
  await assert.rejects(f.session.ask('Review', data, [path]), /review again/);
  assert.equal(f.sent(), 0);
});

test('template and comparison drafts require both original sources throughout write review',async()=>{
  for(const operation of ['append','replace'])for(const stage of ['before','during']){
    const f=await reviewFixture();
    f.put(target,'Template');
    const template=f.files.get(target);
    await f.session.read(path);
    await f.session.read(target);
    const dependency={path:target,digest:f.session.reviewDigest(target),identity:template.identity};
    if(stage==='before')template.text='Newer instructions';
    else f.ui.confirm=async()=>{template.text='Newer instructions';return true;};
    await assert.rejects(f.session[operation](path,original,'Proposed edit',dependency),/other note changed/);
    assert.equal(f.files.get(path).text,original);
    assert.equal(f.backups.size,0);
    assert(!f.trace.includes('replace'));
  }
});
test('a write review cannot be used after the app hid and returned',async()=>{
  const f=await fixture();let revision=1;
  f.ui.visibilityRevision=()=>revision;
  f.ui.confirm=async()=>{revision++;return true;};
  await assert.rejects(f.session().replace(path,original,'Do not apply'),/review again/);
  assert.equal(f.files.get(path).text,original);
  assert.equal(f.backups.size,0);
});
