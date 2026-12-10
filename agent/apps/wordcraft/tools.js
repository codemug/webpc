// WordCraft pack: drive the WordCraft page API (window.wordcraft, craft-web-api) through ctx.craft,
// which the runtime wires as id => craftApi(await ctx.host.appWindow(id), id). The commands are
// WordCraft's own (window.wordcraft.commands(), 690 in v0.21.0); positions are
// { story: 'body', path: [paragraph index], off: character offset }, and the paragraph index is
// the block index in docInspect().blocks, which wordcraft.get_text reports. Tools that find a
// paragraph take its text, so a model never has to count. Checked live against v0.21.0 (lead
// probes): text.insert {paragraphs} types one paragraph per line, para.style {style: 'Heading 1'}
// gives style Heading1, edit.replaceAll answers {replaced: n}, select.text {occurrence} then
// text.insert replaces one match, para.moveUp moves a multi-paragraph selection, and file.save
// {path, copy: true} posts the copy's bytes to the WebPC wrapper as wordcraft:save.
import { ToolError, callLine, closest } from '../../../src/apps/ai-agent/runtime/args.mjs';
import { teachApp } from '../../shared/craft.js';
import { filesCall, openAndAwait, readOpenFile, saveBytesCopy } from '../../shared/craft-files.js';
import { releases } from '../../../scripts/pc/craft/releases.mjs';

const APP = 'wordcraft';
const NEEDS = ['host', 'app:wordcraft'];
const NO_DOC = 'WordCraft has no document open';
const NEW_FIX = callLine('wordcraft.new', {});

const at = (index, off) => ({ story: 'body', path: [index], off });

/** The craft API with WordCraft's no-document rejections turned into a teaching error. */
const app = async ctx => teachApp(await ctx.craft(APP), NO_DOC, NEW_FIX);

/** The document's top-level paragraphs: [{ index, style, text, len }]. */
export async function paragraphs(craft) {
  const { blocks = [] } = await craft.inspect();
  return blocks.map((block, index) => ({ index, style: block.style ?? '', text: block.text ?? '', len: block.len ?? String(block.text ?? '').length }));
}

/** The error for an edit that needs text when the document has none: type the user's text first. */
const emptyDocument = what => new ToolError('invalid_argument', `the document is empty, so ${what}; type the user's text first with wordcraft.insert_text, then make this change`, callLine('wordcraft.insert_text', {}));

/** True when every paragraph is blank. */
const isEmpty = list => list.every(p => !String(p.text).trim());

const norm = text => String(text ?? '').replace(/\s+/g, ' ').trim().replace(/[.!?:;,]+$/, '').toLowerCase();

/**
 * The paragraph whose text is `text` (exact, then the start of a paragraph, then anywhere in
 * it, ignoring case, spacing and end punctuation). Throws an invalid_argument that lists the
 * paragraphs and names the closest one, with the call to retry, when none matches.
 */
export function findParagraph(list, text, { tool, args, param }) {
  const want = norm(text);
  const hit = list.find(p => norm(p.text) === want) ?? list.find(p => want && norm(p.text).startsWith(want)) ?? list.find(p => want && norm(p.text).includes(want));
  if (hit) return hit;
  if (isEmpty(list)) throw emptyDocument(`no paragraph has the text "${text}"`);
  const texts = list.map(p => p.text).filter(Boolean);
  const near = closest(String(text), texts, 1)[0];
  const shown = texts.slice(0, 12).map(t => `"${t.slice(0, 60)}"`).join(', ');
  throw new ToolError('invalid_argument', `no paragraph has the text "${text}"; the document's paragraphs are: ${shown || '(none)'}`, near ? callLine(tool, { ...args, [param]: near }) : callLine('wordcraft.get_text', {}));
}

const paragraphAt = (list, index, tool) => {
  const hit = list[index];
  if (!hit) throw new ToolError('invalid_argument', `there is no paragraph ${index}; the document has ${list.length} (0 to ${list.length - 1})`, callLine('wordcraft.get_text', {}));
  return hit;
};

/** find_replace's error for a phrase that is not there: says so, or that the document is empty. */
async function notFound(craft, find, tail) {
  if (isEmpty(await paragraphs(craft))) return emptyDocument(`"${find}" is not in it`);
  return new ToolError('invalid_argument', `"${find}" is not in the document${tail}`, callLine('wordcraft.get_text', {}));
}

/** Close WordCraft's Home screen if it is showing (it stays up after file.new from the API). */
async function showDocument(craft) {
  const ui = await craft.request('ui.inspect', {}).catch(() => null);
  if (ui?.ui?.backstage) await craft.request('ui.key', { key: 'Escape' });
}

/**
 * The paragraphs, after opening a blank document when none is open: WordCraft starts on its Home
 * screen with no document (host mode), and typing into "the document" means a blank one, as a
 * person would pick Blank document. Only typing does this; other edits need text to work on.
 */
async function paragraphsOrBlank(craft) {
  try { return await paragraphs(craft); } catch (error) {
    if (error?.type !== 'not_available') throw error;
    await craft.execute('file.new', {});
    await showDocument(craft);
    return paragraphs(craft);
  }
}

/** Type `text` as a new paragraph after paragraph `after` (the end when null); the new index. */
async function typeParagraph(craft, raw, after = null) {
  // One paragraph per line; a literal backslash-n (small models often write \n) is a line too.
  const text = String(raw).replace(/\\n/g, '\n');
  const lines = text.includes('\n') ? { paragraphs: true } : {};
  const list = await paragraphsOrBlank(craft);
  const lone = list.length === 1 && list[0].text === '';
  if (lone && after === null) {
    await craft.execute('caret.set', { pos: at(0, 0) });
    await craft.execute('text.insert', { text, raw: true, ...lines });
    return 0;
  }
  const target = after === null ? list.length - 1 : paragraphAt(list, after).index;
  await craft.execute('caret.set', { pos: at(target, list[target].len) });
  await craft.execute('text.newParagraph', {});
  await craft.execute('text.insert', { text, raw: true, ...lines });
  return target + 1;
}

/** Select whole paragraphs from..to (inclusive). */
const selectParagraphs = (craft, list, from, to) => craft.execute('select.range', { anchor: at(from, 0), focus: at(to, list[to].len) });

/** The paragraphs from_text..to_text, in document order. */
function sectionOf(list, args, tool) {
  const first = findParagraph(list, args.from_text, { tool, args, param: 'from_text' });
  const last = args.to_text ? findParagraph(list, args.to_text, { tool, args, param: 'to_text' }) : first;
  return first.index <= last.index ? [first.index, last.index] : [last.index, first.index];
}

const summary = async craft => (await paragraphs(craft)).map(p => p.text);

export const pack = { id: APP, title: 'WordCraft' };

export const tools = [
  {
    name: 'wordcraft.get_text',
    purpose: 'Read the document: every paragraph with its number and style.',
    when: 'Use when the user asks what is in the document, or before editing a paragraph.',
    params: {},
    effect: 'read',
    needs: NEEDS,
    examples: [{ args: {}, says: 'What does my document say?' }],
    run: async (args, ctx) => {
      const list = await paragraphs(await app(ctx));
      return { paragraphs: list.map(({ index, style, text }) => ({ index, style, text })) };
    },
  },
  {
    name: 'wordcraft.insert_text',
    purpose: 'Type a new paragraph at the end, or after a paragraph number.',
    when: 'Use when the user wants text written or added to the document.',
    params: {
      text: { type: 'string', required: true, description: 'The paragraph to type' },
      after: { type: 'integer', min: 0, description: 'The paragraph number to add it after (from wordcraft.get_text); the end when omitted' },
    },
    effect: 'change',
    needs: NEEDS,
    examples: [{ args: { text: 'Agenda for Monday' }, says: 'Type this line' }, { args: { text: 'Bring the badge', after: 2 }, says: 'Add a line after paragraph 2' }],
    run: async (args, ctx) => {
      const craft = await app(ctx);
      const index = await typeParagraph(craft, args.text, args.after ?? null);
      return { index, text: args.text };
    },
  },
  {
    name: 'wordcraft.insert_after',
    purpose: 'Type a new paragraph right after the paragraph with a given text.',
    when: 'Use when the user wants a line placed after a specific paragraph, named by its text.',
    params: {
      text: { type: 'string', required: true, description: 'The paragraph to type' },
      after: { type: 'string', required: true, description: 'The text of the paragraph to put it after' },
    },
    effect: 'change',
    needs: NEEDS,
    examples: [{ args: { text: 'Printer booked', after: 'Venue confirmed' }, says: 'Put this line after that one' }],
    run: async (args, ctx) => {
      const craft = await app(ctx);
      const target = findParagraph(await paragraphs(craft), args.after, { tool: 'wordcraft.insert_after', args, param: 'after' });
      const index = await typeParagraph(craft, args.text, target.index);
      return { index, text: args.text, after: target.text };
    },
  },
  {
    name: 'wordcraft.set_heading',
    purpose: 'Make a paragraph a heading of level 1 to 6.',
    when: 'Use when the user wants a line to be a heading or title, or to change its level.',
    params: {
      level: { type: 'integer', required: true, min: 1, max: 6, description: 'The heading level: 1 is the top heading' },
      text: { type: 'string', description: 'The text of the paragraph to change; the paragraph just typed when omitted' },
    },
    effect: 'change',
    needs: NEEDS,
    examples: [{ args: { level: 1 }, says: 'Make the line I just typed a top heading' }, { args: { level: 2, text: 'Travel budget' }, says: 'Make that line a level-2 heading' }],
    run: async (args, ctx) => {
      const craft = await app(ctx);
      if (args.text) {
        const target = findParagraph(await paragraphs(craft), args.text, { tool: 'wordcraft.set_heading', args, param: 'text' });
        await craft.execute('caret.set', { pos: at(target.index, 0) });
      }
      await craft.execute('para.style', { style: `Heading ${args.level}` });
      return { level: args.level, paragraphs: await summary(craft) };
    },
  },
  {
    name: 'wordcraft.find_replace',
    purpose: 'Replace a phrase everywhere in the document, or only its first match.',
    when: 'Use when the user wants a word or phrase changed to another throughout the text.',
    params: {
      find: { type: 'string', required: true, description: 'The text to find' },
      replace: { type: 'string', required: true, description: 'The text to put in its place' },
      limit: { type: 'integer', min: 1, max: 1, description: '1 to change only the first match; every match when omitted' },
    },
    effect: 'change',
    needs: NEEDS,
    examples: [{ args: { find: 'pending', replace: 'approved' }, says: 'Change pending to approved everywhere' }, { args: { find: 'soon', replace: 'by noon', limit: 1 }, says: 'Change only the first soon' }],
    run: async (args, ctx) => {
      const craft = await app(ctx);
      if (args.limit === 1) {
        try { await craft.execute('select.text', { text: args.find, occurrence: 1 }); }
        catch { throw await notFound(craft, args.find, ''); }
        await craft.execute('text.insert', { text: args.replace, raw: true });
        return { replaced: 1, paragraphs: await summary(craft) };
      }
      const { replaced = 0 } = (await craft.execute('edit.replaceAll', { text: args.find, with: args.replace })) ?? {};
      if (!replaced) throw await notFound(craft, args.find, ', so nothing was replaced');
      return { replaced, paragraphs: await summary(craft) };
    },
  },
  {
    name: 'wordcraft.bold_selection',
    purpose: 'Bold the selected text, or the whole paragraph at the cursor.',
    when: 'Use when the user wants the selected text, or the line just typed, made bold.',
    params: {},
    effect: 'change',
    needs: NEEDS,
    examples: [{ args: {}, says: 'Make it bold' }],
    run: async (args, ctx) => {
      const craft = await app(ctx);
      const selection = await craft.execute('document.selection', {});
      if (!selection?.text) await craft.execute('select.paragraph', {});
      await craft.execute('format.bold', { value: true });
      return { bold: true };
    },
  },
  {
    name: 'wordcraft.new',
    purpose: 'Start a new, empty document; the open one is closed.',
    when: 'Use when the user wants to start over with a blank document.',
    params: { title: { type: 'string', description: 'The document title (its File properties); none when omitted' } },
    effect: 'destructive',
    needs: NEEDS,
    examples: [{ args: { title: 'Field trip' }, says: 'Start a fresh document called Field trip' }],
    run: async (args, ctx) => {
      const craft = await ctx.craft(APP);
      await craft.execute('file.new', {});
      await showDocument(craft);
      if (args.title) await craft.execute('file.properties', { title: args.title });
      return { new: true, ...(args.title ? { title: args.title } : {}) };
    },
  },
  {
    name: 'wordcraft.make_list',
    purpose: 'Make the paragraphs from one line to another a bulleted or numbered list.',
    when: 'Use when the user wants lines as a bullet list or a numbered list.',
    params: {
      kind: { type: 'enum', values: ['bullet', 'number'], required: true, description: 'bullet or number' },
      from_text: { type: 'string', required: true, description: 'The text of the first line of the list' },
      to_text: { type: 'string', required: true, description: 'The text of the last line of the list' },
    },
    effect: 'change',
    needs: NEEDS,
    examples: [{ args: { kind: 'number', from_text: 'pack the tent', to_text: 'lock the car' }, says: 'Number those lines' }],
    run: async (args, ctx) => {
      const craft = await app(ctx);
      const list = await paragraphs(craft);
      const [from, to] = sectionOf(list, args, 'wordcraft.make_list');
      await selectParagraphs(craft, list, from, to);
      await craft.execute(args.kind === 'number' ? 'para.numbering' : 'para.bullets', {});
      return { kind: args.kind, lines: to - from + 1 };
    },
  },
  {
    name: 'wordcraft.delete_section',
    purpose: 'Delete the paragraphs from one line to another, inclusive.',
    when: 'Use when the user wants a section, a heading and its lines, removed.',
    params: {
      from_text: { type: 'string', required: true, description: 'The text of the first paragraph to delete' },
      to_text: { type: 'string', description: 'The text of the last paragraph to delete; only the first when omitted' },
    },
    effect: 'destructive',
    needs: NEEDS,
    examples: [{ args: { from_text: 'Draft budget', to_text: 'Ask finance' }, says: 'Delete that section' }],
    // Deleting through a paragraph mark merges paragraphs: from the start of the first line to
    // the start of the line after the last; at the end of the document, from the end of the line
    // before the first, so no emptied paragraph keeps the deleted lines' style (live probe).
    run: async (args, ctx) => {
      const craft = await app(ctx);
      const list = await paragraphs(craft);
      const [from, to] = sectionOf(list, args, 'wordcraft.delete_section');
      if (to + 1 < list.length) await craft.execute('select.range', { anchor: at(from, 0), focus: at(to + 1, 0) });
      else if (from > 0) await craft.execute('select.range', { anchor: at(from - 1, list[from - 1].len), focus: at(to, list[to].len) });
      else await craft.execute('select.all', {});
      await craft.execute('text.delete', {});
      return { deleted: to - from + 1, paragraphs: await summary(craft) };
    },
  },
  {
    name: 'wordcraft.move_section',
    purpose: 'Move the paragraphs from one line to another above a line, or to the top.',
    when: 'Use when the user wants a section, a heading and its lines, put somewhere else.',
    params: {
      from_text: { type: 'string', required: true, description: 'The text of the first paragraph to move' },
      to_text: { type: 'string', description: 'The text of the last paragraph to move; only the first when omitted' },
      before_text: { type: 'string', description: 'The text of the paragraph to move it above; the top of the document when omitted' },
    },
    effect: 'change',
    needs: NEEDS,
    examples: [{ args: { from_text: 'Lunch options', to_text: 'Book a table', before_text: 'Morning talks' }, says: 'Move that section above Morning talks' }],
    run: async (args, ctx) => {
      const craft = await app(ctx);
      const list = await paragraphs(craft);
      const [from, to] = sectionOf(list, args, 'wordcraft.move_section');
      const before = args.before_text ? findParagraph(list, args.before_text, { tool: 'wordcraft.move_section', args, param: 'before_text' }).index : 0;
      if (before >= from && before <= to + 1) return { moved: 0, note: 'the section is already there', paragraphs: list.map(p => p.text) };
      // para.moveUp/moveDown move the selected paragraphs one paragraph at a time.
      const steps = before < from ? from - before : before - (to + 1);
      await selectParagraphs(craft, list, from, to);
      for (let i = 0; i < steps; i++) await craft.execute(before < from ? 'para.moveUp' : 'para.moveDown', {});
      return { moved: to - from + 1, paragraphs: await summary(craft) };
    },
  },
  {
    name: 'wordcraft.save',
    purpose: 'Save a copy of the document to Files as .docx, .odt, .rtf, .md, .txt or .pdf.',
    when: 'Use when the user wants the document kept as a file in Files.',
    params: {
      path: { type: 'path', required: true, description: 'The Files path; its extension picks the format, e.g. /letters/thanks.docx' },
      overwrite: { type: 'boolean', description: 'Replace the file when the path already exists; false when omitted' },
    },
    effect: 'change',
    effectFor: args => (args.overwrite ? 'destructive' : 'change'),
    needs: ['host', 'app:wordcraft', 'files'],
    examples: [{ args: { path: '/letters/thanks.docx' }, says: 'Save the document to Files' }],
    // file.save {path, copy: true} writes a copy in the format the name's extension names, and
    // posts its bytes to the wrapper as wordcraft:save (the wrapper also downloads it in the
    // browser); saveBytesCopy captures that message. The open document keeps its own name.
    run: async (args, ctx) => {
      const wrapper = await ctx.host.appWindow(APP);
      const craft = await app(ctx);
      const name = String(args.path).split('/').filter(Boolean).pop();
      const save = await saveBytesCopy(craft, {
        id: APP, title: 'WordCraft', wrapperWindow: wrapper, target: args.path, tool: 'wordcraft.save', guard: false,
        fallbackTrigger: () => craft.execute('file.save', { path: name, copy: true }),
      });
      const written = await filesCall(ctx, files => files.writeBytes(args.path, save.bytes, { overwrite: Boolean(args.overwrite) }), error => (error?.code === 'exists' ? callLine('wordcraft.save', { path: args.path, overwrite: true }) : ''));
      return { path: written?.path ?? args.path, size: save.bytes.byteLength ?? save.bytes.length, ...(save.note ? { note: save.note } : {}) };
    },
  },
  {
    name: 'wordcraft.open',
    purpose: 'Open a document from Files in WordCraft.',
    when: 'Use when the user wants a saved document opened, e.g. a .docx, .md or .odt file.',
    params: { path: { type: 'path', required: false, description: 'The Files path of the document' } },
    effect: 'change',
    needs: ['host', 'app:wordcraft', 'files'],
    examples: [{ args: { path: '/letters/thanks.docx' }, says: 'Open my letter from Files' }],
    // Drives the wrapper's own file input (craft-files openFromBytes), so the open posts from the
    // wrapper as WordCraft's ?host=parent bridge requires (HOSTING.md, wordcraft:open), then waits
    // until the document has loaded.
    run: async (args, ctx) => {
      const file = await readOpenFile(ctx, args.path, { id: APP, title: 'WordCraft' });
      const wrapper = await ctx.host.appWindow(APP);
      const craft = await ctx.craft(APP);
      const opened = await openAndAwait(craft, { id: APP, title: 'WordCraft', wrapperWindow: wrapper, name: file.name, bytes: file.bytes, accept: releases[APP].accept });
      await showDocument(craft);
      return opened;
    },
  },
];
