import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const {build}=createRequire(new URL('../../package.json',import.meta.url))('esbuild');
const bundle=await build({absWorkingDir:fileURLToPath(new URL('../',import.meta.url)),entryPoints:['src/obsidian-agent-host.ts'],write:false,bundle:true,format:'cjs',platform:'browser',external:['obsidian'],target:'es2022'});
class TFile {}
class MarkdownView {async save(){} file=null;editor=null;getMode(){return 'source';}}
class TFolder {}
const context={module:{exports:{}},require:()=>({App:class{},MarkdownView,TFolder,TFile}),crypto,TextEncoder,TextDecoder,Date,Intl,Error,URL};
vm.runInNewContext(bundle.outputFiles[0].text,context);const {obsidianAgentHost}=context.module.exports;
test('related-note host reads unsaved buffers and refuses renamed, changed or concurrently opened targets',async()=>{
 const file=Object.assign(new TFile(),{path:'Study reference.md',basename:'Study reference',stat:{size:30}}),all=[file],contents=new Map([[file.path,'Study original on disk']]),folders=new Map(),created=new Map();
 let value='Study unsaved buffer',leaves=[],current=true,processCalls=0;
 const view=new MarkdownView();view.file=file;view.editor={getValue:()=>value,transaction(tx){value=tx.changes[0].text;},offsetToPos:offset=>({line:0,ch:offset})};leaves=[{view}];
 const vault={getMarkdownFiles:()=>all,getAbstractFileByPath:path=>path===file.path?file:folders.get(path)??created.get(path)??null,cachedRead:async file=>contents.get(file.path),read:async file=>contents.get(file.path),
  process:async(file,fn)=>{processCalls++;leaves=[{view}];const next=fn(contents.get(file.path));contents.set(file.path,next);return next;},createFolder:async path=>{folders.set(path,new TFolder());},create:async(path,text)=>{assert(!contents.has(path));contents.set(path,text);const file={path};created.set(path,file);return file;}};
 const app={vault,workspace:{getLeavesOfType:()=>leaves},metadataCache:{resolvedLinks:{}}};
 const host=obsidianAgentHost(app,vault,()=>current,async()=>{});const doc=host.files()[0];const original=await host.read(doc);
 assert.equal(original,'Study unsaved buffer');assert.equal(processCalls,0);
 value='New unsaved work';await assert.rejects(host.replace(doc,original,'Replacement'));assert.equal(value,'New unsaved work');
 value=original;await host.replace(doc,original,'Updated buffer');assert.equal(value,'Updated buffer');assert.equal(contents.get(file.path),'Study original on disk');
 leaves=[];await assert.rejects(host.replace(doc,'Study original on disk','Replacement'));assert.equal(processCalls,1);assert.equal(contents.get(file.path),'Study original on disk');
 file.path='Renamed.md';assert.equal(await host.read(doc),null);await assert.rejects(host.replace(doc,'Study original on disk','Replacement'));
 current=false;await assert.rejects(host.backup('Study.md','Original'));assert.equal(folders.size,0);
});
test('a silently empty or changed new backup fails readback before any source edit',async()=>{
 const files=new Map(),contents=new Map();let writes=0;
 const vault={getAbstractFileByPath:path=>files.get(path)??null,createFolder:async path=>{files.set(path,new TFolder());},
   create:async path=>{const file={path};files.set(path,file);contents.set(path,'');return file;},read:async file=>contents.get(file.path),process:async()=>{writes++;}};
 const app={vault,workspace:{getLeavesOfType:()=>[]}};
 const host=obsidianAgentHost(app,vault,()=>true,async()=>{});
 await assert.rejects(host.backup('Source.md','Original nonempty text'),/backup could not be confirmed/);assert.equal(writes,0);
});
