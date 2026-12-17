import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { utils, write } from 'xlsx';

const bundle = await build({ absWorkingDir:fileURLToPath(new URL('../',import.meta.url)),
  entryPoints:['src/eml-media.ts'],bundle:true,format:'esm',platform:'browser',write:false });
const { EmailMedia, isExcelPart } = await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const dir='Mail/Email files/Order';
function image(filename='image001.png',id='brand',width=180,height=48) {
  const data=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  // Synthetic PNG header. Filtering never decodes pixels.
  data.writeUInt32BE(width,16);data.writeUInt32BE(height,20);
  return {filename,contentId:'<'+id+'>',mimeType:'image/png',content:new Uint8Array(data).buffer,disposition:'inline',related:true};
}
const footer='Regards,\nExample team\nMobile: +1 555 0100\nEmail: sender&#64;example.invalid\nWebsite &#124; LinkedIn';
const body=(media,alt='',contact=footer)=>media.embed('Please review the shipment.\n\n'+contact+'\n'+media.imageToken('cid:brand',alt));

test('signature logo exclusion is opt-in and keeps the text, original source guard and ordinary files',()=>{
  const attachment={...image('logo.png','payment'),disposition:'attachment'};
  const media=new EmailMedia([image(),attachment],dir);
  const input=body(media,'Company logo');
  assert(input.includes('001-image001.png'));
  assert.equal(media.saved.length,2);
  assert.equal(media.omittedLogos,0);
  assert.equal(media.incomplete,false);
  const result=media.applyLogoFilter(input);
  assert.equal(result,'Please review the shipment.\n\n'+footer);
  assert.equal(media.omittedLogos,1);
  assert.equal(media.incomplete,true);
  assert.equal(media.saved.length,1);
  assert.equal(media.saved[0].path,dir+'/002-logo.png');
  assert.equal(media.applyLogoFilter(result),result);
  const lines=[];media.append(lines,t=>t);
  assert(lines.join('\n').includes('002-logo.png'));
  assert(!lines.join('\n').includes('001-image001.png'));
});

test('generic inline images require size, contact and website evidence, never the filename alone',()=>{
  for(const [file,contact,alt=''] of [
    [image(),'Regards,\nOrder reference'],
    [image(),footer.split('\nWebsite')[0]],
    [image('barcode.png'),footer],
    [image('image001.png','brand',300,80),footer],
    [image('image001.png','brand',32,32),footer],
    [image(),footer,'Shipment barcode'],
    [image('image001.png','brand',164,164),footer],
    [image('logo.png','brand',902,820),footer],
    [{...image('logo.png'),disposition:'attachment'},footer],
    [image('logo.png'),'Shipping documents'],
  ]){
    const media=new EmailMedia([file],dir),input=body(media,alt,contact);
    assert.equal(media.applyLogoFilter(input),input);
    assert.equal(media.saved.length,1);
    assert.equal(media.omittedLogos,0);
  }
});

test('an image referenced by an order and a signature or quoted message remains intact',()=>{
  for(const separator of ['\n\n','\n\n## Earlier message 1\n\n']){
    const media=new EmailMedia([image('logo.png')],dir);
    const before=media.embed('Order label '+media.imageToken('cid:brand'))+separator+body(media);
    assert.equal(media.applyLogoFilter(before),before);
    assert.equal(media.saved.length,1);
  }
});

test('small social icons and alt-labelled inline logos stay local to their own signature',()=>{
  const media=new EmailMedia([image('social.png','brand',64,64),image('image002.png','icon',16,16)],dir);
  const message=body(media,'Company logo')+'\n'+media.embed(media.imageToken('cid:icon'))+' LinkedIn\n\n## Earlier message 1\n\nOrder number 789';
  const after=media.applyLogoFilter(message);
  assert.equal(media.omittedLogos,2);assert.equal(media.saved.length,0);
  assert(after.includes('LinkedIn'));assert(after.endsWith('Order number 789'));
  assert(!after.includes('![['));
});

test('legacy Excel MIME and modern Excel suffix require the matching workbook container',()=>{
  const book=utils.book_new();
  utils.book_append_sheet(book,utils.aoa_to_sheet([['Quantity'],[9]]),'Orders');
  const content=write(book,{bookType:'xlsx',type:'array'});
  for(const mimeType of ['APPLICATION/VND.MS-EXCEL','application/x-msexcel','application/x-excel','application/msexcel','application/octet-stream']){
    const part={filename:'Report.XLSX',mimeType,content,disposition:'attachment'};
    assert(isExcelPart(part));
    const media=new EmailMedia([part],dir);
    assert.equal(media.saved.length,1);
    assert.equal(media.saved[0].path,dir+'/001-Report.xlsx');
    assert.deepEqual(new Uint8Array(media.saved[0].data),new Uint8Array(content));
    for(const override of [{filename:'Report.xlsb'},{filename:'Report.exe'},{mimeType:'image/png'},
      {filename:'Report.xls'},{content:new TextEncoder().encode('not a workbook').buffer}]){
      assert.equal(new EmailMedia([{...part,...override}],dir).saved.length,0);
    }
  }
});
