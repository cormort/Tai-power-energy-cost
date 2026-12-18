/* global window, Chart, TaipowerData, TaipowerCalc */
(function (global) {
  'use strict';

  const C = global.TaipowerCalc;

  // ── 統一視覺色盤（與 styles.css 完全對齊）──────────────────────────────────
  const PALETTE = {
    ink: '#111c24',
    navy: '#142a3a',
    muted: '#5c6975',
    grid: 'rgba(205, 197, 180, 0.55)',
    coal: '#334155',
    coalSoft: 'rgba(51, 65, 85, 0.78)',
    coalBudget: 'rgba(51, 65, 85, 0.36)',
    gas: '#0b6e99',
    gasSoft: 'rgba(11, 110, 153, 0.82)',
    gasLight: 'rgba(11, 110, 153, 0.35)',
    oil: '#c26d0e',
    oilSoft: 'rgba(194, 109, 14, 0.85)',
    diesel: '#15803d',
    dieselSoft: 'rgba(21, 128, 61, 0.85)',
    good: '#0f766e',
    goodSoft: 'rgba(15, 118, 110, 0.84)',
    goodBudget: 'rgba(15, 118, 110, 0.28)',
    bad: '#b91c1c',
    badSoft: 'rgba(185, 28, 28, 0.84)',
    badBudget: 'rgba(185, 28, 28, 0.28)',
    copper: '#d96b27',
    slateMid: '#8a97a4',
    slateSoft: 'rgba(138, 151, 164, 0.55)'
  };

  function hasChart() {
    return typeof Chart !== 'undefined';
  }

  function applyChartTheme() {
    if (!hasChart()) return;
    Chart.defaults.font.family = "'Noto Sans TC', -apple-system, BlinkMacSystemFont, sans-serif";
    Chart.defaults.font.size = 12;
    Chart.defaults.color = PALETTE.muted;
    Chart.defaults.borderColor = PALETTE.grid;
    Chart.defaults.plugins.tooltip.backgroundColor = 'rgba(14, 29, 40, 0.94)';
    Chart.defaults.plugins.tooltip.titleColor = '#f6f3ec';
    Chart.defaults.plugins.tooltip.bodyColor = '#e2e8f0';
    Chart.defaults.plugins.tooltip.borderColor = 'rgba(217, 107, 39, 0.45)';
    Chart.defaults.plugins.tooltip.borderWidth = 1;
    Chart.defaults.plugins.tooltip.padding = 10;
    Chart.defaults.plugins.tooltip.cornerRadius = 8;
    Chart.defaults.plugins.legend.labels.usePointStyle = true;
    Chart.defaults.plugins.legend.labels.boxWidth = 9;
    Chart.defaults.plugins.legend.labels.padding = 14;
  }

  // 缺口陰影外掛：把沒有公開資料的月份畫成柔和灰帶
  const gapBandsPlugin = {
    id: 'gapBands',
    beforeDatasetsDraw(chart, _args, opts) {
      const ranges = (opts && opts.ranges) || [];
      const area = chart.chartArea;
      if (!area || !ranges.length) return;
      const ctx = chart.ctx;
      ctx.save();
      ctx.fillStyle = 'rgba(148, 163, 184, 0.18)';
      ranges.forEach((r) => {
        const x1 = chart.scales.x.getPixelForValue(r[0]);
        const x2 = chart.scales.x.getPixelForValue(r[1]);
        ctx.fillRect(x1, area.top, Math.max(x2 - x1, 2), area.bottom - area.top);
      });
      ctx.restore();
    }
  };

  function createChartManager(getState) {
    const built = new Set();
    const dirty = new Set();

    function destroyChart(id) {
      if (!hasChart() || !id) return;
      const prev = Chart.getChart(id);
      if (prev) prev.destroy();
      built.delete(id);
    }

    function markDirty(ids) {
      ids.forEach((id) => dirty.add(id));
    }

    function isVisible(id) {
      const el = document.getElementById(id);
      return Boolean(el && el.offsetParent !== null);
    }

    function getFiltered(arr) {
      return getState().scope === 'actual' ? arr.filter((x) => x.year <= 114) : arr;
    }

    // ── 個別圖表繪製函式 ───────────────────────────────────────────────────
    function renderPriceChart() {
      const { DATA } = global.TaipowerData;
      const st = getState();
      const coal = getFiltered(DATA.coal);
      const gas = getFiltered(DATA.gas);
      const oil = getFiltered(DATA.fuel_oil);
      const diesel = getFiltered(DATA.diesel);
      const labels = coal.map((x) => x.year + (x.year >= 115 ? '(預)' : ''));
      const segDash = (ctx) => (coal[ctx.p1DataIndex] && coal[ctx.p1DataIndex].year >= 115 ? [6, 4] : undefined);

      let datasets;
      let scales;
      if (st.priceFuel === 'coal_gas') {
        datasets = [
          {
            label: '燃煤均價 (美元/公噸)',
            data: coal.map((x) => x.price),
            borderColor: PALETTE.coal,
            backgroundColor: 'rgba(51, 65, 85, 0.08)',
            yAxisID: 'yCoal',
            tension: 0.25,
            borderWidth: 2.5,
            pointRadius: 3,
            segment: { borderDash: segDash }
          },
          {
            label: '天然氣均價 (元/m³)',
            data: gas.map((x) => (x.price != null ? Number(x.price.toFixed(2)) : null)),
            borderColor: PALETTE.gas,
            backgroundColor: 'rgba(11, 110, 153, 0.08)',
            yAxisID: 'yGas',
            tension: 0.25,
            borderWidth: 2.5,
            pointRadius: 3,
            segment: { borderDash: segDash }
          }
        ];
        scales = {
          x: { grid: { display: false } },
          yCoal: { type: 'linear', position: 'left', title: { display: true, text: '美元 / 公噸' } },
          yGas: { type: 'linear', position: 'right', grid: { drawOnChartArea: false }, title: { display: true, text: '新台幣元 / m³' } }
        };
      } else {
        datasets = [
          {
            label: '燃料油均價 (元/公秉)',
            data: oil.map((x) => x.price),
            borderColor: PALETTE.oil,
            backgroundColor: PALETTE.oilSoft,
            yAxisID: 'yOil',
            tension: 0.25,
            borderWidth: 2.5,
            pointRadius: 3,
            segment: { borderDash: segDash }
          },
          {
            label: '柴油均價 (元/公秉)',
            data: diesel.map((x) => x.price),
            borderColor: PALETTE.diesel,
            backgroundColor: PALETTE.dieselSoft,
            yAxisID: 'yOil',
            tension: 0.25,
            borderWidth: 2.5,
            pointRadius: 3,
            segment: { borderDash: segDash }
          }
        ];
        scales = {
          x: { grid: { display: false } },
          yOil: { type: 'linear', position: 'left', title: { display: true, text: '新台幣元 / 公秉' } }
        };
      }

      destroyChart('priceChart');
      new Chart(document.getElementById('priceChart').getContext('2d'), {
        type: 'line',
        data: { labels, datasets },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: { legend: { position: 'bottom' } },
          scales
        }
      });
    }

    function renderQtyChart() {
      const { DATA } = global.TaipowerData;
      const coal = getFiltered(DATA.coal);
      const gas = getFiltered(DATA.gas);
      const labels = coal.map((x) => x.year + (x.year >= 115 ? '(預)' : ''));
      destroyChart('qtyChart');
      new Chart(document.getElementById('qtyChart').getContext('2d'), {
        type: 'bar',
        data: {
          labels,
          datasets: [
            {
              label: '燃煤年耗用量 (萬公噸)',
              data: coal.map((x) => Number((x.qty / 1e4).toFixed(1))),
              backgroundColor: coal.map((x) => (x.year >= 115 ? PALETTE.coalBudget : PALETTE.coalSoft)),
              yAxisID: 'yCoal',
              borderRadius: 4
            },
            {
              label: '天然氣年耗用量 (億 m³)',
              data: gas.map((x) => Number((x.qty / 1e8).toFixed(2))),
              type: 'line',
              borderColor: PALETTE.gas,
              backgroundColor: PALETTE.gas,
              yAxisID: 'yGas',
              tension: 0.25,
              borderWidth: 2.5,
              pointRadius: 3
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: { legend: { position: 'bottom' } },
          scales: {
            x: { grid: { display: false } },
            yCoal: { type: 'linear', position: 'left', title: { display: true, text: '萬公噸' }, min: 0 },
            yGas: { type: 'linear', position: 'right', grid: { drawOnChartArea: false }, title: { display: true, text: '億立方公尺' }, min: 0 }
          }
        }
      });
    }

    function renderCostStackChart() {
      const { DATA } = global.TaipowerData;
      const coal = getFiltered(DATA.coal).filter((x) => x.year >= 102);
      const gas = getFiltered(DATA.gas).filter((x) => x.year >= 102);
      const oil = getFiltered(DATA.fuel_oil).filter((x) => x.year >= 102);
      const diesel = getFiltered(DATA.diesel).filter((x) => x.year >= 102);
      const labels = coal.map((x) => x.year + (x.year >= 115 ? '(預)' : ''));

      destroyChart('costStackChart');
      new Chart(document.getElementById('costStackChart').getContext('2d'), {
        type: 'bar',
        data: {
          labels,
          datasets: [
            { label: '天然氣 (億元)', data: gas.map((x) => Number((x.cost / 1e8).toFixed(1))), backgroundColor: PALETTE.gas },
            { label: '燃煤 (億元, 匯率32.5估算)', data: coal.map((x) => Number(((x.ntd_cost || x.cost * 32.5) / 1e8).toFixed(1))), backgroundColor: PALETTE.coal },
            { label: '燃料油 (億元)', data: oil.map((x) => Number((x.cost / 1e8).toFixed(1))), backgroundColor: PALETTE.oil },
            { label: '柴油 (億元)', data: diesel.map((x) => Number((x.cost / 1e8).toFixed(1))), backgroundColor: PALETTE.diesel }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: { legend: { position: 'bottom' } },
          scales: {
            x: { stacked: true, grid: { display: false } },
            y: { stacked: true, title: { display: true, text: '新台幣億元' } }
          }
        }
      });
    }

    function renderOpCostChart() {
      const { DATA } = global.TaipowerData;
      const oc = DATA.operating_costs;
      const shared = ['自發電燃料成本', '外部購電費用', '折舊', '用人費用', '利息', '稅捐及規費'];
      const other114 = Number((oc['114']['總成本'] - shared.reduce((a, c) => a + oc['114'][c], 0)).toFixed(2));
      const labels = shared.concat(['其他項目（維護費等）']);

      destroyChart('opCostChart');
      new Chart(document.getElementById('opCostChart').getContext('2d'), {
        type: 'bar',
        data: {
          labels,
          datasets: [
            {
              label: '113 年度 (億元)',
              data: shared.map((c) => oc['113'][c] ?? null).concat([null]),
              backgroundColor: PALETTE.slateSoft,
              borderRadius: 4
            },
            {
              label: '114 年度 (億元)',
              data: shared.map((c) => oc['114'][c]).concat([other114]),
              backgroundColor: PALETTE.gasSoft,
              borderRadius: 4
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { position: 'bottom' },
            tooltip: {
              callbacks: {
                label: (c) => `${c.dataset.label}：${c.parsed.y == null ? '未揭露' : C.fmtDec(c.parsed.y, 2) + ' 億元'}`
              }
            }
          },
          scales: {
            x: { grid: { display: false }, ticks: { autoSkip: false, maxRotation: 35, minRotation: 0, font: { size: 11 } } },
            y: { title: { display: true, text: '新台幣億元' } }
          }
        }
      });
    }

    function renderTariffChart() {
      const { TARIFF, UNIT_COST } = global.TaipowerData;
      const labels = TARIFF.map((x) => x.year + (x.pill === 'budget' ? '(預)' : ''));
      const forecastFrom = TARIFF.findIndex((x) => x.pill === 'budget');

      destroyChart('tariffChart');
      new Chart(document.getElementById('tariffChart').getContext('2d'), {
        type: 'line',
        data: {
          labels,
          datasets: [
            {
              label: '平均售電單價 (元/度)',
              data: TARIFF.map((x) => x.price),
              borderColor: PALETTE.good,
              backgroundColor: 'rgba(15, 118, 110, 0.1)',
              tension: 0.2,
              borderWidth: 2.8,
              pointRadius: 3.5,
              segment: { borderDash: (c) => (c.p1DataIndex >= forecastFrom ? [6, 4] : undefined) }
            },
            {
              label: '單位成本 (元/度)',
              data: TARIFF.map((x) => x.unitCost),
              borderColor: PALETTE.bad,
              backgroundColor: 'rgba(185, 28, 28, 0.08)',
              tension: 0.2,
              borderWidth: 2.8,
              pointRadius: 3.5,
              segment: { borderDash: (c) => (c.p1DataIndex >= forecastFrom ? [6, 4] : undefined) }
            },
            {
              label: '單位成本（同口徑，剔除轉直供）',
              data: TARIFF.map((x) => C.sameBasisUnit(UNIT_COST, x.year)),
              borderColor: PALETTE.slateMid,
              backgroundColor: 'rgba(138, 151, 164, 0.12)',
              borderDash: [5, 4],
              pointRadius: 3,
              pointBackgroundColor: PALETTE.slateMid,
              tension: 0.2,
              borderWidth: 2,
              spanGaps: false
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: { legend: { position: 'bottom' } },
          scales: {
            x: { grid: { display: false } },
            y: { title: { display: true, text: '新台幣元 / 度' }, suggestedMin: 2.0, suggestedMax: 4.2 }
          }
        }
      });
    }

    function renderPpChart() {
      const { EXTRA } = global.TaipowerData;
      destroyChart('ppChart');
      new Chart(document.getElementById('ppChart').getContext('2d'), {
        type: 'bar',
        data: {
          labels: EXTRA.purchased_power.map((x) => x.cat),
          datasets: [
            { label: '114 決算金額 (億元)', data: EXTRA.purchased_power.map((x) => x.c114), backgroundColor: PALETTE.gasSoft, yAxisID: 'yAmt', borderRadius: 4 },
            { label: '116 預算金額 (億元)', data: EXTRA.purchased_power.map((x) => x.c116), backgroundColor: PALETTE.slateSoft, yAxisID: 'yAmt', borderRadius: 4 },
            { label: '114 均價 (元/度)', data: EXTRA.purchased_power.map((x) => x.p114), type: 'line', borderColor: PALETTE.copper, backgroundColor: PALETTE.copper, yAxisID: 'yPrice', tension: 0.2, borderWidth: 2.5, pointRadius: 3.5 }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: { legend: { position: 'bottom' } },
          scales: {
            x: { grid: { display: false } },
            yAmt: { type: 'linear', position: 'left', title: { display: true, text: '新台幣億元' } },
            yPrice: { type: 'linear', position: 'right', grid: { drawOnChartArea: false }, title: { display: true, text: '元 / 度' }, min: 0 }
          }
        }
      });
    }

    function renderGasMonthlyChart() {
      const { EXTRA } = global.TaipowerData;
      destroyChart('gasMonthlyChart');
      new Chart(document.getElementById('gasMonthlyChart').getContext('2d'), {
        type: 'bar',
        data: {
          labels: EXTRA.gas_114_monthly.map((x) => x.m),
          datasets: [
            { label: '統約購氣量 (億m³)', data: EXTRA.gas_114_monthly.map((x) => x.t_q), backgroundColor: PALETTE.gasSoft, stack: 'q', yAxisID: 'yQ', borderRadius: 3 },
            { label: '大潭購氣量 (億m³)', data: EXTRA.gas_114_monthly.map((x) => x.d_q), backgroundColor: PALETTE.gasLight, stack: 'q', yAxisID: 'yQ', borderRadius: 3 },
            { label: '統約單價 (元/m³)', data: EXTRA.gas_114_monthly.map((x) => x.t_p), type: 'line', borderColor: PALETTE.navy, backgroundColor: PALETTE.navy, yAxisID: 'yP', borderWidth: 2.2, pointRadius: 2.5 },
            { label: '大潭單價 (元/m³)', data: EXTRA.gas_114_monthly.map((x) => x.d_p), type: 'line', borderColor: PALETTE.bad, backgroundColor: PALETTE.bad, yAxisID: 'yP', borderWidth: 2.2, pointRadius: 2.5 }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: { legend: { position: 'bottom' } },
          scales: {
            x: { stacked: true, grid: { display: false } },
            yQ: { type: 'linear', position: 'left', stacked: true, title: { display: true, text: '億 m³' } },
            yP: { type: 'linear', position: 'right', grid: { drawOnChartArea: false }, title: { display: true, text: '元 / m³' } }
          }
        }
      });
    }

    function renderCpcChart() {
      const { EXTRA } = global.TaipowerData;
      const st = getState();
      const cpcMap = Object.fromEntries(EXTRA.cpc_gas_history.concat(st.live.cpc || []).map((x) => [x.d, x.p]));
      const keys = Object.keys(cpcMap).sort();
      if (!keys.length) return;
      const lastYm = keys[keys.length - 1];
      const endY = Number(lastYm.slice(0, 4));
      const endM = Number(lastYm.slice(5));
      const labels = [];
      const values = [];
      for (let y = 2009; y <= endY; y++) {
        const maxM = y === endY ? endM : 12;
        for (let m = 1; m <= maxM; m++) {
          const k = C.ym(y, m);
          labels.push(k);
          values.push(cpcMap[k] !== undefined ? cpcMap[k] : null);
        }
      }
      const gapRanges = [];
      let prev = -1;
      values.forEach((v, i) => {
        if (v == null) return;
        if (prev >= 0 && i - prev > 1) gapRanges.push([prev, i]);
        prev = i;
      });
      const isolated = (i) => values[i] != null && values[i - 1] == null && values[i + 1] == null;

      destroyChart('cpcHistoryChart');
      new Chart(document.getElementById('cpcHistoryChart').getContext('2d'), {
        type: 'line',
        data: {
          labels,
          datasets: [{
            label: '中油電業用戶牌價 (元/m³)',
            data: values,
            borderColor: PALETTE.gas,
            backgroundColor: 'rgba(11, 110, 153, 0.09)',
            fill: true,
            spanGaps: false,
            pointRadius: (c) => (isolated(c.dataIndex) ? 4 : 0),
            pointBackgroundColor: PALETTE.gas,
            borderWidth: 2
          }]
        },
        plugins: [gapBandsPlugin],
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { position: 'bottom' },
            gapBands: { ranges: gapRanges },
            tooltip: {
              callbacks: {
                label: (c) => `中油牌價：${c.parsed.y == null ? '無公開月資料' : c.parsed.y.toFixed(3) + ' 元/m³'}`
              }
            }
          },
          scales: {
            x: { grid: { display: false }, ticks: { maxTicksLimit: 10 } },
            y: { title: { display: true, text: '新台幣元 / m³' } }
          }
        }
      });
    }

    function renderUsageChart(id, rows, div, unit) {
      destroyChart(id);
      if (!rows || !rows.length) return;
      const lastY = Number(rows[rows.length - 1].d.slice(0, 4));
      const byDate = Object.fromEntries(rows.map((x) => [x.d, x.q]));
      const colors = [PALETTE.slateMid, PALETTE.gas, PALETTE.copper];
      const datasets = [lastY - 2, lastY - 1, lastY].map((yy, i) => ({
        label: `${yy - 1911} 年`,
        data: Array.from({ length: 12 }, (_, k) => {
          const val = byDate[C.ym(yy, k + 1)];
          return val != null ? val / div : null;
        }),
        borderColor: colors[i],
        backgroundColor: colors[i],
        borderWidth: i === 2 ? 3 : 2,
        borderDash: i === 0 ? [4, 4] : undefined,
        pointRadius: i === 2 ? 3.5 : 0,
        tension: 0.22
      }));

      new Chart(document.getElementById(id).getContext('2d'), {
        type: 'line',
        data: { labels: Array.from({ length: 12 }, (_, k) => `${k + 1}月`), datasets },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { position: 'bottom' },
            tooltip: {
              callbacks: {
                label: (c) => `${c.dataset.label}：${c.parsed.y == null ? '尚未公布' : c.parsed.y.toFixed(2) + ' ' + unit}`
              }
            }
          },
          scales: {
            x: { grid: { display: false } },
            y: { title: { display: true, text: unit } }
          }
        }
      });
    }

    function renderOverviewUsageChart() {
      const st = getState();
      const map = {
        gas: { rows: st.live.gas, div: 1e5, unit: '億 m³', label: '進口液化天然氣' },
        coal: { rows: st.live.coal, div: 1e4, unit: '萬公噸', label: '煙煤＋亞煙煤' },
        fuel_oil: { rows: st.live.fuelOil, div: 1e4, unit: '萬公秉', label: '燃料油耗用量' },
        diesel: { rows: st.live.diesel, div: 1e3, unit: '千公秉', label: '柴油耗用量' }
      };
      const cfg = map[st.ovUsageFuel] || map.gas;
      renderUsageChart('ovUsageChart', cfg.rows, cfg.div, cfg.unit);
    }

    function renderCoalBenchChart() {
      const { EXTRA } = global.TaipowerData;
      destroyChart('coalBenchChart');
      new Chart(document.getElementById('coalBenchChart').getContext('2d'), {
        type: 'bar',
        data: {
          labels: EXTRA.coal_benchmark.map((x) => x.cat),
          datasets: [
            { label: '113 台電', data: EXTRA.coal_benchmark.map((x) => x.tp113), backgroundColor: PALETTE.coalSoft, borderRadius: 4 },
            { label: '113 亞太煤價', data: EXTRA.coal_benchmark.map((x) => x.ap113), backgroundColor: PALETTE.slateSoft, borderRadius: 4 },
            { label: '114 台電', data: EXTRA.coal_benchmark.map((x) => x.tp114), backgroundColor: PALETTE.gasSoft, borderRadius: 4 },
            { label: '114 亞太煤價', data: EXTRA.coal_benchmark.map((x) => x.ap114), backgroundColor: PALETTE.gasLight, borderRadius: 4 }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { position: 'bottom' } },
          scales: {
            x: { grid: { display: false } },
            y: { title: { display: true, text: '美元 / 公噸' } }
          }
        }
      });
    }

    function renderGenMixChart() {
      const { EXTRA } = global.TaipowerData;
      destroyChart('genMixChart');
      new Chart(document.getElementById('genMixChart').getContext('2d'), {
        type: 'bar',
        data: {
          labels: EXTRA.gen_mix.map((x) => x.cat),
          datasets: [
            { label: '113 年度實績 (億度)', data: EXTRA.gen_mix.map((x) => x.g113), backgroundColor: PALETTE.slateSoft, borderRadius: 4 },
            { label: '114 年度實績 (億度)', data: EXTRA.gen_mix.map((x) => x.g114), backgroundColor: PALETTE.goodSoft, borderRadius: 4 }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { position: 'bottom' } },
          scales: {
            x: { grid: { display: false }, ticks: { font: { size: 11 } } },
            y: { title: { display: true, text: '億度' } }
          }
        }
      });
    }

    function renderCoalFxChart() {
      const st = getState();
      const rows = st.derived.coalFx || [];
      if (!rows.length) return;
      destroyChart('chartCoalFx');
      const fxVals = rows.map((x) => x.fx);
      new Chart(document.getElementById('chartCoalFx').getContext('2d'), {
        data: {
          labels: rows.map((x) => `${x.y}`),
          datasets: [
            { type: 'bar', label: '台幣計價煤價（元/公噸）', data: rows.map((x) => x.twd), backgroundColor: PALETTE.coalSoft, borderRadius: 4, yAxisID: 'y', order: 2 },
            { type: 'line', label: '年均匯率（元/美元）', data: fxVals, borderColor: PALETTE.copper, backgroundColor: 'rgba(217, 107, 39, 0.1)', borderWidth: 2.4, pointRadius: 3, tension: 0.25, yAxisID: 'y1', order: 1 }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { position: 'bottom' },
            tooltip: {
              callbacks: {
                label: (c) => (c.dataset.yAxisID === 'y1'
                  ? `年均匯率：${c.parsed.y.toFixed(2)} 元/美元`
                  : `台幣煤價：${Math.round(c.parsed.y).toLocaleString('zh-TW')} 元/公噸（美元 ${rows[c.dataIndex].usd} 元）`)
              }
            }
          },
          scales: {
            y: { position: 'left', title: { display: true, text: '元 / 公噸' }, ticks: { callback: (v) => v.toLocaleString('zh-TW') } },
            y1: { position: 'right', title: { display: true, text: '匯率（元/美元）' }, grid: { display: false }, min: Math.floor(Math.min(...fxVals) - 1), max: Math.ceil(Math.max(...fxVals) + 1) },
            x: { grid: { display: false } }
          }
        }
      });
    }

    function renderProfitTrend() {
      const { PROFIT_TREND } = global.TaipowerData;
      destroyChart('chartProfitTrend');
      const labels = PROFIT_TREND.map((x) => `${x.y}${x.type === '預算' ? '(預)' : ''}`);
      const vals = PROFIT_TREND.map((x) => x.v);
      const bg = PROFIT_TREND.map((x) => (x.type === '預算'
        ? (x.v < 0 ? PALETTE.badBudget : PALETTE.goodBudget)
        : (x.v < 0 ? PALETTE.badSoft : PALETTE.goodSoft)));
      const border = PROFIT_TREND.map((x) => (x.type === '預算'
        ? (x.v < 0 ? PALETTE.bad : PALETTE.good)
        : 'rgba(0,0,0,0)'));

      new Chart(document.getElementById('chartProfitTrend').getContext('2d'), {
        type: 'bar',
        data: {
          labels,
          datasets: [{ data: vals, backgroundColor: bg, borderColor: border, borderWidth: 1.5, borderRadius: 4, barPercentage: 0.68 }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          layout: { padding: { top: 24, bottom: 16 } },
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: (c) => `${PROFIT_TREND[c.dataIndex].y} 年（${PROFIT_TREND[c.dataIndex].type}）：${C.fmtDec(c.parsed.y, 2)} 億元`
              }
            }
          },
          scales: {
            y: { title: { display: true, text: '億元' }, ticks: { callback: (v) => v.toLocaleString('zh-TW') } },
            x: { grid: { display: false } }
          }
        },
        plugins: [{
          id: 'profitLabels',
          afterDatasetsDraw(chart) {
            const { ctx } = chart;
            const meta = chart.getDatasetMeta(0);
            ctx.save();
            ctx.font = '600 11px "JetBrains Mono", monospace';
            ctx.fillStyle = PALETTE.navy;
            ctx.textAlign = 'center';
            PROFIT_TREND.forEach((x, i) => {
              const bar = meta.data[i];
              if (!bar) return;
              ctx.fillText(x.v.toFixed(0), bar.x, x.v >= 0 ? bar.y - 7 : bar.y + 14);
            });
            ctx.restore();
          }
        }]
      });
    }

    function renderFinMonthlyChart() {
      const s = getState().derived.solvency;
      if (!s) return;
      const ms = s.currentYearMonthly;
      destroyChart('finMonthlyChart');
      new Chart(document.getElementById('finMonthlyChart').getContext('2d'), {
        type: 'bar',
        data: {
          labels: ms.map((x) => `${Number(x.ym.slice(3))}月`),
          datasets: [
            { label: '稅前淨利 實際', data: ms.map((x) => x.pretaxA), backgroundColor: ms.map((x) => (x.pretaxA < 0 ? PALETTE.badSoft : PALETTE.goodSoft)), borderRadius: 4 },
            { label: '稅前淨利 預算', data: ms.map((x) => x.pretaxB), backgroundColor: PALETTE.slateSoft, borderRadius: 4 }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { position: 'bottom' },
            tooltip: { callbacks: { label: (c) => `${c.dataset.label}：${C.fmtDec(c.parsed.y, 2)} 億元` } }
          },
          scales: {
            x: { grid: { display: false } },
            y: { title: { display: true, text: '新台幣億元' } }
          }
        }
      });
    }

    // 損益瀑布圖：修正毛損為負或業外為正時的柱體配色與數值標籤位置
    function renderSovBridge() {
      const s = getState().derived.solvency;
      if (!s) return;
      destroyChart('chartSovBridge');
      const steps = [
        { label: s.gross >= 0 ? '營業毛利' : '營業毛損', v: s.gross, kind: 'sub' },
        { label: '營業費用', v: -s.opex, kind: s.opex > 0 ? 'out' : 'in' },
        { label: s.opInc >= 0 ? '營業利益' : '營業損失', v: s.opInc, kind: 'sub' },
        { label: '業外收支', v: s.nonOp, kind: s.nonOp < 0 ? 'out' : 'in' },
        { label: s.pretax >= 0 ? '稅前淨利' : '稅前淨損', v: s.pretax, kind: 'final' }
      ];
      let run = 0;
      const bars = steps.map((st) => {
        if (st.kind === 'sub' || st.kind === 'final') {
          run = st.v;
          return [Math.min(0, st.v), Math.max(0, st.v)];
        }
        const from = run;
        run += st.v;
        return [Math.min(from, run), Math.max(from, run)];
      });
      const color = (st) => {
        if (st.kind === 'out') return PALETTE.badSoft;
        if (st.kind === 'in') return PALETTE.goodSoft;
        if (st.kind === 'final') return st.v < 0 ? PALETTE.navy : PALETTE.good;
        return st.v < 0 ? 'rgba(51, 65, 85, 0.85)' : PALETTE.gasSoft;
      };

      new Chart(document.getElementById('chartSovBridge').getContext('2d'), {
        type: 'bar',
        data: {
          labels: steps.map((x) => x.label),
          datasets: [{ data: bars, backgroundColor: steps.map(color), borderRadius: 4, barPercentage: 0.58 }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          layout: { padding: { top: 24, bottom: 20 } },
          plugins: {
            legend: { display: false },
            tooltip: { callbacks: { label: (c) => `${steps[c.dataIndex].label}：${C.fmtDec(steps[c.dataIndex].v, 2)} 億元` } }
          },
          scales: {
            y: { title: { display: true, text: '億元' }, ticks: { callback: (v) => v.toLocaleString('zh-TW') } },
            x: { grid: { display: false } }
          }
        },
        plugins: [{
          id: 'waterfallLabels',
          afterDatasetsDraw(chart) {
            const { ctx, scales } = chart;
            const meta = chart.getDatasetMeta(0);
            ctx.save();
            ctx.font = '600 11.5px "JetBrains Mono", monospace';
            ctx.fillStyle = PALETTE.navy;
            ctx.textAlign = 'center';
            steps.forEach((st, i) => {
              const el = meta.data[i];
              if (!el) return;
              const [lo, hi] = bars[i];
              const yTop = scales.y.getPixelForValue(hi);
              const yBot = scales.y.getPixelForValue(lo);
              const y = st.v >= 0 ? yTop - 7 : yBot + 14;
              ctx.fillText(st.v.toFixed(1), el.x, y);
            });
            ctx.restore();
          }
        }]
      });
    }

    function renderSovCum() {
      const s = getState().derived.solvency;
      if (!s) return;
      destroyChart('chartSovCum');
      new Chart(document.getElementById('chartSovCum').getContext('2d'), {
        type: 'line',
        data: {
          labels: s.cumSeries.map((x) => x.monthLabel),
          datasets: [
            { label: '累計稅前 實際', data: s.cumSeries.map((x) => x.actual), borderColor: PALETTE.bad, backgroundColor: 'rgba(185, 28, 28, 0.1)', borderWidth: 2.6, fill: true, tension: 0.25, pointRadius: 3.5 },
            { label: '累計稅前 預算', data: s.cumSeries.map((x) => x.budget), borderColor: PALETTE.coal, backgroundColor: 'rgba(51, 65, 85, 0.06)', borderDash: [6, 4], borderWidth: 2, fill: true, tension: 0.25, pointRadius: 3 }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { position: 'bottom' },
            tooltip: { callbacks: { label: (c) => `${c.dataset.label}：${C.fmtDec(c.parsed.y, 2)} 億元` } }
          },
          scales: {
            y: { title: { display: true, text: '累計億元' }, ticks: { callback: (v) => v.toLocaleString('zh-TW') } },
            x: { grid: { display: false } }
          }
        }
      });
    }

    function renderSovAssets() {
      const acc = getState().live.accounts;
      if (!acc) return;
      destroyChart('chartSovAssets');
      const pick = [
        ['14', '不動產、廠房及設備'],
        ['19', '其他資產'],
        ['11', '流動資產'],
        ['16', '投資性不動產'],
        ['15', '使用權資產'],
        ['13', '基金、投資及長期應收款'],
        ['17', '無形資產']
      ];
      const get = (c) => {
        const r = (acc.bs || []).find((x) => x.code === c);
        return r ? r.amt : 0;
      };
      const items = pick.map(([c, n]) => [n, get(c)]).filter(([, v]) => v > 0);
      new Chart(document.getElementById('chartSovAssets').getContext('2d'), {
        type: 'doughnut',
        data: {
          labels: items.map((x) => x[0]),
          datasets: [{
            data: items.map((x) => x[1]),
            backgroundColor: ['#142a3a', '#475569', '#0b6e99', '#0f766e', '#c26d0e', '#94a3b8', '#cbd5e1'],
            borderWidth: 2,
            borderColor: '#ffffff'
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '58%',
          plugins: {
            legend: { position: 'bottom', labels: { font: { size: 11 } } },
            tooltip: {
              callbacks: {
                label: (c) => {
                  const total = c.dataset.data.reduce((a, b) => a + b, 0);
                  return `${c.label}：${C.fmtDec(c.parsed, 2)} 億元（${((c.parsed / total) * 100).toFixed(1)}%）`;
                }
              }
            }
          }
        }
      });
    }

    function renderSovDebt() {
      const acc = getState().live.accounts;
      if (!acc) return;
      destroyChart('chartSovDebt');
      const get = (c) => {
        const r = (acc.bs || []).find((x) => x.code === c);
        return r ? r.amt : 0;
      };
      const items = [
        ['長期借款', get('240104'), false],
        ['應付公司債券', get('240101'), false],
        ['應付商業本票', get('210103'), true],
        ['短期借款', get('210102'), true],
        ['應付到期長期負債', get('210107'), true]
      ].filter((x) => x[1] > 0);

      new Chart(document.getElementById('chartSovDebt').getContext('2d'), {
        type: 'bar',
        data: {
          labels: items.map((x) => x[0]),
          datasets: [{
            data: items.map((x) => x[1]),
            backgroundColor: items.map((x) => (x[2] ? PALETTE.badSoft : PALETTE.navy)),
            borderRadius: 4
          }]
        },
        options: {
          indexAxis: 'y',
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: (c) => `${items[c.dataIndex][2] ? '短期（一年內到期）' : '長期'}：${C.fmtDec(c.parsed.x, 2)} 億元`
              }
            }
          },
          scales: {
            x: { title: { display: true, text: '新台幣億元' } },
            y: { grid: { display: false } }
          }
        }
      });
    }

    const RENDERERS = {
      ovUsageChart: renderOverviewUsageChart,
      priceChart: renderPriceChart,
      qtyChart: renderQtyChart,
      costStackChart: renderCostStackChart,
      opCostChart: renderOpCostChart,
      tariffChart: renderTariffChart,
      ppChart: renderPpChart,
      gasMonthlyChart: renderGasMonthlyChart,
      cpcHistoryChart: renderCpcChart,
      gasUsageChart: () => renderUsageChart('gasUsageChart', getState().live.gas, 1e5, '億 m³'),
      coalUsageChart: () => renderUsageChart('coalUsageChart', getState().live.coal, 1e4, '萬公噸'),
      fuelOilUsageChart: () => renderUsageChart('fuelOilUsageChart', getState().live.fuelOil, 1e4, '萬公秉'),
      dieselUsageChart: () => renderUsageChart('dieselUsageChart', getState().live.diesel, 1e3, '千公秉'),
      coalBenchChart: renderCoalBenchChart,
      genMixChart: renderGenMixChart,
      chartCoalFx: renderCoalFxChart,
      chartProfitTrend: renderProfitTrend,
      finMonthlyChart: renderFinMonthlyChart,
      chartSovBridge: renderSovBridge,
      chartSovCum: renderSovCum,
      chartSovAssets: renderSovAssets,
      chartSovDebt: renderSovDebt
    };

    const PANELS = {
      overview: ['ovUsageChart', 'priceChart', 'qtyChart', 'costStackChart', 'opCostChart'],
      tariff: ['tariffChart'],
      sim: [],
      power: ['ppChart', 'gasMonthlyChart', 'cpcHistoryChart', 'gasUsageChart', 'coalUsageChart', 'fuelOilUsageChart', 'dieselUsageChart', 'coalBenchChart', 'genMixChart', 'chartCoalFx'],
      finance: ['chartProfitTrend', 'finMonthlyChart'],
      solvency: ['chartSovBridge', 'chartSovCum', 'chartSovAssets', 'chartSovDebt'],
      detail: []
    };

    function renderIfVisible(id, force) {
      if (!hasChart() || !isVisible(id)) return false;
      const fn = RENDERERS[id];
      if (!fn) return false;
      if (!force && built.has(id) && !dirty.has(id)) {
        const inst = Chart.getChart(id);
        if (inst) { inst.resize(); return true; }
      }
      try {
        fn();
        built.add(id);
        dirty.delete(id);
        return true;
      } catch (err) {
        console.error(`[chart:${id}]`, err);
        return false;
      }
    }

    function ensurePanel(panelName) {
      (PANELS[panelName] || []).forEach((id) => renderIfVisible(id, false));
    }

    function renderAllForPrint() {
      Object.keys(RENDERERS).forEach((id) => {
        if (!built.has(id) || dirty.has(id)) renderIfVisible(id, true);
      });
    }

    return {
      hasChart,
      applyChartTheme,
      markDirty,
      renderIfVisible,
      ensurePanel,
      renderAllForPrint
    };
  }

  global.TaipowerCharts = { createChartManager };
})(window);
