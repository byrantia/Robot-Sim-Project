// A small YAML reader for the YAML that Open-RMF tools write (traffic-editor, rmf_site, building_map_tools, fleet
// configs): block mappings and sequences (also "- key: value" and "- - x"), flow collections ([ ... ], { ... }, which
// may run over several lines), quoted and plain scalars, comments, one document. It throws (with the line number) on
// what it does not read (anchors, aliases, tags, block scalars | and >, several documents) instead of guessing.
// Scalars follow the YAML 1.2 core schema: null, true / false, integers, floats (.inf, .nan), else strings.

class YamlError extends Error {}

function parseYaml(text) {
  const src = String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  const lines = [];   // { n (line number), ind (indent), s (text without indent and comment) }
  let docs = 0;
  for (let i = 0; i < src.length; i++) {
    const raw = src[i];
    if (/^%/.test(raw)) throw new YamlError(`YAML line ${i + 1}: directives (%) are not supported.`);
    if (/^---(\s|$)/.test(raw)) { if (++docs > 1 || lines.length) throw new YamlError(`YAML line ${i + 1}: only one document is supported.`); continue; }
    if (/^\.\.\.(\s|$)/.test(raw)) break;
    const s = stripComment(raw);
    if (!s.trim()) continue;
    const ind = s.match(/^ */)[0].length;
    if (s[ind] === '\t') throw new YamlError(`YAML line ${i + 1}: tabs are not allowed for indentation.`);
    lines.push({ n: i + 1, ind, s: s.slice(ind).trimEnd() });
  }
  if (!lines.length) return null;
  const p = { lines, i: 0 };
  const v = block(p, lines[0].ind);
  if (p.i < lines.length) throw new YamlError(`YAML line ${lines[p.i].n}: unexpected indentation.`);
  return v;
}

// the line without a comment (# at the start or after a space, outside quotes)
function stripComment(line) {
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '\\' && q === '"') i++; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { if (i === 0 || /[\s\[{,:-]/.test(line[i - 1])) q = c; continue; }
    if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

// a plain key may hold "#" (Open-RMF level names such as 0#0#L1): comments, which need a space before the "#", are
// already removed from the line
const KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s"'\[\]{},#&*!|>%@`-].*?|-[^\s#].*?)\s*:(?:\s+|$)/;

// the node that starts at the current line, indented by ind
function block(p, ind) {
  const L = p.lines[p.i];
  if (!L || L.ind < ind) return null;
  if (L.s === '-' || L.s.startsWith('- ')) return seq(p, L.ind);
  if (KEY.test(L.s) && !/^[\[{]/.test(L.s)) return map(p, L.ind);
  p.i++;
  return value(p, L.s, L);
}

function seq(p, ind) {
  const out = [];
  while (p.i < p.lines.length) {
    const L = p.lines[p.i];
    if (L.ind < ind) break;
    if (L.ind > ind) throw new YamlError(`YAML line ${L.n}: unexpected indentation.`);
    if (!(L.s === '-' || L.s.startsWith('- '))) break;
    const rest = L.s.slice(1).replace(/^ +/, '');
    if (!rest) {   // "-" then the item on the lines below
      p.i++;
      const nx = p.lines[p.i];
      out.push(nx && nx.ind > ind ? block(p, nx.ind) : null);
      continue;
    }
    // "- something": read it as if it started a line at its own column ("- a: 1" begins a mapping, "- - x" a sequence)
    const col = L.ind + (L.s.length - rest.length);
    p.lines[p.i] = { n: L.n, ind: col, s: rest };
    out.push(block(p, col));
  }
  return out;
}

function map(p, ind) {
  const out = {};
  while (p.i < p.lines.length) {
    const L = p.lines[p.i];
    if (L.ind < ind) break;
    if (L.ind > ind) throw new YamlError(`YAML line ${L.n}: unexpected indentation.`);
    const m = L.s.match(KEY);
    if (!m) { if (L.s === '-' || L.s.startsWith('- ')) break; throw new YamlError(`YAML line ${L.n}: expected "key: value".`); }
    const key = String(scalar(m[1], L, true));
    if (Object.prototype.hasOwnProperty.call(out, key)) throw new YamlError(`YAML line ${L.n}: the key "${key}" appears twice.`);
    const rest = L.s.slice(m[0].length);
    p.i++;
    if (rest) { out[key] = value(p, rest, L); continue; }
    const nx = p.lines[p.i];
    if (nx && nx.ind > ind) out[key] = block(p, nx.ind);
    else if (nx && nx.ind === ind && (nx.s === '-' || nx.s.startsWith('- '))) out[key] = seq(p, ind);   // "key:" then "- item" at the same indent
    else out[key] = null;
  }
  return out;
}

// a value written on one line (a flow collection may go on over the following lines)
function value(p, s, L) {
  if (/^[&*]/.test(s)) throw new YamlError(`YAML line ${L.n}: anchors and aliases are not supported.`);
  if (/^!/.test(s)) throw new YamlError(`YAML line ${L.n}: tags are not supported.`);
  if (/^[|>]/.test(s)) throw new YamlError(`YAML line ${L.n}: block scalars (| and >) are not supported.`);
  if (s[0] === '[' || s[0] === '{') {
    let text = s;
    while (!balanced(text)) {
      if (p.i >= p.lines.length) throw new YamlError(`YAML line ${L.n}: a [ or { is not closed.`);
      text += ' ' + p.lines[p.i++].s;
    }
    const f = { s: text, i: 0, L };
    const v = flow(f);
    ws(f);
    if (f.i < f.s.length) throw new YamlError(`YAML line ${L.n}: unexpected "${f.s.slice(f.i, f.i + 10)}" after a flow collection.`);
    return v;
  }
  return scalar(s, L);
}

function balanced(s) {
  let d = 0, q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '\\' && q === '"') i++; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'") q = c;
    else if (c === '[' || c === '{') d++;
    else if (c === ']' || c === '}') d--;
  }
  return d <= 0 && !q;
}

const ws = (f) => { while (f.i < f.s.length && /\s/.test(f.s[f.i])) f.i++; };
function flow(f) {
  ws(f);
  const c = f.s[f.i];
  if (c === '[') {
    f.i++; const out = [];
    for (;;) {
      ws(f);
      if (f.s[f.i] === ']') { f.i++; return out; }
      out.push(flow(f)); ws(f);
      if (f.s[f.i] === ',') { f.i++; continue; }
      if (f.s[f.i] === ']') { f.i++; return out; }
      throw new YamlError(`YAML line ${f.L.n}: expected , or ] in a flow sequence.`);
    }
  }
  if (c === '{') {
    f.i++; const out = {};
    for (;;) {
      ws(f);
      if (f.s[f.i] === '}') { f.i++; return out; }
      const k = String(flowScalar(f, true)); ws(f);
      if (f.s[f.i] !== ':') throw new YamlError(`YAML line ${f.L.n}: expected : after "${k}" in a flow mapping.`);
      f.i++; ws(f);
      out[k] = f.s[f.i] === ',' || f.s[f.i] === '}' ? null : flow(f); ws(f);
      if (f.s[f.i] === ',') { f.i++; continue; }
      if (f.s[f.i] === '}') { f.i++; return out; }
      throw new YamlError(`YAML line ${f.L.n}: expected , or } in a flow mapping.`);
    }
  }
  return flowScalar(f, false);
}
function flowScalar(f, isKey) {
  const c = f.s[f.i];
  if (c === '"' || c === "'") {
    let j = f.i + 1;
    for (; j < f.s.length; j++) { if (c === '"' && f.s[j] === '\\') { j++; continue; } if (f.s[j] === c) { if (c === "'" && f.s[j + 1] === "'") { j++; continue; } break; } }
    if (j >= f.s.length) throw new YamlError(`YAML line ${f.L.n}: a quoted string is not closed.`);
    const raw = f.s.slice(f.i, j + 1); f.i = j + 1;
    return scalar(raw, f.L);
  }
  if (c === '&' || c === '*' || c === '!') throw new YamlError(`YAML line ${f.L.n}: anchors, aliases and tags are not supported.`);
  let j = f.i;
  while (j < f.s.length && !/[,\]}]/.test(f.s[j]) && !(isKey && f.s[j] === ':' && /[\s,\]}]|$/.test(f.s[j + 1] || ''))) j++;
  const raw = f.s.slice(f.i, j).trim(); f.i = j;
  return scalar(raw, f.L, isKey);
}

function scalar(s, L, isKey) {
  s = s.trim();
  if (s[0] === '"') {
    if (s.length < 2 || s[s.length - 1] !== '"') throw new YamlError(`YAML line ${L.n}: a quoted string is not closed.`);
    try { return JSON.parse(s.replace(/\\x([0-9a-fA-F]{2})/g, '\\u00$1').replace(/\\([0 abefnrtv\/])/g, (m, c) => ({ 0: '\\u0000', ' ': ' ', a: '\\u0007', b: '\\b', e: '\\u001b', f: '\\f', n: '\\n', r: '\\r', t: '\\t', v: '\\u000b', '/': '/' }[c]))); }
    catch { throw new YamlError(`YAML line ${L.n}: cannot read the string ${s.slice(0, 40)}.`); }
  }
  if (s[0] === "'") {
    if (s.length < 2 || s[s.length - 1] !== "'") throw new YamlError(`YAML line ${L.n}: a quoted string is not closed.`);
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (isKey) return s;
  if (s === '' || s === '~' || /^(null|Null|NULL)$/.test(s)) return null;
  if (/^(true|True|TRUE)$/.test(s)) return true;
  if (/^(false|False|FALSE)$/.test(s)) return false;
  if (/^[-+]?\d+$/.test(s)) return Number(s);
  if (/^0x[0-9a-fA-F]+$/.test(s)) return parseInt(s.slice(2), 16);
  if (/^0o[0-7]+$/.test(s)) return parseInt(s.slice(2), 8);
  if (/^[-+]?(\.\d+|\d+(\.\d*)?)([eE][-+]?\d+)?$/.test(s)) return Number(s);
  if (/^[-+]?\.(inf|Inf|INF)$/.test(s)) return s[0] === '-' ? -Infinity : Infinity;
  if (/^\.(nan|NaN|NAN)$/.test(s)) return NaN;
  return s;
}

module.exports = { parseYaml, YamlError };
