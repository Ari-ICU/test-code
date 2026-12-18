// Offline evaluation of independent ratings. No prompt or provider is contacted.
const {runFullQualityControl} = require('../src/engine/qualityControl');
const cases = require('./cases.json');
const weights = {meaning:35,naturalness:25,terminology:15,grammar:10,characterEmotion:10,readability:5};
const stages = ['room101','room102','room103','humanFinal'];
const dimensions = Object.keys(weights);
const mean = values => values.length ? +(values.reduce((a,b)=>a+b,0)/values.length).toFixed(2) : null;
const count = (totals,key) => { totals[key]=(totals[key] || 0)+1; };

function score(rating,w) {
  if (!rating) return null;
  if (!rating.reviewer?.trim()) throw Error('Ratings need an identified reviewer');
  const values = dimensions.map(k=>rating.scores?.[k]);
  if (values.some(v=>!Number.isInteger(v) || v<1 || v>5)) throw Error('Supply all six scores as integers from 1 to 5');
  return dimensions.reduce((sum,k)=>sum+w[k]*(rating.scores[k]-1),0)*25 / dimensions.reduce((sum,k)=>sum+w[k],0);
}

function evaluate(input, fixtures=cases) {
  const w={...weights,...input.weights};
  if (Object.keys(w).some(k=>!dimensions.includes(k) || !Number.isFinite(w[k]) || w[k]<0) ||
      !dimensions.some(k=>w[k]>0)) throw Error('Invalid evaluation weights');
  const results = new Map(fixtures.map(item=>[item.id,{}]));
  const summary = {};
  const comparisons = {};
  const errors = {deterministic:Object.create(null),ai:Object.create(null),human:Object.create(null)};
  for(const row of input.rows) {
    const result=results.get(row.id);
    if(!result || !stages.includes(row.stage) || result[row.stage]) throw Error('Unknown case, stage or duplicate rating row');
    if(typeof row.text!=='string' || !row.text.trim()) throw Error('Candidate text required');
    if(row.stage==='humanFinal' && !row.approvedBy?.trim()) throw Error('Identify the human approver of the final text');
    const fixture=fixtures.find(item=>item.id===row.id);
    const check=runFullQualityControl([{index:1,startMs:0,endMs:fixture.durationMs,text:fixture.source,translatedText:row.text}],
      {episodeGlossary:Object.entries(fixture.terms).map(([k,v])=>k+' -> '+v).join('\n')});
    const data=result[row.stage]={passed:check.passed,issues:check.issues.map(i=>i.category)};
    for(const category of data.issues) count(errors.deterministic,category);
    for(const kind of ['ai','human']) {
      data[kind]=score(row[kind],w);
      for(const category of row[kind]?.errors || []) count(errors[kind],category);
    }
  }
  const all=[...results.values()];
  for(const [i,stage] of stages.entries()) {
    const included=all.map(item=>item[stage]).filter(Boolean);
    const stats=summary[stage]={submitted:included.length,missing:fixtures.length-included.length,
      deterministicPassed:included.filter(r=>r.passed).length};
    const prev=stages[i-1];
    const key=prev+' → '+stage;
    if(prev) comparisons[key]={};
    for(const kind of ['ai','human']) {
      const scores=included.map(item=>item[kind]).filter(Number.isFinite);
      stats[kind]={rated:scores.length,mean:mean(scores)};
      if(!prev) continue;
      const deltas=all.filter(item=>Number.isFinite(item[stage]?.[kind]) && Number.isFinite(item[prev]?.[kind]))
        .map(item=>item[stage][kind]-item[prev][kind]);
      comparisons[key][kind]={paired:deltas.length,meanChange:mean(deltas),improved:deltas.filter(d=>d>0).length,
        regressed:deltas.filter(d=>d<0).length,unchanged:deltas.filter(d=>d===0).length};
    }
  }
  const reviewPriorities=Object.entries(errors).flatMap(([kind,categories])=>Object.entries(categories)
    .sort((a,b)=>b[1]-a[1]).slice(0,3).map(([category,count])=>({kind,category,count})));
  return {weights:w,cases:fixtures.length,approvedReferences:fixtures.filter(f=>f.referenceStatus==='human_approved' && f.reviewedBy?.trim()).length,
    summary,comparisons,errors,reviewPriorities,results:Object.fromEntries(results)};
}
module.exports={evaluate,weights,stages};
if(require.main===module) {
  const arg=process.argv[2];
  if(arg==='--template') {
    console.log(JSON.stringify({weights,rows:cases.flatMap(c=>stages.map(stage=>({id:c.id,stage,text:'',ai:null,human:null})))},null,2));
  } else if(arg==='--drafts') {
    const issues=cases.map(c=>({id:c.id,issues:runFullQualityControl([
      {index:1,text:c.source,translatedText:c.reference,startMs:0,endMs:c.durationMs}
    ],{episodeGlossary:Object.entries(c.terms).map(([k,v])=>k+' -> '+v).join('\n')}).issues})).filter(r=>r.issues.length);
    console.log(JSON.stringify({scope:'Reference fixture checks only',total:cases.length,
      aiDrafts:cases.filter(c=>c.referenceStatus==='ai_draft').length,issues},null,2));
  } else if(arg) console.log(JSON.stringify(evaluate(JSON.parse(require('fs').readFileSync(arg,'utf8'))),null,2));
  else throw Error('Pass --drafts, --template or a ratings JSON file');
}
