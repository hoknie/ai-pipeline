import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { rejected } from '../../../../platform/errors/index.ts';
import {
  WORKER_PAGE_MAX_BYTES,
  WORKER_PAGE_MIN_BYTES,
  workerHistoryRecords,
  type WorkerHistoryPage,
  type WorkerHistorySource,
  type WorkerHistoryRecord,
} from '../../types/history/worker-page.ts';
import type { RunState } from '../../types/run.ts';

interface Cursor {
  version: 1;
  run: string;
  group: string | null;
  revision: string;
  upperSeq: number;
  record: number;
  offset: number;
}

function sign(body: string, secret: Uint8Array, token: string): string {
  return createHmac('sha256', secret).update(token).update('\0').update(body).digest('base64url');
}

function encode(cursor: Cursor, secret: Uint8Array, token: string): string {
  const body = Buffer.from(JSON.stringify(cursor)).toString('base64url');
  return `${body}.${sign(body, secret, token)}`;
}

function decode(value: string, secret: Uint8Array, token: string): Cursor {
  const [body, signature, extra] = value.split('.');
  const expected = body ? sign(body, secret, token) : '';
  if (
    !body ||
    !signature ||
    !/^[A-Za-z0-9_-]+$/.test(signature) ||
    extra !== undefined ||
    signature.length !== expected.length ||
    !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
  ) {
    throw rejected('invalid history cursor; reread the manifest without a cursor');
  }
  try {
    const cursor = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Cursor;
    if (
      cursor.version !== 1 ||
      !Number.isSafeInteger(cursor.record) ||
      cursor.record < 0 ||
      !Number.isSafeInteger(cursor.offset) ||
      cursor.offset < 0
    )
      throw new Error('invalid cursor');
    return cursor;
  } catch {
    throw rejected('invalid history cursor; reread the manifest without a cursor');
  }
}

/** No stored snapshot: a content digest rejects mutations, including edits at the same seq. */
export function workerHistoryPage(
  state: RunState,
  group: string | null,
  params: {
    token: string;
    pageBytes?: number | undefined;
    cursor?: string | undefined;
    source?: WorkerHistorySource | undefined;
  },
  secret: Uint8Array,
): WorkerHistoryPage {
  const limit = params.pageBytes ?? 16384;
  if (!Number.isInteger(limit) || limit < WORKER_PAGE_MIN_BYTES || limit > WORKER_PAGE_MAX_BYTES) {
    throw rejected(`pageBytes must be ${WORKER_PAGE_MIN_BYTES} to ${WORKER_PAGE_MAX_BYTES}`);
  }
  const records = workerHistoryRecords(state, group);
  const revision = createHash('sha256').update(JSON.stringify(records)).digest('hex');
  const upperSeq = records.reduce((max, record) => Math.max(max, record.seq ?? 0), 0);
  if (params.source && params.cursor)
    throw rejected('choose a source address or a cursor, not both');
  const start = sourceIndex(records, params.source);
  const cursor: Cursor = params.cursor
    ? decode(params.cursor, secret, params.token)
    : {
        version: 1,
        run: state.run.id,
        group,
        revision,
        upperSeq,
        record: start,
        offset: 0,
      };
  if (cursor.run !== state.run.id || cursor.group !== group) {
    throw rejected('history cursor scope mismatch; reread the manifest for this run/group');
  }
  if (cursor.revision !== revision || cursor.upperSeq !== upperSeq) {
    throw rejected('stale history cursor revision; reread the manifest without a cursor');
  }
  const record = records[cursor.record];
  if (!record) throw rejected('invalid history cursor record');
  const bytes = Buffer.from(record.text);
  if (cursor.offset >= bytes.length) throw rejected('invalid history cursor offset');
  const page = (end: number): WorkerHistoryPage => {
    const next =
      end === bytes.length
        ? { record: cursor.record + 1, offset: 0 }
        : { record: cursor.record, offset: end };
    const complete = next.record === records.length;
    return {
      version: 1,
      scope: { run: state.run.id, group },
      revision,
      upperSeq,
      count: records.length,
      record: cursor.record,
      source: {
        kind: record.kind,
        group: record.group,
        seq: record.seq,
        index: record.index,
        ...(record.continuation ? { continuation: record.continuation } : {}),
      },
      range: { start: cursor.offset, end, total: bytes.length },
      text: bytes.subarray(cursor.offset, end).toString('utf8'),
      nextCursor: complete ? null : encode({ ...cursor, ...next }, secret, params.token),
      complete,
    };
  };
  return boundedPage(bytes, cursor.offset, limit, page);
}

function sourceIndex(records: WorkerHistoryRecord[], source?: WorkerHistorySource): number {
  if (!source) return 0;
  const index = records.findIndex(
    (record) =>
      record.kind === 'continuation' &&
      record.index === source.index &&
      record.continuation?.renderRevision.afterSeq === source.afterSeq &&
      record.continuation.renderRevision.contentRevision === source.revision,
  );
  if (index < 0)
    throw rejected(
      'continuation source revision unavailable; reread the manifest, do not substitute current text',
    );
  return index;
}

/** Bound the whole JSON response, including escaping, metadata and the next cursor. */
function boundedPage(
  bytes: Buffer,
  start: number,
  limit: number,
  page: (end: number) => WorkerHistoryPage,
): WorkerHistoryPage {
  let low = start;
  let high = Math.min(bytes.length, start + limit);
  let best: WorkerHistoryPage | undefined;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    let end = middle;
    while (end > start && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
    const candidate = page(end);
    if (Buffer.byteLength(JSON.stringify(candidate)) <= limit) {
      if (end > start) best = candidate;
      low = middle + 1;
    } else high = middle - 1;
  }
  if (!best) throw rejected('history page metadata exceeds budget; increase pageBytes');
  return best;
}
