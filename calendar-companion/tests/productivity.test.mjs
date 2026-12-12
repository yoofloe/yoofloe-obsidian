import test from 'node:test';
import assert from 'node:assert/strict';
import {
  eligible, folderIndex, reportRange, localDate, scanSource, suggestLocal, suggestedDestination,
  proposedProperties, moveTarget, prepareSuggestions, localEntries, draftMarkdown, MAX_SOURCES,
} from '../dist/productivity.js';

const file=(path,day='2026-03-26')=>({path,title:path.split('/').at(-1).slice(0,-3),mtime:new Date(day+'T14:00:00').getTime(),size:100});
const inbox=file('Inbox/Draft.md');
const original='# Research overview\nReview results. #report\n- [ ] Follow up\n* [x] Sent';
const source=scanSource(inbox,original);

test('local report windows use calendar boundaries and filter only permitted modification dates',()=>{
  const week=reportRange('week','2026-03-29');
  assert.equal(week.label,'2026-03-23 – 2026-03-29');
  assert.equal(localDate(new Date(week.end)),'2026-03-30');
  assert.equal(reportRange('month','2028-02-25').label,'2028-02-01 – 2028-02-29');
  assert.equal(reportRange('month','2026-12-01').label,'2026-12-01 – 2026-12-31');
  assert.throws(()=>reportRange('day','2028-02-30'));
  const files=[file('First.md','2026-03-23'),file('Last.md','2026-03-29'),file('Future.md','2026-03-30')];
  assert.deepEqual(eligible(files,week).map(x=>x.title),['Last','First']);
  assert.deepEqual(eligible(files,reportRange('day','2026-03-30')).map(x=>x.title),['Future']);
});

test('open tasks retain real source line numbers and ignore properties, fenced samples and completed items',()=>{
  const note=scanSource(file('Notes/회의.md'),'---\r\n- [ ] Hidden\r\n---\r\n~~~md\r\n- [ ] Example\r\n~~~\r\n- [X] Done\r\n> - [ ] 준비\r\n1. [ ] Follow up');
  assert.equal(note.done,1);
  assert.equal(note.open,2);
  const items=localEntries([note],false);
  assert.deepEqual(items.map(i=>i.line),[8,9]);
  const markdown=draftMarkdown('Plan',items.slice(0,1));
  assert(markdown.includes('- [ ] 준비 · [[Notes/회의]] · line 8'));
  assert(!markdown.includes('Follow up'));
  assert.throws(()=>draftMarkdown('Plan',[]));
});

test('smart inbox matches local folders, protects the original and never accepts a model-selected destination',()=>{
  const files=[inbox,file('Research/Roadmap.md'),file('Other/Private title.md')];
  const local=suggestLocal(source);
  assert.equal(local.title,'Research overview');
  assert.equal(local.tags[0],'report');
  assert.equal(suggestedDestination(inbox,local,folderIndex(files)),'Research/Research overview.md');
  assert.equal(suggestedDestination(inbox,local,folderIndex([inbox])),'Inbox/Research overview.md');
  assert.throws(()=>moveTarget(inbox.path,inbox.path));
  assert.throws(()=>moveTarget('../Outside.md',inbox.path));
  assert.throws(()=>moveTarget('x/.obsidian/test.md',inbox.path));
  const ai=prepareSuggestions([source],'inbox');
  assert(!ai.data.includes('Inbox/')&&!ai.data.includes('Private title'));
  const parsed=ai.parse(JSON.stringify([{id:1,title:'../../Travel/Imported.md',path:'Private/new.md',category:'Research',tags:[],summary:'A'}]));
  assert(!parsed.proposals[0].title.includes('/'));
  assert(suggestedDestination(inbox,parsed.proposals[0],folderIndex(files)).startsWith('Research/'));
});

test('property additions preserve existing tags and scalar fields without merging unknown AI keys',()=>{
  const old={tags:['Polish','Vocabulary'],category:'Existing',summary:'Original',owner:'User'};
  const proposal={title:'Draft',tags:['#POLISH','study/verb','study/verb','문법'],category:'New',summary:'Rewritten'};
  assert.deepEqual(proposedProperties(old,proposal),{tags:['Polish','Vocabulary','study/verb','문법']});
  assert.deepEqual(old.tags,['Polish','Vocabulary']);
  assert.deepEqual(proposedProperties({tags:'work'},{...proposal,tags:['review']}),{tags:['work','review'],category:'New',summary:'Rewritten'});
  assert.throws(()=>proposedProperties({tags:[{}]},proposal));
  assert.throws(()=>proposedProperties({},{...proposal,tags:['../danger']}));
  assert.throws(()=>proposedProperties({},{...proposal,summary:'![[private]]'}));
});

test('AI extraction verifies supplied references and exact excerpt lines with a fixed input bound',()=>{
  const large=scanSource(file('Long.md'),'test paragraph\n'.repeat(20000));
  const sources=Array(MAX_SOURCES).fill(large);
  const q=prepareSuggestions(sources,'tasks');
  assert(q.partial&&q.data.length<48000);
  assert.throws(()=>prepareSuggestions([...sources,source],'tasks'));
  const valid={id:1,line:1,task:true,text:'Call later'};
  for(const item of [{...valid,id:0},{...valid,id:9},{...valid,line:700},{...valid,task:false},{...valid,text:''}]){
    assert.throws(()=>q.parse(JSON.stringify([item])));
  }
  assert.throws(()=>q.parse('No JSON'));
  const entry=q.parse('\x60\x60\x60json\n'+JSON.stringify([valid])+'\n\x60\x60\x60').entries[0];
  assert.equal(entry.source,large);
  assert.equal(entry.line,1);
});

test('reports separate highlights from actions and strip active content from generated text',()=>{
  const note=scanSource(inbox,original+'\n- [ ] sk-'+'A'.repeat(44));
  const q=prepareSuggestions([note],'report');
  assert.equal(q.partial,true);
  assert(!q.data.includes('sk-'));
  const entries=q.parse(JSON.stringify([{id:1,line:3,task:true,text:'![[Hidden]]'},{id:1,line:2,task:false,text:'<script>test</script>'}])).entries;
  const md=draftMarkdown('Report',entries);
  assert(!md.includes('![[Hidden]]')&&!md.includes('<script>'));
  assert(md.indexOf('## Highlights')<md.indexOf('## Next steps'));
  assert.equal(localEntries([source],true).length,2);
});

test('organization suggestions must cover the selected notes once each and resolve by ID',()=>{
  const q=prepareSuggestions([source,source],'properties');
  const first={id:1,title:'One',tags:['item'],summary:'First',category:'example'};
  const second={...first,id:2,title:'Two'};
  assert.throws(()=>q.parse(JSON.stringify([first,first])));
  assert.throws(()=>q.parse(JSON.stringify([second])));
  assert.deepEqual(q.parse(JSON.stringify([second,first])).proposals.map(p=>p.title),['One','Two']);
});
