import { lstatSync, readFileSync } from 'node:fs';
import { z } from 'zod';

export const scenarioSchema = z.object({
  passed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  failures: z.array(z.string().max(180)).max(12),
});
type Scenarios = z.infer<typeof scenarioSchema>;
const report = z.object({
  testResults: z.array(
    z.object({
      assertionResults: z.array(
        z.object({
          title: z.string(),
          status: z.string(),
        }),
      ),
    }),
  ),
});

/** Only labels, never stdout, stack traces, assertion values or environment data. */
export function readScenarios(file: string): Scenarios | undefined {
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return;
    const suites = report.parse(JSON.parse(readFileSync(file, 'utf8'))).testResults;
    const counts: Scenarios = { passed: 0, failed: 0, skipped: 0, failures: [] };
    for (const suite of suites)
      for (const test of suite.assertionResults) {
        if (test.status === 'passed') counts.passed++;
        else if (test.status === 'failed') {
          counts.failed++;
          if (counts.failures.length < 12)
            counts.failures.push(test.title.replace(/\s+/g, ' ').trim().slice(0, 180));
        } else counts.skipped++;
      }
    return counts;
  } catch {
    return;
  }
}

export function scenarioSummary(data: Scenarios, exit: number) {
  const { passed, failed, skipped, failures } = data;
  return JSON.stringify({ exit, passed, failed, skipped, failures });
}
