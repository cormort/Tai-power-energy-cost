/* global window, document, fetch, history, location, Blob, URL, TaipowerData, TaipowerCalc, TaipowerCharts */
(function () {
  'use strict';

  const D = window.TaipowerData;
  const C = window.TaipowerCalc;

  const VALID_VIEWS = ['overview', 'tariff', 'sim', 'power', 'finance', 'solvency', 'detail'];
  const VALID_TABLES = ['overview', 'coal', 'gas', 'fuel_oil', 'diesel'];
  const VALID_OV_USAGE = ['gas', 'coal', 'fuel_oil', 'diesel'];

  const state = {
    view: 'overview',
    scope: 'all',
    priceFuel: 'coal_gas',
    ovUsageFuel: 'gas',
    tableTab: 'overview',
    carbonMode: 'budget',
    live: {
      cpc: [],
      gas: [],
      coal: [],
      fuelOil: [],
      diesel: [],
      coalPrice: [],
      fuelOilPrice: [],
      dieselPrice: [],
      accounts: null,
      fx: null,
      fuelReady: false
    },
    derived: {
      solvency: null,
      coalFx: []
    }
  };

  const charts = window.TaipowerCharts.createChartManager(() => state);
  charts.applyChartTheme();

  // ── DOM 工具 ──────────────────────────────────────────────────────────────
  const $ = (id) => document.getElementById(id);
  const setHtml = (id, html) => {
    const el = $(id);
    if (el) el.innerHTML = html;
  };
  const setText = (id, text) => {
    const el = $(id);
    if (el) el.textContent = text;
  };

  // 語意化色塊：goodWhenDown = true 表示下跌對損益／成本有利（綠色）
  const toneChip = (v, goodWhenDown) => {
    if (v == null || Number.isNaN(v)) return '<span class="tone-neutral">—</span>';
    const good = goodWhenDown ? v <= 0 : v >= 0;
    return `<span class="${good ? 'tone-good' : 'tone-bad'}">${C.signPct(v)}</span>`;
  };
  const costTone = (v) => (v > 0 ? 'tone-bad' : v < 0 ? 'tone-good' : 'tone-neutral');
  const pnlTone = (v) => (v < 0 ? 'tone-bad' : v > 0 ? 'tone-good' : 'tone-neutral');

  // ── URL Hash 狀態同步 ─────────────────────────────────────────────────────
  function readHash() {
    const out = {};
    (location.hash || '').replace(/^#/, '').split('&').forEach((kv) => {
      if (!kv) return;
      const i = kv.indexOf('=');
      const k = decodeURIComponent(i < 0 ? kv : kv.slice(0, i));
      const v = i < 0 ? '' : decodeURIComponent(kv.slice(i + 1));
      if (k) out[k] = v;
    });
    return out;
  }

  function writeHash(key, value) {
    const h = readHash();
    if (h[key] === value) return;
    h[key] = value;
    const str = Object.keys(h).map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(h[k])}`).join('&');
    try { history.replaceState(null, '', '#' + str); } catch (_e) { /* sandboxed */ }
  }

  // ── 統一 Tablist 元件（ARIA + Roving Tabindex + 鍵盤導覽 + 淡入過渡）──────
  function wireTablist(id, opts) {
    const box = $(id);
    if (!box) return null;
    const btns = [...box.querySelectorAll('button')];
    const isTab = opts.mode === 'tab';
    box.setAttribute('role', isTab ? 'tablist' : 'group');
    if (opts.label) box.setAttribute('aria-label', opts.label);

    function paint(activeBtn, focus) {
      btns.forEach((b) => {
        const on = b === activeBtn;
        b.classList.toggle('active', on);
        if (isTab) {
          b.setAttribute('role', 'tab');
          b.setAttribute('aria-selected', on ? 'true' : 'false');
          b.tabIndex = on ? 0 : -1;
        } else {
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        }
      });
      if (focus && activeBtn) activeBtn.focus();
    }

    function animate() {
      if (!opts.swap) return;
      const nodes = typeof opts.swap === 'string'
        ? [...document.querySelectorAll(opts.swap)]
        : [opts.swap()];
      nodes.filter(Boolean).forEach((el) => {
        el.classList.remove('swap-in');
        void el.offsetWidth;
        el.classList.add('swap-in');
      });
    }

    function select(btn, focus) {
      const value = btn.getAttribute(opts.attr);
      paint(btn, focus);
      opts.onChange(value);
      animate();
      if (opts.hashKey) writeHash(opts.hashKey, value);
    }

    btns.forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.classList.contains('active')) return;
        select(btn, false);
      });
      btn.addEventListener('keydown', (e) => {
        const i = btns.indexOf(btn);
        let n = -1;
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') n = (i + 1) % btns.length;
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') n = (i - 1 + btns.length) % btns.length;
        else if (e.key === 'Home') n = 0;
        else if (e.key === 'End') n = btns.length - 1;
        else return;
        e.preventDefault();
        if (btns[n] !== btn) select(btns[n], true);
      });
    });

    const current = btns.find((b) => b.getAttribute(opts.attr) === opts.getValue());
    paint(current || btns[0], false);
    return { box, btns, attr: opts.attr, select };
  }

  // ── 分頁切換（含上下文範圍篩選列顯示與智慧延遲繪圖）──────────────────────
  function activatePanel(name) {
    document.querySelectorAll('[data-panel]').forEach((p) => {
      p.hidden = p.dataset.panel !== name;
    });
    const scopeBar = $('scopeBar');
    if (scopeBar) {
      scopeBar.hidden = !(name === 'overview' || name === 'detail');
    }
    charts.ensurePanel(name);
  }

  // ── 靜態決算／預算 KPI 與對帳註記 ─────────────────────────────────────────
  function renderKpis() {
    const Y = 114;
    const P = 113;
    const oc = D.DATA.operating_costs;
    const pick = (k, y) => C.byYear(D.DATA[k])[y];
    const coal = pick('coal', Y);
    const coalP = pick('coal', P);
    const gas = pick('gas', Y);
    const gasP = pick('gas', P);
    const oil = pick('fuel_oil', Y);
    const diesel = pick('diesel', Y);
    const fuel = oc[String(Y)]['自發電燃料成本'];
    const fuelP = oc[String(P)]['自發電燃料成本'];
    const total = oc[String(Y)]['總成本'];

    // 1. 自發電燃料成本
    setHtml('kpiFuelCost', `${C.fmtDec(fuel)} 億元`);
    setHtml('kpiFuelCostSub', `佔電業總成本 ${C.fmtDec(total)} 億元之 <strong>${C.fmtDec((fuel / total) * 100)}%</strong>（較 ${P} 年 ${toneChip(C.pctChg(fuel, fuelP), true)}）`);

    // 2. 天然氣（用量增加屬成本擴張方向，goodWhenDown = true）
    setHtml('kpiGasPrice', `${C.fmtDec(gas.price)} 元/m³`);
    setHtml('kpiGasSub', `年耗用 <strong>${C.fmtDec(gas.qty / 1e8)} 億 m³</strong>（${toneChip(C.pctChg(gas.qty, gasP.qty), true)} YoY），採購額 ${C.fmtDec(gas.cost / 1e8)} 億元`);

    // 3. 燃煤
    const bench = D.EXTRA.coal_benchmark.find((x) => x.cat === '加權平均');
    const apPrice = bench['ap' + Y];
    setHtml('kpiCoalPrice', `${C.fmtDec(coal.price)} 美元/噸`);
    setHtml('kpiCoalSub', `年耗用 <strong>${C.fmtDec(coal.qty / 1e4, 1)} 萬噸</strong>（${toneChip(C.pctChg(coal.qty, coalP.qty), true)} YoY），較亞太煤價低 ${C.fmtDec(Math.abs(C.pctChg(coal.price, apPrice)))}%`);

    // 4. 油料
    setHtml('kpiOilPrice', `${C.fmtDec(oil.price, 0)} / ${C.fmtDec(diesel.price, 0)}`);
    setHtml('kpiOilSub', `元/公秉｜燃料油 ${C.fmtDec(oil.qty / 1e4)} 萬公秉、柴油 ${C.fmtDec(diesel.qty / 1e4)} 萬公秉`);

    // 5. 電價與每度成本
    const t = (y) => D.TARIFF.find((x) => x.year === y);
    const t113 = t(113);
    const t114 = t(114);
    const t115 = t(115);
    const t116 = t(116);
    setHtml('kpiTariff114', `${C.fmtDec(t114.price, 4)} 元/度`);
    setHtml('kpiTariff114Sub', `較 113 年 ${C.fmtDec(t113.price, 4)} 元/度 ${toneChip(C.pctChg(t114.price, t113.price), false)}；售電量 ${C.fmtDec(t114.sales)} 億度`);

    const margin = t114.price - t114.totalCost;
    setHtml('kpiMargin', `<span class="${pnlTone(margin)}">${C.sign(margin)}${C.fmtDec(margin, 4)} 元/度</span>`);
    setHtml('kpiMarginSub', `每度總成本 ${C.fmtDec(t114.totalCost, 4)} 元（銷售成本 ${C.fmtDec(t114.salesCost, 4)} 元），銷售盈餘 ${C.fmtDec(t114.salesProfit)} 億元`);

    setHtml('kpiTariff115', `${C.fmtDec(t115.price, 4)} 元/度`);
    setHtml('kpiTariff115Sub', `電燈 ${C.fmtDec(t115.light, 4)} 元/度 ｜ 電力 ${C.fmtDec(t115.power, 4)} 元/度；單位生產成本 ${C.fmtDec(t115.unitCost, 4)} 元/度`);
    setHtml('kpiTariff116', `${C.fmtDec(t116.price, 4)} 元/度`);
    setHtml('kpiTariff116Sub', `依 114/10/1 現行電價表預估；單位生產成本降至 ${C.fmtDec(t116.unitCost, 4)} 元/度`);

    // 6. 財務結構與碳費
    const np = D.FIN.net_profit;
    setHtml('kpiNetProfit', `<span class="${pnlTone(np[Y])}">${C.sign(np[Y])}${C.fmtDec(np[Y])} 億元</span>`);
    setHtml('kpiNetProfitSub', `較 113 年淨損 ${C.fmtDec(np[P])} 億元改善 ${C.fmtDec(np[Y] - np[P])} 億元`);
    setHtml('kpiAccLoss', `${C.fmtDec(D.FIN.accumulated_loss)} 億元`);
    setHtml('kpiAccLossSub', `113 年底 ${C.fmtDec(D.FIN.acc_loss_113)} ＋其他綜合損益 ${C.fmtDec(D.FIN.acc_loss_oci)} ＝ ${C.fmtDec(D.FIN.acc_loss_prior)} 億，以 114 年淨利 ${C.fmtDec(np['114'])} 億填補後之餘額；長期負債 ${C.fmtDec(D.FIN.long_term_debt)} 億元`);

    const dep = oc[String(Y)]['折舊'];
    const intr = oc[String(Y)]['利息'];
    setHtml('kpiFixed', `${C.fmtDec(dep + intr)} 億元`);
    setHtml('kpiFixedSub', `折舊 ${C.fmtDec(dep)} 億元 ＋ 利息 ${C.fmtDec(intr)} 億元（佔總成本 ${C.fmtDec(((dep + intr) / total) * 100, 1)}%）`);

    const cm = C.computeCarbonMetrics(D.FIN);
    const cf = D.FIN.carbon_fee_budget;
    const cr = D.FIN.carbon_rate;
    const trim2 = (v) => String(Number(Number(v).toFixed(2)));
    setHtml('kpiCarbon', `${trim2(cf['115'])} → ${trim2(cf['116'])} 億`);
    setHtml('kpiCarbonSub', `費率 ${cr['115']} → ${cr['116']} 元/噸；反推收費排放量 ${C.fmtDec(cm.q115, 1)} → ${C.fmtDec(cm.q116, 1)} 萬噸（114 年火力排放 ${C.fmtDec(D.FIN.ghg['114'], 0)} 萬噸）`);
    setHtml('carbonNote',
      `<strong>碳費 ≠ 火力排放 × 費率：</strong>依《碳費收費辦法》第 5 條，碳費 ＝ 收費排放量 × 費率，收費排放量 ＝（年排放量 − 2.5 萬噸）× 係數；第 8 條並允許生產電力事業扣除「提供電力消費之排放量」（躉售公用售電業或逕行供應特定用戶之電量及其排碳強度），故台電實際被課徵的量遠低於全公司排放。<br />
      <strong>以預算數反推：</strong>115 年 ${trim2(cf['115'])} 億 ÷ ${cr['115']} 元/噸 ≈ ${C.fmtDec(cm.q115, 1)} 萬噸（約 113 年火力排放 ${C.fmtDec(D.FIN.ghg['113'], 0)} 萬噸的 ${C.fmtDec(cm.share115)}%）；116 年 ${trim2(cf['116'])} 億 ÷ ${cr['116']} 元/噸 ≈ ${C.fmtDec(cm.q116, 1)} 萬噸（約 114 年 ${C.fmtDec(D.FIN.ghg['114'], 0)} 萬噸的 ${C.fmtDec(cm.share116)}%）。<br />
      <strong>116 年減幅 ${C.fmtDec(Math.abs(cm.totalCut), 1)}% 的組成：</strong>費率由一般費率 ${cr['115']} 元改採優惠費率 ${cr['116']} 元（${C.signPct(cm.rateCut)}）為主因，收費排放量減少 ${C.fmtDec(Math.abs(cm.qtyCut), 1)}% 為次因；${trim2(cf['115'])} × ${C.fmtDec((cm.q116 / cm.q115) * 100, 1)}% × ${C.fmtDec((cr['116'] / cr['115']) * 100, 1)}% ＝ ${trim2(cf['116'])} 億。
      <em>（預算書未揭露收費排放量，以上為反推值；來源：115／116 年院核預算書「溫室氣體排放」與「碳費預算編列情形」）</em>`);
  }

  function renderTariffTable() {
    const tb = $('tariffTbody');
    if (!tb) return;
    const pillText = { actual: '審定決算', audit: '審定決算', budget: '院核預算' };
    const rowCls = { actual: '', audit: ' class="row-audit"', budget: ' class="row-budget"' };
    tb.innerHTML = D.TARIFF.map((x) => {
      const same = C.sameBasisUnit(D.UNIT_COST, x.year);
      return `<tr${rowCls[x.pill]}>
        <td><strong>${x.year}</strong></td>
        <td><span class="pill pill-${x.pill}">${pillText[x.pill]}</span></td>
        <td class="num">${x.year === 114 ? '<strong>' : ''}${C.fmtDec(x.price, 4)}${x.year === 114 ? '</strong>' : ''}</td>
        <td class="num">${C.fmtDec(x.unitCost, 4)}</td>
        <td class="num">${same == null ? '—' : C.fmtDec(same, 4)}</td>
        <td class="num">${x.totalCost == null ? '—' : C.fmtDec(x.totalCost, 4)}</td>
        <td class="num">${x.sales == null ? '—' : C.fmtDec(x.sales)}</td>
        <td class="note-cell">${C.escHtml(x.note || '')}</td>
      </tr>`;
    }).join('');
  }

  function renderPowerFlowNote() {
    const el = $('powerFlowNote');
    if (!el) return;
    const f = D.POWER_FLOW;
    const pf = C.computePowerFlow(f);
    if (!pf.reconciled) {
      console.warn('[powerFlow] 線損推算式不符：殘差', pf.residual, 'vs 決算書', f.loss);
    }
    const yi = (v) => v / 1e5;
    el.innerHTML =
      `<strong>電力量對帳：</strong>${f.year} 年全系統發購電量 ${C.fmtDec(yi(f.purchase))} 億度，扣除儲能用電 ${C.fmtDec(yi(f.storage))} 億度後供電量 ${C.fmtDec(yi(pf.supply))} 億度（＝發購 − 儲能，<strong>不是</strong>減線損）；線路損失量 ${C.fmtDec(yi(f.loss))} 億度，係再扣除公司自用 ${C.fmtDec(yi(f.self_use))}、廠用電 ${C.fmtDec(yi(f.plant_use))}、售電量 ${C.fmtDec(yi(f.sales_ex_re))}（不含再生能源售電）及轉直供 ${C.fmtDec(yi(f.direct))} 億度後之殘差，線路損失率 ${C.fmtDec(f.loss_rate, 2)}%（＝ ${C.fmtDec(yi(f.loss))} ÷ ${C.fmtDec(yi(f.purchase))}，程式複算 ${C.fmtDec(pf.rate, 2)}%）。`;
  }

  function renderUnitCostNote() {
    const el = $('unitCostNote');
    if (!el) return;
    const a = D.UNIT_COST['110'];
    const b = D.UNIT_COST['111'];
    ['110', '111', '112', '113', '114'].forEach((y) => {
      const d = D.UNIT_COST[y];
      const calc = d.salesCost / d.supply;
      if (Math.abs(calc - d.unit) > 0.0005) {
        console.warn('[unitCost]', y, '複算', calc.toFixed(5), 'vs 表列', d.unit);
      }
    });
    const dSC = (b.salesCost / a.salesCost - 1) * 100;
    const dSup = (b.supply / a.supply - 1) * 100;
    const dUnit = (b.unit / a.unit - 1) * 100;
    const coalBy = C.byYear(D.DATA.coal);
    const gasBy = C.byYear(D.DATA.gas);
    const pf = C.computePowerFlow(D.POWER_FLOW);
    const saleSup114 = pf.supply / 1e5;
    const direct114 = D.POWER_FLOW.direct / 1e5;
    const unit114adj = (3.3127 * saleSup114) / (saleSup114 - direct114);

    el.innerHTML =
      `<strong>※1 本欄定義：</strong>決算書「5年來主要產品單位成本比較表」＝ <strong>銷售成本 ÷ 供電量</strong>（110–112 年複算 ${C.fmtDec(a.salesCost / a.supply, 4)}／${C.fmtDec(b.salesCost / b.supply, 4)}／${C.fmtDec(D.UNIT_COST['112'].salesCost / D.UNIT_COST['112'].supply, 4)} 與表列一致，110–114 各版本決算書數字相同、未追溯調整）。<br />
       <strong>110→111 的 ${C.signPct(dUnit)} 是真的成本變動，不是換口徑：</strong>銷售成本 ${C.fmtDec(a.salesCost)} 億 → ${C.fmtDec(b.salesCost)} 億（${C.signPct(dSC)}）、供電量 ${C.fmtDec(a.supply)} 億度 → ${C.fmtDec(b.supply)} 億度（${C.signPct(dSup)}），主要反映 111 年燃料價格飆升（燃煤 ${C.fmtDec(coalBy[110].price)} → ${C.fmtDec(coalBy[111].price)} 美元/噸、天然氣 ${C.fmtDec(gasBy[110].price)} → ${C.fmtDec(gasBy[111].price)} 元/m³）。<br />
       <strong>口徑變動發生在 112 年：</strong>決算書自 112 年度起把轉、直供電量計入供電量（分母變大、單位成本偏低）。以 114 年試算，剔除轉直供 ${C.fmtDec(direct114)} 億度後單位成本約 <strong>${C.fmtDec(unit114adj)}</strong> 元/度（表列 3.3127），跨 112 年前後比較須留意此 ${C.fmtDec((direct114 / saleSup114) * 100, 1)}% 的落差。`;

    const el3 = $('unitCostNote3');
    if (el3) {
      const u = (y) => C.sameBasisUnit(D.UNIT_COST, y);
      const pub = (y) => D.UNIT_COST[String(y)].unit;
      el3.innerHTML =
        `<strong>※3 同口徑單位成本（剔除轉、直供電量，回復 110–111 的基礎）：</strong>
         112 年 <strong>${C.fmtDec(u(112), 4)}</strong>（表列 ${C.fmtDec(pub(112), 4)}）→
         113 年 <strong>${C.fmtDec(u(113), 4)}</strong>（${C.fmtDec(pub(113), 4)}）→
         114 年 <strong>${C.fmtDec(u(114), 4)}</strong>（${C.fmtDec(pub(114), 4)}），
         修正幅度 ${C.fmtDec((u(112) / pub(112) - 1) * 100, 2)}%～${C.fmtDec((u(114) / pub(114) - 1) * 100, 2)}%
         （轉直供占供電量比重由 ${C.fmtDec((D.UNIT_COST['112'].direct / D.UNIT_COST['112'].supply) * 100)}% 升至 ${C.fmtDec((D.UNIT_COST['114'].direct / D.UNIT_COST['114'].supply) * 100)}%）。<br />
         同口徑下的年度變化：111→112 ${C.signPct((u(112) / u(111) - 1) * 100)}、112→113 ${C.signPct((u(113) / u(112) - 1) * 100)}、113→114 ${C.signPct((u(114) / u(113) - 1) * 100)}；115–116 為預算書「單位生產成本」，定義不同，不列入本欄。
         <em>（各年數字取該年度決算書；決算書對前年度的供電量有重編，故一律採當年度版本）</em>`;
    }
  }

  // ── 總覽逐月燃料耗用摘要條 ───────────────────────────────────────────────
  function renderOverviewUsageSummary() {
    const el = $('ovUsageSummary');
    if (!el) return;
    const cfgMap = {
      gas: { rows: state.live.gas, div: 1e5, unit: '億 m³', label: '進口液化天然氣' },
      coal: { rows: state.live.coal, div: 1e4, unit: '萬公噸', label: '煙煤＋亞煙煤' },
      fuel_oil: { rows: state.live.fuelOil, div: 1e4, unit: '萬公秉', label: '燃料油耗用量' },
      diesel: { rows: state.live.diesel, div: 1e3, unit: '千公秉', label: '柴油耗用量' }
    };
    const cfg = cfgMap[state.ovUsageFuel] || cfgMap.gas;
    if (!cfg.rows || !cfg.rows.length) {
      el.textContent = '能源署逐月燃料耗用資料載入中…';
      return;
    }
    const last = cfg.rows[cfg.rows.length - 1];
    const y = Number(last.d.slice(0, 4));
    const m = Number(last.d.slice(5));
    const byDate = Object.fromEntries(cfg.rows.map((x) => [x.d, x.q]));
    let ytd = 0;
    let ytdPrev = 0;
    for (let i = 1; i <= m; i++) {
      const a = byDate[C.ym(y, i)];
      const b = byDate[C.ym(y - 1, i)];
      if (a != null && b != null) { ytd += a; ytdPrev += b; }
    }
    const prevSame = byDate[C.ym(y - 1, m)];
    const momYoY = prevSame ? C.pctChg(last.q, prevSame) : null;
    const ytdYoY = ytdPrev ? C.pctChg(ytd, ytdPrev) : null;
    el.innerHTML = `
      <span>項目：<strong>${cfg.label}</strong></span>
      <span>最新月份（${y - 1911}/${String(m).padStart(2, '0')}）：<strong class="num">${C.fmtDec(last.q / cfg.div, 2)} ${cfg.unit}</strong>（YoY ${toneChip(momYoY, true)}）</span>
      <span>1–${m} 月累計：<strong class="num">${C.fmtDec(ytd / cfg.div, 2)} ${cfg.unit}</strong>（累計 YoY ${toneChip(ytdYoY, true)}）</span>`;
  }

  // ── 損益敏感度試算器 ──────────────────────────────────────────────────────
  function updateSim() {
    const res = C.computeSimImpact(D.DATA, D.FIN, {
      baseYr: $('simBaseYear').value,
      fx: $('fxInput').value,
      dCoal: $('coalDelta').value,
      dGas: $('gasDelta').value,
      dOil: $('oilDelta').value,
      dDiesel: $('dieselDelta').value,
      dCarbon: $('carbonDelta').value,
      carbonMode: state.carbonMode
    });
    if (!res) return;

    const { baseYr, bases, impacts, carbonLabel } = res;
    const dCoal = Number($('coalDelta').value) || 0;
    const dGas = Number($('gasDelta').value) || 0;
    const dOil = Number($('oilDelta').value) || 0;
    const dDiesel = Number($('dieselDelta').value) || 0;
    const pct = (d, base) => (base ? ` (${C.sign(d)}${((d / base) * 100).toFixed(1)}%)` : '');

    setText('simCoalBase', `${baseYr}年 ${(bases.coal.qty / 1e4).toFixed(1)}萬噸 @ $${bases.coal.price.toFixed(2)}${pct(dCoal, bases.coal.price)}`);
    setText('simGasBase', `${baseYr}年 ${(bases.gas.qty / 1e8).toFixed(2)}億m³ @ ${bases.gas.price.toFixed(2)}元${pct(dGas, bases.gas.price)}`);
    setText('simOilBase', `${baseYr}年 ${(bases.oil.qty / 1e4).toFixed(2)}萬公秉 @ ${Math.round(bases.oil.price).toLocaleString()}元${pct(dOil, bases.oil.price)}`);
    setText('simDieselBase', `${baseYr}年 ${(bases.diesel.qty / 1e4).toFixed(2)}萬公秉 @ ${Math.round(bases.diesel.price).toLocaleString()}元${pct(dDiesel, bases.diesel.price)}`);
    setText('simCarbonLabel', `碳費影響（${carbonLabel}）`);

    const fmtPair = (v) => `${C.f2(v)} 億 / ${C.f2(v / 12)} 億`;
    const totalEl = $('simTotalYear');
    if (totalEl) {
      totalEl.textContent = `${C.f2(impacts.total)} 億元`;
      totalEl.className = `val num ${costTone(impacts.total)}`;
    }
    setText('simTotalMonth', `${C.f2(impacts.monthly)} 億元`);
    setText('simCoalOut', fmtPair(impacts.coal));
    setText('simGasOut', fmtPair(impacts.gas));
    setText('simOilOut', fmtPair(impacts.oil));
    setText('simDieselOut', fmtPair(impacts.diesel));
    setText('simCarbonOut', fmtPair(impacts.carbon));

    // 視覺化影響佔比條（按絕對值比例呈現在各燃料之權重）
    const bar = $('simBreakdownBar');
    if (bar) {
      const parts = [
        { k: '燃煤', v: Math.abs(impacts.coal), color: '#64748b' },
        { k: '天然氣', v: Math.abs(impacts.gas), color: '#38bdf8' },
        { k: '燃料油', v: Math.abs(impacts.oil), color: '#f59e0b' },
        { k: '柴油', v: Math.abs(impacts.diesel), color: '#22c55e' },
        { k: '碳費', v: Math.abs(impacts.carbon), color: '#fb7185' }
      ];
      const sumAbs = parts.reduce((a, b) => a + b.v, 0);
      bar.innerHTML = sumAbs > 0
        ? parts.filter((p) => p.v > 0).map((p) => `<span style="width:${(p.v / sumAbs) * 100}%;background:${p.color};" title="${p.k}：${((p.v / sumAbs) * 100).toFixed(1)}%"></span>`).join('')
        : '<span style="width:100%;background:rgba(255,255,255,0.18);"></span>';
    }

    if (state.live.fuelReady) renderCoalImpact();
  }

  function setSimValues(vals) {
    Object.entries(vals).forEach(([id, val]) => {
      const el = $(id);
      if (el) el.value = String(val);
    });
    updateSim();
  }

  function bindPair(rangeId, numId) {
    const r = $(rangeId);
    const n = $(numId);
    if (!r || !n) return;
    r.addEventListener('input', () => { n.value = r.value; updateSim(); });
    n.addEventListener('input', () => { r.value = n.value; updateSim(); });
  }

  // ── 歷年明細表 ────────────────────────────────────────────────────────────
  function renderTable() {
    const tbl = $('dataTable');
    if (!tbl) return;
    const filtered = (arr) => (state.scope === 'actual' ? arr.filter((x) => x.year <= 114) : arr);
    const badge = (t) => (t === '院核預算'
      ? '<span class="pill pill-budget">院核預算</span>'
      : t === '審定決算'
        ? '<span class="pill pill-audit">審定決算</span>'
        : '<span class="pill pill-actual">決算</span>');
    const rowCls = (t) => (t === '院核預算' ? 'row-budget' : t === '審定決算' ? 'row-audit' : '');
    const gasBy = C.byYear(D.DATA.gas);
    const oilBy = C.byYear(D.DATA.fuel_oil);
    const dieselBy = C.byYear(D.DATA.diesel);

    if (state.tableTab === 'overview') {
      let html = '<thead><tr><th scope="col">年度</th><th scope="col">性質</th><th scope="col">煤耗用量(萬噸)</th><th scope="col">煤均價(USD/噸)</th><th scope="col">天然氣(億m³)</th><th scope="col">氣均價(元/m³)</th><th scope="col">燃料油(萬公秉)</th><th scope="col">油均價(元/公秉)</th><th scope="col">柴油(萬公秉)</th><th scope="col">柴均價(元/公秉)</th></tr></thead><tbody>';
      filtered(D.DATA.coal).forEach((c) => {
        const g = gasBy[c.year] || {};
        const o = oilBy[c.year] || {};
        const d = dieselBy[c.year] || {};
        html += `<tr class="${rowCls(c.type)}">
          <td><strong>${c.year}</strong></td>
          <td>${badge(c.type)}</td>
          <td class="num">${C.fmtDec(c.qty == null ? null : c.qty / 1e4, 1)}</td>
          <td class="num">${C.fmtDec(c.price, 2)}</td>
          <td class="num">${C.fmtDec(g.qty == null ? null : g.qty / 1e8, 2)}</td>
          <td class="num">${g.price != null ? C.fmtDec(g.price, 4) : '未揭露'}</td>
          <td class="num">${C.fmtDec(o.qty == null ? null : o.qty / 1e4, 2)}</td>
          <td class="num">${o.price != null ? C.fmtInt(o.price) : '未揭露'}</td>
          <td class="num">${C.fmtDec(d.qty == null ? null : d.qty / 1e4, 2)}</td>
          <td class="num">${d.price != null ? C.fmtInt(d.price) : '未揭露'}</td>
        </tr>`;
      });
      tbl.innerHTML = html + '</tbody>';
    } else {
      const map = {
        coal: { arr: D.DATA.coal, u: '公噸', p: '美元/公噸', c: '億美元', dec: 2, div: 1e8 },
        gas: { arr: D.DATA.gas, u: '立方公尺', p: '元/m³', c: '億元', dec: 4, div: 1e8 },
        fuel_oil: { arr: D.DATA.fuel_oil, u: '公秉', p: '元/公秉', c: '億元', dec: 0, div: 1e8 },
        diesel: { arr: D.DATA.diesel, u: '公秉', p: '元/公秉', c: '億元', dec: 0, div: 1e8 }
      }[state.tableTab];
      let html = `<thead><tr><th scope="col">年度</th><th scope="col">性質</th><th scope="col">年耗用量 (${map.u})</th><th scope="col">月均耗用量 (${map.u})</th><th scope="col">採購均價 (${map.p})</th><th scope="col">年採購成本 (${map.c})</th><th scope="col">月均成本 (${map.c})</th><th scope="col" class="align-left">備註</th></tr></thead><tbody>`;
      filtered(map.arr).forEach((x) => {
        const costStr = x.cost == null ? '未揭露' : C.fmtDec(x.cost / map.div, 2);
        const mCostStr = x.cost == null ? '未揭露' : C.fmtDec(x.cost / 12 / map.div, 2);
        html += `<tr class="${rowCls(x.type)}">
          <td><strong>${x.year}</strong></td>
          <td>${badge(x.type)}</td>
          <td class="num">${C.fmtInt(x.qty)}</td>
          <td class="num">${C.fmtInt(x.qty == null ? null : x.qty / 12)}</td>
          <td class="num">${x.price == null ? '未揭露' : C.fmtDec(x.price, map.dec)}</td>
          <td class="num">${costStr}</td>
          <td class="num">${mCostStr}</td>
          <td class="note-cell">${C.escHtml(x.note || '')}</td>
        </tr>`;
      });
      tbl.innerHTML = html + '</tbody>';
    }
    const wrap = tbl.closest('.table-wrap');
    if (wrap && wrap.scrollLeft) wrap.scrollLeft = 0;
  }

  // ── 外部即時資料載入與剩餘月份損益影響（統一渲染器）───────────────────────
  function getRefYearMonth() {
    const lastCpc = state.live.cpc[state.live.cpc.length - 1];
    if (lastCpc && /^\d{4}-\d{2}$/.test(lastCpc.d)) {
      return { year: Number(lastCpc.d.slice(0, 4)), startMonth: Number(lastCpc.d.slice(5)) };
    }
    const now = new Date();
    return { year: now.getFullYear(), startMonth: now.getMonth() + 1 };
  }

  function renderImpactCard(cfg) {
    const el = $(cfg.id);
    if (!el) return null;
    const { year, startMonth } = getRefYearMonth();
    const r = C.computeFuelImpact({ ...cfg, year, startMonth });
    if (r.error) {
      el.textContent = r.error;
      return null;
    }
    const est = (s) => `<span class="est-val">${s}*</span>`;
    const pf = (v) => v.toLocaleString('zh-TW', { minimumFractionDigits: cfg.pDigits, maximumFractionDigits: cfg.pDigits });
    const qDigits = cfg.qDigits != null ? cfg.qDigits : 1;
    const both = (a) => `<span class="num">${C.f2(a[0])} ／ ${C.f2(a[1])} 億元</span>`;

    const rowsHtml = r.monthly.map((row) => {
      const qCell = (q) => (row.actual ? (q / cfg.qDiv).toFixed(qDigits) : est((q / cfg.qDiv).toFixed(qDigits)));
      const pStr = pf(row.price);
      return `<tr>
        <td>${row.m} 月</td>
        <td class="num">${qCell(row.qs[0])}</td>
        <td class="num">${qCell(row.qs[1])}</td>
        <td class="num">${row.hasPrice ? pStr : est(pStr)}</td>
        <td class="num ${costTone(row.diff)}">${C.sign(row.diff)}${pf(row.diff)}</td>
        <td class="num ${costTone(row.imps[0])}">${C.f2(row.imps[0])}</td>
        <td class="num ${costTone(row.imps[1])}">${C.f2(row.imps[1])}</td>
      </tr>`;
    }).join('');

    el.innerHTML = `
      <p class="impact-scenario-caption">左：${r.roc - 1} 年同月 × 今年累計成長　／　右：${r.roc} 年預算用量${r.k !== 1 ? `；匯率 ${r.k}` : ''}</p>
      <div class="sim-total">
        <span class="sim-total-title">${r.roc} 年 ${r.m0}–12 月（剩餘月份）損益影響</span>
        <span class="val num ${costTone(r.restA[0])}">${C.f2(r.restA[0])} ／ ${C.f2(r.restA[1])} 億元</span>
      </div>
      ${r.m0 > 1 ? `<div class="sim-item"><span>1–${r.m0 - 1} 月已發生</span>${both(r.doneA)}</div>` : ''}
      <div class="sim-item"><span>全年合計</span><strong>${both(r.fullA)}</strong></div>
      <div class="sim-item"><span>${cfg.rawLabel(r)}</span><span class="num">${cfg.priceSummary(r, pf)}</span></div>
      <div class="sim-item"><span>${r.roc} 年${cfg.basis}</span><span class="num">${pf(r.budget.price)} ${cfg.pUnit}</span></div>
      <details class="fold">
        <summary>逐月明細（12 個月）與計算說明</summary>
        <div class="table-wrap" style="margin-top:0.6rem;">
          <table>
            <thead><tr>
              <th scope="col">月份</th>
              <th scope="col">${cfg.qLabel} (${cfg.qUnit})<br>${r.roc - 1}推估成長</th>
              <th scope="col">${cfg.qLabel} (${cfg.qUnit})<br>${r.roc}預算</th>
              <th scope="col">${cfg.pColLabel || '價格'}<br>(${cfg.pUnit})</th>
              <th scope="col">較預算</th>
              <th scope="col">影響 (億元)<br>${r.roc - 1}推估成長</th>
              <th scope="col">影響 (億元)<br>${r.roc}預算</th>
            </tr></thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
        <p class="chart-note">${cfg.note(r)}</p>
      </details>`;
    return r;
  }

  function renderCpcImpact() {
    const r = renderImpactCard({
      id: 'cpcImpact',
      name: '中油天然氣',
      qLabel: '用氣',
      qDiv: 1e8,
      qDigits: 2,
      qUnit: '億m³',
      pUnit: '元/m³',
      pColLabel: '牌價未稅',
      pDigits: 3,
      prices: state.live.cpc,
      conv: (p) => p / 1.05,
      usage: state.live.gas.map((x) => ({ d: x.d, q: x.q * 1000 })),
      budget: (roc) => {
        const b = D.GAS_CONTRACT_BUDGET[roc];
        const row = D.DATA.gas.find((x) => x.year === roc);
        return b && row ? { price: b.p, qty: row.qty, contractQty: b.q } : null;
      },
      share: (() => {
        const { year } = getRefYearMonth();
        const roc = year - 1911;
        const b = D.GAS_CONTRACT_BUDGET[roc];
        const row = D.DATA.gas.find((x) => x.year === roc);
        return b && row && row.qty ? b.q / row.qty : 1;
      })(),
      k: 1,
      basis: '預算統約單價（未稅）',
      rawLabel: (res) => `中油最新牌價（${res.last.eff} 實施，含稅 → 未稅）`,
      priceSummary: (res) => `${res.last.p.toFixed(4)} → ${res.lastP.toFixed(4)} 元/m³`,
      note: (res) => `※ 用氣量為能源署「發電燃料耗用」台電進口液化天然氣實績${res.lastActual ? `（至 ${res.lastActual} 月）` : ''}；* 為推估：「${res.roc - 1}推估成長」= 去年同月 × 今年累計成長 ${((res.growth - 1) * 100).toFixed(1)}%，「${res.roc}預算」= ${res.roc} 年預算用氣 ${(res.budget.qty / 1e8).toFixed(2)} 億m³ 依 ${res.roc - 1} 年逐月分布攤算；牌價未公布月份沿用最新。影響僅計統約部分（占 ${(res.share * 100).toFixed(1)}%，依預算比例），大潭合約另計價不含。正值代表購氣成本增加（損益減少）。資料每日自動更新。`
    });
    if (!r) {
      setText('kpiCpcImpact', '—');
      setText('kpiCpcImpactSub', $('cpcImpact')?.textContent || '無法讀取中油牌價資料。');
      return;
    }
    setText('kpiCpcLabel', `中油牌價・${r.roc} 年 ${r.m0}–12 月損益影響`);
    setHtml('kpiCpcImpact', `<span class="${costTone(r.restA[0])}">${C.f2(r.restA[0])} ／ ${C.f2(r.restA[1])} 億元</span>`);
    setHtml('kpiCpcImpactSub', `左：${r.roc - 1} 推估成長／右：${r.roc} 預算用量｜${C.escHtml(r.last.eff)} 牌價未稅 ${r.lastP.toFixed(2)} 元/m³，較預算 ${toneChip(r.pctDiff, true)}；全年 ${C.f2(r.fullA[0])}／${C.f2(r.fullA[1])} 億元。<a href="#view=sim">詳見損益試算 →</a>`);
  }

  function renderCoalImpact() {
    const fxVal = Number($('fxInput')?.value) || 32.5;
    const r = renderImpactCard({
      id: 'coalImpact',
      name: '進口煤',
      qLabel: '用煤',
      qDiv: 1e4,
      qUnit: '萬噸',
      pUnit: '美元/噸',
      pDigits: 2,
      prices: state.live.coalPrice,
      conv: (p) => p,
      usage: state.live.coal,
      budget: (roc) => D.DATA.coal.find((x) => x.year === roc),
      k: fxVal,
      basis: '預算國際煤價基準',
      rawLabel: (res) => `最新進口燃料煤 CIF（${res.last.d}）`,
      priceSummary: (res, pf) => `${pf(res.lastP)} 美元/噸`,
      note: (res) => `※ 用煤量為能源署「發電燃料耗用」台電煙煤-燃料煤＋亞煙煤；煤價為能源署月報「9-02 進口能源價格」全國燃料煤 CIF 月加權均價，非台電實際採購價（114 年台電加權均價 101.47 美元，低於全國 CIF 114.77 美元）。預算基準 ${res.budget.price.toFixed(2)} 美元未含海運費，CIF 含運費，故本試算<strong>可能高估</strong>影響。${res.lastActual ? `用量實績至 ${res.lastActual} 月；` : ''}* 為推估：「${res.roc - 1}推估成長」= 去年同月 × 今年累計成長 ${((res.growth - 1) * 100).toFixed(1)}%，「${res.roc}預算」= ${res.roc} 年預算量 ${(res.budget.qty / 1e4).toFixed(1)} 萬噸依去年逐月分布攤算；正值代表燃料成本增加（損益減少）。`
    });
    if (!r) {
      setText('kpiCoalImpact', '—');
      setText('kpiCoalImpactSub', $('coalImpact')?.textContent || '無法讀取進口煤價資料。');
      return;
    }
    setText('kpiCoalLabel', `進口煤價・${r.roc} 年 ${r.m0}–12 月損益影響`);
    setHtml('kpiCoalImpact', `<span class="${costTone(r.restA[0])}">${C.f2(r.restA[0])} ／ ${C.f2(r.restA[1])} 億元</span>`);
    setHtml('kpiCoalImpactSub', `左：${r.roc - 1} 推估成長／右：${r.roc} 預算用量｜${C.escHtml(r.last.d)} 燃料煤 CIF ${r.lastP.toFixed(2)} 美元/噸，較預算 ${toneChip(r.pctDiff, true)}；全年 ${C.f2(r.fullA[0])}／${C.f2(r.fullA[1])} 億元。<a href="#view=sim">詳見損益試算 →</a>`);
  }

  function renderOilImpact() {
    const fo = renderImpactCard({
      id: 'fuelOilImpact',
      name: '燃料油',
      qLabel: '用油',
      qDiv: 1e4,
      qUnit: '萬公秉',
      pUnit: '元/公秉',
      pDigits: 0,
      prices: state.live.fuelOilPrice,
      conv: (p) => p / 1.05 - 110,
      usage: state.live.fuelOil,
      budget: (roc) => D.DATA.fuel_oil.find((x) => x.year === roc),
      k: 1,
      basis: '預算燃料油單價',
      rawLabel: (res) => `中油低硫燃料油 S0.5%（${res.last.d}）${res.last.p.toLocaleString()} 元含稅 → 扣稅`,
      priceSummary: (res, pf) => `${pf(res.lastP)} 元/公秉`,
      note: (res) => `※ 用油量為能源署「發電燃料耗用」台電燃料油耗用量；價格為能源署月報「9-01 國內能源價格」中油低硫燃料油(S:0.5%)零售價，扣 5% 營業稅及貨物稅 110 元/公秉換算，非台電實際採購價。預算量為採購量口徑。${res.lastActual ? `用量實績至 ${res.lastActual} 月；` : ''}* 為推估，正值代表成本增加。`
    });
    const di = renderImpactCard({
      id: 'dieselImpact',
      name: '柴油',
      qLabel: '用油',
      qDiv: 1e3,
      qUnit: '千公秉',
      pUnit: '元/公秉',
      pDigits: 0,
      prices: state.live.dieselPrice,
      conv: (p) => (p * 1000) / 1.05 - 3990,
      usage: state.live.diesel,
      budget: (roc) => D.DATA.diesel.find((x) => x.year === roc),
      k: 1,
      basis: '預算柴油單價',
      rawLabel: (res) => `中油超級柴油（${res.last.d}）${res.last.p} 元/公升含稅 → 扣稅`,
      priceSummary: (res, pf) => `${pf(res.lastP)} 元/公秉`,
      note: (res) => `※ 用油量為能源署「發電燃料耗用」台電柴油耗用量；價格為能源署月報「9-01 國內能源價格」中油超級柴油零售價，扣 5% 營業稅及貨物稅 3,990 元/公秉換算，非台電實際採購價。預算量為採購量口徑（含離島）。${res.lastActual ? `用量實績至 ${res.lastActual} 月；` : ''}* 為推估，正值代表成本增加。`
    });
    if (!fo || !di) {
      setText('kpiOilImpact', '—');
      setText('kpiOilImpactSub', '無法設算燃料油／柴油影響。');
      return;
    }
    const rest = [fo.restA[0] + di.restA[0], fo.restA[1] + di.restA[1]];
    setText('kpiOilLabel', `燃料油＋柴油・${fo.roc} 年 ${fo.m0}–12 月損益影響`);
    setHtml('kpiOilImpact', `<span class="${costTone(rest[0])}">${C.f2(rest[0])} ／ ${C.f2(rest[1])} 億元</span>`);
    setHtml('kpiOilImpactSub', `左：${fo.roc - 1} 推估成長／右：${fo.roc} 預算用量｜燃料油 ${C.f2(fo.restA[0])}／${C.f2(fo.restA[1])}（${C.escHtml(fo.last.d)} 扣稅 ${Math.round(fo.lastP).toLocaleString()} 元，預算 ${fo.budget.price.toLocaleString()}）、柴油 ${C.f2(di.restA[0])}／${C.f2(di.restA[1])} 億元。<a href="#view=sim">詳見損益試算 →</a>`);
  }

  // ── 台電會計月報（財務分頁 + 總覽鏡像）────────────────────────────────────
  function renderAccounts() {
    const acc = state.live.accounts;
    const el = $('finBody');
    if (!acc || !el) {
      if (el) el.textContent = '無法讀取會計月報資料。';
      setText('ovFinKpis', '無法讀取會計月報資料。');
      return;
    }
    const s = C.computeSolvencyMetrics(acc);
    state.derived.solvency = s;

    const roc = s.roc;
    const mm = s.mm;
    const row = (code) => acc.is.find((r) => r.code === code) || {};
    const bs = (code) => acc.bs.find((r) => r.code === code)?.amt;
    const pretax = row('64');
    const thermal = row('510108');
    const last = s.currentYearMonthly[s.currentYearMonthly.length - 1] || acc.monthly[acc.monthly.length - 1] || {};
    const isCost = (code) => /^(5|65)/.test(code);
    const diffTone = (v, costLike) => (costLike ? costTone(v) : pnlTone(v));

    const isRows = acc.is.filter((r) => r.lv <= 3 || r.code.startsWith('5101'));
    const isTbl = `<div class="table-wrap"><table>
      <thead><tr><th scope="col">科目</th><th scope="col">1–${mm} 月實際</th><th scope="col">1–${mm} 月預算</th><th scope="col">差異</th><th scope="col">${roc} 年法定預算</th></tr></thead>
      <tbody>${isRows.map((r) => {
        const d = (r.yA ?? 0) - (r.yB ?? 0);
        const pad = Math.max(0.75, 0.75 + (r.lv - 2) * 1.05);
        return `<tr${r.bold ? ' class="row-bold"' : ''}>
          <td style="padding-left:${pad}rem;">${C.escHtml(r.name)}</td>
          <td class="num">${C.fmtDash(r.yA)}</td>
          <td class="num">${C.fmtDash(r.yB)}</td>
          <td class="num ${diffTone(d, isCost(r.code))}">${C.f2(d)}</td>
          <td class="num">${C.fmtDash(r.ann)}</td>
        </tr>`;
      }).join('')}</tbody></table></div>`;

    const bsTbl = `<div class="table-wrap"><table>
      <thead><tr><th scope="col">科目</th><th scope="col">${roc} 年 ${mm} 月底</th></tr></thead>
      <tbody>${acc.bs.filter((r) => r.lv <= 2).map((r) => {
        const pad = Math.max(0.75, 0.75 + (r.lv - 1) * 1.05);
        return `<tr${r.lv === 1 ? ' class="row-bold"' : ''}>
          <td style="padding-left:${pad}rem;">${C.escHtml(r.name)}</td>
          <td class="num">${C.fmtDash(r.amt)}</td>
        </tr>`;
      }).join('')}
      <tr class="row-bold"><td>負債比率</td><td class="num">${s.debtRatio != null ? s.debtRatio.toFixed(1) + '%' : '—'}</td></tr>
      </tbody></table></div>`;

    const titleText = `台電會計月報（${roc} 年 1–${mm} 月）`;
    setText('finTitle', titleText);
    setText('ovFinTitle', titleText);

    const kpiHtml = `
      <div class="kpi-grid">
        <div class="kpi-card ${pretax.yA < 0 ? 'accent-bad' : 'accent-good'}">
          <div class="kpi-label"><span>1–${mm} 月累計稅前損益</span><span class="pill pill-live">自結月報</span></div>
          <div class="kpi-value num"><span class="${pnlTone(pretax.yA)}">${C.fmtDash(pretax.yA)} 億元</span></div>
          <div class="kpi-sub">預算 ${C.fmtDash(pretax.yB)} 億元，差異 <span class="${diffTone((pretax.yA ?? 0) - (pretax.yB ?? 0), false)}">${C.f2((pretax.yA ?? 0) - (pretax.yB ?? 0))}</span> 億；全年法定預算 ${C.fmtDash(pretax.ann)} 億</div>
        </div>
        <div class="kpi-card ${last.pretaxA < 0 ? 'accent-bad' : 'accent-good'}">
          <div class="kpi-label"><span>${mm} 月單月稅前損益</span><span class="pill pill-live">單月</span></div>
          <div class="kpi-value num"><span class="${pnlTone(last.pretaxA)}">${C.fmtDash(last.pretaxA)} 億元</span></div>
          <div class="kpi-sub">預算 ${C.fmtDash(last.pretaxB)} 億元，差異 <span class="${diffTone((last.pretaxA ?? 0) - (last.pretaxB ?? 0), false)}">${C.f2((last.pretaxA ?? 0) - (last.pretaxB ?? 0))}</span> 億元</div>
        </div>
        <div class="kpi-card accent-coal">
          <div class="kpi-label"><span>1–${mm} 月累計火力發電費用</span><span class="pill pill-actual">費用</span></div>
          <div class="kpi-value num">${C.fmtDash(thermal.yA)} 億元</div>
          <div class="kpi-sub">預算 ${C.fmtDash(thermal.yB)} 億元，${(thermal.yA - thermal.yB) >= 0 ? '超支' : '節省'} <span class="${diffTone(thermal.yA - thermal.yB, true)}">${C.f2(thermal.yA - thermal.yB)}</span> 億元（${C.f2(((thermal.yA / thermal.yB) - 1) * 100)}%）</div>
        </div>
        <div class="kpi-card accent-warn">
          <div class="kpi-label"><span>${roc} 年 ${mm} 月底負債比率</span><span class="pill pill-alert">高槓桿</span></div>
          <div class="kpi-value num">${s.debtRatio != null ? s.debtRatio.toFixed(1) + '%' : '—'}</div>
          <div class="kpi-sub">負債 ${C.fmtDash(bs('2'))} ／ 資產 ${C.fmtDash(bs('1'))} 億；保留盈餘合計 ${C.fmtDash(bs('33'))} 億＝累虧 ${C.fmtDash(bs('3303'))}＋未指撥 ${C.fmtDash(bs('3302'))}</div>
        </div>
      </div>`;

    el.innerHTML = `
      ${kpiHtml}
      <div class="chart-box" style="margin:1.15rem 0 1.25rem;"><canvas id="finMonthlyChart" role="img" aria-label="台電逐月稅前淨利實際數與預算數比較"></canvas></div>
      <div class="grid-stmt">
        <div><h3 class="stmt-heading">損益表（累計，億元）</h3>${isTbl}</div>
        <div><h3 class="stmt-heading">資產負債表（億元）</h3>${bsTbl}</div>
      </div>
      <p class="chart-note">※ 台電每月會計月報（自結數，非審定決算）；差異欄紅色代表對損益不利（收入低於預算或成本高於預算），綠色代表對損益有利。</p>`;

    setHtml('ovFinKpis', kpiHtml);
    renderSolvency();

    charts.markDirty(['finMonthlyChart', 'chartSovBridge', 'chartSovCum', 'chartSovAssets', 'chartSovDebt']);
    ['finMonthlyChart', 'chartSovBridge', 'chartSovCum', 'chartSovAssets', 'chartSovDebt'].forEach((id) => charts.renderIfVisible(id));
  }

  // ── 償債能力分頁（修復負毛損／正淨利文案，加上視覺壓力儀表條）───────────
  function renderSolvency() {
    const s = state.derived.solvency;
    if (!s) return;
    const pct = (v, d = 1) => (v == null ? '—' : `${v.toFixed(d)}%`);
    const period = `${Number(s.roc)}/${s.mm}`;

    setText('sovCurrent', pct(s.currentRatio));
    setHtml('sovCurrentSub', `流動資產 ${C.fmtDash(s.cur)} ／ 流動負債 ${C.fmtDash(s.cl)} 億元；扣存貨後速動比率 ${pct(s.quickRatio)}`);
    setMeter('sovCurrentMeter', s.currentRatio != null ? Math.min(100, s.currentRatio) : 0, s.currentRatio < 50 ? 'danger' : s.currentRatio < 100 ? 'warn' : 'ok', `現況 ${pct(s.currentRatio)}`, '安全線 100%');

    setText('sovCash', `${C.fmtDash(s.cash)} 億元`);
    const ratioTxt = s.cashPerDebt != null ? `每 1 元現金對 ${Math.round(s.cashPerDebt)} 元短債` : '現金餘額極低';
    setHtml('sovCashSub', `短期債務 ${C.fmtDash(s.shortDebt)} 億元（短借＋商票＋到期長債），${ratioTxt}`);

    setText('sovInterest', `${C.fmtDash(s.finCost)} 億元`);
    setHtml('sovInterestSub', `1–${s.mm} 月累計；年化約 ${C.fmtDash(s.interestRunRate)} 億元，占營業收入 ${pct(s.interestToRev, 2)}`);

    setText('sovEquity', pct(s.equityRatio, 2));
    setHtml('sovEquitySub', `權益 ${C.fmtDash(s.equity)} 億元；累積虧損 ${C.fmtDash(Math.abs(s.retained))} 億元已吃掉資本 ${pct(s.retainedVsCapital)}`);
    setMeter('sovEquityMeter', s.equityRatio != null ? Math.min(100, s.equityRatio) : 0, s.equityRatio < 15 ? 'danger' : s.equityRatio < 30 ? 'warn' : 'ok', `權益 ${pct(s.equityRatio)}`, `負債 ${pct(s.debtRatio)}`);

    setText('sovStock', `${C.fmtDash(s.stock)} 億元`);
    const stockTxt = s.stockMonths != null ? `約 ${s.stockMonths.toFixed(2)} 個月營業成本，比一般假設的「兩個月安全存量」薄` : '無營業成本可對照';
    setHtml('sovStockSub', stockTxt);
    setMeter('sovStockMeter', s.stockMonths != null ? Math.min(100, (s.stockMonths / 2) * 100) : 0, (s.stockMonths ?? 0) < 1 ? 'danger' : (s.stockMonths ?? 0) < 1.5 ? 'warn' : 'ok', `${s.stockMonths != null ? s.stockMonths.toFixed(2) : '—'} 個月`, '參考 2.0 個月');

    setText('sovHidden', `${C.fmtDash(s.lvit)} 億元`);
    setHtml('sovHiddenSub', `估計應付土地增值稅；其他負債合計 ${C.fmtDash(s.otherLiab)} 億元`);

    setText('sovDesc', `台電 ${period} 會計月報自結數；負債比 ${pct(s.debtRatio)} 只是起點，流動比率、現金對短期債務、利息負擔才是財務韌性的關鍵（單位：億元）`);

    const grossPhrase = s.gross >= 0 ? `毛利僅 ${C.fmtDash(s.gross)} 億元` : `已出現營業毛損 ${C.fmtDash(Math.abs(s.gross))} 億元`;
    const opPhrase = s.opInc >= 0 ? `營業利益 ${C.fmtDash(s.opInc)} 億元` : `營業損失 ${C.fmtDash(Math.abs(s.opInc))} 億元`;
    const pretaxPhrase = s.pretax >= 0 ? `稅前淨利 ${C.fmtDash(s.pretax)} 億元` : `稅前淨損 ${C.fmtDash(Math.abs(s.pretax))} 億元`;
    setText('sovBridgeDesc', `1–${s.mm} 月營業收入 ${C.fmtDash(s.rev)} 億元，扣掉燃料與購電等營業成本 ${C.fmtDash(s.cost)} 億元後${grossPhrase}；再扣除營業費用 ${C.fmtDash(s.opex)} 億後為${opPhrase}，加計業外收支 ${C.fmtDash(s.nonOp)} 億元（其中利息費用 ${C.fmtDash(s.finCost)} 億元），最終${pretaxPhrase}。`);

    const cumDiff = s.cumActual - s.cumBudget;
    const cumVerb = cumDiff < 0 ? '較預算多虧（不利）' : '較預算改善（有利）';
    setText('sovCumDesc', `1–${s.mm} 月累計實際 ${C.fmtDash(s.cumActual)} 億元，對預算 ${C.fmtDash(s.cumBudget)} 億元，${cumVerb} ${C.fmtDash(Math.abs(cumDiff))} 億元；月報自結數。`);
    setText('sovAssetNote', `不動產、廠房及設備 ${C.fmtDash(s.ppe)} 億元占 ${pct(s.asset ? (s.ppe / s.asset) * 100 : null)}，流動資產僅 ${pct(s.asset ? (s.cur / s.asset) * 100 : null)}。`);
    setText('sovDebtNote', `有息負債合計 ${C.fmtDash(s.intDebt)} 億元，其中 ${pct(s.dueWithin1y)} 在一年內到期（短借＋商票＋到期長債）。`);
    setText('sovNote', `※ 流動比率＝流動資產÷流動負債；短期債務＝短期借款＋應付商業本票＋應付到期長期負債；利息費用取損益表「財務成本」累計數，年化＝累計÷${s.mm}×12。皆為台電 ${period} 自結數，非審定決算；月報每月更新，本頁數字隨之自動改變。`);
  }

  function setMeter(id, pctVal, level, leftLabel, rightLabel) {
    const el = $(id);
    if (!el) return;
    el.innerHTML = `
      <div class="meter-track"><div class="meter-fill ${level}" style="width:${Math.max(0, Math.min(100, pctVal)).toFixed(1)}%"></div></div>
      <div class="meter-caption"><span>${leftLabel}</span><span>${rightLabel}</span></div>`;
  }

  // ── 進口煤價匯率效應（修復符號一致性與 2014 離群值）─────────────────────
  function renderCoalFx() {
    const rows = C.computeCoalFxSeries(D.DATA.coal, state.live.fx);
    state.derived.coalFx = rows;
    const desc = $('coalFxDesc');
    if (!rows.length) {
      if (desc) desc.textContent = '匯率資料尚未載入（data/usdtwd.json），無法拆解價格與匯率效果。';
      return;
    }

    const last = rows[rows.length - 1];
    if (desc && last.prevY) {
      const f1 = (v) => v.toLocaleString('zh-TW', { maximumFractionDigits: 1 });
      const fxDir = last.fx < last.prevFx ? '台幣升值' : '台幣貶值';
      const peCost = (last.pe * last.qty) / 1e8;
      const feCost = (last.fe * last.qty) / 1e8;
      desc.textContent = `煤價以美元計價，實際台幣成本還要乘匯率。${last.y} 年台幣煤價 ${f1(last.twd)} 元/公噸、較 ${last.prevY} 年${last.dTwd < 0 ? '少' : '多'} ${f1(Math.abs(last.dTwd))} 元，換算成本${last.costImpact < 0 ? '少' : '多'} ${f1(Math.abs(last.costImpact))} 億元，其中國際煤價貢獻 ${C.sign(peCost)}${f1(peCost)} 億、${fxDir}（年均 ${last.prevFx.toFixed(2)}→${last.fx.toFixed(2)}）貢獻 ${C.sign(feCost)}${f1(feCost)} 億。`;
    }

    const host = $('coalFxTable');
    if (host) {
      const f0 = (v) => `${C.sign(v)}${Math.round(v).toLocaleString('zh-TW')}`;
      const f1 = (v) => `${C.sign(v)}${v.toLocaleString('zh-TW', { maximumFractionDigits: 1 })}`;
      const body = rows.slice(1).map((b) => `<tr>
        <td><strong>${b.y}</strong></td>
        <td class="num">${b.usd.toFixed(2)}</td>
        <td class="num">${b.fx.toFixed(2)}</td>
        <td class="num">${Math.round(b.twd).toLocaleString('zh-TW')}</td>
        <td class="num ${costTone(b.dTwd)}">${f0(b.dTwd)}</td>
        <td class="num ${costTone(b.pe)}">${f1(b.pe)}</td>
        <td class="num ${costTone(b.fe)}">${f1(b.fe)}</td>
        <td class="num ${pnlTone(b.pnlImpact)}">${f1(b.pnlImpact)}</td>
      </tr>`).join('');
      host.innerHTML = `<table>
        <thead><tr>
          <th scope="col">年度</th>
          <th scope="col">煤價<br>(美元/公噸)</th>
          <th scope="col">年均匯率<br>(元/美元)</th>
          <th scope="col">台幣煤價<br>(元/公噸)</th>
          <th scope="col">台幣煤價<br>年變動</th>
          <th scope="col">價格效果<br>(元/公噸)</th>
          <th scope="col">匯率效果<br>(元/公噸)</th>
          <th scope="col">對損益影響<br>(億元，正為節省)</th>
        </tr></thead>
        <tbody>${body}</tbody>
      </table>`;
    }

    charts.markDirty(['chartCoalFx']);
    charts.renderIfVisible('chartCoalFx');
  }

  // ── 資料新鮮度徽章 & 錯誤提示 ──────────────────────────────────────────────
  function showDataNotice(msg) {
    const n = $('dataFallbackNotice');
    if (!n) return;
    n.hidden = false;
    if (msg) {
      const span = document.createElement('div');
      span.style.marginTop = '0.25rem';
      span.textContent = msg;
      n.appendChild(span);
    }
  }

  function updateFreshBadge() {
    const el = $('dataFreshBadge');
    if (!el) return;
    const lastD = (arr) => (arr && arr.length ? arr[arr.length - 1].d : null);
    const cpc = lastD(state.live.cpc);
    const coal = lastD(state.live.coalPrice);
    const gasQ = lastD(state.live.gas);
    const acc = state.live.accounts?.latest
      ? `${Number(state.live.accounts.latest.slice(0, 3))}/${state.live.accounts.latest.slice(3)}`
      : null;
    const parts = [];
    if (cpc) parts.push(`中油氣價 ${cpc}`);
    if (coal) parts.push(`能源署煤油價 ${coal}`);
    if (gasQ) parts.push(`燃料用量 ${gasQ}`);
    if (acc) parts.push(`台電月報 ${acc}`);
    if (!parts.length) return;
    el.textContent = `資料更新：${parts.join(' ・ ')}`;
    el.title = '各來源最新資料月份；能源署月報約落後 2 個月，中油牌價每月 1 日更新';
  }

  // ── 外部 JSON 載入 ────────────────────────────────────────────────────────
  const getJson = (u) => fetch(u, { cache: 'no-cache' })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .catch((e) => { console.warn('[data]', u, e.message); return null; });

  function loadLiveData() {
    const fuelFiles = [
      'cpc_gas', 'taipower_gas_monthly', 'taipower_coal_monthly',
      'taipower_fuel_oil_monthly', 'taipower_diesel_monthly',
      'import_coal_price', 'fuel_oil_price', 'diesel_price'
    ];
    Promise.all(fuelFiles.map((f) => getJson(`data/${f}.json`))).then((res) => {
      const failed = res.filter((v) => v == null).length;
      if (failed) showDataNotice(`${failed} / ${res.length} 個燃料／價格 data/*.json 讀取失敗（詳見 console）。`);
      const [cpc, gas, coal, fuelOil, diesel, coalPrice, fuelOilPrice, dieselPrice] = res.map((v) => v || []);
      state.live.cpc = cpc;
      state.live.gas = gas;
      state.live.coal = coal;
      state.live.fuelOil = fuelOil;
      state.live.diesel = diesel;
      state.live.coalPrice = coalPrice;
      state.live.fuelOilPrice = fuelOilPrice;
      state.live.dieselPrice = dieselPrice;
      state.live.fuelReady = true;

      const lastCpc = cpc[cpc.length - 1];
      if (lastCpc) setText('cpcLiveNote', `最新：${lastCpc.eff} 實施 ${lastCpc.p} 元/m³`);

      renderCpcImpact();
      renderCoalImpact();
      renderOilImpact();
      renderOverviewUsageSummary();

      const liveCharts = ['ovUsageChart', 'cpcHistoryChart', 'gasUsageChart', 'coalUsageChart', 'fuelOilUsageChart', 'dieselUsageChart'];
      charts.markDirty(liveCharts);
      liveCharts.forEach((id) => charts.renderIfVisible(id));
      updateFreshBadge();
    });

    getJson('data/taipower_accounts.json').then((acc) => {
      if (!acc) {
        showDataNotice('台電會計月報（data/taipower_accounts.json）讀取失敗。');
      }
      state.live.accounts = acc;
      renderAccounts();
      updateFreshBadge();
    });

    getJson('data/usdtwd.json').then((fx) => {
      if (!fx) showDataNotice('匯率資料（data/usdtwd.json）讀取失敗。');
      state.live.fx = fx;
      renderCoalFx();
    });
  }

  // ── 啟動與事件綁定 ────────────────────────────────────────────────────────
  function init() {
    // 1. 還原 URL Hash 狀態（修正原本漏掉 solvency 的 bug）
    const h = readHash();
    if (h.scope === 'all' || h.scope === 'actual') state.scope = h.scope;
    if (h.fuel === 'coal_gas' || h.fuel === 'oil_diesel') state.priceFuel = h.fuel;
    if (VALID_OV_USAGE.includes(h.usage)) state.ovUsageFuel = h.usage;
    if (VALID_TABLES.includes(h.table)) state.tableTab = h.table;
    if (VALID_VIEWS.includes(h.view)) state.view = h.view;

    // 2. 綁定所有分頁／切換器
    const viewTabs = wireTablist('viewTabs', {
      attr: 'data-view',
      mode: 'tab',
      label: '頁面分區',
      getValue: () => state.view,
      hashKey: 'view',
      swap: '.panel:not([hidden])',
      onChange: (v) => {
        state.view = v;
        activatePanel(v);
        const rail = document.querySelector('.nav-rail');
        if (rail && rail.getBoundingClientRect().top < 0) {
          rail.scrollIntoView({ block: 'start', behavior: 'smooth' });
        }
      }
    });

    const scopeTabs = wireTablist('scopeToggle', {
      attr: 'data-scope',
      mode: 'group',
      label: '走勢圖顯示範圍',
      getValue: () => state.scope,
      hashKey: 'scope',
      swap: '#priceChart, #qtyChart, #costStackChart',
      onChange: (v) => {
        state.scope = v;
        charts.markDirty(['priceChart', 'qtyChart', 'costStackChart']);
        ['priceChart', 'qtyChart', 'costStackChart'].forEach((id) => charts.renderIfVisible(id));
        renderTable();
      }
    });

    const fuelTabs = wireTablist('priceFuelTabs', {
      attr: 'data-fuel',
      mode: 'tab',
      label: '採購均價燃料別',
      getValue: () => state.priceFuel,
      hashKey: 'fuel',
      swap: '#priceChart',
      onChange: (v) => {
        state.priceFuel = v;
        charts.markDirty(['priceChart']);
        charts.renderIfVisible('priceChart');
      }
    });

    const ovUsageTabs = wireTablist('ovUsageTabs', {
      attr: 'data-usage',
      mode: 'tab',
      label: '逐月耗用量燃料別',
      getValue: () => state.ovUsageFuel,
      hashKey: 'usage',
      swap: '#ovUsageChart',
      onChange: (v) => {
        state.ovUsageFuel = v;
        renderOverviewUsageSummary();
        charts.markDirty(['ovUsageChart']);
        charts.renderIfVisible('ovUsageChart');
      }
    });

    const tableTabs = wireTablist('tableTabs', {
      attr: 'data-tab',
      mode: 'tab',
      label: '明細表燃料別',
      getValue: () => state.tableTab,
      hashKey: 'table',
      swap: '#dataTable',
      onChange: (v) => {
        state.tableTab = v;
        renderTable();
      }
    });

    wireTablist('carbonModeToggle', {
      attr: 'data-carbon-mode',
      mode: 'group',
      label: '碳費試算口徑',
      getValue: () => state.carbonMode,
      onChange: (v) => {
        state.carbonMode = v;
        updateSim();
      }
    });

    // 瀏覽器上一頁／下一頁同步分頁
    window.addEventListener('hashchange', () => {
      const nh = readHash();
      [['view', viewTabs], ['fuel', fuelTabs], ['scope', scopeTabs], ['table', tableTabs], ['usage', ovUsageTabs]].forEach(([key, ref]) => {
        if (!ref || !nh[key]) return;
        const btn = ref.btns.find((b) => b.getAttribute(ref.attr) === nh[key]);
        if (btn && !btn.classList.contains('active')) ref.select(btn, false);
      });
    });

    // 3. 試算器輸入、基準年與情境預設
    bindPair('fxRange', 'fxInput');
    bindPair('coalRange', 'coalDelta');
    bindPair('gasRange', 'gasDelta');
    bindPair('oilRange', 'oilDelta');
    bindPair('dieselRange', 'dieselDelta');
    bindPair('carbonRange', 'carbonDelta');

    $('simBaseYear')?.addEventListener('change', (e) => {
      const fx = e.target.value === '113' ? '32.961' : '32.50';
      setSimValues({ fxRange: fx, fxInput: fx });
    });

    $('simResetBtn')?.addEventListener('click', () => {
      $('simBaseYear').value = '114';
      setSimValues({
        fxRange: '32.50', fxInput: '32.50',
        coalRange: '10', coalDelta: '10',
        gasRange: '1', gasDelta: '1',
        oilRange: '2000', oilDelta: '2000',
        dieselRange: '2000', dieselDelta: '2000',
        carbonRange: '0', carbonDelta: '0'
      });
    });

    document.querySelectorAll('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.preset;
        const presets = {
          default: { fxRange: 32.5, fxInput: 32.5, coalRange: 10, coalDelta: 10, gasRange: 1, gasDelta: 1, oilRange: 2000, oilDelta: 2000, dieselRange: 2000, dieselDelta: 2000, carbonRange: 0, carbonDelta: 0 },
          spike:   { fxRange: 33.5, fxInput: 33.5, coalRange: 30, coalDelta: 30, gasRange: 3.5, gasDelta: 3.5, oilRange: 4000, oilDelta: 4000, dieselRange: 4000, dieselDelta: 4000, carbonRange: 300, carbonDelta: 300 },
          relief:  { fxRange: 31.0, fxInput: 31.0, coalRange: -15, coalDelta: -15, gasRange: -2, gasDelta: -2, oilRange: -2500, oilDelta: -2500, dieselRange: -2500, dieselDelta: -2500, carbonRange: 100, carbonDelta: 100 },
          zero:    { fxRange: 32.5, fxInput: 32.5, coalRange: 0, coalDelta: 0, gasRange: 0, gasDelta: 0, oilRange: 0, oilDelta: 0, dieselRange: 0, dieselDelta: 0, carbonRange: 0, carbonDelta: 0 }
        };
        if (presets[key]) setSimValues(presets[key]);
      });
    });

    // 4. CSV 匯出（含 URL.revokeObjectURL 防止記憶體洩漏）與列印
    $('exportCsvBtn')?.addEventListener('click', () => {
      const csv = C.buildCsv(D.DATA);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'taipower_fossil_fuel_101_116.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    $('printBtn')?.addEventListener('click', () => window.print());

    // 5. 列印自動展開所有摺疊區塊與未繪製分頁圖表
    let foldState = null;
    const openAllFolds = () => {
      charts.renderAllForPrint();
      if (foldState) return;
      const ds = [...document.querySelectorAll('details.fold')];
      foldState = ds.map((d) => d.open);
      ds.forEach((d) => { d.open = true; });
    };
    const restoreFolds = () => {
      if (!foldState) return;
      document.querySelectorAll('details.fold').forEach((d, i) => { d.open = Boolean(foldState[i]); });
      foldState = null;
    };
    window.addEventListener('beforeprint', openAllFolds);
    window.addEventListener('afterprint', restoreFolds);
    if (window.matchMedia) {
      const mq = window.matchMedia('print');
      if (mq.addEventListener) mq.addEventListener('change', (e) => (e.matches ? openAllFolds() : restoreFolds()));
    }

    // 6. 首次渲染（不依賴 Chart.js 的部分先行）
    renderKpis();
    renderTariffTable();
    renderPowerFlowNote();
    renderUnitCostNote();
    updateSim();
    renderTable();

    if (!charts.hasChart()) {
      const notice = $('chartFallbackNotice');
      if (notice) notice.hidden = false;
      console.warn('Chart.js 未載入（chart.umd.min.js 缺失或被封鎖），已跳過繪圖，明細表與試算器仍可使用。');
    }
    activatePanel(state.view);
    loadLiveData();
  }

  init();
})();
