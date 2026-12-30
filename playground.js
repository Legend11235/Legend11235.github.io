// UI for the tensor compiler playground. The compiler itself is in tc-compiler.js.
document.addEventListener('DOMContentLoaded', () => {
  const rootEl = document.getElementById('playground');
  if (!rootEl || !window.TensorCompiler) return;

  const { compile, formatList } = window.TensorCompiler;
  const EXAMPLES = [
    ['neural net layer', 'relu(add(matmul(x, w), b))'],
    ['two layers', 'relu(add(matmul(relu(add(matmul(x, w1), b1)), w2), b2))'],
    ['attention scores', 'matmul(q, transpose(k, [1, 0]))'],
    ['typo', 'relu(matmul(x w))'],
    ['bad transpose', 'transpose(matmul(a, b), [0, 0])']
  ];
  const ABOUT = {
    matmul: 'multiplies two matrices, the core of every neural network layer. The casts tell MLIR that both inputs are 2D.',
    add: 'adds two tensors, element by element.',
    relu: 'keeps positive values and turns negative ones into 0.',
    transpose: 'reorders the dimensions of a tensor. [1, 0] swaps rows and columns.',
    reshape: 'changes the shape of a tensor but keeps the same values.'
  };
  const HINT = 'Verified. Hover over or tap any piece below to follow it through every stage.';

  const find = selector => rootEl.querySelector(selector);
  const source = find('textarea');
  const colors = find('.editor-colors');
  const inspector = find('.inspector');
  const panes = {
    tokens: find('.stage-tokens .stage-body'),
    ast: find('.stage-ast .stage-body'),
    mlir: find('.stage-mlir .stage-body')
  };
  let result = null;
  let nodes = []; // every AST node, parents before children
  let links = []; // { el, matches(node) } for each piece that can light up
  let clock = 0; // ms offset of the next item in the Run animation

  // Everything is built from text nodes, so nothing a visitor types is treated as HTML.
  const make = (tag, className, text) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const makeSvg = (tag, attrs) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.entries(attrs).forEach(([name, value]) => el.setAttribute(name, value));
    return el;
  };
  const step = (el, ms) => {
    el.classList.add('step');
    el.style.setProperty('--at', Math.round(clock));
    clock += ms;
  };

  const contains = (node, start, end) => node.start <= start && end <= node.end;
  const innermost = (start, end) => nodes.filter(n => contains(n, start, end)).pop() || null;

  const tokenClass = (token, next) => {
    if (token.kind === 'INT_LIT') return 'is-number';
    if (token.kind !== 'IDENT') return 'is-quiet';
    return next && next.kind === 'LPAREN' ? 'is-op' : 'is-input';
  };

  const showSource = () => {
    const text = source.value;
    const { tokens, error } = result;
    colors.textContent = '';
    let pos = 0;
    const add = (start, end, className) => {
      if (start === end) return;
      const span = make('span', className, text.slice(start, end));
      if (error && start < error.end && end > error.start) span.classList.add('is-error');
      colors.append(span);
      links.push({ el: span, matches: node => contains(node, start, end) });
    };
    (tokens || []).forEach((token, i) => {
      add(pos, token.start, '');
      add(token.start, token.end, tokenClass(token, tokens[i + 1]));
      pos = token.end;
    });
    if (!tokens) {
      add(0, error.start, '');
      add(error.start, error.end, '');
      pos = error.end;
    }
    add(pos, text.length, '');
    // An error at the very end has no text to underline, so give it a space.
    if (error && error.start === error.end) colors.append(make('span', 'is-error', '\u00a0\u00a0'));
    colors.append('\u200b'); // keeps the height right after a trailing newline
  };

  const showTokens = () => {
    const { tokens } = result;
    const pace = Math.min(45, 700 / tokens.length);
    tokens.forEach((token, i) => {
      const end = token.kind === 'TOK_EOF';
      const chip = make('span', `token ${tokenClass(token, tokens[i + 1])}`, end ? 'end' : token.lexeme);
      chip.append(make('small', '', token.kind));
      step(chip, pace);
      panes.tokens.append(chip);
      if (end) return;
      chip.node = innermost(token.start, token.end);
      links.push({ el: chip, matches: node => contains(node, token.start, token.end) });
    });
  };

  const showAst = () => {
    const GAP = 18;
    const ROW = 66;
    const BOX = 32;
    const pace = Math.min(110, 900 / nodes.length);
    const label = node => node.op === 'var' ? node.name : node.op + (node.list ? ` ${formatList(node.list)}` : '');
    const boxWidth = node => label(node).length * 8.6 + 22;
    const measure = node => {
      const inner = node.args.reduce((sum, arg) => sum + measure(arg), GAP * (node.args.length - 1));
      return (node.width = Math.max(boxWidth(node), inner));
    };
    const edges = [];
    const boxes = [];
    let depth = 0;
    const place = (node, left, level) => {
      depth = Math.max(depth, level);
      const x = left + node.width / 2;
      const y = 2 + level * ROW;
      const w = boxWidth(node);
      const box = makeSvg('g', {
        class: node.op === 'var' ? 'is-input' : 'is-op', tabindex: 0, role: 'button', 'aria-label': `Explain ${label(node)}`
      });
      const text = makeSvg('text', { x, y: y + BOX / 2 });
      text.textContent = label(node);
      box.append(makeSvg('rect', { x: x - w / 2, y, width: w, height: BOX }), text);
      box.node = node;
      step(box, pace);
      boxes.push(box);
      links.push({ el: box, matches: other => other === node });

      const inner = node.args.reduce((sum, arg) => sum + arg.width, GAP * (node.args.length - 1));
      let childLeft = x - inner / 2;
      node.args.forEach(arg => {
        const childX = childLeft + arg.width / 2;
        const top = y + BOX;
        const edge = makeSvg('path', { d: `M${x} ${top}C${x} ${top + 18} ${childX} ${y + ROW - 18} ${childX} ${y + ROW}` });
        step(edge, 0);
        edges.push(edge);
        place(arg, childLeft, level + 1);
        childLeft += arg.width + GAP;
      });
    };
    const width = measure(result.ast) + 4;
    place(result.ast, 2, 0);
    const height = depth * ROW + BOX + 4;
    const svg = makeSvg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'group', 'aria-label': 'Syntax tree' });
    svg.append(...edges, ...boxes);
    panes.ast.append(svg);
  };

  const showMlir = () => {
    const pace = Math.min(90, 900 / result.lines.length);
    result.lines.forEach(({ text, node }) => {
      const line = make('div', 'mlir-line');
      line.style.setProperty('--indent', text.search(/\S/));
      line.node = node;
      text.trim().split(/(%\w+|tc\.\w+|tensor<[^>]*>|\[[^\]]*\])/).forEach((part, i) => {
        if (i % 2 === 0) {
          line.append(part);
          return;
        }
        const arg = part.match(/^%arg(\d+)$/);
        const className = part.startsWith('tc.') ? 'is-op' : arg ? 'is-input'
          : part.startsWith('[') ? 'is-number' : part.startsWith('tensor') ? 'is-quiet' : '';
        const span = make('span', className, part);
        if (arg) {
          const name = result.inputs[arg[1]];
          span.node = nodes.find(n => n.op === 'var' && n.name === name);
          links.push({ el: span, matches: other => other.op === 'var' && other.name === name });
        }
        line.append(span);
      });
      step(line, pace);
      panes.mlir.append(line);
      if (node) links.push({ el: line, matches: other => other === node });
    });
  };

  const say = (text, isError) => {
    inspector.classList.toggle('is-error', Boolean(isError));
    if (inspector.textContent !== text) inspector.textContent = text;
  };

  const highlight = node => {
    links.forEach(link => link.el.classList.toggle('is-linked', Boolean(node) && link.matches(node)));
    if (result.error) return; // keep the error message on screen
    if (!node) say(HINT);
    else if (node.op === 'var') {
      say(`${node.name} is an input tensor. In the MLIR it becomes %arg${result.inputs.indexOf(node.name)}, an argument of the function.`);
    } else say(`${node.op} ${ABOUT[node.op]}`);
  };

  const update = () => {
    result = compile(source.value);
    nodes = [];
    links = [];
    clock = 0;
    const collect = node => {
      nodes.push(node);
      node.args.forEach(collect);
    };
    if (result.ast) collect(result.ast);

    showSource();
    [['tokens', result.tokens, showTokens], ['ast', result.ast, showAst], ['mlir', result.lines, showMlir]]
      .forEach(([name, output, show]) => {
        panes[name].textContent = '';
        panes[name].parentElement.classList.toggle('is-blocked', !output);
        if (output) show();
        else panes[name].append(make('span', 'is-quiet', 'Waiting for the error above to be fixed.'));
        clock += 150;
      });

    if (result.error) say(`${result.error.stage} error: ${result.error.message}`, true);
    else say(HINT);
    rootEl.querySelectorAll('.examples button').forEach(button => {
      button.setAttribute('aria-pressed', String(button.program === source.value));
    });
  };

  const run = () => {
    rootEl.classList.remove('is-playing');
    update();
    void rootEl.offsetWidth; // restarts the animation
    rootEl.classList.add('is-playing');
  };

  EXAMPLES.forEach(([label, program]) => {
    const button = make('button', '', label);
    button.type = 'button';
    button.program = program;
    button.addEventListener('click', () => {
      source.value = program;
      run();
    });
    find('.examples').append(button);
  });

  source.addEventListener('input', () => {
    rootEl.classList.remove('is-playing');
    update();
  });
  source.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    run();
  });
  find('form').addEventListener('submit', event => {
    event.preventDefault();
    run();
  });

  const stages = find('.stages');
  const follow = event => {
    let el = event.target;
    while (el !== stages && !el.node) el = el.parentNode;
    highlight(el.node || null);
  };
  stages.addEventListener('pointerover', follow);
  stages.addEventListener('focusin', follow);
  stages.addEventListener('click', follow);
  stages.addEventListener('focusout', () => highlight(null));
  stages.addEventListener('pointerleave', event => {
    if (event.pointerType === 'mouse') highlight(null); // a tap stays highlighted
  });

  source.value = EXAMPLES[0][1];
  rootEl.hidden = false;
  run();
});
