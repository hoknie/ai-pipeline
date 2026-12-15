/** A new transport session must never inherit the old daemon's experiment permission. */
class ImprovementAvailability {
  private revision = 0;
  session = 0;
  readable = true;
  private readonly listeners = new Set<() => void>();

  snapshot = (): number => this.revision;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  invalidate(readable = true): void {
    this.session += 1;
    this.readable = readable;
    this.notify();
  }

  /** Reconfirm the current HTTP session without unmounting an authorized editor. */
  refresh(): void {
    this.readable = true;
    this.notify();
  }

  private notify(): void {
    this.revision += 1;
    for (const listener of this.listeners) listener();
  }
}

export const improvementAvailability = new ImprovementAvailability();
