// Fixes common JS-ish JSON mistakes: unquoted keys, single-quoted strings,
// trailing commas, and // or /* */ comments. Preserves string contents intact.
// Pass a Set as `fixes` to learn which kinds of fix were applied.
function sanitizeJson(input, fixes) {
  const note = (kind) => fixes?.add(kind);
  let out = '';
  let i = 0;
  const n = input.length;
  const isIdStart = (c) => /[A-Za-z_$]/.test(c);
  const isIdPart = (c) => /[A-Za-z0-9_$]/.test(c);

  while (i < n) {
    const c = input[i];

    if (c === '"') {
      out += c;
      i++;
      while (i < n) {
        const ch = input[i];
        out += ch;
        if (ch === '\\' && i + 1 < n) {
          out += input[i + 1];
          i += 2;
          continue;
        }
        i++;
        if (ch === '"') break;
      }
      continue;
    }

    if (c === "'") {
      note('single quotes');
      out += '"';
      i++;
      while (i < n) {
        const ch = input[i];
        if (ch === '\\' && i + 1 < n) {
          const nx = input[i + 1];
          out += nx === "'" ? "'" : '\\' + nx;
          i += 2;
          continue;
        }
        if (ch === "'") {
          out += '"';
          i++;
          break;
        }
        if (ch === '"') out += '\\"';
        else out += ch;
        i++;
      }
      continue;
    }

    if (c === '/' && input[i + 1] === '/') {
      note('comments');
      while (i < n && input[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && input[i + 1] === '*') {
      note('comments');
      i += 2;
      while (i < n && !(input[i] === '*' && input[i + 1] === '/')) i++;
      i += 2;
      continue;
    }

    if (isIdStart(c)) {
      let j = i;
      while (j < n && isIdPart(input[j])) j++;
      const ident = input.slice(i, j);
      let k = j;
      while (k < n && /\s/.test(input[k])) k++;
      const isKey = input[k] === ':' && ident !== 'true' && ident !== 'false' && ident !== 'null';
      if (isKey) note('unquoted keys');
      out += isKey ? `"${ident}"` : ident;
      i = j;
      continue;
    }

    // Trailing comma: drop it when the next token (past whitespace and
    // comments) closes the object/array. Done here, not with a regex over the
    // output, so a "," followed by "]" inside a string is left alone.
    if (c === ',') {
      let k = i + 1;
      for (;;) {
        while (k < n && /\s/.test(input[k])) k++;
        if (input[k] === '/' && input[k + 1] === '/') {
          while (k < n && input[k] !== '\n') k++;
        } else if (input[k] === '/' && input[k + 1] === '*') {
          const end = input.indexOf('*/', k + 2);
          k = end === -1 ? n : end + 2;
        } else break;
      }
      if (input[k] === '}' || input[k] === ']') {
        note('trailing commas');
        i++;
        continue;
      }
    }

    out += c;
    i++;
  }

  return out;
}

// Returns { value, text, fixed, fixes } or throws the original error.
// `fixes` lists what was repaired, e.g. ['comments', 'trailing commas'].
function tolerantParse(raw) {
  try {
    const value = JSON.parse(raw);
    return { value, text: raw, fixed: false, fixes: [] };
  } catch (originalErr) {
    const fixes = new Set();
    const sanitized = sanitizeJson(raw, fixes);
    try {
      const value = JSON.parse(sanitized);
      return { value, text: sanitized, fixed: true, fixes: [...fixes] };
    } catch (_) {
      throw originalErr;
    }
  }
}
