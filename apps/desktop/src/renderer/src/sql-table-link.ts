import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { StateEffect, StateField, type EditorState } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import type { DriverId, ExecContext, ObjectPath } from '@earthql/core';

const IDENTIFIERS = new Set(['Identifier', 'QuotedIdentifier', 'CompositeIdentifier']);
const RELATION_KEYWORDS = new Set(['FROM', 'JOIN']);
const COMMENT = /Comment$/;

function identifier(text: string, driver: DriverId): string {
  const quote = text[0];
  if (quote === '[') return text.slice(1, -1).replaceAll(']]', ']');
  if (quote === '"' || quote === '`') return text.slice(1, -1).replaceAll(quote + quote, quote);
  return driver === 'postgres' ? text.toLowerCase() : text;
}

function adjacent(node: SyntaxNode, direction: 'prevSibling' | 'nextSibling'): SyntaxNode | null {
  let sibling = node[direction];
  while (sibling && COMMENT.test(sibling.name)) sibling = sibling[direction];
  return sibling;
}

function isCte(state: EditorState, container: SyntaxNode, name: string, driver: DriverId): boolean {
  const word = (node: SyntaxNode | null) => node ? state.sliceDoc(node.from, node.to).toUpperCase() : '';
  let first = container.firstChild;
  while (first && (first.name === '(' || COMMENT.test(first.name))) first = first.nextSibling;
  if (!first || word(first) !== 'WITH') return false;
  let current = adjacent(first, 'nextSibling');
  if (current && word(current) === 'RECURSIVE') current = adjacent(current, 'nextSibling');
  while (current && IDENTIFIERS.has(current.name)) {
    const candidate = identifier(state.sliceDoc(current.from, current.to), driver);
    let as = adjacent(current, 'nextSibling');
    if (as?.name === 'Parens') as = adjacent(as, 'nextSibling');
    if (!as || word(as) !== 'AS') break;
    if (candidate === name || (driver !== 'postgres' && candidate.toLowerCase() === name.toLowerCase())) return true;
    let body = adjacent(as, 'nextSibling');
    while (body && ['NOT', 'MATERIALIZED'].includes(word(body))) body = adjacent(body, 'nextSibling');
    const comma = body?.name === 'Parens' ? adjacent(body, 'nextSibling') : null;
    if (!comma || word(comma) !== ',') break;
    current = adjacent(comma, 'nextSibling');
  }
  return false;
}

export function sqlTableAt(state: EditorState, position: number, driver: DriverId, context: ExecContext): {
  from: number; to: number; object: ObjectPath;
} | undefined {
  const tree = ensureSyntaxTree(state, position, 10);
  let node = tree?.resolveInner(position, 1) ?? null;
  if (node && !IDENTIFIERS.has(node.name)) node = tree?.resolveInner(position, -1) ?? null;
  if (!node || !IDENTIFIERS.has(node.name)) return;
  if (node.parent?.name === 'CompositeIdentifier') node = node.parent;
  return tableAtNode(state, node, driver, context);
}

function tableAtNode(state: EditorState, node: SyntaxNode, driver: DriverId, context: ExecContext) {
  const scope = node.parent;
  if (scope?.name === 'Parens') {
    let first = scope.firstChild;
    while (first && (first.name === '(' || COMMENT.test(first.name))) first = first.nextSibling;
    if (!first || !['SELECT', 'WITH'].includes(state.sliceDoc(first.from, first.to).toUpperCase())) return;
  }
  let preceding = adjacent(node, 'prevSibling');
  if (preceding && ['ONLY', 'LATERAL'].includes(state.sliceDoc(preceding.from, preceding.to).toUpperCase())) {
    preceding = adjacent(preceding, 'prevSibling');
  }
  if (!preceding || !RELATION_KEYWORDS.has(state.sliceDoc(preceding.from, preceding.to).toUpperCase())) return;
  if (adjacent(node, 'nextSibling')?.name === 'Parens') return;

  const parts = node.name === 'CompositeIdentifier'
    ? [...node.getChildren('Identifier'), ...node.getChildren('QuotedIdentifier')].sort((a, b) => a.from - b.from)
    : [node];
  const names = parts.map((part) => identifier(state.sliceDoc(part.from, part.to), driver));
  const name = names.pop();
  if (!name || names.some((part) => !part)) return;
  if (!names.length) {
    for (let scope = node.parent; scope; scope = scope.parent) {
      if (isCte(state, scope, name, driver)) return;
    }
  }

  let object: ObjectPath;
  if (driver === 'mysql') {
    if (names.length > 1) return;
    const database = names[0] ?? context.database;
    if (!database) return;
    object = { database, name };
  } else if (driver === 'databricks') {
    if (names.length > 2) return;
    const catalog = names.length === 2 ? names[0] : context.catalog;
    const schema = names.at(-1) ?? context.schema;
    if (!catalog || !schema) return;
    object = { catalog, schema, name };
  } else {
    if (names.length > (driver === 'mssql' ? 2 : 1)) return;
    const database = names.length === 2 ? names[0] : context.database;
    const schema = names.at(-1) ?? context.schema ?? (driver === 'postgres' ? 'public' : 'dbo');
    object = { database, schema, name };
  }
  return { from: node.from, to: node.to, object };
}

export function sqlTablesInScope(state: EditorState, position: number, driver: DriverId, context: ExecContext) {
  const tree = ensureSyntaxTree(state, state.doc.length, 20) ?? syntaxTree(state);
  let scope: SyntaxNode | null = tree.resolveInner(position, -1);
  while (scope && scope.name !== 'Statement') {
    if (scope.name === 'Parens' && scope.firstChild) {
      const first = adjacent(scope.firstChild, 'nextSibling');
      if (first && /^(SELECT|WITH)$/i.test(state.sliceDoc(first.from, first.to))) break;
    }
    scope = scope.parent;
  }
  return sqlTablesAtScope(state, scope, driver, context);
}

export function sqlTablesAtScope(state: EditorState, scope: SyntaxNode | null, driver: DriverId, context: ExecContext) {
  const tables: { object: ObjectPath; from: number; to: number; alias?: string }[] = [];
  for (let node = scope?.firstChild; node; node = node.nextSibling) {
    if (!IDENTIFIERS.has(node.name)) continue;
    const table = tableAtNode(state, node, driver, context);
    if (!table) continue;
    let alias = adjacent(node, 'nextSibling');
    if (alias && /^AS$/i.test(state.sliceDoc(alias.from, alias.to))) alias = adjacent(alias, 'nextSibling');
    tables.push({
      ...table,
      alias: alias && (alias.name === 'Identifier' || alias.name === 'QuotedIdentifier')
        ? identifier(state.sliceDoc(alias.from, alias.to), driver) : undefined,
    });
  }
  return tables;
}

const hoveredTable = StateEffect.define<{ from: number; to: number } | undefined>();
const tableLinkMark = Decoration.mark({ class: 'cm-table-link' });

const tableLinkHighlight = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(hoveredTable)) return effect.value ? Decoration.set([tableLinkMark.range(effect.value.from, effect.value.to)]) : Decoration.none;
    }
    return transaction.docChanged ? Decoration.none : decorations;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function tableLinks(resolve: (state: EditorState, position: number) => ReturnType<typeof sqlTableAt>, open: (object: ObjectPath) => void) {
  return [tableLinkHighlight, ViewPlugin.fromClass(class {
    private point?: { x: number; y: number };
    private marked?: { from: number; to: number };
    private readonly onModifier = (event: KeyboardEvent) => this.highlight(event.metaKey);
    private readonly onBlur = () => this.clear();

    constructor(readonly view: EditorView) {
      window.addEventListener('keydown', this.onModifier, true);
      window.addEventListener('keyup', this.onModifier, true);
      window.addEventListener('blur', this.onBlur);
    }

    destroy() {
      window.removeEventListener('keydown', this.onModifier, true);
      window.removeEventListener('keyup', this.onModifier, true);
      window.removeEventListener('blur', this.onBlur);
    }

    target() {
      const pos = this.point && this.view.posAtCoords(this.point);
      return pos == null ? undefined : resolve(this.view.state, pos);
    }

    move(event: MouseEvent) {
      this.point = { x: event.clientX, y: event.clientY };
      this.highlight(event.metaKey);
    }

    clear() {
      this.point = undefined;
      this.highlight(false);
    }

    highlight(commandHeld: boolean) {
      const target = commandHeld ? this.target() : undefined;
      if (target?.from === this.marked?.from && target?.to === this.marked?.to) return;
      this.marked = target;
      this.view.dispatch({ effects: hoveredTable.of(target) });
    }

    activate(event: MouseEvent, shouldOpen: boolean) {
      if (event.button !== 0 || !event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
      this.point = { x: event.clientX, y: event.clientY };
      const target = this.target();
      if (!target) return false;
      event.preventDefault();
      if (shouldOpen) {
        this.clear();
        open(target.object);
      }
      return true;
    }
  }, {
    eventHandlers: {
      mousemove(event) { this.move(event); },
      mouseleave() { this.clear(); },
      mousedown(event) { return this.activate(event, false); },
      click(event) { return this.activate(event, true); },
    },
  })];
}
