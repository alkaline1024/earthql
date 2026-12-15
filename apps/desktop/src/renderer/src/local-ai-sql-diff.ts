import { isolateHistory } from '@codemirror/commands';
import type { EditorState, TransactionSpec } from '@codemirror/state';

export type SqlDiffLine = { kind: 'same' | 'added' | 'removed'; text: string };

export function aiSqlEditTransaction(state: EditorState, sql: string): TransactionSpec {
  return { changes: { from: 0, to: state.doc.length, insert: sql }, annotations: isolateHistory.of('full') };
}

export function canApplyAiSql(original: string, current: string, proposalContext: string, currentContext: string): boolean {
  return original === current && proposalContext === currentContext;
}

export function sqlDiff(before: string, after: string): SqlDiffLine[] {
  const left = before ? before.split('\n') : [];
  const right = after ? after.split('\n') : [];
  if (left.length * right.length > 200_000) {
    return [...left.map((text): SqlDiffLine => ({ kind: 'removed', text })),
      ...right.map((text): SqlDiffLine => ({ kind: 'added', text }))];
  }
  const width = right.length + 1;
  const lengths = new Uint32Array((left.length + 1) * width);
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      lengths[i * width + j] = left[i] === right[j] ? lengths[(i + 1) * width + j + 1] + 1 :
        Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1]);
    }
  }
  const result: SqlDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i] === right[j]) {
      result.push({ kind: 'same', text: left[i++] }); j++;
    } else if (i < left.length && (j === right.length || lengths[(i + 1) * width + j] >= lengths[i * width + j + 1])) {
      result.push({ kind: 'removed', text: left[i++] });
    } else result.push({ kind: 'added', text: right[j++] });
  }
  return result;
}
