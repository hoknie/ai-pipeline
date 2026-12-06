import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export interface DecisionPresencePrompt {
  action: string;
  repository: string;
  pipeline: string;
  expectedRevision: number;
  previewDigest: string;
  target?: string;
  requestId?: string;
  reason?: string;
}
export type DecisionPresence = (prompt: DecisionPresencePrompt) => Promise<boolean>;
const run = promisify(execFile);
type DialogRunner = (
  file: string,
  args: string[],
  options: { timeout: number; maxBuffer: number },
) => Promise<{ stdout: string }>;

/** Separate native interaction, never inferred from HTTP credentials or browser headers. */
export function nativeDecisionPresence(
  platform: NodeJS.Platform,
  execute: DialogRunner,
): DecisionPresence {
  return async (prompt) => {
    const message = [
      'Confirm this exact improvement decision?',
      `Operation: ${prompt.action}`,
      `Repository: ${JSON.stringify(prompt.repository)}`,
      `Pipeline: ${JSON.stringify(prompt.pipeline)}`,
      `Revision: ${prompt.expectedRevision}`,
      `Preview digest: ${prompt.previewDigest}`,
      `Target: ${JSON.stringify(prompt.target ?? '')}`,
      `Request ID: ${JSON.stringify(prompt.requestId ?? '')}`,
      ...(prompt.reason !== undefined ? [`Reason: ${JSON.stringify(prompt.reason)}`] : []),
    ].join('\n');
    try {
      if (platform === 'darwin') {
        // Pass untrusted strings as argv, never interpolate them in AppleScript source.
        const { stdout } = await execute(
          '/usr/bin/osascript',
          [
            '-e',
            'on run argv\nreturn button returned of (display dialog (item 1 of argv) with title "aip decision confirmation" buttons {"Cancel", "Confirm"} default button "Cancel" cancel button "Cancel" with icon caution)\nend run',
            message,
          ],
          { timeout: 120_000, maxBuffer: 4096 },
        );
        return stdout.trim() === 'Confirm';
      }
      if (platform === 'linux') {
        await execute(
          'zenity',
          [
            '--question',
            '--no-markup',
            '--default-cancel',
            '--title=aip decision confirmation',
            `--text=${message}`,
            '--ok-label=Confirm',
            '--cancel-label=Cancel',
          ],
          { timeout: 120_000, maxBuffer: 4096 },
        );
        return true;
      }
    } catch {
      // Missing desktop, unsupported command, timeout and cancellation all fail closed.
    }
    return false;
  };
}

export const confirmNativeDecision = nativeDecisionPresence(process.platform, run);
