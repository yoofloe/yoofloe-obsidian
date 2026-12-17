import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { emailMarkdown } from '../dist/eml.js';

const raw = s => new TextEncoder().encode(s.replace(/\n/g, '\r\n')).buffer;
const encoded = text => Buffer.from(text).toString('base64');
const plain = raw('From: Person <first@example.invalid>\nSubject: Example\n\nJust a message');
test('MIME messages retain Unicode headers, dated replies and attachment names without a second copy of the body', async () => {
  const text = await emailMarkdown(raw('Subject: =?UTF-8?B?' + encoded('확인 · Zażółć') + '?=\n' +
    'From: Alice <private@example.invalid>\nTo: Team <to@example.invalid>\nCc: Copy <cc@example.invalid>\nBcc: other@example.invalid\n' +
    'Date: Tue, 7 Apr 2026 10:02:15 +0200\nMIME-Version: 1.0\nContent-Type: multipart/mixed; boundary=a\n\n' +
    '--a\nContent-Type: multipart/alternative; boundary=b\n\n--b\nContent-Type: text/plain\n\nPlain duplicate\n' +
    '--b\nContent-Type: text/html; charset=utf-8\nContent-Transfer-Encoding: base64\n\n' +
    encoded('<p>유니코드 &amp; Łódź</p><p>From: Previous</p><p>Sent: Yesterday</p><div>Old message</div>') +
    '\n--b--\n--a\nContent-Type: application/octet-stream\nContent-Disposition: attachment; filename="sales.xlsb"\n\nNEVER_WRITE_ATTACHMENT\n--a--'));
  for (const marker of ['확인 · Zażółć','Alice','to&#64;example.invalid','cc&#64;example.invalid','10:02:15 +0200','유니코드','Łódź','Earlier message','Old message','sales.xlsb']) assert(text.includes(marker));
  assert.doesNotMatch(text,/NEVER_WRITE_ATTACHMENT|Plain duplicate|other&#64;example/);
});

test('legacy quoted-printable mail, invalid mail and active Markdown are handled locally', async () => {
  const text = await emailMarkdown(raw('Subject: Test\nContent-Type: text/plain; charset=windows-1252\nContent-Transfer-Encoding: quoted-printable\n\ncaf=E9\n![[target]]\n~~~dataview\n# tag\n<% test %>'));
  assert.match(text,/café/);
  assert.doesNotMatch(text,/!\[|~~~|# tag|<%/);
  await assert.rejects(emailMarkdown(raw('not email')));
});

test('HTML is inert, wide Outlook grids keep every value and data-only rows stay data', async () => {
  const cells = n => Array.from({length:22},(_,i)=>'<td>'+(n ? 'R'+n+'C'+i+'X' : '<b>Label '+i+'</b>')+'</td>').join('');
  const text = await emailMarkdown(raw('Subject: <iframe>[[bad]]\nContent-Type: text/html; charset=utf-8\n\n'+
    '<style>cssBAD</style><script>execBAD</script><img src="https://tracking.invalid"/><div hidden>secretBAD</div>'+
    '<a href="javascript:BAD">Readable label</a><p>![[danger]]</p><table><tr>'+cells(0)+'</tr><tr>'+cells(1)+'</tr><tr>'+cells(2)+'</tr></table>'+
    '<table><tr><td>Keep first</td><td>Cell | separator</td></tr></table>'));
  assert.doesNotMatch(text,/BAD|tracking|<iframe|\[\[|javascript:|<a /);
  assert.match(text,/Readable label/);
  assert.match(text,/Keep first/);
  for (let r=1;r<=2;r++) for(let i=0;i<22;i++) assert.equal(text.split('R'+r+'C'+i+'X').length,2);
  for(const row of text.split('\n').filter(l=>l.startsWith('|'))) assert(row.split('|').length<=6);
});

const bundle = await build({ absWorkingDir:fileURLToPath(new URL('../',import.meta.url)), entryPoints:['src/eml-import.ts'],
  bundle:true, write:false, platform:'browser',format:'cjs',target:'es2022',external:['obsidian'] });
function setup() {
  const files = new Map(), writes = [], reads = [], notices = [], timers = new Map();
  let ix=0, stored=null;
  class TFolder {
    constructor(path){this.path=path;this.ctime=1;this.children=[];files.set(path,this);}
    isRoot(){return this.path==='/'}
  }
  class TFile {
    constructor(folder,name){this.name=name;this.parent=folder;this.path=(folder.isRoot()?'':folder.path+'/')+name;
      this.stat={mtime:1,size:plain.byteLength};files.set(this.path,this);folder.children.push(this);}
  }
  const sdk={TFile,TFolder,Notice:class{constructor(m){notices.push(m)}},FuzzySuggestModal:class{},Modal:class{}};
  const context={module:{exports:{}},exports:{},require:n=>{assert.equal(n,'obsidian');return sdk;},
    TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,Blob,ReadableStream,atob,btoa,URL,Date,crypto,
    window:{setTimeout:cb=>{timers.set(++ix,cb);return ix},clearTimeout:id=>timers.delete(id)}};
  vm.runInNewContext(bundle.outputFiles[0].text,context);
  const root=new TFolder('/'), folder=new TFolder('Inbox'), child=new TFolder('Inbox/Private');
  const app={vault:{configDir:'.obsidian',getRoot:()=>root,getFileByPath:p=>files.get(p),getFolderByPath:p=>files.get(p),
    getAbstractFileByPath:p=>files.get(p),getFiles:()=>assert.fail('automatic import must never enumerate the vault'),
    adapter:{exists:async p=>files.has(p),stat:async p=>files.get(p) instanceof TFolder ? {type:'folder',ctime:files.get(p).ctime} : {type:'file',...files.get(p)?.stat}},readBinary:async file=>{reads.push(file.path);return plain},
    create:async(path,text)=>{assert(!files.has(path));files.set(path,{path});writes.push({path,text});return files.get(path)}},
    loadLocalStorage:()=>stored,saveLocalStorage:(_,v)=>{stored=v}};
  const importer=new context.module.exports.EmailImporter(app);
  const drain=async()=>{
    for(let i=0;i<250;i++){
      for(const [id,cb] of timers){timers.delete(id);cb();break;}
      await new Promise(resolve=>setTimeout(resolve,1));
      if(!timers.size && !importer.processing)return;
    }
    assert.fail('queue failed to drain');
  };
  return {app,importer,root,folder,child,TFile,TFolder,files,writes,reads,notices,drain,enable:()=>importer.setFolder(folder),off:()=>importer.setFolder(null)};
}

test('disabled by default, device-local catch-up, single-folder events and idempotent imports', async () => {
  const f=setup(), first=new f.TFile(f.folder,'First.EML');
  await f.importer.restore();f.importer.changed(first);await f.drain();
  assert.equal(f.reads.length,0);
  f.app.loadLocalStorage=()=>({path:f.folder.path,created:1});
  await f.importer.restore();await f.drain();
  for(const other of [new f.TFile(f.child,'Private.eml'),new f.TFile(f.root,'Elsewhere.eml'),new f.TFile(f.folder,'Other.md')])f.importer.changed(other);
  const second=new f.TFile(f.folder,'Next.eml');
  for(let i=0;i<8;i++){second.stat.mtime++;f.importer.changed(second)}
  f.importer.changed(first);await f.drain();
  await f.importer.restore();await f.drain();
  assert.deepEqual(f.reads,['Inbox/First.EML','Inbox/Next.eml']);
  assert.deepEqual(f.writes.map(w=>w.path),['Inbox/First.md','Inbox/Next.md']);
  assert.match(f.writes[0].text,/Just a message/);
  assert.equal(f.files.get(first.path),first);
});

function attachmentFixture(mime='text/plain', name='report.txt') {
  const f=setup(), vault=f.app.vault;
  const content=raw('Subject: Local test\nContent-Type: multipart/mixed; boundary=example\n\n'+
    '--example\nContent-Type: text/plain\n\nBody\n--example\nContent-Type: '+mime+'\nContent-Disposition: attachment; filename="'+name+'"\n'+
    'Content-Transfer-Encoding: base64\n\n'+encoded('Attachment data')+'\n--example--\n');
  const original = new f.TFile(f.folder,'New.eml');
  original.stat.size=content.byteLength;
  const disk=new Map([[original.path,content]]), bin=[], trash=[];
  vault.getFolderByPath=path=>f.files.get(path) instanceof f.TFolder?f.files.get(path):null;
  vault.createFolder=async path=>new f.TFolder(path);
  vault.readBinary=async file=>disk.get(file.path).slice(0);
  const save=(path,bytes)=>{
    assert(!f.files.has(path));
    const file={path,stat:{size:bytes.byteLength,mtime:10}};
    f.files.set(path,file);disk.set(path,bytes.slice(0));return file;
  };
  vault.createBinary=async(path,data)=>{bin.push(path);return save(path,data)};
  vault.create=async(path,text)=>{f.writes.push({path,text});return save(path,rawExact(text))};
  vault.adapter.trashLocal=async path=>{
    assert.equal(f.files.get(path),original);assert.equal(f.writes.length,1);
    trash.push(path);f.files.delete(path);
  };
  const rawExact=text=>new TextEncoder().encode(text).buffer;
  const start=async(files=true,remove=true)=>{await f.importer.setFolder(f.folder,{files,trash:remove});await f.drain()};
  return {...f,vault,bin,trash,original,disk,start};
}

test('only an opted-in automatic import can trash a source after exact local readback',async()=>{
  for(const [files,trash] of [[false,false],[false,true],[true,false],[true,true]]) {
    const f=attachmentFixture();await f.start(files,trash);
    assert.equal(f.bin.length,Number(files));
    assert.equal(f.writes.length,1);
    assert.equal(f.trash.length,Number(files&&trash));
    assert.equal(f.app.loadLocalStorage().cleanup,files&&trash?'verified-vault-trash':'keep');
    if(files) {
      assert.equal(new TextDecoder().decode(f.disk.get(f.bin[0])),'Attachment data');
      assert(f.writes[0].text.includes('[['+f.bin[0]+']]'));
    }
  }
});

test('existing notes, manual copies, blocked attachments and unsuccessful writes always retain the original',async()=>{
  const f=attachmentFixture();new f.TFile(f.folder,'New.md');await f.start();
  assert.equal(f.writes.length,0);assert.equal(f.bin.length,0);assert.equal(f.trash.length,0);
  f.app.workspace={getLeaf:()=>({openFile:async()=>{}})};
  await f.importer.convert(f.original,true,'Inbox/New (email copy).md',true);
  assert.equal(f.writes[0].path,'Inbox/New (email copy).md');assert.equal(f.trash.length,0);
  const g=attachmentFixture('application/octet-stream','bad.exe');await g.start();
  assert.equal(g.bin.length,0);assert.equal(g.trash.length,0);assert.equal(g.writes.length,1);
  for(const method of ['create','createBinary','createFolder']){
    const q=attachmentFixture();q.vault[method]=async()=>{throw Error('Storage unavailable')};
    await q.start();assert.equal(q.trash.length,0);assert(q.files.has(q.original.path));
  }
});

test('corrupt binary, corrupt note, changed source, revoked settings or replacing a file stop cleanup',async()=>{
  for(const change of ['binary','note','source','revoke','replace']){
    const f=attachmentFixture();
    const create=f.vault.create;
    f.vault.create=async(path,text)=>{
      const note=await create(path,text);
      if(change==='revoke')await f.off();
      else if(change==='replace')f.files.set(f.bin[0],{...f.files.get(f.bin[0])});
      else new Uint8Array(f.disk.get(change==='note'?path:change==='binary'?f.bin[0]:f.original.path))[0]^=1;
      return note;
    };
    await f.start();assert.equal(f.trash.length,0,change);assert(f.files.has(f.original.path));
  }
});

test('interrupted imports reuse only matching assets and never replace a different file',async()=>{
  for(const corrupt of [false,true]){
    const f=attachmentFixture(), create=f.vault.create;
    f.vault.create=async()=>{throw Error('Interrupted')};
    await f.start();
    assert.equal(f.bin.length,1);assert.equal(f.trash.length,0);
    if(corrupt)new Uint8Array(f.disk.get(f.bin[0]))[0]^=1;
    f.vault.create=create;await f.start();
    assert.equal(f.bin.length,1);assert.equal(f.writes.length,Number(!corrupt));
    assert.equal(f.trash.length,Number(!corrupt));
  }
});

test('never overwrite an existing note, hidden path, uncached conflict or an oversized message', async () => {
  const f=setup();
  new f.TFile(f.folder,'Existing.eml');new f.TFile(f.folder,'Existing.md');
  new f.TFile(f.folder,'.hidden.eml');new f.TFile(f.folder,'Uncached.eml');
  const huge=new f.TFile(f.folder,'Huge.eml');huge.stat.size=26*1024*1024;
  f.app.vault.adapter.exists=async p=>p.endsWith('Uncached.md');
  await f.enable();await f.drain();
  assert.equal(f.reads.length,0);assert.equal(f.writes.length,0);
  for(const path of ['.obsidian','Yoofloe AI/Shared conversations','Yoofloe AI/Backups']){
    const folder=new f.TFolder(path);new f.TFile(folder,'Private.eml');f.importer.setFolder(folder);
  }
  await f.drain();assert.equal(f.reads.length,0);
});

test('a paused multipart copy is refused until the closing delimiter arrives', async () => {
  const start='Subject: Copy\nContent-Type: multipart/mixed; boundary="batch"\n\n--batch\nContent-Type: text/plain\n\nPartial';
  await assert.rejects(emailMarkdown(raw(start)), /Incomplete multipart/);
  const f=setup(), file=new f.TFile(f.folder,'Copy.eml');
  let bytes=raw(start);
  file.stat.size=bytes.byteLength;
  f.app.vault.readBinary=async()=>bytes;
  await f.enable();await f.drain();
  assert.equal(f.writes.length,0);
  bytes=raw(start+' now complete\n--batch--\n');file.stat.size=bytes.byteLength;file.stat.mtime++;
  f.importer.changed(file);await f.drain();
  assert.equal(f.writes.length,1);assert.match(f.writes[0].text,/now complete/);
});

test('device restore forgets a missing watched folder and does not adopt a replacement', async () => {
  const f=setup();await f.enable();
  f.files.delete('Inbox');await f.importer.restore();
  assert.equal(f.app.loadLocalStorage(),null);
  const next=new f.TFolder('Inbox');new f.TFile(next,'Replaced.eml');
  await f.importer.restore();await f.drain();
  assert.equal(f.writes.length,0);
});

test('a same-path replacement before the first restore requires a new opt-in',async()=>{
  const f=setup();await f.enable();
  const replacement=new f.TFolder('Inbox');replacement.ctime=2;
  new f.TFile(replacement,'New.eml');
  await f.importer.restore();await f.drain();
  assert.equal(f.app.loadLocalStorage(),null);
  assert.equal(f.reads.length,0);
});

test('a paused plain copy changing between disk observations is never imported early',async()=>{
  const f=setup(), file=new f.TFile(f.folder,'Slow.eml');
  const stat=f.app.vault.adapter.stat;
  let samples=0;
  f.app.vault.adapter.stat=async path=>path===file.path && ++samples===2 ? {type:'file',size:plain.byteLength+8,mtime:2} : stat(path);
  await f.enable();await f.drain();
  assert.equal(samples,2);assert.equal(f.reads.length,0);assert.equal(f.writes.length,0);
});

test('aligned text remains readable and remote addresses have no active markup',async()=>{
  const md=await emailMarkdown(raw('Subject: Example\nContent-Type: text/html\n\n<pre>  A    B\n  1    2</pre><p>www.example.invalid mail@example.invalid</p>'));
  assert.match(md,/A\u00a0{4}B/);assert.match(md,/1\u00a0{4}2/);
  assert.doesNotMatch(md,/www\.|mail@/);
});

test('turning off, unloading, source changes or a late conflict cancel a pending write', async () => {
  for(const invalidate of [f=>f.off(),f=>f.importer.dispose(),(f,file)=>file.stat.mtime++,
    (f,file)=>f.files.delete(file.path),f=>new f.TFile(f.folder,'A.md'), f=>{f.app.vault={}},
    f=>{f.app.vault.adapter.stat=async()=>({type:'file',size:plain.byteLength,mtime:2})}]){
    const f=setup();new f.TFile(f.folder,'A.eml');
    f.app.vault.readBinary=async file=>{invalidate(f,file);return plain};
    await f.enable();await f.drain();assert.equal(f.writes.length,0);
  }
});
