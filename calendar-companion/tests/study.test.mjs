import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {
  studySource, studyInstruction, parseStudy, studyMarkdown, StudyRound,
  parseConcepts, canvasDocument, validateCanvas,
} from '../dist/study.js';

const item = { question: 'Meaning of świat?', answer: 'World', explanation: 'Świat means world.' };
const quiz = { ...item, choices: ['Light', 'World', 'Friend'] };
const deck = (...items) => JSON.stringify({ items });
const map = {
  topic: 'Polish study',
  branches: [
    { concept: 'Nouns', relation: 'includes', details: ['świat', 'dom'] },
    { concept: 'Verbs', relation: 'includes', details: ['robić'] },
  ],
};

test('learning only accepts bounded text without credentials and gives the model a fixed shape', () => {
  assert.equal(studySource('A'.repeat(48000)).length, 48000);
  for (const raw of [' ', 'A'.repeat(48001), 'sk-' + 'A'.repeat(25)]) assert.throws(() => studySource(raw));
  for (const mode of ['cards', 'quiz', 'canvas', 'glossary']) {
    assert.match(studyInstruction(mode, 5), /up to 5/);
    assert.match(studyInstruction(mode, 5), /only the supplied material/);
  }
});

test('one question cannot be scored twice and only missed questions return', () => {
  const items = parseStudy(deck(item, { ...item, question:'What is world in English?' }), 'cards', 2);
  const round = new StudyRound(items);
  round.grade(true); round.advance();
  assert.equal(round.index, 0);
  round.reveal();round.grade(false);round.grade(true);
  assert.equal(round.correct, false);
  assert.equal(round.totalMissed, 1);
  round.advance();round.advance();
  assert.equal(round.index, 1);
  assert.equal(round.shown, false);
  round.reveal();round.grade(true);round.advance();
  assert.equal(round.active, undefined);
  const retry = round.retry();
  assert.equal(retry.items.length,1);
  assert.equal(retry.active.question,item.question);
  retry.reveal();retry.grade(true);retry.advance();
  assert.equal(retry.totalMissed,0);
  assert.equal(round.totalMissed,1);
});

test('quiz and glossary output must be valid, distinct and scoped to the chosen count', () => {
  assert.deepEqual(parseStudy(deck(quiz), 'quiz', 1), [quiz]);
  const glossary=JSON.stringify({items:[{term:'dom',definition:'house',example:'To jest dom.'}]});
  const terms=parseStudy('\x60\x60\x60json\n'+glossary+'\n\x60\x60\x60','glossary',1);
  assert.equal(terms[0].answer,'house');
  assert.match(studyMarkdown(terms,'glossary'),/To jest dom/);
  for(const raw of ['x',deck(),deck(item),deck({...quiz,answer:'Another'}),
    deck({...quiz,choices:['World','World','Light']}),deck(quiz,quiz),deck({...quiz,extra:'file'}),
    deck({...quiz,question:'New\n## Heading'}),deck({...quiz,explanation:'sk-'+'x'.repeat(32)})])
    assert.throws(()=>parseStudy(raw,'quiz',3));
  assert.throws(()=>parseStudy(deck(quiz,{...quiz,question:'Another?'}),'quiz',1));
  assert.throws(()=>parseStudy(' '.repeat(65000)+deck(item),'cards',5));
});

test('study exports include the answer and explanation but keep model Markdown inert', () => {
  const md=studyMarkdown(parseStudy(deck({...quiz,question:'![[Private]] <img> [open](obsidian://launch)'}),'quiz',1),'quiz');
  assert(!md.includes('![[') && !md.includes('<img>') && !md.includes('](obsidian:'));
  assert.match(md,/\[!answer\]- Answer/);
  assert(md.includes('Świat means world.'));
  assert(md.includes('2. World'));
});

test('Canvas has deterministic local IDs, text-only nodes, no overlapping cards and a connected tree', () => {
  const result = parseConcepts(JSON.stringify(map), 3);
  assert.deepEqual(result, map);
  const raw = canvasDocument(result);
  assert.equal(raw, canvasDocument(result));
  validateCanvas(raw);
  const { nodes, edges } = JSON.parse(raw);
  assert.equal(nodes.length, 6);
  assert.equal(edges.length, 5);
  assert.equal(edges.filter(edge=>edge.label==='includes').length,2);
  assert(nodes.every(node=>node.type==='text'));
  const all = new Set(nodes.map(node=>node.id));
  for (const edge of edges)assert(all.has(edge.fromNode)&&all.has(edge.toNode));
  const large = {topic:'Topic',branches:Array.from({length:6},(_,i)=>({concept:'Term '+i,relation:'has',details:['A','B','C']}))};
  const full = canvasDocument(parseConcepts(JSON.stringify(large),6));
  validateCanvas(full);
  assert.equal(JSON.parse(full).nodes.length,25);
  assert.throws(()=>parseConcepts(JSON.stringify(large),5));
});

test('Canvas rejects active content, malformed shapes, unsafe IDs, extra fields and non-text cards', () => {
  assert.throws(()=>parseConcepts(JSON.stringify({...map, path:'Private.canvas'}),2));
  for(const text of ['<iframe>','![[attachment.png]]','[link](https://a.org)','obsidian://open','example.org',
    'mailto:john@example.org','\x60=somePlugin()\x60','A'.repeat(81),'sk-'+'x'.repeat(32),'x\n# Heading'])
    assert.throws(()=>parseConcepts(JSON.stringify({...map,topic:text}),2));
  for(const mutate of [
    doc=>doc.nodes[0].type='file', doc=>doc.nodes[0].file='A.md', doc=>doc.nodes[0].text='![[file]]',
    doc=>doc.nodes[0].text='sk-'+'A'.repeat(25),doc=>doc.edges[0].label='https://invalid.com',
    doc=>doc.edges[0].toNode='unknown',doc=>doc.edges[1].toNode=doc.edges[0].toNode,
    doc=>doc.edges[0].id=doc.nodes[0].id,doc=>doc.edges[0].fromNode=doc.edges[0].toNode,
    doc=>doc.nodes[2].y=doc.nodes[3].y,doc=>doc.nodes[1].width=-1,doc=>doc.edges.pop(),
    doc=>doc.nodes[1].x=0,doc=>doc.edges[0]=null,
  ]) {
    const doc=JSON.parse(canvasDocument(map));mutate(doc);
    assert.throws(()=>validateCanvas(JSON.stringify(doc)));
  }
});

test('written quizzes ask for a sample answer without model grading or stored responses',()=>{
  const prompt=studyInstruction('quiz',3,true);
  assert.match(prompt,/self-assessment/);
  assert(!prompt.includes('choices'));
  const questions=parseStudy(deck(item),'cards',3);
  assert.equal(questions[0].choices.length,0);
  assert.match(studyMarkdown(questions,'quiz'),/# Quiz/);
});

test('every study mode rechecks selected text on Generate and rejects stale input before sending',async()=>{
  const { build }=createRequire(new URL('../../package.json',import.meta.url))('esbuild');
  const bundle=await build({entryPoints:[fileURLToPath(new URL('../src/study-view.ts',import.meta.url))],
    write:false,bundle:true,format:'cjs',platform:'browser',target:'es2022'});
  const context={module:{exports:{}},Error};
  vm.runInNewContext(bundle.outputFiles[0].text,context);
  for(const mode of ['cards','quiz','canvas','glossary']){
    let generate,reads=0,asks=0,status='';
    const panel={contains:()=>true,createDiv:()=>panel,querySelectorAll:()=>[],
      createEl:()=>({createEl:()=>({}),addEventListener:(_,run)=>{generate=run;}})};
    const ctx={source:{path:'Learning.md'},selection:'Selected text',current:()=>true,status:text=>{status=text;},
      read:async path=>{
        assert.equal(path,'Learning.md');
        if(++reads===1)throw Error('Stale reference');
        return reads===2?'Changed selection':'Selected text';
      },
      ask:async (_,source)=>{asks++;assert.equal(source,'Selected text');throw Error('Cancel after preview');}};
    context.module.exports.renderStudy(panel,ctx,mode);
    assert.equal(reads,0);
    for(const [index,reason] of [/Stale reference/,/selection changed/,/Cancel after preview/].entries()){
      generate();await new Promise(resolve=>setImmediate(resolve));
      assert.match(status,reason);
      assert.equal(reads,index+1);
      assert.equal(asks,index===2?1:0);
    }
  }
});
