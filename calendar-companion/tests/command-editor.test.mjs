import test from 'node:test';
import assert from 'node:assert/strict';
import { commandEditor } from '../dist/command-editor.js';

class Control extends EventTarget {
  children = [];
  value = '';
  disabled = false;
  constructor(tag, parent, options = {}) {
    super();
    Object.assign(this, { tag, parent, text: options.text ?? '', value: options.value ?? '' });
  }
  get isConnected() { return this.tag === 'panel' || !!this.parent?.isConnected; }
  createEl(tag, options) {
    const control = new Control(tag, this, options);
    this.children.push(control);
    return control;
  }
  createDiv(options) { return this.createEl('div', options); }
  createSpan(options) { return this.createEl('span', options); }
  setText(text) { this.text = text; }
  focus() {}
  remove() { this.parent.children = this.parent.children.filter(x => x !== this); this.parent = null; }
  empty() { for (const child of [...this.children]) child.remove(); }
  controls() { return [this, ...this.children.flatMap(child => child.controls())]; }
  click() { this.dispatchEvent(new Event('click')); }
  fill(value) { this.value = value; this.dispatchEvent(new Event(this.tag === 'select' ? 'change' : 'input')); }
}
const settle = () => new Promise(resolve => setImmediate(resolve));
const a = { name: 'First', instruction: 'Do one' };
const b = { name: 'Second', instruction: 'Do two' };
function fixture({ initial = [a, b], selected, save } = {}) {
  const panel = new Control('panel'), messages = [], writes = [];
  const work = { savedActions: structuredClone(initial), saveActions: async next => {
    writes.push(next);
    if (save) await save();
    work.savedActions = structuredClone(next);
  } };
  const ctx = { current: () => true, status: text => messages.push(text) };
  const editor = commandEditor(panel, ctx, work, selected);
  const title = panel.controls().find(x => x.tag === 'input');
  const prompt = panel.controls().find(x => x.tag === 'textarea');
  const picker = panel.controls().find(x => x.tag === 'select');
  const button = label => panel.controls().find(x => x.tag === 'button' && x.text === label);
  const result = panel.createEl('textarea', { value: 'My edited paid result' });
  return { work, writes, messages, ctx, editor, title, prompt, picker, button, result };
}

test('saving, switching and removing update only the command editor', async () => {
  const f = fixture();
  f.title.fill('Third'); f.prompt.fill('Do three'); f.button('Save command').click();
  await settle();
  assert.equal(f.picker.value, '2');
  assert.equal(f.editor.dirty(), false);
  assert.equal(f.editor.name(), 'Third');
  assert.equal(f.editor.instruction(), 'Do three');
  f.picker.fill('1');
  f.button('Remove…').click(); f.button('Remove').click(); await settle();
  assert.deepEqual(f.work.savedActions, [a, { name: 'Third', instruction: 'Do three' }]);
  assert.equal(f.picker.value, '');
  assert.equal(f.result.isConnected, true);
  assert.equal(f.result.value, 'My edited paid result');
});

test('switching or removing a dirty entry requires a fresh, explicit choice', async () => {
  const f = fixture({ selected: 0 });
  f.prompt.fill('Draft'); f.picker.fill('1');
  assert.equal(f.picker.value, '0');
  assert.equal(f.editor.instruction(), 'Draft');
  const staleSwitch = f.button('Discard and switch');
  f.button('Cancel').click(); staleSwitch.click();
  assert.equal(f.editor.instruction(), 'Draft');
  f.button('Remove…').click();
  assert.equal(f.editor.dirty(), true);
  const staleRemoval = f.button('Remove');
  f.title.fill('Draft name'); staleRemoval.click();
  assert.equal(f.editor.name(), 'Draft name');
  f.picker.fill('1'); f.button('Discard and switch').click();
  assert.equal(f.editor.instruction(), 'Do two');
  assert.equal(f.editor.dirty(), false);
  await settle();
  assert.equal(f.writes.length, 0);
});

test('repeated clicks and edits during save never dispatch a second mutation', async () => {
  let release;
  const f = fixture({ selected: 1, save: () => new Promise(resolve => { release = resolve; }) });
  f.prompt.fill('New prompt');
  const save = f.button('Save command');
  save.click(); save.click();
  assert(f.picker.disabled && f.title.disabled && f.prompt.disabled && f.button('Remove…').disabled);
  f.picker.fill('0');
  assert.equal(f.writes.length, 1);
  assert.equal(f.picker.value, '1');
  release(); await settle();
  assert.equal(f.work.savedActions[1].instruction, 'New prompt');
  assert.equal(f.editor.dirty(), false);
  assert(!f.picker.disabled);
});

test('validation and a rejected save retain both editable values', async () => {
  const f = fixture({ save: async () => { throw Error('Storage unavailable'); } });
  f.title.fill('  FIRST '); f.prompt.fill('Draft'); f.button('Save command').click();
  assert.match(f.messages.at(-1), /already in use/);
  f.title.fill('Unique'); f.prompt.fill('sk-' + 'x'.repeat(35)); f.button('Save command').click();
  assert.equal(f.writes.length, 0);
  f.prompt.fill('Keep this'); f.button('Save command').click(); await settle();
  assert.equal(f.messages.at(-1), 'Storage unavailable');
  assert.equal(f.editor.name(), 'Unique');
  assert.equal(f.editor.instruction(), 'Keep this');
  assert(f.editor.dirty() && !f.button('Save command').disabled);
  assert.deepEqual(f.work.savedActions, [a,b]);
});

test('a stale index and a closed session cannot remove another saved command', async () => {
  for (const stale of ['order', 'closed']) {
    const f = fixture({ selected: 0 });
    f.button('Remove…').click();
    if (stale === 'order') f.work.savedActions.reverse();
    else f.ctx.current = () => false;
    f.button('Remove').click(); await settle();
    assert.equal(f.writes.length, 0);
    assert.equal(f.work.savedActions.length, 2);
  }
});
