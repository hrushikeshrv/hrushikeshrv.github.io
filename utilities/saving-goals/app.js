// Savings goal planner: state, combining goals into one plan, and rendering.
(() => {
  const STORAGE_KEY = 'savings-planner-v1';
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  const TYPES = [
    { key: 'hysa',   name: 'High-yield savings', color: 'var(--series-1)', defaultRate: 4.0,
      why: 'Money you need soon. Keep it safe and easy to get to.' },
    { key: 'treas',  name: 'CDs & T-bills',      color: 'var(--series-2)', defaultRate: 4.5,
      why: 'Money you need in a year or few. Lock in a steady rate with almost no risk.' },
    { key: 'bonds',  name: 'Bond funds',         color: 'var(--series-3)', defaultRate: 5.0,
      why: 'Goals a few years out. Steadier than stocks, better growth than cash.' },
    { key: 'stocks', name: 'Index funds',        color: 'var(--series-4)', defaultRate: 7.0,
      why: 'Long-term money. There is time to ride out market dips for higher growth.' },
  ];
  const DEFAULT_INFLATION = 3;

  const TERMS = {
    short:  { label: 'Short term',  test: m => m < 36 },
    medium: { label: 'Medium term', test: m => m < 120 },
    long:   { label: 'Long term',   test: () => true },
  };

  const GOAL_COLORS = ['--series-1', '--series-2', '--series-3', '--series-4', '--series-5', '--series-6', '--series-7', '--series-8'].map(v => `var(${v})`);

  const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  const fmt = v => money.format(Math.round(v) || 0);
  const esc = Charts.escapeHtml;
  const $ = id => document.getElementById(id);

  // ---------- state ----------

  let state = load() || defaultState();
  let tableView = 'month';
  let uid = state.goals.reduce((m, g) => Math.max(m, g.id), 0) + 1;

  function defaultState() {
    return {
      goals: [],
      rates: Object.fromEntries(TYPES.map(t => [t.key, t.defaultRate])),
      infl: DEFAULT_INFLATION,
    };
  }

  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (s && Array.isArray(s.goals)) {
        s.rates = Object.assign(Object.fromEntries(TYPES.map(t => [t.key, t.defaultRate])), s.rates);
        if (s.infl == null) s.infl = DEFAULT_INFLATION;
        for (const g of s.goals) {
          // Older saves: one shared start month, and every goal was a plain amount + date.
          if (!g.start) g.start = s.start || Goals.defaultStart();
          if (!g.type) g.type = 'custom';
        }
        delete s.start;
        return s;
      }
    } catch (e) { /* ignore bad saved data */ }
    return null;
  }

  function save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) { /* storage full or blocked */ }
  }

  const fromIndex = i => ({ y: Math.floor(i / 12), m: i % 12 });
  const monthLabel = d => `${MONTHS[d.m]} ${d.y}`;
  const termFor = months => Object.keys(TERMS).find(k => TERMS[k].test(months));

  // ---------- combine every goal into one month-by-month plan ----------

  function buildPlan() {
    const monthly = {}, annual = {};
    for (const t of TYPES) {
      annual[t.key] = (Number(state.rates[t.key]) || 0) / 100;
      monthly[t.key] = Math.pow(1 + annual[t.key], 1 / 12) - 1;
    }
    const ctx = { monthly, annual, infl: (Number(state.infl) || 0) / 100, todayIdx: Goals.todayIndex() };

    const checks = new Map();
    const goals = [];
    for (const g of state.goals) {
      const res = Goals.plan(g, ctx);
      checks.set(g.id, res);
      if (!res.error) goals.push({ ...g, ...res, months: res.N, term: termFor(res.N) });
    }
    if (!goals.length) return { goals, checks, rows: [], hasMatch: false };

    // The timeline runs from the earliest goal start to the latest due date.
    // Each goal's offset says which plan month its own month 0 lands on.
    const startIdx = Math.min(...goals.map(g => g.startIdx));
    for (const g of goals) g.offset = g.startIdx - startIdx;
    const T = Math.max(...goals.map(g => g.offset + g.months));
    const hasMatch = goals.some(g => g.match && g.match.some(v => v > 0.5));
    const rows = [];
    for (let t = 0; t <= T; t++) {
      const row = {
        t,
        date: fromIndex(startIdx + t),
        contrib: Object.fromEntries(TYPES.map(ty => [ty.key, 0])),
        balance: Object.fromEntries(TYPES.map(ty => [ty.key, 0])),
        total: 0,
        lump: 0,
        lumpByType: Object.fromEntries(TYPES.map(ty => [ty.key, 0])),
        match: 0,
        totalBalance: 0,
        principal: 0,
        matchCum: 0,
        perGoal: [],
        notes: [],
      };
      for (const g of goals) {
        const k = t - g.offset; // month number within this goal
        const label = g.name || Goals.TYPES[g.type].label;
        if (k >= 0 && k < g.months) {
          const mix = g.sch.mixes[k];
          const dep = g.deposits[k];
          const mt = g.match ? g.match[k] : 0;
          for (const ty of TYPES) {
            row.contrib[ty.key] += (dep + mt) * mix[ty.key];
            row.balance[ty.key] += g.sim.balance[k] * mix[ty.key];
          }
          row.total += dep;
          if (k === 0 && g.lumpSum) {
            row.lump += g.lumpSum;
            for (const ty of TYPES) row.lumpByType[ty.key] += g.lumpSum * mix[ty.key];
          }
          row.match += mt;
          row.totalBalance += g.sim.balance[k];
          row.principal += g.sim.principal[k];
          row.matchCum += g.sim.matchCum[k];
          row.perGoal.push({ goal: g, amount: dep, match: mt, mix, balance: g.sim.balance[k], accounts: g.accountsAt(k) });
          if (k === 0 && t > 0) {
            row.notes.push(`Start saving for ${label} (${fmt(g.deposits[0])})`);
          } else if (k > 0 && g.sch.labels[k] !== g.sch.labels[k - 1]) {
            row.notes.push(`Shift ${label} to a safer mix (${g.sch.labels[k].toLowerCase()} left)`);
          }
        } else if (k === g.months) {
          row.notes.push(`Goal reached: ${label} (${fmt(g.target)})`);
        }
      }
      row.best = TYPES.reduce((a, b) => (row.contrib[b.key] > row.contrib[a.key] + 1e-9 ? b : a), TYPES[0]);
      rows.push(row);
    }
    return { goals, checks, rows, T, hasMatch };
  }

  // ---------- rendering: goal cards ----------

  // Simple line icons, one per goal type.
  const svg = paths => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const ICONS = {
    retirement: svg('<path d="M3 19h18"/><path d="M6.5 19a5.5 5.5 0 0 1 11 0"/><path d="M12 5v3"/><path d="M5.6 9.6l1.8 1.8"/><path d="M18.4 9.6l-1.8 1.8"/>'),
    college: svg('<path d="M2 9.5 12 5l10 4.5L12 14z"/><path d="M6 11.5V16c0 1.4 2.7 3 6 3s6-1.6 6-3v-4.5"/><path d="M22 9.5v5"/>'),
    home: svg('<path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v10h13V10"/><path d="M10 20v-5.5h4V20"/>'),
    emergency: svg('<path d="M12 3.5 19.5 6v5.5c0 4.4-3.2 8-7.5 9-4.3-1-7.5-4.6-7.5-9V6z"/><path d="M12 9v4"/><path d="M12 16h.01"/>'),
    car: svg('<path d="M4 16.5V13l2-5h12l2 5v3.5"/><path d="M3 13h18"/><circle cx="7.5" cy="16.5" r="1.8"/><circle cx="16.5" cy="16.5" r="1.8"/>'),
    custom: svg('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="0.8" fill="currentColor"/>'),
  };
  const CHEVRON = svg('<path d="m6 9 6 6 6-6"/>');

  function renderAddButtons() {
    $('addButtons').innerHTML = Goals.ORDER.map(k => `<button type="button" class="btn" data-add="${k}">${ICONS[k]}${Goals.TYPES[k].label}</button>`).join('');
  }

  function fieldHtml(f, value) {
    const id = `f-${Math.random().toString(36).slice(2, 9)}`;
    const hintId = f.hint ? `${id}-hint` : '';
    const described = hintId ? ` aria-describedby="${hintId}"` : '';
    let control;
    if (f.kind === 'select') {
      control = `<select id="${id}" data-field="${f.key}"${described}>${f.options.map(([v, l]) => `<option value="${v}"${String(value) === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    } else if (f.kind === 'date' || f.kind === 'month') {
      control = `<input id="${id}" type="${f.kind}" data-field="${f.key}" value="${esc(value || '')}"${described}>`;
    } else if (f.kind === 'text') {
      control = `<input id="${id}" type="text" data-field="${f.key}" value="${esc(value || '')}" placeholder="${esc(f.placeholder || '')}"${described}>`;
    } else {
      const input = `<input id="${id}" type="number" inputmode="decimal" data-field="${f.key}" data-num value="${value ?? ''}"
        ${f.min != null ? `min="${f.min}"` : 'min="0"'} ${f.max != null ? `max="${f.max}"` : ''} step="${f.step || 'any'}" placeholder="${esc(f.placeholder || '0')}"${described}>`;
      control = f.kind === 'money' ? `<span class="money">${input}</span>` : f.kind === 'pct' ? `<span class="pct">${input}</span>` : input;
    }
    const tip = f.hint
      ? `<span class="tip" aria-hidden="true">?</span><span class="tip-text" id="${hintId}" role="tooltip">${esc(f.hint)}</span>`
      : '';
    return `<div class="field">
        <div class="flabel"><label for="${id}">${esc(f.label)}</label>${tip}</div>
        ${control}
      </div>`;
  }

  function commonFields(t) {
    return [
      { key: 'start', group: 'Your savings', label: 'Start saving', kind: 'month' },
      { key: 'saved', group: 'Your savings', label: t.savedLabel || 'Already saved', kind: 'money', hint: t.savedHint },
    ];
  }

  // Fields grouped under small headings, in the order each group first appears.
  function fieldGroups(t, g) {
    const groups = new Map();
    for (const f of [...t.fields, ...commonFields(t)]) {
      const name = f.group || 'Details';
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(f);
    }
    return [...groups].map(([name, fields]) => `
      <fieldset class="fgroup">
        <legend>${esc(name)}</legend>
        <div class="field-grid">${fields.map(f => fieldHtml(f, g[f.key])).join('')}</div>
      </fieldset>`).join('');
  }

  function renderGoals() {
    const list = $('goalsList');
    if (!state.goals.length) {
      list.innerHTML = '<p class="hint no-goals">No goals yet. Pick a goal type above to add one.</p>';
      return;
    }
    list.innerHTML = state.goals.map(g => {
      const t = Goals.TYPES[g.type] || Goals.TYPES.custom;
      return `<article class="goal-card${g.collapsed ? ' collapsed' : ''}" data-id="${g.id}">
        <header class="goal-head">
          <span class="goal-icon">${ICONS[g.type] || ICONS.custom}</span>
          <div class="goal-title">
            <input type="text" class="name-input" data-field="name" aria-label="Goal name" placeholder="Name this goal" value="${esc(g.name || '')}">
            <div class="goal-sub">
              <select class="type-select" data-field="type" aria-label="Goal type">
                ${Goals.ORDER.map(k => `<option value="${k}"${k === g.type ? ' selected' : ''}>${esc(Goals.TYPES[k].label)}</option>`).join('')}
              </select>
              <span class="goal-meta"></span>
            </div>
          </div>
          <div class="goal-amount"></div>
          <button type="button" class="icon-btn collapse-btn" data-collapse aria-expanded="${!g.collapsed}" aria-label="Show or hide details" title="Show or hide details">${CHEVRON}</button>
          <button type="button" class="icon-btn" data-remove aria-label="Remove ${esc(g.name || 'goal')}" title="Remove">&times;</button>
        </header>
        <div class="goal-body">
          <p class="goal-blurb">${esc(t.blurb)}</p>
          ${fieldGroups(t, g)}
          <div class="goal-result" aria-live="polite"></div>
        </div>
      </article>`;
    }).join('');
  }

  function accountList(accounts) {
    return `<ul class="acct-list">${accounts.filter(a => a.amount > 0.5).map(a => `<li${a.match ? ' class="is-match"' : ''}><span>${esc(a.name)}</span><span class="v">${fmt(a.amount)}/mo</span></li>`).join('')}</ul>`;
  }

  // Warnings and the first tip stay visible; the rest fold away.
  function tipsHtml(tips) {
    const li = t => `<li${t.warn ? ' class="warn"' : ''}>${esc(t.text)}</li>`;
    const firstInfo = tips.find(t => !t.warn);
    const shown = tips.filter(t => t.warn || t === firstInfo);
    const rest = tips.filter(t => !shown.includes(t));
    return (shown.length ? `<ul class="tips">${shown.map(li).join('')}</ul>` : '')
      + (rest.length ? `<details class="more-tips"><summary>${rest.length} more tip${rest.length > 1 ? 's' : ''}</summary><ul class="tips">${rest.map(li).join('')}</ul></details>` : '');
  }

  function updateGoalResults(plan) {
    const byId = new Map(plan.goals.map(g => [g.id, g]));
    for (const card of $('goalsList').querySelectorAll('.goal-card')) {
      const id = +card.dataset.id;
      const g = byId.get(id);
      const res = plan.checks.get(id);
      const out = card.querySelector('.goal-result');
      const meta = card.querySelector('.goal-meta');
      const amount = card.querySelector('.goal-amount');
      card.querySelectorAll('[aria-invalid]').forEach(i => i.removeAttribute('aria-invalid'));

      if (!g) {
        const raw = state.goals.find(x => x.id === id);
        const blank = raw && (raw[res.field] === '' || raw[res.field] == null);
        card.style.removeProperty('--accent');
        meta.innerHTML = '';
        amount.innerHTML = `<span class="none">${blank ? 'Needs details' : 'Check details'}</span>`;
        out.innerHTML = `<p class="${blank ? 'hint' : 'err'}">${esc(res.error)}</p>`;
        if (!blank) card.querySelector(`[data-field="${res.field}"]`)?.setAttribute('aria-invalid', 'true');
        continue;
      }

      // Same color as this goal's line in the progress chart.
      const colorIdx = plan.goals.indexOf(g);
      if (colorIdx < GOAL_COLORS.length) card.style.setProperty('--accent', GOAL_COLORS[colorIdx]);
      else card.style.removeProperty('--accent');

      const dueIdx = g.startIdx + g.months;
      meta.innerHTML = `<span class="badge ${g.term}">${TERMS[g.term].label}</span><span>until ${MONTHS[dueIdx % 12]} ${Math.floor(dueIdx / 12)}</span>`;
      amount.innerHTML = `<strong>${fmt(g.headline.value)}</strong><span class="per">/mo</span>`;

      const k = Math.min(1, g.months - 1); // skip a first-month lump sum
      const accts = g.accountsAt(k).filter(a => a.amount > 0.5);
      const eachMonth = g.type === 'retirement' ? 'Where to put it this year' : 'Where to put it each month';
      out.innerHTML = `
        <div class="result-left">
          <h5>The plan</h5>
          <p class="result-lead"><strong>${fmt(g.headline.value)}/mo</strong> ${esc(g.headline.sub)}, for ${g.months} months</p>
          <dl class="stats">${g.stats.map(([l, v]) => `<div><dt>${esc(l)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
        </div>
        <div class="result-right">
          ${accts.length ? `<h5>${eachMonth}</h5>${accountList(accts)}` : ''}
          ${g.tips.length ? `<h5>Tips</h5>${tipsHtml(g.tips)}` : ''}
        </div>`;

      if (g.type === 'retirement') {
        const ss = card.querySelector('[data-field="ssMonthly"]');
        if (ss) ss.placeholder = `${fmt(g.ssEstimate).replace('$', '')} (estimate)`;
      }
    }
  }

  function renderAssumptions() {
    $('rates').innerHTML = TYPES.map(t => `
      <label><span class="fit"><i class="swatch" style="background:${t.color}"></i>${t.name}</span>
        <span class="pct"><input type="number" step="0.1" min="0" max="30" data-rate="${t.key}" value="${state.rates[t.key]}" aria-label="${t.name} yearly return"></span>
      </label>`).join('') + `
      <label class="infl"><span>Inflation</span>
        <span class="pct"><input type="number" step="0.1" min="0" max="20" data-infl value="${state.infl}" aria-label="Yearly inflation"></span>
      </label>`;

    const head = `<thead><tr><th>Time left</th>${TYPES.map(t => `<th class="num"><span class="fit"><i class="swatch" style="background:${t.color}"></i>${t.name}</span></th>`).join('')}</tr></thead>`;
    $('glideTables').innerHTML = Object.values(Goals.GLIDES).map(gl => `
      <div class="glide">
        <h5>${esc(gl.name)}</h5>
        <p class="hint">${esc(gl.note)}</p>
        <div class="table-wrap"><table class="glide-table">${head}<tbody>
          ${[...gl.steps].reverse().map(s => `<tr><td>${s.label}</td>${TYPES.map(t => `<td class="num">${s.mix[t.key] ? Math.round(s.mix[t.key] * 100) + '%' : '&ndash;'}</td>`).join('')}</tr>`).join('')}
        </tbody></table></div>
      </div>`).join('');

    const L = Goals.LIMITS;
    $('taxNote').textContent = `Uses 2026 IRS figures: 401(k) limit ${fmt(L.k401)} (+${fmt(L.catchUp50)} at 50+, +${fmt(L.catchUp60to63)} at 60 to 63), IRA limit ${fmt(L.ira)}, gift-tax exclusion ${fmt(L.giftExclusion)}, and 2026 federal tax brackets and standard deductions. Limits are assumed to rise with inflation in later years. State taxes aren't included.`;
  }

  // ---------- rendering: results ----------

  function renderTiles(plan) {
    const first = plan.rows[0];
    // Leave one-time lump sums out, so this reflects the regular monthly amount.
    const regular = r => r.total - r.lump;
    const peak = plan.rows.reduce((a, r) => (regular(r) > regular(a) + 0.5 ? r : a), first);
    const lumps = plan.rows.reduce((s, r) => s + r.lump, 0);
    const own = plan.goals.reduce((s, g) => s + g.sim.principal[g.months - 1], 0);
    const matched = plan.goals.reduce((s, g) => s + g.sim.matchCum[g.months - 1], 0);
    const finals = plan.goals.reduce((s, g) => s + g.sim.balance[g.months - 1], 0);
    const targets = plan.goals.reduce((s, g) => s + g.target, 0);
    const counts = { short: 0, medium: 0, long: 0 };
    plan.goals.forEach(g => counts[g.term]++);
    const termText = Object.keys(counts).filter(k => counts[k]).map(k => `${counts[k]} ${k}`).join(' · ');
    const last = plan.rows[plan.rows.length - 1].date;

    const tiles = [
      { label: 'Most you’ll save in a month', value: fmt(regular(peak)), note: `${MONTHS_LONG[peak.date.m]} ${peak.date.y} (${peak.perGoal.length} goal${peak.perGoal.length === 1 ? '' : 's'} at once)${lumps > 0.5 ? `, not counting ${fmt(lumps)} in lump sums` : ''}` },
      { label: 'Total of your goals', value: fmt(targets), note: `${plan.goals.length} goal${plan.goals.length > 1 ? 's' : ''}: ${termText} term` },
      { label: 'Total you put in', value: fmt(own), note: matched > 0.5 ? `Plus ${fmt(matched)} from your employer` : 'Including what you\'ve already saved' },
      { label: 'Estimated investment growth', value: fmt(Math.max(0, finals - own - matched)), note: `Plan runs ${MONTHS[first.date.m]} ${first.date.y} to ${MONTHS[last.m]} ${last.y}` },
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

    const growthSeries = [{ name: 'Money you put in', color: 'var(--series-1)', values: plan.rows.map(r => r.principal) }];
    if (plan.hasMatch) growthSeries.push({ name: 'Employer match', color: 'var(--series-3)', values: plan.rows.map(r => r.matchCum) });
    growthSeries.push({ name: 'Investment growth', color: 'var(--series-2)', values: plan.rows.map(r => Math.max(0, r.totalBalance - r.principal - r.matchCum)) });
    Charts.render($('chartGrowth'), {
      labels, fmt, titleFor: endTitle, ariaLabel: 'Stacked area chart of deposits, employer match, and investment growth',
      series: growthSeries,
    });

    const shown = plan.goals.slice(0, GOAL_COLORS.length);
    Charts.render($('chartGoals'), {
      labels, fmt, titleFor: endTitle, type: 'line', ariaLabel: 'Line chart of each goal balance over time',
      note: plan.goals.length > shown.length ? `Showing the first ${shown.length} goals. All goals are in the table below.` : '',
      series: shown.map((g, k) => ({
        name: g.name || Goals.TYPES[g.type].label, color: GOAL_COLORS[k], endDot: true,
        values: plan.rows.map(r => (r.t >= g.offset && r.t < g.offset + g.months ? g.sim.balance[r.t - g.offset] : null)),
      })),
    });

    // One-time lump sums would dwarf every regular month, so they're left out here.
    const lumps = plan.rows.reduce((s, r) => s + r.lump, 0);
    const splitNotes = [];
    if (plan.hasMatch) splitNotes.push('Includes your employer match.');
    if (lumps > 0.5) splitNotes.push(`Leaves out one-time lump sums (${fmt(lumps)} total), which are in the table below.`);
    Charts.render($('chartSplit'), {
      labels, fmt, titleFor, step: true, ariaLabel: 'Stacked step chart of monthly deposit by investment type',
      note: splitNotes.join(' '),
      series: TYPES.map(t => ({ name: t.name, color: t.color, values: plan.rows.map(r => r.contrib[t.key] - r.lumpByType[t.key]) })),
    });
  }

  function fitCell(type, amount) {
    if (!(amount > 0.5)) return '<span class="hint">Nothing to invest</span>';
    return `<span class="fit" title="${esc(type.why)}"><i class="swatch" style="background:${type.color}"></i>${type.name}</span>`;
  }

  function mixText(mix) {
    return TYPES.filter(t => mix[t.key]).map(t => `${Math.round(mix[t.key] * 100)}% ${t.name}`).join(', ');
  }

  const cell = v => `<td class="num">${v > 0.5 ? fmt(v) : '&ndash;'}</td>`;

  function renderPlanTable(plan) {
    const table = $('planTable');
    const typeHeads = TYPES.map(t => `<th class="num"><span class="fit"><i class="swatch" style="background:${t.color}"></i>${t.name}</span></th>`).join('');
    const matchHead = plan.hasMatch ? '<th class="num">Employer match</th>' : '';
    $('planHint').textContent = tableView === 'month'
      ? 'Click a month to see how it splits across your goals and accounts. Hover a "best fit" for the reason.'
      : 'Totals for each calendar year. "Best fit" is where most of that year’s money goes.';

    if (tableView === 'month') {
      const head = `<thead><tr><th>Month</th><th class="num">You save</th>${matchHead}${typeHeads}<th>Best fit</th><th class="num">Balance after</th><th>Notes</th></tr></thead>`;
      const body = plan.rows.map(r => `
        <tr class="row${r.date.m === 0 && r.t > 0 ? ' year-start' : ''}" data-t="${r.t}" tabindex="0" aria-expanded="false">
          <td><span class="caret">&#9656;</span> ${monthLabel(r.date)}</td>
          <td class="num total">${fmt(r.total)}</td>
          ${plan.hasMatch ? cell(r.match) : ''}
          ${TYPES.map(t => cell(r.contrib[t.key])).join('')}
          <td>${fitCell(r.best, r.total + r.match)}</td>
          <td class="num">${fmt(r.totalBalance)}</td>
          <td class="notes">${r.notes.map(n => `<div>${esc(n)}</div>`).join('')}</td>
        </tr>`).join('');
      table.innerHTML = head + `<tbody>${body}</tbody>`;
    } else {
      const years = new Map();
      for (const r of plan.rows) {
        if (!years.has(r.date.y)) years.set(r.date.y, { y: r.date.y, total: 0, match: 0, contrib: Object.fromEntries(TYPES.map(t => [t.key, 0])), end: 0, notes: [] });
        const Y = years.get(r.date.y);
        Y.total += r.total;
        Y.match += r.match;
        TYPES.forEach(t => (Y.contrib[t.key] += r.contrib[t.key]));
        Y.end = r.totalBalance;
        Y.notes.push(...r.notes.filter(n => n.startsWith('Goal reached')));
      }
      const head = `<thead><tr><th>Year</th><th class="num">You save</th>${matchHead}${typeHeads}<th>Best fit</th><th class="num">Year-end balance</th><th>Notes</th></tr></thead>`;
      const body = [...years.values()].map(Y => {
        const best = TYPES.reduce((a, b) => (Y.contrib[b.key] > Y.contrib[a.key] + 1e-9 ? b : a), TYPES[0]);
        return `<tr>
          <td>${Y.y}</td>
          <td class="num total">${fmt(Y.total)}</td>
          ${plan.hasMatch ? cell(Y.match) : ''}
          ${TYPES.map(t => cell(Y.contrib[t.key])).join('')}
          <td>${fitCell(best, Y.total + Y.match)}</td>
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
      ? `<table class="detail-table"><thead><tr><th>Goal</th><th>Term</th><th class="num">You put in</th><th>Which account</th><th>How to invest it</th><th class="num">Goal balance after</th></tr></thead><tbody>
          ${r.perGoal.map(p => `<tr>
            <td>${esc(p.goal.name || Goals.TYPES[p.goal.type].label)}</td>
            <td><span class="badge ${p.goal.term}">${TERMS[p.goal.term].label}</span></td>
            <td class="num">${fmt(p.amount)}${p.match > 0.5 ? `<div class="hint">+ ${fmt(p.match)} match</div>` : ''}</td>
            <td class="accts">${p.accounts.map(a => `<div>${esc(a.name)} <span class="hint">${fmt(a.amount)}</span></div>`).join('')}</td>
            <td>${mixText(p.mix)}</td>
            <td class="num">${fmt(p.balance)} <span class="hint">of ${fmt(p.goal.target)}</span></td>
          </tr>`).join('')}
        </tbody></table>`
      : '<p class="hint">No goals are active this month, so there is nothing to deposit.</p>';

    const total = r.totalBalance;
    const share = v => (total > 0 ? Math.round((v / total) * 100) : 0);
    const held = TYPES.filter(t => r.balance[t.key] > 0.5);
    const growth = Math.max(0, total - r.principal - r.matchCum);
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
        <p class="hint">That's ${fmt(r.principal)} you put in${r.matchCum > 0.5 ? `, ${fmt(r.matchCum)} from your employer,` : ''} plus about ${fmt(growth)} in growth.</p>`
      : '<p class="hint">Nothing should be saved at this point. Any finished goals have been paid out.</p>';

    detail.innerHTML = `<td colspan="${TYPES.length + 5 + (plan.hasMatch ? 1 : 0)}">
      <div class="detail-grid">
        <div><h4>This month's deposits by goal</h4>${goalsPart}</div>
        <div><h4>Where your savings should be by the end of ${MONTHS_LONG[r.date.m]} ${r.date.y}</h4>${balancePart}</div>
      </div></td>`;
    tr.after(detail);
  }

  // ---------- main update ----------

  let currentPlan = null;

  function update() {
    save();
    const plan = buildPlan();
    currentPlan = plan;
    updateGoalResults(plan);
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

  const goalFor = el => state.goals.find(x => x.id === +el.closest('.goal-card')?.dataset.id);

  $('goalsList').addEventListener('input', e => {
    const field = e.target.dataset.field;
    const g = goalFor(e.target);
    if (!field || !g || field === 'type') return;
    g[field] = 'num' in e.target.dataset ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value;

    // Some selects fill in another field (e.g. school type sets the yearly cost).
    const spec = (Goals.TYPES[g.type].fields || []).find(f => f.key === field);
    const value = spec?.sets?.values[e.target.value];
    if (value != null) {
      g[spec.sets.field] = value;
      const other = e.target.closest('.goal-card').querySelector(`[data-field="${spec.sets.field}"]`);
      if (other) other.value = value;
    }
    if (field === 'name') {
      e.target.closest('.goal-card').querySelector('[data-remove]').setAttribute('aria-label', `Remove ${g.name || 'goal'}`);
    }
    scheduleUpdate();
  });

  $('goalsList').addEventListener('change', e => {
    if (e.target.dataset.field !== 'type') return;
    const g = goalFor(e.target);
    const i = state.goals.indexOf(g);
    state.goals[i] = Goals.make(e.target.value, g.id, g);
    renderGoals();
    update();
    $('goalsList').querySelector(`.goal-card[data-id="${g.id}"] .type-select`)?.focus();
  });

  $('goalsList').addEventListener('click', e => {
    const collapse = e.target.closest('[data-collapse]');
    if (collapse) {
      const g = goalFor(collapse);
      g.collapsed = !g.collapsed;
      collapse.closest('.goal-card').classList.toggle('collapsed', g.collapsed);
      collapse.setAttribute('aria-expanded', !g.collapsed);
      save();
      return;
    }
    if (!e.target.closest('[data-remove]')) return;
    const g = goalFor(e.target);
    state.goals = state.goals.filter(x => x !== g);
    renderGoals();
    update();
  });

  $('addButtons').addEventListener('click', e => {
    const type = e.target.closest('[data-add]')?.dataset.add;
    if (!type) return;
    const g = Goals.make(type, uid++);
    state.goals.push(g);
    renderGoals();
    update();
    const card = $('goalsList').querySelector(`.goal-card[data-id="${g.id}"]`);
    card?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    card?.querySelector('.name-input')?.focus({ preventScroll: true });
  });

  $('clearAll').addEventListener('click', () => {
    if (state.goals.length && !confirm('Remove all goals?')) return;
    state.goals = [];
    renderGoals();
    update();
  });

  $('exportExcel').addEventListener('click', async e => {
    if (!currentPlan || !currentPlan.goals.length) return;
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await ExcelExport.download(currentPlan, {
        types: TYPES,
        terms: TERMS,
        rates: state.rates,
        infl: state.infl,
        goalLabel: type => Goals.TYPES[type].label,
        glides: Object.values(Goals.GLIDES),
      });
    } finally {
      btn.disabled = false;
    }
  });

  $('rates').addEventListener('input', e => {
    if ('infl' in e.target.dataset) state.infl = Number(e.target.value) || 0;
    else if (e.target.dataset.rate) state.rates[e.target.dataset.rate] = Number(e.target.value) || 0;
    else return;
    scheduleUpdate();
  });

  document.querySelector('.view-seg').addEventListener('click', e => {
    const btn = e.target.closest('button[data-view]');
    if (!btn) return;
    tableView = btn.dataset.view;
    document.querySelectorAll('.view-seg button').forEach(b => {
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

  // Theme: auto follows the computer's setting; light and dark are fixed.
  const THEME_KEY = 'savings-theme';
  const darkQuery = matchMedia('(prefers-color-scheme: dark)');
  function applyTheme() {
    const pref = localStorage.getItem(THEME_KEY) || 'auto';
    const dark = pref === 'dark' || (pref === 'auto' && darkQuery.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.querySelectorAll('.theme-seg button').forEach(b => {
      b.classList.toggle('on', b.dataset.themePref === pref);
      b.setAttribute('aria-pressed', b.dataset.themePref === pref);
    });
  }
  document.querySelector('.theme-seg').addEventListener('click', e => {
    const btn = e.target.closest('button[data-theme-pref]');
    if (!btn) return;
    try { localStorage.setItem(THEME_KEY, btn.dataset.themePref); } catch (err) { /* storage blocked */ }
    applyTheme();
  });
  darkQuery.addEventListener('change', applyTheme);

  applyTheme();
  renderAddButtons();
  renderGoals();
  renderAssumptions();
  update();
})();
