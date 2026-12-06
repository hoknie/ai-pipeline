import { ConfigLoadError } from '../../../feature/swarm-config/types/index.ts';
import { AppError, invalid } from '../../../platform/errors/index.ts';

/** Validators may quote YAML values: only bounded field paths cross the decision boundary. */
export function decisionEditorError(error: unknown): never {
  if (error instanceof ConfigLoadError) {
    const paths =
      error.detail.kind === 'invalid'
        ? [...new Set(error.detail.errors.map((field) => field.path))]
            .filter(
              (path) => /^swarm(?:\.[a-zA-Z0-9_-]+|\[\d+\])*$/.test(path) && path.length <= 160,
            )
            .slice(0, 10)
        : [];
    throw invalid(
      'improvements.config_invalid',
      `Configuration is invalid${paths.length ? ` (${paths.join(', ')})` : ''}`,
    );
  }
  if (error instanceof AppError && error.kind === 'conflict') throw error;
  throw invalid('improvements.source_unavailable', 'Configuration sources could not be verified');
}
