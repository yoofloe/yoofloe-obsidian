import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveObjectURL } from 'node:buffer';
import vm from 'node:vm';
import { CFB, utils, write } from 'xlsx';
import { emailPackage } from '../dist/eml.js';

// Exercise the exact bundled worker, isolated from the filesystem, network and vault.
let workers = 0, closed = 0;
class Worker {
  constructor(url) {
    workers++;
    this.source = resolveObjectURL(url).text();
  }
  postMessage(data) {
    void this.source.then(source => {
      if (this.stopped) return;
      const self = { postMessage: result => this.onmessage({ data: result }) };
      const context = { self, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, DataView, atob, btoa,
        ReadableStream,DecompressionStream:globalThis.DecompressionStream };
      vm.runInNewContext(source, context);
      self.onmessage({ data });
    }).catch(error => { console.error(error.message.slice(0,100)); this.onerror({ preventDefault() {} }); });
  }
  terminate() { closed++; this.stopped = true; }
}
globalThis.Worker = Worker;
globalThis.window = { setTimeout, clearTimeout, setInterval, clearInterval };
const dir = 'Mail/Email files/Review';
function workbook(bookType = 'xlsx', rows = [['Id', 'City', 'Qty', 'Flag'], [1, 'Łódź', 0, true]], setup) {
  const wb = utils.book_new();
  const ws = utils.aoa_to_sheet(rows);
  utils.book_append_sheet(wb, ws, '발송');
  setup?.(wb,ws);
  const result = Buffer.from(write(wb, { type: 'array', bookType, compression:true, cellStyles:true }));
  if (bookType !== 'xls' || !ws['!rows']?.[1]?.hidden) return result;
  // The legacy test writer omits BIFF ROW records. Include a real hidden-row flag in this fixture.
  const container = CFB.read(result, { type:'buffer' });
  const stream = CFB.find(container,'Workbook'), bytes = Buffer.from(stream.content);
  const row = Buffer.alloc(20);
  row.writeUInt16LE(0x0208,0); row.writeUInt16LE(16,2);
  row.writeUInt16LE(1,4); row.writeUInt16LE(3,8); row[16]=0x20;
  const starts=[];
  let offset=0;
  while (offset+4<=bytes.length) {
    const tag=bytes.readUInt16LE(offset), len=bytes.readUInt16LE(offset+2);
    if(tag===0x0085) starts.push(offset+4);
    offset+=4+len;
    if(tag===0x0200) break;
  }
  assert(offset<bytes.length && starts.length>0);
  for(const p of starts) if(bytes.readUInt32LE(p)>=offset) bytes.writeUInt32LE(bytes.readUInt32LE(p)+row.length,p);
  stream.content=Buffer.concat([bytes.subarray(0,offset),row,bytes.subarray(offset)]);
  stream.size=stream.content.length;
  return CFB.write(container,{type:'buffer'});
}
function email(...parts) {
  const sections = parts.map(([bytes, name]) =>
    '--group\nContent-Type: application/octet-stream\nContent-Disposition: attachment; filename="'+name+'"\nContent-Transfer-Encoding: base64\n\n'+bytes.toString('base64')+'\n');
  return new TextEncoder().encode(('Subject: Order\nMIME-Version: 1.0\nContent-Type: multipart/mixed; boundary=group\n\n'+
    '--group\nContent-Type: text/plain; charset=UTF-8\n\nBody\n'+sections.join('')+'--group--\n').replace(/\n/g,'\r\n')).buffer;
}

for (const ext of ['xlsx','xlsb','xls','xlsm']) test(ext+' retains values, coordinates and raw attachments without Excel', async()=>{
  const data = workbook(ext);
  const bytes = email([data,'order.'+ext]);
  const result = await emailPackage(bytes,dir,true,true);
  assert.match(result.markdown,/## Excel tables/);
  assert.match(result.markdown,/발송/);
  assert.match(result.markdown,/Łódź/);
  assert.match(result.markdown,/\| 2 \| 1 \| Łódź \| 0 \|/);
  assert.match(result.markdown,/TRUE/);
  assert(result.markdown.lastIndexOf('## Excel tables')>result.markdown.indexOf('## Attachments'));
  for(const row of result.markdown.split('\n').filter(l=>l.startsWith('> |'))) assert(row.split('|').length<=6);
  assert.deepEqual(Buffer.from(result.assets[0].data),data);
  assert.equal(result.previewPartial,false);
  assert.equal(result.canTrash,true);
  assert.equal(workers,closed);
});

test('the preview works with file export off, old preferences stay off and non-Excel mail starts no workers',async()=>{
  const bytes=email([workbook(),'order.xlsx']),before=workers;
  const legacy=await emailPackage(bytes,dir);
  assert(!legacy.markdown.includes('Excel tables'));
  await emailPackage(email([Buffer.from('abc'),'ordinary.txt']),dir,true,true);
  assert.equal(workers,before);
  const result=await emailPackage(bytes,undefined,false,true);
  assert.equal(result.assets.length,0);
  assert.match(result.markdown,/Łódź/);
  assert.doesNotMatch(result.markdown,/Email files/);
  assert.equal(result.canTrash,false);
});

for (const ext of ['xlsx','xlsb','xls','xlsm']) test(ext+' excludes hidden rows, columns, sheets and formula instructions',async()=>{
  const data=workbook(ext,[['Visible','PRIVATE_COLUMN','Total'],['PRIVATE_ROW','Value',1],['Item','Value',25]],(wb,ws)=>{
    ws['!rows']=[{},{hidden:true},{}];
    ws['!cols']=[{wch:12},{wch:12,hidden:true},{wch:12}];
    ws.C3.f='NEVER_EVALUATE(1234)';
    ws.A3.l={Target:'https://remote.invalid/path'};
    utils.book_append_sheet(wb,utils.aoa_to_sheet([['PRIVATE_DATA']]),'HiddenTab');
    utils.book_set_sheet_visibility(wb,1,2);
  });
  const result=await emailPackage(email([data,'stats.'+ext]),dir,true,true);
  assert.match(result.markdown,/Visible/);
  assert.match(result.markdown,/\| 3 \| Item \| 25 \|/);
  assert.doesNotMatch(result.markdown,/PRIVATE|HiddenTab|NEVER_EVALUATE|remote\.invalid/);
});

test('sparse cells, formatting and inert Markdown preserve values without expanding large dimensions',async()=>{
  const data=workbook('xlsx',[[12,'a|b','![[Note]]','<script>'],['https://tracker.invalid',0.15,'=RUN()',false]],(_wb,ws)=>{
    ws.A1.z='00000';ws.B2.z='0%';
    ws.A200={t:'s',v:'Below limit'};ws['!ref']='A1:D200';
  });
  const result=await emailPackage(email([data,'table.xlsx']),dir,true,true);
  assert.match(result.markdown,/00012/);
  assert.match(result.markdown,/15&#37;/);
  assert.match(result.markdown,/a&#124;b/);
  assert.doesNotMatch(result.markdown,/<script>|!\[\[Note|https:\/\//);
  assert.match(result.markdown,/\| 200 \| Below limit/);
  assert(!result.previewPartial);
  assert(result.canTrash);
});

test('a failed or cancelled preview leaves the message and originals intact',async()=>{
  const bytes=email([workbook(),'order.xlsx']);
  const result=await emailPackage(bytes,dir,true,true,()=>false);
  assert.equal(result.assets.length,1);
  assert.match(result.markdown,/Body/);
  assert(!result.canTrash);
  const prev=globalThis.Worker;
  try {
    globalThis.Worker=undefined;
    const unsupported=await emailPackage(bytes,dir,true,true);
    assert.equal(unsupported.assets.length,1);
    assert.match(unsupported.markdown,/No preview available/);
    assert.equal(unsupported.excelIssues[0].code,'runtime');
    assert.match(unsupported.markdown,/001-order.xlsx · runtime/);
    assert.doesNotMatch(unsupported.markdown,/^## Excel tables$/m);
    assert(!unsupported.canTrash);
  } finally { globalThis.Worker=prev; }
});

test('timeout stops the worker exactly once, ignores late output and preserves the email and workbook',async()=>{
  const prev=globalThis.Worker, originalTimer=window.setTimeout;
  const data=workbook(), bytes=email([data,'slow.xlsx']);
  let terminate=0,worker;
  try {
    window.setTimeout=fn=>setTimeout(fn,1);
    globalThis.Worker=class {
      constructor(){worker=this}
      postMessage(){}
      terminate(){terminate++}
    };
    const result=await emailPackage(bytes,dir,true,true);
    worker.onmessage({data:{markdown:'TOO LATE',partial:false}});
    assert.equal(terminate,1);
    assert.equal(result.excelIssues[0].code,'timeout');
    assert.match(result.markdown,/001-slow.xlsx · timeout/);
    assert.doesNotMatch(result.markdown,/TOO LATE/);
    assert.equal(Buffer.compare(Buffer.from(result.assets[0].data),data),0);
    assert(!result.canTrash);
  } finally { globalThis.Worker=prev;window.setTimeout=originalTimer; }
});

test('all populated coordinates survive a sparse opening and an empty workbook gives a reason',async()=>{
  const bytes=workbook('xlsx',[],(_wb,ws)=>{
    ws.A129={t:'s',v:'Late value'};ws.B129={t:'s',v:'PRIVATE_COLUMN'};
    ws['!cols']=[{},{hidden:true}];ws.A513={t:'s',v:'BELOW_LIMIT'};ws['!ref']='A1:B513';
  });
  const deferred=await emailPackage(email([bytes,'sparse.xlsx']),dir,true,true);
  assert.match(deferred.markdown,/\| 129 \| Late value/);
  assert.doesNotMatch(deferred.markdown,/PRIVATE_COLUMN/);
  assert.match(deferred.markdown,/\| 513 \| BELOW&#95;LIMIT/);
  assert(!deferred.previewPartial);assert(deferred.canTrash);
  const empty=await emailPackage(email([workbook('xlsx',[['']]),'empty.xlsx']),dir,true,true);
  assert.equal(empty.excelIssues[0].code,'empty');
  assert.match(empty.markdown,/No visible saved values/);assert(!empty.canTrash);
});

test('the actual bundled worker retries a large worksheet and preserves original bytes and cleanup policy',async()=>{
  const base=workbook('xlsx',[['First'],['Second']]);
  const z=CFB.read(base,{type:'buffer'}),entry=CFB.find(z,'/xl/worksheets/sheet1.xml');
  const extra='<row r="35000"><c r="A35000" t="str"><v>OMITTED</v></c></row>';
  const xml=Buffer.from(entry.content).toString().replace('</sheetData>',extra+'</sheetData>')
    .replace('</worksheet>',' '.repeat(8*1024*1024)+'</worksheet>');
  entry.content=Buffer.from(xml);entry.size=entry.content.length;
  const book=Buffer.from(CFB.write(z,{fileType:'zip',type:'array',compression:false}));
  const result=await emailPackage(email([book,'large.xlsx']),dir,true,true);
  assert.deepEqual(result.excelIssues,[]);
  assert.match(result.markdown,/First/);assert.match(result.markdown,/\| 35000 \| OMITTED/);
  assert.doesNotMatch(result.markdown,/Partial/);
  assert.equal(result.canTrash,true);assert.equal(result.previewPartial,false);
  assert.equal(Buffer.compare(Buffer.from(result.assets[0].data),book),0);
});

test('wide sheets preserve late columns, all five workbooks and narrow Markdown groups',async()=>{
  const data=workbook('xlsx',[Array.from({length:92},(_,i)=>'C'+i),Array.from({length:92},(_,i)=>i)]);
  const before=workers;
  const result=await emailPackage(email(...Array.from({length:5},(_,i)=>[data,'file'+i+'.xlsx'])),dir,true,true);
  assert.equal(workers-before,5);
  assert.equal(result.assets.length,5);
  assert(result.canTrash);
  assert.equal(result.markdown.match(/^### file/gm).length,5);
  assert.match(result.markdown,/C79/);
  assert.match(result.markdown,/C80/);assert.equal(result.markdown.split('C91').length,6);
  for(const row of result.markdown.split('\n').filter(l=>l.startsWith('> |'))) assert(row.split('|').length<=6);
  assert(Buffer.byteLength(result.markdown)<2*1024*1024);
});

test('late sheets and long cell values are preserved in full without breaking narrow tables',async()=>{
  const data=workbook('xlsx',[['start']],wb=>{
    for(let i=2;i<=20;i++)utils.book_append_sheet(wb,utils.aoa_to_sheet([['Row '+i,'Long'.repeat(100)+'Z'+i]]),'Tab'+i);
  });
  const result=await emailPackage(email([data,'all.xlsx']),dir,true,true);
  assert.match(result.markdown,/Tab20/);
  assert(result.markdown.replaceAll('<wbr>','').includes('Long'.repeat(100)+'Z20'));
  assert(!result.previewPartial);assert(result.canTrash);
});

test('a failed workbook near the note limit is recorded or refuses the note, never silently accepted',async()=>{
  const file=workbook();
  const content=new TextDecoder().decode(email([file,'empty.xlsx']));
  const prev=globalThis.Worker;
  try{
    globalThis.Worker=undefined;
    const bytes=extra=>new TextEncoder().encode(content.replace('\r\nBody\r\n','\r\nBody\r\n'+
      ('A'.repeat(1000)+'\r\n').repeat(2080)+'B'.repeat(extra)+'\r\n')).buffer;
    const initial=await emailPackage(bytes(1),dir,true,false);
    const extra=2*1024*1024-Buffer.byteLength(initial.markdown)-110;
    assert(extra>0);
    const result=await emailPackage(bytes(extra),dir,true,true);
    assert(!result.canTrash && result.previewPartial);
    assert(result.markdown.includes('No preview available'));
    await assert.rejects(emailPackage(bytes(extra+106),dir,true,true),/too large/);
  }finally{globalThis.Worker=prev}
});

test('a multi-page workbook keeps every coordinate exactly once and publishes links to all pages',async()=>{
  const values=Array.from({length:6500},(_,i)=>['Order-'+String(i).padStart(6,'0'),'Value '+i,1,2,3,4,5,6,7,8]);
  const data=workbook('xlsx',values);
  const result=await emailPackage(email([data,'orders.xlsx']),dir,true,true,()=>true,undefined,'Mail/');
  assert(!result.previewPartial);assert(result.pages.length>1);assert(result.canTrash);
  const tables=result.pages.map(p=>p.text).join('').replaceAll('<wbr>','');
  const coordinates=Array.from(tables.matchAll(/> \| (\d+) \| Order-(\d+) \| Value (\d+) \|/g));
  assert.equal(coordinates.length,6500);
  for(const [i,[,row,id,value]] of coordinates.entries()) {
    assert.equal(+row,i+1);assert.equal(+id,i);assert.equal(+value,i);
  }
  assert(tables.includes('Order-006499'));
  assert(!tables.includes('Partial'));
  for(const page of result.pages){
    assert(result.markdown.includes('[['+page.path+'|'));
    assert(page.path.startsWith('Mail/Excel tables/'));
    assert(Buffer.byteLength(page.text)<270*1024);
  }
});

test('an unavailable worker leaves the original links eligible for a later approved retry, without duplicating text',async()=>{
  const { build } = await import('esbuild');
  const { fileURLToPath } = await import('node:url');
  const src=n=>fileURLToPath(new URL('../src/'+n+'.ts',import.meta.url));
  const compiled=await build({entryPoints:[src('excel-worker')],write:false,bundle:true,platform:'browser',format:'iife',minify:true});
  const code=await build({entryPoints:[src('eml-existing-excel')],write:false,bundle:true,platform:'browser',format:'cjs',
    external:['obsidian'],define:{__EXCEL_WORKER__:JSON.stringify(compiled.outputFiles[0].text)}});
  const sandbox={module:{exports:{}},exports:{},require:()=>({MarkdownView:class{}}),TextEncoder,TextDecoder,Worker,window,Blob,URL};
  vm.runInNewContext(code.outputFiles[0].text,sandbox);
  const bytes=workbook(), eml=email([bytes,'plan.xlsx']);
  let failed;
  try {globalThis.Worker=undefined;failed=await emailPackage(eml,dir,true,true)}
  finally {globalThis.Worker=Worker}
  const note={path:'Mail/Review.md',stat:{size:failed.markdown.length},text:failed.markdown};
  const sheet={path:failed.assets[0].path,name:'001-plan.xlsx',stat:{size:bytes.length,mtime:100}};
  let writes=0,reads=0;
  const app={vault:{
    getFileByPath:p=>p===note.path?note:p===sheet.path?sheet:null,read:async f=>f.text,
    readBinary:async()=>{reads++;return failed.assets[0].data},
    process:async(f,fn)=>{writes++;f.text=fn(f.text);return f.text}},
    workspace:{getLeavesOfType:()=>[]}};
  const policy={configDir:'.obsidian',excluded:[]};
  const {planExistingExcel}=sandbox.module.exports;
  const plan=await planExistingExcel(app,note,policy,()=>true);
  assert(plan);assert.equal(reads,0);assert.equal(writes,0);
  assert.equal(await plan.apply(),'ok');
  assert.match(note.text,/Łódź/);assert.doesNotMatch(note.text,/No preview available/);
  assert.equal((note.text.match(/^## Excel tables/gm)||[]).length,1);
  assert.equal(await planExistingExcel(app,note,policy,()=>true),null);
  assert.equal(writes,1);

  // A transient failure in the second worker must leave the first table alone.
  let index=0, mixed;
  try {
    globalThis.Worker=class extends Worker {
      postMessage(data) {
        if (++index===2) queueMicrotask(()=>this.onmessage({data:null}));
        else super.postMessage(data);
      }
    };
    mixed=await emailPackage(email([workbook('xlsx',[['OriginalA']]),'one.xlsx'],[bytes,'two.xlsx']),dir,true,true);
  } finally { globalThis.Worker=Worker; }
  assert.equal(mixed.canTrash,false);
  assert.match(mixed.markdown,/Pending Excel table/);
  assert.match(mixed.markdown,/OriginalA/);
  note.text=mixed.markdown+'User annotation';
  sheet.path=mixed.assets[1].path;
  sheet.name='002-two.xlsx';
  const retry=await planExistingExcel(app,note,policy,()=>true);
  assert(retry);assert.deepEqual([...retry.names],[sheet.path]);
  assert.equal(await retry.apply(),'ok');
  assert.equal((note.text.match(/^## Excel tables/gm)||[]).length,1);
  assert.equal((note.text.match(/OriginalA/g)||[]).length,1);
  assert.match(note.text,/User annotation/);assert.match(note.text,/Łódź/);
  assert.doesNotMatch(note.text,/Pending Excel table/);
  assert.equal(await planExistingExcel(app,note,policy,()=>true),null);

  // One still-unreadable attachment must not block a different workbook's recovery.
  index=0;
  try {
    globalThis.Worker=class extends Worker {
      postMessage(data) {
        if (++index>1) queueMicrotask(()=>this.onmessage({data:null}));
        else super.postMessage(data);
      }
    };
    mixed=await emailPackage(email([workbook('xlsx',[['OriginalA']]),'one.xlsx'],[bytes,'two.xlsx'],
      [workbook('xlsx',[['LastFile']]),'three.xlsx']),dir,true,true);
  } finally { globalThis.Worker=Worker; }
  note.text=mixed.markdown;
  const files=mixed.assets.map(a=>({path:a.path,name:a.path.split('/').at(-1),stat:{size:a.data.byteLength,mtime:100},bytes:a.data}));
  app.vault.getFileByPath=p=>p===note.path?note:files.find(f=>f.path===p);
  app.vault.readBinary=async f=> f===files[2]?new ArrayBuffer(f.stat.size):f.bytes;
  assert.equal(await (await planExistingExcel(app,note,policy,()=>true)).apply(),'partial');
  assert.match(note.text,/Łódź/);
  assert.equal((note.text.match(/Pending Excel table/g)||[]).length,1);
  app.vault.readBinary=async f=>f.bytes;
  assert.equal(await (await planExistingExcel(app,note,policy,()=>true)).apply(),'ok');
  for(const text of ['OriginalA','Łódź','LastFile','## Excel tables']) assert.equal(note.text.split(text).length,2);
  assert.doesNotMatch(note.text,/Pending Excel table/);
});
