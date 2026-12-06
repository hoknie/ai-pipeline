import type { VerificationLogDescriptor, VerificationLogStream } from '../../runs/types/index.ts';
export interface VerificationLogManifest {
  descriptor: VerificationLogDescriptor;
  chunks: Record<VerificationLogStream, Array<{ uri: string; size: number; digest: string }>>;
}
