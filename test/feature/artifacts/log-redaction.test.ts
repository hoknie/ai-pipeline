import { expect, it } from 'vitest';
import { LogRedactor } from '../../../src/feature/artifacts/services/log-redaction.ts';

it.each([
  { secrets: ['abc', 'cPRIVATE'], input: 'abcPRIVATE', expected: '[REDACTED]' },
  { secrets: ['cPRIVATE', 'abc'], input: 'abcPRIVATE', expected: '[REDACTED]' },
  { secrets: ['abc', 'cdef', 'fghi'], input: 'abcdefghij', expected: '[REDACTED]j' },
  { secrets: ['秘密', '密-token'], input: 'safe 秘密-token!', expected: 'safe [REDACTED]!' },
  { secrets: ['abc', 'cPRIVATE'], input: 'abcPRI', expected: '[REDACTED]' },
  { secrets: ['abc'], input: 'abcabc!', expected: '[REDACTED][REDACTED]!' },
])(
  'merges overlapping secret intervals across every byte split: $input',
  ({ secrets, input, expected }) => {
    const bytes = Buffer.from(input);
    for (let split = 0; split <= bytes.length; split++) {
      const redactor = new LogRedactor(secrets);
      const output = Buffer.concat([
        redactor.push(bytes.subarray(0, split)),
        redactor.push(bytes.subarray(split)),
        redactor.push(Buffer.alloc(0), true),
      ]);
      expect(output.toString(), `split ${split}`).toBe(expected);
    }
    const redactor = new LogRedactor(secrets);
    const parts = [...bytes].map((byte) => redactor.push(Buffer.from([byte])));
    parts.push(redactor.push(Buffer.alloc(0), true));
    expect(Buffer.concat(parts).toString()).toBe(expected);
  },
);
