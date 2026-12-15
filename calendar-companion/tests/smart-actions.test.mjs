import test from 'node:test';
import assert from 'node:assert/strict';
import { readCommands, writingInstruction, unfinished, todayLabel, requestSuggestion } from '../dist/smart-actions.js';
import { outputPath, safeSelectionBoundary } from '../dist/tool-session.js';
import { AiWorkspace } from '../dist/workspace.js';

const action={name:'Meeting summary',instruction:'Find decisions and next steps.'};
test('the local guide preserves a draft and replaces only its own intact framing', () => {
  for (const [draft, ko] of [['표를 검토해 줘.\n첫 행은 그대로.', true], ['Review this table.\nKeep its headings.', false]]) {
    const review = requestSuggestion('review', draft, ko);
    assert(review.includes(draft));
    assert.equal(requestSuggestion('review', review, ko), review);
    assert.equal(requestSuggestion('edit', review, ko), requestSuggestion('edit', draft, ko));
    const revised = review + ' (edited)';
    assert(requestSuggestion('edit', revised, ko).includes(revised));
    const sample = requestSuggestion('create', '', ko);
    assert.equal(requestSuggestion('review', sample, ko), requestSuggestion('review', '', ko));
  }
});
test('named actions are bounded, deduplicated and reject credential patterns',()=>{
  assert.deepEqual(readCommands([action,action,{...action,name:'meeting SUMMARY'},{name:'Key',instruction:'sk-'+'x'.repeat(30)},null]),[action]);
  assert.equal(readCommands(Array.from({length:50},(_,i)=>({...action,name:String(i)}))).length,24);
  assert.throws(()=>writingInstruction('translate','  '));
  assert(writingInstruction('translate','Polish').includes('Polish'));
  assert(writingInstruction('custom','Sort facts').includes('Sort facts'));
});
test('saved commands are local and rolled back on failure, independent of the draft',async()=>{
  let data,fail=false;
  const options={current:()=>true,configDir:'.obsidian',gate:{busy:false},preferences:{
    read:async()=>({model:'gpt-6-luna'}),hasKey:async()=>false,key:async()=>assert.fail('unexpected key read')},
    storage:{load:async()=>data,save:async v=>{if(fail)throw Error('offline');data=structuredClone(v)},history:async()=>[]}};
  const w=new AiWorkspace(options);await w.initialize();w.setPrompt('Original draft');await w.saveActions([action]);
  const next=new AiWorkspace(options);await next.initialize();
  assert.deepEqual(next.savedActions,[action]);assert.equal(next.prompt,'Original draft');
  fail=true;await assert.rejects(next.saveActions([]));assert.deepEqual(next.savedActions,[action]);
  assert(!options.gate.busy);
});
test('unfinished work uses original line numbers, excludes fenced examples and bounds the result',()=>{
  const lines=['# Empty','','## Current','- [ ] draft','~~~','- [ ] sample','~~~','- [x] done','TODO review'];
  assert.deepEqual(unfinished(lines.join('\n')).map(x=>x.line),[1,4,9]);
  assert.equal(unfinished('- [ ] x\n'.repeat(10000)).length,25);
  assert.equal(todayLabel(new Date(2026,1,1)),'2026-02-01');
});
test('Canvas and Markdown are create-only inside the allowed folder',()=>{
  const policy={mode:'edit',writeScope:'new',readScope:'current',configDir:'.obsidian',folder:'Work',excluded:['Blocked']};
  assert.equal(outputPath(policy,'Map.canvas',true),'Work/Map.canvas');
  for(const name of ['../test.canvas','.hidden.canvas','note.md','a/b.canvas','C:\\path.canvas'])assert.throws(()=>outputPath(policy,name,true));
  for (const change of [{mode:'ask'},{writeScope:'current'},{folder:'Blocked'},{folder:'.obsidian'}])
    assert.throws(()=>outputPath({...policy,...change},'Map.canvas',true));
});

test('structural insertions cannot split a link, property value or code fence',()=>{
  for (const raw of ['---\nproject: Alpha\n---\nMore','[Alpha](note.md)','~~~code\nAlpha\n~~~','[[Alpha]]']) {
    const start=raw.indexOf('Alpha');
    assert.equal(safeSelectionBoundary(raw,start,start+5),false);
  }
  assert.equal(safeSelectionBoundary('Read Alpha later',5,10),true);
});
