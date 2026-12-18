'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const D = require('../assets/static-data.js');
const C = require('../assets/calculations.js');

const ROOT = path.resolve(__dirname, '..');
const loadJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

test('POWER_FLOW reconciles exactly to published line loss', () => {
  const pf = C.computePowerFlow(D.POWER_FLOW);
  assert.equal(pf.reconciled, true);
  assert.equal(pf.residual, D.POWER_FLOW.loss);
  assert.ok(Math.abs(pf.rate - D.POWER_FLOW.loss_rate) < 0.01);
});

test('UNIT_COST published values and sameBasisUnit reconciliation', () => {
  for (const y of ['110', '111', '112', '113', '114']) {
    const row = D.UNIT_COST[y];
    assert.ok(Math.abs(row.salesCost / row.supply - row.unit) < 0.0005, `Year ${y} mismatch`);
  }
  assert.equal(C.sameBasisUnit(D.UNIT_COST, 112).toFixed(4), '3.8901');
  assert.equal(C.sameBasisUnit(D.UNIT_COST, 113).toFixed(4), '3.4524');
  assert.equal(C.sameBasisUnit(D.UNIT_COST, 114).toFixed(4), '3.3925');
  assert.equal(C.sameBasisUnit(D.UNIT_COST, 115), null);
});

test('computeCarbonMetrics matches README reverse-calculated chargeable emissions', () => {
  const cm = C.computeCarbonMetrics(D.FIN);
  assert.ok(Math.abs(cm.q115 - 436.6667) < 0.05);
  assert.ok(Math.abs(cm.q116 - 376.667) < 0.05);
  assert.ok(cm.rateCut < -66 && cm.rateCut > -67);
});

test('computeSimImpact handles both budget and thermal carbon modes', () => {
  const base = { baseYr: 114, fx: 32.5, dCoal: 10, dGas: 1, dOil: 2000, dDiesel: 2000, dCarbon: 300 };
  const budgetMode = C.computeSimImpact(D.DATA, D.FIN, { ...base, carbonMode: 'budget' });
  const thermalMode = C.computeSimImpact(D.DATA, D.FIN, { ...base, carbonMode: 'thermal' });

  assert.ok(Math.abs(budgetMode.impacts.carbon - 13.1) < 0.01);
  assert.ok(Math.abs(thermalMode.impacts.carbon - (8793 * 1e4 * 300) / 1e8) < 0.01);
  assert.ok(thermalMode.impacts.total > budgetMode.impacts.total);
});

test('computeSolvencyMetrics handles real taipower_accounts.json and edge cases', () => {
  const acc = loadJson('data/taipower_accounts.json');
  const s = C.computeSolvencyMetrics(acc);
  assert.equal(s.ym, acc.latest);
  assert.equal(s.months, Number(acc.latest.slice(3)));
  assert.ok(s.currentRatio > 0 && s.currentRatio < 100);
  assert.ok(s.cumSeries.length === s.currentYearMonthly.length);

  // Edge case: zero cash, zero cost, multi-year monthly records
  const edgeAcc = {
    latest: '11502',
    is: [
      { code: '41', yA: 0 },
      { code: '51', yA: 0 },
      { code: '61', yA: -10 },
      { code: '5901', yA: 20 },
      { code: '64', yA: 5 }
    ],
    bs: [
      { code: '1', amt: 1000 },
      { code: '11', amt: 100 },
      { code: '1101', amt: 0 },
      { code: '1108', amt: 50 },
      { code: '21', amt: 500 },
      { code: '210102', amt: 200 }
    ],
    monthly: [
      { ym: '11412', pretaxA: -999, pretaxB: -999 },
      { ym: '11501', pretaxA: 2, pretaxB: 1 },
      { ym: '11502', pretaxA: 3, pretaxB: 2 }
    ]
  };
  const edge = C.computeSolvencyMetrics(edgeAcc);
  assert.equal(edge.months, 2);
  assert.equal(edge.cashPerDebt, null);
  assert.equal(edge.stockMonths, null);
  assert.equal(edge.cumSeries.length, 2);
  assert.equal(edge.cumActual, 5);
  assert.equal(edge.interestRunRate, 120);
});

test('computeCoalFxSeries rejects corrupt FX outliers and computes consistent P&L sign', () => {
  const fx = loadJson('data/usdtwd.json');
  const rows = C.computeCoalFxSeries(D.DATA.coal, fx);
  const y103 = rows.find((r) => r.y === 103);
  assert.ok(y103.fx > 29 && y103.fx < 31, `Expected valid 2014 FX, got ${y103.fx}`);
  const y114 = rows.find((r) => r.y === 114);
  assert.ok(y114.dTwd < 0);
  assert.ok(y114.costImpact < 0);
  assert.ok(y114.pnlImpact > 0);
  assert.ok(Math.abs(y114.pe + y114.fe - y114.dTwd) < 1e-6);
});

test('buildCsv outputs UTF-8 BOM and valid row count', () => {
  const csv = C.buildCsv(D.DATA);
  assert.ok(csv.startsWith('\uFEFF'));
  const lines = csv.split('\n');
  assert.equal(lines.length, D.DATA.coal.length + 1);
});

test('escHtml neutralizes HTML injection characters', () => {
  assert.equal(C.escHtml('<script>"x" & \'y\'</script>'), '&lt;script&gt;&quot;x&quot; &amp; &#39;y&#39;&lt;/script&gt;');
});
