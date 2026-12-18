// Score independently annotated meaning judgments against a frozen reference set.
// An omitted or uncertain decision never earns credit.
function evaluateMeaning(fixtures, decisions, includeProvisional = false) {
  const results = [];
  for (const entry of fixtures) {
    if (!includeProvisional && !entry.reviewedBy?.trim()) continue;
    const row = decisions.find(d=>d.source===entry.source && d.context===entry.context);
    const reference = row?.judgments?.find(j=>j.text===entry.reference);
    const contrast = row?.judgments?.find(j=>j.text===entry.contrast);
    results.push({source:entry.source,acceptedReference:reference?.preservesMeaning===true,
      detectedReversal:contrast?.preservesMeaning===false,
      complete:typeof reference?.preservesMeaning==='boolean' && typeof contrast?.preservesMeaning==='boolean'});
  }
  const correct = results.filter(r=>r.acceptedReference && r.detectedReversal).length;
  return {results, correct, total:results.length, accuracy:results.length ? correct/results.length : null};
}

if (require.main === module) {
  const fs = require('node:fs');
  const [fixturesFile,judgmentsFile] = process.argv.slice(2);
  const read = file=>JSON.parse(fs.readFileSync(file,'utf8'));
  const score = evaluateMeaning(read(fixturesFile),read(judgmentsFile));
  console.log(JSON.stringify(score,null,2));
  if (!score.total || score.results.some(r=>!r.complete)) process.exitCode=1;
}
module.exports = {evaluateMeaning};
