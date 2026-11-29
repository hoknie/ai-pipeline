import { isMap, isScalar, isSeq, parseDocument, visit } from 'yaml';
import { isMapping } from '../../../swarm-config/types/index.ts';
import { editSetting } from '../plan-settings.ts';
import type { SettingValue } from '../../types/editor.ts';

/** Materialize inherited intermediate maps before a nested edit shadows a YAML merge. */
export function editImprovementSetting(
  text: string | undefined,
  path: string,
  value: SettingValue,
): string {
  if (!text?.trim()) return editSetting(text, path, value);
  const document = parseDocument(text, { merge: true, uniqueKeys: true });
  const keys = path.split('.');
  let effective: unknown = document.toJS({ maxAliasCount: 100 });
  for (let depth = 1; depth <= keys.length; depth++) {
    effective = isMapping(effective) ? effective[keys[depth - 1]!] : undefined;
    const prefix = keys.slice(0, depth);
    const node = document.getIn(prefix, true);
    if (
      (isMapping(effective) && (!isMap(node) || node.anchor)) ||
      (isScalar(node) && node.anchor) ||
      (depth === keys.length && isSeq(node))
    ) {
      // Preserve alias values before detaching an anchor (including nested anchors).
      if (isMap(node) || isScalar(node) || isSeq(node)) {
        const detached = new Set<unknown>();
        visit(node, {
          Node: (_, child) => {
            detached.add(child);
          },
        });
        visit(document, {
          Alias(_, alias) {
            if (detached.has(alias.resolve(document)))
              return document.createNode(alias.toJS(document, { maxAliasCount: 100 }));
          },
        });
        document.setIn(prefix, document.createNode(effective));
      } else document.setIn(prefix, document.createNode(effective));
    }
  }
  return editSetting(document.toString({ lineWidth: 0 }), path, value);
}
