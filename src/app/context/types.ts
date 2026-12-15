import type { Database } from '../../platform/sqlite/index.ts';
import type { ApplicationOptions } from '../application.ts';
import type { DaemonTimings } from '../timings.ts';
import type { Ports } from '../wiring.ts';

export interface ApplicationContext {
  observationClock: { epoch: string; now(): number };
  options: ApplicationOptions;
  environment: NodeJS.ProcessEnv;
  timings: DaemonTimings;
  database: Database;
  socket: string;
  now: () => number;
  ports: Ports;
}
