import type { DecisionPreview } from '../../types/decisions.ts';

export function decisionPublication(preview: DecisionPreview, reverse = false) {
  return {
    beforeSnapshot: reverse ? preview.afterSnapshot : preview.beforeSnapshot,
    afterSnapshot: reverse ? preview.beforeSnapshot : preview.afterSnapshot,
    diff: reverse
      ? preview.diff
          .split('\n')
          .map((line) =>
            line.startsWith('+')
              ? `-${line.slice(1)}`
              : line.startsWith('-')
                ? `+${line.slice(1)}`
                : line,
          )
          .join('\n')
      : preview.diff,
  };
}
