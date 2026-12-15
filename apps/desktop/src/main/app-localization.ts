import { formatAppMessage, localizeUiText, type AppMessageId, type MessageArgs } from '../shared/ui-labels';

let language: 'en' | 'th' = 'en';

export function setNativeLanguage(value: 'en' | 'th') {
  language = value;
}

export function nativeText(english: string) {
  return localizeUiText(language, english);
}

export function nativeMessage<Id extends AppMessageId>(id: Id, ...args: MessageArgs<Id>) {
  return formatAppMessage(language, id, ...args);
}
