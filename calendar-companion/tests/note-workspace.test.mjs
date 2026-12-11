import test from 'node:test';
import assert from 'node:assert/strict';
import { noteAnswerFormat, noteTerms } from '../dist/note-workspace.js';

test('note proposal schema only names reviewed references, never filesystem paths',()=>{
  const changes = noteAnswerFormat(['N1']).schema.properties.changes.items;
  assert.deepEqual(changes.properties.target.enum,['N1','new']);
  assert.equal(changes.additionalProperties,false);
  assert(!noteTerms('Create a diagram of Study progress').includes('diagram'));
});
