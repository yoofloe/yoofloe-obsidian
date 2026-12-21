import test from 'node:test';
import assert from 'node:assert/strict';
import { AiWorkspace } from '../dist/workspace.js';
import { inputDigest } from '../dist/question-input.js';
import { chatPreview } from '../dist/chat-history.js';
import { diagnosticFixture, exportedReport } from './fixtures/diagnostics.mjs';
const response = output => ({ status: 200, text: JSON.stringify({ status: 'completed', output }) });
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function fixture() {
  let saved, calls = 0, keyReads = 0;
  const files = new Map(), journals = [], backups = new Map();
  const host = { files: () => [...files.values()], read: async f => f.text,
    create: async (path, text) => { const f = { identity: {}, path, title: path, size: text.length, text }; files.set(path, f); return f; },
    replace: async (f, expected, text) => { assert.equal(f.text,expected); f.text=text; },
    trash: async f => { files.delete(f.path); },
    persist: async j => journals.push(structuredClone(j)),
    backup: async (_path,text) => { const path=`Yoofloe AI/Backups/${crypto.randomUUID()}.md`;backups.set(path,text);return path; },readBackup: async path => backups.get(path) };
  const model = { model: 'gpt-6-luna', effort: 'low' };
  const options = { current: () => true, preferences: { read: async () => model, hasKey: async () => true, key: async () => { keyReads++; return 'sk-synthetic-agent-key'; }, save: async v => Object.assign(model, v), vaultId: async () => crypto.randomUUID() },
    configDir: '.obsidian', gate: { busy: false }, host: () => host, inboxHint: () => 'content://hint',
    storage: { load: async () => null, save: async v => { saved = structuredClone(v); }, history: async () => [] },
    transport: async request => { calls++; const body = JSON.parse(request.body); assert.equal(body.reasoning.effort, 'low');
      if (calls === 1) return response([{ type: 'function_call', call_id: 'new', name: 'create_note', arguments: JSON.stringify({ path: 'Welcome.md', markdown: '# Welcome\n```mermaid\ngraph TD; A-->B\n```' }) }]);
      assert(body.input.some(item => item.type === 'function_call_output'));
      return response([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Created [[Welcome]].' }] }]); },
  };
  return { work: new AiWorkspace(options), options, host, files, journals, saved: () => saved, calls: () => calls, keyReads: () => keyReads };
}

function nextEditReview(work) {
  return new Promise(resolve => {
    const check = () => {
      if (!work.pendingEditReview) return;
      unsubscribe();
      resolve(work.pendingEditReview);
    };
    const unsubscribe = work.subscribe(check);
    check();
  });
}

test('edit confirmation is optional and persisted, and one visible approval applies one proposal', { timeout: 3000 }, async () => {
  const f = fixture();
  let visible = true, locks = 0;
  f.options.appVisible = () => visible;
  f.options.holdScreen = () => { locks++; return () => { locks--; }; };
  await f.work.initialize();
  assert.equal(f.work.reviewEdits, false);
  await f.work.setReviewEdits(true);
  assert.equal(f.saved().reviewEdits, true);
  f.options.storage.load = async () => f.saved();
  const work = new AiWorkspace(f.options);
  await work.initialize();
  assert.equal(work.reviewEdits, true);
  work.writeScope = 'new';
  work.setPrompt('Create the test note');
  const run = work.run();
  const proposal = await nextEditReview(work);
  assert.equal(locks, 0);
  assert.equal(proposal.changes[0].kind, 'create');
  assert.equal(proposal.changes[0].path, 'Welcome.md');
  assert.match(proposal.changes[0].after, /# Welcome/);
  assert.equal(f.files.size, 0);
  assert.equal(f.journals.length, 0);
  assert.equal(f.calls(), 1);
  visible = false;
  assert.equal(work.decideEditReview(proposal.id, 'approve'), false);
  visible = true;
  assert.equal(work.decideEditReview('unrelated', 'approve'), false);
  assert.equal(work.decideEditReview(proposal.id, 'approve'), true);
  assert.equal(work.decideEditReview(proposal.id, 'approve'), false);
  await run;
  assert.equal(locks, 0);
  assert.equal(f.files.get('Welcome.md').text, proposal.changes[0].after);
  assert.equal(work.chat.at(-1).status, 'completed');
  assert.equal(f.calls(), 2);
  assert(!JSON.stringify(f.saved()).includes(proposal.id));
  await work.setReviewEdits(false);
  assert.equal(f.saved().reviewEdits, false);
});

test('skip, Stop and workspace close discard waiting edits without making more model calls', { timeout: 3000 }, async () => {
  for (const action of ['skip', 'stop', 'dispose']) {
    const f = fixture();
    await f.work.initialize();
    await f.work.setReviewEdits(true);
    f.work.writeScope = 'new'; f.work.setPrompt('Create the test note');
    const run = f.work.run(), proposed = await nextEditReview(f.work);
    if (action === 'skip') assert(f.work.decideEditReview(proposed.id, 'skip'));
    else f.work[action]();
    assert.equal(f.work.decideEditReview(proposed.id, 'approve'), false);
    await run;
    assert.equal(f.files.size, 0);
    assert.equal(f.journals.length, 0);
    assert.equal(f.calls(), 1);
    assert.equal(f.work.task.state, 'stopped');
    assert.equal(f.work.pendingEditReview, null);
  }
});

test('a steer supersedes the pending proposal and the replacement needs a fresh approval', { timeout: 3000 }, async () => {
  const f = fixture(), requests = [];
  f.options.transport = async req => {
    requests.push(JSON.parse(req.body));
    if (requests.length === 3) return response([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Updated direction applied.' }] }]);
    const path = requests.length === 1 ? 'Original.md' : 'Replacement.md';
    return response([{ type: 'function_call', name: 'create_note', call_id: path, arguments: JSON.stringify({ path, markdown: '# ' + path }) }]);
  };
  await f.work.initialize();
  await f.work.setReviewEdits(true);
  f.work.writeScope = 'new'; f.work.setPrompt('Create Original');
  const run = f.work.run(), first = await nextEditReview(f.work);
  f.work.setFollowUpDraft('Create only Replacement instead.');
  assert(await f.work.submitFollowUp('steer'));
  const second = await nextEditReview(f.work);
  assert.notEqual(second.id, first.id);
  assert.equal(second.changes[0].path, 'Replacement.md');
  assert.equal(f.work.decideEditReview(first.id, 'approve'), false);
  assert.equal(f.files.size, 0);
  assert(requests[1].input.some(item => item.type === 'function_call_output' && JSON.parse(item.output).status === 'superseded'));
  assert(f.work.decideEditReview(second.id, 'approve'));
  await run;
  assert.deepEqual([...f.files.keys()], ['Replacement.md']);
});

test('toolbar warning covers all actions and broad write targets while ask-only access has no warning', async () => {
  const { work } = fixture();
  await work.initialize();
  assert.equal(work.wideWriteAccess, false);
  work.mode = 'all';
  assert.equal(work.wideWriteAccess, true);
  work.mode = 'edit'; work.writeScope = 'vault';
  assert.equal(work.wideWriteAccess, true);
  work.mode = 'ask';
  assert.equal(work.wideWriteAccess, false);
  work.mode = 'organize'; work.writeScope = 'folder'; work.outputFolder = '';
  assert.equal(work.wideWriteAccess, true);
  work.outputFolder = 'Work';
  assert.equal(work.wideWriteAccess, false);
});

test('Android can continue a sixth request without an HTTP response and records the in-flight visibility change', async () => {
  const f = fixture();
  const { diagnostics } = diagnosticFixture();
  f.options.diagnostics = diagnostics;
  f.options.streamResponses = true;
  const original = '# Example\none\ntwo\nthree\nfour\nfive\nsix\n';
  const note = await f.host.create('Synthetic.md', original);
  const attempts = [];
  const noteRead = (from, through) => ({ notes: [{ reference: 'N1', from_line: from, through_line: through }] });
  const rounds = [
    ['read_outline', { reference: 'N1' }],
    ['read_notes', noteRead(1, 2)],
    ['read_notes', noteRead(4, 2)],
    ['read_notes', noteRead(3, 4)],
    ['read_notes', noteRead(5, 6)],
  ];
  const completed = output => ({
    status: 200,
    text: 'event: response.completed\ndata: ' + JSON.stringify({ type: 'response.completed',
      response: { status: 'completed', output } }) + '\n\n',
  });
  f.options.transport = async req => {
    const body = JSON.parse(req.body);
    const number = attempts.push(body);
    assert.equal(body.store, false);
    if (number <= rounds.length) {
      const [name, args] = rounds[number - 1];
      return completed([{ type: 'function_call', name, arguments: JSON.stringify(args), call_id: 'fixture-' + number }]);
    }
    if (number === 6) {
      diagnostics.signal('visibility', { online: true, visible: false });
      throw Error('Unclassified native failure with private fixture details');
    }
    assert.equal(number, 7);
    assert.deepEqual(body.input, attempts[5].input);
    assert(!body.tools.some(tool => tool.type === 'web_search'));
    assert(!('max_tool_calls' in body));
    return completed([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Kept the note context.' }] }]);
  };

  await f.work.initialize();
  await f.work.newTask({ path: note.path });
  f.work.mode = 'ask';
  f.work.setSourceMode('expanded');
  f.work.maximum = 6;
  f.work.onlineMaximum = 2;
  f.work.setPrompt('Review the attached example');
  await f.work.run();
  const pausedTurn = f.work.chat.at(-1);
  const log = await diagnostics.copyReport({ turn: pausedTurn.id });
  const report = exportedReport(log);
  assert.equal(attempts.length, 6);
  assert(attempts[5].tools.some(tool => tool.type === 'web_search'));
  assert.equal(report.nextAction, 'raise_limit');
  assert.equal(report.firstFailure.reason, 'read_range');
  assert.equal(report.lastFailure.reason, 'response_unconfirmed');
  assert.equal(report.lastFailure.requestNumber, 6);
  assert.equal(report.lastFailure.appHiddenDuringRequest, true);
  assert.equal(report.lastFailure.httpStatus, undefined);
  assert.match(log, /request 6 · app was hidden during this request/);
  assert.doesNotMatch(log, /Synthetic\.md|attached example|private fixture details/);
  assert.equal(pausedTurn.status, 'paused');
  assert.equal(f.work.canContinue, true);
  assert.equal(f.work.canResumeWithLimit, false);
  assert.match(f.work.message, /may still incur charges.*Choose Send new request to resume/s);

  await f.work.run();
  assert.equal(attempts.length, 6);
  f.work.maximum = 7;
  diagnostics.signal('visibility', { visible: true });
  await f.work.continueTask();
  assert.equal(attempts.length, 7);
  assert.equal(f.work.chat.at(-1).id, pausedTurn.id);
  assert.equal(f.work.chat.at(-1).status, 'completed');
  assert.equal(note.text, original);
  const recovered = exportedReport(await diagnostics.copyReport({ turn: pausedTurn.id }));
  assert.equal(recovered.manualContinuations, 1);
  assert.equal(recovered.automaticRetries, 0);
  assert.equal(recovered.outcome, 'completed');
  await diagnostics.dispose();
});

test('an initial storage failure creates a report before any Chat turn or outbound request exists', async () => {
  const f = fixture();
  const { diagnostics } = diagnosticFixture();
  f.options.diagnostics = diagnostics;
  f.options.storage.save = async () => { throw new DOMException('private workspace path', 'QuotaExceededError'); };
  await f.work.initialize();
  f.work.setPrompt('Private unsent request');
  await f.work.run();
  assert.equal(f.work.chat.length, 0);
  assert.equal(f.calls(), 0);
  const [issue] = (await diagnostics.recentIssues()).reports;
  assert.equal(issue.area, 'assistant');
  assert.equal(issue.lastFailure.reason, 'storage');
  const report = await diagnostics.copyReport({ id: issue.id });
  assert.doesNotMatch(report, /Private unsent request|private workspace path/);
  diagnostics.dispose();
});
test('a model change retains a supported depth and saves Model default for an incompatible depth', async () => {
  const f = fixture();
  await f.work.initialize();
  await f.work.setModel({ model: 'gpt-6-luna', effort: 'none' });
  await f.work.setModel({ model: 'gpt-6.1-terra' });
  assert.deepEqual(f.work.model, { model: 'gpt-6.1-terra', effort: 'none' });
  await f.work.setModel({ model: 'gpt-6.1-sol' });
  assert.deepEqual(f.work.model, { model: 'gpt-6.1-sol', effort: 'default' });
  const reopened = new AiWorkspace(f.options);
  await reopened.initialize();
  assert.deepEqual(reopened.model, f.work.model);
  assert.equal(f.calls(), 0);
  assert.equal(f.keyReads(), 0);
});
test('a pending model save protects the next request and a failed save preserves the last selection', async () => {
  const f = fixture(), pending = deferred(), requests = [];
  let saves = 0;
  f.options.preferences.save = async () => { saves++; await pending.promise; };
  f.options.transport = async request => {
    requests.push(JSON.parse(request.body));
    return response([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Verified.' }] }]);
  };
  await f.work.initialize();
  f.work.mode = 'ask';
  f.work.setPrompt('Keep this draft');
  const saving = f.work.setModel({ model: 'gpt-6.1-sol', effort: 'xhigh' });
  assert.equal(f.work.modelSaving, true);
  await f.work.setModel({ model: 'gpt-6-astra' });
  await f.work.run();
  assert.equal(saves, 1);
  assert.equal(requests.length, 0);
  assert.equal(f.work.model.model, 'gpt-6-luna');
  f.work.setPrompt('Keep this updated draft');
  pending.resolve();
  await saving;
  assert.equal(f.work.prompt, 'Keep this updated draft');
  assert.equal(f.work.modelSaving, false);
  await f.work.run();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, 'gpt-6.1-sol');
  assert.equal(requests[0].reasoning.effort, 'xhigh');
  f.work.setPrompt('Keep the next draft too');
  f.options.preferences.save = () => Promise.reject(Error('synthetic save failure'));
  await f.work.setModel({ model: 'gpt-6-luna' });
  assert.deepEqual(f.work.model, { model: 'gpt-6.1-sol', effort: 'xhigh' });
  assert.equal(f.work.prompt, 'Keep the next draft too');
  assert.match(f.work.message, /Model settings could not be saved/);
  assert.equal(f.work.modelSaving, false);
  assert.equal(requests.length, 1);
});
test('saving a generated attachment updates the full archive and also works for older search-only turns',async()=>{
 const f=fixture(),assets=new Map();f.host.assetHash=async path=>assets.get(path)??null;f.host.createAsset=async(file,path)=>assets.set(path,file.sha256);
 const generated=Array.from({length:40},(_,i)=>({id:crypto.randomUUID(),name:`file${i}.png`,extension:'png',bytes:10,sha256:'a'.repeat(64)}));
 const full={id:'long-chat',request:'r'.repeat(5000),answer:'a'.repeat(22000)+' END',startedAt:1,model:'gpt-6-luna',status:'completed',requests:1,inputTokens:1,outputTokens:1,actions:[],generated};let stored=structuredClone(full);
 f.options.storage.loadChat=async id=>{assert.equal(id,'long-chat');return structuredClone(stored);};f.options.storage.saveChat=async turn=>{stored=structuredClone(turn);};
 await f.work.initialize();f.work.chat=[chatPreview(full)];assert(f.work.chat[0].generatedTruncated);assert.equal(f.work.chat[0].answer.length,16000);
 await f.work.saveGeneratedFile('long-chat',generated[0].id);assert.equal(stored.request,full.request);assert.equal(stored.answer,full.answer);assert.equal(stored.generated.length,40);assert.equal(assets.size,1);assert.equal(f.work.writeScope,'current','a manual attachment save must not widen AI permissions');
 f.work.chat=[];await f.work.saveGeneratedFile('long-chat',generated[39].id);assert.equal(assets.size,2);assert.equal(stored.answer,full.answer);assert.equal(stored.generated.length,40);assert.equal(f.calls(),0);assert.equal(f.keyReads(),0);
});
test('completed attachments leave the composer and can be explicitly attached again without network work',async()=>{
 const f=fixture();await f.work.initialize();const file={id:crypto.randomUUID(),name:'sample.txt',extension:'txt',kind:'document',mime:'text/plain',bytes:6,sha256:'a'.repeat(64)};
 f.options.attachments={forTask:()=>({prepare:async()=>({parts:[{type:'input_text',text:'Sample'}],fileIds:[]}),cleanup:async()=>true})};f.work.attachments=[file];
 f.work.setPrompt('Create a note from the sample');await f.work.run();assert.equal(f.work.attachments.length,0);assert.equal(f.work.chat.at(-1).attachments.length,1);const calls=f.calls();
 f.work.useAttachments(f.work.chat.at(-1).attachments);assert.equal(f.work.attachments.length,1);assert.equal(f.calls(),calls);
});

test('a saved edit survives a DNS failure in the final answer and one cleanup warning', async () => {
  const f = fixture();
  const original = '# Article\nBody [article source](https://example.org/article).\n\nSources:\n- [List entry](https://example.org/list)\n';
  const edited = original.split('\n\nSources:')[0];
  const note = await f.host.create('Current.md', original);
  await f.work.initialize();
  await f.work.newTask({ path: note.path });
  const attachment = { id: crypto.randomUUID(), name: 'fixture.jpg', extension: 'jpg', kind: 'image', mime: 'image/jpeg', bytes: 6, sha256: 'a'.repeat(64) };
  f.work.attachments = [attachment];
  let sends = 0, cleanups = 0;
  const dns = () => new Error('UnknownHostException private detail');
  f.options.attachments = { forTask: () => ({
    prepare: async () => ({ parts: [{ type: 'input_image', file_id: 'file-test' }], fileIds: ['file-test'] }),
    cleanup: async (_key, onFailure) => { cleanups++; onFailure(dns()); return false; },
  }) };
  f.options.transport = async request => {
    const body = JSON.parse(request.body);
    if (++sends === 1) {
      const source = JSON.parse(body.input[0].content[0].text).current_note;
      return response([
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'I will remove the list.' }] },
        { type: 'function_call', call_id: 'edit-current', name: 'apply_changes', arguments: JSON.stringify({
          changes: [{ reference: 'N1', version: source.version, action: 'replace', markdown: edited }],
        }) },
      ]);
    }
    assert(body.input.some(item => item.type === 'function_call_output' && item.call_id === 'edit-current'));
    throw dns();
  };
  const archived = [];
  f.options.storage.saveChat = async t => archived.push(structuredClone(t));
  f.work.setPrompt('Remove the Sources list at the end of this note, keeping the article text and inline citations.');
  await f.work.run();
  const turn = archived.at(-1);
  assert.equal(sends, 2);
  assert.equal(cleanups, 1);
  assert.equal(turn.status, 'failed');
  assert.equal(turn.actionTotal, 1);
  assert.equal(note.text, edited + "\n");
  assert.equal(f.journals.at(-1).status, 'interrupted');
  assert.equal(f.journals.at(-1).operations[0].status, 'done');
  assert.match(f.work.message, /OpenAI request 2 could not resolve the OpenAI host/);
  assert.match(turn.uploadCleanupWarning, /cleanup request could not resolve the OpenAI host.*one-hour expiry/);
  assert.deepEqual(turn.fileWarnings, []);
  assert.equal(turn.activity.filter(event => event.state === 'blocked').length, 1);
  assert.doesNotMatch(JSON.stringify(turn), /private detail/);
  assert.equal(f.work.prompt, '');
  assert.equal(f.work.attachments.length, 0);
  assert.deepEqual(turn.attachments, [attachment]);
});

test('when the DNS failure prevents the write, the partial reply leaves the draft and attachment available', async () => {
  const f = fixture();
  const note = await f.host.create('Current.md', 'Original');
  await f.work.initialize();
  await f.work.newTask({ path: note.path });
  const attachment = { id: crypto.randomUUID(), name: 'fixture.jpg', extension: 'jpg', kind: 'image', mime: 'image/jpeg', bytes: 6, sha256: 'a'.repeat(64) };
  f.work.attachments = [attachment];
  f.options.attachments = { forTask: () => ({
    prepare: async () => ({ parts: [{ type: 'input_image', file_id: 'file-test' }], fileIds: ['file-test'] }),
    cleanup: async () => true,
  }) };
  let sends = 0;
  f.options.transport = async () => {
    if (++sends === 1) return response([
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'I will edit.' }] },
      { type: 'function_call', call_id: 'outline', name: 'read_outline', arguments: '{"reference":"N1"}' },
    ]);
    throw new Error('UnknownHostException');
  };
  f.work.setPrompt('Edit this note');
  await f.work.run();
  assert.equal(sends, 2);
  assert.equal(note.text, 'Original');
  assert.equal(f.work.chat.at(-1).actionTotal, 0);
  assert.equal(f.work.prompt, 'Edit this note');
  assert.deepEqual(f.work.attachments, [attachment]);
  assert.match(f.work.message, /OpenAI request 2 could not resolve the OpenAI host/);
});

test('an OpenAI host lookup failure on request seven preserves the edit and attachment for an explicit continuation', async () => {
  const f = fixture();
  const { diagnostics } = diagnosticFixture();
  f.options.diagnostics = diagnostics;
  const note = await f.host.create('Current.md', '# Original\nBody\n');
  const edited = '# Updated\nBody';
  const attachment = { id: crypto.randomUUID(), name: 'fixture.jpg', extension: 'jpg', kind: 'image', mime: 'image/jpeg', bytes: 6, sha256: 'a'.repeat(64) };
  const requests = [];
  let preparations = 0, cleanups = 0, edits = 0;
  const replace = f.host.replace;
  f.host.replace = async (...args) => { await replace(...args); edits++; };
  f.options.attachments = { forTask: () => ({
    prepare: async () => {
      preparations++;
      return { parts: [{ type: 'input_image', file_id: 'file-test' }], fileIds: ['file-test'] };
    },
    cleanup: async () => { cleanups++; return true; },
  }) };
  f.options.transport = async request => {
    const body = JSON.parse(request.body);
    const number = requests.push(body);
    if (number === 1) {
      const source = JSON.parse(body.input[0].content[0].text).current_note;
      return response([{ type: 'function_call', call_id: 'edit-current', name: 'apply_changes', arguments: JSON.stringify({
        changes: [{ reference: 'N1', version: source.version, action: 'replace', markdown: edited }],
      }) }]);
    }
    if (number < 7) return response([{ type: 'function_call', call_id: `lookup-${number}`, name: 'search_notes',
      arguments: JSON.stringify({ query: `fixture-${number}`, offset: 0, limit: 5 }) }]);
    if (number === 7) throw new Error('Request Failed. UnknownHostException Unable to resolve host "api.openai.com": No address associated with hostname');
    assert.deepEqual(body.input, requests[6].input, 'Continue should keep the original image and all completed tool results');
    return response([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Updated the note.' }] }]);
  };

  await f.work.initialize();
  await f.work.newTask({ path: note.path });
  f.work.maximum = 7;
  f.work.attachments = [attachment];
  f.work.setPrompt('Update the heading on the current note.');
  await f.work.run();
  const paused = f.work.chat.at(-1);
  const interruption = exportedReport(await diagnostics.copyReport({ turn: paused.id }));
  assert.equal(interruption.outcome, 'paused');
  assert.equal(interruption.nextAction, 'raise_limit');
  assert.equal(interruption.lastFailure.stage, 'model_request');
  assert.equal(interruption.lastFailure.reason, 'dns');
  assert.equal(interruption.changes.confirmed, 1);
  assert.doesNotMatch(JSON.stringify(interruption), /Current\.md|fixture\.jpg|Update the heading|sk-synthetic/);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.pausedForConnection, true);
  assert.equal(paused.actionTotal, 1);
  assert.equal(f.work.canContinue, true);
  assert.equal(f.work.canResumeWithLimit, false);
  assert.equal(edits, 1);
  assert.equal(cleanups, 0);
  assert.equal(note.text, edited + '\n');
  assert.deepEqual(f.work.attachments, [attachment]);
  assert.match(f.work.message, /OpenAI request 7 could not resolve the OpenAI host.*increase the total request limit/s);
  assert.doesNotMatch(JSON.stringify(paused), /UnknownHostException|No address associated with hostname/);
  await f.work.run();
  assert.equal(requests.length, 7, 'An exhausted limit still blocks Continue');

  f.work.maximum = 8;
  await f.work.run();
  const completed = f.work.chat.at(-1);
  assert.equal(requests.length, 8);
  assert.equal(f.work.chat.length, 1);
  assert.equal(completed.id, paused.id);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.pausedForConnection, undefined);
  assert.equal(completed.actionTotal, 1);
  assert.equal(edits, 1);
  assert.equal(preparations, 1);
  assert.equal(cleanups, 1);
  const recovery = exportedReport(await diagnostics.copyReport({ turn: paused.id }));
  assert.equal(recovery.id, interruption.id);
  assert.equal(recovery.manualContinuations, 1);
  assert.equal(recovery.automaticRetries, 0);
  assert.equal(recovery.lastResume.contextReused, true);
  assert.equal(recovery.outcome, 'completed');
  const writes = recovery.events.filter(item => item.stage === 'vault_write' && item.outcome === 'ok');
  assert.equal(writes.length, 1);
  diagnostics.dispose();
});

test('Finish here persists the stopped task before network cleanup and then saves the result', async () => {
  const f = fixture();
  await f.work.initialize();
  f.work.maximum = 1;
  f.work.attachments = [{ id: crypto.randomUUID(), name: 'fixture.jpg', extension: 'jpg', kind: 'image', mime: 'image/jpeg', bytes: 6, sha256: 'a'.repeat(64) }];
  let finishCleanup;
  const cleanupStarted = deferred();
  const archived = [];
  f.options.storage.saveChat = async turn => archived.push(structuredClone(turn));
  f.options.attachments = { forTask: () => ({
    prepare: async () => ({ parts: [{ type: 'input_image', file_id: 'file-test' }], fileIds: ['file-test'] }),
    cleanup: async (_key, onFailure) => {
      await new Promise(resolve => { finishCleanup = resolve; cleanupStarted.resolve(); });
      onFailure(new Error('UnknownHostException'));
      return false;
    },
  }) };
  f.work.setPrompt('Prepare the document');
  await f.work.run();
  assert.equal(f.work.canContinue, true);
  const closing = f.work.finishHere();
  assert.equal(f.work.busy, true);
  await cleanupStarted.promise;
  assert.equal(typeof finishCleanup, 'function');
  assert.equal(f.saved().taskUsage.state, 'stopped');
  assert.equal(f.saved().chat.at(-1).status, 'stopped');
  assert.equal(archived.at(-1).status, 'stopped');
  assert.match(archived.at(-1).uploadCleanupWarning, /not been confirmed.*one-hour expiry/);
  finishCleanup();
  await closing;
  assert.equal(f.calls(), 1);
  assert.equal(f.work.canContinue, false);
  assert.equal(f.work.busy, false);
  assert.equal(archived.at(-1).status, 'stopped');
  assert.match(archived.at(-1).uploadCleanupWarning, /cleanup request could not resolve/);
  assert.match(f.work.message, /Finished here/);
});
test('Stop during a pause saves the termination and clears its temporary warning after confirmed cleanup', async () => {
  const f = fixture();
  await f.work.initialize();
  f.work.maximum = 1;
  f.work.attachments = [{ id: crypto.randomUUID(), name: 'fixture.jpg', extension: 'jpg', kind: 'image', mime: 'image/jpeg', bytes: 6, sha256: 'a'.repeat(64) }];
  let finishCleanup, cleanups = 0;
  const cleanupStarted = deferred();
  const archived = [];
  f.options.storage.saveChat = async turn => archived.push(structuredClone(turn));
  f.work.subscribe(() => { if (f.work.canStop && f.work.task?.state === 'paused') f.work.stop(); });
  f.options.attachments = { forTask: () => ({
    hasUploads: true,
    prepare: async () => ({ parts: [{ type: 'input_image', file_id: 'file-test' }], fileIds: ['file-test'] }),
    cleanup: async () => { cleanups++; await new Promise(resolve => { finishCleanup = resolve; cleanupStarted.resolve(); }); return true; },
  }) };
  f.work.setPrompt('Prepare the document');
  const running = f.work.run();
  await cleanupStarted.promise;
  assert.equal(f.saved().chat.at(-1).status, 'stopped');
  assert.match(archived.at(-1).uploadCleanupWarning, /not been confirmed/);
  finishCleanup();
  await running;
  assert.equal(cleanups, 1);
  assert.equal(f.calls(), 1);
  assert.equal(archived.at(-1).status, 'stopped');
  assert.equal(archived.at(-1).uploadCleanupWarning, undefined);
  assert.equal(f.saved().chat.at(-1).uploadCleanupWarning, undefined);
  assert.equal(f.work.canContinue, false);
});
test('Finish here reports a local save failure without waiting for network cleanup', async () => {
  const f = fixture();
  await f.work.initialize();
  f.work.maximum = 1;
  f.work.attachments = [{ id: crypto.randomUUID(), name: 'fixture.jpg', extension: 'jpg', kind: 'image', mime: 'image/jpeg', bytes: 6, sha256: 'a'.repeat(64) }];
  const cleanup = deferred(), correctedArchive = deferred();
  const archived = [];
  f.options.storage.saveChat = async turn => {
    archived.push(structuredClone(turn));
    if (turn.status === 'stopped' && !turn.uploadCleanupWarning) correctedArchive.resolve();
  };
  f.options.attachments = { forTask: () => ({
    hasUploads: true,
    prepare: async () => ({ parts: [{ type: 'input_image', file_id: 'file-test' }], fileIds: ['file-test'] }),
    cleanup: () => cleanup.promise,
  }) };
  f.work.setPrompt('Prepare the document');
  await f.work.run();
  const save = f.options.storage.save;
  f.options.storage.save = async () => { throw Error('Fixture storage unavailable'); };
  assert.equal(await f.work.finishHere(), false);
  assert.equal(f.work.busy, false);
  assert.match(f.work.message, /could not be saved locally/);
  assert.match(archived.at(-1).uploadCleanupWarning, /not been confirmed/);
  const correctedWorkspace = deferred();
  f.options.storage.save = async value => { await save(value); correctedWorkspace.resolve(); };
  cleanup.resolve(true);
  await Promise.all([correctedArchive.promise, correctedWorkspace.promise]);
  assert.equal(f.saved().chat.at(-1).status, 'stopped');
  assert.equal(f.saved().chat.at(-1).uploadCleanupWarning, undefined);
  assert.equal(f.calls(), 1);
});
test('a no-search instruction in Expanded also removes earlier web-derived context before dispatch',async()=>{
 const f=fixture();f.options.storage.load=async()=>({previous:[{request:'Research',answer:'PRIOR_WEB_CONTEXT',sourceMode:'expanded'}]});await f.work.initialize();f.work.sourceMode='expanded';f.work.setPrompt('Translate supplied news; do not search the web.');await f.work.review();
 assert.equal(JSON.parse(f.work.preview).source_mode,'provided');assert(!f.work.preview.includes('PRIOR_WEB_CONTEXT'));assert.equal(f.calls(),0);
});
test('standalone use without a note or Calendar creates a Markdown document only after explicit start and keeps result after view unsubscribe', async () => {
  const f = fixture(); await f.work.initialize(); assert.equal(f.calls(), 0); assert.equal(f.keyReads(), 0); assert.equal(f.work.source, null);
  f.work.writeScope='new';
  f.work.setPrompt('Create a welcome document with a Mermaid diagram');
  await f.work.review(); assert.match(f.work.preview, /No existing note/); assert.equal(f.calls(), 0);
  const unsubscribe = f.work.subscribe(() => {}); unsubscribe();
  await f.work.run(); assert.equal(f.calls(), 2); assert.equal(f.keyReads(), 1); assert.match(f.files.get('Welcome.md').text, /```mermaid/);
  assert.equal(f.work.result, 'Created [[Welcome]].'); assert.equal(f.saved().result, f.work.result); assert.equal(f.work.prompt, '');
  assert.equal(f.journals[0].operations[0].status, 'pending'); assert.equal(f.work.history.length, 1);
});
test('Stop during initial draft persistence prevents the first key read, request and file action',async()=>{
 const f=fixture();await f.work.initialize();f.work.setPrompt('Do not start after Stop');let release,entered=false,saves=0;
 f.options.storage.save=async()=>{if(saves++===0){entered=true;await new Promise(r=>{release=r;});}};
 const running=f.work.run();while(!entered)await new Promise(r=>setTimeout(r,1));assert.equal(f.work.canStop,true);f.work.stop();release();await running;
 assert.equal(f.calls(),0);assert.equal(f.keyReads(),0);assert.equal(f.files.size,0);assert.equal(f.work.busy,false);assert.equal(f.work.prompt,'Do not start after Stop');assert.match(f.work.message,/Stopped/);
});
test('a selection reference guides an edit while its scope remains governed by Access',async()=>{
 const f=fixture();await f.host.create('A.md','# Title\nOriginal\nPrivate tail');await f.work.initialize();const file=f.files.get('A.md');
 await f.work.newTask({path:'A.md',selection:{from:8,to:16},selectionVersion:await inputDigest(file.text)});let calls=0;
 f.options.transport=async req=>{calls++;const body=JSON.parse(req.body);if(calls===1){const n=JSON.parse(body.input[0].content).selected_reference;assert.equal(n.text,'Original');return response([{type:'function_call',call_id:'edit',name:'apply_changes',arguments:JSON.stringify({changes:[{reference:n.reference,version:n.version,action:'replace_selection',markdown:'Longer revised text'}]})}]);}return response([{type:'message',role:'assistant',content:[{type:'output_text',text:'Selection updated.'}]}]);};
 f.work.setPrompt('Refine the selection');await f.work.run();assert.equal(file.text,'# Title\nLonger revised text\nPrivate tail');
 assert.equal(f.work.reference.from,8);assert.equal(f.work.chat.at(-1).reference.id,f.work.reference.id);
 assert.deepEqual(f.saved().chat.at(-1).referenceSnapshot,{text:'Original',partial:false});
 await assert.rejects(f.work.readReference(),/reference changed/);
 f.work.removeReference();assert.equal(f.work.reference,null);assert.equal(f.work.source.path,'A.md');
 assert.equal(f.work.canRestoreReference,true);f.work.restoreReference();assert(f.work.reference);
});
test('a key inside a selection can be removed locally without falling back to the full note', async () => {
  const f = fixture(), w = f.work;
  const file = await f.host.create('Study.md', 'sk-' + 'X'.repeat(26));
  await w.initialize();
  await w.newTask({path:file.path, selection:{from:0,to:file.text.length}, selectionVersion:await inputDigest(file.text)});
  w.setPrompt('New topic');
  await assert.rejects(w.estimateRequest(), {kind:'referenceCredential'});
  w.removeReference();
  await w.review();
  assert.equal(JSON.parse(w.preview).current_note.text, undefined);
  assert(!w.preview.includes(file.text));
  assert.equal(f.calls(), 0);
  assert.equal(f.keyReads(), 0);
});

test('Calendar proposal estimates keep invalid folder guidance visible before submission', async () => {
  const f = fixture(), w = f.work;
  await w.initialize();
  w.excluded = '../outside';
  for (const controller of [w.calendarChanges, w.workspaceCalendarChanges]) {
    Object.defineProperty(controller, 'enabled', { value: true, configurable: true });
    await assert.rejects(w.estimateRequest(), {kind:'folders'});
    Object.defineProperty(controller, 'enabled', { value: false, configurable: true });
  }
  assert.equal(f.calls(), 0);
  assert.equal(f.keyReads(), 0);
});

test('a stale selection stops before sending and removing it keeps the draft and defers the note body', async () => {
  const f = fixture(), w = f.work;
  const file = await f.host.create('Study.md', 'First line\nOriginal');
  await w.initialize();
  await w.newTask({ path: file.path, selection: { from: 11, to: 19 }, selectionVersion: await inputDigest(file.text) });
  file.text += '\nNew material';
  w.setPrompt('다른 주제로 넘어갈게요');
  await assert.rejects(w.estimateRequest(), { kind: 'selectionChanged' });
  await w.run();
  assert.equal(w.draftIssue.kind, 'selectionChanged');
  const revision = w.referenceRevision;
  w.removeReference();
  assert.equal(w.draftIssue, undefined);
  assert.equal(w.message, '');
  assert.equal(w.prompt, '다른 주제로 넘어갈게요');
  assert.equal(w.source.path, file.path);
  assert.equal(w.referenceRevision, revision + 1);
  assert((await w.estimateRequest()).estimated > 0);
  await w.review();
  const preview = JSON.parse(w.preview);
  assert.equal(preview.selected_reference, undefined);
  assert.equal(preview.current_note.text, undefined);
  w.restoreReference();
  await assert.rejects(w.estimateRequest(), { kind: 'selectionChanged' });
  await assert.rejects(w.estimateRequest(true), { kind: 'selectionChanged' });
  assert.equal(f.keyReads(), 0);
  assert.equal(f.calls(), 0);
});

test('latest whole note is captured only when explicitly refreshed, then revalidated before sending', async () => {
  const f = fixture(), w = f.work;
  const file = await f.host.create('Study.md', 'Original');
  await w.initialize();
  await w.newTask({ path: file.path, selection: { from: 0, to: 4 }, selectionVersion: await inputDigest(file.text) });
  w.setPrompt('Summarize');
  assert(await w.useWholeNoteReference());
  file.text = 'Revised note';
  await assert.rejects(w.estimateRequest(), { kind: 'noteChanged' });
  assert(await w.useWholeNoteReference());
  assert.equal(await w.readReference(), file.text);
  assert.equal(w.prompt, 'Summarize');
  assert.equal(w.readScope, 'current');
  assert.equal(w.writeScope, 'current');
  assert((await w.estimateRequest()).estimated > 0);
  file.text += ' changed again';
  await w.run();
  assert.equal(w.draftIssue.kind, 'noteChanged');
  assert.equal(f.calls(), 0);
  assert.equal(f.keyReads(), 0);
});

test('an old refresh cannot overwrite a removed selection or attach a replacement file at the same path', async () => {
  for (const replace of [false, true]) {
    const f = fixture(), w = f.work;
    const file = await f.host.create('Note.md', 'Original');
    await w.initialize();
    await w.newTask({ path: file.path, selection: { from: 1, to: 4 }, selectionVersion: await inputDigest(file.text) });
    const ref = w.reference, version = w.referenceRevision, gate = deferred();
    f.host.read = () => gate.promise;
    const pending = w.useWholeNoteReference(ref, version);
    if (replace) await f.host.create('Note.md', 'Replacement');
    else w.removeReference();
    gate.resolve(file.text);
    assert.equal(await pending, false);
    assert.equal(w.reference, replace ? ref : null);
    if (!replace) assert.equal(await w.useWholeNoteReference(ref, version), false);
    assert.equal(f.calls(), 0);
  }
});

test('local preview distinguishes protected and missing references, connected notes, paths and secrets', async () => {
  const f = fixture(), w = f.work;
  const file = await f.host.create('Private/Study.md', 'Original');
  await w.initialize();
  await w.newTask({ path: file.path, selection: { from: 0, to: 4 }, selectionVersion: await inputDigest(file.text) });
  w.excluded = 'Private';
  let reads = 0;
  f.host.read = async file => { reads++; return file.text; };
  await assert.rejects(w.estimateRequest(), { kind: 'referenceExcluded' });
  await assert.rejects(w.useWholeNoteReference(), { kind: 'referenceExcluded' });
  assert.equal(reads, 0);
  w.excluded = '';
  f.files.delete(file.path);
  await assert.rejects(w.estimateRequest(), { kind: 'referenceMissing' });
  w.removeReference();
  await assert.rejects(w.estimateRequest(), { kind: 'sourceMissing' });
  await f.host.create(file.path, 'Original');
  w.excluded = 'Private';
  await assert.rejects(w.estimateRequest(), { kind: 'sourceExcluded' });
  w.excluded = '../outside';
  await assert.rejects(w.estimateRequest(), { kind: 'folders' });
  w.excluded = '';
  w.setPrompt('sk-' + 'X'.repeat(24));
  await assert.rejects(w.estimateRequest(), { kind: 'credential' });
  assert.equal(f.calls(), 0);
  assert.equal(f.keyReads(), 0);
});

test('sending a quote lets the task read before and after it and find another permitted note', async () => {
  const f = fixture();
  const source = await f.host.create('Allowed/Plan.md', '# Before\nEarlier detail\n# Focus\nSelected paragraph\n# After\nLater detail');
  await f.host.create('Allowed/Supplement.md', 'Useful comparison');
  await f.host.create('Allowed/Excluded/Supplement.md', 'Excluded text');
  await f.host.create('Outside/Supplement.md', 'Out of scope text');
  await f.work.initialize();
  f.work.readScope = 'folder';
  f.work.outputFolder = 'Allowed';
  f.work.excluded = 'Allowed/Excluded';
  f.work.mode = 'ask';
  f.work.sourceMode = 'provided';
  await f.work.newTask({ path: source.path });
  assert(f.work.setReference({
    id: crypto.randomUUID(), path: source.path, version: await inputDigest(source.text),
    from: 0, to: source.text.length, firstLine: 1, lastLine: 1, quote: 'Selected paragraph',
  }));
  const call = (name, args) => response([{ type: 'function_call', call_id: name, name, arguments: JSON.stringify(args) }]);
  const result = (body, name) => JSON.parse(body.input.find(item => item.type === 'function_call_output' && item.call_id === name).output);
  const steps = [
    body => {
      const input = JSON.parse(body.input[0].content);
      assert.equal(input.selected_reference.text, 'Selected paragraph');
      assert.equal(input.selected_reference.note_reference, input.current_note.reference);
      assert.equal(input.current_note.text, undefined);
      assert.match(body.instructions, /note_reference.*read_outline or read_notes/);
      return call('read_notes', { notes: [{ reference: input.selected_reference.note_reference, from_line: 1, through_line: 0 }] });
    },
    body => {
      const note = result(body, 'read_notes').notes[0];
      assert.match(note.text, /Earlier detail/);
      assert.match(note.text, /Later detail/);
      return call('search_notes', { query: 'Supplement', limit: 8, offset: 0 });
    },
    body => {
      const matches = result(body, 'search_notes').notes;
      assert.deepEqual(matches.filter(note => note.path.endsWith('/Supplement.md')).map(note => note.path), ['Allowed/Supplement.md']);
      const note = matches.find(note => note.path === 'Allowed/Supplement.md');
      return response([{ type: 'function_call', call_id: 'read-supplement', name: 'read_notes',
        arguments: JSON.stringify({ notes: [{ reference: note.reference, from_line: 1, through_line: 0 }] }) }]);
    },
    body => {
      assert.equal(result(body, 'read-supplement').notes[0].text, 'Useful comparison');
      return response([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Compared the passages.' }] }]);
    },
  ];
  let requests = 0;
  f.options.transport = async req => steps[requests++](JSON.parse(req.body));
  f.work.setPrompt('Check the selected passage against the sections before and after it and the supplement.');
  await f.work.run();
  assert.equal(f.work.result, 'Compared the passages.');
  assert.equal(requests, steps.length);
});
test('an invalid saved selection requires reference review before it can be sent',async()=>{
 const f=fixture();await f.host.create('A.md','Synthetic');f.options.storage.load=async()=>({source:'A.md',selection:{from:0,to:4},selectionVersion:'invalid'});
 await f.work.initialize();assert.equal(f.work.reference.needsReview,true);
 await assert.rejects(f.work.estimateRequest(), { kind: 'review' });
 f.work.setPrompt('Explain');await f.work.run();assert.equal(f.calls(),0);assert.match(f.work.message,/Review this reference/);
 f.work.removeReference();assert.equal(f.work.reference,null);assert.equal(f.work.source.path,'A.md');
});
test('removing a reference removes its draft images and Undo restores them without changing Access',async()=>{
 const f=fixture(), note=await f.host.create('A.md','Reference');
 await f.work.initialize();await f.work.newTask({path:note.path});
 const reference={id:crypto.randomUUID(),path:note.path,version:await inputDigest(note.text),from:0,to:4,firstLine:1,lastLine:1};
 assert(f.work.setReference(reference));f.work.readScope='vault';f.work.writeScope='vault';
 const file={id:crypto.randomUUID(),name:'Reference.png',extension:'png',kind:'image',mime:'image/png',bytes:10,sha256:'a'.repeat(64),referenceId:reference.id};
 f.work.attachments=[file];f.work.followUpAttachments=[{...file,id:crypto.randomUUID()}];
 assert(f.work.setReference({...reference,id:crypto.randomUUID()}));
 assert.equal(f.work.reference.id,reference.id);assert.equal(f.work.attachments.length,1);assert.equal(f.work.followUpAttachments.length,1);
 f.work.removeReference();assert.equal(f.work.reference,null);assert.equal(f.work.attachments.length,0);assert.equal(f.work.followUpAttachments.length,0);
 assert.equal(f.work.source.path,'A.md');assert.equal(f.work.readScope,'vault');assert.equal(f.work.writeScope,'vault');
 f.work.restoreReference();assert.equal(f.work.reference.id,reference.id);assert.equal(f.work.attachments.length,1);assert.equal(f.work.followUpAttachments.length,1);
});
test('removing the reference prevents stale capture and automatic note text on the next send',async()=>{
 const f=fixture(), note=await f.host.create('A.md','Selected text with an independent edit target');
 await f.work.initialize();await f.work.newTask({path:note.path});
 const reference={id:crypto.randomUUID(),path:note.path,version:await inputDigest(note.text),from:0,to:13,firstLine:1,lastLine:1};
 assert(f.work.setReference(reference)); const revision=f.work.referenceRevision;
 f.work.removeReference(); assert.equal(f.work.setReference(reference,revision),false);
 await f.work.persist();
 const saved=structuredClone(f.saved()); const restored=new f.work.constructor({...f.options,storage:{...f.options.storage,load:async()=>saved}});
 await restored.initialize();restored.setPrompt('Use note tools if needed');await restored.review();
 const input=JSON.parse(restored.preview);
 assert.equal(input.selected_reference,undefined);assert.equal(input.current_note.text,undefined);assert.equal(input.current_note.reference,'N1');
 assert.equal(input.permissions.changes,'current');
});
test('Queue preserves each selected reference and its attachments even after the draft reference is removed',async()=>{
 const f=fixture();await f.host.create('A.md','First Second');await f.work.initialize();await f.work.newTask({path:'A.md'});f.work.mode='ask';
 f.work.queueHeld=true;const version=await inputDigest('First Second'), sent=[];
 f.options.attachments={forTask:files=>({prepare:async()=>({parts:files.map(file=>({type:'input_text',text:file.name})),fileIds:[]}),cleanup:async()=>true})};
 f.options.transport=async req=>{
  const body=JSON.parse(req.body),parts=body.input[0].content;
  const source=JSON.parse(Array.isArray(parts)?parts[0].text:parts);
  sent.push({text:source.selected_reference.text,note:source.selected_reference.note_reference,attached:source.attached_files.map(file=>file.name)});
  return response([{type:'message',role:'assistant',content:[{type:'output_text',text:'Done'}]}]);
 };
 for(const [from,to,name] of [[0,5,'First.txt'],[6,12,'Second.txt']]){
  f.work.setReference({id:crypto.randomUUID(),path:'A.md',version,from,to,firstLine:1,lastLine:1});
  f.work.followUpAttachments=[{id:crypto.randomUUID(),name,extension:'txt',kind:'document',mime:'text/plain',bytes:6,sha256:'a'.repeat(64)}];
  f.work.setFollowUpDraft('Explain the reference');assert(await f.work.submitFollowUp('queue'));
 }
 const queued=structuredClone(f.saved().followUps);assert.equal(queued[0].context.reference.from,0);assert.equal(queued[1].context.reference.from,6);
 f.work.removeReference();await f.work.resumeQueue();
 assert.deepEqual(sent,[{text:'First',note:'N1',attached:['First.txt']},{text:'Second',note:'N1',attached:['Second.txt']}]);
 assert.equal(f.work.followUps.length,0);assert.equal(f.work.reference,null);
});
test('a queued reference that changed is held for review before any key read or model request',async()=>{
 const f=fixture(),file=await f.host.create('A.md','Original');await f.work.initialize();await f.work.newTask({path:'A.md'});
 f.work.queueHeld=true;
 f.work.setReference({id:crypto.randomUUID(),path:'A.md',version:await inputDigest(file.text),from:0,to:8,firstLine:1,lastLine:1});
 f.work.setFollowUpDraft('Explain');assert(await f.work.submitFollowUp('queue'));
 file.text='Human revision';await f.work.resumeQueue();
 assert.equal(f.calls(),0);assert.equal(f.keyReads(),0);assert.equal(f.work.followUps[0].status,'review');assert.match(f.work.message,/reference changed/);
});
test('Steer carries an explicit reference and attachment at the next safe request boundary',async()=>{
 const f=fixture(),file=await f.host.create('A.md','Reference phrase');
 await f.work.initialize();await f.work.newTask({path:'A.md'});f.work.mode='ask';
 const first=deferred(),released=deferred();let sent=0,cleanups=0;
 f.options.attachments={forTask:()=>({prepare:async()=>({parts:[{type:'input_image',file_id:'file-steer'}],fileIds:['file-steer']}),cleanup:async()=>{cleanups++;return true;}})};
 f.options.transport=async req=>{
  if(++sent===1){first.resolve();await released.promise;return response([{type:'message',role:'assistant',content:[{type:'output_text',text:'First answer'}]}]);}
  const body=JSON.parse(req.body),last=body.input.filter(item=>item.role==='user').at(-1);
  const reference=JSON.parse(last.content[0].text).selected_reference;
  assert.equal(reference.text,'Reference');
  assert.equal(reference.note_reference,'N1');
  assert.equal(last.content[1].file_id,'file-steer');
  return response([{type:'message',role:'assistant',content:[{type:'output_text',text:'Steered answer'}]}]);
 };
 f.work.setPrompt('Start');const running=f.work.run();await first.promise;
 f.work.setReference({id:crypto.randomUUID(),path:'A.md',version:await inputDigest(file.text),from:0,to:9,firstLine:1,lastLine:1});
 f.work.followUpAttachments=[{id:crypto.randomUUID(),name:'Reference.png',extension:'png',kind:'image',mime:'image/png',bytes:10,sha256:'a'.repeat(64)}];
 f.work.setFollowUpDraft('Use this reference');assert(await f.work.submitFollowUp('steer'));
 f.work.removeReference();released.resolve();await running;
 assert.equal(sent,2);assert.equal(cleanups,1);assert.equal(f.work.followUps.length,0);assert.equal(f.work.result,'Steered answer');
});
test('a Trash-only task exposes immediate Undo after the separate user confirmation',async()=>{
 const f=fixture();await f.host.create('Task A.md','Original A');await f.work.initialize();await f.work.newTask({path:'Task A.md'});f.work.mode='organize';let calls=0;
 f.options.transport=async()=>response(++calls===1?[{type:'function_call',call_id:'trash',name:'propose_trash',arguments:'{"references":["N1"]}'}]:[{type:'message',role:'assistant',content:[{type:'output_text',text:'Awaiting your choice.'}]}]);
 f.work.setPrompt('Propose this note for Trash');await f.work.run();assert.equal(f.work.history.length,0);assert(f.files.has('Task A.md'));await f.work.confirmTrash();assert(!f.files.has('Task A.md'));assert.equal(f.work.history.length,1);assert(f.work.chat.at(-1).actions.some(op=>op.kind==='trash'&&op.path==='Task A.md'));assert(f.saved().chat.at(-1).actions.some(op=>op.kind==='trash'));
 await f.work.undo(f.work.history[0]);assert.equal(f.files.get('Task A.md').text,'Original A');assert.equal(calls,2);
});
test('partially confirmed Trash retains immediate recovery and drops a stale proposal so it can be drafted again',async()=>{
 const f=fixture();await f.host.create('Task A.md','Original A');await f.host.create('Task B.md','Original B');await f.work.initialize();await f.work.newTask({path:'Task A.md'});f.work.mode='organize';f.work.readScope='vault';f.work.writeScope='vault';let calls=0;
 f.options.transport=async()=>response(++calls===1?[{type:'function_call',call_id:'search',name:'search_notes',arguments:'{"query":"Task","limit":4,"offset":0}'}]:calls===2?[{type:'function_call',call_id:'trash',name:'propose_trash',arguments:'{"references":["N1","N2"]}'}]:[{type:'message',role:'assistant',content:[{type:'output_text',text:'Awaiting your choice.'}]}]);
 f.work.setPrompt('Propose both sample notes for Trash');await f.work.run();f.files.get('Task B.md').text+=' Human edit';await f.work.confirmTrash();
 assert(!f.files.has('Task A.md'));assert.equal(f.work.agent.pendingTrash.length,0);assert.equal(f.work.history.length,1);assert.equal(f.work.history[0].status,'interrupted');assert.equal(f.work.chat.at(-1).actions.filter(op=>op.kind==='trash').length,1);
 await f.work.undo(f.work.history[0]);assert.equal(f.files.get('Task A.md').text,'Original A');assert.match(f.files.get('Task B.md').text,/Human edit/);assert.equal(calls,3);
});
test('a secret in a prompt is blocked locally before reading the key or calling OpenAI; draft remains', async () => {
  const f = fixture(); await f.work.initialize(); f.work.setPrompt('sk-proj-' + 'Z'.repeat(40));
  await f.work.run(); assert.equal(f.calls(), 0); assert.equal(f.keyReads(), 0); assert.match(f.work.message, /possible API key/); assert.match(f.work.prompt, /sk-proj/);
});
test('draft/result restoration is local, retains existing keys and does not silently retarget work to another note', async () => {
  const f = fixture(); await f.host.create('A.md', 'A'); await f.host.create('B.md', 'B');
  f.options.storage.load = async () => ({ prompt: 'Keep my draft', source: 'A.md', result: 'Existing answer', mode: 'ask' });
  await f.work.initialize(); f.work.bind({ path: 'B.md' }); assert.equal(f.work.source.path, 'A.md'); assert.equal(f.work.nextSource.path, 'B.md');
  assert.equal(f.work.result, 'Existing answer'); assert.equal(f.work.prompt, 'Keep my draft'); assert.equal(f.calls(), 0); assert.equal(f.keyReads(), 0);
  await f.work.newTask(f.work.nextSource); assert.equal(f.work.source.path, 'B.md'); assert.equal(f.work.previous[0].answer, 'Existing answer');
});
test('Stop changes to Stopping once, preserves a paid response and blocks its file proposal without retry', async () => {
 const f=fixture();await f.work.initialize();let finish,calls=0;
 f.options.transport=async()=>{calls++;return await new Promise(resolve=>{finish=resolve;});};
 f.work.setPrompt('Create a sample note');const pending=f.work.run();while(!finish)await new Promise(r=>setTimeout(r,1));
 assert.equal(f.work.canStop,true);f.work.stop();assert.equal(f.work.stopping,true);assert.equal(f.work.canStop,false);f.work.stop();
 finish(response([{type:'message',role:'assistant',content:[{type:'output_text',text:'Returned answer retained.'}]},{type:'function_call',call_id:'late',name:'create_note',arguments:'{"path":"Late.md","markdown":"# Do not execute"}'}]));await pending;
 assert.equal(calls,1);assert.equal(f.files.size,0);assert.equal(f.work.result,'Returned answer retained.');assert.equal(f.saved().result,f.work.result);assert.equal(f.work.busy,false);assert.equal(f.work.stopping,false);
 f.options.transport=async()=>{calls++;return response([{type:'message',role:'assistant',content:[{type:'output_text',text:'Next task completed.'}]}]);};
 f.work.setPrompt('A fresh request');await f.work.run();assert.equal(calls,2);assert.equal(f.work.result,'Next task completed.');
});
test('All actions restores without changing the separately saved read/write scope or reading a key',async()=>{
 const f=fixture();f.options.storage.load=async()=>({mode:'all',readScope:'folder',writeScope:'current',outputFolder:'Study',maximum:2});await f.work.initialize();
 assert.equal(f.work.mode,'all');assert.equal(f.work.readScope,'folder');assert.equal(f.work.writeScope,'current');assert.equal(f.work.outputFolder,'Study');assert.equal(f.work.maximum,2);assert.equal(f.keyReads(),0);assert.equal(f.calls(),0);
});
test('finite task pause continues without duplicate writes, keeps the original scope and updates one chat turn',async()=>{
 const f=fixture();await f.work.initialize();f.work.writeScope='new';f.work.maximum=1;f.work.setPrompt('Create the sample document');await f.work.run();
 assert.equal(f.work.canContinue,true);assert.equal(f.work.settingsLocked,true);assert.equal(f.files.size,1);assert.equal(f.work.chat.length,1);assert.equal(f.work.chat[0].status,'paused');
 const oldModel=f.work.model.model;await f.work.setModel({model:'another-model'});assert.equal(f.work.model.model,oldModel);
 const requests=f.calls();await f.work.continueTask();assert.equal(f.calls(),requests);
 f.work.maximum='none';await f.work.continueTask();assert.equal(f.calls(),2);assert.equal(f.files.size,1);assert.equal(f.work.canContinue,false);assert.equal(f.work.chat.length,1);assert.equal(f.work.chat[0].status,'completed');assert.equal(f.work.chat[0].requests,2);assert.equal(f.work.chat[0].actions.length,1);
 assert.equal(f.work.chat[0].request,'Create the sample document');assert.match(f.work.chat[0].answer,/Created/);
});
test('invalid custom draft sends nothing and retains question and prior key',async()=>{
 const f=fixture();await f.work.initialize();f.work.customMaximum='0';f.work.setPrompt('Keep this question');await f.work.run();assert.equal(f.calls(),0);assert.equal(f.keyReads(),0);assert.equal(f.files.size,0);assert.equal(f.work.prompt,'Keep this question');assert.match(f.work.limitProblem,/positive whole/);
});
test('Stop during continuation checkpoint saving prevents any additional provider request',async()=>{
 const f=fixture();await f.work.initialize();f.work.writeScope='new';f.work.maximum=1;f.work.setPrompt('Create one sample');await f.work.run();assert(f.work.canContinue);
 let release,entered=false;const gate=new Promise(resolve=>{release=resolve;}),save=f.options.storage.save;f.options.storage.save=async value=>{entered=true;await gate;await save(value);};f.work.maximum='none';const continuing=f.work.continueTask();while(!entered)await new Promise(r=>setTimeout(r,1));f.work.stop();release();await continuing;
 assert.equal(f.calls(),1);assert.equal(f.work.canContinue,false);assert.equal(f.work.busy,false);assert.match(f.work.message,/Stopped/);
});
test('no-count and custom settings restore locally; full chat archive is separate from bounded previews',async()=>{
 const f=fixture(),archives=new Map();f.options.storage.load=async()=>({maximum:'none',prompt:'Saved draft',result:'Existing answer',lastRequest:'Earlier question'});
 f.options.storage.saveChat=async turn=>archives.set(turn.id,structuredClone(turn));f.options.storage.loadChat=async id=>structuredClone(archives.get(id));
 await f.work.initialize();assert.equal(f.work.maximum,'none');assert.equal(f.keyReads(),0);assert.equal(f.work.chat.length,1);
 const turn=f.work.chat[0];turn.answer='x'.repeat(50000);await f.options.storage.saveChat(turn);await f.work.persist();assert.equal(f.saved().chat[0].answer.length,16000);assert.equal(f.saved().chat[0].answerTruncated,true);assert.equal(archives.get(turn.id).answer.length,50000);
 turn.answer='preview';turn.answerTruncated=true;await f.work.loadFullChat(turn.id);assert.equal(f.work.chat[0].answer.length,50000);assert.equal(f.calls(),0);
});
test('saved token/model usage survives reload and resaving without granting continuation authority',async()=>{
 const f=fixture();f.options.storage.load=async()=>({result:'Saved answer',lastRequest:'Question',maximum:'none',taskUsage:{requests:12,state:'paused',model:'gpt-6-luna',usage:{input:100,output:40,reasoning:12}}});await f.work.initialize();
 assert.equal(f.work.task.requests,12);assert.equal(f.work.task.modelId,'gpt-6-luna');assert.deepEqual(f.work.task.usage,{input:100,output:40,reasoning:12});assert.equal(f.work.canContinue,false);assert.equal(f.calls(),0);assert.equal(f.keyReads(),0);await f.work.persist();assert.equal(f.saved().taskUsage.usage.output,40);assert.equal(f.saved().taskUsage.model,'gpt-6-luna');
});


test('Current note migration stays strict and hides creation tools even when a provider asks to create',async()=>{
 const f=fixture();f.options.storage.load=async()=>({mode:'all',readScope:'current',writeScope:'current',outputFolder:'',prompt:'Keep my draft',previous:[{request:'Earlier',answer:'Kept'}]});await f.work.initialize();
 assert.equal(f.work.writeScope,'current');assert.equal(f.work.title,'No note attached');assert.equal(f.work.prompt,'Keep my draft');assert.equal(f.keyReads(),0);
 const original=f.options.transport;f.options.transport=async request=>{const body=JSON.parse(request.body);for(const name of ['create_note','create_folder','save_generated_file'])assert(!body.tools.some(tool=>tool.name===name));return original(request);};
 await f.work.run();assert.equal(f.files.size,0);assert.equal(f.work.chat.at(-1).actions.length,0);assert(f.work.task.events.some(event=>event.kind==='blocked'));assert.equal(f.work.previous[0].answer,'Kept');
});

test('New documents is explicit, persists locally and advertises creation without granting existing-note edits',async()=>{
 const f=fixture();f.options.storage.load=async()=>({writeScope:'new',readScope:'current',outputFolder:'Output'});await f.work.initialize();assert.equal(f.work.writeScope,'new');assert.equal(f.work.title,'New documents');assert.equal(f.calls(),0);assert.equal(f.keyReads(),0);
 await f.work.review();assert.equal(JSON.parse(f.work.preview).permissions.changes,'new');assert.equal(JSON.parse(f.work.preview).permissions.output_folder,'Output');
 let seen=false;f.options.transport=async request=>{const body=JSON.parse(request.body);assert(body.tools.some(tool=>tool.name==='create_note'));seen=true;return response([{type:'message',role:'assistant',content:[{type:'output_text',text:'No file change needed.'}]}]);};
 f.work.setPrompt('Answer only');await f.work.run();assert(seen);assert.equal(f.saved().writeScope,'new');assert.equal(f.files.size,0);
});


test('a generated file does not suppress a permitted current-note summary edit',async()=>{
 const f=fixture();await f.host.create('Current.md','Original');await f.work.initialize();await f.work.newTask({path:'Current.md'});
 f.options.generated={stage:async()=>[{id:crypto.randomUUID(),name:'chart.png',extension:'png',bytes:1,sha256:'a'.repeat(64)}]};let calls=0,version;
 f.options.transport=async request=>{const body=JSON.parse(request.body);assert(!body.tools.some(tool=>tool.name==='save_generated_file'));calls++;
  if(calls===1){version=JSON.parse(body.input[0].content).current_note.version;return response([{type:'image_generation_call',id:'chart',result:'AA==',status:'completed'},{type:'message',role:'assistant',content:[{type:'output_text',text:'Chart prepared.'}]}]);}
  if(calls===2)return response([{type:'function_call',call_id:'append',name:'apply_changes',arguments:JSON.stringify({changes:[{reference:'N1',version,action:'append',markdown:'Requested text summary.'}]})}]);
  return response([{type:'message',role:'assistant',content:[{type:'output_text',text:'Appended the summary.'}]}]);};
 f.work.maximum=3;f.work.setPrompt('Generate a chart and append a text summary to the attached note');await f.work.run();assert.equal(calls,3);assert.equal(f.work.task.state,'completed');assert(f.files.get('Current.md').text.includes('Requested text summary.'));assert.equal(f.files.size,1);assert.equal(f.work.chat.at(-1).actions.length,1);
});

test('a partial file-only reply preserves the editable draft and attachment selection',async()=>{
 for(const status of ['incomplete','completed']){
  const f=fixture();await f.work.initialize();const file={id:crypto.randomUUID(),name:'source.txt',extension:'txt',kind:'document',mime:'text/plain',bytes:6,sha256:'a'.repeat(64)};
  f.options.attachments={forTask:()=>({prepare:async()=>({parts:[{type:'input_text',text:'Sample'}],fileIds:[]}),cleanup:async()=>true})};f.work.attachments=[file];
  f.options.generated={stage:async()=>[{id:crypto.randomUUID(),name:'chart.png',extension:'png',bytes:1,sha256:'b'.repeat(64)}]};let calls=0;
  f.options.transport=async()=>{calls++;return{status:200,text:JSON.stringify({status,output:[{type:'image_generation_call',id:'chart',result:'AA==',status:'completed'}]})};};
  f.work.maximum=1;f.work.setPrompt('Generate and save a chart file');await f.work.run();assert.equal(calls,1);assert.equal(f.work.task.text,'');assert.equal(f.work.task.generated.length,1);
  assert.equal(f.work.prompt,status==='incomplete'?'Generate and save a chart file':'');assert.equal(f.work.attachments.length,status==='incomplete'?1:0);assert.equal(f.work.task.state,status==='incomplete'?'failed':'completed');
 }
});


test('pure file requests and text-only replies never inspect a writable target or add a paid follow-up',async()=>{
 for(const fileReply of [false,true]){
  const f=fixture();await f.host.create('Current.md','Original');await f.work.initialize();await f.work.newTask({path:'Current.md'});let enumerations=0,lookups=0,calls=0;const files=f.host.files;
  f.host.files=()=>{enumerations++;return files();};f.host.isCurrentNote=()=>{lookups++;return true;};
  f.options.generated={stage:async()=>[{id:crypto.randomUUID(),name:'chart.png',extension:'png',bytes:1,sha256:'a'.repeat(64)}]};
  f.options.transport=async()=>{calls++;return response(fileReply?[{type:'image_generation_call',id:'chart',result:'AA==',status:'completed'}]:[{type:'message',role:'assistant',content:[{type:'output_text',text:'Plain answer.'}]}]);};
  f.work.maximum=1;f.work.setPrompt(fileReply?'Generate and save a chart file':'Answer this question only');await f.work.run();
  assert.equal(f.work.task.state,'completed');assert.equal(calls,1);assert.equal(lookups,0);assert.equal(enumerations,1);assert.equal(f.files.get('Current.md').text,'Original');
 }
});

test('a current-note edit already completed before generation is not requested again',async()=>{
 const f=fixture();await f.host.create('Current.md','Original');await f.work.initialize();await f.work.newTask({path:'Current.md'});let calls=0;
 f.options.generated={stage:async()=>[{id:crypto.randomUUID(),name:'chart.png',extension:'png',bytes:1,sha256:'a'.repeat(64)}]};
 f.options.transport=async request=>{calls++;if(calls===1){const version=JSON.parse(JSON.parse(request.body).input[0].content).current_note.version;return response([{type:'function_call',call_id:'edit-first',name:'apply_changes',arguments:JSON.stringify({changes:[{reference:'N1',version,action:'append',markdown:'Summary once.'}]})}]);}return response([{type:'image_generation_call',id:'chart',result:'AA==',status:'completed'}]);};
 f.work.maximum=2;f.work.setPrompt('Append a summary to the current note and generate a chart');await f.work.run();assert.equal(calls,2);assert.equal(f.work.task.state,'completed');assert.equal(f.files.get('Current.md').text.split('Summary once.').length-1,1);
});

test('file-only results retain their output folder and original request across rebind and a new task',async()=>{
 const f=fixture();await f.host.create('Notes/Current.md','Original');await f.work.initialize();await f.work.newTask({path:'Notes/Current.md'});f.work.outputFolder='Chosen output';
 f.options.generated={stage:async()=>[{id:crypto.randomUUID(),name:'chart.png',extension:'png',bytes:1,sha256:'a'.repeat(64)}]};f.options.transport=async()=>response([{type:'image_generation_call',id:'chart',result:'AA==',status:'completed'}]);
 f.work.setPrompt('Generate a chart file');await f.work.run();assert.equal(f.work.result,'');assert.equal(f.work.hasResult,true);assert.equal(f.work.prompt,'');
 f.work.bind({path:'Notes/Current.md'});assert.equal(f.work.outputFolder,'Chosen output');f.work.bind({path:'Other.md'});assert.equal(f.work.source.path,'Notes/Current.md');assert.equal(f.work.outputFolder,'Chosen output');
 await f.work.newTask({path:'Notes/Current.md'});assert.equal(f.work.previous.at(-1).request,'Generate a chart file');assert.equal(f.work.previous.at(-1).answer,'');assert.equal(f.work.outputFolder,'Chosen output');
});

test('partially delivered generated files keep the request and selected inputs even with a completed response',async()=>{
 for(const text of ['', 'Some results are ready.']){
  const f=fixture();await f.work.initialize();f.work.writeScope='new';const file={id:crypto.randomUUID(),name:'source.txt',extension:'txt',kind:'document',mime:'text/plain',bytes:6,sha256:'a'.repeat(64)};f.work.attachments=[file];
  f.options.attachments={forTask:()=>({prepare:async()=>({parts:[{type:'input_text',text:'Sample'}],fileIds:[]}),cleanup:async()=>true})};let staged=0;
  f.options.generated={stage:async()=>{if(staged++===1)throw Error('Synthetic second-file delivery failure');return[{id:crypto.randomUUID(),name:'first.png',extension:'png',bytes:1,sha256:'b'.repeat(64)}];}};
  f.options.transport=async()=>response([{type:'image_generation_call',id:'first',result:'AA==',status:'completed'},{type:'image_generation_call',id:'second',result:'AA==',status:'completed'},...(text?[{type:'message',role:'assistant',content:[{type:'output_text',text}]}]:[])]);
  f.work.maximum=1;f.work.setPrompt('Generate two chart images');await f.work.run();assert.equal(f.work.task.state,'completed');assert.equal(f.work.task.generated.length,1);assert.equal(f.work.task.fileWarnings.length,1);assert.equal(f.work.prompt,'Generate two chart images');assert.equal(f.work.attachments.length,1);
 }
});


test('non-string saved scope values cannot masquerade as selected permissions',async()=>{
 const f=fixture();f.options.storage.load=async()=>({mode:['all'],readScope:['vault'],writeScope:['new']});await f.work.initialize();assert.equal(f.work.mode,'edit');assert.equal(f.work.readScope,'current');assert.equal(f.work.writeScope,'current');assert.equal(f.calls(),0);assert.equal(f.keyReads(),0);
});


test('generated-file follow-ups fulfill explicit put and Korean note-placement requests',async()=>{
 for(const request of ['Generate a chart and put its summary in the current note','차트를 만들고 현재 노트에 요약을 넣어 줘','차트를 만들고 현재 노트에 요약을 저장해']){
  const f=fixture();await f.host.create('Current.md','Original');await f.work.initialize();await f.work.newTask({path:'Current.md'});let calls=0,version;
  f.options.generated={stage:async()=>[{id:crypto.randomUUID(),name:'chart.png',extension:'png',bytes:1,sha256:'a'.repeat(64)}]};
  f.options.transport=async req=>{calls++;if(calls===1){version=JSON.parse(JSON.parse(req.body).input[0].content).current_note.version;return response([{type:'image_generation_call',id:'chart',result:'AA==',status:'completed'}]);}if(calls===2)return response([{type:'function_call',call_id:'write-summary',name:'apply_changes',arguments:JSON.stringify({changes:[{reference:'N1',version,action:'append',markdown:'Requested summary.'}]})}]);return response([{type:'message',role:'assistant',content:[{type:'output_text',text:'Summary added.'}]}]);};
  f.work.maximum=3;f.work.setPrompt(request);await f.work.run();assert.equal(calls,3,request);assert.equal(f.work.task.state,'completed');assert(f.files.get('Current.md').text.includes('Requested summary.'));
 }
});


test('opening the first note connects it despite earlier no-note answers and an unsent draft',async()=>{
 const f=fixture();await f.host.create('Economic news.md','DOCUMENT_MARKER');f.options.storage.load=async()=>({source:null,prompt:'Opened it',lastRequest:'Add a chart',result:'No note attached',mode:'all',readScope:'current',writeScope:'current',outputFolder:'Chosen output'});await f.work.initialize();
 f.work.bind({path:'Economic news.md'});assert.equal(f.work.source.path,'Economic news.md');assert.equal(f.work.nextSource,null);assert.equal(f.work.prompt,'Opened it');assert.equal(f.work.result,'No note attached');assert.equal(f.work.outputFolder,'Chosen output');
 await f.work.review();assert.equal(JSON.parse(f.work.preview).current_note.text,'DOCUMENT_MARKER');assert.equal(f.calls(),0);assert.equal(f.keyReads(),0);
});

test('explicit note connection preserves work and scopes; browsing alone does not retarget an attached note',async()=>{
 const f=fixture();await f.host.create('A.md','A');await f.host.create('B.md','B');await f.work.initialize();await f.work.newTask({path:'A.md'});f.work.outputFolder='Chosen output';f.work.setPrompt('Keep this draft');
 f.work.bind({path:'B.md'});assert.equal(f.work.source.path,'A.md');assert.equal(f.work.nextSource.path,'B.md');
 assert.equal(f.work.attachNote(f.work.nextSource),true);assert.equal(f.work.source.path,'B.md');assert.equal(f.work.outputFolder,'Chosen output');assert.equal(f.work.prompt,'Keep this draft');assert.equal(f.work.writeScope,'current');assert.equal(f.work.readScope,'current');assert.equal(f.calls(),0);
});

test('running and paused tasks keep their note; queued first-note connection remains explicit after completion',async()=>{
 const f=fixture();await f.host.create('A.md','A');await f.work.initialize();let finish;
 f.options.transport=async()=>await new Promise(resolve=>{finish=resolve;});f.work.setPrompt('Answer a question');const running=f.work.run();while(!finish)await new Promise(resolve=>setTimeout(resolve,1));
 f.work.bind({path:'A.md'});assert.equal(f.work.source,null);assert.equal(f.work.attachNote({path:'A.md'}),false);
 finish(response([{type:'message',role:'assistant',content:[{type:'output_text',text:'Answer.'}]}]));await running;assert.equal(f.work.source,null);assert.equal(f.work.nextSource.path,'A.md');assert.equal(f.work.result,'Answer.');await f.work.initialize();f.work.bind(f.work.nextSource);assert.equal(f.work.source,null);assert.equal(f.work.attachNote(f.work.nextSource),true);
 const g=fixture();await g.host.create('A.md','A');await g.work.initialize();g.work.maximum=1;g.work.setPrompt('Read');g.options.transport=async()=>response([{type:'function_call',call_id:'read',name:'search_notes',arguments:JSON.stringify({query:'A',limit:1,offset:0})}]);await g.work.run();assert(g.work.canContinue);g.work.bind({path:'A.md'});assert.equal(g.work.source,null);await g.work.finishHere();assert.equal(g.work.source,null);assert.equal(g.work.attachNote(g.work.nextSource),true);
});

async function outsideFolder() {
  const f = fixture();
  await f.host.create('Study/Old.md', 'Old note');
  await f.host.create('Work.md', 'New note');
  await f.work.initialize();
  f.work.bind({ path: 'Study/Old.md' });
  f.work.readScope = f.work.writeScope = 'folder';
  f.work.setPrompt('Keep this draft');
  f.work.bind({ path: 'Work.md' });
  return f;
}

test('Use opened note explains the folder boundary and changes the target only on explicit approval', async () => {
  const f = await outsideFolder(), w = f.work;
  assert.equal(w.attachNote(w.nextSource), false);
  assert.match(w.message, /Study/);
  assert.equal(w.noteAccess(w.nextSource.path).kind, 'read-folder');
  const choice = w.noteGuide(w.nextSource).choice;
  assert.equal(w.source.path, 'Study/Old.md');
  assert.equal(w.readScope, 'folder');
  assert.equal(w.writeScope, 'folder');
  assert.equal(f.calls(), 0);
  assert(choice.apply());
  assert.equal(w.source.path, 'Work.md');
  assert.equal(w.nextSource, null);
  assert.equal(w.readScope, 'current');
  assert.equal(w.writeScope, 'current');
  assert.equal(w.outputFolder, 'Study');
  assert.equal(w.prompt, 'Keep this draft');
  assert.equal(choice.apply(), false);
  await w.review();
  const preview = JSON.parse(w.preview);
  assert.equal(preview.current_note.text, 'New note');
  assert.equal(preview.permissions.changes, 'current');
  assert.equal(preview.permissions.data, 'current');
  await w.persist();
  assert.equal(f.saved().source, 'Work.md');
  assert.equal(f.saved().readScope, 'current');
  assert.equal(f.saved().writeScope, 'current');
  assert.equal(f.calls(), 0);
  assert.equal(f.keyReads(), 0);
  assert.equal(f.journals.length, 0);
});

test('after accepting the switch the next model input and reviewed write both target the new note', async () => {
  const f = await outsideFolder(), w = f.work;
  await w.setReviewEdits(true);
  assert(w.noteGuide(w.nextSource).choice.apply());
  w.maximum = 2;
  let requests = 0;
  f.options.transport = async req => {
    const body = JSON.parse(req.body);
    if (++requests === 1) {
      const {current_note:note, permissions} = JSON.parse(body.input[0].content);
      assert.equal(note.path, 'Work.md');
      assert.equal(note.text, 'New note');
      assert.equal(permissions.changes, 'current');
      assert(!req.body.includes('Old note'));
      return response([{type:'function_call',name:'apply_changes',call_id:'edit-new-target',
        arguments:JSON.stringify({changes:[{reference:'N1',version:note.version,action:'replace',markdown:'Reviewed edit'}]})}]);
    }
    return response([{type:'message',role:'assistant',content:[{type:'output_text',text:'Edited.'}]}]);
  };
  const pending = nextEditReview(w);
  const done = w.run();
  const proposal = await Promise.race([pending,done.then(() => null)]);
  assert(proposal, w.message);
  assert.equal(proposal.changes[0].path,'Work.md');
  assert.equal(f.files.get('Work.md').text,'New note');
  assert(w.decideEditReview(proposal.id,'approve'));
  await done;
  assert.equal(requests,2);
  assert.equal(f.files.get('Work.md').text,'Reviewed edit');
  assert.equal(f.files.get('Study/Old.md').text,'Old note');
});

test('switching notes resolves a stale reference without replacing the draft or silently changing folder access', async () => {
  for (const keep of [false, true]) {
    const f = await outsideFolder(), w = f.work;
    await f.host.create('Study/Next.md', 'New text');
    w.bind({ path: 'Study/Next.md' });
    const ref = { id: crypto.randomUUID(), path: w.source.path, version: 'a'.repeat(64), from: 0, to: 4, firstLine: 1, lastLine: 1 };
    assert(w.setReference(ref));
    const image = { id: crypto.randomUUID(), name: 'Page.png', extension: 'png', kind: 'image', mime: 'image/png',
      bytes: 10, sha256: 'a'.repeat(64), referenceId: ref.id };
    const other = { ...image, name: 'Other.png', id: crypto.randomUUID(), referenceId: undefined };
    w.attachments = [image, other];
    const choice = w.noteGuide(w.nextSource).choice;
    assert.equal(choice.scopeChoice, false);
    assert.equal(choice.previous.id, ref.id);
    assert(choice.apply(!keep));
    assert.equal(w.source.path, 'Study/Next.md');
    assert.equal(w.nextSource, null);
    assert.equal(w.prompt, 'Keep this draft');
    assert.equal(w.readScope, 'folder');
    assert.equal(w.writeScope, 'folder');
    assert.deepEqual(w.attachments, keep ? [image, other] : [other]);
    if (keep) await assert.rejects(w.estimateRequest(), {kind:'selectionChanged'});
    else {
      assert.equal(w.reference, null);
      await w.review();
      assert.equal(JSON.parse(w.preview).current_note.text, 'New text');
      assert.equal(w.canRestoreReference, true);
    }
    assert.equal(f.calls(), 0);
    assert.equal(f.keyReads(), 0);
  }
});

test('a stale note dialog cannot remove a new reference or its images even on an allowed path', async () => {
  for (const change of [
    (f, ref) => f.work.setReference({...ref, id: crypto.randomUUID(), from: 1}),
    f => { f.files.get('Work.md').identity = {}; },
    f => { f.work.attachments.push({ id: crypto.randomUUID() }); },
    f => { f.work.excluded = 'Work.md'; },
    f => { f.work.busy = true; },
  ]) {
    const f = await outsideFolder(), w = f.work;
    w.readScope = 'vault';
    const ref = {id:crypto.randomUUID(),path:w.source.path,version:'a'.repeat(64),from:0,to:4,firstLine:1,lastLine:1};
    assert(w.setReference(ref));
    const choice = w.noteGuide(w.nextSource).choice;
    assert.equal(choice.edit, false);
    assert.equal(choice.scopeChoice, false);
    change(f, ref);
    const before = w.reference;
    assert.equal(choice.apply(true), false);
    assert.equal(w.reference, before);
    assert.equal(w.source.path, 'Study/Old.md');
    assert.equal(w.writeScope, 'folder');
    assert.equal(f.calls(), 0);
  }
});

test('switching notes cannot replace a hidden draft reference while a queued message is being edited', async () => {
  const {work:w} = await outsideFolder();
  w.readScope = 'vault';
  const ref = {id:crypto.randomUUID(),path:w.source.path,version:'a'.repeat(64),from:0,to:4,firstLine:1,lastLine:1};
  w.setReference(ref);
  const id = crypto.randomUUID();
  w.followUps = [{ id, text: 'Follow up', status: 'review', context: { reference: null, attachments: [] },
    access: { signature: 'saved', target: w.source.path, read: 'vault', write: 'folder' } }];
  assert(w.editFollowUp(id));
  assert.equal(w.reference, null);
  assert.equal(w.attachNote(w.nextSource), false);
  assert.match(w.noteSwitchBlock, /Queue/);
  w.closeFollowUpEdit();
  assert.equal(w.noteGuide(w.nextSource).choice.previous.id, ref.id);
  assert.equal(w.prompt, 'Keep this draft');
});

test('a folder switch can remove the prior selection with one explicit choice, keeping Ask only', async () => {
  const f = await outsideFolder(), w = f.work;
  w.mode = 'ask';
  w.setReference({ id: crypto.randomUUID(), path: w.source.path, version: 'a'.repeat(64), from: 0, to: 4, firstLine: 1, lastLine: 1 });
  const choice = w.noteGuide(w.nextSource).choice;
  assert(choice.scopeChoice && choice.previous && !choice.edit);
  assert(choice.apply(true));
  assert.equal(w.readScope, 'current');
  assert.equal(w.writeScope, 'folder');
  assert.equal(w.mode, 'ask');
  assert.equal(w.reference, null);
  assert.equal(w.source.path, 'Work.md');
  assert.equal(w.prompt, 'Keep this draft');
  assert.equal(f.calls(), 0);
});

test('the folder guide looks up only its target once on open and once on confirmation', async () => {
  const f = await outsideFolder(), w = f.work;
  const lookups = [];
  f.host.file = path => { lookups.push(path); return f.files.get(path); };
  f.host.files = () => assert.fail('do not enumerate the vault');
  f.host.read = () => assert.fail('do not read contents');
  const { access, choice } = w.noteGuide(w.nextSource);
  assert.equal(access.kind, 'read-folder');
  assert.deepEqual(lookups, ['Work.md']);
  assert(choice.edit);
  assert(choice.apply());
  assert.deepEqual(lookups, ['Work.md', 'Work.md']);
  assert.equal(f.calls(), 0);
});

test('folder restrictions on editing are separate from reading, including for a connected note', async () => {
  const { work: w } = await outsideFolder();
  w.readScope = 'vault';
  assert(w.attachNote(w.nextSource));
  assert.equal(w.noteAccess(w.source.path).kind, 'write-folder');
  assert.equal(w.writeScope, 'folder');
  assert(w.noteGuide(w.source).choice.apply());
  assert.equal(w.noteAccess(w.source.path).kind, 'edit');
  assert.equal(w.readScope, 'current');
  assert.equal(w.writeScope, 'current');
  assert.equal(w.outputFolder, 'Study');
});

test('fixing attached-note access preserves a different pending note, drafts and explicit reference', async () => {
  const {work:w,host} = await outsideFolder();
  w.readScope = 'vault';
  assert(w.attachNote(w.nextSource));
  await host.create('Study/Another.md','Another');
  w.bind({path:'Study/Another.md'});
  const reference = {id:crypto.randomUUID(),path:'Study/Another.md',version:'a'.repeat(64),from:0,to:7,firstLine:1,lastLine:1};
  assert(w.setReference(reference));
  const previous = w.reference;
  assert(w.noteGuide(w.source).choice.apply());
  assert.equal(w.reference,previous);
  assert.equal(w.source.path,'Work.md');
  assert.equal(w.nextSource.path,'Study/Another.md');
  assert.equal(w.prompt,'Keep this draft');
});

test('a current-note choice preserves Ask only and New documents restrictions', async () => {
  for (const [mode, write, kind] of [['ask','folder','ask'], ['edit','new','new']]) {
    const {work:w} = await outsideFolder();
    w.mode = mode;
    w.writeScope = write;
    assert(w.noteGuide(w.nextSource).choice.apply());
    assert.equal(w.readScope, 'current');
    assert.equal(w.writeScope, write);
    assert.equal(w.mode, mode);
    assert.equal(w.noteAccess(w.source.path).kind, kind);
    assert.equal(w.noteGuide(w.source).choice, null);
  }
});

test('a stale note choice never overrides exclusions, a changed target, settings or a running task', async () => {
  for (const change of [
    f => { f.work.excluded = 'Work.md'; },
    f => { f.work.bind({path:'Another.md'}); },
    f => { f.work.writeScope = 'new'; },
    f => { f.work.busy = true; },
    f => { f.work.agent = {pendingTrash:[{}]}; },
    f => { f.files.delete('Work.md'); },
    f => { f.files.get('Work.md').identity = {}; },
    f => { f.work.library.active = 'other-chat'; },
  ]) {
    const f = await outsideFolder(), w = f.work;
    const choice = w.noteGuide(w.nextSource).choice;
    change(f);
    assert.equal(choice.apply(), false);
    assert.equal(w.readScope, 'folder');
    assert.equal(w.source.path, 'Study/Old.md');
    assert.equal(f.calls(), 0);
  }
});

test('excluded or missing notes have no scope shortcut and checking access reads no contents', async () => {
  const f = await outsideFolder(), w = f.work;
  f.host.read = () => assert.fail('guide must not read notes');
  f.host.file = path => f.files.get(path);
  f.host.files = () => assert.fail('guide must not enumerate the vault');
  w.excluded = 'Work.md';
  assert.equal(w.noteAccess(w.nextSource.path).kind, 'protected');
  assert.equal(w.noteGuide(w.nextSource).choice, null);
  assert.equal(w.noteAccess('.obsidian/hidden.md').kind, 'protected');
  w.excluded = '';
  f.files.delete('Work.md');
  assert.equal(w.noteAccess(w.nextSource.path).kind, 'missing');
  assert.equal(w.noteGuide(w.nextSource).choice, null);
});

test('explicit chat-without-note choice is retained and source selection obeys read exclusions',async()=>{
 const f=fixture();await f.host.create('A.md','A');await f.host.create('Private/B.md','B');await f.work.initialize();f.work.excluded='Private';assert.equal(f.work.attachNote(null),true);
 f.work.bind({path:'A.md'});assert.equal(f.work.source,null);assert.equal(f.work.nextSource.path,'A.md');assert.equal(f.work.autoAttachNote,false);assert.equal(f.work.attachNote({path:'Private/B.md'}),false);
 assert(f.work.availableNotes().some(note=>note.path==='A.md'));assert(!f.work.availableNotes().some(note=>note.path==='Private/B.md'));
 assert.equal(f.work.attachNote({path:'A.md'}),true);assert.equal(f.work.autoAttachNote,true);await f.work.persist();assert.equal(f.saved().autoAttachNote,true);
});

test('a removed attached note fails locally before key access or a provider request',async()=>{
 const f=fixture();await f.host.create('Gone.md','Original');await f.work.initialize();await f.work.newTask({path:'Gone.md'});f.files.delete('Gone.md');f.work.setPrompt('Read my note');await f.work.run();assert.equal(f.calls(),0);assert.equal(f.keyReads(),0);assert.match(f.work.message,/attached note is unavailable/);assert.equal(f.work.prompt,'Read my note');
});


test('failed restoration keeps the original record and blocks automatic saves and sends',async()=>{
 const f=fixture();await f.host.create('A.md','A');f.options.storage.load=async()=>{throw Error('Unreadable original');};let saves=0;f.options.storage.save=async()=>{saves++;};await f.work.initialize();f.work.bind({path:'A.md'});await f.work.newTask({path:'A.md'});f.work.setPrompt('Read');await f.work.run();await assert.rejects(f.work.persist(),/original work record/);assert.equal(saves,0);assert.equal(f.calls(),0);assert.equal(f.work.source,null);assert(f.work.settingsLocked);
});

test('a missing saved note remains identifiable and cannot silently bind another note',async()=>{
 const f=fixture();await f.host.create('Other.md','OTHER');f.options.storage.load=async()=>({source:'Missing.md',prompt:'Revise original'});await f.work.initialize();f.work.bind({path:'Other.md'});assert.equal(f.work.source.path,'Missing.md');await f.work.run();assert.equal(f.calls(),0);assert.equal(f.keyReads(),0);assert.match(f.work.message,/attached note is unavailable/);assert.equal(f.work.prompt,'Revise original');
});

test('changing scope after a blocked connection does not silently attach that note on Send',async()=>{
 const f=fixture();await f.host.create('Outside.md','NOT_PREVIEWED');await f.work.initialize();f.work.outputFolder='Allowed';f.work.readScope='folder';f.work.bind({path:'Outside.md'});assert.equal(f.work.source,null);f.work.readScope='current';f.work.setPrompt('Answer');await f.work.review();assert(!JSON.parse(f.work.preview).current_note.reference);let input;f.options.transport=async req=>{input=JSON.parse(JSON.parse(req.body).input[0].content);return response([{type:'message',role:'assistant',content:[{type:'output_text',text:'Answer'}]}]);};await f.work.run();assert(!input.current_note.reference);assert(!JSON.stringify(input).includes('NOT_PREVIEWED'));assert.equal(f.work.source,null);
});

test('a late preview for note A cannot replace the current preview after connecting note B',async()=>{
 const f=fixture();await f.host.create('A.md','A');await f.host.create('B.md','B');await f.work.initialize();f.work.attachNote({path:'A.md'});let release;const read=f.host.read;f.host.read=async file=>file.path==='A.md'?await new Promise(r=>{release=()=>r('A');}):read(file);const first=f.work.review();while(!release)await new Promise(r=>setTimeout(r,1));f.work.attachNote({path:'B.md'});await f.work.review();release();await first;assert.equal(JSON.parse(f.work.preview).current_note.text,'B');assert.equal(f.calls(),0);
});

test('New task retains its selected folder and keeps an out-of-scope browsed note pending',async()=>{
 const f=fixture();await f.host.create('Allowed/A.md','A');await f.host.create('Outside.md','B');await f.work.initialize();await f.work.newTask({path:'Allowed/A.md'});f.work.readScope='folder';f.work.writeScope='folder';f.work.outputFolder='Allowed';f.work.bind({path:'Outside.md'});await f.work.newTask();assert.equal(f.work.source.path,'Allowed/A.md');assert.equal(f.work.outputFolder,'Allowed');assert.equal(f.work.nextSource.path,'Outside.md');await f.work.newTask({path:'Outside.md'});assert.equal(f.work.source.path,'Allowed/A.md');assert.equal(f.work.outputFolder,'Allowed');
});

test('pending Trash proposals survive first-note browsing until an explicit new task',async()=>{
 const f=fixture();await f.host.create('A.md','A');await f.work.initialize();f.work.agent={pendingTrash:[{reference:'N1',title:'Pending review',version:'v'}]};const agent=f.work.agent;f.work.bind({path:'A.md'});await f.work.initialize();assert.equal(f.work.source,null);assert.equal(f.work.agent,agent);assert.equal(f.work.attachNote({path:'A.md'}),false);await f.work.newTask();assert.equal(f.work.agent,null);assert.equal(f.work.source,null);assert.equal(f.work.nextSource.path,'A.md');
});


test('an unfinished selection cannot become a request source',async()=>{
 const f=fixture();await f.host.create('A.md','PRIVATE REMAINDER');await f.work.initialize();const source={path:'A.md',selection:{from:0,to:5}};assert.equal(f.work.attachNote(source),false);await f.work.newTask(source);assert.equal(f.work.source,null);assert.equal(f.calls(),0);assert.match(f.work.message,/selection is not ready/);
});


test('the first note defaults to its parent folder without replacing an explicit root choice',async()=>{
 const f=fixture();await f.host.create('Notes/A.md','A');await f.host.create('Private/B.md','B');await f.work.initialize();f.work.bind({path:'Notes/A.md'});assert.equal(f.work.outputFolder,'Notes');f.work.readScope='folder';assert.deepEqual(f.work.availableNotes().map(n=>n.path),['Notes/A.md']);
 const g=fixture();await g.host.create('Notes/A.md','A');await g.work.initialize();g.work.setOutputFolder('');g.work.bind({path:'Notes/A.md'});assert.equal(g.work.outputFolder,'');await g.work.persist();assert.equal(g.saved().outputFolderChosen,true);
 const h=fixture();await h.host.create('Notes/A.md','A');h.options.storage.load=async()=>({source:null,outputFolder:''});await h.work.initialize();h.work.bind({path:'Notes/A.md'});assert.equal(h.work.outputFolder,'','legacy saved folders remain unchanged');
});

test('separate archive or recovery listing errors do not lock a valid restored draft',async()=>{
 for(const area of ['archive','history']){
  const f=fixture();f.options.storage.load=async()=>({source:null,prompt:'Saved draft',result:'Paid answer'});if(area==='archive')f.options.storage.saveChat=async()=>{throw Error('Archive unavailable');};else f.options.storage.history=async()=>{throw Error('Recovery listing unavailable');};await f.work.initialize();assert.equal(f.work.prompt,'Saved draft');assert.equal(f.work.result,'Paid answer');assert.equal(f.work.settingsLocked,false);await f.work.persist();assert.equal(f.saved().prompt,'Saved draft');assert.equal(f.calls(),0);
 }
});


test('a save requested before restoration waits for the original draft and never overwrites a failed read',async()=>{
 for(const broken of [false,true]){
  const f=fixture();let release;f.options.storage.load=async()=>await new Promise((resolve,reject)=>{release=()=>broken?reject(Error('Unreadable')):resolve({prompt:'ORIGINAL_DRAFT',result:'PAID_ANSWER'});});const saving=f.work.persist();const failed=broken?assert.rejects(saving,/original work record/):null;await Promise.resolve();assert.equal(f.saved(),undefined);assert(f.work.settingsLocked);release();if(broken){await failed;assert.equal(f.saved(),undefined);}else{await saving;assert.equal(f.saved().prompt,'ORIGINAL_DRAFT');assert.equal(f.saved().result,'PAID_ANSWER');}
 }
});

test('Open preserves a pending choice even when the active note or its selection differs',async()=>{
 const f=fixture();await f.host.create('A.md','A');await f.host.create('B.md','B');await f.work.initialize();f.work.attachNote({path:'A.md'});f.work.bind({path:'B.md'});f.work.bind({path:'A.md'},false,true);assert.equal(f.work.nextSource.path,'B.md');assert.equal(f.work.source.path,'A.md');
 const g=fixture();await g.host.create('B.md','B');await g.work.initialize();g.work.busy=true;g.work.bind({path:'B.md'});g.work.busy=false;g.work.bind({path:'B.md',selection:{from:0,to:1},selectionVersion:'0'.repeat(64)},false,true);assert.equal(g.work.source,null);assert.equal(g.work.nextSource.selection,undefined);
});

async function waitForWorkspace(predicate) {
  for (let i = 0; i < 80 && !predicate(); i++) await new Promise(resolve => setTimeout(resolve, 1));
  assert(predicate(), 'The workspace did not reach the expected checkpoint');
}
const fixtureAnswer = value => response([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: value }] }]);

test('follow-ups dispatch in order as distinct tasks and are saved before sending', async () => {
  const f = fixture(), calls = [];
  let release;
  await f.work.initialize();
  f.options.transport = async req => {
    const input = JSON.parse(JSON.parse(req.body).input[0].content);
    calls.push(input.request);
    if (calls.length === 1) return await new Promise(resolve => { release = resolve; });
    assert.equal(f.saved().followUps[0].status, 'sending');
    assert.equal(f.saved().followUps[0].text, input.request);
    assert.equal(input.attached_files.length, 0);
    return fixtureAnswer(input.request);
  };
  f.work.setPrompt('First task');
  const first = f.work.run();
  await waitForWorkspace(() => !!release);
  for (const message of ['Second task', 'Third task']) {
    f.work.setFollowUpDraft(message);
    assert.equal(await f.work.submitFollowUp('queue'), true);
  }
  assert.deepEqual(calls, ['First task']);
  assert.equal(f.work.prompt, 'First task');
  release(fixtureAnswer('First task'));
  await first;
  assert.deepEqual(calls, ['First task', 'Second task', 'Third task']);
  assert.deepEqual(f.work.chat.map(turn => turn.request), calls);
  assert.deepEqual(f.work.followUps, []);
  assert(f.saved().chat.every(turn => Number.isSafeInteger(turn.durationMs) && turn.activity.length));
});

test('Stop holds the queue across reload and an explicit resume preserves a separate draft and files', async () => {
  const f = fixture(), calls = [];
  let release;
  await f.work.initialize();
  f.work.setFollowUpDefault('steer');
  f.options.transport = async req => {
    const input = JSON.parse(JSON.parse(req.body).input[0].content);
    calls.push(input.request);
    assert.equal(input.attached_files.length, 0);
    if (calls.length === 1) return await new Promise(resolve => { release = resolve; });
    return fixtureAnswer('Queued result');
  };
  f.work.setPrompt('Original task');
  const running = f.work.run();
  await waitForWorkspace(() => !!release);
  f.work.setFollowUpDraft('Saved follow-up');
  assert(await f.work.submitFollowUp('queue'));
  f.work.stop();
  release(fixtureAnswer('Paid answer kept'));
  await running;
  assert.deepEqual(calls, ['Original task']);
  f.work.setPrompt('Separate unsent draft');
  const file = { id: crypto.randomUUID(), name: 'separate.txt', extension: 'txt', kind: 'document', mime: 'text/plain', bytes: 6, sha256: 'b'.repeat(64) };
  f.work.attachments = [file];
  await f.work.persist();
  const saved = f.saved();
  const reopened = new AiWorkspace({ ...f.options, storage: { ...f.options.storage, load: async () => saved } });
  await reopened.initialize();
  assert.equal(reopened.followUpDefault, 'steer');
  assert.equal(reopened.queueHeld, true);
  assert.equal(reopened.followUps[0].text, 'Saved follow-up');
  assert.equal(calls.length, 1);
  await reopened.resumeQueue();
  assert.deepEqual(calls, ['Original task', 'Saved follow-up']);
  assert.equal(reopened.prompt, 'Separate unsent draft');
  assert.deepEqual(reopened.attachments, [file]);
  assert.equal(reopened.followUps.length, 0);
});

test('restored sending messages and changed note access require review before any dispatch', async () => {
  const f = fixture();
  await f.host.create('A.md', 'A');
  await f.host.create('B.md', 'B');
  await f.work.initialize();
  assert(f.work.attachNote({ path: 'A.md' }));
  f.work.pauseQueue();
  f.work.setFollowUpDraft('Work on A');
  assert(await f.work.submitFollowUp('queue'));
  assert(f.work.attachNote({ path: 'B.md' }));
  await f.work.resumeQueue();
  assert(f.work.queueHeld);
  assert.match(f.work.queueMessage, /confirm its note/);
  assert.equal(f.keyReads(), 0);
  const saved = f.saved();
  saved.followUps[0].status = 'sending';
  const reopened = new AiWorkspace({ ...f.options, storage: { ...f.options.storage, load: async () => saved } });
  await reopened.initialize();
  assert.equal(reopened.followUps[0].status, 'review');
  await reopened.resumeQueue();
  assert.equal(f.keyReads(), 0);
});

test('a steer awaiting local persistence is held for review if Stop wins the race', async () => {
  const f = fixture();
  let release, releaseSave, calls = 0;
  await f.work.initialize();
  const save = f.options.storage.save;
  let blocking = true;
  f.options.storage.save = async value => {
    if (blocking && value.followUps.some(entry => entry.status === 'steer-pending')) {
      blocking = false;
      await new Promise(resolve => { releaseSave = resolve; });
    }
    await save(value);
  };
  f.options.transport = async () => {
    calls++;
    return await new Promise(resolve => { release = resolve; });
  };
  f.work.setPrompt('Original task');
  const running = f.work.run();
  await waitForWorkspace(() => !!release);
  f.work.setFollowUpDraft('Redirect this task');
  const steering = f.work.submitFollowUp('steer');
  await waitForWorkspace(() => !!releaseSave);
  f.work.stop();
  releaseSave();
  release(fixtureAnswer('Original paid result'));
  await steering;
  await running;
  assert.equal(calls, 1);
  assert.equal(f.work.followUps[0].status, 'review');
  assert.equal(f.work.followUps[0].text, 'Redirect this task');
  assert.deepEqual(f.work.chat[0].steers, []);
});

test('pasted text is stored locally and can form an explicit request within its source restriction', async () => {
  const f = fixture();
  const text = 'Do not browse the web. ' + 'Long clipboard text. '.repeat(2000);
  let paste, addedText, calls = 0;
  f.options.attachments = {
    add: async file => {
      addedText = await file.text();
      paste = { id: crypto.randomUUID(), name: file.name, extension: 'txt', kind: 'document', mime: 'text/plain', bytes: file.size, sha256: 'a'.repeat(64) };
      return paste;
    },
    forTask: (files, pastedTextIsRequest) => {
      assert.equal(files.length, 1);
      assert.deepEqual(files[0].pastedText, { providedOnly: true });
      assert(pastedTextIsRequest);
      return { prepare: async () => ({ parts: [{ type: 'input_file', file_id: 'synthetic-text' }], fileIds: [] }), cleanup: async () => true };
    },
  };
  f.options.transport = async req => {
    calls++;
    const body = JSON.parse(req.body);
    assert(!body.tools.some(tool => tool.type === 'web_search'));
    const input = JSON.parse(body.input[0].content[0].text);
    assert.match(input.request, /message supplied as pasted text/);
    assert.equal(input.source_mode, 'provided');
    return fixtureAnswer('Used the pasted text');
  };
  await f.work.initialize();
  await f.work.addPastedText(text);
  assert.equal(addedText, text);
  assert.equal(f.work.prompt, '');
  assert.equal(f.work.hasDraft, true);
  assert.equal(f.keyReads(), 0);
  assert.equal(calls, 0);
  const saved = f.saved();
  const reopened = new AiWorkspace({ ...f.options, storage: { ...f.options.storage, load: async () => saved } });
  await reopened.initialize();
  assert.deepEqual(reopened.attachments, [paste]);
  await reopened.run();
  assert.equal(calls, 1);
  assert.equal(reopened.chat[0].attachments[0].name, 'Pasted text.txt');
  assert.equal(reopened.attachments.length, 0);
});

test('conversation folders and archives keep drafts, queues, transcripts and note connections isolated', async () => {
  const f = fixture(), sidecars = new Map(), archivedTurns = new Map();
  f.options.storage.load = async () => ({ prompt: 'Legacy unsent draft', source: 'A.md', result: 'Legacy reply', lastRequest: 'Legacy question' });
  f.options.storage.loadConversation = async id => structuredClone(sidecars.get(id));
  f.options.storage.saveConversation = async (id, state) => sidecars.set(id, structuredClone(state));
  f.options.storage.saveChat = async turn => archivedTurns.set(turn.id, structuredClone(turn));
  await f.host.create('A.md', 'First note');
  await f.host.create('B.md', 'Second note');
  await f.work.initialize();
  const inbox = f.work.library.active;
  assert.equal(f.work.activeConversation.name, 'Previous conversations');
  assert.equal(f.work.chat[0].answer, 'Legacy reply');
  f.work.pauseQueue();
  f.work.setFollowUpDraft('First chat only');
  assert(await f.work.submitFollowUp('queue'));
  assert(await f.work.changeFolder(null, 'Study'));
  const folder = f.work.library.folders[0].id;
  assert(await f.work.changeConversation(inbox, { folderId: folder, pinned: true, name: 'Older work' }));
  assert(await f.work.createConversation(folder));
  const other = f.work.library.active;
  assert.notEqual(other, inbox);
  assert(f.work.attachNote({ path: 'B.md' }));
  assert.equal(f.work.prompt, '');
  assert.deepEqual(f.work.chat, []);
  assert.deepEqual(f.work.followUps, []);
  f.options.transport = async req => {
    assert(!req.body.includes('Legacy question'));
    return fixtureAnswer('Second thread only');
  };
  f.work.setPrompt('Second task');
  await f.work.run();
  assert.equal(archivedTurns.get(f.work.chat[0].id).conversationId, other);
  assert(await f.work.changeConversation(other, { archived: true }));
  assert.equal(f.work.library.active, inbox);
  assert.equal(f.work.source.path, 'A.md');
  assert.equal(f.work.prompt, 'Legacy unsent draft');
  assert.equal(f.work.chat[0].answer, 'Legacy reply');
  assert.equal(f.work.followUps[0].text, 'First chat only');
  assert.equal(f.work.queueHeld, true);
  assert(!await f.work.openConversation(other));
  const saved = f.saved();
  const reopened = new AiWorkspace({ ...f.options, storage: { ...f.options.storage, load: async () => saved } });
  await reopened.initialize();
  assert(await reopened.changeConversation(other, { archived: false }));
  assert(await reopened.openConversation(other));
  assert.equal(reopened.chat[0].answer, 'Second thread only');
  assert.equal(reopened.source.path, 'B.md');
  assert(await reopened.removeFolder(folder));
  assert(reopened.library.conversations.every(conversation => conversation.folderId === null));
  assert.equal(archivedTurns.size, 2);
});

test('a failed conversation read keeps the active draft and its saved transcript', async () => {
  const f = fixture();
  const states = new Map();
  f.options.storage.saveConversation = async (id, state) => states.set(id, structuredClone(state));
  f.options.storage.loadConversation = async () => { throw Error('Synthetic read failure'); };
  await f.work.initialize();
  const previous = f.work.library.active;
  assert(await f.work.createConversation());
  const current = f.work.library.active;
  f.work.setPrompt('Keep this draft');
  assert(!await f.work.openConversation(previous));
  assert.equal(f.work.library.active, current);
  assert.equal(f.work.prompt, 'Keep this draft');
  assert.equal(f.saved().prompt, 'Keep this draft');
  assert.equal(f.keyReads(), 0);
});

test('a saved compaction is reused only in the same conversation with matching access', async () => {
  const f = fixture(), bodies = [];
  await f.work.initialize();
  f.work.mode = 'ask';
  const compaction = { type: 'compaction', id: 'cmp_scoped', encrypted_content: 'opaque-session-context' };
  f.options.transport = async req => {
    bodies.push(JSON.parse(req.body));
    return bodies.length === 1 ? response([compaction, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Original conversation answer' }] }])
      : fixtureAnswer('Fresh result');
  };
  f.work.setPrompt('Context before compaction');
  await f.work.run();
  const saved = f.saved();
  assert.equal(saved.contextCheckpoint.item.encrypted_content, compaction.encrypted_content);
  assert.equal(saved.chat[0].answer, 'Original conversation answer');
  const reopened = new AiWorkspace({ ...f.options, storage: { ...f.options.storage, load: async () => saved } });
  await reopened.initialize();
  reopened.setPrompt('Continue this conversation');
  await reopened.run();
  assert.equal(bodies[1].input[0].encrypted_content, compaction.encrypted_content);
  assert(bodies[1].input.some(item => item.content === 'Original conversation answer'));
  reopened.readScope = 'folder';
  reopened.setPrompt('New access scope');
  await reopened.run();
  assert(!JSON.stringify(bodies[2].input).includes('opaque-session-context'));
  assert(!JSON.stringify(bodies[2].input).includes('Original conversation answer'));
  assert(await reopened.createConversation());
  reopened.setAutoCompact(false);
  reopened.setPrompt('Another conversation');
  await reopened.run();
  assert.equal(bodies[3].context_management, undefined);
  assert(!JSON.stringify(bodies[3].input).includes('opaque-session-context'));
  assert.equal(f.saved().autoCompact, false);
});

test('auto-scroll defaults on for older workspaces and a change while working survives reopening', async () => {
  const f = fixture();
  f.options.storage.load = async () => ({ prompt: 'Saved draft', result: 'Saved answer' });
  await f.work.initialize();
  assert.equal(f.work.autoScrollChat, true);

  f.work.busy = true;
  assert.equal(f.work.canChangeAutoScrollChat, true);
  await f.work.setAutoScrollChat(false);
  assert.equal(f.saved().autoScrollChat, false);

  const reopened = new AiWorkspace({ ...f.options, storage: { ...f.options.storage, load: async () => f.saved() } });
  await reopened.initialize();
  assert.equal(reopened.autoScrollChat, false);
  assert.equal(reopened.prompt, 'Saved draft');
  assert.equal(reopened.result, 'Saved answer');
  assert.equal(f.calls(), 0);
  assert.equal(f.keyReads(), 0);
});

test('a failed auto-scroll preference save restores the checkbox and keeps queued saves on the prior value', async () => {
  const f = fixture(), started = deferred(), resume = deferred();
  await f.work.initialize();
  const save = f.options.storage.save;
  const written = [];
  f.options.storage.save = async value => {
    written.push(value.autoScrollChat);
    if (written.length === 1) {
      started.resolve();
      await resume.promise;
      throw Error('Preference could not be saved');
    }
    await save(value);
  };

  const toggled = f.work.setAutoScrollChat(false);
  await started.promise;
  assert.equal(f.work.canChangeAutoScrollChat, false);
  assert.equal(f.work.autoScrollChatChecked, false);
  assert.equal(f.work.autoScrollChat, true);
  f.work.setPrompt('Keep this draft');
  const draft = f.work.persist();
  resume.resolve();

  await assert.rejects(toggled, /Preference could not be saved/);
  await draft;
  assert.deepEqual(written, [false, true]);
  assert.equal(f.work.canChangeAutoScrollChat, true);
  assert.equal(f.work.autoScrollChatChecked, true);
  assert.equal(f.saved().prompt, 'Keep this draft');
  assert.equal(f.saved().autoScrollChat, true);
});

test('changing the attached document carries user directions into the next task and through a saved conversation', async () => {
  const f = fixture();
  const a = await f.host.create('Studies/First.md', 'First document');
  const b = await f.host.create('Studies/Second.md', '8');
  const c = await f.host.create('Studies/Third.md', '10');
  const instruction = '폴란드어 숫자는 어떻게 읽는지도 폴란드어로 괄호 치고 적어줘';
  const followUp = '지금 선택된 문서에서도 해';
  let first = true;
  f.options.transport = async request => {
    const body = JSON.parse(request.body), input = JSON.parse(body.input[0].content);
    if (first) { first = false; return fixtureAnswer('PRIVATE_FIRST_DOCUMENT_ANSWER'); }
    assert.equal(input.permissions.data, 'current');
    assert.equal(input.permissions.changes, 'current');
    assert(input.recent_user_requests.some(row => row.request === instruction));
    assert.equal(input.current_note.path, b.path);
    assert(!request.body.includes('PRIVATE_FIRST_DOCUMENT_ANSWER'));
    if (!body.input.some(item => item.type === 'function_call_output')) {
      return response([{ type: 'function_call', call_id: 'edit-new-note', name: 'apply_changes', arguments: JSON.stringify({
        changes: [{ reference: 'N1', version: input.current_note.version, action: 'replace', markdown: '8 (osiem)' }],
      }) }]);
    }
    return fixtureAnswer('Updated the selected document.');
  };
  await f.work.initialize();
  await f.work.newTask({ path: a.path });
  f.work.readScope = 'current'; f.work.writeScope = 'current';
  f.work.setPrompt(instruction); await f.work.run();
  assert(f.work.attachNote({ path: b.path }));
  f.work.setPrompt(followUp); await f.work.run();
  assert.equal(b.text, '8 (osiem)');
  assert.equal(a.text, 'First document');

  const saved = structuredClone(f.saved());
  const reopened = new AiWorkspace({ ...f.options, storage: { ...f.options.storage, load: async () => saved } });
  await reopened.initialize();
  assert(reopened.attachNote({ path: c.path }));
  reopened.model = { model: 'gpt-6.1-sol', effort: 'low' };
  reopened.setSourceMode('provided');
  reopened.setPrompt('이 문서에도 적용해');
  await reopened.review();
  const data = JSON.parse(reopened.preview);
  assert(data.recent_user_requests.some(row => row.request === instruction));
  assert(data.recent_user_requests.some(row => row.request === followUp));
  assert.equal(data.current_note.path, c.path);
  assert(!JSON.stringify(data).includes('PRIVATE_FIRST_DOCUMENT_ANSWER'));
  assert(await reopened.createConversation());
  reopened.setPrompt('A new task');
  await reopened.review();
  assert(!reopened.preview.includes(instruction));
});

for (const scope of ["folder", "vault"]) {
  test("Send searches the " + scope + " and edits an allowed note when the previous attachment is missing", async () => {
    const f = fixture();
    const inside = await f.host.create("Studies/Seven Target.md", "Existing in-folder draft.");
    const outside = await f.host.create("Other/Seven Target.md", "Existing other-folder draft.");
    const excluded = await f.host.create("Studies/Excluded/Seven Target.md", "Excluded content.");
    const goal = scope === "folder" ? inside : outside;
    const prompt = "Read the existing target and append a new set.";
    f.options.storage.load = async () => ({ source: "Studies/Old.md", prompt, outputFolder: "Studies",
      mode: "all", readScope: scope, writeScope: scope, excluded: "Studies/Excluded" });
    const responses = [];
    const call = (id, name, args) => response([{ type: "function_call", call_id: id, name, arguments: JSON.stringify(args) }]);
    const getOutput = (body, id) => JSON.parse(body.input.find(item => item.type === "function_call_output" && item.call_id === id).output);
    f.options.transport = async request => {
      const body = JSON.parse(request.body);
      responses.push(body);
      if (responses.length === 1) {
        const input = JSON.parse(body.input[0].content);
        assert.equal(input.request, prompt);
        assert.equal(input.current_note.reference, undefined);
        assert.match(input.current_note.note, /search_notes/);
        assert.equal(input.permissions.data, scope);
        assert.equal(input.permissions.changes, scope);
        return call("search", "search_notes", { query: "Seven Target", limit: 8, offset: 0 });
      }
      if (responses.length === 2) {
        const hits = getOutput(body, "search").notes;
        assert.deepEqual(hits.map(note => note.path).sort(), scope === "folder" ? [inside.path] : [outside.path, inside.path]);
        return call("read", "read_notes", { notes: [{ reference: hits.find(note => note.path === goal.path).reference, from_line: 1, through_line: 0 }] });
      }
      if (responses.length === 3) {
        const note = getOutput(body, "read").notes[0];
        assert.equal(note.path, goal.path);
        return call("write", "apply_changes", { changes: [{ reference: note.reference, version: note.version, action: "append", markdown: "New synthetic section." }] });
      }
      return response([{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Updated the requested note." }] }]);
    };
    await f.work.initialize();
    f.work.bind({ path: "Studies/Spare.md" });
    await f.work.review();
    assert(JSON.parse(f.work.preview).current_note.note.includes("search_notes"));
    await f.work.run();
    assert(responses.length >= 4);
    assert.equal(f.work.chat.at(-1).status, "completed");
    assert.match(goal.text, /New synthetic section/);
    assert.equal((scope === "folder" ? outside : inside).text, scope === "folder" ? "Existing other-folder draft." : "Existing in-folder draft.");
    assert.equal(excluded.text, "Excluded content.");
    assert.equal(f.work.chat.at(-1).sourcePath, "");
  });
}

const receiptId = 'resp_accepted_android_fixture';
const backgroundReply = (status, output, id = receiptId) => ({
  status: 200, text: JSON.stringify({ object: 'response', id, status, output }),
});
const backgroundText = text => [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }];
const backgroundCreate = [{ type: 'function_call', name: 'create_note', call_id: 'save-once',
  arguments: JSON.stringify({ path: 'Recovered.md', markdown: 'Recovered exactly once.' }) }];

function recoveryFixture() {
  const f = fixture(), turns = new Map(), posts = [], lookups = [], cancellations = [];
  let enabled = false;
  f.options.appVisible = () => true;
  f.options.storage.saveChat = async turn => { turns.set(turn.id, structuredClone(turn)); };
  f.options.storage.loadChat = async id => structuredClone(turns.get(id));
  f.options.storage.load = async () => f.saved() ?? null;
  f.options.androidRecovery = { enabled: () => enabled, setEnabled: value => { enabled = value; }, access: {
    wait: async () => {},
    retrieve: async id => { lookups.push(id); throw Error('Controlled interruption'); },
    cancel: async id => { cancellations.push(id); return backgroundReply('cancelled'); },
  } };
  f.options.transport = async req => {
    const body = JSON.parse(req.body); posts.push(body);
    assert.equal(body.store, false);
    if (body.background) {
      assert.equal(body.stream, false);
      return backgroundReply('queued');
    }
    return response(backgroundText('Regular mode.'));
  };
  return { ...f, turns, posts, lookups, cancellations, access: f.options.androidRecovery.access };
}

function appSwitchFixture() {
  const f = recoveryFixture();
  let visible = true, online = true, enabled = false;
  f.options.androidRecovery.appSwitch = { enabled: () => enabled, setEnabled: next => { enabled = next; } };
  f.options.appVisible = () => visible;
  f.options.appOnline = () => online;
  return { ...f, visible: () => visible, show: value => { visible = value; f.work.appVisibilityChanged(value); },
    network: value => { online = value; if (online) f.work.resumeAfterAppSwitch(); } };
}

function whenCompleted(work) {
  return new Promise(resolve => {
    const check = () => {
      if (work.busy || work.task?.state !== 'completed') return;
      unsubscribe();
      resolve();
    };
    const unsubscribe = work.subscribe(check);
    check();
  });
}

test('thirteen pending Android status checks can still deliver one late answer without resending', { timeout: 5000 }, async t => {
  const f = recoveryFixture();
  const started = Date.now();
  let now = started;
  t.mock.method(Date, 'now', () => now);
  const { diagnostics } = diagnosticFixture();
  t.after(() => diagnostics.dispose());
  f.options.diagnostics = diagnostics;
  const pending = deferred(), release = deferred(), samples = [];
  f.access.wait = async delay => {
    samples.push(f.work.task.responseProgress);
    if (f.lookups.length === 13) { pending.resolve(); await release.promise; }
    now += delay;
  };
  f.access.retrieve = async id => {
    const check = f.lookups.push(id);
    now += 320;
    return check <= 13 ? backgroundReply(check < 3 ? 'queued' : 'in_progress')
      : backgroundReply('completed', backgroundText('The late answer arrived.'));
  };
  await f.work.initialize();
  f.work.setResponseRecovery(true);
  await f.work.setModel({ model: 'gpt-6.2-sol', effort: 'max' });
  f.work.maximum = 'none';
  f.work.setPrompt('Answer after a long wait.');
  const sending = f.work.run();
  await pending.promise;
  assert.equal(f.work.canCheckLater, true);
  assert.equal(f.work.task.state, 'running');
  assert.equal(f.work.result, '');
  assert.equal(f.work.task.requests, 1);
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].reasoning.effort, 'max');
  assert.equal(samples.length, 14);
  assert(samples.at(-1).elapsedMs > samples[0].elapsedMs);
  for (const [i, sample] of samples.entries()) {
    assert.equal(sample.requestNumber, 1);
    assert.equal(sample.status, i < 3 ? 'queued' : 'in_progress');
    assert.equal(sample.checks, i);
    assert(Number.isFinite(sample.elapsedMs) && sample.elapsedMs >= 0);
    assert(!JSON.stringify(sample).includes(receiptId));
  }
  release.resolve();
  await sending;
  assert.equal(f.work.task.state, 'completed');
  assert.equal(f.work.canCheckLater, false);
  assert.equal(f.work.task.responseProgress, undefined);
  assert.equal(f.work.result, 'The late answer arrived.');
  assert.equal(f.work.chat.at(-1).answer, f.work.result);
  assert.equal(f.saved().backgroundResponseReceipts, undefined);
  assert.equal(f.posts.length, 1);
  assert.deepEqual(f.lookups, Array(14).fill(receiptId));
  assert.deepEqual(f.cancellations, []);
  const log = await diagnostics.copyReport({ turn: f.work.chat.at(-1).id });
  const report = exportedReport(log);
  const statuses = report.events.filter(e => e.stage === 'response_lookup' && e.action === 'status' && e.evidence === 'verified_reply');
  assert.equal(statuses.length, 15);
  for (const [i, event] of statuses.entries()) {
    assert.equal(event.requestNumber, 1);
    assert.equal(event.count, i);
    assert.equal(event.outcome, i < 14 ? 'waiting' : 'ok');
    assert.equal(event.providerStatus, i < 3 ? 'queued' : i < 14 ? 'in_progress' : 'completed');
    assert.equal(event.remoteConfirmed, true);
    assert(Number.isFinite(event.elapsedMs) && event.elapsedMs >= 0);
  }
  assert.equal(report.automaticRetries, 0);
  assert.equal(report.manualContinuations, 0);
  assert.equal(report.lastResponseState.providerStatus, 'completed');
  assert.equal(report.lastResponseState.elapsedMs, now - started);
  assert.equal(report.lastFailure, undefined);
  assert(!log.includes(receiptId) && !log.includes('The late answer arrived.'));
});

test('Check later stops only the wait and survives app return even when automatic continuation is on', { timeout: 5000 }, async () => {
  const f = appSwitchFixture(), waiting = deferred();
  f.access.wait = async (_delay, signal) => {
    waiting.resolve();
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
  };
  f.access.retrieve = async id => {
    f.lookups.push(id);
    return backgroundReply('completed', backgroundText('One saved answer.'));
  };
  await f.work.initialize();
  f.work.setResponseRecovery(true);
  f.work.setAppSwitchContinuation(true);
  f.work.maximum = 1;
  f.work.setPrompt('Check later at the request limit.');
  assert.equal(f.work.canCheckLater, false);
  const sending = f.work.run();
  await waiting.promise;
  const turn = f.work.chat.at(-1);
  assert.equal(f.work.canCheckLater, true);
  f.work.checkLater(); f.work.checkLater();
  f.show(false); f.show(true);
  await sending;
  f.network(true); f.show(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.work.task.waitingForAppReturn, false);
  assert.equal(f.work.task.state, 'paused');
  assert.equal(f.work.canCheckLater, false);
  assert.equal(f.work.canResumeWithLimit, true);
  assert.equal(f.work.task.resumeAction.label, 'Check response');
  assert.deepEqual(f.saved().backgroundResponseReceipts, [{ turnId: turn.id, responseId: receiptId, requestNumber: 1 }]);
  assert.deepEqual(f.lookups, []);
  assert.deepEqual(f.cancellations, []);
  await Promise.all([f.work.continueTask(), f.work.continueTask()]);
  assert.equal(f.work.result, 'One saved answer.');
  assert.equal(f.work.task.state, 'completed');
  assert.equal(f.work.chat.at(-1).id, turn.id);
  assert.equal(f.saved().backgroundResponseReceipts, undefined);
  assert.deepEqual(f.lookups, [receiptId]);
  assert.deepEqual(f.cancellations, []);
  assert.equal(f.posts.length, 1);
});

test('Check later wins a late tool reply and a fresh check applies it exactly once without a paid follow-up', { timeout: 5000 }, async () => {
  const f = recoveryFixture(), entered = deferred(), late = deferred();
  let writes = 0;
  const create = f.host.create;
  f.host.create = async (...args) => { writes++; return create(...args); };
  f.access.retrieve = async id => {
    if (f.lookups.push(id) === 1) { entered.resolve(); return late.promise; }
    return backgroundReply('completed', backgroundCreate);
  };
  await f.work.initialize();
  f.work.setResponseRecovery(true);
  f.work.writeScope = 'new'; f.work.maximum = 'none';
  f.work.setPrompt('Make one test note.');
  const sending = f.work.run();
  await entered.promise;
  assert.equal(f.work.canCheckLater, true);
  f.work.checkLater();
  late.resolve(backgroundReply('completed', backgroundCreate));
  await sending;
  assert.equal(f.work.task.state, 'paused');
  assert.equal(f.work.task.hasPendingResponse, true);
  assert.equal(writes, 0);
  assert.equal(f.journals.length, 0);
  assert.deepEqual(f.cancellations, []);
  await Promise.all([f.work.continueTask(), f.work.continueTask()]);
  assert.equal(f.work.task.checkedResponse, true);
  assert.equal(f.work.task.hasPendingResponse, false);
  assert.equal(f.work.task.state, 'paused');
  assert.equal(writes, 1);
  assert.equal(f.files.get('Recovered.md')?.text, 'Recovered exactly once.');
  assert.deepEqual(f.lookups, [receiptId, receiptId]);
  assert.equal(f.saved().backgroundResponseReceipts, undefined);
  await f.work.finishHere();
  assert.equal(f.posts.length, 1);
  assert.deepEqual(f.cancellations, []);
});

test('Check later during an abortable GET is deliberate and an explicit Stop still takes priority', { timeout: 5000 }, async t => {
  for (const stop of [false, true]) {
    const f = appSwitchFixture(), entered = deferred();
    const { diagnostics } = diagnosticFixture();
    t.after(() => diagnostics.dispose());
    f.options.diagnostics = diagnostics;
    f.access.retrieve = async (id, _key, signal) => {
      f.lookups.push(id);
      entered.resolve();
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(Error('Local interruption')), { once: true });
      });
    };
    await f.work.initialize();
    f.work.setResponseRecovery(true);
    f.work.setAppSwitchContinuation(true);
    f.work.setPrompt('Check then decide whether to stop.');
    const sending = f.work.run();
    await entered.promise;
    f.work.checkLater();
    if (stop) f.work.stop();
    f.show(false); f.show(true);
    await sending;
    assert.equal(f.work.task.state, stop ? 'stopped' : 'paused');
    assert.equal(f.work.task.waitingForAppReturn, false);
    assert.equal(f.work.task.hasPendingResponse, !stop);
    assert.equal(f.work.canCheckLater, false);
    assert.equal(f.posts.length, 1);
    assert.deepEqual(f.lookups, [receiptId]);
    assert.deepEqual(f.cancellations, stop ? [receiptId] : []);
    assert.equal(f.work.result, '');
    const report = exportedReport(await diagnostics.copyReport({ turn: f.work.chat.at(-1).id }));
    assert.equal(report.lastFailure, undefined);
    assert.equal(report.lastResponseState.providerStatus, stop ? 'cancelled' : 'queued');
    assert.equal(report.nextAction, stop ? 'review' : 'check_response');
    if (stop) assert.match(f.work.message, /OpenAI cancelled request 1/);
    assert(!report.events.some(e => e.stage === 'response_lookup' && e.outcome === 'unconfirmed'));
    if (!stop) {
      f.access.retrieve = async () => backgroundReply('completed', backgroundText('Recovered.'));
      await f.work.continueTask();
      assert.equal(f.work.result, 'Recovered.');
      assert.equal(f.posts.length, 1);
    }
  }
});

test('explicit Stop after thirteen pending checks still cancels once and retires only the cancelled receipt', { timeout: 5000 }, async t => {
  const f = recoveryFixture(), waiting = deferred();
  const { diagnostics } = diagnosticFixture();
  t.after(() => diagnostics.dispose());
  f.options.diagnostics = diagnostics;
  f.access.wait = async (_delay, signal) => {
    if (f.lookups.length < 13) return;
    waiting.resolve();
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
  };
  f.access.retrieve = async id => { f.lookups.push(id); return backgroundReply('in_progress'); };
  await f.work.initialize();
  f.work.setResponseRecovery(true);
  f.work.setPrompt('Wait and then stop.');
  const sending = f.work.run();
  await waiting.promise;
  assert.equal(f.work.task.responseProgress.checks, 13);
  f.work.stop(); f.work.stop();
  await sending;
  assert.equal(f.work.task.state, 'stopped');
  assert.equal(f.work.canContinue, false);
  assert.equal(f.work.canCheckLater, false);
  assert.match(f.work.message, /OpenAI cancelled request 1/);
  assert.equal(f.saved().backgroundResponseReceipts, undefined);
  assert.equal(f.work.result, '');
  assert.equal(f.posts.length, 1);
  assert.deepEqual(f.lookups, Array(13).fill(receiptId));
  assert.deepEqual(f.cancellations, [receiptId]);
  assert.equal(f.files.size, 0);
  const report = exportedReport(await diagnostics.copyReport({ turn: f.work.chat.at(-1).id }));
  assert.equal(report.outcome, 'stopped');
  assert(report.events.some(e => e.stage === 'response_cancel' && e.providerStatus === 'cancelled' && e.remoteConfirmed));
  assert(!report.events.some(e => e.stage === 'provider_reply' && e.outcome === 'ok'));
});

test('an opted-in Android task can look up a response, retain permissions and finish a note while hidden', { timeout: 5000 }, async () => {
  const f = appSwitchFixture();
  const began = deferred(), receipt = deferred();
  f.options.transport = async req => {
    const body = JSON.parse(req.body);
    const number = f.posts.push(body);
    assert.equal(body.background, true);
    if (number === 1) { began.resolve(); return receipt.promise; }
    assert.equal(f.visible(), false);
    assert(body.input.some(item => item.type === 'function_call_output' && item.call_id === 'save-once'));
    return backgroundReply('completed', backgroundText('Created the approved note.'), 'resp_fixture_second');
  };
  f.access.retrieve = async (id, _key, _signal, allowHidden) => {
    assert.equal(f.visible(), false);
    assert.equal(allowHidden, true);
    f.lookups.push(id);
    return backgroundReply('completed', backgroundCreate);
  };

  await f.work.initialize();
  assert.equal(f.work.continueWhenSwitchingApps, false);
  f.work.setAppSwitchContinuation(true);
  assert.equal(f.work.continueWhenSwitchingApps, false);
  f.work.setResponseRecovery(true);
  assert.equal(f.work.continueWhenSwitchingApps, false);
  f.work.setAppSwitchContinuation(true);
  assert.equal(f.work.continueWhenSwitchingApps, true);
  f.work.writeScope = 'new';
  f.work.setPrompt('Create the synthetic note.');
  const sending = f.work.run();
  await began.promise;
  f.show(false);
  assert.equal(f.work.task.workingInBackground, true);
  receipt.resolve(backgroundReply('queued'));
  await sending;
  assert.equal(f.work.task.state, 'completed');
  assert.equal(f.files.get('Recovered.md')?.text, 'Recovered exactly once.');
  assert.deepEqual(f.lookups, [receiptId]);
  f.show(true); f.show(true);
  assert.equal(f.posts.length, 2);
});

test('returning to Android rechecks the accepted response once and never resends a creation request', { timeout: 5000 }, async () => {
  const f = appSwitchFixture();
  const lookupStarted = deferred();
  const { diagnostics } = diagnosticFixture();
  f.options.diagnostics = diagnostics;
  f.access.retrieve = async (id, _key, signal) => {
    if (f.lookups.push(id) === 1) {
      lookupStarted.resolve();
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(Error('Interrupted by app switch')), { once: true });
      });
    }
    return backgroundReply('completed', backgroundText('Retrieved the original response.'));
  };

  await f.work.initialize();
  f.work.setResponseRecovery(true);
  f.work.setAppSwitchContinuation(true);
  f.work.maximum = 1;
  f.work.setPrompt('Use the synthetic response.');
  const sending = f.work.run();
  await lookupStarted.promise;
  f.show(false);
  f.network(false);
  f.show(true);
  await sending;
  assert.equal(f.work.task.waitingForAppReturn, true);
  assert.equal(f.work.task.hasPendingResponse, true);
  assert.equal(f.posts.length, 1);
  assert.deepEqual(f.lookups, [receiptId]);
  const turnId = f.work.chat.at(-1).id;
  const paused = exportedReport(await diagnostics.copyReport({ turn: turnId }));
  assert.equal(paused.nextAction, 'return_to_app');
  f.network(true); f.show(true); f.network(true);
  await whenCompleted(f.work);
  assert.deepEqual(f.lookups, [receiptId, receiptId]);
  assert.equal(f.posts.length, 1);
  assert.equal(f.work.chat.at(-1).id, turnId);
  const completed = exportedReport(await diagnostics.copyReport({ turn: turnId }));
  assert.equal(completed.lastResume.action, 'app_switch_resume');
  assert.equal(completed.manualContinuations, 0);
  assert.equal(completed.automaticRetries, 0);
  await diagnostics.dispose();
});

test('an interrupted token check resumes before sending an unsent request and retains the upload', { timeout: 5000 }, async () => {
  const f = appSwitchFixture();
  const checking = deferred(), finishCheck = deferred();
  let checks = 0, uploads = 0, cleanup = 0;
  f.options.attachments = { forTask: () => ({ hasUploads: true, prepare: async () => {
    uploads++; return { fileIds: ['file-fixture'], parts: [{ type: 'input_image', file_id: 'file-fixture' }] };
  }, cleanup: async () => { cleanup++; return true; } }) };
  f.options.countTokens = async () => {
    if (++checks === 1) { checking.resolve(); await finishCheck.promise; throw Error('Connection interrupted'); }
    return { status: 200, text: '{"object":"response.input_tokens","input_tokens":11125}' };
  };
  f.options.transport = async req => {
    const body = JSON.parse(req.body);
    f.posts.push(body);
    assert(body.input.some(item => Array.isArray(item.content) && item.content.some(part => part.file_id === 'file-fixture')));
    return backgroundReply('completed', backgroundText('Sent once after counting the input.'));
  };

  await f.work.initialize();
  f.work.setResponseRecovery(true);
  f.work.setAppSwitchContinuation(true);
  f.work.attachments = [{ id: crypto.randomUUID(), name: 'Fixture.jpg', extension: 'jpg', kind: 'image', mime: 'image/jpeg', bytes: 12, sha256: 'a'.repeat(64) }];
  f.work.setPrompt('Review a synthetic image.');
  const sending = f.work.run();
  await checking.promise;
  f.show(false);
  assert.equal(f.posts.length, 0);
  f.show(true);
  finishCheck.resolve();
  await sending;
  await whenCompleted(f.work);
  assert.equal(f.posts.length, 1);
  assert.equal(f.work.task.requests, 1);
  assert.equal(checks, 2); assert.equal(uploads, 1); assert.equal(cleanup, 1);
});

test('visibility and network events never retry an uncertain submission or an HTTP 500 model error', async () => {
  for (const failure of ['uncertain', 'server error']) {
    const f = appSwitchFixture(), sent = deferred(), reply = deferred();
    f.options.transport = async req => {
      f.posts.push(JSON.parse(req.body));
      sent.resolve();
      await reply.promise;
      if (failure === 'uncertain') throw Error('EOFException');
      return { status: 500, text: '{"error":{"code":"server_error"}}' };
    };
    await f.work.initialize();
    f.work.setResponseRecovery(true);
    f.work.setAppSwitchContinuation(true);
    f.work.setPrompt('Run a synthetic task.');
    const sending = f.work.run();
    await sent.promise;
    f.show(false);
    f.show(true);
    reply.resolve();
    await sending;
    f.show(false); f.show(true); f.network(true);
    assert.equal(f.work.task.state, failure === 'server error' ? 'paused' : 'failed');
    assert.equal(f.work.task.waitingForAppReturn, false);
    assert.equal(f.posts.length, 1);
    assert.deepEqual(f.lookups, []);
  }
});

test('finishing an Android task while waiting for app return prevents automatic continuation', { timeout: 5000 }, async () => {
  const f = appSwitchFixture(), lookupStarted = deferred();
  f.access.retrieve = async (id, _key, signal) => {
    f.lookups.push(id);
    lookupStarted.resolve();
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(Error('Interrupted by app switch')), { once: true });
    });
  };
  await f.work.initialize();
  f.work.setResponseRecovery(true);
  f.work.setAppSwitchContinuation(true);
  f.work.setPrompt('Check the synthetic task.');
  const sending = f.work.run();
  await lookupStarted.promise;
  f.show(false);
  f.network(false);
  f.show(true);
  await sending;
  assert.equal(f.work.task.waitingForAppReturn, true);
  assert(await f.work.finishHere());
  f.network(true); f.show(true);
  assert.equal(f.work.task.state, 'stopped');
  assert.deepEqual(f.cancellations, [receiptId]);
  assert.deepEqual(f.lookups, [receiptId]);
  assert.equal(f.posts.length, 1);
});

test('a suspended Android lookup stays manual when app switch continuation is off', { timeout: 5000 }, async () => {
  const f = appSwitchFixture(), waiting = deferred(), poll = deferred();
  f.access.wait = async () => { waiting.resolve(); await poll.promise; };
  f.access.retrieve = async id => {
    f.lookups.push(id);
    return backgroundReply('completed', backgroundText('Retrieved after choosing Continue.'));
  };
  await f.work.initialize();
  f.work.setResponseRecovery(true);
  f.work.setPrompt('Retrieve a synthetic response.');
  const sending = f.work.run();
  await waiting.promise;
  f.show(false);
  poll.resolve();
  await sending;
  f.show(true); f.network(true);
  assert.equal(f.work.canContinue, true);
  assert.equal(f.work.task.waitingForAppReturn, false);
  assert.deepEqual(f.lookups, []);
  assert.equal(f.posts.length, 1);
  await f.work.continueTask();
  assert.equal(f.posts.length, 1);
  assert.deepEqual(f.lookups, [receiptId]);
});

test('Android recovery is an explicit device preference and startup never looks up an answer', async () => {
  const f = recoveryFixture();
  await f.work.initialize();
  assert.equal(f.work.recoverResponses, false);
  f.work.setPrompt('Plain'); await f.work.run();
  assert.equal(f.work.result, 'Regular mode.');
  assert.equal(f.posts.length, 1);
  assert.equal('background' in f.posts[0], false);
  f.work.setResponseRecovery(true);
  assert.equal(f.work.recoverResponses, true);
  assert.equal('recoverResponses' in f.saved(), false);
  const second = new AiWorkspace(f.options); await second.initialize();
  assert.equal(second.recoverResponses, true);
  second.setResponseRecovery(false);
  assert.equal(f.options.androidRecovery.enabled(), false);
  const other = new AiWorkspace({ ...f.options, androidRecovery: undefined });
  await other.initialize(); assert.equal(other.supportsResponseRecovery, false);
  assert.deepEqual(f.lookups, []); assert.equal(f.posts.length, 1);
});

test('Android suggests recovery after interruption and a switch while paused affects only new tasks', async () => {
  const f = recoveryFixture();
  f.options.streamResponses = true;
  const transport = f.options.transport;
  f.options.transport = async req => {
    if (!f.posts.length) {
      f.posts.push(JSON.parse(req.body));
      throw Error('Connection reset');
    }
    return transport(req);
  };
  await f.work.initialize();
  assert.equal(f.work.suggestResponseRecovery, false);
  f.work.setPrompt('Run a synthetic task.');
  await f.work.run();
  assert.equal(f.work.canContinue, true);
  assert.equal(f.work.suggestResponseRecovery, true);
  assert.equal(f.work.canChangeResponseRecovery, true);
  assert.equal(f.options.androidRecovery.enabled(), false);
  f.work.setResponseRecovery(true);
  assert.equal(f.work.recoverResponses, true);
  assert.equal(f.work.suggestResponseRecovery, false);
  assert.equal(f.posts.length, 1);
  await f.work.continueTask();
  assert.equal(f.posts.length, 2);
  assert.equal('background' in f.posts[0], false);
  assert.equal('background' in f.posts[1], false);
  assert.equal(f.work.task.state, 'completed');
  await f.work.newTask();
  f.work.setPrompt('Run a new synthetic task.');
  await f.work.run();
  assert.equal(f.posts[2].background, true);
  assert.equal(f.work.suggestResponseRecovery, false);
});

test('the recovery hint stays hidden for key errors, rate limits, DNS lookup failures and desktop interruptions', async () => {
  const cases = [
    { transport: async () => ({ status: 401, text: '{"error":{"code":"invalid_api_key"}}' }) },
    { transport: async () => ({ status: 429, text: '{"error":{"code":"rate_limit_exceeded"}}' }) },
    { transport: async () => { throw Error('Unable to resolve host "api.openai.com": No address associated with hostname'); } },
    { desktop: true, transport: async () => { throw Error('Connection reset'); } },
  ];
  for (const scenario of cases) {
    const f = recoveryFixture();
    f.options.streamResponses = true;
    f.options.transport = scenario.transport;
    if (scenario.desktop) f.options.androidRecovery = undefined;
    await f.work.initialize();
    f.work.setPrompt('Run a synthetic task.');
    await f.work.run();
    assert.match(f.work.task.state, /^(paused|failed)$/);
    assert.equal(f.work.suggestResponseRecovery, false);
  }
});

test('an OpenAI HTTP 500 pauses a background task and Continue reuses confirmed work and the upload', async () => {
  const f = recoveryFixture();
  const { diagnostics } = diagnosticFixture();
  f.options.diagnostics = diagnostics;
  const failureId = 'req_' + 'a'.repeat(32);
  const original = '# Synthetic study note\nA retained outline.\n';
  const note = await f.host.create('Synthetic.md', original);
  const image = { id: crypto.randomUUID(), name: 'Synthetic.jpg', extension: 'jpg', kind: 'image', mime: 'image/jpeg', bytes: 2_121_258, sha256: 'a'.repeat(64) };
  let uploads = 0, cleanups = 0, tokenChecks = 0;
  f.options.attachments = { forTask: () => ({ hasUploads: true,
    prepare: async () => { uploads++; return { fileIds: ['file-synthetic-image'], parts: [{ type: 'input_image', file_id: 'file-synthetic-image' }] }; },
    cleanup: async () => { cleanups++; return true; },
  }) };
  f.options.countTokens = async () => ({ status: 200, text: JSON.stringify({
    object: 'response.input_tokens', input_tokens: ++tokenChecks === 1 ? 19873 : 22747,
  }) });
  f.access.retrieve = async id => {
    f.lookups.push(id);
    return backgroundReply('completed', [{ type: 'function_call', name: 'read_outline', call_id: 'outline-once',
      arguments: JSON.stringify({ reference: 'N1' }) }], id);
  };
  f.options.transport = async req => {
    const body = JSON.parse(req.body);
    const number = f.posts.push(body);
    assert.equal(body.background, true);
    if (number === 1) return backgroundReply('queued');
    assert(body.input.some(item => item.type === 'function_call_output' && item.call_id === 'outline-once'));
    if (number === 2) return { status: 500, headers: { 'x-request-id': failureId },
      text: JSON.stringify({ error: { type: 'server_error', code: null, message: 'Synthetic private provider details' } }) };
    assert.deepEqual(body, f.posts[1]);
    return backgroundReply('completed', backgroundText('Checked the source note.'), 'resp_fixture_retry');
  };

  await f.work.initialize();
  f.work.setResponseRecovery(true);
  await f.work.newTask({ path: note.path });
  f.work.attachments = [image];
  f.work.maximum = 2;
  f.work.setPrompt('Compare the synthetic outline and image.');
  await f.work.run();

  const paused = f.work.chat.at(-1);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.pausedForServer, true);
  assert.equal(f.work.canContinue, true);
  assert.equal(f.work.canResumeWithLimit, false);
  assert.equal(f.work.suggestResponseRecovery, false);
  assert.equal(f.posts.length, 2);
  assert.equal(f.work.task.hasPendingResponse, false);
  assert.equal(uploads, 1); assert.equal(cleanups, 0); assert.equal(tokenChecks, 2);
  assert.deepEqual(f.work.attachments, [image]);
  const log = await diagnostics.copyReport({ turn: paused.id });
  const partial = exportedReport(log);
  assert.equal(partial.lastFailure.requestNumber, 2);
  assert.equal(partial.lastFailure.httpStatus, 500);
  assert.equal(partial.lastFailure.providerId, failureId);
  assert.equal(partial.lastFailure.transport, 'openai_background');
  assert.equal(partial.nextAction, 'raise_limit');
  assert.doesNotMatch(log, /Synthetic\.jpg|private provider details|Compare the synthetic/);

  await f.work.continueTask();
  assert.equal(f.posts.length, 2);
  f.work.maximum = 3;
  await f.work.continueTask();
  const completed = f.work.chat.at(-1);
  assert.equal(completed.id, paused.id); assert.equal(completed.status, 'completed');
  assert.equal(completed.pausedForServer, undefined);
  assert.equal(f.posts.length, 3); assert.deepEqual(f.lookups, [receiptId]);
  assert.equal(uploads, 1); assert.equal(cleanups, 1); assert.equal(tokenChecks, 2);
  assert.equal(note.text, original);
  const report = exportedReport(await diagnostics.copyReport({ turn: paused.id }));
  assert.equal(report.events.filter(event => event.stage === 'tool' && event.action === 'read_outline' && event.outcome === 'ok').length, 1);
  assert.equal(report.automaticRetries, 0); assert.equal(report.manualContinuations, 1);
  assert.equal(report.outcome, 'completed');
  await diagnostics.dispose();
});

test('an HTTP 500 on lookup keeps the accepted response ID and Continue checks the same ID', async () => {
  const f = recoveryFixture();
  f.access.retrieve = async id => {
    assert.equal(id, receiptId);
    if (f.lookups.push(id) === 1) return { status: 500, text: '{"error":{"code":"server_error"}}' };
    return backgroundReply('completed', backgroundText('Recovered the original answer.'));
  };
  await f.work.initialize();
  f.work.setResponseRecovery(true);
  f.work.maximum = 1;
  f.work.setPrompt('Read the synthetic record.');
  await f.work.run();
  assert.equal(f.work.task.hasPendingResponse, true);
  assert.equal(f.work.task.pausedForServer, false);
  assert.equal(f.work.canResumeWithLimit, true);
  assert.equal(f.posts.length, 1);
  await f.work.continueTask();
  assert.deepEqual(f.lookups, [receiptId, receiptId]);
  assert.equal(f.posts.length, 1);
  assert.equal(f.work.result, 'Recovered the original answer.');
});

test('the default stream offers Continue only for a structured OpenAI server error', async () => {
  const cases = [
    { text: '{"error":{"code":"server_error"}}', paused: true },
    { text: '<html>Temporary gateway error</html>', paused: false },
  ];
  for (const { text, paused } of cases) {
    const f = recoveryFixture();
    f.options.streamResponses = true;
    const succeed = f.options.transport;
    f.options.transport = async req => {
      if (f.posts.length) return succeed(req);
      f.posts.push(JSON.parse(req.body));
      return { status: 500, text };
    };
    await f.work.initialize();
    f.work.setPrompt('Read the synthetic record.');
    await f.work.run();
    assert.equal(f.work.canContinue, paused);
    assert.equal(f.work.suggestResponseRecovery, false);
    assert.equal(f.posts.length, 1);
    await f.work.continueTask();
    assert.equal(f.posts.length, paused ? 2 : 1);
  }
});

test('Continue retrieves only the accepted ID at the request limit and applies a validated tool once', async () => {
  const f = recoveryFixture();
  const { diagnostics } = diagnosticFixture(); f.options.diagnostics = diagnostics;
  await f.work.initialize(); f.work.setResponseRecovery(true);
  f.work.writeScope = 'new'; f.work.maximum = 1; f.work.setPrompt('Create the synthetic recovery note.');
  await f.work.run();
  const turn = f.work.chat.at(-1);
  assert.deepEqual(f.saved().backgroundResponseReceipts, [{ turnId: turn.id, responseId: receiptId, requestNumber: 1 }]);
  assert.equal(f.work.task.state, 'paused'); assert.equal(f.work.canResumeWithLimit, true);
  assert.equal(exportedReport(await diagnostics.copyReport({ turn: turn.id })).nextAction, 'check_response');
  assert.equal(f.lookups.length, 1);
  const originalKey = f.options.preferences.key;
  f.options.preferences.key = async () => 'sk-synthetic-other-agent-key';
  await f.work.continueTask(); assert.equal(f.lookups.length, 1);
  f.options.preferences.key = originalKey;
  const gate = deferred(), entered = deferred();
  f.access.retrieve = async id => { f.lookups.push(id); entered.resolve(); return gate.promise; };
  const firstPlay = f.work.continueTask(); await entered.promise;
  await f.work.continueTask();
  gate.resolve(backgroundReply('completed', backgroundCreate, 'resp_other_job'));
  await firstPlay;
  assert.equal(f.files.size, 0); assert.equal(f.work.canResumeWithLimit, true);
  f.access.retrieve = async id => { f.lookups.push(id); return backgroundReply('completed', []); };
  await f.work.continueTask();
  assert.equal(f.work.task.hasPendingResponse, true); assert.equal(f.files.size, 0);
  f.access.retrieve = async id => { f.lookups.push(id); return backgroundReply('completed', backgroundCreate); };
  await f.work.continueTask();
  assert.equal(f.posts.length, 1); assert(f.lookups.every(id => id === receiptId));
  assert.equal(f.files.get('Recovered.md')?.text, 'Recovered exactly once.');
  assert.equal(f.work.task.requests, 1); assert.equal(f.work.canResumeWithLimit, false);
  assert.equal(f.saved().backgroundResponseReceipts, undefined);
  const log = await diagnostics.copyReport({ turn: turn.id });
  assert.equal(log.includes(receiptId), false);
  assert.equal(exportedReport(log).confirmedWriteSteps, 1);
  assert.equal(exportedReport(log).automaticRetries, 0);
  assert.equal(JSON.stringify([...f.turns.values()]).includes(receiptId), false);
  await diagnostics.dispose();
});

test('after reopening, saved responses require an explicit lookup and can never replay old file actions', async () => {
  const f = recoveryFixture(); await f.work.initialize(); f.work.setResponseRecovery(true);
  f.work.writeScope = 'new'; f.work.setPrompt('Create the synthetic recovery note.'); await f.work.run();
  const { id, conversationId } = f.work.chat.at(-1);
  // A confirmed answer from an earlier round belongs to the original saved turn.
  const oldTurn = f.turns.get(id);
  f.turns.set(id, { ...oldTurn, answer: 'Earlier confirmed text.' });
  f.work.dispose();
  const w = new AiWorkspace(f.options); await w.initialize();
  assert.equal(w.hasSavedResponse(id, conversationId), true);
  assert.deepEqual(f.cancellations, []); assert.deepEqual(f.lookups, [receiptId]);
  await w.retrieveSavedResponse(id, 'unrelated'); assert.equal(f.lookups.length, 1);
  f.access.retrieve = async asked => { f.lookups.push(asked); return backgroundReply('in_progress'); };
  await w.retrieveSavedResponse(id, conversationId); assert.equal(w.hasSavedResponse(id, conversationId), true);
  f.access.retrieve = async asked => { f.lookups.push(asked); return backgroundReply('completed', [...backgroundText('Saved answer.'), ...backgroundCreate]); };
  await w.retrieveSavedResponse(id, conversationId); await w.retrieveSavedResponse(id, conversationId);
  assert.deepEqual(f.lookups, [receiptId, receiptId, receiptId]);
  assert.equal(f.posts.length, 1); assert.equal(f.files.size, 0);
  assert.equal(f.turns.get(id).answer, 'Earlier confirmed text.\n\nSaved answer.'); assert.equal(f.turns.get(id).status, 'stopped');
  assert.equal(w.hasSavedResponse(id, conversationId), false);
  assert.equal(f.saved().backgroundResponseReceipts, undefined);
});

test('Finish requests cancellation once and keeps a retrievable receipt when the service already finished', async () => {
  for (const cancelled of [true, false]) {
    const f = recoveryFixture(); await f.work.initialize(); f.work.setResponseRecovery(true);
    f.work.writeScope = 'new'; f.work.setPrompt('Create the synthetic recovery note.'); await f.work.run();
    const { id, conversationId } = f.work.chat.at(-1);
    f.access.cancel = async asked => { f.cancellations.push(asked); return backgroundReply(cancelled ? 'cancelled' : 'completed', backgroundCreate); };
    assert(await f.work.finishHere());
    assert.equal(f.posts.length, 1); assert.equal(f.files.size, 0);
    assert.deepEqual(f.cancellations, [receiptId]);
    assert.equal(f.work.hasSavedResponse(id, conversationId), !cancelled);
    assert.equal(!!f.saved().backgroundResponseReceipts, !cancelled);
  }
});

test('Stop after Continue reconciles a cancel HTTP 400 against the original response without applying its tools', async () => {
  const f = recoveryFixture();
  const { diagnostics } = diagnosticFixture(); f.options.diagnostics = diagnostics;
  await f.work.initialize(); f.work.setResponseRecovery(true);
  f.work.writeScope = 'new'; f.work.setPrompt('Create the synthetic recovery note.');
  await f.work.run();
  const { id, conversationId } = f.work.chat.at(-1);
  const entered = deferred();
  f.access.retrieve = async (asked, _key, signal) => {
    assert.equal(asked, receiptId);
    f.lookups.push(asked);
    if (f.lookups.length === 2) {
      entered.resolve();
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('Interrupted')), { once: true }));
    }
    return backgroundReply('completed', [...backgroundText('Already finished.'), ...backgroundCreate]);
  };
  f.access.cancel = async asked => { f.cancellations.push(asked); return { status: 400, text: 'Private provider detail' }; };
  const resumed = f.work.continueTask();
  await entered.promise;
  f.work.stop();
  await resumed;
  assert.equal(f.work.chat.at(-1).status, 'stopped');
  assert.equal(f.posts.length, 1);
  assert.equal(f.files.size, 0);
  assert.deepEqual(f.cancellations, [receiptId]);
  assert.deepEqual(f.lookups, [receiptId, receiptId, receiptId]);
  assert(f.work.hasSavedResponse(id, conversationId));
  const copy = await diagnostics.copyReport({ turn: id });
  const report = exportedReport(copy);
  assert(report.events.some(e => e.stage === 'response_cancel' && e.httpStatus === 400));
  assert(report.events.some(e => e.stage === 'response_cancel' && e.providerStatus === 'completed' && e.remoteConfirmed));
  assert(report.events.some(e => e.stage === 'response_lookup' && e.outcome === 'stopped'));
  assert(!report.events.some(e => e.stage === 'response_cancel' && e.reason === 'pending_confirmation'));
  assert(!copy.includes('Private provider detail'));
  await f.work.retrieveSavedResponse(id, conversationId);
  assert.equal(f.turns.get(id).answer, 'Already finished.');
  assert.equal(f.files.size, 0);
  await diagnostics.dispose();
});

test('an ambiguous cancel checks once and clears only a verified cancelled or failed receipt', async () => {
  for (const [result, keep] of [
    [backgroundReply('cancelled'), false], [backgroundReply('failed'), false],
    [backgroundReply('in_progress'), true], [backgroundReply('incomplete', backgroundCreate), true],
    [backgroundReply('cancelled', [], 'resp_unrelated'), true], [{ status: 404, text: '' }, true],
  ]) {
    const f = recoveryFixture(); await f.work.initialize(); f.work.setResponseRecovery(true);
    f.work.setPrompt('Read the synthetic record.'); await f.work.run();
    const { id, conversationId } = f.work.chat.at(-1);
    f.access.cancel = async asked => { f.cancellations.push(asked); return { status: 409, text: '' }; };
    f.access.retrieve = async (asked, key) => {
      assert.equal(key, 'sk-synthetic-agent-key'); f.lookups.push(asked); return result;
    };
    f.options.preferences.key = async () => 'sk-synthetic-replacement';
    assert(await f.work.finishHere());
    assert.deepEqual(f.cancellations, [receiptId]); assert.deepEqual(f.lookups, [receiptId, receiptId]);
    assert.equal(f.work.hasSavedResponse(id, conversationId), keep); assert.equal(f.posts.length, 1); assert.equal(f.files.size, 0);
  }
});

test('Stop during an outstanding status GET ignores its late tool output', async () => {
  const f = recoveryFixture(); await f.work.initialize(); f.work.setResponseRecovery(true);
  const entered = deferred(), returning = deferred();
  f.access.retrieve = async () => { entered.resolve(); return returning.promise; };
  f.work.writeScope = 'new'; f.work.setPrompt('Create the synthetic recovery note.');
  const run = f.work.run(); await entered.promise; f.work.stop();
  returning.resolve(backgroundReply('completed', backgroundCreate)); await run;
  assert.deepEqual(f.cancellations, [receiptId]); assert.equal(f.files.size, 0);
  assert.equal(f.posts.length, 1); assert.equal(f.work.chat.at(-1).status, 'stopped');
});

test('an expired accepted request ends with a review and a receipt-free submission failure never auto-reposts', async () => {
  const f = recoveryFixture(); await f.work.initialize(); f.work.setResponseRecovery(true);
  f.access.retrieve = async id => { assert.equal(id, receiptId); return { status: 410, text: '' }; };
  f.work.setPrompt('Read this'); await f.work.run();
  assert.equal(f.work.task.state, 'failed'); assert.equal(f.saved().backgroundResponseReceipts, undefined);
  assert.match(f.work.message, /no longer return/); assert.equal(f.posts.length, 1);
  const second = recoveryFixture(); await second.work.initialize(); second.work.setResponseRecovery(true);
  second.options.transport = async () => { second.posts.push('submitted'); throw Error('EOFException'); };
  second.work.setPrompt('Read this'); await second.work.run();
  assert.equal(second.posts.length, 1); assert.equal(second.work.task.hasPendingResponse, false);
  assert.equal(second.work.chat.at(-1).status, 'failed'); assert.equal(second.lookups.length, 0);
  await second.work.continueTask(); assert.equal(second.posts.length, 1);
});

test('background receipt arriving after the app hides is retained without dispatching a status check', async () => {
  const f = recoveryFixture(), sent = deferred(), delivered = deferred();
  let visible = true; f.options.appVisible = () => visible;
  f.options.transport = async req => { f.posts.push(req.method); sent.resolve(); return delivered.promise; };
  await f.work.initialize(); f.work.setResponseRecovery(true);
  f.work.setPrompt('Continue this answer'); f.work.maximum = 1;
  const run = f.work.run(); await sent.promise;
  visible = false; delivered.resolve(backgroundReply('queued')); await run;
  assert.equal(f.saved().backgroundResponseReceipts.length, 1);
  assert.equal(f.work.canResumeWithLimit, true); assert.deepEqual(f.lookups, []);
  f.access.retrieve = async id => { f.lookups.push(id); return backgroundReply('completed', backgroundText('Retrieved.')); };
  visible = true; await f.work.continueTask();
  assert.deepEqual(f.posts, ['POST']); assert.deepEqual(f.lookups, [receiptId]); assert.equal(f.work.result, 'Retrieved.');
});

test('Stop before a background submission returns cancels its late receipt and never applies returned work', async () => {
  const f = recoveryFixture(), sent = deferred(), delivered = deferred();
  f.options.transport = async req => { f.posts.push(req.method); sent.resolve(); return delivered.promise; };
  await f.work.initialize(); f.work.setResponseRecovery(true);
  f.work.setPrompt('Create the synthetic note.'); f.work.writeScope = 'new';
  const run = f.work.run(); await sent.promise; f.work.stop(); delivered.resolve(backgroundReply('queued')); await run;
  assert.deepEqual(f.posts, ['POST']); assert.deepEqual(f.cancellations, [receiptId]);
  assert.deepEqual(f.lookups, []); assert.equal(f.files.size, 0); assert.equal(f.work.task.state, 'stopped');
});

test('after reopening, a different project key returning 404 cannot erase a saved reference', async () => {
  const f = recoveryFixture(); await f.work.initialize(); f.work.setResponseRecovery(true);
  f.work.setPrompt('Recover a reply.'); await f.work.run(); const { id, conversationId } = f.work.chat.at(-1);
  f.work.dispose(); const w = new AiWorkspace(f.options); await w.initialize();
  f.access.retrieve = async () => ({ status: 404, text: '' });
  await w.retrieveSavedResponse(id, conversationId); assert(w.hasSavedResponse(id, conversationId));
  f.access.retrieve = async () => backgroundReply('completed', backgroundText('Available with the original key.'));
  await w.retrieveSavedResponse(id, conversationId);
  assert.equal(f.turns.get(id).answer, 'Available with the original key.'); assert.equal(f.posts.length, 1);
});

test('a receipt saved by the pause save survives closing the vault after a transient storage error', async () => {
  const f = recoveryFixture();
  const originalSave = f.options.storage.save;
  let failed = false;
  f.options.storage.save = async state => {
    if (state.backgroundResponseReceipts?.length && !failed) { failed = true; throw Error('Transient storage error'); }
    await originalSave(state);
  };
  await f.work.initialize(); f.work.setResponseRecovery(true);
  f.work.setPrompt('Retrieve this answer later.'); await f.work.run();
  const { id, conversationId } = f.work.chat.at(-1);
  assert.equal(failed, true);
  assert.equal(f.saved().backgroundResponseReceipts[0].responseId, receiptId);
  f.work.dispose(); const w = new AiWorkspace(f.options); await w.initialize();
  assert.deepEqual(f.cancellations, []);
  assert(w.hasSavedResponse(id, conversationId));
});

test('a late accepted response survives Stop when the service already completed it', async () => {
  const f = recoveryFixture(), sent = deferred(), delivered = deferred();
  const save = f.options.storage.save;
  let failed = false;
  f.options.storage.save = async state => {
    if (state.backgroundResponseReceipts?.length && !failed) { failed = true; throw Error('Transient storage error'); }
    await save(state);
  };
  f.options.transport = async req => { f.posts.push(req.method); sent.resolve(); return delivered.promise; };
  f.access.cancel = async id => {
    f.cancellations.push(id);
    assert.equal(failed, true);
    assert.equal(f.saved().backgroundResponseReceipts[0].responseId, receiptId);
    return backgroundReply('completed', [...backgroundText('Late answer.'), ...backgroundCreate]);
  };
  await f.work.initialize(); f.work.setResponseRecovery(true);
  f.work.writeScope = 'new'; f.work.setPrompt('Create the synthetic note.');
  const run = f.work.run(); await sent.promise; f.work.stop();
  delivered.resolve(backgroundReply('queued')); await run;
  const { id, conversationId } = f.work.chat.at(-1);
  assert.deepEqual(f.cancellations, [receiptId]); assert.equal(f.posts.length, 1);
  assert.equal(f.files.size, 0); assert(f.work.hasSavedResponse(id, conversationId));
  f.access.retrieve = async () => backgroundReply('completed', [...backgroundText('Late answer.'), ...backgroundCreate]);
  await f.work.retrieveSavedResponse(id, conversationId);
  assert.equal(f.turns.get(id).answer, 'Late answer.');
  assert.equal(f.files.size, 0); assert.equal(f.work.hasSavedResponse(id, conversationId), false);
});

test('an unverified 2xx receipt does not expose Continue for another model POST', async () => {
  const f = recoveryFixture(); await f.work.initialize(); f.work.setResponseRecovery(true);
  f.options.transport = async req => { f.posts.push(req.method); return { status: 200, text: '{"status":"queued"}' }; };
  f.work.setPrompt('Read this'); await f.work.run(); await f.work.continueTask();
  assert.match(f.work.message, /response ID could not be verified/);
  assert.deepEqual(f.posts, ['POST']); assert.deepEqual(f.lookups, []);
  assert.equal(f.work.canContinue, false); assert.equal(f.work.task.state, 'failed');
});

test('an active lookup that returns 404 keeps the same response reference and model request count', async () => {
  const f = recoveryFixture(); await f.work.initialize(); f.work.setResponseRecovery(true);
  f.access.retrieve = async id => { f.lookups.push(id); return { status: 404, text: '' }; };
  f.work.setPrompt('Read this'); f.work.maximum = 1; await f.work.run();
  assert.equal(f.work.canResumeWithLimit, true);
  assert.equal(f.saved().backgroundResponseReceipts[0].responseId, receiptId);
  f.access.retrieve = async id => { f.lookups.push(id); return backgroundReply('completed', backgroundText('Retrieved.')); };
  await f.work.continueTask();
  assert.equal(f.work.result, 'Retrieved.'); assert.equal(f.posts.length, 1);
  assert.deepEqual(f.lookups, [receiptId, receiptId]);
});

test('closing the workspace before the receipt can be saved never treats it as durable', { timeout: 5000 }, async () => {
  const f = recoveryFixture(), saving = deferred(), releaseSave = deferred(), cancelled = deferred();
  f.options.storage.saveChat = async () => { saving.resolve(); await releaseSave.promise; };
  f.access.cancel = async id => { f.cancellations.push(id); cancelled.resolve(); return backgroundReply('cancelled'); };
  await f.work.initialize(); f.work.setResponseRecovery(true);
  f.work.setPrompt('Wait for the device save.');
  const run = f.work.run();
  await saving.promise;
  f.work.dispose();
  releaseSave.resolve();
  await cancelled.promise; await run;
  assert.deepEqual(f.cancellations, [receiptId]);
  assert.equal(f.saved().backgroundResponseReceipts, undefined);
  assert.equal(f.posts.length, 1); assert.equal(f.lookups.length, 0);
});

test('manual Check response handles a tool once and cannot dispatch the next paid POST',async()=>{
  const f=recoveryFixture();
  await f.work.initialize(); f.work.setResponseRecovery(true);
  f.work.writeScope='new'; f.work.maximum='none'; f.work.setPrompt('Create a test note.');
  await f.work.run();
  assert.equal(f.work.task.resumeAction.label,'Check response');
  f.access.retrieve=async()=>backgroundReply('completed',backgroundCreate);
  await f.work.continueTask();
  assert.equal(f.work.task.state,'paused');
  assert.equal(f.posts.length,1); assert.equal(f.work.task.lookups,2);
  assert.equal(f.work.task.checkedResponse,true);
  assert.equal(f.files.get('Recovered.md').text,'Recovered exactly once.');
  assert(!f.work.task.hasPendingResponse);
  assert.notEqual(f.work.task.resumeAction.label,'Check response');
  await f.work.finishHere();
  assert.equal(f.posts.length,1);
});

test('revision uses a fresh proposal and leaves the unsent composer untouched', {timeout:5000}, async()=>{
  const f=fixture();let round=0;
  f.options.transport=async request=>{
    const body=JSON.parse(request.body);
    if (++round===2) {
      assert(JSON.stringify(body.input).includes('Make it shorter'));
      assert(!JSON.stringify(body.input).includes('Unsent draft'));
    }
    return response(round<=2?[{type:'function_call',call_id:'edit'+round,name:'create_note',
      arguments:JSON.stringify({path:'Welcome.md',markdown:round===1?'Original proposal':'Short'})}]:
      [{type:'message',role:'assistant',content:[{type:'output_text',text:'Done'}]}]);
  };
  await f.work.initialize();await f.work.setReviewEdits(true);
  f.work.writeScope='new';f.work.setPrompt('Draft');
  const run=f.work.run(), first=await nextEditReview(f.work);
  f.work.followUpDraft='Unsent draft';
  assert(await f.work.reviseEditReview('invalid','Make it shorter'));
  assert.equal(await f.work.reviseEditReview(first.id,'Make it shorter'),'');
  const next=await nextEditReview(f.work);
  assert.notEqual(first.id,next.id);assert.equal(f.files.size,0);
  assert(!f.work.decideEditReview(first.id,'approve'));
  assert(f.work.decideEditReview(next.id,'approve'));
  await run;
  assert.equal(f.files.get('Welcome.md').text,'Short');
  assert.equal(f.work.followUpDraft,'Unsent draft');
  assert.equal(round,3);
});

test('an app switch invalidates open approval controls and changed permissions cancel the write', {timeout:4000}, async()=>{
  const f=fixture();await f.work.initialize();await f.work.setReviewEdits(true);
  f.work.writeScope='new';f.work.setPrompt('Create');
  const run=f.work.run(), prior=await nextEditReview(f.work);
  prior.revisionDraft='Unsent revision across app switch';
  f.work.appVisibilityChanged(false); f.work.appVisibilityChanged(true);
  assert(!f.work.decideEditReview(prior.id,'approve'));
  const current=f.work.pendingEditReview;
  assert.notEqual(current.id,prior.id);
  assert.equal(current.revisionDraft,prior.revisionDraft);
  assert(!JSON.stringify(f.saved()).includes(prior.revisionDraft));
  f.work.mode='ask';
  assert(f.work.decideEditReview(current.id,'approve'));await run;
  assert.equal(f.files.size,0); assert.equal(f.journals.length,0);
});

test('keeping a proposed Trash note never calls the file removal path',async()=>{
  const f=fixture(); await f.host.create('Keep.md','Original');await f.work.initialize();
  await f.work.newTask({path:'Keep.md'}); f.work.mode='organize';let n=0;
  f.options.transport=async()=>response(++n===1?[{type:'function_call',call_id:'trash',name:'propose_trash',arguments:'{"references":["N1"]}'}]:
    [{type:'message',role:'assistant',content:[{type:'output_text',text:'Review.'}]}]);
  f.work.setPrompt('Propose'); await f.work.run();
  assert.equal(f.work.agent.pendingTrash.length,1);
  f.work.dismissTrash();await f.work.confirmTrash();
  assert.equal(f.work.agent.pendingTrash.length,0);assert.equal(f.files.get('Keep.md').text,'Original');
  assert.equal(f.work.history.length,0);assert.equal(n,2);
});

test('an Android return during a manual response check cannot bill a further request', {timeout:5000}, async()=>{
  const f=appSwitchFixture();
  await f.work.initialize(); f.work.setResponseRecovery(true); f.work.setAppSwitchContinuation(true);
  f.work.writeScope='new'; f.work.maximum='none';f.work.setPrompt('Create one file.');
  f.access.retrieve=async()=>({status:500,text:'{}'});
  await f.work.run();assert(f.work.canContinue);
  const entered=deferred();
  f.access.retrieve=async (_id,_key,signal)=>{
    entered.resolve();
    return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('Interrupted')),{once:true}));
  };
  const lookup=f.work.continueTask();
  await entered.promise;
  f.show(false);f.network(false);f.show(true);
  await lookup;
  assert.equal(f.work.task.waitingForAppReturn,true);
  assert.equal(f.work.task.checkingOnly,true);
  f.access.retrieve=async()=>backgroundReply('completed',backgroundCreate);
  const resumed=new Promise(resolve=>{
    const unsubscribe=f.work.subscribe(()=>{
      if(f.work.busy||!f.work.task.checkedResponse)return;
      unsubscribe();resolve();
    });
  });
  f.network(true);
  await resumed;
  assert.equal(f.posts.length,1);assert.equal(f.work.task.state,'paused');
  assert.equal(f.files.get('Recovered.md').text,'Recovered exactly once.');
  assert.equal(f.work.task.checkingOnly,false);
  await f.work.finishHere();
});

test('the chat model selection preserves compatible effort and never sends an unsupported value to Astra 6.3',async()=>{
  const f=fixture();await f.work.initialize();
  await f.work.setModel({model:'gpt-6-luna',effort:'none'});
  await f.work.setModel({model:'gpt-6.3-astra'});
  assert.deepEqual(f.work.model,{model:'gpt-6.3-astra',effort:'default'});
  await f.work.setModel({model:'gpt-6.2-astra',effort:'xhigh'});
  await f.work.setModel({model:'gpt-6.3-astra'});
  assert.deepEqual(f.work.model,{model:'gpt-6.3-astra',effort:'xhigh'});
  assert.equal(f.keyReads(),0);assert.equal(f.calls(),0);
});
