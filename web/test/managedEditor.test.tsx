import { expect, it } from 'vitest';

import { runtimeIssue } from '../src/features/pipelines/form/managed/context.ts';
import { configView } from './fixtures.ts';

it('P9-11: treats a disabled default provider as unpinned, like enqueue', () => {
  const view = configView({
    providers: [
      {
        slug: 'default-tier',
        level: 'project',
        file: '/repo/aip/providers/default-tier.yaml',
        revision: null,
        raw: { enabled: false },
        sources: {},
        effective: {
          slug: 'default-tier',
          name: 'Default tier',
          enabled: false,
          access: [],
          models: {},
          level: 'project',
        },
      },
      {
        slug: 'available',
        level: 'project',
        file: '/repo/aip/providers/available.yaml',
        revision: null,
        raw: { enabled: true },
        sources: {},
        effective: {
          slug: 'available',
          name: 'Available',
          enabled: true,
          access: [],
          models: {},
          level: 'project',
        },
      },
    ],
    chains: [
      {
        slug: 'writers',
        level: 'project',
        file: '/repo/aip/chains/writers.yaml',
        revision: null,
        sources: {},
        raw: {
          mode: 'by_provider',
          runtimes: [{ provider: 'available', runtime: 'claude', model: 'sonnet' }],
        },
      },
    ],
    settings: [
      {
        path: 'default_provider',
        value: 'default-tier',
        file: '/repo/aip/settings.yaml',
        kind: 'provider',
        globalOnly: false,
        defaultValue: null,
        globalValue: null,
        written: { project: 'default-tier' },
      },
    ],
  });
  expect(runtimeIssue(view, 'coder', { runtimeChain: 'writers' })).toBeNull();

  view.providers[0]!.effective!.enabled = true;
  expect(runtimeIssue(view, 'coder', { runtimeChain: 'writers' })).toEqual({
    kind: 'pin',
    pin: 'default-tier',
  });
});
