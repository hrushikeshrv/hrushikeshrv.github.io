// Savings goal planner: state, plan math, and rendering.
(() => {
  const STORAGE_KEY = 'savings-planner-v1';
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  const TYPES = [
    { key: 'hysa',   name: 'High-yield savings', color: 'var(--series-1)', defaultRate: 4.0,
      why: 'Money you need within about a year. Keep it safe and easy to get to.' },
    { key: 'treas',  name: 'CDs & T-bills',      color: 'var(--series-2)', defaultRate: 4.5,
      why: 'Goals 1 to 3 years out. Lock in a steady rate with almost no risk.' },
    { key: 'bonds',  name: 'Bond funds',         color: 'var(--series-3)', defaultRate: 5.0,
      why: 'Goals a few years out. Steadier than stocks, better growth than cash.' },
    { key: 'stocks', name: 'Index funds',        color: 'var(--series-4)', defaultRate: 7.0,
      why: 'Long-term goals. There is time to ride out market dips for higher growth.' },
  ];

  // How a goal's money is split based on how many years are left until it's due.
  const GLIDE = [
    { maxYears: 1,        label: 'Under 1 year', mix: { hysa: 1.0, treas: 0.0, bonds: 0.0, stocks: 0.0 } },
    { maxYears: 3,        label: '1 to 3 years', mix: { hysa: 0.5, treas: 0.5, bonds: 0.0, stocks: 0.0 } },
    { maxYears: 5,        label: '3 to 5 years', mix: { hysa: 0.1, treas: 0.3, bonds: 0.4, stocks: 0.2 } },
    { maxYears: 10,       label: '5 to 10 years', mix: { hysa: 0.0, treas: 0.1, bonds: 0.3, stocks: 0.6 } },
    { maxYears: Infinity, label: '10+ years',    mix: { hysa: 0.0, treas: 0.0, bonds: 0.1, stocks: 0.9 } },
  ];

  const TERMS = {
    short:  { label: 'Short term',  test: m => m < 36 },
    medium: { label: 'Medium term', test: m => m < 120 },
    long:   { label: 'Long term',   test: () => true },
  };

  const GOAL_COLORS = ['--series-1', '--series-2', '--series-3', '--series-4', '--series-5', '--series-6', '--series-7', '--series-8'].map(v => `var(${v})`);

  const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  const fmt = v => money.format(Math.round(v) || 0);
  const esc = Charts.escapeHtml;

  // ---------- state ----------

  let state = load() || defaultState();
  let tableView = 'month';
  let uid = state.goals.reduce((m, g) => Math.max(m, g.id), 0) + 1;

  function defaultStart() {
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() + 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }

  function blankGoal(id) {
    return { id, name: '', amount: '', start: defaultStart(), date: '', saved: '' };
  }

  function defaultState() {
    return {
      goals: [blankGoal(1)],
      rates: Object.fromEntries(TYPES.map(t => [t.key, t.defaultRate])),
    };
  }

  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (s && Array.isArray(s.goals)) {
        s.rates = Object.assign(Object.fromEntries(TYPES.map(t => [t.key, t.defaultRate])), s.rates);
        // Older saves had one shared start month; copy it onto each goal.
        for (const g of s.goals) if (!g.start) g.start = s.start || defaultStart();
        delete s.start;
        return s;
      }
    } catch (e) { /* ignore bad saved data */ }
    return null;
  }

  function save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) { /* storage full or blocked */ }
  }

  // ---------- date helpers (year + 0-based month, no time zones) ----------

  function parseMonth(s) {
    const m = /^(\d{4})-(\d{2})/.exec(s || '');
    return m ? { y: +m[1], m: +m[2] - 1 } : null;
  }
  const monthIndex = d => d.y * 12 + d.m;
  const fromIndex = i => ({ y: Math.floor(i / 12), m: i % 12 });
  const monthLabel = d => `${MONTHS[d.m]} ${d.y}`;

  // ---------- plan math ----------

  function bracketFor(yearsLeft) {
    return GLIDE.findIndex(b => yearsLeft <= b.maxYears + 1e-9);
  }

  function termFor(months) {
    return Object.keys(TERMS).find(k => TERMS[k].test(months));
  }

  function checkGoal(g) {
    const amount = Number(g.amount);
    const saved = Number(g.saved) || 0;
    const start = parseMonth(g.start);
    const due = parseMonth(g.date);
    if (!g.amount || !(amount > 0)) return { error: 'Enter a target amount', field: 'amount' };
    if (!start) return { error: 'Pick a start month', field: 'start' };
    if (!due) return { error: 'Pick a date', field: 'date' };
    const months = monthIndex(due) - monthIndex(start);
    if (months < 1) return { error: 'Need-by date must be after the start month', field: 'date' };
    if (saved < 0) return { error: 'Already saved can’t be negative', field: 'saved' };
    return { months, amount, saved, startIdx: monthIndex(start), due };
  }

  // Works out a level monthly deposit for one goal. Money follows the glide path,
  // so the expected return changes month to month as the due date gets closer.
  function planGoal(g, info, monthlyRates) {
    const N = info.months;
    const mixes = [];
    const brackets = [];
    const r = [];
    for (let t = 0; t < N; t++) {
      const b = bracketFor((N - t) / 12);
      brackets.push(b);
      mixes.push(GLIDE[b].mix);
      r.push(TYPES.reduce((sum, ty) => sum + GLIDE[b].mix[ty.key] * monthlyRates[ty.key], 0));
    }
    // growth[k] = how much $1 deposited at the start of month k is worth at the due date.
    const growth = new Array(N + 1);
    growth[N] = 1;
    for (let k = N - 1; k >= 0; k--) growth[k] = growth[k + 1] * (1 + r[k]);
    const depositFactor = growth.slice(0, N).reduce((a, b) => a + b, 0);
    const savedFuture = info.saved * growth[0];
    const monthly = Math.max(0, (info.amount - savedFuture) / depositFactor);

    const balance = [];
    const principal = [];
    let b = info.saved;
    for (let t = 0; t < N; t++) {
      b = (b + monthly) * (1 + r[t]);
      balance.push(b);
      principal.push(info.saved + monthly * (t + 1));
    }
    return { ...g, ...info, monthly, mixes, brackets, balance, principal, term: termFor(N) };
  }

  function buildPlan() {
    const monthlyRates = {};
    for (const t of TYPES) monthlyRates[t.key] = Math.pow(1 + (Number(state.rates[t.key]) || 0) / 100, 1 / 12) - 1;

    const checks = new Map();
    const goals = [];
    for (const g of state.goals) {
      const info = checkGoal(g);
      checks.set(g.id, info);
      if (!info.error) goals.push(planGoal(g, info, monthlyRates));
    }
    if (!goals.length) return { goals, checks, rows: [] };

    // The timeline runs from the earliest goal start to the latest due date.
    // Each goal's offset says which plan month its own month 0 lands on.
    const startIdx = Math.min(...goals.map(g => g.startIdx));
    for (const g of goals) g.offset = g.startIdx - startIdx;
    const T = Math.max(...goals.map(g => g.offset + g.months));
    const rows = [];
    for (let t = 0; t <= T; t++) {
      const row = {
        t,
        date: fromIndex(startIdx + t),
        contrib: Object.fromEntries(TYPES.map(ty => [ty.key, 0])),
        balance: Object.fromEntries(TYPES.map(ty => [ty.key, 0])),
        total: 0,
        totalBalance: 0,
        principal: 0,
        perGoal: [],
        notes: [],
      };
      for (const g of goals) {
        const k = t - g.offset; // month number within this goal
        if (k >= 0 && k < g.months) {
          const mix = g.mixes[k];
          for (const ty of TYPES) {
            row.contrib[ty.key] += g.monthly * mix[ty.key];
            row.balance[ty.key] += g.balance[k] * mix[ty.key];
          }
          row.total += g.monthly;
          row.totalBalance += g.balance[k];
          row.principal += g.principal[k];
          row.perGoal.push({ goal: g, amount: g.monthly, mix, balance: g.balance[k] });
          if (k === 0 && t > 0) {
            row.notes.push(`Start saving for ${g.name || 'goal'} (${fmt(g.monthly)}/mo)`);
          } else if (k > 0 && g.brackets[k] !== g.brackets[k - 1]) {
            row.notes.push(`Shift ${g.name || 'goal'} to a safer mix (${GLIDE[g.brackets[k]].label.toLowerCase()} left)`);
          }
        } else if (k === g.months) {
          row.notes.push(`Goal reached: ${g.name || 'goal'} (${fmt(g.amount)})`);
        }
      }
      row.best = TYPES.reduce((a, b) => (row.contrib[b.key] > row.contrib[a.key] + 1e-9 ? b : a), TYPES[0]);
      rows.push(row);
    }
    return { goals, checks, rows, T };
  }

  // ---------- rendering: goals editor ----------

  const $ = id => document.getElementById(id);

  function renderGoalsTable() {
    const body = $('goalsBody');
    body.innerHTML = '';
    if (!state.goals.length) {
      body.innerHTML = '<tr><td colspan="8" class="hint">No goals yet. Click "Add goal" to start.</td></tr>';
      return;
    }
    for (const g of state.goals) {
      const tr = document.createElement('tr');
      tr.dataset.id = g.id;
      tr.innerHTML = `
        <td><input type="text" data-field="name" placeholder="e.g. Vacation" aria-label="Goal name" value="${esc(g.name || '')}"></td>
        <td><span class="money"><input type="number" min="0" step="any" inputmode="decimal" data-field="amount" aria-label="Target amount in dollars" placeholder="0" value="${g.amount ?? ''}"></span></td>
        <td><input type="month" data-field="start" aria-label="Start saving" value="${esc(g.start || '')}"></td>
        <td><input type="date" data-field="date" aria-label="Need it by" value="${esc(g.date || '')}"></td>
        <td><span class="money"><input type="number" min="0" step="any" inputmode="decimal" data-field="saved" aria-label="Already saved in dollars" placeholder="0" value="${g.saved ?? ''}"></span></td>
        <td class="term-cell"></td>
        <td class="num monthly-cell"></td>
        <td><button type="button" class="icon-btn" data-remove aria-label="Remove ${esc(g.name || 'goal')}" title="Remove">&times;</button></td>`;
      body.appendChild(tr);
    }
  }

  function updateGoalCells(plan) {
    const byId = new Map(plan.goals.map(g => [g.id, g]));
    for (const tr of $('goalsBody').querySelectorAll('tr[data-id]')) {
      const id = +tr.dataset.id;
      const info = plan.checks.get(id);
      const g = byId.get(id);
      const termCell = tr.querySelector('.term-cell');
      const monthlyCell = tr.querySelector('.monthly-cell');
      const raw = state.goals.find(x => x.id === id);
      const untouched = raw && !raw.amount && !raw.date;
      tr.querySelectorAll('input').forEach(i => i.removeAttribute('aria-invalid'));
      if (g) {
        termCell.innerHTML = `<span class="badge ${g.term}" title="${g.months} months away">${TERMS[g.term].label}</span>`;
        monthlyCell.innerHTML = `<strong>${fmt(g.monthly)}</strong>/mo`;
      } else {
        termCell.innerHTML = '';
        monthlyCell.innerHTML = untouched || !info ? '<span class="hint">&mdash;</span>' : `<span class="err">${esc(info.error)}</span>`;
        if (info && !untouched) tr.querySelector(`[data-field="${info.field}"]`).setAttribute('aria-invalid', 'true');
      }
    }
  }

  function renderAssumptions() {
    $('rates').innerHTML = TYPES.map(t => `
      <label><span class="fit"><i class="swatch" style="background:${t.color}"></i>${t.name}</span>
        <span class="pct"><input type="number" step="0.1" min="0" max="30" data-rate="${t.key}" value="${state.rates[t.key]}" aria-label="${t.name} yearly return"></span>
      </label>`).join('');

    const head = `<thead><tr><th>Time left</th>${TYPES.map(t => `<th class="num"><span class="fit"><i class="swatch" style="background:${t.color}"></i>${t.name}</span></th>`).join('')}</tr></thead>`;
    const rows = GLIDE.map(b => `<tr><td>${b.label}</td>${TYPES.map(t => `<td class="num">${b.mix[t.key] ? Math.round(b.mix[t.key] * 100) + '%' : '&ndash;'}</td>`).join('')}</tr>`).join('');
    $('glideTable').innerHTML = head + `<tbody>${rows}</tbody>`;
  }

  // ---------- rendering: results ----------

  function renderTiles(plan) {
    const first = plan.rows[0];
    const peak = plan.rows.reduce((a, r) => (r.total > a.total + 0.5 ? r : a), first);
    const totalDeposits = plan.goals.reduce((s, g) => s + g.monthly * g.months, 0);
    const totalSaved = plan.goals.reduce((s, g) => s + g.saved, 0);
    const totalTargets = plan.goals.reduce((s, g) => s + g.amount, 0);
    const growth = Math.max(0, totalTargets - totalDeposits - totalSaved);
    const counts = { short: 0, medium: 0, long: 0 };
    plan.goals.forEach(g => counts[g.term]++);
    const termText = Object.keys(counts).filter(k => counts[k]).map(k => `${counts[k]} ${k}`).join(' · ');
    const last = plan.rows[plan.rows.length - 1].date;

    const tiles = [
      { label: 'Most you’ll save in a month', value: fmt(peak.total), note: `From ${MONTHS_LONG[peak.date.m]} ${peak.date.y} (${peak.perGoal.length} goal${peak.perGoal.length > 1 ? 's' : ''} at once)` },
      { label: 'Total of your goals', value: fmt(totalTargets), note: `${plan.goals.length} goal${plan.goals.length > 1 ? 's' : ''}: ${termText} term` },
      { label: 'Total you put in', value: fmt(totalDeposits + totalSaved), note: totalSaved ? `Includes ${fmt(totalSaved)} already saved` : 'Monthly deposits only' },
      { label: 'Estimated investment growth', value: fmt(growth), note: `Plan runs ${MONTHS[first.date.m]} ${first.date.y} to ${MONTHS[last.m]} ${last.y}` },
    ];
    $('tiles').innerHTML = tiles.map(t => `<div class="tile"><div class="label">${t.label}</div><div class="value">${t.value}</div><div class="note">${esc(t.note)}</div></div>`).join('');
  }

  function renderCharts(plan) {
    const labels = plan.rows.map(r => r.date);
    const titleFor = i => MONTHS_LONG[labels[i].m] + ' ' + labels[i].y;
    const endTitle = i => 'End of ' + titleFor(i);

    Charts.render($('chartBalance'), {
      labels, fmt, titleFor: endTitle, ariaLabel: 'Stacked area chart of projected balance by investment type',
      series: TYPES.map(t => ({ name: t.name, color: t.color, values: plan.rows.map(r => r.balance[t.key]) })),
    });

    Charts.render($('chartGrowth'), {
      labels, fmt, titleFor: endTitle, ariaLabel: 'Stacked area chart of deposits versus investment growth',
      series: [
        { name: 'Money you put in', color: 'var(--series-1)', values: plan.rows.map(r => r.principal) },
        { name: 'Investment growth', color: 'var(--series-2)', values: plan.rows.map(r => Math.max(0, r.totalBalance - r.principal)) },
      ],
    });

    const shown = plan.goals.slice(0, GOAL_COLORS.length);
    Charts.render($('chartGoals'), {
      labels, fmt, titleFor: endTitle, type: 'line', ariaLabel: 'Line chart of each goal balance over time',
      note: plan.goals.length > shown.length ? `Showing the first ${shown.length} goals. All goals are in the table below.` : '',
      series: shown.map((g, k) => ({
        name: g.name || `Goal ${k + 1}`, color: GOAL_COLORS[k], endDot: true,
        values: plan.rows.map(r => (r.t >= g.offset && r.t < g.offset + g.months ? g.balance[r.t - g.offset] : null)),
      })),
    });

    Charts.render($('chartSplit'), {
      labels, fmt, titleFor, step: true, ariaLabel: 'Stacked step chart of monthly deposit by investment type',
      series: TYPES.map(t => ({ name: t.name, color: t.color, values: plan.rows.map(r => r.contrib[t.key]) })),
    });
  }

  function fitCell(type, amount) {
    if (!(amount > 0.5)) return '<span class="hint">Nothing to invest</span>';
    return `<span class="fit" title="${esc(type.why)}"><i class="swatch" style="background:${type.color}"></i>${type.name}</span>`;
  }

  function mixText(mix) {
    return TYPES.filter(t => mix[t.key]).map(t => `${Math.round(mix[t.key] * 100)}% ${t.name}`).join(', ');
  }

  function renderPlanTable(plan) {
    const table = $('planTable');
    const typeHeads = TYPES.map(t => `<th class="num"><span class="fit"><i class="swatch" style="background:${t.color}"></i>${t.name}</span></th>`).join('');
    $('planHint').textContent = tableView === 'month'
      ? 'Click a month to see how it splits across your goals. Hover a "best fit" for the reason.'
      : 'Totals for each calendar year. "Best fit" is where most of that year’s money goes.';

    if (tableView === 'month') {
      const head = `<thead><tr><th>Month</th><th class="num">Save this month</th>${typeHeads}<th>Best fit</th><th class="num">Balance after</th><th>Notes</th></tr></thead>`;
      const body = plan.rows.map(r => `
        <tr class="row${r.date.m === 0 && r.t > 0 ? ' year-start' : ''}" data-t="${r.t}" tabindex="0" aria-expanded="false">
          <td><span class="caret">&#9656;</span> ${monthLabel(r.date)}</td>
          <td class="num total">${fmt(r.total)}</td>
          ${TYPES.map(t => `<td class="num">${r.contrib[t.key] > 0.5 ? fmt(r.contrib[t.key]) : '&ndash;'}</td>`).join('')}
          <td>${fitCell(r.best, r.total)}</td>
          <td class="num">${fmt(r.totalBalance)}</td>
          <td class="notes">${r.notes.map(n => `<div>${esc(n)}</div>`).join('')}</td>
        </tr>`).join('');
      table.innerHTML = head + `<tbody>${body}</tbody>`;
    } else {
      const years = new Map();
      for (const r of plan.rows) {
        if (!years.has(r.date.y)) years.set(r.date.y, { y: r.date.y, total: 0, contrib: Object.fromEntries(TYPES.map(t => [t.key, 0])), end: 0, notes: [] });
        const Y = years.get(r.date.y);
        Y.total += r.total;
        TYPES.forEach(t => (Y.contrib[t.key] += r.contrib[t.key]));
        Y.end = r.totalBalance;
        Y.notes.push(...r.notes.filter(n => n.startsWith('Goal reached')));
      }
      const head = `<thead><tr><th>Year</th><th class="num">Save this year</th>${typeHeads}<th>Best fit</th><th class="num">Year-end balance</th><th>Notes</th></tr></thead>`;
      const body = [...years.values()].map(Y => {
        const best = TYPES.reduce((a, b) => (Y.contrib[b.key] > Y.contrib[a.key] + 1e-9 ? b : a), TYPES[0]);
        return `<tr>
          <td>${Y.y}</td>
          <td class="num total">${fmt(Y.total)}</td>
          ${TYPES.map(t => `<td class="num">${Y.contrib[t.key] > 0.5 ? fmt(Y.contrib[t.key]) : '&ndash;'}</td>`).join('')}
          <td>${fitCell(best, Y.total)}</td>
          <td class="num">${fmt(Y.end)}</td>
          <td class="notes">${Y.notes.map(n => `<div>${esc(n)}</div>`).join('')}</td>
        </tr>`;
      }).join('');
      table.innerHTML = head + `<tbody>${body}</tbody>`;
    }
  }

  function toggleDetail(tr, plan) {
    const open = tr.classList.toggle('open');
    tr.setAttribute('aria-expanded', open);
    if (!open) { tr.nextElementSibling?.classList.contains('detail') && tr.nextElementSibling.remove(); return; }
    const r = plan.rows[+tr.dataset.t];
    const detail = document.createElement('tr');
    detail.className = 'detail';
    const goalsPart = r.perGoal.length
      ? `<table class="detail-table"><thead><tr><th>Goal</th><th>Term</th><th class="num">Deposit</th><th>How to split it</th><th class="num">Goal balance after</th></tr></thead><tbody>
          ${r.perGoal.map(p => `<tr>
            <td>${esc(p.goal.name || 'Unnamed goal')}</td>
            <td><span class="badge ${p.goal.term}">${TERMS[p.goal.term].label}</span></td>
            <td class="num">${fmt(p.amount)}</td>
            <td>${mixText(p.mix)}</td>
            <td class="num">${fmt(p.balance)} <span class="hint">of ${fmt(p.goal.amount)}</span></td>
          </tr>`).join('')}
        </tbody></table>`
      : '<p class="hint">No goals are active this month, so there is nothing to deposit.</p>';

    const total = r.totalBalance;
    const share = v => (total > 0 ? Math.round((v / total) * 100) : 0);
    const held = TYPES.filter(t => r.balance[t.key] > 0.5);
    const balancePart = total > 0.5
      ? `<div class="mix-bar" role="img" aria-label="Balance split: ${held.map(t => `${t.name} ${share(r.balance[t.key])}%`).join(', ')}">
          ${held.map(t => `<i style="flex:${r.balance[t.key]};background:${t.color}"></i>`).join('')}
        </div>
        <table class="detail-table"><thead><tr><th>Investment type</th><th class="num">Should have saved</th><th class="num">Share</th></tr></thead><tbody>
          ${TYPES.map(t => `<tr>
            <td><span class="fit"><i class="swatch" style="background:${t.color}"></i>${t.name}</span></td>
            <td class="num">${r.balance[t.key] > 0.5 ? fmt(r.balance[t.key]) : '&ndash;'}</td>
            <td class="num">${r.balance[t.key] > 0.5 ? share(r.balance[t.key]) + '%' : '&ndash;'}</td>
          </tr>`).join('')}
          <tr class="sum"><td>Total</td><td class="num">${fmt(total)}</td><td class="num">100%</td></tr>
        </tbody></table>
        <p class="hint">That's ${fmt(r.principal)} you put in plus about ${fmt(Math.max(0, total - r.principal))} in growth.</p>`
      : '<p class="hint">Nothing should be saved at this point. Any finished goals have been paid out.</p>';

    const inner = `<div class="detail-grid">
        <div><h4>This month's deposits by goal</h4>${goalsPart}</div>
        <div><h4>Where your savings should be by the end of ${MONTHS_LONG[r.date.m]} ${r.date.y}</h4>${balancePart}</div>
      </div>`;
    detail.innerHTML = `<td colspan="${TYPES.length + 5}">${inner}</td>`;
    tr.after(detail);
  }

  // ---------- main update ----------

  let currentPlan = null;

  function update() {
    save();
    const plan = buildPlan();
    currentPlan = plan;
    updateGoalCells(plan);
    const hasPlan = plan.goals.length > 0;
    $('emptyState').hidden = hasPlan;
    $('resultsBody').hidden = !hasPlan;
    if (!hasPlan) return;
    renderTiles(plan);
    renderCharts(plan);
    renderPlanTable(plan);
  }

  let pending = 0;
  function scheduleUpdate() {
    clearTimeout(pending);
    pending = setTimeout(update, 150);
  }

  // ---------- events ----------

  $('goalsBody').addEventListener('input', e => {
    const field = e.target.dataset.field;
    const tr = e.target.closest('tr[data-id]');
    if (!field || !tr) return;
    const g = state.goals.find(x => x.id === +tr.dataset.id);
    g[field] = field === 'amount' || field === 'saved' ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value;
    scheduleUpdate();
  });

  $('goalsBody').addEventListener('click', e => {
    const btn = e.target.closest('[data-remove]');
    if (!btn) return;
    const id = +btn.closest('tr').dataset.id;
    state.goals = state.goals.filter(g => g.id !== id);
    renderGoalsTable();
    update();
  });

  $('addGoal').addEventListener('click', () => {
    state.goals.push(blankGoal(uid++));
    renderGoalsTable();
    update();
    const rows = $('goalsBody').querySelectorAll('tr[data-id]');
    rows[rows.length - 1]?.querySelector('input')?.focus();
  });

  $('clearAll').addEventListener('click', () => {
    if (state.goals.length && !confirm('Remove all goals?')) return;
    state.goals = [];
    renderGoalsTable();
    update();
  });

  $('rates').addEventListener('input', e => {
    const key = e.target.dataset.rate;
    if (!key) return;
    state.rates[key] = Number(e.target.value) || 0;
    scheduleUpdate();
  });

  document.querySelector('.seg').addEventListener('click', e => {
    const btn = e.target.closest('button[data-view]');
    if (!btn) return;
    tableView = btn.dataset.view;
    document.querySelectorAll('.seg button').forEach(b => {
      b.classList.toggle('on', b === btn);
      b.setAttribute('aria-pressed', b === btn);
    });
    if (currentPlan) renderPlanTable(currentPlan);
  });

  $('planTable').addEventListener('click', e => {
    const tr = e.target.closest('tr.row');
    if (tr && currentPlan) toggleDetail(tr, currentPlan);
  });
  $('planTable').addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const tr = e.target.closest('tr.row');
    if (tr && currentPlan) { e.preventDefault(); toggleDetail(tr, currentPlan); }
  });

  renderGoalsTable();
  renderAssumptions();
  update();
})();
