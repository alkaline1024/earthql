import { Fragment, type ReactNode } from 'react';
import { useAppLanguage } from '../app-language';
import { appMessages, formatAppMessage, localizeUiText, type AppMessageId, type MessagePlaceholder, type PlainAppMessageId } from '../../../shared/ui-labels';

export function UiLabel({ children }: { children: ReactNode }) {
  const language = useAppLanguage((state) => state.language);
  return typeof children === 'string' ? localizeUiText(language, children) : children;
}

export function AppMessage({ id }: { id: PlainAppMessageId }) {
  const language = useAppLanguage((state) => state.language);
  return <span lang={language}>{formatAppMessage(language, id)}</span>;
}

export function RichAppMessage<Id extends AppMessageId>({ id, values }: {
  id: Id;
  values: Record<MessagePlaceholder<NoInfer<Id>>, ReactNode>;
}) {
  const language = useAppLanguage((state) => state.language);
  const slots: Readonly<Record<string, ReactNode>> = values;
  const parts = appMessages[id][language].split(/\{(\w+)\}/g);
  return <span lang={language}>{parts.map((part, index) =>
    index % 2 === 0 ? part : <Fragment key={index}>{slots[part]}</Fragment>
  )}</span>;
}
