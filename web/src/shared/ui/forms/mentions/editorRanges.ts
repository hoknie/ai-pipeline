import type { Node } from 'prosemirror-model';
import { scanTaskMentions, type TaskMention } from '../../../lib/markdown/mentions/scanner.ts';

export function editorMentionRanges(doc: Node): TaskMention[] {
  const ranges: TaskMention[] = [];
  doc.descendants((node, pos) => {
    if (node.type.spec.code) return false;
    if (!node.isTextblock) return true;
    // Scan the entire textblock so formatting cannot hide a URL/word boundary.
    let text = '';
    node.forEach((child) => {
      text += child.isText ? child.text! : '\0'.repeat(child.nodeSize);
    });
    for (const range of scanTaskMentions(text)) {
      let excluded = false;
      node.nodesBetween(range.from, range.to, (child) => {
        if (child.marks.some((mark) => mark.type.name === 'code' || mark.type.name === 'link'))
          excluded = true;
      });
      if (!excluded) ranges.push({ ...range, from: pos + 1 + range.from, to: pos + 1 + range.to });
    }
    return false;
  });
  return ranges;
}
