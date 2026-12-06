import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { runGit } from '../../src/platform/git/index.ts';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation } from './managed-checks-helpers.ts';

it.each(['reconciling', 'stopping'] as const)(
  '%s refuses incoming runs and probes without changing refs or admission budget',
  async (flag) => {
    const { h } = await executionFixture();
    let stopping: ReturnType<typeof vi.spyOn> | undefined;
    try {
      const { state } = await heldImplementation(h);
      const { application } = h.running;
      const { requests, engine, states, effects } = application.services.runs;
      const refs = () => runGit(h.repo, ['for-each-ref', '--format=%(refname) %(objectname)']);
      const admissions = () => application.database.prepare('SELECT * FROM probe_admissions').all();
      const beforeRefs = (await refs()).stdout;
      const beforeAdmissions = admissions();
      const beforeRuns = states.all().map((run) => run.run.id);
      const exclude = join(h.repo, '.git', 'info', 'exclude');
      const beforeExclude = readFileSync(exclude, 'utf8');
      const naming = vi.spyOn(effects, 'nameRun');
      if (flag === 'reconciling') engine.reconciling = true;
      else stopping = vi.spyOn(engine, 'stopping', 'get').mockReturnValue(true);
      await expect(
        requests.create({ repository: h.repo, task: 'rejected run', pipeline: 'feature' }, [], {
          id: 'recovery-fixture',
          number: 2,
        }),
      ).rejects.toThrow('new runs are closed');
      await expect(requests.probe(state.run.id)).rejects.toThrow('new runs are closed');
      await expect(
        requests.createProbe({
          repository: h.repo,
          pipeline: state.run.pipeline,
          groupTitle: 'rejected probe',
          task: 'rejected probe',
          split: false,
          baseCommit: state.run.baseCommit,
          variant: 'default',
          provider: state.run.provider,
          skip: [],
          attachments: [],
          number: 2,
          title: 'rejected probe',
          probeOf: state.run.id,
        }),
      ).rejects.toThrow('new runs are closed');
      expect((await refs()).stdout).toBe(beforeRefs);
      expect(admissions()).toEqual(beforeAdmissions);
      expect(readFileSync(exclude, 'utf8')).toBe(beforeExclude);
      expect(states.all().map((run) => run.run.id)).toEqual(beforeRuns);
      expect(naming).not.toHaveBeenCalled();
    } finally {
      stopping?.mockRestore();
      h.running.application.services.runs.engine.reconciling = false;
      await h.close();
    }
  },
  30_000,
);
