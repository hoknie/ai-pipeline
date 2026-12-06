import { expect, it, vi } from 'vitest';
import * as git from '../../src/platform/git/index.ts';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation } from './managed-checks-helpers.ts';

it.each(['create', 'probe', 'createProbe'] as const)(
  'shutdown drains an admitted %s paused during ref preparation',
  async (kind) => {
    const { h } = await executionFixture();
    let release!: () => void;
    let entered!: () => void;
    const paused = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let prepare: ReturnType<typeof vi.spyOn> | undefined;
    let close: ReturnType<typeof vi.spyOn> | undefined;
    let stopping: Promise<void> | undefined;
    try {
      const { state } = await heldImplementation(h);
      const app = h.running.application;
      const { requests, states, effects, engine } = app.services.runs;
      const admissions = () => app.database.prepare('SELECT * FROM probe_admissions').all();
      const beforeAdmissions = admissions().length;
      const beforeRefs = (await git.runGit(h.repo, ['for-each-ref', '--format=%(refname)'])).stdout;
      const original = git.prepareRunBranch;
      prepare = vi.spyOn(git, 'prepareRunBranch').mockImplementation(async (...args) => {
        entered();
        await gate;
        return original(...args);
      });
      close = vi.spyOn(app.database, 'close').mockImplementation(() => {});
      const naming = vi.spyOn(effects, 'nameRun');
      const pending =
        kind === 'probe'
          ? requests.probe(state.run.id)
          : kind === 'create'
            ? requests.create({ repository: h.repo, task: 'admitted', pipeline: 'feature' }, [], {
                id: 'shutdown-fixture',
                number: 2,
              })
            : requests.createProbe({
                repository: h.repo,
                pipeline: state.run.pipeline,
                groupTitle: 'admitted',
                task: 'admitted',
                split: false,
                baseCommit: state.run.baseCommit,
                variant: 'default',
                provider: state.run.provider,
                skip: [],
                attachments: [],
                number: 2,
                title: 'admitted',
                probeOf: state.run.id,
              });
      await paused;
      if (kind === 'probe') expect(admissions().length).toBe(beforeAdmissions + 1);
      stopping = app.stop();
      expect(engine.stopping).toBe(true);
      await Promise.resolve();
      expect(close).not.toHaveBeenCalled();
      await expect(requests.probe(state.run.id)).rejects.toThrow('new runs are closed');
      release();
      const created = await pending;
      await stopping;
      expect(close).toHaveBeenCalledOnce();
      const saved = states.get(created.runId);
      expect(saved.run.id).toBe(created.runId);
      expect(
        app.database.prepare('SELECT id FROM runs WHERE id = ?').get(created.runId),
      ).toBeDefined();
      const refs = (await git.runGit(h.repo, ['for-each-ref', '--format=%(refname)'])).stdout;
      const added = refs.split('\n').filter((ref) => ref && !beforeRefs.split('\n').includes(ref));
      expect(added.length).toBeGreaterThan(0);
      expect(added.every((ref) => ref.startsWith(`refs/aip/${created.runId}/`))).toBe(true);
      expect(admissions().length).toBe(beforeAdmissions + (kind === 'probe' ? 1 : 0));
      expect(naming).not.toHaveBeenCalled();
    } finally {
      release?.();
      await stopping;
      prepare?.mockRestore();
      close?.mockRestore();
      await h.close();
    }
  },
  30_000,
);
