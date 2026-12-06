import { memo } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
import './Markdown.css'

/**
 * Markdown, sanitised, the one way the app renders it: an AI answer and a
 * wishlist item's notes. Neither is trusted — one is a model's output, the
 * other text anyone in the household typed — so both go through the same
 * schema: no raw HTML, no images, http(s) links only, opening in a new tab.
 */

const SCHEMA = {
  ...defaultSchema,
  tagNames: [
    // h1/h2 are allowed through so the component mapping below can demote
    // them. Stripping them here instead would delete the element before that
    // runs, leaving a heading as bare unstyled text.
    'h1',
    'h2',
    'p',
    'br',
    'strong',
    'em',
    'del',
    'code',
    'pre',
    'blockquote',
    'ul',
    'ol',
    'li',
    'table',
    'thead',
    'tbody',
    'tr',
    'th',
    'td',
    'h3',
    'h4',
    'hr',
    'a',
  ],
  attributes: {
    ...defaultSchema.attributes,
    // GFM tables carry column alignment, and nothing else here needs an
    // attribute at all. The value is pinned to the three it can legitimately
    // be: react-markdown turns `align` into an inline style when it renders,
    // so leaving the value open would be a narrow way for model output to
    // reach the style attribute.
    th: [['align', 'left', 'center', 'right']],
    td: [['align', 'left', 'center', 'right']],
    a: ['href', 'title'],
  },
  protocols: { ...defaultSchema.protocols, href: ['http', 'https'] },
}

/** How the AI chat treats money in an answer (`ai/chat/figures.ts`): every
 *  amount made a figure chip, and one below zero tinted. */
export interface MarkdownFigures {
  normalize: (markdown: string) => string
  isNegative: (code: string) => boolean
}

export interface MarkdownProps {
  children: string
  /** The chat's money figures; left out, inline code is just code. */
  figures?: MarkdownFigures
}

export const Markdown = memo(function Markdown({ children, figures }: MarkdownProps) {
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeSanitize, SCHEMA]]}
        components={{
          // A link points outside the app, so it opens outside it
          // — and carries the rel that stops the new tab reaching back.
          a: ({ href, children: label }) => (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {label}
            </a>
          ),
          // In an answer, inline code is almost always a figure (figures.ts).
          // One below zero is the only thing an answer colours.
          code: ({ children: c }) => (
            <code className={figures?.isNegative(String(c)) ? 'markdown__negative' : undefined}>
              {c}
            </code>
          ),
          // Headings are demoted: it always sits under a page or dialog title,
          // and "# Summary" should not outrank it.
          h1: ({ children: c }) => <h3>{c}</h3>,
          h2: ({ children: c }) => <h3>{c}</h3>,
          // A wide table scrolls inside its own box rather than widening what
          // holds it — the chat panel is only ~360px.
          table: ({ children: c }) => (
            <div className="markdown__table-wrap">
              <table>{c}</table>
            </div>
          ),
        }}
      >
        {figures ? figures.normalize(children) : children}
      </ReactMarkdown>
    </div>
  )
})
