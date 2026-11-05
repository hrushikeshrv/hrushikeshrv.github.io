// Goal types. Each type knows its own inputs and how to turn them into a
// month-by-month savings schedule that the planner can add up and chart.
const Goals = (() => {
  // ---------- 2026 tax and account limits (indexed by inflation for later years) ----------

  const TAX = {
    single: {
      label: 'Single',
      std: 16100,
      brackets: [[12400, 0.10], [50400, 0.12], [105700, 0.22], [201775, 0.24], [256225, 0.32], [640600, 0.35], [Infinity, 0.37]],
      rothIraPhaseOut: [153000, 168000],
    },
    mfj: {
      label: 'Married filing jointly',
      std: 32200,
      brackets: [[24800, 0.10], [100800, 0.12], [211400, 0.22], [403550, 0.24], [512450, 0.32], [768700, 0.35], [Infinity, 0.37]],
      rothIraPhaseOut: [242000, 252000],
    },
  };

  const LIMITS = {
    k401: 24500,          // employee 401(k) deferral limit
    catchUp50: 8000,      // extra at age 50+
    catchUp60to63: 11250, // bigger catch-up at ages 60 to 63
    ira: 7500,
    iraCatchUp: 1100,
    giftExclusion: 19000, // per giver, per child, per year
    rollover529: 35000,   // lifetime 529 -> Roth IRA rollover
  };

  const SS = { bend1: 1286, bend2: 7749, wageBase: 184500, fullAge: 67 };

  // ---------- investment mixes by time left until money is needed ----------

  const mix = (hysa, treas, bonds, stocks) => ({ hysa, treas, bonds, stocks });

  const GLIDES = {
    standard: {
      name: 'Home, car, and custom goals',
      note: 'Money you need on a fixed date. Moves fully to cash in the last year.',
      steps: [
        { maxYears: 1,        label: 'Under 1 year',  mix: mix(1.0, 0.0, 0.0, 0.0) },
        { maxYears: 3,        label: '1 to 3 years',  mix: mix(0.5, 0.5, 0.0, 0.0) },
        { maxYears: 5,        label: '3 to 5 years',  mix: mix(0.1, 0.3, 0.4, 0.2) },
        { maxYears: 10,       label: '5 to 10 years', mix: mix(0.0, 0.1, 0.3, 0.6) },
        { maxYears: Infinity, label: '10+ years',     mix: mix(0.0, 0.0, 0.1, 0.9) },
      ],
    },
    retirement: {
      name: 'Retirement',
      note: 'You spend this money over decades, so it keeps a good share in stocks even at retirement.',
      steps: [
        { maxYears: 5,        label: 'Under 5 years',  mix: mix(0.0, 0.1, 0.4, 0.5) },
        { maxYears: 10,       label: '5 to 10 years',  mix: mix(0.0, 0.05, 0.3, 0.65) },
        { maxYears: 20,       label: '10 to 20 years', mix: mix(0.0, 0.0, 0.2, 0.8) },
        { maxYears: Infinity, label: 'Over 20 years',  mix: mix(0.0, 0.0, 0.1, 0.9) },
      ],
    },
    college: {
      name: 'College (529 age-based)',
      note: 'Like the age-based portfolios most 529 plans offer. Tuition is paid over several years, so it never goes fully to cash.',
      steps: [
        { maxYears: 2,        label: 'Under 2 years',  mix: mix(0.2, 0.4, 0.3, 0.1) },
        { maxYears: 5,        label: '2 to 5 years',   mix: mix(0.0, 0.3, 0.4, 0.3) },
        { maxYears: 10,       label: '5 to 10 years',  mix: mix(0.0, 0.1, 0.3, 0.6) },
        { maxYears: Infinity, label: 'Over 10 years',  mix: mix(0.0, 0.0, 0.1, 0.9) },
      ],
    },
    cash: {
      name: 'Emergency fund',
      note: 'Always in cash. It has to be there the day you need it.',
      steps: [{ maxYears: Infinity, label: 'Any time', mix: mix(1.0, 0.0, 0.0, 0.0) }],
    },
  };

  // ---------- small helpers ----------

  const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  const fmt = v => money.format(Math.round(v) || 0);
  const pct = v => `${+(v * 100).toFixed(1)}%`;
  const num = v => (v === '' || v == null ? NaN : Number(v));
  const err = (error, field) => ({ error, field });
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function parseMonth(s) {
    const m = /^(\d{4})-(\d{2})/.exec(s || '');
    return m ? +m[1] * 12 + (+m[2] - 1) : null;
  }
  function monthString(idx) {
    return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}`;
  }
  function todayIndex() {
    const d = new Date();
    return d.getFullYear() * 12 + d.getMonth();
  }
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthName = idx => `${MONTHS[idx % 12]} ${Math.floor(idx / 12)}`;

  function marginalRate(filing, taxable) {
    if (taxable <= 0) return 0;
    return TAX[filing].brackets.find(([top]) => taxable <= top)[1];
  }

  function loanPayment(principal, annualRate, months) {
    if (principal <= 0) return 0;
    const r = annualRate / 12;
    return r ? (principal * r) / (1 - Math.pow(1 + r, -months)) : principal / months;
  }

  // Rough Social Security estimate: treats today's salary as your career average,
  // runs it through the 2026 benefit formula, then adjusts for claiming age.
  function estimateSocialSecurity(salary, claimAge) {
    const aime = Math.min(salary, SS.wageBase) / 12;
    const pia = 0.9 * Math.min(aime, SS.bend1)
      + 0.32 * Math.max(0, Math.min(aime, SS.bend2) - SS.bend1)
      + 0.15 * Math.max(0, aime - SS.bend2);
    const m = Math.round((clamp(claimAge, 62, 70) - SS.fullAge) * 12);
    const factor = m < 0
      ? 1 - (Math.min(36, -m) * 5) / 900 - (Math.max(0, -m - 36) * 5) / 1200
      : 1 + (m * 2) / 300;
    return pia * factor;
  }

  // ---------- the savings engine ----------

  // Investment mix and expected monthly return for each month of a goal.
  // G[k] = what $1 deposited at the start of month k is worth when the goal is due.
  function schedule(N, steps, ctx) {
    const mixes = [], labels = [], r = [];
    for (let k = 0; k < N; k++) {
      const st = steps.find(s => (N - k) / 12 <= s.maxYears + 1e-9);
      mixes.push(st.mix);
      labels.push(st.label);
      r.push(Object.keys(st.mix).reduce((s, key) => s + st.mix[key] * ctx.monthly[key], 0));
    }
    const G = new Array(N + 1);
    G[N] = 1;
    for (let k = N - 1; k >= 0; k--) G[k] = G[k + 1] * (1 + r[k]);
    return { N, mixes, labels, r, G };
  }

  // Solves for the base deposit so the goal lands exactly on target.
  // weights[k] scales the deposit each month (e.g. salary growth); fixed[k] are one-off deposits.
  function solveBase(sch, target, { initial = 0, weights = null, fixed = null } = {}) {
    let need = target - initial * sch.G[0];
    let denom = 0;
    for (let k = 0; k < sch.N; k++) {
      need -= (fixed ? fixed[k] || 0 : 0) * sch.G[k];
      denom += (weights ? weights[k] : 1) * sch.G[k];
    }
    return { base: denom > 0 ? Math.max(0, need / denom) : 0, surplus: Math.max(0, -need) };
  }

  function simulate(sch, initial, deposits, match) {
    const balance = [], principal = [], matchCum = [];
    let b = initial, own = initial, mc = 0;
    for (let k = 0; k < sch.N; k++) {
      const m = match ? match[k] : 0;
      b = (b + deposits[k] + m) * (1 + sch.r[k]);
      own += deposits[k];
      mc += m;
      balance.push(b);
      principal.push(own);
      matchCum.push(mc);
    }
    return { balance, principal, matchCum };
  }

  // Default "which account" split for goals held in regular accounts.
  function plainAccounts(m, amount) {
    const out = [];
    if (m.hysa) out.push({ name: 'High-yield savings', amount: amount * m.hysa });
    if (m.treas) out.push({ name: 'CDs / T-bills', amount: amount * m.treas });
    if (m.bonds + m.stocks) out.push({ name: 'Brokerage account', amount: amount * (m.bonds + m.stocks) });
    return out;
  }

  // Shared path for goals that just need a fixed amount by a date.
  function fixedTarget(base, ctx, { N, target, glide = 'standard', stats = [], tips = [], accounts = plainAccounts }) {
    const sch = schedule(N, GLIDES[glide].steps, ctx);
    const { base: monthly, surplus } = solveBase(sch, target, { initial: base.saved });
    const deposits = new Array(N).fill(monthly);
    if (surplus > 0) tips.unshift({ text: `What you've already saved should grow past this target on its own, with about ${fmt(surplus)} to spare.` });
    return {
      N, target, sch, deposits, match: null,
      sim: simulate(sch, base.saved, deposits, null),
      headline: { value: monthly, sub: 'every month' },
      stats, tips,
      accountsAt: k => accounts(sch.mixes[k], deposits[k]),
    };
  }

  // ---------- goal types ----------

  const TYPES = {
    retirement: {
      label: 'Retirement',
      defaultName: 'Retirement',
      blurb: 'Works out your nest egg from the income you want, Social Security, and your employer match, then splits your 401(k) between Roth and traditional.',
      savedLabel: 'Current retirement savings',
      savedHint: '401(k), IRA, and other retirement accounts',
      glide: 'retirement',
      defaults: { age: 30, retireAge: 65, untilAge: 92, salary: 90000, raise: 3, replacePct: 75, ssMonthly: '', matchPct: 50, matchCap: 6, matchMax: '', filing: 'single', taxStyle: 'auto' },
      fields: [
        { key: 'age', group: 'About you', label: 'Your age', kind: 'num', min: 16, max: 90 },
        { key: 'retireAge', group: 'About you', label: 'Retire at age', kind: 'num', min: 30, max: 90 },
        { key: 'untilAge', group: 'About you', label: 'Plan until age', kind: 'num', min: 60, max: 110, hint: 'Plan for a long life. 90 to 95 is safer than average life expectancy.' },
        { key: 'salary', group: 'Income', label: 'Yearly salary', kind: 'money' },
        { key: 'raise', group: 'Income', label: 'Yearly raise', kind: 'pct', step: 0.5 },
        { key: 'replacePct', group: 'Income', label: 'Income needed in retirement', kind: 'pct', step: 5, hint: 'As a share of your final salary. 70% to 80% is typical, since you stop saving and pay less tax.' },
        { key: 'ssMonthly', group: 'Income', label: 'Social Security per month', kind: 'money', placeholder: 'Estimate', hint: 'In today\'s dollars. Leave blank to use a rough estimate. Your real number is at ssa.gov/myaccount.' },
        { key: 'matchPct', group: 'Employer match', label: 'Employer match', kind: 'pct', step: 5, hint: 'How much of what you put in they match. "50% up to 6%" means 50 here.' },
        { key: 'matchCap', group: 'Employer match', label: 'Match limit', kind: 'pct', step: 0.5, hint: 'They match up to this share of your salary. "50% up to 6%" means 6 here.' },
        { key: 'matchMax', group: 'Employer match', label: 'Match dollar cap', kind: 'money', placeholder: 'No cap', hint: 'The most your employer puts in per year, if there\'s a cap (e.g. $8,250). Leave blank if there isn\'t one.' },
        { key: 'filing', group: 'Taxes', label: 'Tax filing status', kind: 'select', options: [['single', 'Single'], ['mfj', 'Married filing jointly']] },
        { key: 'taxStyle', group: 'Taxes', label: 'Roth or traditional', kind: 'select', hint: 'Auto (recommended) compares your tax rate now with your likely rate in retirement and picks the split for you.', options: [['auto', 'Auto'], ['roth', 'All Roth'], ['trad', 'All traditional'], ['split', '50/50 split']] },
      ],
      plan(g, ctx, base, opts = {}) {
        const age = num(g.age), retireAge = num(g.retireAge), untilAge = num(g.untilAge);
        const salary = num(g.salary), raise = (num(g.raise) || 0) / 100;
        const replace = num(g.replacePct) / 100;
        const m = (num(g.matchPct) || 0) / 100, cap = (num(g.matchCap) || 0) / 100;
        if (!(age >= 16 && age <= 90)) return err('Enter your age', 'age');
        if (!(retireAge > age)) return err('Retirement age must be after your current age', 'retireAge');
        if (!(untilAge > retireAge)) return err('"Plan until" age must be after retirement age', 'untilAge');
        if (!(salary > 0)) return err('Enter your yearly salary', 'salary');
        if (!(replace > 0)) return err('Enter how much income you\'ll need', 'replacePct');
        if (g.ssMonthly !== '' && !(num(g.ssMonthly) >= 0)) return err('Social Security can\'t be negative', 'ssMonthly');
        if (num(g.matchMax) < 0) return err('Match cap can\'t be negative', 'matchMax');

        const retireIdx = ctx.todayIdx + Math.round((retireAge - age) * 12);
        const N = retireIdx - base.startIdx;
        if (N < 1) return err('Start saving before you retire', 'start');
        const yrsToRetire = (retireIdx - ctx.todayIdx) / 12;
        const infl = ctx.infl;

        // How big the nest egg needs to be on retirement day.
        const finalSalary = salary * Math.pow(1 + raise, yrsToRetire);
        const incomeNeeded = replace * finalSalary;
        const ssEstimate = estimateSocialSecurity(salary, retireAge);
        const ssToday = g.ssMonthly === '' ? ssEstimate : num(g.ssMonthly);
        const ssStartAge = Math.max(retireAge, 62);
        const ssAtRetire = ssToday * 12 * Math.pow(1 + infl, yrsToRetire);
        const rPost = 0.4 * ctx.annual.stocks + 0.4 * ctx.annual.bonds + 0.2 * ctx.annual.treas;
        const years = untilAge - retireAge;
        let nestEgg = 0;
        let firstGap = 0;
        for (let y = 0; y < years; y++) {
          const ss = retireAge + y >= ssStartAge ? ssAtRetire : 0;
          const gap = Math.max(0, (incomeNeeded - ss) * Math.pow(1 + infl, y));
          if (y === 0) firstGap = gap;
          nestEgg += gap / Math.pow(1 + rPost, y);
        }

        // Contributions are a share of salary, so they rise with each raise.
        const sch = schedule(N, GLIDES.retirement.steps, ctx);
        const yearsFromNow = k => Math.floor((base.startIdx - ctx.todayIdx + k) / 12);
        const salaryAt = k => salary * Math.pow(1 + raise, yearsFromNow(k));
        const weights = Array.from({ length: N }, (_, k) => salaryAt(k) / 12);

        // The employer matches a share of what you put in, up to a % of salary and,
        // optionally, a yearly dollar cap. The dollar cap means the match stops growing
        // once your salary is high enough, so solve for your rate by bisection.
        const maxMatch = num(g.matchMax) > 0 ? num(g.matchMax) / 12 : Infinity; // per month
        const matchFor = (s, w) => Math.min(m * Math.min(s, cap) * w, maxMatch);
        const valueAt = s => weights.reduce((v, w, k) => v + (s * w + matchFor(s, w)) * sch.G[k], base.saved * sch.G[0]);
        let rate = 0;
        let surplus = 0;
        if (valueAt(0) >= nestEgg) {
          surplus = valueAt(0) - nestEgg;
        } else {
          let lo = 0, hi = 1;
          while (valueAt(hi) < nestEgg && hi < 1e3) hi *= 2;
          for (let i = 0; i < 60; i++) {
            const mid = (lo + hi) / 2;
            if (valueAt(mid) < nestEgg) lo = mid; else hi = mid;
          }
          rate = hi;
        }
        const deposits = weights.map(w => rate * w);
        const match = weights.map(w => matchFor(rate, w));
        const capHitAt = Number.isFinite(maxMatch) ? match.findIndex(v => v >= maxMatch - 1e-6) : -1;

        // Roth vs traditional: compare your tax rate now with your likely rate in retirement.
        const tax = TAX[g.filing] || TAX.single;
        const nowRate = marginalRate(g.filing, salary - tax.std);
        const incomeToday = incomeNeeded / Math.pow(1 + infl, yrsToRetire);
        const retireTaxable = incomeToday - 0.15 * ssToday * 12 - tax.std;
        const laterRate = marginalRate(g.filing, retireTaxable);
        let roth;
        let why;
        if (g.taxStyle === 'roth') { roth = 1; why = 'You picked all Roth.'; }
        else if (g.taxStyle === 'trad') { roth = 0; why = 'You picked all traditional.'; }
        else if (g.taxStyle === 'split') { roth = 0.5; why = 'You picked a 50/50 split.'; }
        else {
          const diff = (nowRate - laterRate) * 100;
          // Each point of tax-rate gap shifts the split 4%. Keep at least 10% on each side,
          // since nobody knows future tax law and having both kinds of money adds flexibility.
          roth = clamp(0.5 - diff * 0.04, 0.1, 0.9);
          if (nowRate <= 0.12) roth = Math.max(roth, 0.8);
          if (nowRate >= 0.32) roth = Math.min(roth, 0.2);
          roth = Math.round(roth * 10) / 10;
          why = diff >= 2
            ? `You're in the ${pct(nowRate)} tax bracket now and will likely be around ${pct(laterRate)} in retirement, so taking the tax break now (traditional) comes out ahead.`
            : diff <= -2
              ? `Your tax rate now (${pct(nowRate)}) is likely lower than in retirement (${pct(laterRate)}), so paying the tax now (Roth) comes out ahead.`
              : `Your tax rate now (${pct(nowRate)}) and in retirement (${pct(laterRate)}) look about the same. Splitting gives you both kinds of money, so you can control your taxes later.`;
          if (Math.abs(diff) >= 2 && roth > 0 && roth < 1) why += ' A small slice goes the other way, since tax laws change and having both kinds of money gives you options.';
          if (nowRate <= 0.12 && diff > -2) why = `You're in a low ${pct(nowRate)} tax bracket now, so Roth is cheap: you pay a little tax today and every dollar comes out tax-free later.`;
          if (nowRate >= 0.32) why = `You're in a high ${pct(nowRate)} tax bracket now, so the up-front tax break from traditional is worth a lot.`;
        }

        // Which accounts the money lands in, honoring yearly IRS limits.
        const accountsAt = k => {
          const y = yearsFromNow(k);
          const ageThen = age + y;
          const grow = Math.pow(1 + infl, y);
          const catchUp = ageThen >= 60 && ageThen <= 63 ? LIMITS.catchUp60to63 : ageThen >= 50 ? LIMITS.catchUp50 : 0;
          const yearly = deposits[k] * 12;
          const in401 = Math.min(yearly, (LIMITS.k401 + catchUp) * grow);
          const inIra = Math.min(yearly - in401, (LIMITS.ira + (ageThen >= 50 ? LIMITS.iraCatchUp : 0)) * grow);
          const inBrokerage = yearly - in401 - inIra;
          const out = [];
          if (in401 * roth > 0.5) out.push({ name: 'Roth 401(k)', amount: (in401 * roth) / 12 });
          if (in401 * (1 - roth) > 0.5) out.push({ name: 'Traditional 401(k)', amount: (in401 * (1 - roth)) / 12 });
          if (inIra > 0.5) out.push({ name: salaryAt(k) < tax.rothIraPhaseOut[1] * grow ? 'Roth IRA' : 'Backdoor Roth IRA', amount: inIra / 12 });
          if (inBrokerage > 0.5) out.push({ name: 'Brokerage account', amount: inBrokerage / 12 });
          if (match[k] > 0.5) out.push({ name: 'Employer match (traditional 401(k))', amount: match[k], match: true });
          return out;
        };

        const takeHome = deposits[0] * (1 - (1 - roth) * nowRate);
        const stats = [
          ['Nest egg needed at ' + retireAge, fmt(nestEgg)],
          ['Income goal in retirement', `${fmt(incomeToday)}/yr in today's dollars`],
          [g.ssMonthly === '' ? 'Social Security (estimate)' : 'Social Security', `${fmt(ssToday)}/mo in today's dollars${ssStartAge > retireAge ? `, from age ${ssStartAge}` : ''}`],
          ['You contribute', `${pct(rate)} of salary`],
          ['Employer adds', match[0] > 0.5 ? `${fmt(match[0])}/mo (${pct(match[0] / weights[0])} of salary)${capHitAt === 0 ? ', at the cap' : ''}` : 'Nothing'],
          ['Roth / traditional', `${Math.round(roth * 100)}% / ${Math.round((1 - roth) * 100)}%`],
        ];
        if (roth < 1) stats.push(['Cost to your take-home pay', `about ${fmt(takeHome)}/mo after the tax break`]);

        const tips = [{ text: why }];
        if (surplus > 0) tips.unshift({ text: `Your current savings should grow past the target on their own, with about ${fmt(surplus)} to spare.` });
        // The rate that gets the full match today: the % limit, or less if the dollar cap kicks in first.
        const fullMatchRate = m > 0 ? Math.min(cap, (maxMatch / (m * weights[0])) || cap) : 0;
        if (fullMatchRate > 0 && rate < fullMatchRate - 1e-6) {
          const missed = (matchFor(fullMatchRate, weights[0]) - match[0]) * 12;
          tips.push({ text: `Put in at least ${pct(fullMatchRate)} to get your full employer match. That's ${fmt(missed)}/yr of free money you'd leave behind otherwise.`, warn: true });
        }
        if (capHitAt === 0 && fullMatchRate < cap - 1e-6) {
          tips.push({ text: `Your match tops out at ${fmt(maxMatch * 12)}/yr, which you reach by putting in ${pct(fullMatchRate)} of your salary. Anything above that isn't matched.` });
        } else if (capHitAt > 0) {
          tips.push({ text: `As your salary grows, the ${fmt(maxMatch * 12)}/yr match cap kicks in around ${monthName(base.startIdx + capHitAt)}. After that your employer's share stops growing, so more of the saving falls on you.` });
        }
        if (deposits[0] * 12 > LIMITS.k401 + (age >= 50 ? LIMITS.catchUp50 : 0)) {
          tips.push({ text: `This is over the 2026 401(k) limit (${fmt(LIMITS.k401)}${age >= 50 ? ' plus catch-up' : ''}). The extra goes to an IRA first, then a regular brokerage account.` });
        }
        if (!opts.quiet && rate > 0.2) {
          const later = TYPES.retirement.plan({ ...g, retireAge: retireAge + 3 }, ctx, base, { quiet: true });
          if (!later.error) tips.push({ text: `That's a big share of your pay. Retiring at ${retireAge + 3} instead would bring it down to ${pct(later.rate)}.`, warn: true });
        }
        if (age < 50 && age + yrsToRetire >= 50) tips.push({ text: 'From age 50 you can put extra "catch-up" money into your 401(k) and IRA, with an even bigger 401(k) catch-up at ages 60 to 63.' });
        tips.push({ text: `The nest egg pays about ${fmt(firstGap / Math.pow(1 + infl, yrsToRetire) || 0)}/yr in today's dollars on top of Social Security, rising with inflation, from ${retireAge} to ${untilAge}. It assumes a ${pct(rPost)} return on a balanced mix during retirement.` });

        return {
          N, target: nestEgg, sch, deposits, match, rate,
          sim: simulate(sch, base.saved, deposits, match),
          headline: { value: deposits[0], sub: `${pct(rate)} of your salary, going up with each raise` },
          stats, tips, accountsAt,
          ssEstimate,
        };
      },
    },

    college: {
      label: 'College (529)',
      defaultName: 'College fund',
      blurb: 'Projects the cost of college when your child starts, then works out the monthly 529 deposit on top of any lump sum you put in up front.',
      savedLabel: 'Already in a 529',
      glide: 'college',
      defaults: { yearsUntil: 18, collegeYears: 4, schoolType: 'public-in', cost: 30000, coverPct: 100, costGrowth: 5, lump: 0, givers: '1' },
      fields: [
        { key: 'yearsUntil', group: 'Timing', label: 'Years until college starts', kind: 'num', min: 0, max: 25, hint: 'Counted from your "Start saving" month. 18 for a newborn if you start now.' },
        { key: 'collegeYears', group: 'Timing', label: 'Years of college', kind: 'num', min: 1, max: 8 },
        { key: 'schoolType', group: 'Cost', label: 'School type', kind: 'select',
          options: [['public-in', 'Public, in-state'], ['public-out', 'Public, out-of-state'], ['private', 'Private'], ['custom', 'Custom']],
          sets: { field: 'cost', values: { 'public-in': 30000, 'public-out': 50000, private: 65000 } } },
        { key: 'cost', group: 'Cost', label: 'Yearly cost today', kind: 'money', hint: 'Tuition, fees, room and board. Rough averages are $30K public in-state, $50K out-of-state, $65K private.' },
        { key: 'coverPct', group: 'Cost', label: 'Share you want to cover', kind: 'pct', step: 5, hint: 'Many families aim for part and leave room for aid, scholarships, or loans.' },
        { key: 'costGrowth', group: 'Cost', label: 'College cost growth per year', kind: 'pct', step: 0.5, hint: 'College costs have historically risen faster than inflation.' },
        { key: 'lump', group: 'Lump sum', label: 'Up-front lump sum', kind: 'money', hint: 'A one-time deposit in your first month. You can "superfund" up to 5 years of gift-tax exclusions at once.' },
        { key: 'givers', group: 'Lump sum', label: 'Who gives the lump sum', kind: 'select', hint: 'A married couple can split the gift, which doubles the gift-tax limits.', options: [['1', 'One person'], ['2', 'Married couple']] },
      ],
      plan(g, ctx, base) {
        const yearsUntil = num(g.yearsUntil), collegeYears = Math.round(num(g.collegeYears));
        const cost = num(g.cost), cover = (num(g.coverPct) || 0) / 100, growth = (num(g.costGrowth) || 0) / 100;
        const lump = num(g.lump) || 0, givers = +g.givers || 1;
        if (Number.isNaN(yearsUntil)) return err('Enter years until college', 'yearsUntil');
        if (!(collegeYears >= 1)) return err('Enter years of college', 'collegeYears');
        if (!(cost > 0)) return err('Enter the yearly cost', 'cost');
        if (!(cover > 0)) return err('Enter how much you want to cover', 'coverPct');
        if (lump < 0) return err('Lump sum can\'t be negative', 'lump');

        const N = Math.round(yearsUntil * 12);
        if (N < 1) return err('College has to be at least a month after you start saving', 'yearsUntil');
        const enrollIdx = base.startIdx + N;

        // Each year's bill, grown by college inflation. Money still in the account
        // during college keeps earning a safe return.
        const yrsAway = (enrollIdx - ctx.todayIdx) / 12;
        const rDuring = ctx.annual.treas;
        let totalCost = 0;
        let needed = 0;
        for (let y = 0; y < collegeYears; y++) {
          const bill = cost * cover * Math.pow(1 + growth, yrsAway + y);
          totalCost += bill;
          needed += bill / Math.pow(1 + rDuring, y);
        }

        const sch = schedule(N, GLIDES.college.steps, ctx);
        const fixed = [lump];
        const { base: monthly, surplus } = solveBase(sch, needed, { initial: base.saved, fixed });
        const deposits = new Array(N).fill(monthly);
        deposits[0] += lump;

        const stats = [
          ['College starts', monthName(enrollIdx)],
          [`Projected cost (${collegeYears} yr${collegeYears > 1 ? 's' : ''})`, fmt(totalCost)],
          ['Needed when college starts', fmt(needed)],
        ];
        if (lump > 0) stats.push(['Lump sum grows to', fmt(lump * sch.G[0])]);

        const tips = [];
        if (surplus > 0) {
          tips.push({ text: `Your lump sum and current savings should cover this on their own, with about ${fmt(surplus)} to spare. You could put in less up front.` });
        }
        const yearly = LIMITS.giftExclusion * givers;
        if (lump > yearly) {
          tips.push(lump <= yearly * 5
            ? { text: `This lump sum is a "superfunded" gift. File IRS Form 709 and elect to spread it over 5 years so it stays under the yearly gift-tax exclusion (${fmt(LIMITS.giftExclusion)} per person in 2026). Avoid other gifts to this child for those 5 years.` }
            : { text: `This is more than the 5-year superfunding limit (${fmt(yearly * 5)}). The extra uses up part of your lifetime gift-tax exemption, so talk to a tax pro.`, warn: true });
        }
        tips.push({ text: 'Many states give a state income tax break for putting money into your home state\'s 529 plan. Check yours before picking a plan.' });
        tips.push({ text: `Money left over? Up to ${fmt(LIMITS.rollover529)} can be rolled into the student's Roth IRA once the account is 15+ years old, or you can switch the 529 to a sibling.` });

        return {
          N, target: needed, sch, deposits, match: null, lumpSum: lump,
          sim: simulate(sch, base.saved, deposits, null),
          headline: { value: monthly, sub: lump > 0 ? `every month, plus ${fmt(lump)} up front` : 'every month into a 529 plan' },
          stats, tips,
          accountsAt: k => [{ name: '529 plan', amount: deposits[k] }],
        };
      },
    },

    home: {
      label: 'Home down payment',
      defaultName: 'Home down payment',
      blurb: 'Projects the home price on your buy date and adds closing costs, then shows the mortgage payment you\'re signing up for.',
      glide: 'standard',
      defaults: { price: 400000, downPct: 20, closingPct: 3, date: null, growth: 3, rate: 6.25, loanYears: '30', taxInsPct: 1.5 },
      dateOffset: 60,
      fields: [
        { key: 'price', group: 'The home', label: 'Home price (today)', kind: 'money' },
        { key: 'date', group: 'The home', label: 'Buy by', kind: 'date' },
        { key: 'downPct', group: 'Up front', label: 'Down payment', kind: 'pct', step: 1, hint: '20% avoids mortgage insurance (PMI).' },
        { key: 'closingPct', group: 'Up front', label: 'Closing costs', kind: 'pct', step: 0.5, hint: 'Usually 2% to 5% of the price.' },
        { key: 'growth', group: 'The home', label: 'Home price growth per year', kind: 'pct', step: 0.5 },
        { key: 'rate', group: 'Mortgage', label: 'Mortgage rate', kind: 'pct', step: 0.125 },
        { key: 'loanYears', group: 'Mortgage', label: 'Loan length', kind: 'select', options: [['30', '30 years'], ['20', '20 years'], ['15', '15 years']] },
        { key: 'taxInsPct', group: 'Mortgage', label: 'Property tax + insurance', kind: 'pct', step: 0.1, hint: 'Per year, as a share of the home\'s value.' },
      ],
      plan(g, ctx, base) {
        const price = num(g.price), down = num(g.downPct) / 100, closing = (num(g.closingPct) || 0) / 100;
        const growth = (num(g.growth) || 0) / 100, rate = (num(g.rate) || 0) / 100, taxIns = (num(g.taxInsPct) || 0) / 100;
        const due = parseMonth(g.date);
        if (!(price > 0)) return err('Enter a home price', 'price');
        if (due == null) return err('Pick a buy date', 'date');
        if (!(down > 0 && down <= 1)) return err('Down payment must be between 0% and 100%', 'downPct');
        const N = due - base.startIdx;
        if (N < 1) return err('Buy date must be after the start month', 'date');

        const futurePrice = price * Math.pow(1 + growth, Math.max(0, (due - ctx.todayIdx) / 12));
        const downAmt = futurePrice * down;
        const closingAmt = futurePrice * closing;
        const loan = futurePrice - downAmt;
        const pi = loanPayment(loan, rate, (+g.loanYears || 30) * 12);
        const ti = (futurePrice * taxIns) / 12;
        const pmi = down < 0.2 ? (loan * 0.007) / 12 : 0;
        const housing = pi + ti + pmi;

        const stats = [
          ['Projected price', fmt(futurePrice)],
          [`Down payment (${pct(down)})`, fmt(downAmt)],
          ['Closing costs', fmt(closingAmt)],
          ['Monthly housing cost', `${fmt(housing)}/mo`],
          ['Income to afford it', `${fmt((housing * 12) / 0.28)}/yr`],
        ];
        const tips = [];
        if (pmi) tips.push({ text: `Under 20% down usually means mortgage insurance (PMI), about ${fmt(pmi)}/mo until you own 20% of the home.`, warn: true });
        if (down < 0.035) tips.push({ text: 'Most loans need at least 3% down (3.5% for FHA loans).', warn: true });
        tips.push({ text: `The monthly cost is the loan payment (${fmt(pi)}) plus property tax and insurance (${fmt(ti)})${pmi ? ' plus PMI' : ''}. Lenders like this to stay under about 28% of your gross income.` });
        tips.push({ text: 'Keep an emergency fund on top of this. Don\'t empty your savings for the down payment, since new homes come with surprise costs.' });

        return fixedTarget(base, ctx, { N, target: downAmt + closingAmt, stats, tips });
      },
    },

    emergency: {
      label: 'Emergency fund',
      defaultName: 'Emergency fund',
      blurb: 'Sizes your safety net from your essential expenses and how steady your income is. Kept fully in cash.',
      glide: 'cash',
      defaults: { expenses: 3000, coverMonths: '6', date: null },
      dateOffset: 12,
      fields: [
        { key: 'expenses', label: 'Monthly essential expenses', kind: 'money', hint: 'Rent or mortgage, food, utilities, insurance, minimum debt payments.' },
        { key: 'coverMonths', label: 'How steady is your income?', kind: 'select', hint: 'Two steady incomes: 3 months. One income: 6. Self-employed or commission: 9 or more.', options: [
          ['3', 'Two incomes (3 months)'],
          ['6', 'One income (6 months)'],
          ['9', 'Self-employed (9 months)'],
          ['12', 'Very uncertain (12 mo)'],
        ] },
        { key: 'date', label: 'Have it by', kind: 'date' },
      ],
      plan(g, ctx, base) {
        const expenses = num(g.expenses), months = +g.coverMonths || 6;
        const due = parseMonth(g.date);
        if (!(expenses > 0)) return err('Enter your monthly expenses', 'expenses');
        if (due == null) return err('Pick a date', 'date');
        const N = due - base.startIdx;
        if (N < 1) return err('Date must be after the start month', 'date');
        const target = expenses * months;
        const tips = [
          { text: 'Keep it in a high-yield savings account that\'s separate from checking: easy to reach in a pinch, but not so easy you spend it.' },
          { text: 'Don\'t invest this in stocks. It needs to be there in full the day you lose a job or get a big bill.' },
        ];
        if (N > 24) tips.unshift({ text: 'That\'s a long time to go without a safety net. Try to get one month of expenses saved quickly, then build the rest.', warn: true });
        return fixedTarget(base, ctx, {
          N, target, glide: 'cash', tips,
          stats: [['Target', `${fmt(target)} (${months} months of expenses)`]],
        });
      },
    },

    car: {
      label: 'Car',
      defaultName: 'New car',
      blurb: 'Adds sales tax and your trade-in, then works out the cash you need and the loan payment for anything you finance.',
      glide: 'standard',
      defaults: { price: 35000, date: null, taxPct: 8, tradeIn: 0, downPct: 100, loanRate: 7, loanMonths: '48', growth: 2 },
      dateOffset: 36,
      fields: [
        { key: 'price', group: 'The car', label: 'Car price (today)', kind: 'money' },
        { key: 'date', group: 'The car', label: 'Buy by', kind: 'date' },
        { key: 'taxPct', group: 'The car', label: 'Sales tax and fees', kind: 'pct', step: 0.5 },
        { key: 'tradeIn', group: 'Paying for it', label: 'Trade-in value', kind: 'money' },
        { key: 'downPct', group: 'Paying for it', label: 'Pay up front', kind: 'pct', step: 5, hint: '100% means paying cash. If you get a loan, put at least 20% down.' },
        { key: 'loanRate', group: 'Loan', label: 'Loan rate', kind: 'pct', step: 0.25 },
        { key: 'loanMonths', group: 'Loan', label: 'Loan length', kind: 'select', options: [['36', '3 years'], ['48', '4 years'], ['60', '5 years'], ['72', '6 years']] },
        { key: 'growth', group: 'The car', label: 'Price change per year', kind: 'pct', step: 0.5 },
      ],
      plan(g, ctx, base) {
        const price = num(g.price), tax = (num(g.taxPct) || 0) / 100, tradeIn = num(g.tradeIn) || 0;
        const down = num(g.downPct) / 100, growth = (num(g.growth) || 0) / 100;
        const due = parseMonth(g.date);
        if (!(price > 0)) return err('Enter a car price', 'price');
        if (due == null) return err('Pick a buy date', 'date');
        if (!(down >= 0 && down <= 1)) return err('Pay up front must be between 0% and 100%', 'downPct');
        const N = due - base.startIdx;
        if (N < 1) return err('Buy date must be after the start month', 'date');

        const total = price * Math.pow(1 + growth, Math.max(0, (due - ctx.todayIdx) / 12)) * (1 + tax);
        const upFront = total * down;
        const cash = Math.max(0, upFront - tradeIn);
        if (cash <= 0) return err('Your trade-in already covers the up-front amount', 'tradeIn');
        const loan = Math.max(0, total - Math.max(upFront, tradeIn));
        const months = +g.loanMonths || 48;
        const payment = loanPayment(loan, (num(g.loanRate) || 0) / 100, months);

        const stats = [
          ['Projected price with tax', fmt(total)],
          ['Cash you need', fmt(cash)],
        ];
        if (loan > 0) stats.push(['Loan amount', fmt(loan)], ['Loan payment', `${fmt(payment)}/mo for ${months / 12} years`]);
        const tips = [{ text: 'A good rule of thumb is 20/4/10: put 20% down, borrow for no more than 4 years, and keep all car costs under 10% of your income.' }];
        if (loan > 0 && down < 0.2) tips.push({ text: 'Less than 20% down means you could owe more than the car is worth for the first few years.', warn: true });
        if (loan > 0 && months > 48) tips.push({ text: 'Loans over 4 years cost a lot more in interest. A shorter loan or cheaper car may be worth it.', warn: true });
        return fixedTarget(base, ctx, { N, target: cash, stats, tips });
      },
    },

    custom: {
      label: 'Custom goal',
      defaultName: '',
      blurb: 'Anything else: a wedding, a trip, a big purchase. Enter the amount and date.',
      glide: 'standard',
      defaults: { amount: '', date: '' },
      fields: [
        { key: 'amount', label: 'Target amount', kind: 'money' },
        { key: 'date', label: 'Need it by', kind: 'date' },
      ],
      plan(g, ctx, base) {
        const amount = num(g.amount);
        const due = parseMonth(g.date);
        if (!(amount > 0)) return err('Enter a target amount', 'amount');
        if (due == null) return err('Pick a date', 'date');
        const N = due - base.startIdx;
        if (N < 1) return err('Need-by date must be after the start month', 'date');
        return fixedTarget(base, ctx, { N, target: amount });
      },
    },
  };

  const ORDER = ['retirement', 'college', 'home', 'emergency', 'car', 'custom'];

  function defaultStart() {
    return monthString(todayIndex() + 1);
  }

  // A fresh goal of the given type, keeping any shared fields from an older goal.
  function make(type, id, from = {}) {
    const t = TYPES[type];
    const g = { id, type, start: from.start || defaultStart(), saved: from.saved ?? '' };
    const oldDefault = from.type ? TYPES[from.type].defaultName : null;
    g.name = from.name && from.name !== oldDefault ? from.name : t.defaultName;
    for (const [k, v] of Object.entries(t.defaults)) {
      g[k] = k in from && from.type === type ? from[k] : v;
    }
    if ('date' in t.defaults && !g.date) g.date = t.dateOffset ? monthString(todayIndex() + t.dateOffset) + '-01' : '';
    return g;
  }

  function plan(g, ctx) {
    const type = TYPES[g.type] || TYPES.custom;
    const startIdx = parseMonth(g.start);
    if (startIdx == null) return err('Pick a start month', 'start');
    const saved = num(g.saved) || 0;
    if (saved < 0) return err('Already saved can\'t be negative', 'saved');
    const res = type.plan(g, ctx, { startIdx, saved });
    if (res.error) return res;
    return { ...res, startIdx, saved, glide: type.glide };
  }

  return { TYPES, ORDER, GLIDES, TAX, LIMITS, make, plan, todayIndex, parseMonth, defaultStart };
})();
