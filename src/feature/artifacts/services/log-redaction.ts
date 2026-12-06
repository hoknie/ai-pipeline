/** Bounded byte-oriented redaction; keeps a possible secret prefix across chunks. */
export class LogRedactor {
  private pending = Buffer.alloc(0);
  private readonly secrets: Buffer[];
  constructor(secrets: readonly string[]) {
    this.secrets = secrets.filter(Boolean).map((value) => Buffer.from(value));
  }
  push(bytes: Uint8Array, final = false): Buffer {
    const input = Buffer.concat([this.pending, bytes]);
    const output: number[] = [];
    let offset = 0;
    while (offset < input.length) {
      const suffix = input.subarray(offset);
      if (
        !final &&
        this.secrets.some(
          (secret) =>
            suffix.length < secret.length && secret.subarray(0, suffix.length).equals(suffix),
        )
      )
        break;
      const match = this.secrets
        .filter((secret) => suffix.subarray(0, secret.length).equals(secret))
        .sort((a, b) => b.length - a.length)[0];
      if (match) {
        output.push(...Buffer.from('[REDACTED]'));
        offset += match.length;
      } else {
        output.push(input[offset++]!);
      }
    }
    this.pending = Buffer.from(input.subarray(offset));
    return Buffer.from(output);
  }
}
