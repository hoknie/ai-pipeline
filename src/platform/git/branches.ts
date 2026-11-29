import { runGit } from './runner.ts';

/** The local catalog, or a bounded search; never remote or internal refs. */
export async function searchLocalBranches(
  repository: string,
  query: string,
  exact = false,
): Promise<string[]> {
  const { stdout } = await runGit(repository, [
    'for-each-ref',
    '--sort=refname',
    '--format=%(refname:strip=2)',
    'refs/heads/',
  ]);
  const names = stdout
    .split('\n')
    .filter((name) => name !== '' && (exact ? name === query : name.includes(query)));
  return query === '' ? names : names.slice(0, 50);
}
