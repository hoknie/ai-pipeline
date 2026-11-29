import { describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';
import { editImprovementSetting } from '../../../src/feature/swarm-edit/services/improvements/patch.ts';

describe('targeted improvement alias detachment', () => {
  it('detaches references to an edited scalar anchor without changing the other budget', () => {
    const saved = editImprovementSetting(
      'improvements:\n  analysis: {cost: &cap 5}\n  generation: {cost: *cap}\n',
      'improvements.analysis.cost',
      10,
    );
    expect(parseDocument(saved).toJS()).toEqual({
      improvements: { analysis: { cost: 10 }, generation: { cost: 5 } },
    });
  });
  it('preserves independent aliases and detaches references to nested removed anchors', () => {
    const text = `defaults: &defaults {value: 1}
other: *defaults
improvements:
  analysis: &analysis
    cost: &cost 5
    tokens: 100
  generation: *analysis
previous_cost: *cost
`;
    const saved = editImprovementSetting(text, 'improvements.analysis.cost', 2);
    expect(saved).toContain('other: *defaults');
    const document = parseDocument(saved, { merge: true });
    expect(document.toJS()).toMatchObject({
      improvements: { analysis: { cost: 2, tokens: 100 }, generation: { cost: 5, tokens: 100 } },
      previous_cost: 5,
    });
    document.setIn(['defaults', 'value'], 9);
    expect(document.toJS().other).toEqual({ value: 9 });
  });
});
