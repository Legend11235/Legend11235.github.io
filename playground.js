// UI for the tensor compiler playground. The compiler itself is in tc-compiler.js.
document.addEventListener('DOMContentLoaded', () => {
  const rootEl = document.getElementById('playground');
  if (!rootEl || !window.TensorCompiler) return;

  const { compile, formatList } = window.TensorCompiler;
  const STAGES = ['tokens', 'ast', 'mlir'];
  const EXAMPLES = [
    ['relu + transpose', 'add(relu(x1), transpose(x2, [1, 0]))'],
    ['neural net layer', 'relu(add(matmul(x, w), b))'],
    ['syntax error', 'matmul(x1)'],
    ['bad transpose', 'transpose(matmul(a, b), [0, 0])']
  ];

  const source = rootEl.querySelector('textarea');
  const form = rootEl.querySelector('form');
  const status = rootEl.querySelector('.playground-status');
  const output = rootEl.querySelector('.playground-output');
  const tabs = Array.from(rootEl.querySelectorAll('[role="tab"]'));
  let result = null;
  let stage = 'mlir';

  const formatTokens = tokens => tokens
    .map(t => `${`${t.line}:${t.col}`.padEnd(7)}${t.kind.padEnd(10)}${t.lexeme}`)
    .join('\n');

  const formatAst = root => {
    const lines = [];
    const walk = (node, lead, childLead) => {
      const detail = node.op === 'var' ? ` ${node.name}` : node.list ? ` ${formatList(node.list)}` : '';
      lines.push(`${lead}${node.op}${detail}`);
      node.args.forEach((arg, i) => {
        const last = i === node.args.length - 1;
        walk(arg, childLead + (last ? '└─ ' : '├─ '), childLead + (last ? '   ' : '│  '));
      });
    };
    walk(root, '', '');
    return lines.join('\n');
  };

  // Uses text nodes only, so nothing a visitor types is treated as HTML.
  const showMlir = text => {
    text.split(/(\btc\.\w+)/).forEach((part, i) => {
      if (i % 2 === 0) {
        output.append(part);
        return;
      }
      const op = document.createElement('span');
      op.className = 'op';
      op.textContent = part;
      output.append(op);
    });
  };

  const showStage = next => {
    stage = next;
    tabs.forEach(tab => {
      const selected = tab.dataset.stage === stage;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (selected) output.setAttribute('aria-labelledby', tab.id);
    });
    output.textContent = '';
    if (!result[stage]) output.textContent = `No output: stopped by the ${result.error.stage} error above.`;
    else if (stage === 'tokens') output.textContent = formatTokens(result.tokens);
    else if (stage === 'ast') output.textContent = formatAst(result.ast);
    else showMlir(result.mlir);
  };

  const run = () => {
    result = compile(source.value);
    status.classList.toggle('is-error', Boolean(result.error));
    status.textContent = result.error
      ? `${result.error.stage} error: ${result.error.message}`
      : 'ok: module verified';
    showStage(stage);
  };

  EXAMPLES.forEach(([label, program]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', () => {
      source.value = program;
      run();
    });
    rootEl.querySelector('.playground-examples').append(button);
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    run();
  });
  source.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    run();
  });
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => showStage(tab.dataset.stage));
    tab.addEventListener('keydown', event => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      if (!step) return;
      const next = tabs[(i + step + STAGES.length) % STAGES.length];
      showStage(next.dataset.stage);
      next.focus();
    });
  });

  source.value = EXAMPLES[0][1];
  run();
  rootEl.hidden = false;
});
