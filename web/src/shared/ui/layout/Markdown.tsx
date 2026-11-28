import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useContext, useMemo } from 'react';
import {
  markdownMentionKeys,
  remarkTaskMentions,
} from '../../lib/markdown/mentions/markdownMentions.ts';
import { TaskMentionsContext } from '../forms/mentions/TaskMentions.tsx';
import { useMentionRefs } from '../forms/mentions/useMentionRefs.ts';

/** Markdown without raw HTML: tags in the text are shown as text. */
export function Markdown({ text, mentions = false }: { text: string; mentions?: boolean }) {
  const context = useContext(TaskMentionsContext);
  const support = mentions ? context : null;
  const keys = useMemo(() => (support ? markdownMentionKeys(text) : []), [text, support]);
  const refs = useMentionRefs(keys, support);
  const plugins = useMemo(
    () => (support && refs.length ? [remarkGfm, remarkTaskMentions(refs)] : [remarkGfm]),
    [refs, support],
  );
  return (
    <div className="text-sm leading-relaxed break-words [&_a]:text-primary [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-xs [&_h1]:text-3xl [&_h1]:font-bold [&_h2]:text-2xl [&_h2]:font-bold [&_h3]:text-xl [&_h3]:font-semibold [&_h4]:text-lg [&_h4]:font-semibold [&_h5]:text-base [&_h5]:font-semibold [&_h6]:text-sm [&_h6]:font-semibold [&_hr]:my-4 [&_hr]:border-0 [&_hr]:border-t [&_hr]:border-border [&_li]:my-0.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-2 [&_table]:border-collapse [&_td]:border [&_td]:px-2 [&_th]:border [&_th]:px-2 [&_ul]:list-disc [&_ul]:pl-5">
      <ReactMarkdown
        remarkPlugins={plugins}
        skipHtml={false}
        components={{
          a: ({ node, ...props }) => {
            const ref = refs.find((ref) => ref.key === node?.properties['data-task-mention']);
            return (
              <a
                {...props}
                onClick={
                  ref && support
                    ? (event) => {
                        event.preventDefault();
                        support.navigate(ref);
                      }
                    : undefined
                }
              />
            );
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
