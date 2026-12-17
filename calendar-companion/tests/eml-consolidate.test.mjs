import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const bundle = await build({
  absWorkingDir: fileURLToPath(new URL('../', import.meta.url)), entryPoints: ['src/eml-consolidate.ts'],
  write: false, bundle: true, external: ['obsidian'], format: 'cjs', platform: 'browser', target: 'es2022',
});

function fixture() {
  const files = new Map(), writes = [], trash = [], reads = [], editors = [], listeners = new Map();
  const resolvedLinks = {}, unresolvedLinks = {};
  const bytes = text => new TextEncoder().encode(text).buffer;
  class TFolder {
    constructor(parent, name) {
      this.parent = parent;
      this.children = [];
      this.path = !parent ? '/' : (parent.isRoot() ? '' : parent.path + '/') + name;
      parent?.children.push(this);
      files.set(this.path, this);
    }
    isRoot() { return this.path === '/'; }
  }
  class TFile {
    constructor(parent, name, text) {
      this.parent = parent;
      this.name = name;
      this.extension = name.split('.').at(-1);
      this.path = (parent.isRoot() ? '' : parent.path + '/') + name;
      this.text = text;
      this.stat = { size: bytes(text).byteLength, mtime: 1 };
      parent.children.push(this);
      files.set(this.path, this);
      if (this.extension === 'md') index(this);
    }
  }
  class MarkdownView {
    constructor(file, text) { this.file = file; this.editor = { getValue: () => text }; }
    getMode() { return 'source'; }
  }
  function index(file) {
    const cache = file.cache = { links: [], embeds: [] };
    const refs = resolvedLinks[file.path] = {};
    for (const [, embed, link] of file.text.matchAll(/(!?)\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)) {
      cache[embed ? 'embeds' : 'links'].push({link});
      refs[link] = (refs[link] ?? 0) + 1;
    }
  }
  const root = new TFolder(null,''), inbox = new TFolder(root,'Mail');
  const media = new TFolder(inbox,'Email files');
  function email(title, data='Identical', filename='001-image.png', repeat=false) {
    const dir = new TFolder(media,title);
    const asset = new TFile(dir,filename,data);
    const marker = '<!-- yoofloe-email:v1 ' + 'a'.repeat(64) + ' - -->';
    const link = (filename.endsWith('.png') ? '!' : '') + '[[' + asset.path + ']]';
    const text = '# ' + title + '\n' + marker + '\n\n## Message\n\nOriginal\n' + link + '\n' + (repeat ? link : '');
    const note = new TFile(inbox,title + '.md',text);
    return {dir,asset,note,text};
  }
  const vault = {
    configDir:'.obsidian', getRoot:()=>root,
    getFolderByPath:path=>files.get(path) instanceof TFolder ? files.get(path) : null,
    getFileByPath:path=>files.get(path) instanceof TFile ? files.get(path) : null,
    getMarkdownFiles:()=>assert.fail('never enumerate vault notes'),
    readBinary:async file=>{reads.push(file.path);return bytes(file.text)},
    read:async file=>{assert.equal(file.parent,inbox);return file.text},
    process:async (note,fn)=>{
      assert.equal(note.extension,'md');
      const updated=fn(note.text);
      note.text=updated;note.stat.mtime++;note.stat.size=bytes(updated).byteLength;index(note);
      writes.push(note.path);return updated;
    },
    adapter:{
      exists:async path=>files.has(path),
      trashLocal:async path=>{
        assert.match(path,/^Mail\/Email files\/[^/]+\/\d+-/);
        assert.equal(files.get(path).extension==='md',false);
        assert.equal(files.get(path).extension==='eml',false);
        assert(writes.length>0);
        trash.push(path);files.delete(path);
      },
      remove:()=>assert.fail('permanent removal is forbidden'),
    }
  };
  const app = {
    vault, workspace:{getLeavesOfType:()=>editors},
    metadataCache:{resolvedLinks,unresolvedLinks,getFileCache:f=>f.cache,
      getFirstLinkpathDest:link=>files.get(link),
      on(name,callback){listeners.set(name,callback);return name},
      offref(event){listeners.delete(event)}
    }
  };
  const context = {
    module:{exports:{}},exports:{}, TextEncoder,TextDecoder,crypto,Uint8Array,ArrayBuffer,window:{setTimeout},
    require:name=>{assert.equal(name,'obsidian');return {TFile,TFolder,MarkdownView}}
  };
  vm.runInNewContext(bundle.outputFiles[0].text,context);
  const plan = (live=()=>true) => context.module.exports.planConsolidation(app,inbox,live);
  return {app,vault,files,email,plan,trash,writes,reads,root,inbox,media,TFile,TFolder,editors,MarkdownView,listeners,index};
}

test('preview is folder-scoped, metadata-first and deterministic; approval relinks every embed before trash',async()=>{
  const f=fixture(), b=f.email('B','Identical','002-image.png',true), a=f.email('A');
  const other=f.email('C','Different'), lone=f.email('Lone','Unique size'), otherExt=f.email('Different kind','Identical','001-list.txt');
  const eml=new f.TFile(f.inbox,'Original.eml','Identical');
  const outside=new f.TFile(new f.TFolder(f.root,'Elsewhere'),'003-image.png','Identical');
  const plan=await f.plan();
  assert.equal(plan.items.length,1);
  const [item]=plan.items;
  assert.equal(item.from,b.asset.path);assert.equal(item.to,a.asset.path);
  assert.equal(item.bytes,b.asset.stat.size);assert.equal(item.count,2);
  assert.equal(f.writes.length+f.trash.length,0);
  for(const entry of [lone.asset,otherExt.asset,eml,outside])assert(!f.reads.includes(entry.path));
  assert.equal(await item.apply(),'ok');
  assert.equal(b.note.text,b.text.replaceAll(b.asset.path,a.asset.path));
  assert.equal(a.note.text,a.text);
  assert.equal(other.note.text,other.text);
  assert.deepEqual(f.trash,[b.asset.path]);assert.deepEqual(f.writes,[b.note.path]);
  assert.equal(f.files.get(a.asset.path),a.asset);assert.equal(f.files.get(eml.path),eml);
  assert.equal(f.listeners.size,0);
  assert.equal(await item.apply(),'stale');
});

test('same-byte attachments only, no unlinked, external, ambiguous, marked pending or oversized files',async()=>{
  for(const issue of ['external','orphan','alias','pending','missing cache','oversize','different bytes','not generated','protected']){
    const f=fixture(), a=f.email('A','1234','001-sheet.xlsx'), b=f.email(issue==='protected'?'.hidden':'B','1234','002-sheet.xlsx');
    if(issue==='external')new f.TFile(f.root,'Shared.md','[['+b.asset.path+']]');
    if(issue==='orphan')b.note.text='No link';
    if(issue==='alias')b.note.text=b.note.text.replace(']]','|alias]]');
    if(issue==='pending')b.note.text+='\n### Pending Excel table\n';
    if(issue==='oversize')a.asset.stat.size=b.asset.stat.size=22*1024*1024;
    if(issue==='different bytes')b.asset.text='4321';
    if(issue==='not generated')b.note.text=b.note.text.replace('## Message','## Private');
    f.index(b.note);
    if(issue==='missing cache')b.note.cache=null;
    assert.equal((await f.plan()).items.length,0,issue);
    assert.equal(f.writes.length+f.trash.length,0);
  }
});

test('revalidate source and retained content, file identities, user edits and sharing before relinking',async()=>{
  for(const issue of ['changed source','changed keeper','source replaced','keeper replaced','note edited','unsaved','shared','closed']){
    let live=true;
    const f=fixture(),a=f.email('A'),b=f.email('B'),[item]=(await f.plan(()=>live)).items;
    if(issue==='changed source')b.asset.text='Different';
    if(issue==='changed keeper')a.asset.text='Different';
    if(issue==='source replaced')new f.TFile(b.dir,b.asset.name,b.asset.text);
    if(issue==='keeper replaced')new f.TFile(a.dir,a.asset.name,a.asset.text);
    if(issue==='note edited')b.note.text+='user edit';
    if(issue==='unsaved')f.editors.push({view:new f.MarkdownView(b.note,b.note.text+'draft')});
    if(issue==='shared')new f.TFile(f.root,'Other.md','[['+b.asset.path+']]');
    if(issue==='closed')live=false;
    assert.equal(await item.apply(),'stale',issue);
    assert.equal(f.writes.length+f.trash.length,0);
    assert.equal(f.listeners.size,0);
  }
});

test('a newly shared file stays in place while the imported note is waiting for indexing',async()=>{
  for (const stage of ['before scan','before approval','mid-write']) {
    const f=fixture(),a=f.email('A'),b=f.email('B');
    const delayed=()=>{
      const newNote=new f.TFile(f.inbox,'New.md','![['+b.asset.path+']]');
      delete f.app.metadataCache.resolvedLinks[newNote.path];
      newNote.cache=null;
    };
    if(stage==='before scan')delayed();
    const {items,waitingForIndex}=await f.plan();
    assert.equal(waitingForIndex,stage==='before scan');
    if(stage==='before scan')assert.equal(items.length,0);
    else {
      if(stage==='before approval')delayed();
      else {
        const process=f.vault.process;
        f.vault.process=async(...args)=>{const saved=await process(...args);if(f.writes.length===1)delayed();return saved};
      }
      assert.equal(await items[0].apply(),'stale');
    }
    assert.equal(f.trash.length,0);
    assert.equal(f.files.get(a.asset.path),a.asset);
    assert.equal(f.files.get(b.asset.path),b.asset);
    assert.equal(b.note.text,b.text);
  }
});

test('multiple identical attachments in one message use only verified changes from the same plan',async()=>{
  const f=fixture(),a=f.email('A'),b=f.email('B');
  const second=new f.TFile(b.dir,'002-image.png',b.asset.text);
  b.note.text+='\n![['+second.path+']]\n';
  f.index(b.note);
  const {items}=await f.plan();
  assert.equal(items.length,2);
  for(const item of items)assert.equal(await item.apply(),'ok');
  assert.deepEqual(f.trash,[b.asset.path,second.path]);
  assert.equal(b.note.text.split(a.asset.path).length-1,2);
});

test('legacy exports retain the original labels, previews, line endings and repeated links to the same keeper',async()=>{
  const f=fixture(), a=f.email('계약 12.17','book','001-sheet.xlsx');
  const second=new f.TFile(a.dir,'002-book.xlsx','book'), third=new f.TFile(a.dir,'003-table.xlsx','book');
  const text=['# Example','','**From** · Sender  ','','## Message','','Body','','## Attachments','',
    'Sheet 1  ','[['+a.asset.path+']]','Page 2  ','[['+second.path+']]','Part 3  ','[['+third.path+']]',
    '','## Excel tables','|A|B|','|---|---|','|1|2|',''].join('\r\n');
  a.note.text=text;f.index(a.note);
  f.app.metadataCache.unresolvedLinks['Shared.md']={[second.name]:1};
  assert.equal((await f.plan()).items.length,1);
  delete f.app.metadataCache.unresolvedLinks['Shared.md'];
  const {items}=await f.plan();
  assert.equal(items.length,2);
  for(const item of items)assert.equal(await item.apply(),'ok');
  assert.equal(a.note.text,text.replace(second.path,a.asset.path).replace(third.path,a.asset.path));
  assert.deepEqual(f.trash,[second.path,third.path]);
});

test('late changes retain both copies and only the exact automatic edit can be rolled back',async()=>{
  for(const event of ['linked mid-write','edited mid-write','keeper corruption','keeper replacement','source corruption','vault change','write failure','trash failure']){
    const f=fixture(),a=f.email('A'),b=f.email('B'),[item]=(await f.plan()).items;
    const process=f.vault.process;
    f.vault.process=async(note,mutate)=>{
      if(event==='write failure')throw Error('Storage unavailable');
      const result=await process(note,mutate);
      if(f.writes.length!==1)return result;
      if(event==='linked mid-write')f.listeners.get('changed')({path:'Other.md'},'',{links:[{link:b.asset.path}]});
      if(event==='edited mid-write')note.text+='manual change';
      if(event==='keeper corruption')a.asset.text='Different';
      if(event==='keeper replacement')new f.TFile(a.dir,a.asset.name,a.asset.text);
      if(event==='source corruption')b.asset.text='Different';
      if(event==='vault change')f.app.vault={};
      return result;
    };
    if(event==='trash failure')f.vault.adapter.trashLocal=async()=>{throw Error('Ambiguous')};
    assert.notEqual(await item.apply(),'ok',event);
    assert.equal(f.files.get(b.asset.path),b.asset);
    assert.equal(f.trash.length,0,event);
    if(event==='edited mid-write')assert(b.note.text.endsWith('manual change'));
    if(['linked mid-write','keeper replacement','keeper corruption','write failure'].includes(event))assert.equal(b.note.text,b.text,event);
    assert.equal(f.listeners.size,0);
  }
});
