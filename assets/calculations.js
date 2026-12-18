/* global window, module */
(function (global) {
  'use strict';

  const HTML_ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function escHtml(val) {
    return String(val == null ? '' : val).replace(/[&<>"']/g, (ch) => HTML_ESC[ch]);
  }

  const fmtInt = (v) => (v == null || Number.isNaN(v) ? '未揭露' : Math.round(v).toLocaleString('zh-TW'));
  const fmtDec = (v, d = 2) => (v == null || Number.isNaN(v)
    ? '未揭露'
    : Number(v).toLocaleString('zh-TW', { minimumFractionDigits: d, maximumFractionDigits: d }));
  const fmtDash = (v, d = 2) => (v == null || Number.isNaN(v)
    ? '—'
    : Number(v).toLocaleString('zh-TW', { minimumFractionDigits: d, maximumFractionDigits: d }));
  const fmtYi = (v) => (v == null || Number.isNaN(v) ? '未揭露' : `${fmtDec(v / 1e8, 2)} 億`);
  const sign = (v) => (v >= 0 ? '+' : '');
  const f2 = (v) => (v == null || Number.isNaN(v) ? '—' : `${sign(v)}${v.toFixed(2)}`);
  const signPct = (v, d = 2) => (v == null || Number.isNaN(v) ? '—' : `${sign(v)}${v.toFixed(d)}%`);
  const pctChg = (cur, prev) => (prev ? (cur / prev - 1) * 100 : null);
  const ym = (yy, m) => `${yy}-${String(m).padStart(2, '0')}`;
  const byYear = (arr) => Object.fromEntries((arr || []).map((x) => [x.year, x]));

  // 同口徑單位成本（110–114 決算年）：剔除 112 年起計入供電量的轉、直供電量
  function sameBasisUnit(unitCostMap, y) {
    const d = unitCostMap && unitCostMap[String(y)];
    if (!d || !(d.supply - d.direct)) return null;
    return d.salesCost / (d.supply - d.direct);
  }

  // 電力量流向與線路損失複算
  function computePowerFlow(flow) {
    const supply = flow.purchase - flow.storage;
    const residual = supply - flow.self_use - flow.plant_use - flow.sales_ex_re - flow.direct;
    const rate = flow.purchase ? (flow.loss / flow.purchase) * 100 : null;
    return {
      supply,
      residual,
      rate,
      reconciled: Math.abs(residual - flow.loss) <= 1
    };
  }

  // 碳費反推收費排放量與 115→116 降幅分解
  function computeCarbonMetrics(fin) {
    const cf = fin.carbon_fee_budget;
    const cr = fin.carbon_rate;
    const q115 = (cf['115'] * 1e8) / cr['115'] / 1e4; // 萬噸
    const q116 = (cf['116'] * 1e8) / cr['116'] / 1e4; // 萬噸
    return {
      q115,
      q116,
      totalCut: (cf['116'] / cf['115'] - 1) * 100,
      rateCut: (cr['116'] / cr['115'] - 1) * 100,
      qtyCut: (q116 / q115 - 1) * 100,
      share115: fin.ghg['113'] ? (q115 / fin.ghg['113']) * 100 : null,
      share116: fin.ghg['114'] ? (q116 / fin.ghg['114']) * 100 : null
    };
  }

  // 損益敏感度試算器（支援「收費排放量反推」與「全火力排放上限」兩種碳費口徑）
  function computeSimImpact(data, fin, params) {
    const baseYr = Number(params.baseYr);
    const fx = Number(params.fx) || 32.5;
    const dCoal = Number(params.dCoal) || 0;
    const dGas = Number(params.dGas) || 0;
    const dOil = Number(params.dOil) || 0;
    const dDiesel = Number(params.dDiesel) || 0;
    const dCarbon = Number(params.dCarbon) || 0;
    const carbonMode = params.carbonMode === 'budget' ? 'budget' : 'thermal';

    const cObj = data.coal.find((x) => x.year === baseYr);
    const gObj = data.gas.find((x) => x.year === baseYr);
    const oObj = data.fuel_oil.find((x) => x.year === baseYr);
    const dObj = data.diesel.find((x) => x.year === baseYr);
    if (!cObj || !gObj || !oObj || !dObj) return null;

    const cm = computeCarbonMetrics(fin);
    let carbonTonsWan;
    let carbonLabel;
    if (carbonMode === 'budget') {
      carbonTonsWan = baseYr >= 116 ? cm.q116 : cm.q115;
      carbonLabel = `${baseYr >= 116 ? '116' : '115'} 預算反推收費排放量 ${carbonTonsWan.toFixed(1)} 萬噸`;
    } else {
      const ghgYr = fin.ghg[String(baseYr)] ? String(baseYr) : '114';
      carbonTonsWan = fin.ghg[ghgYr];
      carbonLabel = `${ghgYr} 年火力排放 ${carbonTonsWan.toLocaleString('zh-TW')} 萬噸（上限試算）`;
    }

    const impCoal = (cObj.qty * dCoal * fx) / 1e8;
    const impGas = (gObj.qty * dGas) / 1e8;
    const impOil = (oObj.qty * dOil) / 1e8;
    const impDiesel = (dObj.qty * dDiesel) / 1e8;
    const impCarbon = (carbonTonsWan * 1e4 * dCarbon) / 1e8;
    const total = impCoal + impGas + impOil + impDiesel + impCarbon;

    return {
      baseYr,
      fx,
      bases: { coal: cObj, gas: gObj, oil: oObj, diesel: dObj },
      carbonTonsWan,
      carbonLabel,
      impacts: {
        coal: impCoal,
        gas: impGas,
        oil: impOil,
        diesel: impDiesel,
        carbon: impCarbon,
        total,
        monthly: total / 12
      }
    };
  }

  // y 年 1–12 月用量兩情境：[去年同月 × 今年累計成長, 年度預算依去年逐月分布攤算]
  function computeUsageScenarios(rows, y, budgetTot) {
    const used = Object.fromEntries((rows || []).map((x) => [x.d, x.q]));
    let ytd = 0;
    let ytdPrev = 0;
    let prevTot = 0;
    let lastActual = null;
    for (let m = 1; m <= 12; m++) {
      const cur = used[ym(y, m)];
      const prev = used[ym(y - 1, m)];
      if (cur != null && prev != null) {
        ytd += cur;
        ytdPrev += prev;
      }
      prevTot += prev ?? 0;
    }
    const growth = ytdPrev ? ytd / ytdPrev : 1;
    const months = Array.from({ length: 12 }, (_, i) => {
      const m = i + 1;
      const cur = used[ym(y, m)];
      const prev = used[ym(y - 1, m)] ?? 0;
      if (cur != null) lastActual = m;
      return {
        m,
        actual: cur != null,
        qs: cur != null ? [cur, cur] : [prev * growth, prevTot ? (budgetTot * prev) / prevTot : 0]
      };
    });
    return { growth, lastActual, months };
  }

  // 統一計算中油氣價／進口煤／燃料油／柴油對本年度剩餘月份損益影響
  function computeFuelImpact(opts) {
    const prices = opts.prices || [];
    const last = prices[prices.length - 1];
    if (!last) return { error: `無法讀取${opts.name}價格資料。` };

    const y = opts.year;
    const m0 = opts.startMonth;
    const roc = y - 1911;
    const budget = opts.budget(roc);
    if (!budget || budget.price == null || !budget.qty) {
      return { error: `${roc} 年預算${opts.name}單價尚未建檔，無法設算。`, roc, m0, last };
    }

    const share = opts.share != null ? opts.share : 1;
    const k = opts.k != null ? opts.k : 1;
    const priceMap = Object.fromEntries(prices.map((x) => [x.d, opts.conv(x.p)]));
    const lastP = opts.conv(last.p);
    const { growth, lastActual, months } = computeUsageScenarios(opts.usage, y, budget.qty);

    const doneA = [0, 0];
    const restA = [0, 0];
    const monthly = months.map(({ m, actual, qs }) => {
      const key = ym(y, m);
      const hasPrice = priceMap[key] != null;
      const p = hasPrice ? priceMap[key] : lastP;
      const diff = p - budget.price;
      const imps = qs.map((q) => (diff * q * share * k) / 1e8);
      imps.forEach((v, i) => {
        if (m < m0) doneA[i] += v;
        else restA[i] += v;
      });
      return { m, actual, qs, hasPrice, price: p, diff, imps };
    });

    const fullA = [doneA[0] + restA[0], doneA[1] + restA[1]];
    const pctDiff = budget.price ? ((lastP - budget.price) / budget.price) * 100 : null;
    return {
      roc,
      y,
      m0,
      last,
      lastP,
      budget,
      share,
      k,
      growth,
      lastActual,
      doneA,
      restA,
      fullA,
      pctDiff,
      monthly
    };
  }

  // 償債能力指標計算（固定以最新年月之月份數年化，並僅累計當年度月份）
  function computeSolvencyMetrics(acc) {
    if (!acc || !acc.latest) return null;
    const bsv = (c) => {
      const r = (acc.bs || []).find((x) => x.code === c);
      return r && typeof r.amt === 'number' ? r.amt : 0;
    };
    const isv = (c) => (acc.is || []).find((x) => x.code === c) || null;
    const num = (r, k) => (r && typeof r[k] === 'number' ? r[k] : 0);

    const roc = acc.latest.slice(0, 3);
    const mm = Number(acc.latest.slice(3)) || 1;
    const currentYearMonthly = (acc.monthly || []).filter((x) => String(x.ym || '').startsWith(roc));
    const months = mm;

    const asset = bsv('1');
    const cur = bsv('11');
    const cash = bsv('1101');
    const stock = bsv('1108');
    const cl = bsv('21');
    const liab = bsv('2');
    const equity = bsv('3');
    const capital = bsv('31');
    const retained = bsv('33');
    const stLoan = bsv('210102');
    const cp = bsv('210103');
    const dueLt = bsv('210107');
    const ltLoan = bsv('240104');
    const bonds = bsv('240101');
    const otherLiab = bsv('28');
    const lvit = bsv('280302');
    const ppe = bsv('14');

    const rev = num(isv('41'), 'yA');
    const cost = num(isv('51'), 'yA');
    const gross = num(isv('61'), 'yA');
    const opex = num(isv('52'), 'yA');
    const opInc = num(isv('62'), 'yA');
    const nonOpIn = num(isv('49'), 'yA');
    const nonOpOut = num(isv('59'), 'yA');
    const finCost = num(isv('5901'), 'yA');
    const pretax = num(isv('64'), 'yA');
    const net = num(isv('68'), 'yA');

    const shortDebt = stLoan + cp + dueLt;
    const intDebt = shortDebt + ltLoan + bonds;

    let cumActual = 0;
    let cumBudget = 0;
    const cumSeries = currentYearMonthly.map((x) => {
      cumActual += x.pretaxA || 0;
      cumBudget += x.pretaxB || 0;
      return {
        ym: x.ym,
        monthLabel: `${Number(x.ym.slice(3))}月`,
        actual: Number(cumActual.toFixed(2)),
        budget: Number(cumBudget.toFixed(2))
      };
    });

    return {
      ym: acc.latest,
      roc,
      mm,
      months,
      asset,
      liab,
      debtRatio: asset ? (liab / asset) * 100 : null,
      equity,
      capital,
      retained,
      currentRatio: cl ? (cur / cl) * 100 : null,
      quickRatio: cl ? ((cur - stock) / cl) * 100 : null,
      cur,
      stock,
      cash,
      cl,
      shortDebt,
      intDebt,
      dueWithin1y: intDebt ? (shortDebt / intDebt) * 100 : null,
      cashCoverage: shortDebt ? (cash / shortDebt) * 100 : null,
      cashPerDebt: shortDebt && cash > 0 ? shortDebt / cash : null,
      equityRatio: asset ? (equity / asset) * 100 : null,
      retainedVsCapital: capital ? (Math.abs(retained) / capital) * 100 : null,
      stockMonths: cost > 0 ? stock / (cost / months) : null,
      lvit,
      otherLiab,
      ppe,
      rev,
      cost,
      gross,
      opex,
      opInc,
      nonOp: nonOpIn - nonOpOut,
      pretax,
      net,
      finCost,
      interestRunRate: (finCost / months) * 12,
      interestToRev: rev ? (finCost / rev) * 100 : null,
      currentYearMonthly,
      cumSeries,
      cumActual: Number(cumActual.toFixed(2)),
      cumBudget: Number(cumBudget.toFixed(2))
    };
  }

  // 進口煤價台幣換算與「價格效果 vs 匯率效果」拆解（過濾無效匯率離群值）
  function computeCoalFxSeries(coalData, fxData) {
    if (!fxData || !Array.isArray(fxData.annual) || !fxData.annual.length) return [];
    const fxByYear = {};
    fxData.annual.forEach((x) => {
      if (typeof x.p === 'number' && x.p >= 20 && x.p <= 45) {
        fxByYear[x.y] = x.p;
      }
    });
    const base = (coalData || [])
      .filter((x) => x.type !== '院核預算' && x.price && fxByYear[x.year + 1911])
      .map((x) => {
        const fx = fxByYear[x.year + 1911];
        return { y: x.year, usd: x.price, fx, twd: x.price * fx, qty: x.qty };
      });
    return base.map((cur, i) => {
      if (i === 0) return { ...cur, dTwd: null, pe: null, fe: null, costImpact: null, pnlImpact: null };
      const prev = base[i - 1];
      const dTwd = cur.twd - prev.twd;
      const pe = (cur.usd - prev.usd) * prev.fx;
      const fe = cur.usd * (cur.fx - prev.fx);
      const costImpact = (dTwd * cur.qty) / 1e8; // 正值 = 成本增加
      return {
        ...cur,
        prevY: prev.y,
        prevFx: prev.fx,
        dTwd,
        pe,
        fe,
        costImpact,
        pnlImpact: -costImpact // 正值 = 成本減少、有利損益
      };
    });
  }

  // RFC 4180 CSV 生成（UTF-8 BOM）
  function buildCsv(data) {
    const header = [
      '年度', '性質',
      '煤耗用量(公噸)', '煤均價(USD/噸)', '煤年採購成本(億美元)',
      '天然氣耗用量(m3)', '天然氣均價(元/m³)', '天然氣年採購成本(億元)',
      '燃料油耗用量(公秉)', '燃料油均價(元/公秉)', '燃料油年採購成本(億元)',
      '柴油耗用量(公秉)', '柴油均價(元/公秉)', '柴油年採購成本(億元)',
      '備註'
    ];
    const gasBy = byYear(data.gas);
    const oilBy = byYear(data.fuel_oil);
    const dieselBy = byYear(data.diesel);
    const costCell = (v) => (v == null ? '' : (v / 1e8).toFixed(2));
    const q = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const joinNotes = (arr) => arr.filter((v) => v !== undefined && v !== null && v !== '').join(' / ');
    const lines = [header.map(q).join(',')];

    data.coal.forEach((c) => {
      const g = gasBy[c.year] || {};
      const o = oilBy[c.year] || {};
      const d = dieselBy[c.year] || {};
      lines.push([
        c.year, c.type,
        c.qty ?? '', c.price ?? '', costCell(c.cost),
        g.qty ?? '', g.price != null ? g.price.toFixed(4) : '', costCell(g.cost),
        o.qty ?? '', o.price ?? '', costCell(o.cost),
        d.qty ?? '', d.price ?? '', costCell(d.cost),
        joinNotes([c.note, g.note, o.note, d.note])
      ].map(q).join(','));
    });
    return '\uFEFF' + lines.join('\n');
  }

  const exported = {
    escHtml,
    fmtInt,
    fmtDec,
    fmtDash,
    fmtYi,
    sign,
    f2,
    signPct,
    pctChg,
    ym,
    byYear,
    sameBasisUnit,
    computePowerFlow,
    computeCarbonMetrics,
    computeSimImpact,
    computeUsageScenarios,
    computeFuelImpact,
    computeSolvencyMetrics,
    computeCoalFxSeries,
    buildCsv
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  } else {
    global.TaipowerCalc = exported;
  }
})(typeof window !== 'undefined' ? window : globalThis);
