import type { ImprovementDiscoveryPort } from '../ports/discovery.ts';

/** One bounded pass at a time; stop aborts and drains before SQLite is closed. */
export class ImprovementDiscoveryService {
  private readonly source: ImprovementDiscoveryPort;
  private readonly log: (message: string) => void;
  private timer: ReturnType<typeof setInterval> | undefined;
  private controller: AbortController | undefined;
  private pending: Promise<void> | undefined;

  constructor(source: ImprovementDiscoveryPort, log: (message: string) => void) {
    this.source = source;
    this.log = log;
  }

  tick(): Promise<void> {
    if (this.pending) return this.pending;
    const controller = new AbortController();
    this.controller = controller;
    const pending = this.source
      .scan(controller.signal)
      .catch((error: unknown) => {
        this.log(`improvements: ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => {
        if (this.pending === pending) this.pending = undefined;
      });
    this.pending = pending;
    return pending;
  }

  start(intervalMs = 1000): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => {
      void this.tick();
    }, intervalMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.controller?.abort();
    await this.pending;
  }
}
