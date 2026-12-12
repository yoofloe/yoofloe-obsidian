import test from 'node:test';
import assert from 'node:assert/strict';
import { AiWorkspace } from '../dist/workspace.js';
import { WritingDrafts, entries, sections, matchesTool, readPins, pinLimit } from '../dist/tool-library.js';

test('all note tools are searchable without reading note text or commands', () => {
  assert.equal(entries.length, 26);
  assert.equal(new Set(entries.map(([id]) => id)).size, 26);
  const hits = query => sections.flatMap(([group, items]) =>
    items.filter(([id,,name]) => matchesTool(query,group,name,id)).map(([id])=>id));
  for (const [query, expected] of [['  번역  ', 'translate'], ['용어집', 'glossary'],
    ['quiz STUDY', 'quiz'], ['내부 링크', 'related'], ['목차', 'index'], ['My   commands','custom'],
    ['태그', 'properties'], ['요약', 'shorten'], ['문서 비교','compare']]) assert.deepEqual(hits(query),[expected]);
  assert(!matchesTool('번역', 'Saved', 'Private organizer'));
  assert.deepEqual(hits('no matches here'),[]);
  assert.deepEqual(readPins(['polish', 22, 'invalid', 'translate', 'polish']),['polish','translate']);
  assert.equal(readPins(entries.map(([id])=>id)).length,pinLimit);
});

const item = (number,conversation='active') => ({
  conversation, title:'Title '+number, name:'Note.md', text:'Private '+number, replace:true, selection:'',
  sources:[{path:'Test.md',identity:{},digest:'version'}], updated:0,
});

test('recent drafts are capped, scoped and invalidated by secret or oversized edits', () => {
  const box=new WritingDrafts();
  const first=item(0);
  assert(box.remember(first));
  for(let n=1;n<=4;n++) box.remember(item(n));
  assert.equal(box.list('active').length,4);
  assert(!box.list('active').includes(first));
  assert.equal(box.list('another').length,0);
  const draft=box.list('active').at(-1);
  draft.text='Revised';
  assert(box.remember(draft));
  assert.equal(box.list('active')[0],draft);
  assert.equal(box.list('active').length,4);
  draft.text='sk-'+'x'.repeat(30);
  assert(!box.remember(draft));
  assert(!box.list('active').includes(draft));
  assert(!box.remember({...item(20),text:'x'.repeat(128001)}));
  const other=item(8,'other');box.remember(other);
  box.clear('active');assert.equal(box.list('active').length,0);
  assert.deepEqual(box.list('other'),[other]);
  box.forget(other);assert.equal(box.list('other').length,0);
});

test('draft expiry applies after sleep, and cleanup releases the sole timer', t => {
  let now=1000, sequence=0;
  const timers=new Map();
  t.mock.method(Date,'now',()=>now);
  const previous=globalThis.window;
  globalThis.window={setTimeout(fn,ms){timers.set(++sequence,{fn,ms});return sequence;},clearTimeout(id){timers.delete(id);}};
  try {
    const box=new WritingDrafts();
    box.remember(item(1));
    now+=1000;
    box.remember(item(2));
    assert.equal(timers.size,1);
    assert.equal([...timers.values()][0].ms,1799000);
    now+=1799000;
    assert.deepEqual(box.list('active').map(i=>i.text),['Private 2']);
    now+=3600000;
    assert.equal(box.list('active').length,0);
    box.clear();assert.equal(timers.size,0);
  } finally { if(previous===undefined)delete globalThis.window;else globalThis.window=previous; }
});

test('pins persist on this device, edits roll back on failure, drafts never enter storage', async()=>{
  let saved=null, fail=false;
  const options={current:()=>true,configDir:'.obsidian',gate:{busy:false},preferences:{
    read:async()=>({model:'gpt-6-luna'}),hasKey:async()=>false,key:async()=>assert.fail('unexpected key read')},
    storage:{load:async()=>saved,save:async v=>{if(fail)throw Error('offline');saved=structuredClone(v)},history:async()=>[]}};
  const w=new AiWorkspace(options);await w.initialize();
  w.writingDrafts.remember(item(5,w.library.active));
  w.setPrompt('Kept');
  for(const [id] of entries.slice(0,6)) await w.toggleToolPin(id);
  assert.equal(saved.pinnedTools.length,6);
  assert.equal(saved.prompt,'Kept');
  assert(!JSON.stringify(saved).includes('Private 5'));
  await assert.rejects(w.toggleToolPin('quiz'),/six/);
  const next=new AiWorkspace(options);await next.initialize();
  assert.deepEqual(next.pinnedTools,w.pinnedTools);
  assert.deepEqual(next.writingDrafts.list(w.library.active),[]);
  fail=true;
  await assert.rejects(next.toggleToolPin('polish'));
  assert.deepEqual(next.pinnedTools,w.pinnedTools);
  fail=false;
  await next.toggleToolPin('polish');
  assert(!next.pinnedTools.includes('polish'));
  assert.equal(options.gate.busy,false);
  w.dispose();
  assert.deepEqual(w.writingDrafts.list(w.library.active),[]);
});
