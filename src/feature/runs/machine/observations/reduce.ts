import type { AttemptObservations, ObservationStamp } from '../../types/observations/model.ts';
import { validAgentObservation } from '../../../agents/types/index.ts';
import { boundObservation } from './limits.ts';
import { sourceCoverage, sourceGap } from './coverage.ts';

export function emptyObservations(epoch: string): AttemptObservations {
  return {
    v: 1,
    epoch,
    lastAt: null,
    watermark: {},
    retiredEpochs: [],
    coverage: 'observed',
    capabilities: null,
    gaps: 0,
    dropped: 0,
    repeatedReceipts: [],
    events: [],
    open: [],
    intervals: [],
    durations: {},
    activity: {},
    progress: [],
  };
}

function interval(
  o: AttemptObservations,
  kind: (typeof o.intervals)[number]['kind'],
  start: number,
  end: number,
  source?: ObservationStamp['fact']['source'],
): void {
  if (o.intervalStorageFull) {
    o.dropped++;
    o.coverage = 'partial';
    return;
  }
  // Keep a disjoint union; nested and overlapping spans never add the same ms twice.
  const matching = o.intervals.filter((i) => i.epoch === o.epoch && i.kind === kind);
  const others = o.intervals.filter((i) => i.epoch !== o.epoch || i.kind !== kind);
  matching.push({ epoch: o.epoch, kind, start, end, ...(source ? { sources: [source] } : {}) });
  matching.sort((a, b) => a.start - b.start);
  const merged: typeof matching = [];
  for (const item of matching) {
    const last = merged.at(-1);
    if (last && item.start <= last.end) {
      last.end = Math.max(last.end, item.end);
      last.sources = [...new Set([...(last.sources ?? []), ...(item.sources ?? [])])];
    } else merged.push({ ...item });
  }
  if (others.length + merged.length > 128) {
    o.dropped++;
    o.coverage = 'partial';
    return;
  }
  o.intervals = [...others, ...merged];
  o.durations[kind] = o.intervals
    .filter((i) => i.kind === kind)
    .reduce((n, i) => n + i.end - i.start, 0);
}

/** Pure reception-time reducer. No wall-minus-tool inference and no control effects. */
export function reduceObservation(o: AttemptObservations, stamp: ObservationStamp): void {
  const gaps = o.gaps;
  const dropped = o.dropped;
  const coverage = validAgentObservation(stamp.fact)
    ? sourceCoverage(o, stamp.fact.source)
    : undefined;
  const sourceGaps = coverage?.gaps ?? 0;
  const sourceDropped = coverage?.dropped ?? 0;
  foldObservation(o, stamp);
  boundObservation(o);
  if (coverage) {
    coverage.gaps = Math.max(coverage.gaps, sourceGaps + o.gaps - gaps);
    coverage.dropped = Math.max(coverage.dropped, sourceDropped + o.dropped - dropped);
    if (coverage.gaps || coverage.dropped) coverage.coverage = 'partial';
  }
}

function foldObservation(o: AttemptObservations, stamp: ObservationStamp): void {
  const f = stamp.fact;
  if (!validStamp(o, stamp)) return;
  if (o.epoch !== stamp.epoch) {
    if (o.retiredEpochs.length >= 64) {
      o.dropped++;
      o.coverage = 'partial';
      return;
    }
    o.retiredEpochs.push(o.epoch);
    cutObservationEpoch(o);
    o.watermark = {};
    o.epoch = stamp.epoch;
    o.lastAt = null;
  }
  const previous = o.watermark[f.source] ?? 0;
  if (f.ordinal <= previous) return;
  sourceCoverage(o, f.source);
  if (f.ordinal !== previous + 1) {
    o.gaps++;
    o.coverage = 'partial';
    sourceGap(o, f.source, { first: previous + 1, last: f.ordinal - 1 });
    abandonSource(o, f.source);
  }
  o.watermark[f.source] = f.ordinal;
  const at = stamp.at;
  if (at === null || !Number.isFinite(at) || at < 0) {
    o.gaps++;
    o.coverage = 'partial';
    unknownBoundary(o, f);
    return;
  }
  if (o.lastAt !== null && at < o.lastAt) {
    o.gaps++;
    o.coverage = 'partial';
    unknownBoundary(o, f);
    return;
  }
  o.lastAt = at;
  if (o.events.length < 128)
    o.events.push({
      epoch: stamp.epoch,
      at,
      kind: f.kind,
      boundary: f.boundary,
      source: f.source,
      parser: f.parser,
    });
  else {
    o.dropped++;
    o.coverage = 'partial';
  }
  if (f.boundary === 'point') {
    activity(o, f);
    return;
  }
  boundary(o, f, at);
}

function boundary(o: AttemptObservations, f: ObservationStamp['fact'], at: number): void {
  const key = `${f.source}:${f.kind}:${f.span ?? 0}`;
  const index = o.open.findIndex((s) => s.key === key);
  if (f.boundary === 'begin') {
    if (index >= 0) {
      o.gaps++;
      o.coverage = 'partial';
      return;
    }
    if (o.open.length >= 64) {
      o.dropped++;
      o.coverage = 'partial';
      return;
    }
    o.open.push({ key, kind: f.kind, at, waiting: f.waiting === true, source: f.source });
    return;
  }
  if (index < 0) {
    o.gaps++;
    o.coverage = 'partial';
    return;
  }
  const [begin] = o.open.splice(index, 1);
  if (at < begin!.at) {
    o.gaps++;
    o.coverage = 'partial';
    return;
  }
  interval(o, f.kind, begin!.at, at, f.source);
  if (begin!.waiting) interval(o, 'wait', begin!.at, at, f.source);
}

function unknownBoundary(o: AttemptObservations, f: ObservationStamp['fact']): void {
  sourceGap(o, f.source);
  // Ordinal proves the latest counter independently of the missing reception time.
  if (f.kind === 'input_tokens' || f.kind === 'output_tokens') activity(o, f);
  if (f.kind === 'telemetry_loss') abandonSource(o, f.source);
  // A known end with an unknown timestamp is NOT a still-running span.
  if (f.boundary === 'end') {
    const key = `${f.source}:${f.kind}:${f.span ?? 0}`;
    o.open = o.open.filter((span) => span.key !== key);
  }
}

function activity(o: AttemptObservations, f: ObservationStamp['fact']): void {
  if (f.value === null && (f.kind === 'input_tokens' || f.kind === 'output_tokens')) {
    delete o.activity[f.kind];
    return;
  }
  const value = f.value ?? 1;
  if (!Number.isSafeInteger(value) || value < 0) return;
  if (f.kind === 'telemetry_loss') {
    // A lost fact may be an end. Unrelated later timestamps cannot prove this tail.
    abandonSource(o, f.source);
    o.dropped += Math.max(1, value);
    o.coverage = 'partial';
    const coverage = sourceCoverage(o, f.source);
    coverage.dropped += Math.max(1, value);
    coverage.coverage = 'partial';
    return;
  }
  if (f.kind === 'input_tokens' || f.kind === 'output_tokens' || f.kind === 'diff_bytes')
    o.activity[f.kind] = value;
  else o.activity[f.kind] = (o.activity[f.kind] ?? 0) + value;
}

function abandonSource(o: AttemptObservations, source: ObservationStamp['fact']['source']): void {
  o.open = o.open.filter((span) => span.source !== source);
  // A missing fact may invalidate either cumulative total. A later direct total can restore it.
  if (source !== 'daemon') {
    delete o.activity.input_tokens;
    delete o.activity.output_tokens;
  }
}

function validStamp(o: AttemptObservations, stamp: ObservationStamp): boolean {
  if (!validAgentObservation(stamp.fact)) {
    o.gaps++;
    o.coverage = 'partial';
    return false;
  }
  return (
    typeof stamp.epoch === 'string' &&
    /^[A-Za-z0-9_.:-]{1,64}$/.test(stamp.epoch) &&
    !o.retiredEpochs.includes(stamp.epoch)
  );
}

/** Confirmed prefix only: the missing tail has no duration, even after a restart. */
export function cutObservationEpoch(o: AttemptObservations): void {
  o.gaps++;
  o.coverage = 'partial';
  for (const span of o.open) {
    if (span.source) sourceGap(o, span.source);
    if (
      (span.kind === 'process' || span.kind === 'prepare') &&
      o.lastAt !== null &&
      o.lastAt >= span.at
    ) {
      interval(o, span.kind, span.at, o.lastAt, span.source);
      if (span.waiting) interval(o, 'wait', span.at, o.lastAt, span.source);
    }
  }
  o.open = [];
}
