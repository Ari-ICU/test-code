// Run before any application imports. An environment flag alone is insufficient.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const root = fs.realpathSync(path.resolve(__dirname, '../..'));
const token = process.env.STUDIO_TEST_TOKEN;
const deny = () => { throw new Error('Refusing unisolated tests. Use npm --prefix backend test or a test:* script.'); };
if (!token || process.env.STUDIO_TEST_ROOT !== root ||
    path.dirname(root) !== fs.realpathSync(os.tmpdir()) || !/^studio-suite-\w{6}$/.test(path.basename(root)) ||
    fs.realpathSync(process.cwd()) !== path.join(root,'backend') ||
    fs.readFileSync(path.join(root,'.suite'), 'utf8') !== token) deny();
for (const dir of ['data','backend/data']) {
  const local = path.join(root,dir);
  if (fs.realpathSync(local) !== local) deny();
}
