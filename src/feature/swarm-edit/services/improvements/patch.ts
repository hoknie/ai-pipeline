import { isMap, isNode, isScalar, isSeq, parseDocument, visit } from 'yaml';
import { isMapping } from '../../../swarm-config/types/index.ts';
import { editSetting } from '../plan-settings.ts';
import type { SettingValue } from '../../types/editor.ts';
import type { ImprovementSettings } from '../../../swarm-config/types/index.ts';

const scalarFields = [
  'mode',
  'projects',
  'pipelines',
  'changes',
  'history_window',
  'min_roots',
  'analysis_period',
  'cooldown',
  'agent',
  'provider',
  'model',
];
const budgetFields = [
  'cost',
  'tokens',
  'per_attempt_cost',
  'per_attempt_tokens',
  'attempts',
  'timeout',
  'concurrency',
];
const resetFields = new Set([
  ...scalarFields,
  ...['analysis', 'generation'].flatMap((stage) =>
    budgetFields.map((field) => `${stage}.${field}`),
  ),
  ...['per_root', 'per_experiment', 'per_window', 'concurrency'].map((field) => `probes.${field}`),
]);

/** Only policy leaves can be removed; reset and patch cannot target the same leaf. */
export function resetImprovementSettings(
  text: string | undefined,
  paths: string[],
  patch: ImprovementSettings,
): { ok: true; text: string | undefined } | { ok: false; message: string } {
  for (const path of paths) {
    if (!resetFields.has(path)) return { ok: false, message: `invalid reset path: ${path}` };
    const keys = path.split('.');
    let value: unknown = patch;
    for (const key of keys) value = isMapping(value) ? value[key] : undefined;
    if (value !== undefined) return { ok: false, message: `cannot patch and reset ${path}` };
  }
  if (!paths.length || !text?.trim()) return { ok: true, text };
  let updated: string = text;
  // Detach only the edited branch, not the entire policy: unrelated inheritance stays live.
  for (const path of paths) {
    const keys = ['improvements', ...path.split('.')];
    const document = parseDocument(updated, { merge: true, uniqueKeys: true });
    const root: unknown = document.toJS({ maxAliasCount: 100 });
    let value: unknown = root;
    for (const key of keys) value = isMapping(value) ? value[key] : undefined;
    if (value === undefined) continue;
    const detached = parseDocument(editImprovementSetting(updated, keys.join('.'), 0), {
      merge: true,
      uniqueKeys: true,
    });
    const parentKeys = keys.slice(0, -1);
    const parent = detached.getIn(parentKeys, true);
    // A merged leaf cannot be excluded in YAML; shadow only its containing map.
    if (
      isMap(parent) &&
      parent.items.some((pair) => ['<<', 'Symbol(<<)'].includes(String(pair.key)))
    ) {
      let effective: unknown = detached.toJS({ maxAliasCount: 100 });
      for (const key of parentKeys) effective = isMapping(effective) ? effective[key] : undefined;
      // Keep local nodes (and their anchors, aliases and comments) intact.
      // Only inherited entries need materializing when removing the merge.
      const removed = new Set<unknown>();
      for (const pair of parent.items) {
        if (['<<', 'Symbol(<<)'].includes(String(pair.key)) && isNode(pair.value)) {
          visit(pair.value, {
            Node: (_, node) => {
              removed.add(node);
            },
          });
        }
      }
      // Inline merge sources may own anchors used outside this edited branch.
      // Preserve their consumers before removing the anchor definitions.
      visit(detached, {
        Alias(_, alias) {
          if (removed.has(alias.resolve(detached)))
            return detached.createNode(alias.toJS(detached, { maxAliasCount: 100 }));
        },
      });
      parent.items = parent.items.filter(
        (pair) => !['<<', 'Symbol(<<)'].includes(String(pair.key)),
      );
      if (isMapping(effective)) {
        for (const [key, value] of Object.entries(effective)) {
          if (!parent.has(key)) parent.set(key, detached.createNode(value));
        }
      }
    }
    detached.deleteIn(keys);
    updated = detached.toString({ lineWidth: 0 });
  }
  return { ok: true, text: updated };
}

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
    if (isMap(node) && node.anchor) {
      // Keep this map's unrelated aliases; detach only consumers of the edited map.
      visit(document, {
        Alias(_, alias) {
          if (alias.resolve(document) === node)
            return document.createNode(alias.toJS(document, { maxAliasCount: 100 }));
        },
      });
      continue;
    }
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
