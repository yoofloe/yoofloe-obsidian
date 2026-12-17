import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { Duplex } from 'node:stream';
import { createInflateRaw } from 'node:zlib';
import { build } from 'esbuild';
import { CFB, read, utils, write } from 'xlsx';

const built = await build({ stdin: {
  contents: 'export * from "./src/excel-large"; export * from "./src/excel-guard";',
  resolveDir: fileURLToPath(new URL('../', import.meta.url)),
}, bundle: true, format: 'cjs', write: false, platform: 'browser' });
// Some Node 20 builds predate deflate-raw in their Web Streams implementation.
const stream = (() => {
  try { new DecompressionStream('deflate-raw'); return DecompressionStream; }
  catch {
    return class {
      constructor(method) {
        assert.equal(method,'deflate-raw');
        return Duplex.toWeb(createInflateRaw());
      }
    };
  }
})();
function setup(DecompressionStream) {
  const box = { module: { exports: {} }, TextDecoder, TextEncoder, Uint8Array, ArrayBuffer, DataView, DecompressionStream, ReadableStream };
  vm.runInNewContext(built.outputFiles[0].text, box);
  return box.module.exports;
}
const {workbookWindows, checkWorkbook} = setup(stream);
async function prepareLargeWorkbook(bytes,windows=workbookWindows) {
  const parts=[];
  for await (const piece of windows(bytes)) parts.push(piece);
  assert.equal(parts.length,1);
  return parts[0];
}
const MiB=1024*1024;
const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main';

function sample(compression, changes={}, type='xlsx') {
  const book=utils.book_new();
  const ws=utils.aoa_to_sheet([['Visible','PRIVATE_COLUMN',10],['PRIVATE_ROW','Value',1],['Łódź','Value',25]]);
  ws['!rows']=[{},{hidden:true},{}];
  ws['!cols']=[{wch:12},{wch:12,hidden:true},{wch:12}];
  ws.C3.z='00000';ws.C3.f='NEVER_EVALUATE(1234)';
  ws.A3.l={Target:'https://remote.invalid/path'};
  utils.book_append_sheet(book,utils.aoa_to_sheet([['PRIVATE_DATA']]),'HiddenTab');
  utils.book_set_sheet_visibility(book,0,2);
  utils.book_append_sheet(book,ws,'배송');
  const bytes=write(book,{type:'buffer',compression:false,bookType:type,bookSST:true});
  const z=CFB.read(bytes,{type:'buffer'});
  for(const [path,update] of Object.entries(changes)) {
    const item=CFB.find(z,'/'+path);
    const data=Buffer.from(update(Buffer.from(item.content).toString()));
    item.content=data; item.size=data.length;
  }
  return new Uint8Array(CFB.write(z,{fileType:'zip',type:'array',compression})).buffer;
}

test('reduced XLSX and XLSM keep formatted visible data and real coordinates without hidden cells or executable content',async()=>{
  for(const type of ['xlsx','xlsm'])for(const compressed of [false,true]){
    const bytes=sample(compressed,{},type), before=bytes.slice(0);
    const data=await prepareLargeWorkbook(bytes);
    assert.deepEqual(bytes,before);
    checkWorkbook(data,'xlsx');
    const book=read(new Uint8Array(data),{type:'array',cellStyles:true});
    assert.deepEqual(book.SheetNames,['배송']);
    const sheet=book.Sheets['배송'];
    assert.equal(sheet.A1.v,'Visible');assert.equal(sheet.A3.v,'Łódź');
    assert.equal(sheet.C3.w,'00025');
    assert(!sheet.B1&&!sheet.A2&&!sheet.C2&&!sheet.C3.f&&!sheet.A3.l);
    assert.doesNotMatch(Buffer.from(data).toString(),/HiddenTab|PRIVATE|NEVER_EVALUATE|remote\.invalid/);
  }
});

const key='xl/worksheets/sheet2.xml';
test('35,000 × 6 narrow-sheet preview bounds XML for both large declarations and large source files',async()=>{
  const rows=Array.from({length:35000},(_,i)=>'<row r="'+(i+1)+'">'+Array.from('ABCDEF',(letter,j)=>
    '<c r="'+letter+(i+1)+'" t="inlineStr"><is><t>Item '+j+'</t></is></c>').join('')+'</row>').join('');
  const large='<worksheet xmlns="'+ns+'"><sheetData>'+rows+'</sheetData></worksheet>';
  assert(Buffer.byteLength(large)>8*MiB);
  for(const compressed of [true,false]){
    const data=sample(compressed,{[key]:()=>large});
    assert.equal(data.byteLength>8*MiB,!compressed);
    assert.throws(()=>checkWorkbook(data,'xlsx'),{code:compressed?'expanded':'size'});
    let count=0;
    for await (const preview of workbookWindows(data)) {
      assert(preview.byteLength<1024*1024);
      checkWorkbook(preview,'xlsx');
      const book=read(new Uint8Array(preview),{type:'array'}), sheet=book.Sheets['배송'];
      assert.equal(sheet['A'+(count+1)].v,'Item 0');
      count+=Object.keys(sheet).filter(k=>/^A\d+$/.test(k)).length;
      assert.equal(sheet['F'+count].v,'Item 5');
    }
    assert.equal(count,35000);
  }
});

test('sparse rows remain in place and ambiguous visibility or relationship metadata cannot remap cells',async()=>{
  const sparse='<worksheet xmlns="'+ns+'"><sheetData><row r="384"><c r="A384"><v>7</v></c></row></sheetData></worksheet>';
  const reduced=await prepareLargeWorkbook(sample(false,{[key]:()=>sparse}));
  assert.equal(read(new Uint8Array(reduced),{type:'array'}).Sheets['배송'].A384.v,7);
  for(const change of [
    {[key]:()=>sparse.replace('A384','A385')},
    {[key]:()=>sparse.replace('r="384"','r="384" hidden="unexpected"')},
    {'xl/workbook.xml':s=>s.replace('veryHidden','unknown')},
    {'xl/_rels/workbook.xml.rels':s=>s.replace('worksheets/sheet2.xml','worksheets/sheet1.xml')},
    {'xl/_rels/workbook.xml.rels':s=>s.replace('worksheets/sheet2.xml','https://remote.invalid/sheet.xml')},
    {'xl/sharedStrings.xml':s=>s.slice(0,s.indexOf('<si>'))+'</sst>'},
    {'xl/worksheets/sheet2.xml':()=>'<worksheet><sheetData>'+('X'.repeat(2*MiB))+'</sheetData></worksheet>'}
  ]) await assert.rejects(prepareLargeWorkbook(sample(true,change)));
});

function adjust(input,patch) {
  const data=Buffer.from(input.slice(0)), end=data.length-22;
  for(let p=data.readUInt32LE(end+16);p<end;){
    const len=data.readUInt16LE(p+28), start=data.readUInt32LE(p+42);
    if(data.toString('utf8',p+46,p+46+len)===key){
      patch(data,p,start);return data.buffer;
    }
    p+=46+len+data.readUInt16LE(p+30)+data.readUInt16LE(p+32);
  }
  assert.fail('Expected a worksheet');
}

test('streamed length, CRC, protected files, unsupported runtimes and hard limits are checked',async()=>{
  const bytes=sample(true);
  for(const field of ['crc','short expansion','long expansion','too large','encrypted']){
    const bad=adjust(bytes,(b,p,s)=>{
      if(field==='encrypted') {
        b.writeUInt16LE(1,p+8);b.writeUInt16LE(1,s+6);return;
      }
      if(field==='crc'){
        b.writeUInt32LE(42,p+16);b.writeUInt32LE(42,s+14);return;
      }
      const n=field==='too large'?49*MiB:b.readUInt32LE(p+24)+(field==='short expansion'?-1:1);
      b.writeUInt32LE(n,p+24);b.writeUInt32LE(n,s+22);
    });
    await assert.rejects(prepareLargeWorkbook(bad),{code:field==='too large'?'expanded':field==='encrypted'?'protected':'invalid'});
  }
  await assert.rejects(prepareLargeWorkbook(bytes,setup(undefined).workbookWindows),{code:'runtime'});
  await assert.rejects(prepareLargeWorkbook(new ArrayBuffer(20*MiB+1)),{code:'size'});
});
