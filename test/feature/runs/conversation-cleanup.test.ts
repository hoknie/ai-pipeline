import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  conversationFolder,
  purgeConversations,
} from '../../../src/feature/runs/services/effects/conversations.ts';
import { finish, group, run, step } from './helpers.ts';
import type { Attempt } from '../../../src/feature/runs/types/index.ts';

const CONFIG = `swarm:
  specialists:
    coder: { name: Coder, runtime: codex }
    reviewer: { name: Reviewer, runtime: codex }
  pipelines:
    feature:
      steps:
        - { id: code, specialist: coder }
        - { id: review, specialist: reviewer, on_reject: { goto: code, max_rounds: 5, review: { stagnant_rounds: 5 } } }
`;
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'aip-reachable-'));
  roots.push(root);
  const state = run(1, { configText: CONFIG });
  state.run.repository = root;
  step(state);
  finish(state, 'needs_human', { feedback: 'Continue?' });
  const g = group(state);
  const coder = g.attempts[0]!;
  coder.report = { verdict: 'done', summary: 'implementation', feedback: null };
  const reviewer: Attempt = {
    ...structuredClone(coder),
    seq: 2,
    generation: 2,
    stepId: 'review',
    stepIndex: 1,
    specialist: 'reviewer',
    sessionId: 'review-session',
    report: { verdict: 'rejected' as const, summary: 'repair', feedback: 'fix' },
  };
  g.attempts.push(reviewer);
  const folders = [coder, reviewer].map((attempt) => conversationFolder(state, g.slug, attempt)!);
  for (const folder of folders) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'history'), 'private history');
  }
  const neighbor = join(folders[0]!, '..', 'unrelated');
  mkdirSync(neighbor);
  return { state, g, coder, reviewer, folders, neighbor };
}

describe('conversation generation reachability', () => {
  it('releases a cleaned failed run while retaining attempts and unrelated directories', () => {
    const { state, g, folders, neighbor } = fixture();
    g.status = 'failed';
    g.pending = null;
    state.run.cleanedAt = 4000;
    purgeConversations(state, g.slug);
    expect(folders.map(existsSync)).toEqual([false, false]);
    expect(existsSync(neighbor)).toBe(true);
    expect(g.attempts).toHaveLength(2);
  });
  it('keeps both roles through rejection, human wait, pause and an idempotent cleanup', () => {
    const { state, g, folders } = fixture();
    for (const status of ['needs_human', 'queued'] as const) {
      g.status = status;
      g.pending = {
        stepIndex: 0,
        resume: false,
        managedResume: true,
        feedback: 'fix',
        humanAnswer: null,
      };
      purgeConversations(state, g.slug);
      purgeConversations(state, g.slug);
      expect(folders.map(existsSync)).toEqual([true, true]);
    }
    state.run.hold = 'paused';
    purgeConversations(state, g.slug);
    expect(folders.map(existsSync)).toEqual([true, true]);
  });

  it('keeps a shared generation while replacing only unreachable specialist state', () => {
    const { state, g, coder, folders, neighbor } = fixture();
    g.attempts.push({ ...structuredClone(coder), seq: 3, status: 'running', report: null });
    purgeConversations(state, g.slug);
    expect(existsSync(folders[0]!)).toBe(true);
    g.attempts[2]!.status = 'finished';
    g.attempts[2]!.specialist = 'obsolete';
    purgeConversations(state, g.slug);
    expect(existsSync(folders[0]!)).toBe(false);
    expect(existsSync(folders[1]!)).toBe(true);
    expect(existsSync(neighbor)).toBe(true);
    expect(g.attempts).toHaveLength(3);
  });

  it('reclaims on explicit new retry and approval without deleting neighboring state or attempts', () => {
    const { state, g, reviewer, folders, neighbor } = fixture();
    g.status = 'queued';
    g.pending = { stepIndex: 0, resume: false, feedback: null, humanAnswer: null };
    purgeConversations(state, g.slug);
    expect(existsSync(folders[0]!)).toBe(false);
    expect(existsSync(folders[1]!)).toBe(true);
    reviewer.report!.verdict = 'done';
    g.pending = null;
    g.status = 'merging';
    purgeConversations(state, g.slug);
    expect(folders.map(existsSync)).toEqual([false, false]);
    expect(existsSync(neighbor)).toBe(true);
    expect(g.attempts).toHaveLength(2);
  });
});
