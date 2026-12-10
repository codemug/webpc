// Unit tests for the WordCraft pack: agent/apps/wordcraft/tools.js and skills.md, against a fake
// WordCraft that keeps paragraphs, a caret and a selection, and answers the commands the pack uses
// the way v0.21.0 did in the lead's live probes (see the header of tools.js).
// Run: node --test tests/agent-pack-wordcraft.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { pack, tools, findParagraph } from '../agent/apps/wordcraft/tools.js';
import { ToolError, specErrors, checkArgs } from '../src/apps/ai-agent/runtime/args.mjs';
import { parseSkills, checkSkills } from '../src/apps/ai-agent/runtime/skills.mjs';

const SKILLS_MD = readFileSync(new URL('../agent/apps/wordcraft/skills.md', import.meta.url), 'utf8');
const JOURNEYS = parse(readFileSync(new URL('../tests/agent-eval/journeys/wordcraft.yaml', import.meta.url), 'utf8')).journeys;
const byName = name => tools.find(tool => tool.name === name);

/** A fake WordCraft: paragraphs [{ text, style }], or null while no document is open. */
function fakeWordcraft({ paragraphs = [''], open = true } = {}) {
  const state = {
    doc: open ? paragraphs.map(text => ({ text, style: 'Normal' })) : null,
    caret: { i: 0, off: 0 }, selection: null, backstage: !open, calls: [], title: '', bold: [],
  };
  const noDoc = () => { const e = new Error('no document is open; create one (file.new) or open one (file.open) first'); e.code = 'app_error'; throw e; };
  const need = () => { if (!state.doc) noDoc(); return state.doc; };
  const caretEnd = () => { const doc = need(); state.caret = { i: doc.length - 1, off: doc.at(-1).text.length }; };
  const insertAt = (text, paragraphsMode) => {
    const doc = need(); const p = doc[state.caret.i];
    const parts = paragraphsMode ? text.split('\n') : [text];
    const before = p.text.slice(0, state.caret.off), after = p.text.slice(state.caret.off);
    p.text = before + parts[0];
    for (let k = 1; k < parts.length; k++) doc.splice(state.caret.i + k, 0, { text: parts[k], style: 'Normal' });
    state.caret = { i: state.caret.i + parts.length - 1, off: doc[state.caret.i + parts.length - 1].text.length };
    doc[state.caret.i].text += after;
  };
  const execute = async (command, params = {}) => {
    state.calls.push([command, params]);
    const doc = command === 'file.new' ? null : need();
    switch (command) {
      case 'file.new': state.doc = [{ text: '', style: 'Normal' }]; state.caret = { i: 0, off: 0 }; return {};
      case 'file.properties': state.title = params.title; return {};
      case 'caret.set': state.caret = { i: params.pos.path[0], off: params.pos.off }; state.selection = null; return {};
      case 'text.insert':
        if (state.selection) { const { anchor } = state.selection; state.selection = null; return insertAt(params.text, false); }
        insertAt(params.text, Boolean(params.paragraphs)); return {};
      case 'text.newParagraph': { const p = doc[state.caret.i]; const rest = p.text.slice(state.caret.off); p.text = p.text.slice(0, state.caret.off); doc.splice(state.caret.i + 1, 0, { text: rest, style: 'Normal' }); state.caret = { i: state.caret.i + 1, off: 0 }; return {}; }
      case 'para.style': doc[state.caret.i].style = params.style.replace(' ', ''); return {};
      case 'edit.replaceAll': { let n = 0; for (const p of doc) p.text = p.text.split(params.text).join((n += p.text.split(params.text).length - 1, params.with)); return { replaced: n }; }
      case 'select.text': {
        const i = doc.findIndex(p => p.text.includes(params.text));
        if (i < 0) throw Object.assign(new Error('not found'), { code: 'app_error' });
        const off = doc[i].text.indexOf(params.text);
        doc[i].text = doc[i].text.slice(0, off) + doc[i].text.slice(off + params.text.length);
        state.caret = { i, off }; state.selection = { anchor: { i, off } }; return {};
      }
      case 'document.selection': return { text: state.selection ? 'x' : '' };
      case 'select.paragraph': state.selection = { para: state.caret.i }; return {};
      case 'format.bold': state.bold.push(state.selection?.para ?? state.caret.i); return {};
      case 'select.range': state.selection = { from: params.anchor, to: params.focus }; return {};
      case 'select.all': state.selection = { all: true }; return {};
      case 'para.bullets': case 'para.numbering': {
        const { from, to } = state.selection;
        for (let i = from.path[0]; i <= to.path[0]; i++) doc[i].style = 'ListParagraph';
        return {};
      }
      case 'text.delete': {
        const sel = state.selection; state.selection = null;
        if (sel.all) { state.doc = [{ text: '', style: 'Normal' }]; return {}; }
        const a = sel.from, b = sel.to;
        const head = doc[a.path[0]].text.slice(0, a.off), tail = doc[b.path[0]].text.slice(b.off);
        const keepStyle = doc[a.path[0]].style;
        doc.splice(a.path[0], b.path[0] - a.path[0] + 1, { text: head + tail, style: a.off === 0 && b.off === 0 ? doc[b.path[0]].style : keepStyle });
        return {};
      }
      case 'para.moveUp': case 'para.moveDown': {
        const { from, to } = state.selection; const f = from.path[0], t = to.path[0];
        const block = doc.splice(f, t - f + 1);
        const at = command === 'para.moveUp' ? f - 1 : f + 1;
        doc.splice(at, 0, ...block);
        state.selection = { from: { ...from, path: [at] }, to: { ...to, path: [at + t - f] } };
        return {};
      }
      default: throw new Error(`fake WordCraft has no ${command}`);
    }
  };
  const craft = {
    id: 'wordcraft',
    execute,
    request: async (name, params) => {
      state.calls.push([name, params]);
      if (name === 'ui.inspect') return { ui: { backstage: state.backstage } };
      if (name === 'ui.key' && params.key === 'Escape') { state.backstage = false; return null; }
      return null;
    },
    commands: async () => [],
    inspect: async () => ({ blocks: need().map((p, index) => ({ index, style: p.style, text: p.text, len: p.text.length })) }),
    screenshot: async () => ({}),
  };
  const ctx = { craft: async () => craft, host: { appWindow: async () => ({}) } };
  const run = (name, args) => byName(name).run(args, ctx);
  const texts = () => state.doc.map(p => p.text);
  return { state, run, texts, calls: () => state.calls.map(c => c[0]) };
}

test('the pack declares its id and title, and every tool spec is well formed', () => {
  assert.deepEqual(pack, { id: 'wordcraft', title: 'WordCraft' });
  assert.equal(tools.length, 12);
  for (const tool of tools) {
    assert.match(tool.name, /^wordcraft\.[a-z_]+$/);
    assert.ok(tool.purpose.length > 0 && tool.purpose.length <= 80, `${tool.name} purpose is ${tool.purpose.length} chars`);
    assert.ok(tool.when.startsWith('Use when') && tool.when.length <= 120, `${tool.name} when`);
    assert.ok(['read', 'change', 'destructive', 'external'].includes(tool.effect));
    assert.deepEqual(specErrors(tool.params), [], `${tool.name} params`);
    assert.ok(tool.examples.length >= 1);
    for (const [n, example] of tool.examples.entries()) assert.ok(checkArgs(tool, example.args, { choices: () => [] }).ok, `${tool.name} example ${n}`);
  }
});

test('the skills parse without errors, one per tool, and every step is a valid call', () => {
  const { skills, errors } = parseSkills(SKILLS_MD, 'wordcraft');
  assert.deepEqual(errors, []);
  assert.equal(skills.length, 12);
  for (const skill of skills) assert.ok(skill.keywords.length >= 5 && skill.steps.length >= 1 && skill.check, `skill ${skill.slug}`);
  const openApp = { name: 'desktop.open_app', params: { app: { type: 'enum', values: ['wordcraft'], required: true, description: 'The app' } } };
  const find = name => (name === 'desktop.open_app' ? openApp : byName(name));
  assert.deepEqual(checkSkills(skills, find, { checkArgs: (tool, args) => checkArgs(tool, args, { choices: () => [] }) }), []);
});

test('no tool or skill example shares a value with a WordCraft journey prompt (so scores measure skill, not copying)', () => {
  const prompts = JOURNEYS.map(j => String(j.prompt).toLowerCase());
  const values = tools.flatMap(t => t.examples.flatMap(e => Object.values(e.args))).filter(v => typeof v === 'string' && v.length > 3);
  for (const value of values) for (const prompt of prompts) assert.ok(!prompt.includes(value.toLowerCase()), `example value "${value}" appears in a journey prompt`);
});

test('get_text lists every paragraph with its index and style', async () => {
  const wc = fakeWordcraft({ paragraphs: ['Alpha', 'Beta'] });
  assert.deepEqual(await wc.run('wordcraft.get_text', {}), { paragraphs: [{ index: 0, style: 'Normal', text: 'Alpha' }, { index: 1, style: 'Normal', text: 'Beta' }] });
});

test('insert_text types into an empty document, then adds paragraphs at the end or after a number', async () => {
  const wc = fakeWordcraft();
  assert.deepEqual(await wc.run('wordcraft.insert_text', { text: 'One' }), { index: 0, text: 'One' });
  assert.deepEqual(await wc.run('wordcraft.insert_text', { text: 'Three' }), { index: 1, text: 'Three' });
  assert.deepEqual(await wc.run('wordcraft.insert_text', { text: 'Two', after: 0 }), { index: 1, text: 'Two' });
  assert.deepEqual(wc.texts(), ['One', 'Two', 'Three']);
});

test('insert_text types each line as a paragraph, a literal backslash-n too', async () => {
  const wc = fakeWordcraft();
  await wc.run('wordcraft.insert_text', { text: 'Top\\nBottom' });
  assert.deepEqual(wc.texts(), ['Top', 'Bottom']);
});

test('insert_text opens a blank document when WordCraft shows its Home screen with none open', async () => {
  const wc = fakeWordcraft({ open: false });
  await wc.run('wordcraft.insert_text', { text: 'Fresh start' });
  assert.deepEqual(wc.texts(), ['Fresh start']);
  assert.ok(wc.calls().includes('file.new') && wc.calls().includes('ui.key'), 'a blank document, with the Home screen closed');
  assert.equal(wc.state.backstage, false);
});

test('the other tools teach the new-document call when no document is open', async () => {
  const wc = fakeWordcraft({ open: false });
  await assert.rejects(wc.run('wordcraft.get_text', {}), error => error instanceof ToolError && error.type === 'not_available' && /wordcraft\.new/.test(error.fix));
});

test('insert_after finds the paragraph by its text; an unknown text lists the paragraphs and the closest', async () => {
  const wc = fakeWordcraft({ paragraphs: ['Venue confirmed', 'Closing line'] });
  await wc.run('wordcraft.insert_after', { text: 'Printer booked', after: 'venue confirmed.' });
  assert.deepEqual(wc.texts(), ['Venue confirmed', 'Printer booked', 'Closing line']);
  await assert.rejects(wc.run('wordcraft.insert_after', { text: 'x', after: 'Venue confrmed' }), error => {
    assert.equal(error.type, 'invalid_argument');
    assert.match(error.message, /"Venue confirmed"/);
    assert.match(error.fix, /after=Venue confirmed/);
    return true;
  });
});

test('set_heading styles the paragraph just typed, or one named by its text', async () => {
  const wc = fakeWordcraft();
  await wc.run('wordcraft.insert_text', { text: 'Title line' });
  await wc.run('wordcraft.set_heading', { level: 1 });
  await wc.run('wordcraft.insert_text', { text: 'Body' });
  await wc.run('wordcraft.set_heading', { level: 2, text: 'Body' });
  assert.deepEqual(wc.state.doc.map(p => p.style), ['Heading1', 'Heading2']);
});

test('find_replace replaces every match, or only the first, and refuses a phrase that is not there', async () => {
  const wc = fakeWordcraft({ paragraphs: ['soon and soon again'] });
  assert.equal((await wc.run('wordcraft.find_replace', { find: 'soon', replace: 'later', limit: 1 })).replaced, 1);
  assert.deepEqual(wc.texts(), ['later and soon again']);
  assert.equal((await wc.run('wordcraft.find_replace', { find: 'again', replace: 'twice' })).replaced, 1);
  await assert.rejects(wc.run('wordcraft.find_replace', { find: 'missing', replace: 'x' }), error => error.type === 'invalid_argument' && /not in the document/.test(error.message));
});

test('an edit on an empty document says it is empty and points to typing the text first', async () => {
  const wc = fakeWordcraft();
  const empty = error => error.type === 'invalid_argument' && /document is empty/.test(error.message) && /wordcraft\.insert_text/.test(error.fix);
  await assert.rejects(wc.run('wordcraft.find_replace', { find: 'soon', replace: 'later' }), empty);
  await assert.rejects(wc.run('wordcraft.find_replace', { find: 'soon', replace: 'later', limit: 1 }), empty);
  await assert.rejects(wc.run('wordcraft.make_list', { kind: 'bullet', from_text: 'milk', to_text: 'eggs' }), empty);
});

test('bold_selection bolds the paragraph at the cursor when nothing is selected', async () => {
  const wc = fakeWordcraft({ paragraphs: ['A', 'B'] });
  await wc.run('wordcraft.insert_after', { text: 'C', after: 'B' });
  await wc.run('wordcraft.bold_selection', {});
  assert.deepEqual(wc.state.bold, [2]);
  assert.ok(wc.calls().includes('select.paragraph'));
});

test('new starts a blank document, closes the Home screen and sets the title', async () => {
  const wc = fakeWordcraft({ paragraphs: ['Old'] });
  wc.state.backstage = true;
  assert.deepEqual(await wc.run('wordcraft.new', { title: 'Field trip' }), { new: true, title: 'Field trip' });
  assert.deepEqual(wc.texts(), ['']);
  assert.equal(wc.state.backstage, false);
  assert.equal(wc.state.title, 'Field trip');
});

test('make_list selects the lines from one text to another and applies bullets or numbering', async () => {
  const wc = fakeWordcraft({ paragraphs: ['Head', 'one', 'two', 'three'] });
  assert.deepEqual(await wc.run('wordcraft.make_list', { kind: 'bullet', from_text: 'one', to_text: 'three' }), { kind: 'bullet', lines: 3 });
  assert.deepEqual(wc.state.doc.map(p => p.style), ['Normal', 'ListParagraph', 'ListParagraph', 'ListParagraph']);
  assert.ok(wc.calls().includes('para.bullets'));
});

test('delete_section removes a middle section, a section at the end, or the whole document', async () => {
  const mid = fakeWordcraft({ paragraphs: ['Keep A', 'Gone 1', 'Gone 2', 'Keep B'] });
  await mid.run('wordcraft.delete_section', { from_text: 'Gone 1', to_text: 'Gone 2' });
  assert.deepEqual(mid.texts(), ['Keep A', 'Keep B']);
  const end = fakeWordcraft({ paragraphs: ['Keep A', 'Gone 1', 'Gone 2'] });
  await end.run('wordcraft.delete_section', { from_text: 'Gone 1', to_text: 'Gone 2' });
  assert.deepEqual(end.texts(), ['Keep A'], 'no emptied paragraph is left behind');
  const all = fakeWordcraft({ paragraphs: ['Gone 1', 'Gone 2'] });
  await all.run('wordcraft.delete_section', { from_text: 'Gone 1', to_text: 'Gone 2' });
  assert.deepEqual(all.texts(), ['']);
});

test('move_section moves a section above another, or to the top, one paragraph step at a time', async () => {
  const wc = fakeWordcraft({ paragraphs: ['Intro', 'Plan', 'Plan detail', 'Next', 'Next detail'] });
  const out = await wc.run('wordcraft.move_section', { from_text: 'Next', to_text: 'Next detail', before_text: 'Plan' });
  assert.equal(out.moved, 2);
  assert.deepEqual(wc.texts(), ['Intro', 'Next', 'Next detail', 'Plan', 'Plan detail']);
  await wc.run('wordcraft.move_section', { from_text: 'Plan', to_text: 'Plan detail' });
  assert.deepEqual(wc.texts(), ['Plan', 'Plan detail', 'Intro', 'Next', 'Next detail']);
  assert.equal((await wc.run('wordcraft.move_section', { from_text: 'Plan', to_text: 'Plan detail' })).moved, 0, 'already at the top');
});

test('findParagraph matches exact text first, then the start of a paragraph, ignoring case and end punctuation', () => {
  const list = [{ index: 0, text: 'Ship it now.' }, { index: 1, text: 'Ship' }];
  assert.equal(findParagraph(list, 'ship', { tool: 't', args: {}, param: 'p' }).index, 1);
  assert.equal(findParagraph(list, 'Ship it now', { tool: 't', args: {}, param: 'p' }).index, 0);
});
