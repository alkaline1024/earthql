import { createContext, memo, useContext } from 'react';
import { leadingKeyword, type DriverId } from '@earthql/core';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ChatCodeBlock } from './ChatCodeBlock';

const SQL_LANGUAGES = new Set(['sql', 'mysql', 'mariadb', 'postgres', 'postgresql', 'pgsql', 'tsql', 't-sql',
  'mssql', 'sqlserver', 'databricks', 'spark-sql', 'sparksql']);
const SQL_KEYWORDS = new Set(['SELECT', 'WITH', 'SHOW', 'DESCRIBE', 'DESC', 'EXPLAIN', 'VALUES',
  'INSERT', 'UPDATE', 'DELETE', 'MERGE', 'CREATE', 'ALTER', 'DROP', 'TRUNCATE']);

const SqlContext = createContext<{ driver: DriverId; open: (code: string) => void } | undefined>(undefined);

const ChatPre: NonNullable<Components['pre']> = ({ node, children }) => {
  const sql = useContext(SqlContext);
  const fenced = node?.children[0];
  if (!sql || fenced?.type !== 'element' || fenced.tagName !== 'code') return <pre>{children}</pre>;
  const code = fenced.children.map((child) => child.type === 'text' ? child.value : '').join('').replace(/\n$/, '');
  if (!code.trim()) return <pre>{children}</pre>;
  const classes = fenced.properties.className;
  const language = Array.isArray(classes) ? classes.find((item) => typeof item === 'string' && item.startsWith('language-')) : undefined;
  const tag = typeof language === 'string' ? language.slice('language-'.length).toLowerCase() : undefined;
  const isSql = tag ? SQL_LANGUAGES.has(tag) : SQL_KEYWORDS.has(leadingKeyword(code, sql.driver));
  return <ChatCodeBlock code={code} language={isSql ? 'SQL' : tag} onOpenSql={isSql ? sql.open : undefined} />;
};

const components: Components = {
  a: ({ href, children }) => href?.startsWith('https://')
    ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
    : <span>{children}</span>,
  img: ({ alt }) => alt ? <span>{alt}</span> : null,
  table: ({ children }) => <div className="local-ai-markdown-table"><table>{children}</table></div>,
  pre: ChatPre,
};

export const ChatMarkdown = memo(function ChatMarkdown({ text, sql }: {
  text: string;
  sql?: { driver: DriverId; open: (code: string) => void };
}) {
  return (
    <div className="local-ai-markdown">
      <SqlContext.Provider value={sql}>
        <Markdown skipHtml remarkPlugins={[remarkGfm]} components={components}>{text}</Markdown>
      </SqlContext.Provider>
    </div>
  );
});
