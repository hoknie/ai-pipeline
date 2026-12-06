/** Bounded byte-oriented redaction; keeps a possible secret prefix across chunks. */
export class LogRedactor {
  private pending = Buffer.alloc(0);
  private readonly secrets: Buffer[];
  private readonly lookahead: number;
  private redactionEnd = 0;
  constructor(secrets: readonly string[]) {
    this.secrets = secrets.filter(Boolean).map((value) => Buffer.from(value));
    this.lookahead = Math.max(1, ...this.secrets.map((secret) => secret.length)) - 1;
  }
  push(bytes: Uint8Array, final = false): Buffer {
    const input = Buffer.concat([this.pending, bytes]);
    const output: number[] = [];
    const end = final ? input.length : Math.max(0, input.length - this.lookahead);
    for (let offset = 0; offset < end; offset++) {
      const suffix = input.subarray(offset);
      let length = 0;
      for (const secret of this.secrets) {
        const size = Math.min(secret.length, suffix.length);
        // EOF may be a hard limit or stream loss: redact unresolved prefixes too.
        if (
          (final || size === secret.length) &&
          secret.subarray(0, size).equals(suffix.subarray(0, size))
        )
          length = Math.max(length, size);
      }
      // Inspect every start, even inside an existing match, so overlapping tails
      // extend the same interval. Keep the interval end across producer chunks.
      if (length) {
        if (offset >= this.redactionEnd) output.push(...Buffer.from('[REDACTED]'));
        this.redactionEnd = Math.max(this.redactionEnd, offset + length);
      }
      if (offset >= this.redactionEnd) output.push(input[offset]!);
    }
    this.pending = Buffer.from(input.subarray(end));
    this.redactionEnd = Math.max(0, this.redactionEnd - end);
    return Buffer.from(output);
  }
}
