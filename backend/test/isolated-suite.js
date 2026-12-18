// Integration fixtures resolve paths relative to __dirname. Give them a fresh
// data tree, with no access through those paths to real jobs or Chrome profiles.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const suites = {
  "v2": "ts-node -T test/test_studio_v2.ts",
  "parser": "node test/test_parser.js",
  "chatgpt": "node --test test/workforce-chatgpt.test.js",
  "status-sync": "node --test test/workforce-status-sync.test.js",
  "qa": "ts-node -T test/test_security_and_qa.ts",
  "phase1": "ts-node -T test/test_phase1_security.ts",
  "phase2": "ts-node -T test/test_phase2_cue_validation.ts",
  "phase4": "ts-node -T test/test_phase4_router_ws_chatgpt.ts",
  "phase6": "ts-node -T test/test_phase6_low_priority.ts",
  "workforce": "ts-node -T test/test_workforce.ts",
  "detection": "ts-node -T test/test_account_detection.ts"
};
const selected = process.argv[2];
if (selected && !Object.hasOwn(suites, selected)) throw new Error('Unknown test suite');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'studio-suite-'));
const backend = path.join(root, 'backend');
const source = path.resolve(__dirname, '..');
try {
  fs.mkdirSync(backend);
  fs.cpSync(path.join(source, '..', 'scripts'), path.join(root, 'scripts'), {recursive:true});
  fs.cpSync(path.join(source, '..', 'examples'), path.join(root, 'examples'), {recursive:true});
  for (const item of ['src', 'test', 'package.json', 'tsconfig.json', 'scripts']) {
    fs.cpSync(path.join(source, item), path.join(backend, item), {recursive: true});
  }
  fs.symlinkSync(path.join(source, 'node_modules'), path.join(backend, 'node_modules'), 'dir');
  // The unwrapped command only exists in the temporary copy.
  const manifest = path.join(backend, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  pkg.scripts['test:local'] = selected ? suites[selected] : Object.values(suites).join(' && ');
  fs.writeFileSync(manifest, JSON.stringify(pkg));
  const run = spawnSync('npm', ['run', 'test:local'], {
    cwd: backend, stdio: 'inherit', env: {...process.env, STUDIO_DISABLE_AUTO_MONITOR: 'true'}
  });
  process.exitCode = run.status ?? 1;
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
