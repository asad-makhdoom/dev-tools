export const NAME = '[A-Za-z_$][\\w$]*';
export const ENV = '(?:process\\.env|import\\.meta\\.env)';

const COMMENT = /\/\/.*|\/\*[\s\S]*?\*\//y;
const STRING = /'(?:\\[\s\S]|[^'\\\n])*'|"(?:\\[\s\S]|[^"\\\n])*"/y;
const REGEX = /\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\[\n])+\//y;
// A slash after one of these starts a regex; anywhere else it divides or closes a JSX tag.
const BEFORE_REGEX = /(?:^|[(,=:[!&|?{;+*%~^-]|=>|\b(?:return|typeof|case|in|of|void|delete|throw|await|yield))\s*$/;

/**
 * Blank out comments, keeping every other character at the same position.
 * With `strings`, also blank the text inside quotes and templates.
 */
export function blankComments(source, { strings = false } = {}) {
  let out = '';
  let i = 0;
  let inTemplate = false;
  // One entry per open template expression: how many braces are open inside it.
  const expressions = [];

  const match = (pattern) => {
    pattern.lastIndex = i;
    return pattern.exec(source)?.[0];
  };
  const keep = (text) => {
    out += text;
    i += text.length;
  };
  const blank = (text) => {
    out += text.replace(/[^\r\n]/g, ' ');
    i += text.length;
  };
  const keepText = strings ? blank : keep;

  while (i < source.length) {
    const char = source[i];
    if (inTemplate) {
      if (char === '\\') {
        keepText(source.slice(i, i + 2));
      } else if (source.startsWith('${', i)) {
        expressions.push(0);
        inTemplate = false;
        keep('${');
      } else {
        if (char === '`') inTemplate = false;
        (inTemplate ? keepText : keep)(char);
      }
    } else if (char === '/') {
      // The colon check keeps URLs in JSX text, such as <p>https://example.com</p>.
      const isUrl = source[i + 1] === '/' && source[i - 1] === ':';
      const comment = isUrl ? undefined : match(COMMENT);
      if (comment) {
        blank(comment);
      } else {
        keep((!isUrl && BEFORE_REGEX.test(out.slice(-200)) && match(REGEX)) || (isUrl ? '//' : char));
      }
    } else if (char === "'" || char === '"') {
      const string = match(STRING); // a lone quote is an apostrophe in JSX text
      keep(char);
      if (string) {
        keepText(string.slice(1, -1));
        keep(char);
      }
    } else {
      if (char === '`') {
        inTemplate = true;
      } else if (expressions.length && char === '{') {
        expressions[expressions.length - 1]++;
      } else if (expressions.length && char === '}' && expressions[expressions.length - 1]-- === 0) {
        expressions.pop();
        inTemplate = true;
      }
      keep(char);
    }
  }
  return out;
}

/**
 * Index of the first character in `stops` that isn't nested in brackets, a string
 * or a template, or of the bracket that closes the surrounding code.
 */
export function skipTo(code, start, stops, open = '([{', close = ')]}') {
  let depth = 0;
  let i = start;
  while (i < code.length) {
    const char = code[i];
    if (depth === 0 && (stops.includes(char) || close.includes(char))) return i;
    if (open.includes(char)) depth++;
    else if (close.includes(char)) depth--;
    if (char === '`') {
      i++;
      while (i < code.length && code[i] !== '`') {
        if (code.startsWith('${', i)) i = skipTo(code, i + 2, '');
        else if (code[i] === '\\') i++;
        i++;
      }
    } else if (char === "'" || char === '"') {
      STRING.lastIndex = i;
      i += (STRING.exec(code)?.[0].length ?? 1) - 1;
    }
    i++;
  }
  return i;
}

export function skipSpace(code, i) {
  while (/\s/.test(code[i] ?? '')) i++;
  return i;
}
