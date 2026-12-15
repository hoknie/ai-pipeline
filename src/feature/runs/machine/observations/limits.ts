import type { AttemptObservations } from '../../types/observations/model.ts';

/** All retained strings use a fixed ASCII vocabulary or bounded opaque clock keys. */
export function boundObservation(o: AttemptObservations): void {
  while (JSON.stringify(o).length > 65536) {
    o.coverage = 'partial';
    o.dropped++;
    if (o.events.length) o.events.pop();
    else if (o.progress.length) o.progress.pop();
    else if (o.intervals.length) {
      o.intervals.pop();
      o.intervalStorageFull = true;
    } else if (o.open.length) o.open.pop();
    else break;
  }
}
