import { useEffect, useRef, useState } from 'react';

import type { VerificationLogPage } from '../../../../../../src/feature/runs/types/index.ts';
import { ApiError, type Api } from '../../../../shared/api/api.ts';
import type { CheckOutput } from '../../../../shared/api/runs/managedApi.ts';

const PAGE_BYTES = 16 * 1024;
type Target = Omit<CheckOutput, 'offset' | 'limit'>;

function pageBytes(page: VerificationLogPage, target: Target, prior: VerificationLogPage | null) {
  const binary = atob(page.base64);
  if (
    page.stream !== target.stream ||
    page.offset !== (prior?.nextOffset ?? 0) ||
    page.nextOffset !== page.offset + binary.length ||
    binary.length > PAGE_BYTES ||
    (binary.length === 0 && !page.eof) ||
    (prior && prior.logRef !== page.logRef)
  )
    throw new Error('unexpected verification output page');
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function useCheckStream(api: Api, target: Target) {
  // The caller keys the component by the full receipt scope. React may still replay the effect.
  const session = useRef<{
    request: AbortController | null;
    decoder: TextDecoder;
    last: VerificationLogPage | null;
    text: string;
  } | null>(null);
  const [state, setState] = useState<{
    page: VerificationLogPage | null;
    text: string;
    error?: 'denied' | 'unavailable' | 'readError';
    pending: boolean;
  }>({ page: null, text: '', pending: true });
  const { runId, group, step, attempt, receiptId, stream } = target;
  const [request, setRequest] = useState(0);
  useEffect(() => {
    const next = { request: null, decoder: new TextDecoder(), last: null, text: '' };
    session.current = next;
    return () => {
      session.current?.request?.abort();
      session.current = null;
    };
  }, [api, runId, group, step, attempt, receiptId, stream]);
  useEffect(() => {
    const current = session.current;
    if (!current || current.last?.eof) return;
    const controller = new AbortController();
    current.request = controller;
    const target = { runId, group, step, attempt, receiptId, stream };
    setState({ pending: true, page: current.last, text: current.text });
    void api
      .runCheckOutput(
        { ...target, offset: current.last?.nextOffset ?? 0, limit: PAGE_BYTES },
        controller.signal,
      )
      .then((page) => {
        if (controller.signal.aborted) return;
        current.text += current.decoder.decode(pageBytes(page, target, current.last), {
          stream: !page.eof,
        });
        current.last = page;
        setState({ page, text: current.text, pending: false });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const status = error instanceof ApiError ? error.status : null;
        const reason =
          status === 403
            ? 'denied'
            : status === 404 || status === 409
              ? 'unavailable'
              : 'readError';
        const inaccessible = reason !== 'readError';
        if (inaccessible) {
          current.last = null;
          current.text = '';
          current.decoder = new TextDecoder();
        }
        setState({ page: current.last, text: current.text, pending: false, error: reason });
      });
    return () => controller.abort();
  }, [api, runId, group, step, attempt, receiptId, stream, request]);
  return { ...state, more: () => setRequest((n) => n + 1) };
}
