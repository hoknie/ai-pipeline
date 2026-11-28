import type { Root, Nodes, Text, Parent, PhrasingContent } from 'mdast';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { scanTaskMentions, type TaskMention } from './scanner.ts';
import { taskReferenceHref, type TaskReference } from './types.ts';

type TextRange = TaskMention & { continuation: boolean };
type TextVisitor = (node: Text, parent: Parent, ranges: TextRange[]) => void;

/** Keep adjacent formatting in the boundary context, including excluded inline nodes. */
function visitInline(block: Parent, visit: TextVisitor): void {
  let text = '';
  const segments: { node: Text; parent: Parent; offset: number; excluded: boolean }[] = [];
  const excludedRanges: { from: number; to: number }[] = [];
  const collect = (node: Nodes, parent: Parent, excluded: boolean) => {
    if (node.type === 'text') {
      segments.push({ node, parent, offset: text.length, excluded });
      if (excluded) excludedRanges.push({ from: text.length, to: text.length + node.value.length });
      text += node.value;
    } else if (node.type === 'inlineCode') {
      excludedRanges.push({ from: text.length, to: text.length + node.value.length });
      text += node.value;
    } else if ('children' in node) {
      const skip = excluded || node.type === 'link' || node.type === 'linkReference';
      for (const child of node.children) collect(child, node, skip);
    } else text += '\0';
  };
  for (const child of block.children) collect(child, block, false);
  const matches = scanTaskMentions(text).filter(
    (range) => !excludedRanges.some((skip) => range.from < skip.to && range.to > skip.from),
  );
  for (const segment of segments) {
    if (segment.excluded) continue;
    const ranges = matches
      .filter(
        (range) =>
          range.from < segment.offset + segment.node.value.length && range.to > segment.offset,
      )
      .map((range) => ({
        ...range,
        from: Math.max(0, range.from - segment.offset),
        to: Math.min(segment.node.value.length, range.to - segment.offset),
        continuation: range.from < segment.offset,
      }));
    if (ranges.length) visit(segment.node, segment.parent, ranges);
  }
}

function visitText(node: Nodes, visit: TextVisitor): void {
  if (!('children' in node)) return;
  if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'tableCell')
    visitInline(node, visit);
  else for (const child of node.children) visitText(child, visit);
}

export function markdownMentionKeys(markdown: string): string[] {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown);
  const keys = new Set<string>();
  visitText(tree, (_node, _parent, ranges) => ranges.forEach(({ key }) => keys.add(key)));
  return [...keys];
}

/** Operates on the render tree only; never serializes the enriched description. */
export function remarkTaskMentions(refs: readonly TaskReference[]) {
  const byKey = new Map(refs.map((ref) => [ref.key, ref]));
  return () => (tree: Root) => {
    if (!byKey.size) return;
    visitText(tree, (node, parent, ranges) => {
      const replacements: PhrasingContent[] = [];
      let offset = 0;
      for (const range of ranges) {
        const ref = byKey.get(range.key);
        if (!ref) continue;
        if (range.from > offset)
          replacements.push({ type: 'text', value: node.value.slice(offset, range.from) });
        if (!range.continuation)
          replacements.push({
            type: 'link',
            url: taskReferenceHref(ref),
            data: { hProperties: { 'data-task-mention': ref.key } },
            children: [{ type: 'text', value: `${ref.key}: ${ref.title}` }],
          });
        offset = range.to;
      }
      if (!offset) return;
      if (offset < node.value.length)
        replacements.push({ type: 'text', value: node.value.slice(offset) });
      const index = parent.children.indexOf(node as never);
      parent.children.splice(index, 1, ...(replacements as never[]));
    });
  };
}
