import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareRunwayInput } from '../scripts/runway-input.mjs';
import { analyze as analyzeFit } from '../tools/runway-fit.mjs';

function fixture() {
  const asOf = '2026-11-27T12:00:00.000Z';
  const forecast = {status:'estimated',depletionInSeconds:900,validUntil:'2026-11-27T12:30:00.000Z'};
  const quota = {observedAt:'2026-11-27T11:59:00.000Z',source:'fixture',windows:[
    {pool:'gemini',window:'five-hour',state:'fresh',resetsAt:'2026-11-27T17:00:00.000Z',forecast},
    {pool:'gemini',window:'weekly',state:'fresh',resetsAt:'2026-12-03T12:00:00.000Z',forecast}
  ]};
  return {lane:'review',history:[{lane:'review',outcome:'passed',durationSeconds:720},
    {lane:'review',outcome:'completed',durationSeconds:1120},{lane:'review',outcome:'passed',durationSeconds:1500},
    {lane:'build',outcome:'passed',durationSeconds:10000},{lane:'review',outcome:'failed',durationSeconds:20000}],
    providerReport:{asOf,accounts:[{provider:'antigravity',account:'google-1',quota}]},
    targets:[{id:'carbon-1',provider:'antigravity',account:'google-1',windows:[{pool:'gemini',window:'five-hour'},{pool:'gemini',window:'weekly'}]}]};
}

test('adapts exact provider windows and only comparable completed duration samples', () => {
  const output = prepareRunwayInput(fixture());
  assert.equal(output.jobSeconds,1500);
  assert.deepEqual(output.durationEvidence,{seconds:1500,source:'observed p90',samples:3});
  assert.equal(output.routes[0].windows[0].forecast.depletionInSeconds,900);
  assert.equal(output.routes[0].windows[0].resetInSeconds,18000);
});

test('a stale quota cannot retain a forecast and a missing account remains unknown', () => {
  const data = fixture();
  data.providerReport.accounts[0].quota.observedAt = '2026-11-27T11:50:00.000Z';
  data.targets.push({...data.targets[0],id:'carbon-2',account:'google-2'});
  const output = prepareRunwayInput(data);
  assert.equal(output.routes[0].windows[0].state,'stale');
  assert.equal(output.routes[0].windows[0].forecast,null);
  assert.equal(output.routes[1].windows[0].state,'unknown');
});

test('explicit duration works and incomplete duration evidence fails clearly', () => {
  const data = fixture();
  data.history=[];
  assert.throws(()=>prepareRunwayInput(data),/three completed observations/);
  data.jobSeconds=120;
  assert.equal(prepareRunwayInput(data).jobSeconds,120);
});

test('later assessments reduce remaining forecast time instead of shifting the estimate', () => {
  const data=fixture();
  data.now='2026-11-27T12:02:00.000Z';
  assert.equal(prepareRunwayInput(data).routes[0].windows[0].forecast.depletionInSeconds,780);
});

test('a native estimated Provider Usage window governs the full Runway Fit decision', () => {
  const forecast = analyzeFit(prepareRunwayInput(fixture()));
  assert.equal(forecast.routes[0].status,'shortfall');
  assert.equal(forecast.routes[0].shortfallSeconds,600);
});

test('only a supported estimate or confirmed exhaustion can decide runway', () => {
  const data=fixture();
  data.targets[0].windows.pop();
  const first=data.providerReport.accounts[0].quota.windows[0];
  first.forecast={status:'exhausted',validUntil:'2026-11-27T12:30:00.000Z'};
  const exhausted=analyzeFit(prepareRunwayInput(data)).routes[0];
  assert.equal(exhausted.status,'shortfall');
  assert.equal(exhausted.shortfallSeconds,1500);
  first.forecast={status:'unrecognized',depletionInSeconds:14400};
  assert.equal(analyzeFit(prepareRunwayInput(data)).routes[0].status,'unknown');
  first.forecast={status:'flat'};
  assert.equal(analyzeFit(prepareRunwayInput(data)).routes[0].status,'unknown');
});
