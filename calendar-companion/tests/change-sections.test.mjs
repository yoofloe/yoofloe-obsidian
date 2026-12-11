import test from 'node:test';
import assert from 'node:assert/strict';
import {changeSections,reviewPreview} from '../dist/change-sections.js';
import {ReadCycle,resumeAction} from '../dist/task-progress.js';

test('distant edits keep line numbers and two lines of context on a 100k document',()=>{
  const lines=Array.from({length:5000},(_,i)=>'Example sample context '+i);
  const next=[...lines];next[0]='A';next[2010]='B';next[4999]='C';
  const parts=changeSections(lines.join('\r\n'),next.join('\r\n'));
  assert.deepEqual(parts.map(p=>p.title),['Edit line 1','Edit line 2011','Edit line 5000']);
  assert.equal(parts[1].before.split('\n').length,5);
  assert(parts[2].after.endsWith('C'));
  assert.deepEqual(changeSections('x','x'),[]);
});
test('insertions, deletions, repeated lines and large changes keep complete before/after content available',()=>{
  const a=Array.from({length:25},(_,i)=>String(i)),b=[...a];
  b.splice(17,2);b.splice(2,0,'added');
  const parts=changeSections(a.join('\n'),b.join('\n'));
  assert.equal(parts.length,2);
  assert.equal(parts[0].title,'Add at line 3');assert.equal(parts[1].title,'Remove lines 18–19');
  assert.equal(changeSections('a\nb\na','a\na')[0].title,'Remove line 2');
  const long='Y'.repeat(1000001);
  assert.equal(changeSections('x',long)[0].after,long);
});
test('progress guard resets on edit, changed version, steering and same-round batches',()=>{
  for(const kind of ['edit','version','steer','batch']){
    const cycle=new ReadCycle();
    for(let i=0;i<6;i++)assert.equal(cycle.record(i===3&&kind==='edit'?'apply_changes':'read_notes',
      (i===3&&kind==='version'?'v2':'v1')+i%2, kind==='batch'?1:i,kind==='steer'&&i===3),false);
  }
  assert.equal(resumeAction({pausedForCompaction:true},false).label,'Send new request');
  assert.equal(resumeAction({pausedForCompaction:true},true).label,'Retry compaction');
  assert.equal(resumeAction({pausedForServer:true},false).label,'Send new request');
});

test('a long unchanged paragraph cannot push the pending edit beyond the initial preview',()=>{
  const prefix='P'.repeat(13000)+'\n';
  const [section]=changeSections(prefix+'old',prefix+'revised');
  assert(reviewPreview(section.before,section.after).endsWith('old'));
  assert(reviewPreview(section.after,section.before).endsWith('revised'));
  assert(reviewPreview('x'.repeat(30000)).length<=12004);
});
