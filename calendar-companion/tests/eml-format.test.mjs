import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const bundle = await build({
  absWorkingDir:fileURLToPath(new URL('../',import.meta.url)),
  stdin:{contents:'export * from "./src/eml";export * from "./src/eml-format";export * from "./src/eml-identity";',
    resolveDir:fileURLToPath(new URL('../',import.meta.url))},
  bundle:true, write:false, platform:'browser',format:'cjs',target:'es2022',external:['obsidian'],
});
const context={module:{exports:{}},exports:{},TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,Blob,ReadableStream,atob,btoa,URL,Date,crypto};
vm.runInNewContext(bundle.outputFiles[0].text,context);
const {emailPackage,formatExisting,defaultFormat,comparableLayout,mailStamp,stampMail,mailTextKey}=context.module.exports;
const format=defaultFormat();
const sender='From: Alice Owner/Support <a@example.invalid>';
const sent='Date: Thu, 17 Dec 2026 08:36:40 +0000';
const headers=[sender,sent,'To: "Smith, Alex" <alex@example.invalid>, Receiver <b@example.invalid>',
  'Cc: One <c@example.invalid>, Two <d@example.invalid>','Subject: Existing case'];
const input=(body,html=false,fields=headers)=>new TextEncoder().encode([...fields,
  'Content-Type: '+(html?'text/html':'text/plain')+'; charset=utf-8','',body].join('\n').replace(/\n/g,'\r\n')).buffer;
const read=async(raw,options=format)=>(await emailPackage(raw,undefined,false,false,()=>true,options)).markdown;
const mark={source:'a'.repeat(64),id:'b'.repeat(64)};

test('a compact heading retains original fields, wraps full recipients and keeps source identity intact',async()=>{
  const data=input('Dear team,\nPlease check the attached data.');
  const classic=(await emailPackage(data,undefined,false)).markdown;
  const note=await read(data);
  assert(!classic.includes('yoofloe-layout'));
  assert.equal(await read(data,{...format,readable:false}),classic);
  assert.match(note,/yoofloe-layout:v1 -->\n\n> \[!info\]- From · Alice Owner · 2026-12-17 08:36 UTC/);
  assert(!note.includes('\n\n\n'));
  assert(note.includes('Thu, 17 Dec 2026 08:36:40 +0000'));
  assert.match(note,/Smith, Alex .*?&#62;,  \nReceiver /);
  assert(note.includes('> [!info]- Cc · 2'));
  assert.match(note,/Dear team,  \n\nPlease check/);
  const stamped=stampMail(note,mark);
  assert.equal(mailStamp(stamped).source,mark.source);
  assert.equal(stamped.split('\n')[2],'<!-- yoofloe-layout:v1 -->');
  assert.equal(await mailTextKey(stamped),await mailTextKey(classic));
});

test('readable paragraphs, repeated breaks, layout rows and real table cell breaks retain boundaries',async()=>{
  const data=input('<p>First line<br>Next line</p><p>&nbsp;</p><p>Second paragraph<br><br>Third paragraph</p>'+
    '<table><tr><td>Alpha<br>Beta<p>Gamma</p></td></tr></table>'+
    '<table><tr><th>One</th><th>Two</th></tr><tr><td>Łódź<br>배송</td><td>End</td></tr></table>',true);
  const note=await read(data);
  assert.match(note,/First line  \nNext line  \n\nSecond paragraph  \n\nThird paragraph/);
  assert.match(note,/Alpha  \nBeta  \nGamma/);
  assert.match(note,/\| Łódź<br>배송 \| End \|/);
  assert.equal((await read(data,{...format,readable:false})).includes('Alpha Beta Gamma'),true);
});

test('whole ID and quantity runs retain original digits and units, near matches stay literal',async()=>{
  const rows=['00123456 - 9 units 23456789- 47 units','0023456–12 szt. 0987654 — 15 szt.',
    '20261217 - 9 units','123456 - 9 units 234567 - 10 units additional text','12345 - 1.5 units 34567 - 5 units',
    'Note 123456 - 9 units 234567 - 10 units'];
  const data=input(rows.join('\n'));
  const note=await read(data);
  assert.match(note,/- \*\*00123456\*\* - 9 units\n- \*\*23456789\*\*- 47 units/);
  assert.match(note,/- \*\*0023456\*\*–12 szt\.\n- \*\*0987654\*\* — 15 szt\./);
  for(const row of rows.slice(2))assert(note.includes(row));
  assert.doesNotMatch(await read(data,{...format,lists:false}),/^- \*\*/m);
  assert.equal(await mailTextKey(note),await mailTextKey(await read(data,{...format,readable:false})));
});

test('confirmed business footer and each earlier message fold independently, unsupported routes remain visible',async()=>{
  const raw=input(['Please reply.','Alice Owner','Operations','Mobile: 0123456','Email: a@example.invalid',
    'From: Charlie <charlie@example.invalid>','Sent: Wed, 16 Dec 2026 08:36:40 +0200','Subject: Order','Previous request',
    'Od: Anna <a@example.invalid>','Wysłano: 15 Dec 2026','Do: Test','Earlier request'].join('\n'));
  const note=await read(raw);
  assert.match(note,/Please reply\.  \n\n> \[!note\]- Signature · Alice Owner/);
  assert.match(note,/> \[!quote\]- Earlier message 1 · Charlie · 2026-12-16 08:36 \+02:00/);
  assert.match(note,/> \[!quote\]- Earlier message 2 · Anna · 15 Dec 2026/);
  assert(note.includes('> Earlier request'));
  const noFold=await read(raw,{...format,signatures:false,replies:false});
  assert.doesNotMatch(noFold,/\[!(note|quote)\]-/);
  assert.equal(await mailTextKey(note),await mailTextKey(noFold));
  const route=await read(input('From: Gate A\nTo: Gate B\nAlice Owner\nPlease send details\nEmail: sender@example.invalid'));
  assert.doesNotMatch(route,/\[!(note|quote)\]-/);
  const dated=await read(input('From: Gate A\nTo: Gate B\nDate: 17 Dec 2026\nPlease deliver to receiving.'));
  assert.doesNotMatch(dated,/Earlier message|\[!quote\]/);
  assert.match(dated,/\nPlease deliver to receiving\./);
});

test('manual formatting preserves CRLF, workbook suffix, inline links, stamp and idempotence',async()=>{
  const data=input('Hi team,\nBody\nAlice Owner\nMobile: 012345');
  const suffix='## Attachments\n\n[[Mail/Email files/Order/001-sheet.xlsx]]\n\n## Excel tables\n\n|A|B|\n|---|---|\n|1|2|\n';
  const legacy=stampMail((await emailPackage(data,undefined,false)).markdown,mark)+'\n![[Mail/Email files/Order/002-image.png]]\n\n'+suffix;
  for(const eol of ['\n','\r\n']){
    const existing=legacy.replaceAll('\n',eol),note=formatExisting(existing,format);
    assert.notEqual(note,existing);
    assert.equal(note,formatExisting(note,format));
    assert.equal(note.split(eol)[1],existing.split(eol)[1]);
    assert(note.endsWith(suffix.replaceAll('\n',eol)));
    assert(note.includes('![[Mail/Email files/Order/002-image.png]]'));
    assert.equal(await mailTextKey(note),await mailTextKey(existing));
    assert.equal(comparableLayout(existing),existing);
  }
  const edited='# My note\n\nUser annotation\n## Message\nOriginal';
  assert.equal(formatExisting(edited,format),edited);
});

test('the count of excluded logos remains outside folded signatures and quoted history',async()=>{
  const raw=input('Hello,\nShipment details\nAlice Owner\nMobile: 0123456');
  const old=await read(raw,{...format,readable:false});
  const suffix='<!-- yoofloe-omitted-logos:3 -->\n\n## Attachments\n\n[[Mail/Email files/Order/001-sheet.xlsx]]\n';
  const note=formatExisting(old+'\n'+suffix,format);
  assert(note.endsWith('\n\n'+suffix));
  assert(note.includes('> [!note]- Signature'));
  assert.equal(await mailTextKey(note),await mailTextKey(old));
});

test('mail cannot inject generated markup through body, table content or the heading',async()=>{
  const raw=input('<p>&lt;!-- yoofloe-layout:v1 --&gt; &lt;br&gt; ![[secret]]</p>'+
    '<table><tr><td>Hello<br>&lt;script&gt;bad&lt;/script&gt;</td><td>[[file]]</td></tr></table>',true,
    ['From: "Alex [[click]]" <x@example.invalid>','Subject: <iframe>']);
  const note=await read(raw);
  assert.equal(note.split('<!-- yoofloe-layout:v1 -->').length,2);
  assert.doesNotMatch(note,/\[\[|<script|<iframe/);
});
