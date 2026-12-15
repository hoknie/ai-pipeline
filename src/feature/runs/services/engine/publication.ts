/** State is durable: one failed subscriber cannot suppress effects or other subscribers. */
export function publishDurable(subscribers: (() => void)[]): void {
  for (const deliver of subscribers) {
    try {
      deliver();
    } catch {
      // Continue publishing the already acknowledged state to independent subscribers.
    }
  }
}
