import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { utils, write } from 'xlsx';
const dir = fileURLToPath(new URL('../',import.meta.url));
const built=await build({absWorkingDir:dir,bundle:true,write:false,platform:'browser',format:'cjs',external:['obsidian'],
  stdin:{resolveDir:dir,contents:'export * from "./src/eml";export * from "./src/eml-identity";export * from "./src/eml-cleanup";export * from "./src/eml-copy-check";export * from "./src/excel-pages";export {EmailFiles} from "./src/eml-files";'}});
const data=text=>new TextEncoder().encode(text).buffer;
const sha=bytes=>createHash('sha256').update(new Uint8Array(bytes)).digest('hex');
class TFile {
  constructor(parent,name,value) {
    this.parent=parent;this.name=name;this.extension=name.split('.').at(-1);
    this.path=parent.path+'/'+name;this.bytes=typeof value==='string'?data(value):value;
    this.stat={size:this.bytes.byteLength,mtime:4};parent.children.push(this);
  }
  get text(){return new TextDecoder().decode(this.bytes)}
  set text(s){this.bytes=data(s);this.stat.size=this.bytes.byteLength}
}
class TFolder { constructor(path){this.path=path;this.children=[];}isRoot(){return false} }
class MarkdownView {}
const context={module:{exports:{}},exports:{},TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,Blob,ReadableStream,
  crypto,Date,atob,btoa,URL,window:{setTimeout},require:m=>{assert.equal(m,'obsidian');return {TFile,TFolder,MarkdownView}}};
vm.runInNewContext(built.outputFiles[0].text,context);
const {emailPackage,stampMail,messageKey,inspectOriginals,planRemoval,publishCopyCheck,readCopyCheck,verifyTablePages}=context.module.exports;
const live=()=>true, progress=()=>{};
function setup(){
  const nodes=new Map(),storage=new Map(),actions=[],editors=[];
  const folder=path=>{if(!nodes.has(path))nodes.set(path,new TFolder(path));return nodes.get(path)};
  const file=(path,content)=>{
    const part=path.lastIndexOf('/');
    assert(!nodes.has(path));const f=new TFile(folder(path.slice(0,part)),path.slice(part+1),content);
    nodes.set(path,f);return f;
  };
  const remove=(name,p)=>{assert.match(p,/^Mail\/[^/]+\.eml$/i);actions.push([name,p]);nodes.delete(p)};
  const vault={configDir:'.obsidian',getFolderByPath:p=>nodes.get(p) instanceof TFolder?nodes.get(p):null,
    getFileByPath:p=>nodes.get(p) instanceof TFile?nodes.get(p):null,getAbstractFileByPath:p=>nodes.get(p),
    create:async(p,s)=>file(p,s),createFolder:async p=>folder(p),read:async f=>f.text,readBinary:async f=>f.bytes.slice(0),
    adapter:{exists:async p=>nodes.has(p),stat:async p=>nodes.has(p)?{type:'file',...nodes.get(p).stat}:null,
      remove:async p=>remove('delete',p),trashLocal:async p=>remove('trash',p)}};
  const app={vault,loadLocalStorage:k=>storage.get(k),saveLocalStorage:(k,v)=>storage.set(k,v),
    workspace:{getLeavesOfType:()=>editors.map(view=>({view}))},metadataCache:{getFileCache:()=>({headings:[{level:2,heading:'Message'}]})}};
  const inbox=folder('Mail');
  const scan=()=>inspectOriginals(app,inbox,live,progress);
  const review=(items,mode='trash',code='',logos=false,enabled=live)=>planRemoval(app,inbox,items,mode,code,logos,enabled);
  async function add(name='Order',body='Delivery',extra=''){
    const raw=data(['From: Sender <sender@example.invalid>','Message-ID: <xyz@example.invalid>','Subject: Demo','Content-Type: multipart/mixed; boundary=b','',
      '--b','Content-Type: text/plain','',body,'--b','Content-Type: text/plain','Content-Disposition: attachment; filename="detail.txt"','',
      'The original attachment',extra,'--b--',''].join('\r\n'));
    const source=file('Mail/'+name+'.eml',raw);
    const mail=await emailPackage(raw,'Mail/Email files/'+name,true,false,live,{readable:true,replies:true,signatures:true,lists:true,hideLogos:false});
    const note=file('Mail/'+name+'.md',stampMail(mail.markdown,{source:sha(raw),id:await messageKey(mail.messageId)}));
    const asset=mail.assets.map(a=>file(a.path,a.data))[0];
    return {source,note,asset};
  }
  return {app,vault,inbox,file,nodes,add,review,actions,storage,scan,editors};
}
function receiver(f) {
  const dst=setup();
  for(const [path,item] of f.nodes) if(item instanceof TFile&&!path.endsWith('.eml'))dst.file(path,item.bytes.slice(0));
  return dst;
}
async function receipt(f,peer=receiver(f)){
  const result=await publishCopyCheck(peer.app,peer.inbox,live,progress);
  const check=peer.nodes.get(result.path);
  assert(result.count);assert.doesNotMatch(check.text,/Mail\/|Sender|Delivery|Order|detail\.txt|@example|xyz|original attachment/);
  const copy=f.file(result.path,check.text);
  return {...result,check:copy};
}

test('inspection is read-only and approval removes only selected originals once',async()=>{
  const f=setup(),a=await f.add(),b=await f.add('Second','Next');
  const plan=await f.scan();assert.equal(plan.items.length,2,JSON.stringify(plan.kept));
  assert.equal(f.actions.length,0);assert.equal(f.storage.size,0);
  const run=await f.review([plan.items[1]]);
  assert.equal(f.actions.length,0);const result=await run(progress);
  assert.equal(result.completed,1);assert.deepEqual(f.actions,[['trash',b.source.path]]);
  await assert.rejects(run(progress));
  for(const n of [a.source,a.note,a.asset,b.note,b.asset])assert(f.nodes.has(n.path));
});

test('hold missing or mismatched notes, source, attachment, unsupported files and incomplete preview',async()=>{
  for(const reason of ['source','body','marker','asset','missing','unsaved','pending','empty','wrong folder','unsupported','unsafe']){
    const f=setup(),{source,note,asset}=await f.add('Order',reason==='empty'?'':'Delivery',
      reason==='unsupported'?'--b\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="bad.exe"\r\n\r\ncontent':'');
    if(reason==='source')source.text=source.text.replace('Delivery','Shipment');
    if(reason==='body')note.text=note.text.replace('Delivery','Shipment');
    if(reason==='marker')note.text=note.text.replace('yoofloe-email','invalid-email');
    if(reason==='asset')new Uint8Array(asset.bytes)[0]^=1;
    if(reason==='missing')f.nodes.delete(asset.path);
    if(reason==='unsaved')f.editors.push(Object.assign(new MarkdownView(),{file:note,getMode:()=>'source',editor:{getValue:()=>note.text+'edit'}}));
    if(reason==='pending')note.text+='\n## Excel tables\n\n### Pending Excel table\n';
    if(reason==='wrong folder')note.parent=new TFolder('Elsewhere');
    if(reason==='unsafe')note.text=note.text.replace(asset.path,'Mail/Email files/../001-detail.txt');
    const plan=await f.scan();
    assert.equal(plan.items.length,0,reason);assert.equal(plan.kept.length,1,reason);assert.equal(f.actions.length,0);
  }
});

test('permanent action requires another installation, fresh matching snapshots and an unchanged check',async()=>{
  for(const reason of ['none','wrong','same','edited copy','modified check','expired','valid']){
    const f=setup(),a=await f.add(),plan=await f.scan();
    assert.equal(plan.items.length,1);
    if(reason==='none'){await assert.rejects(f.review(plan.items,'delete'));continue}
    const peer=receiver(f);
    if(reason==='edited copy')peer.nodes.get(a.note.path).text+='\nmanual edit';
    const {code,check}=await receipt(f,peer);
    if(reason==='same')await assert.rejects(readCopyCheck(peer.app,code,live));
    else if(reason==='wrong')await assert.rejects(f.review(plan.items,'delete',code.slice(0,-2)+'xx'));
    else if(reason==='edited copy')await assert.rejects(f.review(plan.items,'delete',code));
    else{
      const run=await f.review(plan.items,'delete',code);
      if(reason==='modified check')check.text=check.text.replace('Yoofloe','Spoofed');
      const now=Date.now;
      try{
        if(reason==='expired')Date.now=()=>now()+86400001;
        const result=await run(progress);
        assert.equal(result.completed,Number(reason==='valid'),reason);
      }finally{Date.now=now}
    }
    assert.equal(f.actions.length,Number(reason==='valid'),reason);
    if(reason==='valid')assert.deepEqual(f.actions,[['delete',a.source.path]]);
  }
});

test('post-approval modifications, unsaved edits, folder changes, cancellation and uncertain outcomes stay guarded',async()=>{
  for(const issue of ['source','asset','note','swap','unsaved','folder','stop','late edit','unconfirmed']){
    const f=setup(),a=await f.add();await f.add('Second','Other');
    const plan=await f.scan(),{code}=await receipt(f);let active=true;
    const run=await f.review(plan.items,'delete',code,false,()=>active);
    if(['source','asset','note'].includes(issue))new Uint8Array(a[issue].bytes)[0]^=1;
    if(issue==='swap')f.nodes.set(a.source.path,{...a.source});
    if(issue==='unsaved')f.editors.push(Object.assign(new MarkdownView(),{file:a.note,getMode:()=>'source',editor:{getValue:()=>a.note.text+' edit'}}));
    if(issue==='folder')f.nodes.set('Mail',new TFolder('Mail'));
    if(issue==='stop')active=false;
    if(issue==='late edit')f.vault.adapter.stat=async()=>{new Uint8Array(a.source.bytes)[1]^=1;return {type:'file',...a.source.stat}};
    if(issue==='unconfirmed')f.vault.adapter.remove=async path=>{f.actions.push(['uncertain',path]);throw Error('uncertain')};
    const result=await run(progress);
    assert(!f.actions.some(([op,path])=>op==='delete'&&path===a.source.path),issue);
    if(issue==='unconfirmed'){assert.equal(f.actions.length,1);assert.equal(result.untouched,1)}
    assert(f.nodes.has(a.source.path));
  }
});

test('paginated exports never overwrite or adopt changed Markdown pages',async()=>{
  const f=setup(),pages=[{path:'Mail/Excel tables/001-book-001-'+'a'.repeat(32)+'.md',text:'Visible cells'}];
  assert.equal(await verifyTablePages(f.vault,pages,live,false),false);
  assert.equal(await verifyTablePages(f.vault,pages,live,true),true);
  const page=f.nodes.get(pages[0].path);
  page.text='Changed cells';
  assert.equal(await verifyTablePages(f.vault,pages,live,true),false);
  assert.equal(page.text,'Changed cells');
});

test('receiver never certifies stale content or a missing prior attachment in the same scan',async()=>{
  for (const change of ['same-size','removed']){
    const f=setup(),one=await f.add(),two=await f.add('Second','More');
    const read=f.vault.read;
    let done=false;
    f.vault.read=async file=>{
      if(!done&&file===two.note){
        done=true;
        if(change==='same-size')new Uint8Array(one.asset.bytes)[0]^=1;
        else f.nodes.delete(one.asset.path);
      }
      return read(file);
    };
    await assert.rejects(publishCopyCheck(f.app,f.inbox,live,progress));
    assert(![...f.nodes.keys()].some(p=>p.startsWith('Yoofloe/Email checks/')));
  }
});

test('automatic trash rechecks page identity up to the exact removal step',async()=>{
  const f=setup(),original=f.file('Mail/A.eml','source'),note=f.file('Mail/A.md','note');
  const path='Mail/Excel tables/001-work-001-'+'a'.repeat(32)+'.md';
  f.file(path,'values');
  const output=new context.module.exports.EmailFiles(f.vault,live,new Map());
  const read=f.vault.readBinary;
  f.vault.readBinary=async file=>{if(file===original)f.nodes.delete(path);return read(file)};
  await assert.rejects(output.trashAfterVerification(original,original.bytes,note,note.path,note.text,[],
    [{path,text:'values'}],live));
  assert.equal(f.actions.length,0);
});

test('legacy partial tables qualify only with verified workbook bytes, failed conversions are held',async()=>{
  const wb=utils.book_new();
  utils.book_append_sheet(wb,utils.aoa_to_sheet([['Item'],[1]]),'Data');
  const sheet=write(wb,{type:'base64',bookType:'xlsx'});
  const bytes=data(['Subject: Report','Content-Type: multipart/mixed; boundary=z','','--z','Content-Type: text/plain','','Shipment',
    '--z','Content-Type: application/octet-stream','Content-Disposition: attachment; filename="orders.xlsx"',
    'Content-Transfer-Encoding: base64','',sheet,'--z--',''].join('\r\n'));
  const mail=await emailPackage(bytes,'Mail/Email files/Order',true,false);
  const note=stampMail(mail.markdown,{source:sha(bytes),id:'-'});
  const limited='\n## Excel tables\n\n### orders.xlsx\n\n> [!example]- Data · 1 row · Partial\n>\n> | Row | A |\n> | ---: | --- |\n> | 1 | Item |\n\n_Partial preview. See the original workbook for omitted data._\n';
  for (const mode of ['valid','missing','changed','failure']){
    const f=setup();
    f.file('Mail/Order.eml',bytes);
    f.file('Mail/Order.md',note+(mode==='failure'?'\n_No preview available for spreadsheet attachments. Check the original workbook._\n':limited));
    if(mode!=='missing')f.file(mail.assets[0].path,mode==='changed'?data('changed'):mail.assets[0].data);
    const plan=await f.scan();
    assert.equal(plan.items.length,Number(mode==='valid'),mode+JSON.stringify(plan.kept));
    if(mode==='valid')assert(plan.items[0].proof.partial);
    assert.equal(f.actions.length,0);
  }
});
