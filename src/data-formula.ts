import { t, type MessageKey } from './i18n';
/**
 * Formula fields for the multi-dimensional table. The syntax follows Feishu/Excel:
 *   [字段名] or {字段名} references, numbers, "text", TRUE/FALSE,
 *   + - * / % (remainder, or percent when it follows a value: 10%), & (join text), = != <> > < >= <=,
 *   and functions such as IF, SUM, ROUND, DAYS, TODAY.
 * Dates are ISO strings (YYYY-MM-DD); subtracting two dates gives the number of days between them.
 */

export type FormulaValue = number | string | boolean | null;
type Node =
  | { kind: 'number'; value: number } | { kind: 'text'; value: string } | { kind: 'bool'; value: boolean }
  | { kind: 'ref'; name: string } | { kind: 'unary'; op: string; arg: Node }
  | { kind: 'binary'; op: string; left: Node; right: Node } | { kind: 'call'; name: string; args: Node[] };
type Token = { type: 'num' | 'str' | 'ref' | 'name' | 'op' | '(' | ')' | ','; text: string; at: number; end: number };

export class FormulaError extends Error {}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const char = source[i];
    if (/\s/.test(char)) { i++; continue; }
    const at = i;
    if (/[0-9.]/.test(char)) {
      const match = source.slice(i).match(/^\d*\.?\d+(?:e[+-]?\d+)?/i);
      if (!match) throw new FormulaError(t('formula.unrecognizedNumber'));
      i += match[0].length;
      tokens.push({ type: 'num', text: match[0], at, end: i });
    } else if (char === '"' || char === '“' || char === '\'') {
      const close = char === '“' ? '”' : char;
      let end = i + 1, text = '';
      while (end < source.length && source[end] !== close) {
        if (source[end] === '\\' && end + 1 < source.length) { text += source[end + 1]; end += 2; } else text += source[end++];
      }
      if (end >= source.length) throw new FormulaError(t('formula.missingClosingQuote'));
      i = end + 1;
      tokens.push({ type: 'str', text, at, end: i });
    } else if (char === '@' && source[i + 1] === '"') {
      const match = /^@"(?:[^"\\]|\\.)*"/.exec(source.slice(i));
      if (!match) throw new FormulaError(t('formula.missingClosingQuote'));
      let name: string;
      try { name = JSON.parse(match[0].slice(1)); }
      catch { throw new FormulaError(t('formula.unexpected', { text: match[0] })); }
      i += match[0].length;
      tokens.push({ type: 'ref', text: name, at, end: i });
    } else if (char === '[' || char === '{') {
      const end = source.indexOf(char === '[' ? ']' : '}', i + 1);
      if (end < 0) throw new FormulaError(t('formula.fieldReferenceMissing', { value: (char === '[' ? ']' : '}') }));
      tokens.push({ type: 'ref', text: source.slice(i + 1, end).trim(), at, end: end + 1 });
      i = end + 1;
    } else if (/[A-Za-z_一-龥]/.test(char)) {
      const match = source.slice(i).match(/^[A-Za-z_一-龥][\w一-龥]*/)!;
      i += match[0].length;
      tokens.push({ type: 'name', text: match[0], at, end: i });
    } else if ('()（）,，'.includes(char)) {
      // Chinese input sources type full-width brackets and commas.
      const type = char === '（' ? '(' : char === '）' ? ')' : char === '，' ? ',' : char as '(' | ')' | ',';
      tokens.push({ type, text: char, at, end: ++i });
    } else {
      const two = source.slice(i, i + 2);
      if (['>=', '<=', '!=', '<>', '=='].includes(two)) { i += 2; tokens.push({ type: 'op', text: two === '==' ? '=' : two === '<>' ? '!=' : two, at, end: i }); }
      else if ('+-*/%&=<>'.includes(char)) tokens.push({ type: 'op', text: char, at, end: ++i });
      else if (char === '％') tokens.push({ type: 'op', text: '%', at, end: ++i });
      else if (char === '×') tokens.push({ type: 'op', text: '*', at, end: ++i });
      else if (char === '÷') tokens.push({ type: 'op', text: '/', at, end: ++i });
      else throw new FormulaError(t('formula.unrecognizedSymbol', { value: char }));
    }
  }
  return tokens;
}

const levels = [['=', '!=', '>', '<', '>=', '<='], ['&'], ['+', '-'], ['*', '/', '%']];

export function parseFormula(source: string): Node {
  const tokens = tokenize(source);
  let position = 0;
  const peek = () => tokens[position];
  function expect(type: Token['type']) {
    const token = tokens[position];
    if (!token || token.type !== type) throw new FormulaError(type === ')' ? t('formula.missingClosingParenthesis') : t('formula.incompleteFormula'));
    position++;
    return token;
  }
  function binary(level: number): Node {
    if (level >= levels.length) return unary();
    let left = binary(level + 1);
    while (peek()?.type === 'op' && levels[level].includes(peek().text)) {
      const op = tokens[position++].text;
      left = { kind: 'binary', op, left, right: binary(level + 1) };
    }
    return left;
  }
  function unary(): Node {
    const token = peek();
    if (token?.type === 'op' && (token.text === '-' || token.text === '+')) {
      position++;
      return { kind: 'unary', op: token.text, arg: unary() };
    }
    return percent(primary());
  }
  // "10%" and "[折扣]%": a % with nothing to divide by after it means percent, as in spreadsheets.
  function percent(node: Node): Node {
    while (peek()?.type === 'op' && peek().text === '%') {
      const after = tokens[position + 1];
      if (after && after.type !== ')' && after.type !== ',' && after.type !== 'op') break;
      position++;
      node = { kind: 'binary', op: '/', left: node, right: { kind: 'number', value: 100 } };
    }
    return node;
  }
  function primary(): Node {
    const token = tokens[position++];
    if (!token) throw new FormulaError(t('formula.incompleteFormula'));
    switch (token.type) {
      case 'num': return { kind: 'number', value: Number(token.text) };
      case 'str': return { kind: 'text', value: token.text };
      case 'ref': return { kind: 'ref', name: token.text };
      case '(': { const inner = binary(0); expect(')'); return inner; }
      case 'name': {
        const upper = token.text.toUpperCase();
        if (peek()?.type !== '(') {
          if (upper === 'TRUE' || token.text === '真') return { kind: 'bool', value: true };
          if (upper === 'FALSE' || token.text === '假') return { kind: 'bool', value: false };
          throw new FormulaError(t('formula.useAsFunctionOrPutInBrackets', { text: token.text }));
        }
        position++;
        const args: Node[] = [];
        if (peek()?.type !== ')') {
          args.push(binary(0));
          while (peek()?.type === ',') { position++; args.push(binary(0)); }
        }
        expect(')');
        if (!functions[upper]) throw new FormulaError(t('formula.unknownFunction', { text: token.text }));
        return { kind: 'call', name: upper, args };
      }
      default: throw new FormulaError(t('formula.unexpected', { text: token.text }));
    }
  }
  if (!tokens.length) throw new FormulaError(t('formula.emptyFormula'));
  const tree = binary(0);
  if (position < tokens.length) throw new FormulaError(t('formula.unexpected', { text: tokens[position].text }));
  return tree;
}

/** Use a quoted name when both closing delimiters are present or whitespace is significant. */
export const fieldReference = (name: string) => name.trim() !== name || (name.includes(']') && name.includes('}'))
  ? '@' + JSON.stringify(name) : name.includes(']') ? '{' + name + '}' : '[' + name + ']';

/** Rewrites references after a field is renamed. A formula that does not tokenize is left alone. */
export function renameReferences(source: string, from: string, to: string): string {
  let tokens: Token[];
  try { tokens = tokenize(source); } catch { return source; }
  let result = '', last = 0;
  for (const token of tokens) {
    if (token.type !== 'ref' || token.text !== from) continue;
    result += source.slice(last, token.at) + fieldReference(to);
    last = token.end;
  }
  return last ? result + source.slice(last) : source;
}

/** Field names referenced by a formula, used for dependency ordering and cycle detection. */
export function references(node: Node, into = new Set<string>()): Set<string> {
  switch (node.kind) {
    case 'ref': into.add(node.name); break;
    case 'unary': references(node.arg, into); break;
    case 'binary': references(node.left, into); references(node.right, into); break;
    case 'call': node.args.forEach(arg => references(arg, into)); break;
  }
  return into;
}

const isoDate = /^\d{4}-\d{2}-\d{2}$/;
const day = 86_400_000;
const toTime = (value: string) => Date.parse(value + 'T00:00:00Z');
export function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !isoDate.test(value)) return false;
  const time = toTime(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}
function fromTime(time: number) {
  const date = new Date(time);
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() < 0 || date.getUTCFullYear() > 9999) {
    throw new FormulaError(t('formula.expectsDate', { name: 'DATEADD' }));
  }
  return date.toISOString().slice(0, 10);
}
export function today() {
  const now = new Date();
  return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
}

function number(value: FormulaValue): number {
  if (value === null || value === '') return 0;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number') return value;
  const parsed = Number(value.replace(/[,，%\s]/g, ''));
  if (!Number.isFinite(parsed)) throw new FormulaError(t('formula.notNumber', { value }));
  return value.trim().endsWith('%') ? parsed / 100 : parsed;
}
function text(value: FormulaValue): string {
  if (value === null) return '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : String(Math.round(value * 1e10) / 1e10);
  return value;
}
function truthy(value: FormulaValue): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  return !!value;
}
function date(value: FormulaValue, name: string): string {
  if (validDate(value)) return value;
  throw new FormulaError(t('formula.expectsDate', { name }));
}
const roundTo = (value: number, digits: number, mode: 'round' | 'up' | 'down' = 'round') => {
  const factor = 10 ** digits;
  const scaled = value * factor;
  const rounded = mode === 'up' ? Math.sign(scaled) * Math.ceil(Math.abs(scaled) - 1e-9)
    : mode === 'down' ? Math.sign(scaled) * Math.floor(Math.abs(scaled) + 1e-9) : Math.round(scaled + Math.sign(scaled) * 1e-9);
  return rounded / factor;
};

type Fn = (args: FormulaValue[]) => FormulaValue;
const numbers = (args: FormulaValue[]) => args.filter(arg => arg !== null && arg !== '').map(number);
/** Function catalogue shown in the formula editor: name → [description, example]. */
export const functionHelp: Record<string, [MessageKey, string]> = {};
const functions: Record<string, Fn> = {};
function define(name: string, help: MessageKey, example: string, fn: Fn) {
  functions[name] = fn;
  functionHelp[name] = [help, example];
}
define('IF', 'formula.helpIf', 'IF([进度]>=1, "完成", "进行中")', args => truthy(args[0] ?? null) ? args[1] ?? null : args[2] ?? null);
define('AND', 'formula.helpAnd', 'AND([已验收], [进度]>=1)', args => args.every(truthy));
define('OR', 'formula.helpOr', 'OR([优先级]="P0", [优先级]="P1")', args => args.some(truthy));
define('NOT', 'formula.helpNot', 'NOT([已验收])', args => !truthy(args[0] ?? null));
define('SUM', 'formula.helpSum', 'SUM([预算], [追加预算])', args => numbers(args).reduce((a, b) => a + b, 0));
define('AVERAGE', 'formula.helpAverage', 'AVERAGE([评分1], [评分2])', args => { const list = numbers(args); return list.length ? list.reduce((a, b) => a + b, 0) / list.length : null; });
define('MIN', 'formula.helpMin', 'MIN([报价A], [报价B])', args => { const list = numbers(args); return list.length ? Math.min(...list) : null; });
define('MAX', 'formula.helpMax', 'MAX([报价A], [报价B])', args => { const list = numbers(args); return list.length ? Math.max(...list) : null; });
define('ROUND', 'formula.helpRound', 'ROUND([预算]/3, 2)', args => roundTo(number(args[0] ?? 0), number(args[1] ?? 0)));
define('ROUNDUP', 'formula.helpRoundup', 'ROUNDUP([工时], 0)', args => roundTo(number(args[0] ?? 0), number(args[1] ?? 0), 'up'));
define('ROUNDDOWN', 'formula.helpRounddown', 'ROUNDDOWN([工时], 0)', args => roundTo(number(args[0] ?? 0), number(args[1] ?? 0), 'down'));
define('INT', 'formula.helpInt', 'INT([工时])', args => Math.floor(number(args[0] ?? 0)));
define('ABS', 'formula.helpAbs', 'ABS([差额])', args => Math.abs(number(args[0] ?? 0)));
define('MOD', 'formula.helpMod', 'MOD([序号], 2)', args => { const b = number(args[1] ?? 0); if (!b) throw new FormulaError(t('formula.cannotDivideByZero')); return number(args[0] ?? 0) % b; });
define('POWER', 'formula.helpPower', 'POWER(2, 10)', args => number(args[0] ?? 0) ** number(args[1] ?? 1));
define('CONCATENATE', 'formula.helpConcatenate', 'CONCATENATE([负责人], "：", [任务名称])', args => args.map(text).join(''));
define('CONCAT', 'formula.helpConcat', 'CONCAT([城市], [区])', args => args.map(text).join(''));
define('LEN', 'formula.helpLen', 'LEN([任务名称])', args => Array.from(text(args[0] ?? null)).length);
define('LEFT', 'formula.helpLeft', 'LEFT([编号], 3)', args => Array.from(text(args[0] ?? null)).slice(0, number(args[1] ?? 1)).join(''));
define('RIGHT', 'formula.helpRight', 'RIGHT([编号], 3)', args => { const chars = Array.from(text(args[0] ?? null)); const n = number(args[1] ?? 1); return n ? chars.slice(-n).join('') : ''; });
define('UPPER', 'formula.helpUpper', 'UPPER([代码])', args => text(args[0] ?? null).toUpperCase());
define('LOWER', 'formula.helpLower', 'LOWER([代码])', args => text(args[0] ?? null).toLowerCase());
define('TRIM', 'formula.helpTrim', 'TRIM([备注])', args => text(args[0] ?? null).trim());
define('CONTAINS', 'formula.helpContains', 'CONTAINS([标签], "设计")', args => text(args[0] ?? null).includes(text(args[1] ?? null)));
define('ISBLANK', 'formula.helpIsblank', 'ISBLANK([截止日期])', args => args[0] === null || args[0] === '');
define('VALUE', 'formula.helpValue', 'VALUE("12.5")', args => number(args[0] ?? null));
define('TEXT', 'formula.helpText', 'TEXT([预算])', args => text(args[0] ?? null));
define('TODAY', 'formula.helpToday', 'TODAY()', () => today());
define('YEAR', 'formula.helpYear', 'YEAR([截止日期])', args => +date(args[0] ?? null, 'YEAR').slice(0, 4));
define('MONTH', 'formula.helpMonth', 'MONTH([截止日期])', args => +date(args[0] ?? null, 'MONTH').slice(5, 7));
define('DAY', 'formula.helpDay', 'DAY([截止日期])', args => +date(args[0] ?? null, 'DAY').slice(8, 10));
define('WEEKDAY', 'formula.helpWeekday', 'WEEKDAY([截止日期])', args => ((new Date(toTime(date(args[0] ?? null, 'WEEKDAY'))).getUTCDay() + 6) % 7) + 1);
define('DAYS', 'formula.helpDays', 'DAYS([截止日期], TODAY())', args => (toTime(date(args[0] ?? null, 'DAYS')) - toTime(date(args[1] ?? null, 'DAYS'))) / day);
define('DATEADD', 'formula.helpDateadd', 'DATEADD([开始日期], 7)', args => fromTime(toTime(date(args[0] ?? null, 'DATEADD')) + Math.round(number(args[1] ?? 0)) * day));

export function evaluate(node: Node, read: (name: string) => FormulaValue): FormulaValue {
  switch (node.kind) {
    case 'number': case 'text': case 'bool': return node.value;
    case 'ref': return read(node.name);
    case 'unary': return node.op === '-' ? -number(evaluate(node.arg, read)) : number(evaluate(node.arg, read));
    case 'call': {
      if (node.name === 'IF') {
        const test = truthy(evaluate(node.args[0] ?? { kind: 'bool', value: false }, read));
        const branch = test ? node.args[1] : node.args[2];
        return branch ? evaluate(branch, read) : null;
      }
      return functions[node.name](node.args.map(arg => evaluate(arg, read)));
    }
    case 'binary': {
      const left = evaluate(node.left, read), right = evaluate(node.right, read);
      switch (node.op) {
        case '&': return text(left) + text(right);
        case '+':
          if (typeof left === 'string' && isoDate.test(left) && typeof right !== 'string') return fromTime(toTime(date(left, '+')) + Math.round(number(right)) * day);
          return number(left) + number(right);
        case '-':
          if (typeof left === 'string' && isoDate.test(left)) {
            const time = toTime(date(left, '-'));
            if (typeof right === 'string' && isoDate.test(right)) return (time - toTime(date(right, '-'))) / day;
            return fromTime(time - Math.round(number(right)) * day);
          }
          return number(left) - number(right);
        case '*': return number(left) * number(right);
        case '/': { const divisor = number(right); if (!divisor) throw new FormulaError(t('formula.cannotDivideByZero')); return number(left) / divisor; }
        case '%': { const divisor = number(right); if (!divisor) throw new FormulaError(t('formula.cannotDivideByZero')); return number(left) % divisor; }
        default: {
          // A number compared with text that is not a number is simply unequal, not an error.
          let a: number | string = text(left), b: number | string = text(right);
          if (typeof left === 'number' || typeof right === 'number') {
            try { [a, b] = [number(left), number(right)]; } catch { /* compare as text */ }
          }
          switch (node.op) {
            case '=': return a === b;
            case '!=': return a !== b;
            case '>': return a > b;
            case '<': return a < b;
            case '>=': return a >= b;
            default: return a <= b;
          }
        }
      }
    }
  }
}

/** Checks a formula against the current field names; returns a readable problem or null. */
export function checkFormula(source: string, names: Set<string>): string | null {
  try {
    const tree = parseFormula(source);
    for (const name of references(tree)) if (!names.has(name)) return t('formula.fieldCouldNotBeFound', { name });
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : t('formula.invalidFormula');
  }
}
