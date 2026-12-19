export const reproduction = {
  original: { test: 'rename null', before: 'lost', after: 'preserved' },
  control: { test: 'rename text', before: 'ok', after: 'ok' },
  variant: { test: 'nested null', before: 'lost', after: 'preserved' },
  transition: { test: 'rename then delete', before: 'missing', after: 'deleted' },
  recovery: { test: 'retry rename', before: 'lost', after: 'preserved' },
};
export const matrix = [
  {
    id: 'preserve',
    invariant: 'Preserve fields',
    normal: 'rename',
    negative: 'missing key',
    transition: 'delete and rename',
    recovery: 'retry after error',
  },
];
export const design = { findings: [], resolved: [], matrix };
export const boundaries = [{ id: 'preserve', evidence: 'inspected all four payloads' }];
export const finalCheck = { evidence: 'checked payload through persistence' };
export const justification = {
  requirement: 'preserve keys',
  impact: 'loss',
  baseline: 'old payload retained null',
  control: 'rename text',
};
