import { readFileSync, statSync } from 'fs';
import { importReport } from '../src/projects/benchmark';
try {
  const file = process.argv[2];
  if (!file || !statSync(file).isFile() || statSync(file).size > 32000000)
    throw Error('Expected a JSON file up to 32 MB');
  const result = importReport(JSON.parse(readFileSync(file, 'utf8')));
  console.log(JSON.stringify(result, null, 2));
} catch (err) {
  console.error(err instanceof SyntaxError ? 'Invalid JSON' : err.message);
  process.exitCode = 1;
}
