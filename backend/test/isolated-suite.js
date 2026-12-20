// Every entry point uses a fresh copy. Never import application code in this process.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const suites = {
  dialogue: 'dialogue.test.js', tabs: 'test_account_tabs.ts', studio: 'test_studio_v2.ts', parser: 'test_parser.js', chatgpt: 'workforce-chatgpt.test.js',
  'status-sync': 'workforce-status-sync.test.js', qa: 'test_security_and_qa.ts',
  phase1: 'test_phase1_security.ts', phase2: 'test_phase2_cue_validation.ts',
  phase4: 'test_phase4_router_ws_chatgpt.ts', phase6: 'test_phase6_low_priority.ts',
  workforce: 'test_workforce.ts', detection: 'test_account_detection.ts', recovery: 'test_recovery_v3.ts',
  v3: 'test_studio_v3.ts', universal: 'test_universal.ts', v4:'test_v4.ts', v5:'test_v5.ts', v52:'test_v52.ts', v6:'test_v6.ts', v7:'test_v7.ts'
};
const requested = process.argv.slice(2).map(key => key === 'v2' ? 'studio' : key);
if (requested.some(key => !Object.hasOwn(suites,key))) throw Error('Unknown test suite');
const root = fs.realpathSync(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'studio-suite-')));
const backend = path.join(root, 'backend');
const source = path.resolve(__dirname, '..');
const token = randomUUID();
try {
  fs.writeFileSync(path.join(root,'.suite'),token,{flag:'wx',mode:0o600});
  for (const dir of [backend,path.join(root,'data'),path.join(backend,'data')]) fs.mkdirSync(dir);
  const copy = (from,to) => fs.cpSync(from,to,{recursive:true,filter: file => {
    if (fs.lstatSync(file).isSymbolicLink()) throw Error('Unexpected symlink in test inputs');
    return true;
  }});
  for (const item of ['scripts','examples']) copy(path.join(source,'..',item),path.join(root,item));
  for (const item of ['src','test','package.json','tsconfig.json','scripts','benchmark']) {
    if (fs.existsSync(path.join(source,item))) copy(path.join(source,item),path.join(backend,item));
  }
  fs.symlinkSync(path.join(source,'node_modules'),path.join(backend,'node_modules'),'dir');
  const env = {...process.env, NODE_ENV:'test', STUDIO_DISABLE_AUTO_MONITOR:'true',
    STUDIO_TEST_ROOT:root, STUDIO_TEST_TOKEN:token, ALLOW_HOME_MEDIA_DIRS:'false',
    ALLOWED_MEDIA_DIRS:'', ALLOWED_OUTPUT_DIRS:'', STUDIO_PERSIST_SESSIONS:'false'};
  for (const key of ['STUDIO_SESSION_STATE_PATH','STUDIO_AUTH_TOKEN','API_AUTH_TOKEN','INIT_CWD']) delete env[key];
  for (const key of requested.length ? requested : Object.keys(suites)) {
    const file = suites[key];
    const args = file.endsWith('.ts') ? ['-r','ts-node/register/transpile-only'] : [];
    const run = spawnSync(process.execPath,[...args,'test/'+file],{cwd:backend,stdio:'inherit',env});
    if (run.status !== 0) { process.exitCode = run.status ?? 1; break; }
  }
} finally {
  fs.rmSync(root,{recursive:true,force:true});
}
