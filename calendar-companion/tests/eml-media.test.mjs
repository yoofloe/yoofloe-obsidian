import test from 'node:test';
import assert from 'node:assert/strict';
import { emailPackage, emailMarkdown } from '../dist/eml.js';

const dir = 'Mail/Email files/abc123';
const raw = text => new TextEncoder().encode(text.replace(/\n/g, '\r\n')).buffer;
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const encoded = text => Buffer.from(text).toString('base64');
const part = (type, name, content, id='') =>
  'Content-Type: '+type+'\nContent-Disposition: '+(id ? 'inline' : 'attachment')+'; filename="'+name+'"\n'+
  (id ? 'Content-ID: <'+id+'>\n' : '')+'Content-Transfer-Encoding: base64\n\n'+content;
const message = (html,...files) => raw('Subject: Example\nMIME-Version: 1.0\nContent-Type: multipart/related; boundary="batch"\n\n'+
  ['Content-Type: text/html; charset=utf-8\n\n'+html,...files].map(body=>'--batch\n'+body+'\n').join('')+'--batch--\n');

test('local CID references preserve placement and do not duplicate files or render tracking images', async () => {
  const source = message('<p>Before <img src="cid:test%40example"> After</p><table><tr><td>Cell<img src="CID:test@example"></td></tr></table><img src="https://blocked.invalid/tracker">',
    part('image/png','chart.png',png,'test@example'));
  const {markdown,assets,skipped,canTrash} = await emailPackage(source,dir);
  assert.equal(assets.length,1);
  assert.equal(skipped,0);
  assert.equal(canTrash,true);
  const keep = await emailPackage(source,dir,false);
  assert.equal(keep.markdown, markdown);
  assert.equal(keep.canTrash, false);
  assert.deepEqual(keep.assets,assets);
  assert.equal(Buffer.from(assets[0].data).toString('base64'),png);
  const marker = '![['+assets[0].path+']]';
  assert.equal(markdown.split(marker).length,3);
  assert(markdown.indexOf('Before')<markdown.indexOf(marker) && markdown.indexOf(marker)<markdown.indexOf('After'));
  assert.doesNotMatch(markdown,/blocked\.invalid|<img|cid:/);
  assert.doesNotMatch(await emailMarkdown(source),/!\[\[/);
});

test('a GIF trailer may have bounded NUL padding and preserves the exact original bytes',async()=>{
  const gif=Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64');
  for (const [padding,ok] of [[Buffer.alloc(1),true],[Buffer.alloc(16),true],[Buffer.alloc(17),false],[Buffer.from([1]),false]]) {
    const bytes=Buffer.concat([gif,padding]);
    const pack=await emailPackage(message('Signature<img src="cid:i">',part('image/gif','signature.gif',bytes.toString('base64'),'i')),dir);
    assert.equal(pack.canTrash,ok);
    if(ok)assert.deepEqual(Buffer.from(pack.assets[0].data),bytes);
    else assert.equal(pack.assets.length,0);
  }
});

test('attachments get unique direct-child paths, safe display names and local previews', async () => {
  const source=message('Files',part('image/png','chart.png',png),part('image/png','chart.png',png),
    part('application/pdf','summary.pdf',encoded('%PDF-1.7\n%%EOF\n')),part('text/plain','notes[old].txt',encoded('A note')));
  const {markdown,assets,canTrash} = await emailPackage(source,dir);
  assert.equal(canTrash,true);
  assert.equal(assets.length,4);
  assert.equal(new Set(assets.map(a=>a.path)).size,4);
  for (const [i,file] of assets.entries()) {
    assert.equal(file.path.slice(0,file.path.lastIndexOf('/')),dir);
    assert(markdown.includes((i<3?'!':'')+'[['+file.path+']]'));
  }
  assert(markdown.includes('notes&#91;old&#93;.txt'));
  assert.deepEqual(assets.map(a=>a.path),(await emailPackage(source,dir)).assets.map(a=>a.path));
});

test('blocked content and ambiguous references never permit source cleanup', async () => {
  const blocked = [part('text/html','page.html',encoded('<h1>Hi</h1>')),part('application/octet-stream','s.exe',encoded('MZ')),
    part('image/png','empty.png',''),part('image/png','../secret.png',png),part('image/png','.hidden.png',png),
    part('image/png','fake.png',encoded('not an image')),part('image/svg+xml','logo.svg',encoded('<svg/>')),
    part('application/pdf','broken.pdf',encoded('%PDF-1.7')),part('message/rfc822','other.eml',encoded('Subject: Other\n\nOther body'))];
  for (const file of blocked) {
    const pack=await emailPackage(message('Keep me',file),dir);
    assert.equal(pack.canTrash,false);
    assert.equal(pack.assets.length,0);
  }
  const missing=await emailPackage(message('<p>Text<img src="cid:gone"></p>'),dir);
  assert.equal(missing.canTrash,false);
  const repeated=await emailPackage(message('Text<img src="cid:a">',part('image/png','a.png',png,'a'),part('image/png','b.png',png,'a')),dir);
  assert.equal(repeated.canTrash,false);
  assert.equal(repeated.assets.length,2);
  await assert.rejects(emailPackage(message('Example'), 'Mail/../vault'));
});

test('a CID-only HTML alternative keeps both the actual plain text and the embedded logo',async()=>{
  const mail=raw('Subject: Example\nContent-Type: multipart/related; boundary=rel\n\n' +
    '--rel\nContent-Type: multipart/alternative; boundary=alt\n\n--alt\nContent-Type: text/plain\n\nActual body\n' +
    '--alt\nContent-Type: text/html\n\n<img src="cid:logo">\n--alt--\n' +
    '--rel\n'+part('image/png','logo.png',png,'logo')+'\n--rel--');
  const result=await emailPackage(mail,dir);
  assert.match(result.markdown,/Actual body/);
  assert(result.markdown.includes('![['+result.assets[0].path+']]'));
  assert.equal(result.canTrash,false);
});

test('unrepresentable wikilink folders still preserve text and prevent cleanup of omitted attachments',async()=>{
  const path='Inbox/2026 [Work]/Email files/id';
  const plain=await emailPackage(raw('Subject: Example\n\nReceived'),path);
  assert.match(plain.markdown,/Received/);
  const mixed=await emailPackage(message('Keep text',part('image/png','logo.png',png)),path);
  assert.match(mixed.markdown,/Keep text/);
  assert.equal(mixed.skipped,1);
  assert.equal(mixed.canTrash,false);
});

test('empty bodies, encoding damage and protected mail are ineligible for cleanup',async()=>{
  for (const text of ['Subject: Empty\n\n','Subject: Damaged\nContent-Transfer-Encoding: base64\n\nQm9keQ==!',
    'Subject: Protected\n\n-----BEGIN PGP MESSAGE-----\nbody','Subject: Test\nContent-Type: text/plain; charset=utf-8\n\nbad\ufffd']) {
    const pack=await emailPackage(raw(text),dir);
    assert.equal(pack.canTrash,false);
  }
  assert.equal((await emailPackage(raw('Subject: OK\n\nComplete'),dir)).canTrash,true);
});
