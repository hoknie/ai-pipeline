import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ProbeFiles } from '../../../src/feature/runs/repositories/probe-files.ts';
import type { ProbeExperiment } from '../../../src/feature/runs/types/index.ts';

const fault = vi.hoisted(() => ({ rename: false }));
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>();
  return {
    ...actual,
    renameSync: (...args: Parameters<typeof actual.renameSync>) => {
      if (fault.rename) throw new Error('interrupted before atomic publication');
      return actual.renameSync(...args);
    },
  };
});
const directories: string[] = [];
afterEach(() => {
  fault.rename = false;
  directories.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true }));
});

it('keeps the previous member identity readable when publication of a replacement fails', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aip-probe-files-'));
  directories.push(directory);
  const files = new ProbeFiles(directory);
  const experiment = {
    id: 'pr1',
    runs: [],
    pendingRuns: [{ candidate: 'baseline', repetition: 1, runId: 'exact1' }],
  } as unknown as ProbeExperiment;
  files.save(experiment);
  fault.rename = true;
  expect(() => files.save({ ...experiment, runs: experiment.pendingRuns! })).toThrow('interrupted');
  expect(files.load('pr1')).toEqual(experiment);
  expect(readdirSync(directory)).toEqual(['pr1.json']);
  // A temporary file from a process that died before rename is never a second experiment.
  writeFileSync(join(directory, '.pr1.interrupted.tmp'), '{');
  expect(files.list()).toEqual([experiment]);
});

it('isolates unreadable history entries while direct loads still fail closed', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aip-probe-files-'));
  directories.push(directory);
  const files = new ProbeFiles(directory);
  const valid = { id: 'valid', runs: [] } as unknown as ProbeExperiment;
  files.save(valid);
  writeFileSync(join(directory, 'broken.json'), '{');
  writeFileSync(join(directory, 'invalid.json'), 'null');
  expect(files.list()).toEqual([valid]);
  expect(() => files.load('broken')).toThrow();
  expect(() => files.load('invalid')).toThrow();
});
