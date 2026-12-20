/**
 * Markdown renderer for chat transcripts (#21).
 *
 * Uses react-markdown + remark-gfm (the established React solution) so pi
 * session history — which is genuinely markdown-heavy (headers, lists, tables,
 * code/JSON blocks) — renders cleanly instead of showing raw syntax. This is a
 * thin wrapper: it owns only the styling of the produced HTML elements.
 */
import { memo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

export function ChatMarkdown({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        // Block (fenced) code: styled pre. Inline `code` is left to the
        // default browser monospace — no node-introspection needed, so this
        // stays fully typed.
        pre(props) {
          const { children } = props;
          return (
            <pre className="overflow-x-auto rounded-md bg-slate-900 p-3 text-xs leading-relaxed text-slate-100">
              {children}
            </pre>
          );
        },
        a(props) {
          const { children } = props;
          return (
            <a
              href={props.href}
              target="_blank"
              rel="noreferrer"
              className="text-blue-600 underline dark:text-blue-400"
            >
              {children}
            </a>
          );
        },
      }}
    >
      {text}
    </ReactMarkdown>
  );
}

/** Memoized so long transcripts don't re-render on every poll tick. */
export const ChatMessage = memo(ChatMarkdown);
