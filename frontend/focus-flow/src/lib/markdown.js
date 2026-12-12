/**
 * A small Markdown reader for AI answers: paragraphs (single line breaks kept), headings,
 * bullet / numbered lists (nested by indentation), fenced code, tables, quotes, rules, and
 * inline **bold**, *italic*, `code` and http(s) links. It returns a tree that Markdown.jsx
 * turns into React elements, so text is never parsed as HTML: "<img onerror=…>" in an answer
 * is shown as those characters.
 */

const FENCE = /^\s*(```+|~~~+)\s*([\w+#.-]*)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const LIST_ITEM = /^(\s*)(?:([-*+•●・])|(\d{1,4})[.)、])\s+(.*)$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const INLINE_SOURCE =
  /`([^`\n]+)`|\*\*(?=\S)(.+?)(?<=\S)\*\*|(?<![A-Za-z0-9*\\])\*(?=[^\s*])([^*\n]*?[^\s*\\])\*(?![A-Za-z0-9*])|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()（）「」『』，。；！？、]*[^\s<>()（）「」『』，。；！？、.,;:!?'"])/.source;

/** Inline nodes: text | code | strong | em | link. */
export function parseInline(text) {
  // A regex of its own per call: the recursion below must not move the caller's lastIndex.
  const inline = new RegExp(INLINE_SOURCE, 'g');
  const nodes = [];
  let last = 0;
  for (let match = inline.exec(text); match; match = inline.exec(text)) {
    if (match.index > last) nodes.push({ type: 'text', value: text.slice(last, match.index) });
    const [whole, code, strong, em, linkText, linkHref, bare] = match;
    if (code !== undefined) nodes.push({ type: 'code', value: code });
    else if (strong !== undefined) nodes.push({ type: 'strong', children: parseInline(strong) });
    else if (em !== undefined) nodes.push({ type: 'em', children: parseInline(em) });
    else if (linkText !== undefined) nodes.push({ type: 'link', href: linkHref, children: parseInline(linkText) });
    else nodes.push({ type: 'link', href: bare, children: [{ type: 'text', value: bare }] });
    last = match.index + whole.length;
  }
  if (last < text.length) nodes.push({ type: 'text', value: text.slice(last) });
  return nodes;
}

function splitCells(row) {
  return row
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function cellAlign(spec) {
  const left = spec.startsWith(':');
  const right = spec.endsWith(':');
  if (left && right) return 'center';
  if (right) return 'right';
  if (left) return 'left';
  return null;
}

const indentOf = (spaces) => spaces.replace(/\t/g, '    ').length;

/** Builds nested lists from flat items ({ indent, ordered, number, lines }). */
function buildList(items) {
  const newList = (item) => ({ type: 'list', ordered: item.ordered, start: item.number ?? 1, items: [] });
  const root = newList(items[0]);
  const stack = [{ indent: items[0].indent, list: root }];
  for (const item of items) {
    while (stack.length > 1 && item.indent < stack[stack.length - 1].indent) stack.pop();
    let top = stack[stack.length - 1];
    const parent = top.list.items[top.list.items.length - 1];
    if (item.indent >= top.indent + 2 && parent) {
      parent.children = parent.children || newList(item);
      stack.push({ indent: item.indent, list: parent.children });
      top = stack[stack.length - 1];
    }
    top.list.items.push({ lines: item.lines.map(parseInline), children: null });
  }
  return root;
}

function startsBlock(line) {
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || LIST_ITEM.test(line);
}

/** Block nodes: paragraph | heading | code | list | quote | table | rule. */
export function parseMarkdown(source) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }

    const fence = line.match(FENCE);
    if (fence) {
      // Closed by a bare fence of the same character, at least as long as the opening one.
      const closing = new RegExp(`^\\s*${fence[1][0] === '`' ? '`' : '~'}{${fence[1].length},}\\s*$`);
      const body = [];
      i += 1;
      while (i < lines.length && !closing.test(lines[i])) body.push(lines[i++]);
      i += 1; // closing fence (or end of text)
      blocks.push({ type: 'code', lang: fence[2] || '', value: body.join('\n') });
      continue;
    }

    const heading = line.match(HEADING);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, children: parseInline(heading[2]) });
      i += 1;
      continue;
    }

    if (TABLE_ROW.test(line) && i + 1 < lines.length && TABLE_SEPARATOR.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const header = splitCells(line);
      const align = splitCells(lines[i + 1]).map(cellAlign);
      const rows = [];
      i += 2;
      while (i < lines.length && TABLE_ROW.test(lines[i])) rows.push(splitCells(lines[i++]));
      blocks.push({
        type: 'table',
        align: header.map((_, c) => align[c] || null),
        header: header.map(parseInline),
        rows: rows.map((row) => header.map((_, c) => parseInline(row[c] ?? ''))),
      });
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ type: 'rule' });
      i += 1;
      continue;
    }

    if (QUOTE.test(line)) {
      const quoted = [];
      while (i < lines.length && QUOTE.test(lines[i])) quoted.push(lines[i++].match(QUOTE)[1]);
      blocks.push({ type: 'quote', lines: quoted.map(parseInline) });
      continue;
    }

    if (LIST_ITEM.test(line)) {
      const items = [];
      while (i < lines.length) {
        const current = lines[i];
        const item = current.match(LIST_ITEM);
        if (item) {
          items.push({ indent: indentOf(item[1]), ordered: Boolean(item[3]), number: item[3] ? Number(item[3]) : null, lines: [item[4]] });
          i += 1;
        } else if (current.trim() && /^\s{2,}/.test(current) && !startsBlock(current)) {
          items[items.length - 1].lines.push(current.trim()); // continuation of the item above
          i += 1;
        } else if (!current.trim() && i + 1 < lines.length && LIST_ITEM.test(lines[i + 1])) {
          i += 1; // a blank line between items keeps the list going
        } else break;
      }
      blocks.push(buildList(items));
      continue;
    }

    // Anything else is a paragraph; its first line is always consumed, so the loop advances.
    const paragraph = [line.trim()];
    i += 1;
    while (i < lines.length && lines[i].trim() && !startsBlock(lines[i]) && !(TABLE_ROW.test(lines[i]) && TABLE_SEPARATOR.test(lines[i + 1] || ''))) {
      paragraph.push(lines[i].trim());
      i += 1;
    }
    blocks.push({ type: 'paragraph', lines: paragraph.map(parseInline) });
  }
  return blocks;
}
