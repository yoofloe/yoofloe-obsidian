import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const bundle = await build({ absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
  entryPoints: ['src/eml-history.ts'], external: ['obsidian'], write: false,
  bundle: true, format: 'cjs', platform: 'browser', target: 'es2022' });
const digest = value => createHash('sha256').update(value).digest('hex');
const message = (body, id = '', extra = '') => 'Subject: Orders\r\nFrom: a@example.invalid\r\n' +
  (id ? 'Message-ID: <' + id + '>\r\n' : '') + extra + '\r\n' + body;
const note = (body, stamp = '') => '# Orders\n' + stamp + '\n**From** · a&#64;example.invalid  \n\n## Message\n\n' + body + '\n';
const marker = (id, hash) => '<!-- yoofloe-email:v1 ' + hash + ' ' + (id ? digest(id) : '-') + ' -->\n';

function fixture() {
  const files = new Map(), reads = [];
  class TFolder {
    constructor(path) { this.path = path; this.children = []; files.set(path, this); }
    isRoot() { return this.path === '/'; }
  }
  const folder = new TFolder('Mail'), child = new TFolder('Mail/Archive'), root = new TFolder('/');
  folder.children.push(child);
  class TFile {
    constructor(name, body, parent = folder) {
      this.name = name;
      this.path = (parent.isRoot() ? '' : parent.path + '/') + name;
      this.parent = parent;
      this.stat = { size: Buffer.byteLength(body), mtime: 1 };
      this.body = body;
      files.set(this.path, this);
      parent.children.push(this);
    }
  }
  const read = async f => {
    reads.push(f.path);
    if (f.unreadable) throw Error('Read failed');
    return f.body;
  };
  const vault = {
    configDir: '.obsidian', getRoot: () => root, getFolderByPath: p => files.get(p),
    getFileByPath: p => files.get(p), read, readBinary: async f => new TextEncoder().encode(await read(f)).buffer,
  };
  const app = { vault, metadataCache: { getFileCache: f => f.unindexed ? null :
    { headings: f.body.includes('## Message') ? [{level:1, heading:'Orders'}, {level:2, heading:'Message'}] : [] } } };
  const context = {
    module:{exports:{}},exports:{},TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,Blob,ReadableStream,atob,btoa,URL,Date,
    crypto,window:{setTimeout},require:name=>{assert.equal(name,'obsidian');return {TFile,TFolder}},
  };
  vm.runInNewContext(bundle.outputFiles[0].text,context);
  return { app, TFile, TFolder, reads, folder, child, root,
    scan: async (target=folder,live=()=>true) => JSON.parse(JSON.stringify(
      await context.module.exports.scanMailHistory(app,target,live))) };
}

test('renamed original files are exact, sibling Markdown exports do not double count', async () => {
  const f=fixture(), body=message('First','id@example.invalid');
  new f.TFile('Order.EML',body);
  new f.TFile('Order.md',note('First',marker('id@example.invalid',digest(body))));
  assert.deepEqual((await f.scan()).groups,[]);
  new f.TFile('Order (1).eml',body);
  new f.TFile('Order (1).md',note('First',marker('id@example.invalid',digest(body))));
  const report=await f.scan();
  assert.equal(report.checked,4);
  assert.equal(report.groups.length,1);
  assert.equal(report.groups[0].kind,'exact');
  assert.deepEqual(report.groups[0].paths,['Mail/Order (1).eml','Mail/Order.EML']);
});

test('same message ID with different bytes requires review, subject alone does not match',async()=>{
  const f=fixture();
  new f.TFile('A.eml',message('Original','id@example.invalid'));
  new f.TFile('B.eml',message('Revised','id@example.invalid'));
  new f.TFile('C.eml',message('A different reply','reply@example.invalid'));
  const { groups } = await f.scan();
  assert.equal(groups.length,1);
  assert.equal(groups[0].kind,'review');
  assert.match(groups[0].reason,/Message-ID/);
  assert.deepEqual(groups[0].paths,['Mail/A.eml','Mail/B.eml']);
});

test('matching rendered messages are candidates even without a Message-ID',async()=>{
  const f=fixture();
  new f.TFile('A.eml',message('Line    one'));
  new f.TFile('B.eml',message('Line one','', 'X-Transport: changed\r\n'));
  new f.TFile('C.eml',message('Line two'));
  const {groups}=await f.scan();
  assert.equal(groups.length,1);
  assert.equal(groups[0].kind,'review');
  assert.deepEqual(groups[0].paths,['Mail/A.eml','Mail/B.eml']);
});

test('legacy email notes compare without generated attachment folders or optional Excel tables',async()=>{
  const f=fixture();
  new f.TFile('A.md',note('Body ![[Mail/Email files/abc/001-logo.png]]\n\n## Attachments\n\nfile.xls'));
  new f.TFile('B.md',note('Body ![[Mail/Email files/New folder/001-logo.png]]\n\n## Excel tables\n\n42'));
  new f.TFile('C.md',note('A related request'));
  new f.TFile('Journal.md','# Orders\n\nBody');
  new f.TFile('Different.md','# Orders\n\n## Message\n\nBody');
  new f.TFile('D.md',note('Body'),f.child);
  new f.TFile('E.eml',message('Body'),f.child);
  new f.TFile('image.png','Not a note');
  const {groups,checked}=await f.scan();
  assert.equal(checked,3);
  assert.equal(groups.length,1);
  assert.equal(groups[0].kind,'review');
  assert.deepEqual(groups[0].paths,['Mail/A.md','Mail/B.md']);
  assert(!f.reads.some(path=>/Journal|Archive|png/.test(path)));
});

test('a matching recorded digest on edited notes is review evidence only',async()=>{
  const f=fixture();
  const stamp=marker('',digest('source'));
  new f.TFile('A.md',note('Original',stamp));
  new f.TFile('B.md',note('Changed after import',stamp));
  const {groups}=await f.scan();
  assert.equal(groups.length,1);
  assert.equal(groups[0].kind,'review');
  assert.match(groups[0].reason,/source/);
  assert(!JSON.stringify(groups).includes(digest('source')));
});

test('a different original that matches a legacy note is a review candidate, empty placeholders are ignored',async()=>{
  const f=fixture();
  new f.TFile('Order.eml',message('Loading dock'));
  new f.TFile('Previous.md',note('Loading dock').replaceAll('\n','\r\n'));
  new f.TFile('Empty1.md',note('_No text body. See the original email._'));
  new f.TFile('Empty2.md',note('_No text body. See the original email._'));
  const {groups}=await f.scan();
  assert.equal(groups.length,1);
  assert.equal(groups[0].kind,'review');
  assert.deepEqual(groups[0].paths,['Mail/Order.eml','Mail/Previous.md']);
});

test('ignore protected and oversized files, count inaccessible inputs, skip files changed mid-scan',async()=>{
  const f=fixture(), text=message('Private');
  const original=new f.TFile('A.eml',text);
  new f.TFile('B.eml',text);
  new f.TFile('Unindexed.md',note('Body')).unindexed=true;
  new f.TFile('Large.eml',text).stat.size=26*1024*1024;
  new f.TFile('Denied.eml',text).unreadable=true;
  const protectedFolder=new f.TFolder('Yoofloe AI/Shared conversations');
  new f.TFile('Shared.eml',text,protectedFolder);
  const oldRead=f.app.vault.readBinary;
  f.app.vault.readBinary=async file=>{if(file!==original)original.stat.mtime++;return oldRead(file)};
  assert.deepEqual((await f.scan(protectedFolder)).groups,[]);
  const report=await f.scan();
  assert.equal(report.checked,1);
  assert.equal(report.skipped,4);
  assert.deepEqual(report.groups,[]);
  assert(!f.reads.some(path=>/Large|Shared|Unindexed/.test(path)));
});

test('cancellation and vault changes discard partial groups and stop additional reads',async()=>{
  const f=fixture();
  for(let i=0;i<30;i++)new f.TFile(i+'.eml',message('Same body'),f.root);
  let live=true;
  const read=f.app.vault.readBinary;
  f.app.vault.readBinary=async file=>{if(f.reads.length===2)live=false;return read(file)};
  assert.deepEqual((await f.scan(f.root,()=>live)).groups,[]);
  assert.equal(f.reads.length,3);
  f.app.vault.readBinary=async file=>{if(f.reads.length===5)f.app.vault={};return read(file)};
  assert.deepEqual((await f.scan(f.root)).groups,[]);
  assert.equal(f.reads.length,6);
});
