import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { build } from 'esbuild';
import { utils, write } from 'xlsx';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const built = await build({ absWorkingDir: cwd, bundle: true, platform: 'browser', format: 'cjs',
  write: false, external: ['obsidian'], define: { __EXCEL_WORKER__: '"stub"' },
  stdin: { resolveDir: cwd, contents: 'export * from "./src/eml-existing-excel";export { NO_TABLES } from "./src/excel-preview";' } });
const hash = data => createHash('sha256').update(new Uint8Array(data)).digest('hex');
const bytes = s => new TextEncoder().encode(s).buffer;
const policy = { configDir: '.obsidian', excluded: [] };
const ref = (i,ext='xlsx') => 'Mail/Email files/Order/00'+i+'-data.'+ext;
const link = (i,ext) => '\n\ndata.'+(ext||'xlsx')+'  \n[['+ref(i,ext)+']]\n';
const base = '# Order\n\n## Message\n\nOriginal\n\n## Attachments';

function fixture(body) {
  const files=new Map(), reads=[], writes=[], sent=[];
  const file=(path,data)=> {
    const f={path,name:path.split('/').at(-1),data,stat:{size:typeof data==='string'?Buffer.byteLength(data):data.byteLength,mtime:1}};
    files.set(path,f);
    return f;
  };
  const note=file('Mail/Order.md',body);
  const vault={
    getFileByPath:p=>files.get(p)??null,
    read:async f=>f.data,
    readBinary:async f=>{reads.push(f.path);return f.data},
    process:async (f,transform)=>{
      assert.equal(f,note); f.data=transform(f.data); f.stat.size=Buffer.byteLength(f.data);f.stat.mtime++;
      writes.push(f.path);return f.data;
    },
  };
  const editors=[];
  class MarkdownView {
    constructor(){this.file=note;this.editor={getValue:()=>note.data+' unsaved'}}
    getMode(){return 'source'}
  }
  // The actual worker is tested separately. Record the order of lazy reads and preview requests.
  class Worker {
    postMessage({data}){
      sent.push({value:hash(data),reads:reads.length});
      const markdown=body.includes(' · Partial')?'> [!example]+ Data · 2 rows · 1–2\n>\n> | Row | A |\n> | ---: | --- |\n> | 1 | earlier |\n> | 2 | later |\n\n':'> | '+sent.length+' |\n\n';
      queueMicrotask(()=>this.onmessage({data:{markdown,partial:false}}));
    }
    terminate(){}
  }
  const context={module:{exports:{}},exports:{},require:()=>({MarkdownView}),crypto,TextEncoder,TextDecoder,Blob,URL,Worker,
    DataView,Uint8Array,ArrayBuffer,atob,btoa,ReadableStream,window:{setTimeout,clearTimeout,setInterval,clearInterval}};
  vm.runInNewContext(built.outputFiles[0].text,context);
  const app={vault,workspace:{getLeavesOfType:()=>editors}};
  const {planExistingExcel,NO_TABLES}=context.module.exports;
  const plan=(live=()=>true)=>planExistingExcel(app,note,policy,live);
  return {plan,note,reads,writes,sent,files,vault,file,NO_TABLES,edit:()=>editors.push({view:new MarkdownView()})};
}

test('legacy CRLF failure notices are removed after success while following annotations remain byte-for-byte',async()=>{
  const f=fixture('');
  const annotation='My annotation\r\nDo not change.\r\n';
  f.note.data=(base+link(1)+f.NO_TABLES).replaceAll('\n','\r\n')+annotation;
  f.note.stat.size=Buffer.byteLength(f.note.data);
  f.file(ref(1),bytes('test'));
  const plan=await f.plan();
  assert(plan.retry);assert(!plan.usesEmail);
  assert.equal(f.reads.length+f.writes.length,0);
  assert.equal(await plan.apply(),'ok');
  assert(f.note.data.includes(annotation));
  assert.doesNotMatch(f.note.data,/No preview available|(?<!\r)\n/);
  assert.equal((f.note.data.match(/^## Excel tables/gm)||[]).length,1);
  assert.equal(await f.plan(),null);
});

test('only generated failure reports adjacent to a marker are removed, including at the end of a trimmed note',async()=>{
  const report='_Excel · 001-data.xlsx · timeout · Local conversion timed out. Retry or use a smaller workbook._';
  for (const suffix of ['',report+'\n\n','My note\n'+report+'\n\n']) {
    const f=fixture('');
    f.note.data=(base+link(1)+f.NO_TABLES+suffix).trimEnd();
    f.note.stat.size=Buffer.byteLength(f.note.data);
    f.file(ref(1),bytes('test'));
    const plan=await f.plan();
    assert(plan.retry);
    assert.equal(await plan.apply(),'ok');
    assert(!f.note.data.includes('No preview available'));
    assert.equal(f.note.data.includes(report),suffix.startsWith('My note'));
  }
});

test('partial append keeps missing workbook retriable and only loads visible pending items later',async()=>{
  const f=fixture(base+link(1)+link(2));
  f.file(ref(1),bytes('first'));
  const first=await f.plan();
  assert(!first.retry);assert(!first.usesEmail);
  assert.equal(await first.apply(),'partial');
  assert.match(f.note.data,/Pending Excel table/);
  assert.deepEqual(f.reads,[ref(1)]);
  assert.equal(await f.plan(),null);
  f.file(ref(2),bytes('second'));
  f.note.data=f.note.data.replaceAll('\n','\r\n')+'Personal text';
  const retry=await f.plan();
  assert.deepEqual([...retry.names],[ref(2)]);
  assert.equal(await retry.apply(),'ok');
  assert.equal((f.note.data.match(/^## Excel tables/gm)||[]).length,1);
  assert.deepEqual(f.reads,[ref(1),ref(2)]);
  assert.match(f.note.data,/Personal text/);
  assert.doesNotMatch(f.note.data,/Pending Excel table|Preview unavailable|_Excel ·/);
  assert.equal(await f.plan(),null);
});

test('manual conversion streams one input per worker and deferred books can be handled on a later pass',async()=>{
  const f=fixture(base+[1,2,3,4,5].map(i=>link(i)).join(''));
  for(let i=1;i<=5;i++)f.file(ref(i),bytes('sheet-'+i));
  const plan=await f.plan();
  assert.equal(f.reads.length,0);
  assert.equal(await plan.apply(),'partial');
  assert.deepEqual(f.sent.map(x=>x.reads),[1,2,3,4]);
  const pending=await f.plan();
  assert.deepEqual([...pending.names],[ref(5)]);
  assert.equal(await pending.apply(),'ok');
  assert.equal(f.sent.length,5);
  assert.equal(new Set(f.sent.map(x=>x.value)).size,5);
  assert.equal(await f.plan(),null);
});

test('four inaccessible pending workbooks cannot prevent approval of the remaining ninth workbook',async()=>{
  const f=fixture(base+Array.from({length:9},(_,i)=>link(i+1)).join(''));
  for(let i=1;i<=9;i++)f.file(ref(i),bytes('test-'+i));
  assert.equal(await (await f.plan()).apply(),'partial');
  const before=f.note.data;
  const original=f.vault.readBinary;
  f.vault.readBinary=async file=>{if(file.path!==ref(9))throw Error('offline');return original(file)};
  const next=await f.plan();
  assert.equal(await next.apply(),'unavailable');
  assert.equal(f.note.data,before);
  assert.equal(await next.apply(undefined,4),'stale');
  assert.equal(await next.apply(undefined,1),'partial');
  assert.deepEqual(f.reads,[ref(1),ref(2),ref(3),ref(4),ref(9)]);
  assert.equal(f.sent.length,5);
  assert.equal((f.note.data.match(/^## Excel tables/gm)||[]).length,1);
  assert.equal((f.note.data.match(/^### Pending Excel table/gm)||[]).length,4);
  assert.deepEqual([...(await f.plan()).names],[ref(5),ref(6),ref(7),ref(8)]);
});

test('rebuilding an earlier partial section backs up first and preserves annotations, originals and links',async()=>{
  const original=base.replace('# Order','# Order\n<!-- yoofloe-email:v1 '+'1'.repeat(64)+' - -->')+link(1)+
    '\n## Excel tables\n\nStored values · Expand a sheet to see the original row numbers and column letters.\n\n'+
    '### data.xlsx\n\n> [!example]- Data · 1 row · Partial\n>\n> | Row | A |\n> | ---: | --- |\n> | 1 | earlier |\n\n'+
    '_Partial preview. See the original workbook for omitted data._\nUser annotation\n';
  for(const issue of ['none','backup','corrupt','edited','changed','missing link','renamed workbook','redirect','same basename','changed values','short ellipsis']){
    const f=fixture(original);
    f.file(ref(1),bytes('test'));
    const copies=new Map();f.vault.configDir='.obsidian';
    f.vault.adapter={exists:async p=>copies.has(p),mkdir:async()=>{},
      write:async (p,t)=>{if(issue==='backup')throw Error('offline');copies.set(p,t);if(issue==='changed')f.note.data+='change'},
      read:async p=>issue==='corrupt'?'bad':copies.get(p)};
    if(issue==='edited')f.note.data=f.note.data.replace('earlier |','earlier |\nMy own comment');
    if(issue==='missing link')f.note.data=f.note.data.replace('_Partial preview.','### missing.xlsx\n> | 2 | preserve this |\n_Partial preview.');
    if(issue==='renamed workbook')f.note.data=f.note.data.replace('### data.xlsx','### other.xlsx');
    if(issue==='redirect'||issue==='same basename'){
      const replacement=issue==='redirect'?ref(1).replace('data.xlsx','different.xlsx'):ref(1).replace('/Order/','/Other/');
      f.note.data=f.note.data.replace(ref(1),replacement);
      f.file(replacement,bytes('other'));
    }
    if(issue==='changed values')f.note.data=f.note.data.replace('1 | earlier','1 | unknown');
    if(issue==='short ellipsis')f.note.data=f.note.data.replace('1 | earlier','1 | ear…');
    const plan=await f.plan();
    if(['edited','missing link','renamed workbook','redirect','same basename'].includes(issue)){assert.equal(plan,null);assert.equal(copies.size,0);continue;}
    assert(plan.rebuild);assert.equal(copies.size,0);
    const result=await plan.apply();
    if(issue==='short ellipsis')assert.equal(result,'mismatch');
    if(issue!=='none'){assert.notEqual(result,'ok');assert.equal(f.writes.length,0);continue;}
    assert.equal(result,'ok');
    assert.deepEqual([...copies.values()],[original]);
    assert.equal(f.writes.length,1);
    assert(f.note.data.includes(link(1)));assert(f.note.data.endsWith('User annotation\n'));
    assert(!f.note.data.includes('Partial'));assert.equal(await f.plan(),null);
  }
});

test('repeated pending blocks are ambiguous and cannot result in two copies of a section',async()=>{
  const marker='### Pending Excel table\n\n001-data.xlsx · Preview unavailable.\n\n';
  const f=fixture(base+link(1)+'## Excel tables\n\n'+marker+marker);
  f.file(ref(1),bytes('test'));
  assert.equal(await f.plan(),null);
  assert.equal(f.writes.length+f.reads.length,0);
});

test('an unchanged timestamp cannot hide a concurrent note edit or source size mismatch',async()=>{
  for(const reason of ['edited','short read','changed between files','cancelled']) {
    const f=fixture(base+link(1)+link(2));
    const a=f.file(ref(1),bytes('one'));
    f.file(ref(2),bytes('two'));
    let active=true;
    const plan=await f.plan(()=>active);
    if(reason==='short read')a.data=bytes('x');
    if(reason==='edited')f.note.data=f.note.data.replace('Original','New data');
    const outcome=await plan.apply(i=>{
      if(i===2 && reason==='changed between files')a.stat.mtime++;
      if(i===2 && reason==='cancelled')active=false;
    });
    assert.equal(outcome,'stale',reason);
    assert.equal(f.writes.length,0);
    assert(f.reads.length<=1);
  }
});

function original() {
  const book=utils.book_new();
  utils.book_append_sheet(book,utils.aoa_to_sheet([['Quantity'],[9]]),'Data');
  const data=write(book,{bookType:'xlsx',type:'buffer'});
  const raw=bytes(['From: Sender <sender@example.invalid>','Subject: Order','Content-Type: multipart/mixed; boundary=b','',
    '--b','Content-Type: text/plain','','Original',
    '--b','Content-Type: application/octet-stream','Content-Disposition: attachment; filename="data.xlsx"',
    'Content-Transfer-Encoding: base64','',data.toString('base64'),'--b--',''].join('\r\n'));
  const stamp='<!-- yoofloe-email:v1 '+hash(raw)+' - -->';
  return {data,raw,stamp};
}

test('a missing export can be previewed from the exact approved sibling email without recreating attachments',async()=>{
  const {raw,data,stamp}=original();
  const f=fixture(base.replace('# Order','# Order\n'+stamp)+link(1));
  const source=f.file('Mail/Order.eml',raw);
  const plan=await f.plan();
  assert(plan.usesEmail);assert(plan.names.includes(source.path));
  assert.equal(f.reads.length+f.sent.length+f.writes.length,0);
  assert.equal(await plan.apply(),'ok');
  assert.deepEqual(f.reads,[source.path]);
  assert.deepEqual(f.sent.map(s=>s.value),[hash(data)]);
  assert.deepEqual(f.writes,[f.note.path]);assert.equal(f.files.size,2);
  assert(f.note.data.includes('[['+ref(1)+']]'));
  assert.equal(source.data,raw);
  assert.equal(await f.plan(),null);
});

test('unverified fallback inputs, stale approvals and ambiguous basename matches never change a note',async()=>{
  const {raw,stamp}=original();
  for(const reason of ['source changed','wrong sibling','no stamp','wrong label','new link','ambiguous','edited','unsaved','cancelled','changed path','concurrent edit']){
    const text=base.replace('# Order','# Order\n'+(reason==='no stamp'?'':stamp))+
      (reason==='wrong label'?link(1).replace('data.xlsx  ','bill.xlsx  '):link(1))+
      (reason==='ambiguous'?link(1).replace('/Order/','/Other/'):'');
    const f=fixture(text);
    const source=f.file(reason==='wrong sibling'?'Other/Order.eml':'Mail/Order.eml',raw.slice(0));
    let live=true;
    const plan=await f.plan(()=>live);
    if(['wrong sibling','no stamp','ambiguous'].includes(reason)){assert.equal(plan,null,reason);continue;}
    if(reason==='source changed')new Uint8Array(source.data)[1]^=1;
    if(reason==='new link')f.file(ref(1),bytes('new file'));
    if(reason==='unsaved')f.edit();
    if(reason==='edited')f.note.data+=' user edit';
    if(reason==='cancelled')live=false;
    if(reason==='changed path')source.path='Moved.eml';
    if(reason==='concurrent edit'){
      const process=f.vault.process;
      f.vault.process=async(...args)=>{f.note.data+=' changed';return process(...args)};
    }
    assert(['stale','unavailable'].includes(await plan.apply()),reason);
    assert.deepEqual(f.writes,[],reason);
    if(!['source changed','wrong label','concurrent edit'].includes(reason))assert.equal(f.reads.length,0,reason);
    if(reason!=='concurrent edit')assert.equal(f.sent.length,0,reason);
  }
});

test('larger OOXML inputs can be approved without reading bytes, oversized or legacy inputs are not read',async()=>{
  for(const [ext,mb,allowed] of [['xlsx',20,true],['xlsm',20,true],['xlsx',21,false],['xlsb',9,false],['xls',5,false]]){
    const f=fixture(base+link(1,ext));
    f.file(ref(1,ext),bytes('data')).stat.size=mb*1024*1024;
    assert.equal(!!await f.plan(),allowed,ext);
    assert.equal(f.reads.length+f.writes.length,0);
  }
});
