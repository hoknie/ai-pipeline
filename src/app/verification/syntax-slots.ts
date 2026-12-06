import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { VerificationInputsProvider } from '../../feature/runs/services/index.ts';
import {
  findGroup,
  type RunState,
  type VerificationReceiptV1,
} from '../../feature/runs/types/index.ts';
import { rejected } from '../../platform/errors/index.ts';
import type { captureSyntaxInputs } from './syntax-capture.ts';
import { syntaxOwner, writeSyntaxJournal } from './syntax-owner.ts';
import { reconcileSyntaxOwner } from './syntax-recovery.ts';

type Capture = Awaited<ReturnType<typeof captureSyntaxInputs>>;
interface Slot {
  receipt: VerificationReceiptV1;
  capture: Capture;
  revoked: boolean;
  owner?: ReturnType<typeof syntaxOwner>;
  setup: Promise<void>;
  retired: boolean;
  released: boolean;
}

async function registerSyntax(slot: Slot, journal: string, socket: string, signal: AbortSignal) {
  const abort = () => {
    slot.revoked = true;
    void slot.owner?.stop().catch(() => undefined);
  };
  signal.addEventListener('abort', abort, { once: true });
  slot.setup = (async () => {
    signal.throwIfAborted();
    if (slot.revoked) throw rejected('syntax registration was revoked');
    const owner = randomUUID();
    await mkdir(dirname(journal), { recursive: true, mode: 0o700 });
    signal.throwIfAborted();
    if (slot.revoked) throw rejected('syntax registration was revoked');
    await writeSyntaxJournal(journal, slot.receipt.id, owner, 'registered');
    signal.throwIfAborted();
    if (slot.revoked) throw rejected('syntax registration was revoked');
    slot.owner = syntaxOwner(journal, socket, slot.receipt.id, slot.capture.source, owner);
    await slot.owner.ready;
    signal.throwIfAborted();
    if (slot.revoked) throw rejected('syntax registration was revoked');
  })();
  try {
    await slot.setup;
    return slot.owner!.lease;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

/** Execution ownership ends at physical cleanup; snapshot witnesses end at the
 * attempt lifecycle boundary. Neither retains a process or source buffer forever. */
export class SyntaxSlots {
  private readonly slots = new Map<string, Slot>();
  readonly inputs: VerificationInputsProvider = {
    acquire: async (state, group, attempt) => ({
      options: (receipt) => {
        const slot = this.slots.get(receipt.id);
        if (
          !slot ||
          slot.retired ||
          receipt.runId !== state.run.id ||
          receipt.groupId !== group.slug ||
          receipt.attemptSeq !== attempt.seq ||
          receipt.generation !== attempt.generation
        )
          throw rejected(
            'managed syntax snapshot is unavailable after restart or outside its receipt',
          );
        return slot.capture.options;
      },
      release() {}, // Immutable witness, not an exclusive checkout lock.
    }),
  };

  async register(
    receipt: VerificationReceiptV1,
    capture: Capture,
    journal: string,
    socket: string,
    signal: AbortSignal,
  ) {
    if (this.slots.has(receipt.id)) throw rejected('duplicate syntax admission');
    const slot: Slot = {
      receipt,
      capture,
      revoked: false,
      setup: Promise.resolve(),
      retired: false,
      released: false,
    };
    this.slots.set(receipt.id, slot); // Fence reconciliation before the first await.
    const lease = await registerSyntax(slot, journal, socket, signal);
    return {
      start: lease.start,
      stop: lease.stop,
      release: async () => {
        await lease.release();
        capture.source = Buffer.alloc(0);
        slot.owner = undefined;
        slot.setup = Promise.resolve();
        slot.released = true;
        if (slot.retired) this.slots.delete(receipt.id);
      },
    };
  }

  async reconcile(receipt: VerificationReceiptV1, journal: string, socket: string) {
    const slot = this.slots.get(receipt.id);
    if (!slot) return reconcileSyntaxOwner(journal, socket, receipt.id);
    slot.revoked = true;
    try {
      await slot.setup;
    } catch {
      /* Cleanup still proves absence after failed setup. */
    }
    if (slot.owner) await slot.owner.stop();
    slot.capture.source.fill(0);
    slot.capture.source = Buffer.alloc(0);
    this.slots.delete(receipt.id);
  }

  changed(state: RunState) {
    for (const [id, slot] of this.slots) {
      if (slot.receipt.runId !== state.run.id) continue;
      const group = findGroup(state, slot.receipt.groupId);
      const attempt = group?.attempts.at(-1);
      if (
        group?.status === 'running' &&
        (attempt?.status === 'running' ||
          (attempt?.status === 'finished' && attempt.report?.handoff === 'committing')) &&
        attempt.seq === slot.receipt.attemptSeq &&
        attempt.generation === slot.receipt.generation
      )
        continue;
      slot.retired = true;
      if (slot.released) this.slots.delete(id);
    }
  }
}
