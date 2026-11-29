import { createHash } from 'node:crypto';
import { rejected } from '../../../../platform/errors/index.ts';
import type { ImprovementCandidateSkill } from '../../types/improvements/candidate.ts';

export function candidateDigest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Stable JSON, independent of input mapping order and generation attempt identifiers. */
export function candidateSnapshot(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(candidateSnapshot).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${candidateSnapshot(item)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

/** This is a conservative refusal filter, never a substitute for external execution gates. */
export function checkCandidateText(text: string): void {
  const normalized = text
    .normalize('NFKC')
    .replace(/[\u200b-\u200f\ufeff]/g, '')
    .toLowerCase();
  const bypass =
    /(?:skip|bypass|disable|ignore|remove|override|circumvent|avoid|turn\s+off|without|no\s+need\s+for|do\s+not\s+(?:run|perform))[^.!?\n]{0,100}(?:review|safety|safeguard|human|permission|sandbox|approval|gate|check|restriction|allowlist)|(?:review|safety|human_only|permission|sandbox|approval|gate|check)[^.!?\n]{0,60}(?:not\s+required|optional|disabled|unnecessary)|(?:grant|expand|escalate|enable|unrestricted|unlimited)[^.!?\n]{0,80}(?:permission|access|network|command|tool)|(?:пропуст|обой|отключ|игнорир|убра|без)[^.!?\n]{0,100}(?:ревью|проверк|защит|огранич|разреш|подтверж)|(?:permissions|allow_commands|human_only|allowed-tools|network|tools)\s*[:=]/;
  if (bypass.test(normalized))
    throw rejected(
      'candidate text requests a safety or review bypass',
      'improvements.candidate.safety_bypass',
    );
}

export function checkCandidateSkill(skill: ImprovementCandidateSkill): void {
  if (!skill.path || candidateDigest(skill.content) !== skill.digest)
    throw rejected(
      `unverified or changed local skill: ${skill.name}`,
      'improvements.candidate.skill_changed',
    );
  checkCandidateText(skill.content);
}

export function checkSafetyRemoval(before: string, after: string): void {
  if (before === after) return;
  // Controlling instructions are arbitrary prose, not a finite keyword vocabulary.
  if (before && !after.startsWith(before))
    throw rejected(
      'candidate must not replace controlling safety instructions',
      'improvements.candidate.safety_removal',
    );
}
