import { describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';
import {
  editImprovementSetting,
  resetImprovementSettings,
} from '../../../src/feature/swarm-edit/services/improvements/patch.ts';

describe('targeted improvement alias detachment', () => {
  it('preserves consumers of an anchor inside a removed inline merge source', () => {
    const result = resetImprovementSettings(
      `defaults: &other {tokens: 50}
neighbor: *other
improvements:
  analysis:
    <<: &budget {cost: 5, tokens: 100}
    attempts: 2 # keep neighboring fields
  generation: *budget
external: *budget
`,
      ['analysis.cost'],
      {},
    );
    if (!result.ok) throw new Error(result.message);
    const document = parseDocument(result.text!, { merge: true });
    expect(document.errors).toEqual([]);
    expect(document.toJS()).toEqual({
      defaults: { tokens: 50 },
      neighbor: { tokens: 50 },
      improvements: {
        analysis: { tokens: 100, attempts: 2 },
        generation: { cost: 5, tokens: 100 },
      },
      external: { cost: 5, tokens: 100 },
    });
    expect(result.text).toContain('# keep neighboring fields');
    expect(result.text).toContain('neighbor: *other');
    document.setIn(['defaults', 'tokens'], 60);
    expect(document.toJS().neighbor.tokens).toBe(60);
  });
  it('preserves neighboring anchors and live aliases when resetting a merged cost', () => {
    const result = resetImprovementSettings(
      `defaults: &budget {cost: 5, attempts: 2}
improvements:
  analysis:
    <<: *budget
    tokens: &tokens 100 # shared token ceiling
    per_attempt_tokens: *tokens
  generation:
    tokens: *tokens
`,
      ['analysis.cost'],
      {},
    );
    if (!result.ok) throw new Error(result.message);
    expect(result.text).toContain('&tokens 100 # shared token ceiling');
    expect(result.text).toContain('per_attempt_tokens: *tokens');
    expect(result.text).toContain('tokens: *tokens');
    const document = parseDocument(result.text!, { merge: true });
    expect(document.toJS()).toMatchObject({
      improvements: {
        analysis: { tokens: 100, per_attempt_tokens: 100, attempts: 2 },
        generation: { tokens: 100 },
      },
    });
    expect(document.toJS().improvements.analysis.cost).toBeUndefined();
    document.setIn(['improvements', 'analysis', 'tokens'], 200);
    expect(document.toJS().improvements.generation.tokens).toBe(200);
  });
  it('removes a merged leaf without resetting unrelated stage inheritance', () => {
    const result = resetImprovementSettings(
      `defaults: &budget {cost: 5, tokens: 100}
improvements: &policy
  analysis: {<<: *budget}
  generation: *budget
external: *policy
`,
      ['analysis.cost'],
      {},
    );
    if (!result.ok) throw new Error(result.message);
    expect(result.text).toContain('generation: *budget');
    expect(parseDocument(result.text!, { merge: true }).toJS()).toMatchObject({
      improvements: { analysis: { tokens: 100 }, generation: { cost: 5, tokens: 100 } },
      external: { analysis: { cost: 5, tokens: 100 } },
    });
    expect(
      parseDocument(result.text!, { merge: true }).toJS().improvements.analysis.cost,
    ).toBeUndefined();
  });
  it('resets one shared budget without mutating internal or external aliases', () => {
    const result = resetImprovementSettings(
      `improvements:
  analysis: &budget {cost: 5, tokens: 100}
  generation: *budget
external: *budget
`,
      ['analysis.cost'],
      {},
    );
    if (!result.ok) throw new Error(result.message);
    expect(parseDocument(result.text!).toJS()).toEqual({
      improvements: { analysis: { tokens: 100 }, generation: { cost: 5, tokens: 100 } },
      external: { cost: 5, tokens: 100 },
    });
  });
  it('keeps unrelated policy aliases live after a reset', () => {
    const result = resetImprovementSettings(
      `defaults: &budget {cost: 5}
improvements:
  analysis: {cost: 3, tokens: 100}
  generation: *budget
`,
      ['analysis.cost'],
      {},
    );
    if (!result.ok) throw new Error(result.message);
    expect(result.text).toContain('generation: *budget');
    const document = parseDocument(result.text!);
    document.setIn(['defaults', 'cost'], 9);
    expect(document.toJS().improvements.generation.cost).toBe(9);
  });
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
