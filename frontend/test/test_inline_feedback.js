const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const root = path.join(__dirname, '../src');
const files = ts.sys.readDirectory(root, ['.tsx', '.ts', '.js', '.jsx']);
const violations = [];
for (const file of files) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
  function inspect(node) {
    if (ts.isCallExpression(node)) {
      const name = node.expression.getText(source);
      if (/^(?:(?:window|globalThis|self)\.)?(alert|confirm|prompt)$/.test(name) ||
          node.arguments[0]?.text === 'beforeunload') {
        violations.push(path.relative(root, file) + ' · ' + name);
      }
    }
    ts.forEachChild(node, inspect);
  }
  inspect(source);
}
assert.deepEqual(violations, [], 'Use inline controls instead of browser dialogs');
console.log('Inline feedback check passed across ' + files.length + ' frontend files');
