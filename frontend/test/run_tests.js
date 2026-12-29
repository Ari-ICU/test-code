const fs = require('fs');
const path = require('path');
const Module = require('module');
const ts = require('typescript');

const frontendRoot = path.resolve(__dirname, '..');
const srcRoot = path.join(frontendRoot, 'src');

// Support @/ path alias
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request.startsWith('@/')) {
    const mapped = path.join(srcRoot, request.slice(2));
    return origResolve.call(this, mapped, parent, isMain, options);
  }
  return origResolve.call(this, request, parent, isMain, options);
};

// On-the-fly TypeScript/TSX compiler hook for Node test execution
function compileTs(mod, filename) {
  const source = fs.readFileSync(filename, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
      allowSyntheticDefaultImports: true
    }
  });
  mod._compile(outputText, filename);
}

require.extensions['.ts'] = compileTs;
require.extensions['.tsx'] = compileTs;

require('./test_inline_feedback.js');
require('./test_timeline.ts');
require('./test_workforce_panel.tsx');
const { runSubtitleAutosaveTests } = require('./test_subtitle_autosave.ts');
runSubtitleAutosaveTests()
  .then(() => {
    require('./test_workforce_office_scene.tsx');
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
require('./test_accounts.tsx');
require('./test_pinyin.tsx');
require('./test_recap_voice.tsx');
require('./test_continuity_notice.ts');
