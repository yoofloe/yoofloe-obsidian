import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { emailMarkdown } from '../dist/eml.js';
import { utils, write } from 'xlsx';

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
    constructor(path){
      this.path=path;this.ctime=1;this.children=[];this.name=path.split('/').pop();
      this.parent=files.get(path.lastIndexOf('/')>0?path.slice(0,path.lastIndexOf('/')):'/');
      if(path!=='/')this.parent?.children.push(this);
      files.set(path,this);
    }
    isRoot(){return this.path==='/'}
  }
  class TFile {
    constructor(folder,name){this.name=name;this.parent=folder;this.path=(folder.isRoot()?'':folder.path+'/')+name;
      this.stat={mtime:1,size:plain.byteLength};files.set(this.path,this);folder.children.push(this);}
  }
  let notify;
  const firstNotice=new Promise(resolve=>{notify=resolve});
  class ProgressElement {
    addClass(){} setText(){} addEventListener(){}
    createEl(){return new ProgressElement()}
    createDiv(){return new ProgressElement()}
  }
  class Modal {
    modalEl=new ProgressElement();contentEl=new ProgressElement();
    open(){} close(){this.onClose?.()} setTitle(){}
  }
  const sdk={TFile,TFolder,MarkdownView:class{},Notice:class{constructor(m){notices.push(m);notify(m)}},FuzzySuggestModal:class{},Modal};
  const context={module:{exports:{}},exports:{},require:n=>{assert.equal(n,'obsidian');return sdk;},
    TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,Blob,ReadableStream,atob,btoa,URL,Date,crypto,
    window:{setTimeout:cb=>{timers.set(++ix,cb);return ix},clearTimeout:id=>timers.delete(id)}};
  vm.runInNewContext(bundle.outputFiles[0].text,context);
  const root=new TFolder('/'), folder=new TFolder('Inbox'), child=new TFolder('Inbox/Private');
  const app={vault:{configDir:'.obsidian',getRoot:()=>root,
    getFileByPath:p=>files.get(p) instanceof TFile?files.get(p):null,
    getFolderByPath:p=>files.get(p) instanceof TFolder?files.get(p):null,
    getAbstractFileByPath:p=>files.get(p),getFiles:()=>assert.fail('automatic import must never enumerate the vault'),
    adapter:{exists:async p=>files.has(p),stat:async p=>files.get(p) instanceof TFolder ? {type:'folder',ctime:files.get(p).ctime} : {type:'file',...files.get(p)?.stat}},
    readBinary:async file=>{reads.push(file.path);return file.bytes??plain},
    read:async file=>file.text??'',
    create:async(path,text)=>{
      assert(!files.has(path));
      const file=new TFile(folder,path.split('/').pop());
      file.text=text;file.stat.size=Buffer.byteLength(text);writes.push({path,text});return file;
    }},
    metadataCache:{getFileCache:file=>({headings:/^## Message\r?$/m.test(file.text??'')?[{level:2,heading:'Message'}]:[]})},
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
  return {app,importer,root,folder,child,TFile,TFolder,files,writes,reads,notices,firstNotice,drain,enable:()=>importer.setFolder(folder),off:()=>importer.setFolder(null)};
}

test('disabled by default, device-local catch-up, single-folder events and idempotent imports', async () => {
  const f=setup(), first=new f.TFile(f.folder,'First.EML');
  await f.importer.restore();f.importer.changed(first);await f.drain();
  assert.equal(f.reads.length,0);
  f.app.loadLocalStorage=()=>({path:f.folder.path,created:1});
  await f.importer.restore();await f.drain();
  for(const other of [new f.TFile(f.child,'Private.eml'),new f.TFile(f.root,'Elsewhere.eml'),new f.TFile(f.folder,'Other.md')])f.importer.changed(other);
  const second=new f.TFile(f.folder,'Next.eml');
  second.bytes=raw('From: Person <first@example.invalid>\nSubject: Example\n\nSecond message');
  second.stat.size=second.bytes.byteLength;
  for(let i=0;i<8;i++){second.stat.mtime++;f.importer.changed(second)}
  f.importer.changed(first);await f.drain();
  await f.importer.restore();await f.drain();
  assert.deepEqual(f.reads,['Inbox/First.EML','Inbox/Next.eml','Inbox/First.EML']);
  assert.deepEqual(f.writes.map(w=>w.path),['Inbox/First.md','Inbox/Next.md']);
  assert.match(f.writes[0].text,/Just a message/);
  assert.equal(f.files.get(first.path),first);
});

function attachmentFixture(mime='text/plain', name='report.txt', subject='Local test') {
  const f=setup(), vault=f.app.vault;
  const content=raw('Subject: '+subject+'\nContent-Type: multipart/mixed; boundary=example\n\n'+
    '--example\nContent-Type: text/plain\n\nBody\n--example\nContent-Type: '+mime+'\nContent-Disposition: attachment; filename="'+name+'"\n'+
    'Content-Transfer-Encoding: base64\n\n'+encoded('Attachment data')+'\n--example--\n');
  const original = new f.TFile(f.folder,'New.eml');
  original.stat.size=content.byteLength;
  const disk=new Map([[original.path,content]]), bin=[], trash=[],deleted=[];
  vault.createFolder=async path=>new f.TFolder(path);
  vault.readBinary=async file=>disk.get(file.path).slice(0);
  vault.read=async file=>new TextDecoder().decode(disk.get(file.path));
  const setBytes=(file,bytes)=>{
    file.stat.size=bytes.byteLength;
    disk.set(file.path,bytes.slice(0));
    if(file.path.endsWith('.md'))file.text=new TextDecoder().decode(bytes);
    return file;
  };
  const save=(path,bytes)=>{
    assert(!f.files.has(path));
    const file=new f.TFile(vault.getFolderByPath(path.slice(0,path.lastIndexOf('/'))),path.split('/').pop());
    file.stat.mtime=10;
    return setBytes(file,bytes);
  };
  vault.createBinary=async(path,data)=>{bin.push(path);return save(path,data)};
  vault.create=async(path,text)=>{f.writes.push({path,text});return save(path,rawExact(text))};
  vault.adapter.trashLocal=async path=>{
    trash.push(path);
    assert.equal(f.files.get(path),original);assert.equal(f.writes.length,1);
    f.files.delete(path);
  };
  vault.adapter.remove=async path=>{
    deleted.push(path);
    assert.equal(f.files.get(path),original);assert.equal(f.writes.length,1);
    f.files.delete(path);
  };
  const rawExact=text=>new TextEncoder().encode(text).buffer;
  const start=async(files=true,remove=true)=>{
    const cleanup=typeof remove==='string'?remove:remove?'trash':'keep';
    await f.importer.setFolder(f.folder,{files,cleanup});await f.drain();
  };
  const addMail=(name,transform=text=>text)=>{
    const text=new TextDecoder().decode(disk.get(original.path));
    return save('Inbox/'+name,rawExact(transform(text)));
  };
  return {...f,vault,bin,trash,deleted,original,disk,start,setBytes,addMail};
}

const bytesOf = text => new TextEncoder().encode(text).buffer;
const textOf = bytes => new TextDecoder().decode(bytes);
const noCleanup = f => {
  assert.deepEqual(f.deleted,[]);
  assert.deepEqual(f.trash,[]);
  assert.equal(f.files.get(f.original.path),f.original);
};

test('a renamed exact duplicate reuses the verified note and attachments, even with permanent cleanup enabled',async()=>{
  const f=attachmentFixture();
  await f.start(true,'keep');
  const copy=f.addMail('Renamed.eml');
  await f.start(true,'delete');
  assert.equal(f.importer.questions.size,0);
  assert.equal(f.writes.length,1);
  assert.equal(f.bin.length,1);
  assert(f.notices.some(s=>s.includes('Exact duplicates skipped')));
  assert.equal(f.files.get(copy.path),copy);
  noCleanup(f);
});

test('same message ID with changed body waits for a decision, then keeps both originals',async()=>{
  for(const separate of [false,true]){
    const f=attachmentFixture();
    const input='Message-ID: <test-123@example.invalid>\r\n'+textOf(f.disk.get(f.original.path));
    f.setBytes(f.original,bytesOf(input));
    await f.start(true,'keep');
    const copy=f.addMail('Revised.eml',s=>s.replace('Body','Revised body'));
    await f.start(true,'delete');
    const question=f.importer.questions.get(copy.path);
    assert(question);assert.equal(question.match.exact,false);
    assert.match(question.match.reason,/message[- ]id/i);
    assert(f.notices.some(s=>s.includes('Review email duplicates')));
    assert.equal(f.writes.length,1);assert.equal(f.bin.length,1);
    await f.importer.decide(question,separate);await f.drain();
    assert.equal(f.importer.questions.size,0);
    assert.equal(f.writes.length,separate?2:1);
    if(separate){
      assert.match(f.writes[1].text,/Revised body/);
      assert.equal(f.writes[1].path,'Inbox/Revised.md');
      assert(f.writes[1].text.includes('[['+f.bin[0]+']]'));
    }
    assert.equal(f.bin.length,1);
    assert.equal(f.files.get(copy.path),copy);
    noCleanup(f);
  }
});

test('legacy Markdown without an original digest can only trigger review',async()=>{
  const f=attachmentFixture();
  const old=await emailMarkdown(f.disk.get(f.original.path));
  const note=f.setBytes(new f.TFile(f.folder,'Earlier.md'),bytesOf(old));
  await f.start(true,'delete');
  const question=f.importer.questions.get(f.original.path);
  assert(question);assert.equal(question.match.path,note.path);
  assert.equal(question.match.exact,false);
  assert.equal(f.writes.length,0);assert.equal(f.bin.length,0);
  assert.equal(await f.vault.read(note),old);
  noCleanup(f);
});

test('an occupied path requires approval and a separate note, never overwriting or deleting either file',async()=>{
  const f=attachmentFixture();
  const note=f.setBytes(new f.TFile(f.folder,'New.md'),bytesOf('Personal notes'));
  await f.start(true,'delete');
  const question=f.importer.questions.get(f.original.path);
  assert(question);assert.equal(question.match.path,note.path);
  assert.equal(f.writes.length,0);assert.equal(f.bin.length,0);
  await f.importer.decide(question,true);await f.drain();
  assert.equal(f.writes.length,1);assert.notEqual(f.writes[0].path,note.path);
  assert.equal(await f.vault.read(note),'Personal notes');
  assert.equal(f.bin.length,1);
  noCleanup(f);
});

test('matching subjects do not merge different messages and only identical attachment bytes share a file',async()=>{
  const f=attachmentFixture();
  f.addMail('Second.eml',s=>s.replace('Body','Follow-up').replace('report.txt','renamed.txt'));
  f.addMail('Third.eml',s=>s.replace('Body','Separate details').replace(encoded('Attachment data'),encoded('Attachment edit')));
  await f.start(true,'keep');
  assert.equal(f.importer.questions.size,0);
  assert.equal(f.writes.length,3);assert.equal(f.bin.length,2);
  assert.equal(textOf(f.disk.get(f.bin[0])),'Attachment data');
  assert.equal(textOf(f.disk.get(f.bin[1])),'Attachment edit');
  assert(f.writes[0].text.includes('[['+f.bin[0]+']]'));
  assert(f.writes[1].text.includes('[['+f.bin[0]+']]'));
  assert.match(f.writes[1].text,/renamed\.txt/);
  assert(f.writes[2].text.includes('[['+f.bin[1]+']]'));
  noCleanup(f);
});

test('two identical parts in one message retain both labels but write one verified file',async()=>{
  const f=attachmentFixture();
  const mail=textOf(f.disk.get(f.original.path));
  const part=mail.slice(mail.indexOf('--example\r\nContent-Type: text/plain\r\nContent-Disposition:'),mail.indexOf('--example--'));
  assert(part.includes('report.txt'));
  f.setBytes(f.original,bytesOf(mail.replace('--example--',part.replace('report.txt','copy.txt')+'--example--')));
  await f.start(true,'keep');
  assert.equal(f.bin.length,1);assert.equal(f.writes.length,1);
  assert.match(f.writes[0].text,/report\.txt/);assert.match(f.writes[0].text,/copy\.txt/);
  assert.equal(f.writes[0].text.split('[['+f.bin[0]+']]').length,3);
  noCleanup(f);
});

test('cached matches never hide edits made to saved notes or attachments with unchanged size and timestamp',async()=>{
  for(const target of ['attachment','note']){
    const f=attachmentFixture();
    await f.start(true,'keep');
    const copy=f.addMail('Renamed.eml');
    f.importer.changed(copy);await f.drain();
    assert.equal(f.importer.questions.size,0);
    const path=target==='note'?f.writes[0].path:f.bin[0];
    const data=new Uint8Array(f.disk.get(path));
    data[data.length-1]^=1;
    const changed=f.addMail('Another.eml');
    await f.start(true,'delete');
    const question=f.importer.questions.get(changed.path);
    assert(question,target);assert.equal(question.match.exact,false);
    assert.equal(f.writes.length,1);assert.equal(f.bin.length,1);
    assert.equal(f.files.get(changed.path),changed);
    noCleanup(f);
  }
});

test('a cached nonmatch becoming a match with the same mtime and size blocks cleanup or prompts on change',async()=>{
  for(const cleanup of ['keep','delete','trash']){
    const f=attachmentFixture();
    await f.start(true,'keep');
    const note=f.files.get(f.writes[0].path), before={...note.stat};
    f.setBytes(note,bytesOf(f.writes[0].text.replace('Body','EDIT')));
    assert.deepEqual(note.stat,before);
    if(cleanup==='keep')f.importer.changed(note);
    const copy=f.addMail('Edited.eml',s=>s.replace('Body','EDIT'));
    await f.start(true,cleanup);
    assert(f.importer.questions.has(copy.path),cleanup);
    assert.equal(f.writes.length,1);
    noCleanup(f);
  }
});

test('a shared attachment changed during the note write blocks automatic trash',async()=>{
  const f=attachmentFixture();
  await f.start(true,'keep');
  const copy=f.addMail('Another.eml',s=>s.replace('Body','A different body'));
  const create=f.vault.create;
  f.vault.create=async(path,text)=>{
    const note=await create(path,text);
    new Uint8Array(f.disk.get(f.bin[0]))[0]^=1;
    return note;
  };
  await f.start(true,'trash');
  assert.equal(f.writes.length,2);assert.equal(f.bin.length,1);
  assert(f.writes[1].text.includes('[['+f.bin[0]+']]'));
  assert(f.notices.some(s=>s.includes('Could not confirm the original is in vault trash')));
  assert.equal(f.files.get(copy.path),copy);
  noCleanup(f);
});

test('approval is bound to the exact source even after a same-size, same-time edit or a setting change',async()=>{
  for(const change of ['source','settings']){
    const f=attachmentFixture();
    new f.TFile(f.folder,'New.md');
    await f.start(true,'delete');
    const question=f.importer.questions.get(f.original.path);
    assert(question);
    if(change==='source'){
      const input=textOf(f.disk.get(f.original.path));
      f.setBytes(f.original,bytesOf(input.replace('Body','Edit')));
    }else await f.off();
    await f.importer.decide(question,true);await f.drain();
    assert.equal(f.writes.length,0);assert.equal(f.bin.length,0);
    noCleanup(f);
  }
});

test('upgrading a watched folder defaults to readable notes, retains user preferences and accepts an exact classic export',async()=>{
  const f=attachmentFixture();
  await f.importer.setFolder(f.folder,{files:true,excel:false,cleanup:'keep',format:{readable:false}});
  await f.drain();
  assert.doesNotMatch(f.writes[0].text,/yoofloe-layout/);
  const copy=f.addMail('Exact.eml');
  f.app.saveLocalStorage('',{path:'Inbox',created:1,files:true,cleanup:'verified-permanent-delete-v1'});
  await f.importer.restore();await f.drain();
  assert.equal(f.importer.questions.size,0);
  assert.equal(f.importer.options.format.readable,true);
  assert.equal(f.importer.options.format.hideLogos,false);
  assert.equal(f.writes.length,1);assert.equal(f.bin.length,1);
  assert(f.files.has(copy.path));noCleanup(f);
  const other=f.addMail('Followup.eml',s=>s.replace('Body','A new request'));
  await f.importer.setFolder(f.folder,{files:true,excel:true,cleanup:'keep',format:{signatures:false,hideLogos:true}});
  await f.drain();await f.importer.restore();await f.drain();
  assert.equal(f.writes.length,2);
  assert(f.writes[1].path.endsWith('Followup.md'));assert(f.files.has(other.path));
  assert.match(f.writes[1].text,/^# .+\n<!-- yoofloe-email:v1 .+ -->\n<!-- yoofloe-layout:v1 -->/);
  assert.equal(f.importer.options.format.signatures,false);
  assert.equal(f.importer.options.format.hideLogos,true);
  assert.equal(f.importer.options.format.replies,true);
  noCleanup(f);
});

test('email diagnostics distinguish missing workbooks, partial previews, ordinary attachments and unindexed files',async()=>{
  const f=attachmentFixture();
  const note=new f.TFile(f.folder,'New.md');note.extension='md';
  const book='Inbox/Email files/Order/001-data.xlsx';
  const image='Inbox/Email files/Order/002-stamp.png';
  let state='missing',shown=null;
  f.importer.dialog=(_title,lines,choices)=>{shown={text:lines.join('\n'),choices:choices.map(([name])=>name)}};
  f.setBytes(note,bytesOf('# Title\n\n## Message\n\nOrder\n\n## Attachments\n[['+book+']]\n![['+image+']]\n[[Inbox/Email files/../001-hidden.xlsx]]\n[[Another/Email files/A/002-secret.xlsx]]\n## Kept in the original email\n- skipped.png\n## Excel tables\n\n_Partial preview. See the original workbook for omitted data._\n'));
  const checked=[];
  f.vault.adapter.stat=async path=>{
    checked.push(path);
    if(path===book && state==='missing')return null;
    return {type:'file',size:1200};
  };
  await f.importer.checkFiles(note);
  assert.deepEqual(checked,[book,image]);
  assert.match(shown.text,/Missing or unreadable here/);
  assert.match(shown.text,/Tables in note · Partial/);
  assert.match(shown.text,/Some attachments were kept/);
  assert.match(shown.text,/Sync all other types/);
  assert(!shown.choices.includes('Add Excel tables'));
  state='present';
  f.setBytes(note,bytesOf('# Title\n\n## Message\n\nOrder\n\n## Attachments\n[['+book+']]\n'));
  await f.importer.checkFiles(note);
  assert.match(shown.text,/On disk, not indexed/);
  const folder=new f.TFolder('Inbox/Email files/Order');
  new f.TFile(folder,'001-data.xlsx');
  await f.importer.checkFiles(note);
  assert.match(shown.text,/On this device/);assert(shown.choices.includes('Add Excel tables'));
  assert.equal(f.writes.length,0);noCleanup(f);
});

test('a change event checks a new source even if the previous size and timestamp were preserved',async()=>{
  const f=attachmentFixture();
  await f.start(true,'keep');
  const input=textOf(f.disk.get(f.original.path));
  f.setBytes(f.original,bytesOf(input.replace('Body','Edit')));
  f.importer.changed(f.original);await f.drain();
  assert(f.importer.questions.has(f.original.path));
  assert.equal(f.writes.length,1);assert.equal(f.bin.length,1);
  noCleanup(f);
});

async function renameFixture() {
  const f=setup(), vault=f.app.vault;
  const parent=new f.TFolder('Inbox/Email files');
  const folder=new f.TFolder(parent.path+'/01abcdef1234567801abcdef');
  const photo=new f.TFile(folder,'001-pic.png'),file=new f.TFile(f.folder,'Old.md');
  const link='![['+photo.path+']]';
  const text='# RE: Sales &#38; orders\n\n## Message\n\n'+link+' hello '+link+'\n';
  file.text=text;
  f.app.workspace={getLeavesOfType:()=>[]};
  f.app.metadataCache={resolvedLinks:{[file.path]:{[photo.path]:2}}};
  vault.read=async note=>note.text;
  vault.rename=async (dir,to)=>{
    assert.equal(dir,folder);
    assert(!f.files.has(to));
    f.files.delete(dir.path);dir.path=to;f.files.set(to,dir);
    f.files.delete(photo.path);photo.path=to+'/'+photo.name;f.files.set(photo.path,photo);
  };
  vault.process=async(note,mutate)=>note.text=mutate(note.text);
  let action;
  f.importer.dialog=(_title,_lines,choices)=>{action=choices[0][1]};
  await f.importer.renameFolder(file);
  assert(action);
  const apply=async()=>{
    assert.equal(f.notices.length,0);
    action();
    // The async digest may take more than a fixed number of turns on a busy runner.
    await f.firstNotice;
  };
  return {...f,folder,file,photo,apply,original:folder.path,originalText:text};
}

test('legacy rename updates all local embeds only after confirmation and preserves the message',async()=>{
  const f=await renameFixture();
  assert.equal(f.file.text,f.originalText);
  await f.apply();
  const target='Inbox/Email files/RE_ Sales & orders';
  assert.equal(f.folder.path,target);
  assert.equal(f.file.text,f.originalText.replaceAll(f.original,target));
  assert.equal(f.files.get(target+'/001-pic.png'),f.photo);
  assert.equal(f.notices[0],'Folder and links updated.');
});

test('legacy rename rejects stale, shared and conflicting targets and compensates on failed note write',async()=>{
  for(const reason of ['edited','shared','late conflict','storage','extra file','edit during rename']){
    const f=await renameFixture();
    if(reason==='edited')f.file.text+='user edit';
    if(reason==='shared')f.app.metadataCache.resolvedLinks['other.md']={[f.photo.path]:1};
    if(reason==='late conflict')new f.TFolder('Inbox/Email files/RE_ Sales & orders');
    if(reason==='storage')f.app.vault.process=async()=>{throw Error('Storage unavailable')};
    if(reason==='extra file')new f.TFile(f.folder,'different.png');
    if(reason==='edit during rename'){
      const rename=f.app.vault.rename;
      f.app.vault.rename=async(dir,to)=>{
        await rename(dir,to);
        if(to!==f.original)f.file.text+='concurrent edit';
      };
    }
    const text=f.file.text+(reason==='edit during rename'?'concurrent edit':'');
    await f.apply();
    assert.equal(f.folder.path,f.original, reason);
    assert.equal(f.file.text,text, reason);
  }
});

test('email attachments use the decoded subject in one portable folder and link directly to it', async()=>{
  const example='RE: 출하 일정 / Łódź';
  const f=attachmentFixture('text/plain','report.txt','=?UTF-8?B?'+encoded(example)+'?=');
  await f.start(true,'keep');
  assert.equal(f.bin.length,1);
  assert.equal(f.bin[0],'Inbox/Email files/RE_ 출하 일정 _ Łódź/001-report.txt');
  assert(f.writes[0].text.includes('[['+f.bin[0]+']]'));
  for (const [subject,expected] of [['','New'],['...','New'],['CON','_CON'],['NUL.log','_NUL.log']]) {
    const g=attachmentFixture('text/plain','report.txt',subject);
    await g.start(true,'keep');
    assert.equal(g.bin[0].split('/')[2],expected);
  }
  const g=attachmentFixture('text/plain','report.txt','../#bad:[test]|`%?*'+ '가'.repeat(200));
  await g.start(true,'keep');
  assert.equal(g.bin[0].split('/').length,4);
  const chosen=g.bin[0].split('/')[2];
  assert(!chosen.startsWith('.') && Buffer.byteLength(chosen)<=160);
  assert.doesNotMatch(chosen,/[#%*?|[\]:\x60]/);
});

test('existing folders, files and concurrent names are skipped when selecting a title',async()=>{
  const f=attachmentFixture();
  const parent=new f.TFolder('Inbox/Email files');
  parent.children.push({name:'LOCAL TEST'});
  const old=new f.TFolder('Inbox/Email files/Local test (2)');
  new f.TFile(parent,'Local test (3)');
  const exists=f.vault.adapter.exists;
  f.vault.adapter.exists=async p=>p.endsWith('Local test (4)') || exists(p);
  await f.start(true,'keep');
  assert.equal(f.bin[0],'Inbox/Email files/Local test (5)/001-report.txt');
  assert.equal(f.files.get(old.path),old);
});

test('permanent cleanup waits for verified sync and review, preserving manual and blocked originals',async()=>{
  const f=attachmentFixture();
  await f.start(true,'delete');
  assert.deepEqual(f.deleted,[]);
  assert(f.files.has('Inbox/New.eml'));assert(f.notices.some(s=>s.includes('Waiting for copy verification')));
  assert.equal(f.trash.length,0);
  assert(f.files.has('Inbox/New.md') && f.files.has(f.bin[0]));
  assert.equal(f.app.loadLocalStorage().cleanup,'review-after-sync-v2');
  const g=attachmentFixture();
  new g.TFile(g.folder,'New.md');await g.start(true,'delete');
  assert.equal(g.deleted.length,0);
  g.app.workspace={getLeaf:()=>({openFile:async()=>{}})};
  await g.importer.convert(g.original,true,'Inbox/New (email copy).md',true);
  assert.equal(g.deleted.length,0);assert.equal(g.trash.length,0);
  const blocked=attachmentFixture('application/octet-stream','unsafe.exe');
  await blocked.start(true,'delete');
  assert.equal(blocked.deleted.length,0);
  const text=attachmentFixture();
  await text.start(false,'delete');
  assert.equal(text.app.loadLocalStorage().cleanup,'keep');assert.equal(text.deleted.length,0);
});

test('only independent opt-in allows trash for intentionally omitted signature graphics',async()=>{
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  png.writeUInt32BE(86,16);png.writeUInt32BE(28,20);
  for(const cleanupLogos of [false,true])for(const missing of [false,true]){
    const f=attachmentFixture();
    const rawMail=raw(['Subject: Example','Content-Type: multipart/related; boundary=m','','--m',
      'Content-Type: text/html; charset=utf-8','','<p>Shipment confirmed.</p><p>Regards,<br>Phone: 12345<br>Email: sender@example.invalid<br><img src="cid:logo" alt="company logo"></p>'+
      (missing?'<img src="cid:unresolved">':''),'--m','Content-Type: image/png','Content-Disposition: inline; filename="logo.png"',
      'Content-ID: <logo>','Content-Transfer-Encoding: base64','',png.toString('base64'),'--m--',''].join('\n'));
    f.setBytes(f.original,rawMail);
    await f.importer.setFolder(f.folder,{files:true,excel:true,cleanup:'trash',format:{hideLogos:true},cleanupLogos});
    await f.drain();
    assert.equal(f.writes.length,1);
    assert.equal(f.trash.length,Number(cleanupLogos&&!missing));
    if(!missing)assert(f.writes[0].text.includes('yoofloe-omitted-logos:1'));
    assert.equal(f.deleted.length,0);
  }
});

test('legacy trash, unknown and absent cleanup values never promote to permanent deletion',async()=>{
  for(const cleanup of ['verified-vault-trash','keep','delete',undefined,true,'verified-permanent-delete-v1']){
    const f=attachmentFixture();
    f.app.saveLocalStorage('',{files:true,cleanup,path:'Inbox',created:1});
    await f.importer.restore();await f.drain();
    assert.equal(f.deleted.length,0);
    if(cleanup==='verified-permanent-delete-v1')assert(f.notices.some(s=>s.includes('Waiting for copy verification')));
    assert.equal(f.trash.length,Number(cleanup==='verified-vault-trash'));
  }
});

test('revocation, unreadable settings or a failed downgrade cannot silently delete originals',async()=>{
  for(const change of ['downgrade','unreadable','failed save']){
    const f=attachmentFixture(), create=f.vault.create;
    f.vault.create=async(p,s)=>{
      const note=await create(p,s);
      if(change==='downgrade')f.app.saveLocalStorage('',{...f.app.loadLocalStorage(),cleanup:'keep'});
      if(change==='unreadable')f.app.loadLocalStorage=()=>{throw Error('Storage unavailable')};
      if(change==='failed save'){
        f.app.saveLocalStorage=()=>{throw Error('Storage unavailable')};
        await f.importer.setFolder(f.folder,{files:true,cleanup:'keep'});
        assert.equal(f.importer.folder,null);
      }
      return note;
    };
    await f.start(true,'delete');
    assert.equal(f.deleted.length,0);assert.equal(f.trash.length,0);assert(f.files.has(f.original.path));
  }
});

test('switching from permanent to keep stops already queued imports before waiting for folder metadata',async()=>{
  const f=attachmentFixture();
  await f.importer.setFolder(f.folder,{files:true,cleanup:'delete'});
  const stat=f.vault.adapter.stat;
  let release;
  f.vault.adapter.stat=path=>path==='Inbox'?new Promise(resolve=>{release=resolve}):stat(path);
  const saving=f.importer.setFolder(f.folder,{files:true,cleanup:'keep'});
  await f.drain();
  assert.equal(f.writes.length,0);
  assert.equal(f.deleted.length,0);
  release({type:'folder',ctime:1});
  await saving;await f.drain();
  assert.equal(f.writes.length,1);
  assert.equal(f.deleted.length,0);
  assert(f.files.has(f.original.path));
});

test('an unconfirmed trash move is never retried or escalated to permanent deletion',async()=>{
  for (const fail of [true,false]){
    const f=attachmentFixture();let calls=0;
    f.vault.adapter.trashLocal=async()=>{calls++;if(fail)throw Error('Unknown outcome')};
    await f.start(true,'trash');await f.importer.restore();await f.drain();
    assert.equal(calls,1);assert.equal(f.deleted.length,0);
    assert(f.notices.some(s=>s.includes('Could not confirm the original is in vault trash')));
    assert(!f.notices.some(s=>s.includes('Originals permanently deleted')));
  }
});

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

test('existing folder choices stay off for Excel until selected, failed previews retain all originals',async()=>{
  const f=attachmentFixture();
  await f.start(true,'keep');
  assert.equal(f.app.loadLocalStorage().excel,false);
  const g=attachmentFixture('application/octet-stream','plan.xlsx');
  const book=utils.book_new();
  utils.book_append_sheet(book,utils.aoa_to_sheet([['Private cell'],[123]]),'Data');
  const old=new TextDecoder().decode(g.disk.get(g.original.path));
  const input=new TextEncoder().encode(old.replace(encoded('Attachment data'),write(book,{type:'base64',bookType:'xlsx'}))).buffer;
  g.original.stat.size=input.byteLength;
  g.disk.set(g.original.path,input);
  // This VM has no Worker. The mail and workbook still save, and a partial preview blocks deletion.
  await g.importer.setFolder(g.folder,{files:true,cleanup:'delete',excel:true});await g.drain();
  assert.equal(g.app.loadLocalStorage().excel,true);
  assert.equal(g.bin.length,1);assert.equal(g.writes.length,1);
  assert.equal(g.deleted.length,0);assert.equal(g.trash.length,0);
  assert(g.files.has(g.original.path));
  assert.match(g.writes[0].text,/No preview available/);
});

test('adding Excel to a saved message requires a real local attachment and refuses changed notes and linked files',async()=>{
  for(const reason of ['missing','updated','stale note','replaced','already previewed','not an import','cancelled']){
    const f=attachmentFixture(), file=new f.TFile(f.folder,'Order.md');
    const dir=new f.TFolder('Inbox/Email files/Order'), book=new f.TFile(dir,'001-plan.xlsx');
    file.text='# Order\n\n## Message\n\nOriginal\n\n[['+book.path+']]\n';
    if(reason==='already previewed')file.text+='\n## Excel tables\n';
    if(reason==='not an import')file.text=file.text.replace('## Message','## Something else');
    if(reason==='missing')f.files.delete(book.path);
    let approve, reads=0, writes=0;
    f.vault.read=async note=>note.text;
    f.vault.readBinary=async()=>{reads++;return plain};
    f.vault.process=async()=>{writes++;throw Error('unexpected write')};
    f.app.workspace={getLeavesOfType:()=>[]};
    f.importer.dialog=(_title,_lines,choices)=>{approve=choices[0][1]};
    await f.importer.addExcel(file);
    if (['missing','already previewed','not an import'].includes(reason)) assert.equal(approve,undefined);
    else {
      assert(approve);
      if(reason==='updated')book.stat.mtime++;
      if(reason==='stale note')file.text+='user edit';
      if(reason==='replaced')new f.TFile(dir,'001-plan.xlsx');
      if(reason!=='cancelled'){approve();await f.drain()}
    }
    assert.equal(reads,0);assert.equal(writes,0);
    assert.equal(f.deleted.length,0);assert.equal(f.trash.length,0);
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
  for(const mode of ['trash','delete'])for(const change of ['binary','note','source','revoke','replace']){
    const f=attachmentFixture();
    const create=f.vault.create;
    f.vault.create=async(path,text)=>{
      const note=await create(path,text);
      if(change==='revoke')await f.off();
      else if(change==='replace')f.files.set(f.bin[0],{...f.files.get(f.bin[0])});
      else new Uint8Array(f.disk.get(change==='note'?path:change==='binary'?f.bin[0]:f.original.path))[0]^=1;
      return note;
    };
    await f.start(true,mode);assert.equal(f.deleted.length,0,change);assert.equal(f.trash.length,0,change);assert(f.files.has(f.original.path));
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
  assert.deepEqual(f.reads,['Inbox/Existing.eml','Inbox/Uncached.eml']);assert.equal(f.writes.length,0);
  for(const path of ['.obsidian','Yoofloe AI/Shared conversations','Yoofloe AI/Backups']){
    const folder=new f.TFolder(path);new f.TFile(folder,'Private.eml');f.importer.setFolder(folder);
  }
  await f.drain();assert.deepEqual(f.reads,['Inbox/Existing.eml','Inbox/Uncached.eml']);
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
