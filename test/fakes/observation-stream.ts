import { existsSync } from 'node:fs';

/** Scripted CLI envelopes, not daemon observation events: they traverse the real adapter. */
export async function observationStream(
  events: { event: unknown; waitFor?: string }[],
): Promise<void> {
  for (const item of events) {
    while (item.waitFor && !existsSync(item.waitFor))
      await new Promise((resolve) => setTimeout(resolve, 10));
    console.log(JSON.stringify(item.event));
    // Model a streamed journal, not one synchronous stdout burst. Saturation and
    // loss accounting have their own blocked-serial regression fixture.
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}
