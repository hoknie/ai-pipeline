import type { Database } from '../../../platform/sqlite/index.ts';
import { conflict } from '../../../platform/errors/index.ts';
import type {
  DetectionClaim,
  DetectionPolicy,
  PatternMemory,
  TerminalFact,
} from '../types/detection.ts';

export class DetectionRepository {
  private readonly database: Database;
  constructor(database: Database) {
    this.database = database;
  }
  fact(id: string): TerminalFact | undefined {
    const row = this.database
      .prepare('SELECT fact_json FROM improvement_terminal_facts WHERE id = ?')
      .get(id) as { fact_json: string } | undefined;
    return row ? (JSON.parse(row.fact_json) as TerminalFact) : undefined;
  }
  writeFact(fact: TerminalFact, key: string): void {
    this.database
      .prepare('INSERT INTO improvement_terminal_facts VALUES (?, ?, ?, ?, ?, ?)')
      .run(fact.id, key, fact.repository, fact.pipeline, fact.at, JSON.stringify(fact));
  }
  watermark(stream: string): number | undefined {
    const row = this.database
      .prepare('SELECT watermark FROM improvement_detection_watermarks WHERE stream = ?')
      .get(stream) as { watermark: number } | undefined;
    return row?.watermark;
  }
  writeWatermark(stream: string, watermark: number): void {
    this.database
      .prepare(
        'INSERT INTO improvement_detection_watermarks VALUES (?, ?) ON CONFLICT(stream) DO UPDATE SET watermark = MAX(watermark, excluded.watermark)',
      )
      .run(stream, watermark);
  }
  facts(policy: DetectionPolicy, now: number): TerminalFact[] {
    const rows = this.database
      .prepare(
        `SELECT fact_json FROM improvement_terminal_facts
      WHERE repository = ? AND occurred_at > ? AND occurred_at <= ?
      ${policy.pipeline === undefined ? '' : 'AND pipeline = ?'} ORDER BY id`,
      )
      .all(
        policy.repository,
        now - policy.windowMs,
        now,
        ...(policy.pipeline === undefined ? [] : [policy.pipeline]),
      ) as { fact_json: string }[];
    return rows.map((row) => JSON.parse(row.fact_json) as TerminalFact);
  }
  memory(key: string): PatternMemory {
    const row = this.database
      .prepare('SELECT memory_json FROM improvement_detection_patterns WHERE pattern_key = ?')
      .get(key) as { memory_json: string } | undefined;
    return row
      ? (JSON.parse(row.memory_json) as PatternMemory)
      : {
          patternKey: key,
          cooldownUntil: 0,
          usedRoots: [],
          rejectedRoots: [],
          rejected: false,
          generation: 0,
        };
  }
  writeMemory(memory: PatternMemory): void {
    this.database
      .prepare(
        'INSERT INTO improvement_detection_patterns VALUES (?, ?) ON CONFLICT(pattern_key) DO UPDATE SET memory_json = excluded.memory_json',
      )
      .run(memory.patternKey, JSON.stringify(memory));
  }
  claim(id: string): DetectionClaim | undefined {
    const row = this.database
      .prepare('SELECT claim_json FROM improvement_detection_claims WHERE id = ?')
      .get(id) as { claim_json: string } | undefined;
    return row ? (JSON.parse(row.claim_json) as DetectionClaim) : undefined;
  }
  claims(): DetectionClaim[] {
    const rows = this.database
      .prepare('SELECT claim_json FROM improvement_detection_claims ORDER BY id')
      .all() as { claim_json: string }[];
    return rows
      .map((row) => JSON.parse(row.claim_json) as DetectionClaim)
      .sort((a, b) => {
        const [, aGeneration] = JSON.parse(a.id) as [string, number];
        const [, bGeneration] = JSON.parse(b.id) as [string, number];
        // IDs survive repository moves; their embedded historical key may differ.
        return a.patternKey.localeCompare(b.patternKey) || aGeneration - bGeneration;
      });
  }
  writeClaim(claim: DetectionClaim): void {
    const saved = { ...claim };
    if (saved.status === 'completed') delete saved.reason;
    const result = this.database
      .prepare(
        `INSERT INTO improvement_detection_claims VALUES (?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET claim_json = excluded.claim_json
        WHERE improvement_detection_claims.pattern_key = excluded.pattern_key
          AND json_extract(improvement_detection_claims.claim_json, '$.snapshot.repository') = json_extract(excluded.claim_json, '$.snapshot.repository')
          AND json_extract(improvement_detection_claims.claim_json, '$.snapshot.pipeline') = json_extract(excluded.claim_json, '$.snapshot.pipeline')`,
      )
      .run(saved.id, saved.patternKey, JSON.stringify(saved));
    if (!result.changes) throw conflict('improvements.claim', 'Detection claim identity conflict');
  }
  writeReset(key: string, actor: string, reason: string, at: number): void {
    this.database
      .prepare(
        'INSERT INTO improvement_detection_resets(pattern_key, actor, reason, at) VALUES (?, ?, ?, ?)',
      )
      .run(key, actor, reason, at);
  }
}
