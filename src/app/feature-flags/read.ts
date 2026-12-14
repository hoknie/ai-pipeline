export interface FeatureFlags {
  isEnabled(name: string): boolean;
}

/** A private snapshot: only explicit opt-ins with canonical names enable an experiment. */
export function readFeatureFlags(
  environment: Readonly<Record<string, string | undefined>>,
): FeatureFlags {
  const enabled = new Set<string>();
  for (const [key, value] of Object.entries(environment)) {
    if (!key.startsWith('EXPERIMENTAL_')) continue;
    const name = key.slice('EXPERIMENTAL_'.length);
    if (!/^[A-Z][A-Z0-9_]*$/.test(name)) continue;
    const normalized = value?.trim().toLowerCase();
    if (normalized === '1' || normalized === 'true') enabled.add(name);
  }
  return Object.freeze({ isEnabled: (name: string) => enabled.has(name) });
}
