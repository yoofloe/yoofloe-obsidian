import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const bundle = await build({absWorkingDir:fileURLToPath(new URL('../',import.meta.url)),
  entryPoints:['src/eml-reformat.ts'],bundle:true,format:'cjs',platform:'browser',write:false,external:['obsidian']});
const mark='<!-- yoofloe-email:v1 '+'a'.repeat(64)+' - -->';
const title='# Schedule', link='![[Mail/Email files/Schedule/001-photo.png]]';
const tail='## Attachments\n\nPlan  \n[[Mail/Email files/Schedule/002-plan.xlsx]]\n\n## Excel tables\n\n| A |\n| --- |\n| 010 |\n';
const legacy=[title,'','**From** · Team &#60;team&#64;example.invalid&#62;  ','**Date** · 17 Dec 2026 10:00:00 +0100  ','',
  '## Message','','Hello,  ','Please confirm.  ','10001 - 1 unit 10002 - 5 units  ',link,'','Regards,  ','Team  ',
  'Email: team&#64;example.invalid','','## Earlier message 1','','From: Team','Sent: Yesterday','Old message','',tail].join('\n');
const options={readable:true,signatures:true,replies:true,lists:true,hideLogos:false};
function fixture(){
  const files=new Map(),data=new Map(),writes=[],reads=[],editors=[];
  class TFolder {
    constructor(path){this.path=path;this.children=[];files.set(path,this)}
    isRoot(){return this.path==='/'}
  }
  const folder=new TFolder('Mail'),root=new TFolder('/');
  class TFile {
    constructor(name,text=legacy,parent=folder){
      this.parent=parent;this.path=(parent===root?'':parent.path+'/')+name;this.extension=name.split('.').at(-1);
      parent.children.push(this);files.set(this.path,this);this.text=text;this.stat={size:Buffer.byteLength(text),mtime:1};
    }
  }
  class MarkdownView {
    constructor(file,text){this.file=file;this.editor={getValue:()=>text}}
    getMode(){return 'source'}
  }
  const adapter={
    stat:async p=>data.has(p)?{type:'file',size:Buffer.byteLength(data.get(p))}:null,
    exists:async p=>data.has(p),
    mkdir:async p=>{assert.equal(p,'.custom/plugins/yoofloe/email-format-backups');writes.push('folder');data.set(p,'')},
    read:async p=>data.get(p),
    write:async(p,s)=>{assert.match(p,/^\.custom\/plugins\/yoofloe\/email-format-backups\/[a-f0-9]{64}\.bak$/);
      assert(!data.has(p));writes.push('backup');data.set(p,s)}
  };
  const vault={adapter,configDir:'.custom',getFileByPath:p=>files.get(p),getFolderByPath:p=>files.get(p),getRoot:()=>root,
    read:async f=>{reads.push(f.path);return f.text},
    process:async(f,fn)=>{
      assert.equal(f.extension,'md');assert(data.size>=2);
      f.text=fn(f.text);writes.push(f.path);
      f.stat.mtime++;f.stat.size=Buffer.byteLength(f.text);return f.text;
    }};
  const app={vault,workspace:{getLeavesOfType:()=>editors},
    metadataCache:{getFileCache:f=>f.unindexed?null:{headings:f.text.includes('## Message')?[{level:2,heading:'Message'}]:[]}}};
  const context={module:{exports:{}},exports:{},TextEncoder,crypto,window:{setTimeout},require:m=>{
    assert.equal(m,'obsidian');return {TFolder,TFile,MarkdownView};
  }};
  vm.runInNewContext(bundle.outputFiles[0].text,context);
  const plan=(target=folder,restore=false,overrides={},live=()=>true)=>
    context.module.exports.planEmailFormatting(app,target,{...options,...overrides},live,restore);
  return {app,vault,adapter,files,reads,writes,data,editors,folder,root,TFolder,TFile,MarkdownView,plan};
}

test('formatting is read-only until approval, then backs up first and restores exact bytes with no source email',async()=>{
  for(const stamp of [true,false]){
    const f=fixture(),text=stamp?legacy.replace(title,title+'\n'+mark).replaceAll('\n','\r\n'):legacy;
    const note=new f.TFile('Order.md',text);
    const [item]=(await f.plan(note)).items;
    const {before,after}=await item.preview();
    assert.equal(before,text);assert(after.includes(link));
    assert(after.endsWith(stamp?tail.replaceAll('\n','\r\n'):tail));
    assert.equal(after.includes(mark),stamp);
    assert(after.includes('10001')&&after.includes('10002')&&after.includes('Old message'));
    assert.equal(note.text,text);assert.deepEqual(f.writes,[]);
    assert.equal(await item.apply(),'ok');
    assert.deepEqual(f.writes,['folder','backup',note.path]);assert.equal(note.text,after);
    assert.equal((await f.plan(note)).items.length,0);
    const [undo]=(await f.plan(note,true,{lists:false})).items;
    assert.equal((await undo.preview()).after,text);assert.equal(await undo.apply(),'ok');
    assert.equal(note.text,text);assert.equal((await f.plan(note,true)).items.length,0);
    assert.deepEqual(f.writes,['folder','backup',note.path,note.path]);
  }
});

test('one folder only, indexed Markdown only, skip unrelated notes, large notes and custom headers',async()=>{
  const f=fixture(),sub=new f.TFolder('Mail/Sub');
  new f.TFile('Other.md',legacy,sub);new f.TFile('Mail.eml');new f.TFile('file.pdf');
  new f.TFile('.private.md');new f.TFile('Personal.md','Journal');
  new f.TFile('Unrelated.md','# Title\n\n## Message\n\nNotes');
  new f.TFile('Edited.md',legacy.replace('## Message','Project notes\n\n## Message'));
  new f.TFile('Personal section.md',legacy.replace('Please confirm.','## My own notes'));
  new f.TFile('Large.md').stat.size=3*1024*1024;new f.TFile('Wait.md').unindexed=true;
  const a=new f.TFile('A.md'),b=new f.TFile('B.md');
  const {items}=await f.plan();
  assert.equal(items.length,2);
  assert.deepEqual(f.reads,['Mail/Unrelated.md','Mail/Edited.md','Mail/Personal section.md',a.path,b.path]);
  assert.equal(await items[1].apply(),'ok');
  assert.equal(a.text,legacy);assert.notEqual(b.text,legacy);
});

test('stale approvals and unsaved or late editor changes never overwrite a note',async()=>{
  for(const state of ['edit','unsaved','replace','move','close','vault','race','config']){
    const f=fixture(),note=new f.TFile('Report.md',legacy,f.root);
    let live=true;
    const [item]=(await f.plan(note,false,{},()=>live)).items;
    if(state==='edit')note.text=legacy.replace('Old','New');
    if(state==='unsaved')f.editors.push({view:new f.MarkdownView(note,'unsaved')});
    if(state==='replace')new f.TFile('Report.md',legacy,f.root);
    if(state==='move')note.path='Report 2.md';
    if(state==='close')live=false;
    if(state==='vault')f.app.vault={};
    if(state==='config')f.vault.configDir='.other';
    if(state==='race'){
      const process=f.vault.process;f.vault.process=(file,fn)=>{file.text='user changes';return process(file,fn)};
    }
    assert.equal(await item.apply(),'stale',state);
    assert(!f.writes.includes(note.path));
    if(state==='race')assert.equal(note.text,'user changes');else assert.equal(f.data.size,0);
  }
});

test('unverified backups block writes and changed notes cannot be silently restored',async()=>{
  for(const state of ['failed','corrupt','changed','edited during restore','tampered','different path']){
    const f=fixture(),note=new f.TFile('Report.md');
    const [item]=(await f.plan(note)).items;
    if(state==='failed')f.adapter.write=async()=>{throw Error('storage')};
    if(state==='corrupt')f.adapter.read=async()=> 'wrong bytes';
    if(['failed','corrupt'].includes(state)){
      assert.equal(await item.apply(),'backup');assert.equal(note.text,legacy);continue;
    }
    assert.equal(await item.apply(),'ok');
    const [undo]=(await f.plan(note,true)).items;
    if(state==='changed')note.text+=' my work';
    if(state==='different path'){
      const duplicate=new f.TFile('Copy.md',note.text);
      assert.equal((await f.plan(duplicate,true)).items.length,0);continue;
    }
    if(state==='edited during restore')f.editors.push({view:new f.MarkdownView(note,'unsaved')});
    if(state==='tampered'){
      const key=[...f.data.keys()].find(p=>p.endsWith('.bak'));
      f.data.set(key,f.data.get(key).replace('Old','New'));
    }
    assert.equal((await f.plan(note,true)).items.length,0);
    assert.equal(await undo.apply(),'stale');assert.notEqual(note.text,legacy);
    assert.equal(f.writes.filter(p=>p===note.path).length,1);
  }
});
