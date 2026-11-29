import { AppError } from '../../../platform/errors/index.ts';

import {
  ACTIONS_DIR,
  CHAINS_DIR,
  type FieldError,
  PIPELINES_DIR,
  PROVIDERS_DIR,
  SPECIALISTS_DIR,
  type Provider,
  type ReasoningEffort,
} from '../../swarm-config/types/index.ts';
import { field } from './setting-fields.ts';

export type EntryKind = 'specialist' | 'pipeline' | 'action' | 'chain' | 'provider';

export const KIND_DIRECTORY: Record<EntryKind, string> = {
  specialist: SPECIALISTS_DIR,
  pipeline: PIPELINES_DIR,
  action: ACTIONS_DIR,
  chain: CHAINS_DIR,
  provider: PROVIDERS_DIR,
};

/** Key of the section of the configuration tree (`swarm.<section>.<id>`) that holds the kind. */
export const KIND_SECTION: Record<
  EntryKind,
  'specialists' | 'pipelines' | 'actions' | 'chains' | 'providers'
> = {
  specialist: 'specialists',
  pipeline: 'pipelines',
  action: 'actions',
  chain: 'chains',
  provider: 'providers',
};

export type EntryLevel = 'project' | 'global' | 'project_over_global';

/** The level a file is written to. */
export type WriteLevel = 'project' | 'global';

/** Thrown for a request that is wrong by itself, before any file is looked at. */
export class ConfigEditError extends AppError {
  constructor(message: string) {
    super('invalid', message, { code: 'config.edit' });
    this.name = 'ConfigEditError';
  }
}

export class ConfigEditConflict extends ConfigEditError {}

export interface EntryReference {
  pipeline?: string;
  step?: string;
  split?: boolean;
  /** Id of the variant of the pipeline whose override of the step or split is the reference. */
  variant?: string;
  /** Id of an action (`actions/<id>.yaml`) that runs the specialist. */
  action?: string;
  /** Specialist that references the chain. */
  specialist?: string;
  /** Chain whose item references the provider. */
  chain?: string;
  /** Index of the item of the chain that references the provider. */
  item?: number;
  /** `delivery.resolver` or `delivery.message_specialist`. */
  field?: string;
  /** The setting that names the provider: the `default_provider` of a settings.yaml. */
  setting?: 'default_provider';
  /** Pipeline point (`swarm.stages.<point>` or `stages.<point>` of the pipeline) that names an action. */
  point?: string;
  /** Root of the registry repository the reference comes from; set for shared specialists. */
  repository?: string;
}

export interface EditRequest {
  kind: EntryKind;
  id: string;
  /** New content of the file; null deletes it. */
  value: Record<string, unknown> | null;
  /** Revision of the file the caller saw; null when it did not exist. */
  revision: string | null;
  /** Level of the file; `project` when omitted. */
  level?: WriteLevel;
}

export type EditPlan =
  | {
      ok: true;
      file: string;
      text: string | null;
      revision: string | null;
      sources?: { file: string; revision: string | null }[];
    }
  | { ok: false; reason: 'invalid'; errors: FieldError[]; references?: EntryReference[] }
  | { ok: false; reason: 'conflict'; message: string };

export type SettingKind =
  | 'boolean'
  | 'choice'
  | 'integer'
  | 'string'
  | 'duration'
  | 'strings'
  | 'specialist'
  | 'provider'
  | 'env'
  | 'pools'
  | 'roles'
  | 'json';

/** A value the editor writes into settings.yaml; null removes the field. */
export type SettingValue = boolean | number | string | string[] | Record<string, unknown> | null;

/** One field of settings.yaml the editor may write. */
export interface SettingField {
  /** Key path in settings.yaml, such as `delivery.mode`. */
  path: string;
  kind: SettingKind;
  /** Allowed values of a `choice`. */
  options?: readonly string[];
  /** Inclusive bounds of an `integer`. */
  range?: readonly [number, number];
  /** Read only from the shared settings.yaml (`web.*`, `runtimes.*`). */
  globalOnly: boolean;
}

export interface SettingRequest {
  path: string;
  /** New value; null removes the field. */
  value: SettingValue;
  /** Revision of settings.yaml the caller saw; null when it did not exist. */
  revision: string | null;
  level?: WriteLevel;
}

export interface SettingsRequest {
  /** New values by path; null removes the field. */
  values: Record<string, SettingValue>;
  /** Revision of settings.yaml the caller saw; null when it did not exist. */
  revision: string | null;
  level?: WriteLevel;
}

export interface EditCommitted {
  file: string;
  revision: string | null;
}

/** One file of an entry on one level. */
export interface EntrySource {
  file: string;
  revision: string;
  raw: Record<string, unknown>;
}

export type EntrySources = { project?: EntrySource; global?: EntrySource };

/** A specialist in the editor: where it lives and what its files say. */
export interface EditorSpecialist {
  slug: string;
  level: EntryLevel;
  /** The file that applies: the project one when there is one. */
  file: string;
  /** Revision of the project file; null when the specialist has none in the project. */
  revision: string | null;
  /** Values as the applying file has them. */
  raw: Record<string, unknown>;
  /** The file of each level the specialist has. */
  sources: EntrySources;
  /** Values after defaults; null when the specialist does not pass validation. */
  effective: EditorSpecialistValues | null;
  /** Tags of the shared file (read only here); empty when it has none or they are not valid. */
  shared_tags: string[];
  /** Tags of the project file. */
  own_tags: string[];
}

export interface EditorSpecialistValues {
  name: string;
  runtime: string;
  model: string | null;
  variant: string | null;
  reasoning_effort: ReasoningEffort | null;
  permissions: string;
  timeout: string;
  allow_commands: string[];
  tools: string[];
  skills: string[];
  prompt: string | null;
  max: number | null;
}

/** A pipeline in the editor: where it lives and what its files say. */
export interface EditorPipeline {
  id: string;
  level: EntryLevel;
  file: string;
  revision: string | null;
  raw: Record<string, unknown>;
  sources: EntrySources;
  /** Tags of the shared file; empty when it has none or they are not valid. */
  shared_tags: string[];
  /** Tags of the project file. */
  own_tags: string[];
}

/** An action in the editor: where it lives and what its files say. */
export interface EditorAction {
  id: string;
  level: EntryLevel;
  file: string;
  revision: string | null;
  raw: Record<string, unknown>;
  sources: EntrySources;
}

/** A runtime chain in the editor: where it lives and what its files say. */
export interface EditorChain {
  slug: string;
  level: EntryLevel;
  file: string;
  revision: string | null;
  raw: Record<string, unknown>;
  sources: EntrySources;
}

/** A provider in the editor: where it lives, what its files say and what the merged config has. */
export interface EditorProvider {
  slug: string;
  level: EntryLevel;
  file: string;
  revision: string | null;
  raw: Record<string, unknown>;
  sources: EntrySources;
  /** The provider of the merged configuration; null when the configuration does not load. */
  effective: Provider | null;
}

export interface EditorSetting {
  /** Key path in settings.yaml, such as `delivery.mode`. */
  path: string;
  value: unknown;
  /** File the value comes from; null for a built-in default. */
  file: string | null;
  kind: SettingKind;
  options?: readonly string[];
  range?: readonly [number, number];
  /** Read only from the shared settings.yaml. */
  globalOnly: boolean;
  /** The built-in default. */
  defaultValue: unknown;
  /** The value of the global level alone, without the project. */
  globalValue: unknown;
  /** What each settings.yaml says itself; a key that is not there is absent. For `env`, only names. */
  written: { global?: unknown; project?: unknown };
  /** For `network.proxy`: the URL has a login or a password, which are never shown. */
  credentials?: boolean;
}

export interface SettingsFileView {
  file: string;
  /** Revision of the file; null when it does not exist. */
  revision: string | null;
}

/** A server of the `mcp_servers` catalog in the editor; the values of `env` are never here. */
export interface EditorMcpServer {
  name: string;
  command: string;
  /** The connection of an integration the server goes through; then `command` is empty. */
  connection?: string;
  args: string[];
  /** Sorted names of the variables of `env`. */
  envNames: string[];
  allSpecialists: boolean;
  level: EntryLevel;
  /** The settings.yaml that applies: the project one when it defines the server. */
  file: string;
  /** Slugs of the specialists that get the server. */
  specialists: string[];
  /** The definition of the shared level when it has one, also under a project server. */
  shared: EditorMcpServerValues | null;
}

export interface EditorMcpServerValues {
  command: string;
  /** The connection of an integration the server goes through; then `command` is empty. */
  connection?: string;
  args: string[];
  envNames: string[];
  allSpecialists: boolean;
}

/** A server of the catalog as the editor sends it; `null` in `env` keeps the value in the file. */
export interface McpServerValue {
  command: string;
  args: string[];
  env: Record<string, string | null>;
  allSpecialists: boolean;
}

export interface McpServerRequest {
  name: string;
  /** The server to write; null removes it. */
  value: McpServerValue | null;
  /** Revision of settings.yaml the caller saw; null when it did not exist. */
  revision: string | null;
  level: WriteLevel;
}

export interface ConfigEditorView {
  directories: { global: string; project: string };
  settingsFiles: { global: SettingsFileView; project: SettingsFileView };
  specialists: EditorSpecialist[];
  chains: EditorChain[];
  providers: EditorProvider[];
  pipelines: EditorPipeline[];
  actions: EditorAction[];
  settings: EditorSetting[];
  mcpServers: EditorMcpServer[];
  errors: FieldError[];
}

export function key(error: FieldError): string {
  return `${error.path}\u0000${error.message}`;
}
