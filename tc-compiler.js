// Browser port of the tensor_compiler C++ frontend:
//   Lexer.cpp -> Parser.cpp -> MLIRGen.cpp, plus the tc dialect verifier checks
//   that programs in the language can reach.
// Error messages and MLIR output are meant to match the C++ version exactly,
// so update this file when the C++ frontend changes.
(function (root) {
  'use strict';

  const UNRANKED = 'tensor<*xf32>';
  const RANKED_2D = 'tensor<?x?xf32>';
  const INT64_MAX = 9223372036854775807n;

  class CompileError extends Error {
    // [start, end) is the source range the UI underlines
    constructor(stage, message, start, end) {
      super(message);
      this.stage = stage;
      this.start = start;
      this.end = end;
    }
  }

  // ---- Lexer ----

  const PUNCTUATION = {
    '(': 'LPAREN',
    ')': 'RPAREN',
    ',': 'COMMA',
    '[': 'LBRACKET',
    ']': 'RBRACKET'
  };

  function tokenize(source) {
    const tokens = [];
    let pos = 0;
    let line = 1;
    let col = 1;

    const advance = () => {
      const c = source[pos++];
      if (c === '\n') {
        line++;
        col = 1;
      } else {
        col++;
      }
      return c;
    };

    const scanWhile = (kind, pattern) => {
      const token = { kind, lexeme: '', line, col, start: pos };
      while (pos < source.length && pattern.test(source[pos])) token.lexeme += advance();
      token.end = pos;
      tokens.push(token);
    };

    while (pos < source.length) {
      const c = source[pos];
      if (/[ \t\n\v\f\r]/.test(c)) {
        advance();
      } else if (Object.hasOwn(PUNCTUATION, c)) {
        tokens.push({ kind: PUNCTUATION[c], lexeme: c, line, col, start: pos, end: pos + 1 });
        advance();
      } else if (/[A-Za-z_]/.test(c)) {
        scanWhile('IDENT', /[A-Za-z0-9_]/);
      } else if (/[0-9]/.test(c)) {
        scanWhile('INT_LIT', /[0-9]/);
      } else {
        const shown = String.fromCodePoint(source.codePointAt(pos));
        throw new CompileError('lexer', `Unexpected character '${shown}' at line ${line}`, pos, pos + shown.length);
      }
    }

    tokens.push({ kind: 'TOK_EOF', lexeme: '', line, col, start: pos, end: pos });
    return tokens;
  }

  // ---- Parser ----

  function parse(tokens) {
    let pos = 0;
    const peek = () => tokens[pos];
    const check = kind => peek().kind === kind;
    const fail = (message, token = peek()) => {
      throw new CompileError('parser', message, token.start, token.end);
    };

    const expect = (kind, message) => {
      const token = peek();
      if (token.kind !== kind) fail(`${message} at line ${token.line} (got '${token.lexeme}')`);
      if (token.kind !== 'TOK_EOF') pos++;
      return token;
    };

    const parseInt64 = () => {
      const token = expect('INT_LIT', 'Expected integer in list');
      const value = BigInt(token.lexeme);
      if (value > INT64_MAX) fail('stoll: out of range', token);
      return value;
    };

    const parseIntList = () => {
      const values = [];
      expect('LBRACKET', "Expected '[' to start list");
      if (!check('RBRACKET')) {
        values.push(parseInt64());
        while (check('COMMA')) {
          pos++;
          values.push(parseInt64());
        }
      }
      expect('RBRACKET', "Expected ']' to close list");
      return values;
    };

    const parseExpr = () => {
      const nameTok = expect('IDENT', 'Expected identifier');
      const name = nameTok.lexeme;
      const loc = { line: nameTok.line, col: nameTok.col };

      if (!check('LPAREN')) return { op: 'var', name, loc, args: [], start: nameTok.start, end: nameTok.end };
      pos++;

      const node = { op: name, loc, args: [], start: nameTok.start };
      if (name === 'matmul' || name === 'add') {
        node.args.push(parseExpr());
        expect('COMMA', `Expected ',' between arguments of '${name}'`);
        node.args.push(parseExpr());
      } else if (name === 'relu') {
        node.args.push(parseExpr());
      } else if (name === 'transpose' || name === 'reshape') {
        node.args.push(parseExpr());
        expect('COMMA', `Expected ',' before list in '${name}'`);
        node.list = parseIntList();
      } else {
        fail(`Unknown function '${name}' at line ${nameTok.line}`, nameTok);
      }
      node.end = expect('RPAREN', `Expected ')' to close '${name}'`).end;
      return node;
    };

    const result = parseExpr();
    if (!check('TOK_EOF')) {
      fail('Unexpected trailing tokens after expression, starting at line ' +
        `${peek().line} (got '${peek().lexeme}')`);
    }
    return result;
  }

  const formatList = list => `[${list.join(', ')}]`;

  function prettyPrint(expr) {
    if (expr.op === 'var') return expr.name;
    const parts = expr.args.map(prettyPrint);
    if (expr.list) parts.push(formatList(expr.list));
    return `${expr.op}(${parts.join(', ')})`;
  }

  // ---- MLIRGen + verifiers ----

  function verifyTranspose(perm, inputType, fail) {
    if (inputType === UNRANKED) return; // rank unknown, nothing to check
    const rank = 2;
    if (perm.length !== rank) {
      fail(`perm size must match input rank: input has rank ${rank}, perm has size ${perm.length}`);
    }
    const seen = new Set();
    for (const p of perm) {
      if (p >= BigInt(rank)) fail(`perm entry ${p} is out of range for rank ${rank}`);
      if (seen.has(p)) fail(`perm entry ${p} appears more than once`);
      seen.add(p);
    }
  }

  function mlirGen(topLevel) {
    const symbols = new Map();
    const collect = expr => {
      if (expr.op === 'var' && !symbols.has(expr.name)) {
        symbols.set(expr.name, { id: `%arg${symbols.size}`, type: UNRANKED });
      }
      expr.args.forEach(collect);
    };
    collect(topLevel);

    const body = []; // { text, node }: node is the AST node that produced the line
    let current = topLevel;
    let nextId = 0;
    const emit = (text, type) => {
      const id = `%${nextId++}`;
      body.push({ text: `    ${id} = ${text}`, node: current });
      return { id, type };
    };
    // MLIR's printer names casts %cast, %cast_0, %cast_1, ... separately from %0, %1, ...
    let casts = 0;
    const cast = (value, type) => {
      const id = casts === 0 ? '%cast' : `%cast_${casts - 1}`;
      casts++;
      body.push({ text: `    ${id} = tensor.cast ${value.id} : ${value.type} to ${type}`, node: current });
      return { id, type };
    };

    const gen = expr => {
      if (expr.op === 'var') return symbols.get(expr.name);

      const fail = message => {
        throw new CompileError('verifier',
          `loc("<input>":${expr.loc.line}:${expr.loc.col}): error: 'tc.${expr.op}' op ${message}`, expr.start, expr.end);
      };
      const [a, b] = expr.args.map(gen);
      current = expr;

      switch (expr.op) {
        case 'matmul': {
          const lhs = cast(a, RANKED_2D);
          const rhs = cast(b, RANKED_2D);
          return emit(`tc.matmul ${lhs.id}, ${rhs.id} : ${RANKED_2D}, ${RANKED_2D} -> ${RANKED_2D}`, RANKED_2D);
        }
        case 'add': // ranked and unranked operands are compatible; the result takes the lhs type
          return emit(`tc.add ${a.id}, ${b.id} : ${a.type}`, a.type);
        case 'relu':
          return emit(`tc.relu ${a.id} : ${a.type}`, a.type);
        case 'transpose':
          verifyTranspose(expr.list, a.type, fail);
          // falls through
        default:
          return emit(`tc.${expr.op} ${a.id}, ${formatList(expr.list)} : ${a.type} -> ${UNRANKED}`, UNRANKED);
      }
    };

    let result = gen(topLevel);
    if (result.type !== UNRANKED) result = cast(result, UNRANKED);

    const args = [...symbols.values()].map(s => `${s.id}: ${s.type}`).join(', ');
    const line = text => ({ text, node: null });
    return {
      inputs: [...symbols.keys()],
      lines: [
        line('module {'),
        line(`  func.func @main(${args}) -> ${UNRANKED} {`),
        ...body,
        line(`    return ${result.id} : ${UNRANKED}`),
        line('  }'),
        line('}')
      ]
    };
  }

  // Runs every stage and keeps whatever succeeded before an error.
  function compile(source) {
    const out = { tokens: null, ast: null, mlir: null, lines: null, inputs: null, error: null };
    try {
      out.tokens = tokenize(source);
      out.ast = parse(out.tokens);
      Object.assign(out, mlirGen(out.ast));
      out.mlir = out.lines.map(l => l.text).join('\n');
    } catch (err) {
      if (!(err instanceof CompileError)) throw err;
      out.error = { stage: err.stage, message: err.message, start: err.start, end: err.end };
    }
    return out;
  }

  const api = { compile, prettyPrint, formatList };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TensorCompiler = api;
})(globalThis);
