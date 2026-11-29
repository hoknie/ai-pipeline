/** Storage faults must not become validation refusals or poison suppression. */
export class PublicationFailure extends Error {
  constructor(cause: unknown) {
    super('Candidate publication failed', { cause });
  }
}
