export const managedTemplate = {
  v: 1,
  mode: 'units',
  targetChecks: ['target'],
  criteria: ['Keep the public API compatible'],
  limits: {
    attemptTimeoutMs: 2000,
    minAttemptMs: 1000,
    maxContinuations: 3,
    unitWallMs: 20000,
    unitTokens: 10000,
    stepWallMs: 30000,
    stepAgentMs: 12000,
    stepTokens: 30000,
  },
};

export function withManagedTemplate(config: string, template: unknown = managedTemplate): string {
  return config
    .replace(
      '    feature:\n',
      `    feature:\n      variants:\n        inherit: {}\n        legacy: { steps: { code: { managed_implementation: false } } }\n`,
    )
    .replace(
      '{ id: code, specialist: coder }',
      `{ id: code, specialist: coder, managed_implementation: ${JSON.stringify(template)} }`,
    );
}
