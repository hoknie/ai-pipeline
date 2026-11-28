export interface TaskMention {
  key: string;
  from: number;
  to: number;
}

/** Project slugs are 1–40 ASCII letters/digits/dashes; split at the last dash. */
export function scanTaskMentions(text: string): TaskMention[] {
  const found: TaskMention[] = [];
  let contextCursor = 0;
  let urlToken = false;
  for (const match of text.matchAll(/[A-Z0-9][A-Z0-9-]{0,39}-[0-9]+/g)) {
    const key = match[0];
    const from = match.index;
    const to = from + key.length;
    const split = key.lastIndexOf('-');
    const number = key.slice(split + 1);
    if (split > 40 || !/^[1-9][0-9]*$/.test(number) || !Number.isSafeInteger(Number(number)))
      continue;
    // Do not match parts of words, paths, addresses or URL tokens (including query/fragment).
    if (
      /[\p{L}\p{N}_/@.\\-]/u.test(text[from - 1] ?? '') ||
      /[\p{L}\p{N}_/@\\-]/u.test(text[to] ?? '')
    )
      continue;
    // Advance once through the prefix, even for many keys in one token. Inline
    // atoms use NUL placeholders; like whitespace, they reset URL context.
    while (contextCursor < from) {
      const character = text[contextCursor++]!;
      if (/[\s\0]/.test(character)) urlToken = false;
      else if (/[/:?#=&%]/.test(character)) urlToken = true;
    }
    if (urlToken) continue;
    if (/^\.[\p{L}\p{N}]/u.test(text.slice(to))) continue;
    found.push({ key, from, to });
  }
  return found;
}
