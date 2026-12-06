import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ProbeExperiment, ProbeStore } from '../types/index.ts';

const ID = /^[a-z0-9]+$/;

/** Probes live beside the state directory: one JSON per experiment and the proposal of each. */
export class ProbeFiles implements ProbeStore {
  private readonly directory: string;

  constructor(directory: string) {
    this.directory = directory;
  }

  save(experiment: ProbeExperiment): void {
    mkdirSync(this.directory, { recursive: true });
    // A process crash must not replace a recoverable member identity with half-written JSON.
    const temporary = join(this.directory, `.${experiment.id}.${randomUUID()}.tmp`);
    try {
      writeFileSync(temporary, JSON.stringify(experiment));
      renameSync(temporary, join(this.directory, `${experiment.id}.json`));
    } finally {
      rmSync(temporary, { force: true });
    }
  }

  load(id: string): ProbeExperiment | null {
    if (!ID.test(id)) return null;
    return this.read(`${id}.json`, id);
  }

  list(): ProbeExperiment[] {
    let names: string[];
    try {
      names = readdirSync(this.directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    return names
      .filter((name) => name.endsWith('.json') && ID.test(name.slice(0, -5)))
      .flatMap((name) => {
        try {
          const experiment = this.read(name, name.slice(0, -5));
          return experiment === null ? [] : [experiment];
        } catch {
          // An unreadable history entry is not an owner or completion proof. Direct loads
          // still fail, and automatic members without a verified owner remain held.
          return [];
        }
      });
  }

  private read(file: string, id: string): ProbeExperiment | null {
    let text: string;
    try {
      text = readFileSync(join(this.directory, file), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    const parsed = JSON.parse(text) as ProbeExperiment;
    if (parsed.id !== id || !Array.isArray(parsed.runs))
      throw new Error(`invalid probe experiment ${id}`);
    return parsed;
  }

  writeProposal(id: string, markdown: string): string {
    mkdirSync(this.directory, { recursive: true });
    const path = join(this.directory, `${id}.md`);
    writeFileSync(path, markdown);
    return path;
  }
}
