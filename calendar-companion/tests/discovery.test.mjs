import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { findPassage, linkGraph, linkProposal, phraseSample, phraseSimilarity, queryTerms, relatedTerms } from '../dist/discovery.js';

test('discovery locates the strongest matching line, keeps Unicode and bounds long passages', () => {
  const text = 'Plan\r\nIntroduction\r\nRelease plan\r\n진행 중\r\nNot public\r\nEnd';
  const hit = findPassage(text, queryTerms('release plan'), 'release plan');
  assert.equal(hit.line, 3);
  assert.equal(hit.last, 5);
  assert.equal(hit.excerpt, 'Release plan\r\n진행 중\r\nNot public');
  assert(findPassage('출시일 11일', queryTerms('출시일은 언제?')));
  assert.equal(findPassage('Łódź jest piękna', queryTerms('ŁÓDŹ')).line, 1);
  assert.equal(findPassage('Exact C#', [], 'C#').line, 1);
  const long = findPassage('x'.repeat(8000) + ' keyword ' + 'y'.repeat(8000), ['keyword']);
  assert(long.excerpt.includes('keyword')); assert(long.excerpt.length <= 480);
  assert.equal(findPassage('No hits', ['different']), null);
  assert.equal(findPassage('Key\nsk-' + 'A'.repeat(30), ['key']), null);
  assert.equal(relatedTerms('Project', '한글 제목 한글')[0], 'project');
});

test('indexed connections are limited to permitted files and ignore self links', () => {
  const graph = linkGraph(['A', 'B', 'C', 'D'], 'A', {
    A: { A: 1, B: 1, private: 1 }, B: {}, C: { A: 1 }, D: { private: 1 }, private: { D: 1 }
  });
  assert.deepEqual([...graph.outgoing], ['B']);
  assert.deepEqual([...graph.incoming], ['C']);
  assert.deepEqual([...graph.connected].sort(), ['A','B','C']);
  assert(!graph.partial);
});

test('only permitted non-self links count toward the per-note limit', () => {
  const excluded = Object.fromEntries(Array.from({ length: 201 }, (_, i) => ['private-' + i, 1]));
  const permitted = Array.from({ length: 201 }, (_, i) => 'public-' + i);
  const links = { ...excluded, A: 1, ...Object.fromEntries(permitted.slice(0, 200).map(path => [path, 1])) };
  const graph = linkGraph(['A', ...permitted], 'A', { A: links });
  assert.equal(graph.partial, false);
  assert.deepEqual([...graph.outgoing], permitted.slice(0, 200));
  links[permitted[200]] = 1;
  assert(linkGraph(['A', ...permitted], 'A', { A: links }).partial);
  const dense = Object.fromEntries(Array.from({ length: 2049 }, (_, i) => ['missing-' + i, 1]));
  assert(linkGraph(['A'], 'A', { A: dense }).partial);
});

const target = { path: 'Projects/Design.md', title: 'Design', size: 15, mtime: 1 };
test('linking only touches a safe plain mention and does not target code, properties or hidden paths', () => {
  const prefix = '---\r\ntitle: Design\r\n---\r\n# Design\r\n~~~md\r\nDesign\r\n~~~\r\n!Design\r\nDesigner\r\n| Design |\r\n';
  const before = prefix + 'See Design today.\r\nDesign again.';
  assert.equal(linkProposal(before, target).after, prefix + 'See [[Projects/Design|Design]] today.\r\nDesign again.');
  assert.equal(linkProposal('[[Projects/Design]]', target), null);
  assert.equal(linkProposal('~~~md\nDesign', target), null);
  assert.equal(linkProposal('<!--\nDesign', target), null);
  assert.equal(linkProposal('$$\nDesign', target), null);
  assert.equal(linkProposal('[[Designer]]\nDesign', target).after, '[[Designer]]\n[[Projects/Design|Design]]');
  assert.equal(linkProposal('---\ntitle: Design', target), null);
  assert.equal(linkProposal('Text', { ...target, path: '.obsidian/Design.md' }), null);
  assert.equal(linkProposal('Text', { ...target, path: 'bad]]/Design.md' }), null);
  assert.equal(linkProposal('Topic\r\n', target).after, 'Topic\r\n\r\n- [[Projects/Design|Design]]\r\n');
});

test('wording comparison requires substantial shared phrases', () => {
  const common='one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen';
  const a=phraseSample(common);
  assert.equal(phraseSimilarity(a,phraseSample(common.toUpperCase())),100);
  assert(phraseSimilarity(a,phraseSample(common+' sixteen'))>80);
  assert.equal(phraseSimilarity(a,phraseSample('unrelated note')),0);
  assert.equal(phraseSimilarity(phraseSample('Hi'),phraseSample('Hi')),0);
});

// A tiny DOM fixture exercises real click handlers, including the deferred read boundary.
const bundle=buildSync({absWorkingDir:fileURLToPath(new URL('../', import.meta.url)),entryPoints:['src/discovery-view.ts'],bundle:true,format:'esm',platform:'browser',write:false,target:'es2022'});
const {renderDiscovery}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
class Element extends EventTarget {
  children=[]; value=''; disabled=false; checked=false;
  ownerDocument={defaultView:globalThis};
  constructor(tag='div', options={}, parent=null) {
    super(); this.tag=tag; this.text=options.text??''; this.cls=options.cls??''; this.parent=parent;
  }
  get isConnected(){return !this.parent || this.parent.children.includes(this)&&this.parent.isConnected;}
  empty(){this.children=[];}
  remove(){this.parent.children=this.parent.children.filter(x=>x!==this);}
  setText(t){this.text=t;}
  createEl(tag,opts){const e=new Element(tag,opts,this);this.children.push(e);return e;}
  createDiv(opts){return this.createEl('div',opts);}
  createSpan(opts){return this.createEl('span',opts);}
  all(){return [this,...this.children.flatMap(e=>e.all())];}
  contains(child){return this.all().includes(child);}
  querySelectorAll(tags){return this.all().filter(item=>tags.split(',').includes(item.tag));}
  button(name){const el=this.all().find(e=>e.tag==='button'&&e.text===name);assert(el,name);return el;}
  click(){if(!this.disabled)this.dispatchEvent(new Event('click'));}
}
async function until(check){
  for(let i=0;i<200;i++){if(check())return;await new Promise(r=>setTimeout(r,3));}
  assert.fail('Tool did not settle');
}
function fixture(mode) {
  const panel=new Element();
  const files=new Map([['Plan.md','Read Design today.'],[target.path,'Team\nDesign decision\nNo extras'],['Other.md','Something else']]);
  const events=[];
  const ctx={
    source:{path:'Plan.md',title:'Plan',size:4,mtime:9},
    app:{metadataCache:{resolvedLinks:{}}},current:()=>true,status:text=>events.push(['status',text]),
    files:()=>[ctx.source,target,{path:'Other.md',title:'Other',size:10,mtime:0}],
    read:async path=>{events.push(['read',path]);return files.get(path);},
    open:async(path,line)=>events.push(['open',path,line]),
    ask:async(_,json)=>{events.push(['ask',JSON.parse(json)]);return 'Based on [1].';},
    link:async(...args)=>{events.push(['link',...args]);}
  };
  renderDiscovery(panel,ctx,mode);
  return {panel,ctx,events,files};
}

test('search sends only explicitly selected excerpts and opens the cited live line',async()=>{
  const {panel,events,files}=fixture('search');
  const input=panel.querySelectorAll('input')[0];
  assert.equal(events.length,0);
  input.value='Decision'; panel.button('Find passages').click();
  await until(()=>!input.disabled);
  assert(events.every(e=>e[0]==='read'));
  const check=panel.querySelectorAll('input')[1];check.checked=true;check.dispatchEvent(new Event('change'));
  panel.button('Ask AI · 1 selected').click();await until(()=>!input.disabled);
  const request=events.find(e=>e[0]==='ask')[1];
  assert.equal(request.excerpts.length,1);assert(!JSON.stringify(request).includes('Projects/'));
  assert.equal(request.excerpts[0].firstLine,2);
  panel.button('[1] Lines 2–3').click();await until(()=>!input.disabled);
  assert.deepEqual(events.at(-1),['open',target.path,2]);
  files.set(target.path,'Draft changed.');
  panel.button('Ask AI · 1 selected').click();await until(()=>!input.disabled);
  assert.equal(events.filter(e=>e[0]==='ask').length,1);
});

test('link planning is local, verifies the source again, and cannot apply stale edits',async()=>{
  const {panel,events,files,ctx}=fixture('related');
  const refresh=panel.button('Find related notes');
  refresh.click();await until(()=>!refresh.disabled);
  files.set('Plan.md','New Design draft');
  panel.button('Review link').click();await until(()=>!refresh.disabled);
  assert(!events.some(e=>e[0]==='link'));
  refresh.click();await until(()=>!refresh.disabled);
  panel.button('Review link').click();await until(()=>!refresh.disabled);
  assert.deepEqual(events.at(-1),['link',ctx.source.path,'New Design draft',target]);
  assert(!events.some(e=>e[0]==='ask'));
});

test('a stopped scan discards its pending result without reading the next note',async()=>{
  const {panel,ctx}=fixture('search');
  let finish,reads=0;
  ctx.read=()=>{reads++;return new Promise(resolve=>{finish=resolve;});};
  panel.querySelectorAll('input')[0].value='Design';
  panel.button('Find passages').click();await until(()=>!!finish);
  panel.button('Stop scan').click();finish('Design');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(reads,1);
  assert(!panel.all().some(e=>e.cls==='y-tools-card'));
});

test('duplicate mode compares content despite different names and only shows local evidence',async()=>{
  const {panel,events,files}=fixture('duplicates');
  files.set('Other.md',files.get('Plan.md'));
  const check=panel.button('Find copies');check.click();await until(()=>!check.disabled);
  assert(panel.all().some(e=>e.text==='Identical text'));
  assert(events.every(e=>e[0]==='read'));
  assert.equal(panel.all().filter(e=>e.cls==='y-tools-card').length,1);
});

test('scans cap reads and rendering independently, and paginate only on demand',async()=>{
  const {panel,ctx,events}=fixture('search');
  ctx.files=()=>Array.from({length:2000},(_,i)=>({path:i+'.md',title:'Design '+i,size:16,mtime:i}));
  ctx.read=async path=>{events.push(['read',path]);return 'Design entry'};
  const input=panel.querySelectorAll('input')[0]; input.value='Design';
  panel.button('Find passages').click();await until(()=>!input.disabled);
  assert.equal(events.length,32);assert.equal(panel.all().filter(e=>e.cls==='y-tools-card').length,10);
  panel.button('Next').click();await until(()=>!input.disabled);
  assert.equal(events.length,32);assert.equal(panel.all().filter(e=>e.cls==='y-tools-card').length,10);
  panel.button('Check next notes').click();await until(()=>!input.disabled);
  assert.equal(events.length,64); assert.equal(panel.all().filter(e=>e.cls==='y-tools-card').length,10);
});

test('current-note scope and changed excerpts do not leak indexed links or other note contents',async()=>{
  const {panel,events,ctx}=fixture('related');
  ctx.files=()=>[ctx.source];
  ctx.app.metadataCache.resolvedLinks={'Private.md':{'Plan.md':1}};
  const check=panel.button('Find related notes');check.click();await until(()=>!check.disabled);
  assert.equal(events.length,0);
  assert(!panel.all().some(e=>String(e.text).includes('Private.md')));
});

test('find unlinked notes still works after 201 excluded targets',async()=>{
  const {panel,events,ctx}=fixture('related');
  const links=Object.fromEntries(Array.from({length:201},(_,i)=>['Private/'+i+'.md',1]));
  ctx.app.metadataCache.resolvedLinks={'Plan.md':{...links,[target.path]:1}};
  const check=panel.button('Find unlinked notes');
  check.click();await until(()=>!check.disabled);
  assert.deepEqual(events,[['read','Plan.md'],['read','Other.md']]);
  assert(panel.all().some(e=>e.text==='Other'));
  assert(!panel.all().some(e=>e.text.includes('Private/')));
});

test('explaining one local recommendation explicitly sends only two bounded excerpts',async()=>{
  const {panel,events}=fixture('related');
  const refresh=panel.button('Find related notes');
  refresh.click();await until(()=>!refresh.disabled);
  assert(!events.some(e=>e[0]==='ask'));
  panel.button('Explain with AI').click();await until(()=>!refresh.disabled);
  const asks=events.filter(e=>e[0]==='ask');
  assert.equal(asks.length,1);
  assert.deepEqual(Object.keys(asks[0][1]),['current','candidate']);
  assert.equal(asks[0][1].candidate.title,'Design');
  assert(!JSON.stringify(asks[0][1]).includes('Other.md'));
  assert(!events.some(e=>e[0]==='link'));
  assert(panel.all().some(e=>e.text.includes('Based on [1].')));
});

test('last cited answer keeps its original question and locations through another search and can be copied or cleared',async()=>{
  const {panel,events,files,ctx}=fixture('search');
  const input=panel.querySelectorAll('input')[0];
  const search=async term=>{
    input.value=term; input.dispatchEvent(new Event('input'));
    panel.button('Find passages').click(); await until(()=>!input.disabled);
  };
  const submit=async()=>{
    const check=panel.querySelectorAll('input')[1];check.checked=true;check.dispatchEvent(new Event('change'));
    panel.button('Ask AI · 1 selected').click();await until(()=>!input.disabled);
  };
  let copied='';
  panel.ownerDocument={defaultView:{navigator:{clipboard:{writeText:async text=>{copied=text;}}}}};
  await search('Decision'); await submit();
  await search('Something');
  assert.equal(panel.all().filter(e=>e.text==='Last answer · Decision').length,1);
  panel.button('Copy answer').click();await until(()=>!input.disabled);
  assert.equal(copied,'Based on [1].');
  panel.button('Copy question, answer and paths').click();await until(()=>!input.disabled);
  assert(copied.includes('Decision')&&copied.includes('Based on [1].')&&copied.includes(target.path));
  assert(!copied.includes('Something'));
  assert.equal(copied,'Decision\n\nBased on [1].\n\n[1] Lines 2–3 · '+target.path);
  panel.button('[1] Lines 2–3').click();await until(()=>!input.disabled);
  assert.deepEqual(events.at(-1),['open',target.path,2]);
  files.set(target.path,'Replacement body');
  panel.button('[1] Lines 2–3').click();await until(()=>!input.disabled);
  assert.equal(events.filter(e=>e[0]==='open').length,1);
  ctx.ask=async()=>{throw Error('Cancelled.');};
  await submit();
  assert(panel.all().some(e=>e.text==='Last answer · Decision'));
  ctx.ask=async()=> 'Fresh answer';
  panel.button('Ask AI · 1 selected').click();await until(()=>!input.disabled);
  assert(!panel.all().some(e=>e.text==='Last answer · Decision'));
  assert(panel.all().some(e=>e.text==='Last answer · Something'));
  panel.button('Clear answer').click();await until(()=>!input.disabled);
  assert(!panel.all().some(e=>e.text==='Fresh answer'));
});
