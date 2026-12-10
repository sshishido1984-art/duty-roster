/*
 * 当直表 自動割当・検証ロジック（UIに依存しない純粋な関数群）
 *
 * 用語:
 *  slot   … 「ある日のある勤務区分」1枠（例: 2026-12-05 の休日日直）。key は 'YYYY-MM-DD|type'
 *  staff  … 職員 {id, name, types:{weekdayNight,holidayDay,holidayNight}, maxPerMonth, active}
 *
 * 必須条件（破れない）: 対象区分 / 不可日 / 勤務間隔 / 同日重複 / 月上限
 * 努力目標（スコアで評価）: 区分ごとの回数の均等化 / 合計回数の均等化 / 勤務を詰めすぎない / 希望日
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./holidays.js'));
  else root.DutyScheduler = factory(root.JPHolidays);
})(typeof self !== 'undefined' ? self : this, function (H) {
  'use strict';

  const SHIFT_TYPES = [
    { id: 'weekdayNight', label: '平日当直', kind: 'weekday' },
    { id: 'holidayDay', label: '休日日直', kind: 'holiday' },
    { id: 'holidayNight', label: '休日当直', kind: 'holiday' },
  ];
  const TYPE_IDS = SHIFT_TYPES.map((t) => t.id);
  const DOW_JA = ['日', '月', '火', '水', '木', '金', '土'];

  // スコアの重み（大きいほど重視）
  const W = { UNFILLED: 10000, TYPE: 10, TOTAL: 4, NEAR: 1.5, NEAR_WINDOW: 7, WISH: 6 };

  function defaultSettings() {
    return {
      enabledTypes: { weekdayNight: true, holidayDay: true, holidayNight: true },
      saturdayAsHoliday: true,
      restDays: 1, // 勤務日の前後この日数以内に別の勤務を入れない
      allowSameDayDayNight: false, // 同じ日の休日日直＋休日当直を同一人物に許可
      customHolidays: [], // [{date:'YYYY-MM-DD' または 'MM-DD'(毎年), name}]
      cumulativeScope: 'fiscalYear', // 'none' | 'fiscalYear'(4月始まり) | 'calendarYear'
      iterations: 20,
    };
  }

  // ---------- 日付ユーティリティ ----------
  function pad2(n) { return String(n).padStart(2, '0'); }
  function ymd(y, m, d) { return y + '-' + pad2(m) + '-' + pad2(d); }
  function ymKey(y, m) { return y + '-' + pad2(m); }
  function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
  function toDayNum(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return Math.round(Date.UTC(y, m - 1, d) / 86400000);
  }
  function fromDayNum(n) {
    const t = new Date(n * 86400000);
    return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
  }
  function addMonths(y, m, delta) {
    const idx = y * 12 + (m - 1) + delta;
    return { y: Math.floor(idx / 12), m: (idx % 12) + 1 };
  }

  // ---------- 日の分類・枠の生成 ----------
  function customHolidayName(dateStr, settings) {
    for (const h of settings.customHolidays || []) {
      if (h.date === dateStr || (h.date.length === 5 && dateStr.slice(5) === h.date)) return h.name || '施設休日';
    }
    return '';
  }

  function classifyDay(dateStr, settings) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    const national = H.getHolidayName(dateStr);
    const custom = customHolidayName(dateStr, settings);
    const isHoliday = dow === 0 || !!national || !!custom || (dow === 6 && !!settings.saturdayAsHoliday);
    return { date: dateStr, dow, dowLabel: DOW_JA[dow], national, custom, isHoliday };
  }

  function buildDays(y, m, settings) {
    const days = [];
    for (let d = 1; d <= daysInMonth(y, m); d++) days.push(classifyDay(ymd(y, m, d), settings));
    return days;
  }

  function typesForDay(day, settings) {
    const kind = day.isHoliday ? 'holiday' : 'weekday';
    return SHIFT_TYPES.filter((t) => t.kind === kind && settings.enabledTypes[t.id]).map((t) => t.id);
  }

  function buildSlots(y, m, settings) {
    const slots = [];
    for (const day of buildDays(y, m, settings)) {
      for (const type of typesForDay(day, settings)) {
        slots.push({ key: day.date + '|' + type, date: day.date, type, dayNum: toDayNum(day.date), day });
      }
    }
    return slots;
  }

  // ---------- コンテキストと状態 ----------
  /*
   * input = {
   *   year, month, staff, settings,
   *   unavailable: {staffId: ['YYYY-MM-DD', ...]}, wishes: {staffId: [...]},
   *   assignments: {slotKey: staffId}, locks: {slotKey: true},
   *   external: [{date, type, staffId}]  … 前月・翌月の確定済み勤務（間隔チェック用）
   *   priorCounts: {staffId: {weekdayNight, holidayDay, holidayNight}} … 累計（均等化用）
   * }
   */
  function createContext(input) {
    const settings = Object.assign(defaultSettings(), input.settings || {});
    const slots = buildSlots(input.year, input.month, settings);
    const slotByKey = new Map(slots.map((s) => [s.key, s]));
    const staff = (input.staff || []).slice();
    const staffById = new Map(staff.map((p) => [p.id, p]));
    const toSet = (obj, id) => new Set((obj && obj[id]) || []);
    const unavailable = new Map(staff.map((p) => [p.id, toSet(input.unavailable, p.id)]));
    const wishes = new Map(staff.map((p) => [p.id, toSet(input.wishes, p.id)]));
    const prior = new Map(staff.map((p) => {
      const c = (input.priorCounts && input.priorCounts[p.id]) || {};
      const row = {};
      let total = 0;
      for (const t of TYPE_IDS) { row[t] = c[t] || 0; total += row[t]; }
      row.total = total;
      return [p.id, row];
    }));
    const external = (input.external || [])
      .filter((e) => staffById.has(e.staffId))
      .map((e) => ({ key: 'ext:' + e.date + '|' + e.type, dayNum: toDayNum(e.date), type: e.type, staffId: e.staffId, external: true }));
    const activeTypes = TYPE_IDS.filter((t) => settings.enabledTypes[t] && slots.some((s) => s.type === t));
    return { input, settings, slots, slotByKey, staff, staffById, unavailable, wishes, prior, external, activeTypes };
  }

  function emptyState(ctx) {
    const st = { assign: new Map(), byStaff: new Map(), cnt: new Map() };
    for (const p of ctx.staff) {
      st.byStaff.set(p.id, []);
      const c = { total: 0 };
      for (const t of TYPE_IDS) c[t] = 0;
      st.cnt.set(p.id, c);
    }
    for (const e of ctx.external) st.byStaff.get(e.staffId).push(e);
    return st;
  }

  function assign(ctx, st, slot, staffId) {
    st.assign.set(slot.key, staffId);
    const list = st.byStaff.get(staffId);
    if (!list) return; // 削除済みの職員
    list.push({ key: slot.key, dayNum: slot.dayNum, type: slot.type });
    const c = st.cnt.get(staffId);
    c[slot.type]++;
    c.total++;
  }

  function unassign(ctx, st, slot) {
    const staffId = st.assign.get(slot.key);
    if (staffId === undefined) return;
    st.assign.delete(slot.key);
    const list = st.byStaff.get(staffId);
    if (!list) return;
    const i = list.findIndex((a) => a.key === slot.key);
    if (i >= 0) list.splice(i, 1);
    const c = st.cnt.get(staffId);
    c[slot.type]--;
    c.total--;
  }

  function cloneState(st) {
    const n = { assign: new Map(st.assign), byStaff: new Map(), cnt: new Map() };
    for (const [id, list] of st.byStaff) n.byStaff.set(id, list.slice());
    for (const [id, c] of st.cnt) n.cnt.set(id, Object.assign({}, c));
    return n;
  }

  // ---------- 必須条件 ----------
  /** staffId を slot に入れた場合に破れる必須条件の理由一覧（空なら割当可能） */
  function hardViolations(ctx, st, staffId, slot, ignoreKeys) {
    const reasons = [];
    const p = ctx.staffById.get(staffId);
    if (!p) return ['職員データがありません'];
    const ignore = new Set(ignoreKeys || []);
    ignore.add(slot.key);
    if (!p.active) reasons.push('休止中の職員');
    if (!p.types || !p.types[slot.type]) reasons.push('この勤務区分の対象外');
    if (ctx.unavailable.get(staffId).has(slot.date)) reasons.push('不可日');

    if (p.maxPerMonth !== null && p.maxPerMonth !== undefined && p.maxPerMonth !== '') {
      let total = 0;
      for (const a of st.byStaff.get(staffId)) if (!a.external && !ignore.has(a.key)) total++;
      if (total + 1 > Number(p.maxPerMonth)) reasons.push('月の上限回数（' + p.maxPerMonth + '回）超過');
    }

    const rest = Number(ctx.settings.restDays) || 0;
    for (const a of st.byStaff.get(staffId)) {
      if (ignore.has(a.key)) continue;
      const diff = Math.abs(a.dayNum - slot.dayNum);
      if (diff === 0) {
        const pair = new Set([a.type, slot.type]);
        const okPair = ctx.settings.allowSameDayDayNight && pair.has('holidayDay') && pair.has('holidayNight');
        if (!okPair) reasons.push('同じ日に別の勤務あり');
      } else if (diff <= rest) {
        const od = fromDayNum(a.dayNum);
        reasons.push(Number(od.slice(5, 7)) + '/' + Number(od.slice(8)) + ' の勤務と間隔が' + diff + '日（' + rest + '日空ける設定）');
      }
    }
    return reasons;
  }

  function canAssign(ctx, st, staffId, slot, ignoreKeys) {
    return hardViolations(ctx, st, staffId, slot, ignoreKeys).length === 0;
  }

  // ---------- 努力目標（スコア：小さいほど良い） ----------
  function sumSqDev(values) {
    if (values.length === 0) return 0;
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    return values.reduce((a, v) => a + (v - mean) * (v - mean), 0);
  }

  function eligibleStaff(ctx, type) {
    return ctx.staff.filter((p) => p.active && p.types && p.types[type]);
  }

  function nearPenalty(dayNums) {
    // 勤務と勤務の間隔が NEAR_WINDOW 日未満だとペナルティ（詰めすぎ防止）
    const s = dayNums.slice().sort((a, b) => a - b);
    let pen = 0;
    for (let i = 1; i < s.length; i++) {
      const gap = s[i] - s[i - 1];
      if (gap < W.NEAR_WINDOW) pen += (W.NEAR_WINDOW - gap) * W.NEAR;
    }
    return pen;
  }

  function objective(ctx, st) {
    let score = 0;
    for (const slot of ctx.slots) if (!st.assign.has(slot.key)) score += W.UNFILLED;

    for (const t of ctx.activeTypes) {
      const loads = eligibleStaff(ctx, t).map((p) => ctx.prior.get(p.id)[t] + st.cnt.get(p.id)[t]);
      score += W.TYPE * sumSqDev(loads);
    }
    const anyEligible = ctx.staff.filter((p) => p.active && ctx.activeTypes.some((t) => p.types && p.types[t]));
    score += W.TOTAL * sumSqDev(anyEligible.map((p) => ctx.prior.get(p.id).total + st.cnt.get(p.id).total));

    for (const p of ctx.staff) {
      const list = st.byStaff.get(p.id);
      if (list.length > 1) score += nearPenalty(list.map((a) => a.dayNum));
      for (const a of list) {
        if (a.external) continue;
        if (ctx.wishes.get(p.id).has(fromDayNum(a.dayNum))) score -= W.WISH;
      }
    }
    return score;
  }

  // 貪欲法で1人選ぶときのコスト
  function pickCost(ctx, st, staffId, slot, rnd) {
    const pr = ctx.prior.get(staffId);
    const c = st.cnt.get(staffId);
    let cost = (pr[slot.type] + c[slot.type]) * W.TYPE + (pr.total + c.total) * W.TOTAL;
    let nearest = Infinity;
    for (const a of st.byStaff.get(staffId)) nearest = Math.min(nearest, Math.abs(a.dayNum - slot.dayNum));
    if (nearest < W.NEAR_WINDOW) cost += (W.NEAR_WINDOW - nearest) * W.NEAR * 2;
    if (ctx.wishes.get(staffId).has(slot.date)) cost -= W.WISH * 2;
    return cost + rnd() * 3;
  }

  // ---------- 乱数（再現性のためシード付き） ----------
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---------- 局所探索（入れ替え・付け替えで改善） ----------
  function improve(ctx, st, freeSlots, maxPasses) {
    let best = objective(ctx, st);
    for (let pass = 0; pass < maxPasses; pass++) {
      let improved = false;

      // (1) 1枠の担当者を別の人に付け替える
      for (const slot of freeSlots) {
        const cur = st.assign.get(slot.key);
        for (const p of ctx.staff) {
          if (p.id === cur) continue;
          if (cur !== undefined) unassign(ctx, st, slot);
          if (canAssign(ctx, st, p.id, slot)) {
            assign(ctx, st, slot, p.id);
            const s = objective(ctx, st);
            if (s < best - 1e-9) { best = s; improved = true; break; }
            unassign(ctx, st, slot);
          }
          if (cur !== undefined) assign(ctx, st, slot, cur);
        }
      }

      // (2) 2枠の担当者を入れ替える
      for (let i = 0; i < freeSlots.length; i++) {
        for (let j = i + 1; j < freeSlots.length; j++) {
          const a = freeSlots[i], b = freeSlots[j];
          const pa = st.assign.get(a.key), pb = st.assign.get(b.key);
          if (pa === undefined || pb === undefined || pa === pb) continue;
          unassign(ctx, st, a); unassign(ctx, st, b);
          let ok = false;
          if (canAssign(ctx, st, pb, a)) {
            assign(ctx, st, a, pb);
            if (canAssign(ctx, st, pa, b)) {
              assign(ctx, st, b, pa);
              const s = objective(ctx, st);
              if (s < best - 1e-9) { best = s; improved = true; ok = true; }
              else unassign(ctx, st, b);
            }
            if (!ok) unassign(ctx, st, a);
          }
          if (!ok) { assign(ctx, st, a, pa); assign(ctx, st, b, pb); }
        }
      }
      if (!improved) break;
    }
    return best;
  }

  // ---------- 自動割当 ----------
  /**
   * ロックされた枠は維持し、それ以外を自動で割り当てる。
   * 戻り値: {assignments:{slotKey:staffId}, unfilled:[{key, reason}], score}
   */
  function generate(input, options) {
    const opts = Object.assign({ seed: Date.now() & 0xffffffff, iterations: null, passes: 4 }, options || {});
    const ctx = createContext(input);
    const iterations = opts.iterations || ctx.settings.iterations || 20;
    const rnd = mulberry32(opts.seed);
    const locks = input.locks || {};
    const given = input.assignments || {};

    const base = emptyState(ctx);
    const lockedSlots = new Set();
    for (const slot of ctx.slots) {
      const id = given[slot.key];
      if (locks[slot.key] && id && ctx.staffById.has(id)) { assign(ctx, base, slot, id); lockedSlots.add(slot.key); }
    }
    const freeSlots = ctx.slots.filter((s) => !lockedSlots.has(s.key));

    // 候補者が少ない枠から先に埋める
    const candCount = new Map(freeSlots.map((s) => [s.key,
      ctx.staff.filter((p) => p.active && p.types && p.types[s.type] && !ctx.unavailable.get(p.id).has(s.date)).length]));

    let best = null;
    for (let it = 0; it < iterations; it++) {
      const st = cloneState(base);
      const order = freeSlots
        .map((s) => ({ s, k: candCount.get(s.key) + rnd() * 1.5 }))
        .sort((a, b) => a.k - b.k)
        .map((x) => x.s);
      for (const slot of order) {
        let pick = null, pickCostVal = Infinity;
        for (const p of ctx.staff) {
          if (!canAssign(ctx, st, p.id, slot)) continue;
          const c = pickCost(ctx, st, p.id, slot, rnd);
          if (c < pickCostVal) { pickCostVal = c; pick = p.id; }
        }
        if (pick !== null) assign(ctx, st, slot, pick);
      }
      const score = improve(ctx, st, freeSlots, opts.passes);
      if (!best || score < best.score) best = { st, score };
    }

    const assignments = {};
    for (const [k, v] of best.st.assign) assignments[k] = v;
    const unfilled = ctx.slots
      .filter((s) => !best.st.assign.has(s.key))
      .map((s) => ({ key: s.key, reason: explainUnfillable(ctx, best.st, s) }));
    return { assignments, unfilled, score: best.score };
  }

  function explainUnfillable(ctx, st, slot) {
    const tally = new Map();
    let eligible = 0;
    for (const p of ctx.staff) {
      if (!p.active || !p.types || !p.types[slot.type]) continue;
      eligible++;
      const r = hardViolations(ctx, st, p.id, slot);
      const head = r.length ? (r[0].includes('間隔') ? '勤務間隔' : r[0]) : '他の枠との兼ね合い';
      tally.set(head, (tally.get(head) || 0) + 1);
    }
    if (eligible === 0) return 'この区分の対象職員がいません';
    return '対象' + eligible + '人が全員条件外（' + [...tally].map(([k, n]) => k + ' ' + n + '人').join('・') + '）';
  }

  // ---------- 検証（手動調整後のチェック） ----------
  /** 戻り値: {issues:[{key, staffId, level:'error'|'warn', message}], counts:{staffId:{type..., total}}} */
  function validate(input) {
    const ctx = createContext(input);
    const st = emptyState(ctx);
    const given = input.assignments || {};
    for (const slot of ctx.slots) {
      const id = given[slot.key];
      if (id) assign(ctx, st, slot, id);
    }
    const issues = [];
    for (const slot of ctx.slots) {
      const id = st.assign.get(slot.key);
      if (id === undefined) { issues.push({ key: slot.key, staffId: null, level: 'warn', message: '未割当' }); continue; }
      if (!ctx.staffById.has(id)) { issues.push({ key: slot.key, staffId: id, level: 'error', message: '削除された職員が割り当てられています' }); continue; }
      for (const r of hardViolations(ctx, st, id, slot)) issues.push({ key: slot.key, staffId: id, level: 'error', message: r });
    }
    const counts = {};
    for (const [id, c] of st.cnt) counts[id] = Object.assign({}, c);
    return { issues, counts };
  }

  /** 担当可能かどうか（UIの候補表示用）: {staffId: [理由...]} */
  function candidateReasons(input, slotKey) {
    const ctx = createContext(input);
    const slot = ctx.slotByKey.get(slotKey);
    if (!slot) return {};
    const st = emptyState(ctx);
    const given = input.assignments || {};
    for (const s of ctx.slots) if (given[s.key] && s.key !== slotKey && ctx.staffById.has(given[s.key])) assign(ctx, st, s, given[s.key]);
    const out = {};
    for (const p of ctx.staff) out[p.id] = hardViolations(ctx, st, p.id, slot);
    return out;
  }

  return {
    SHIFT_TYPES, TYPE_IDS, DOW_JA, defaultSettings,
    ymd, ymKey, daysInMonth, addMonths, toDayNum, fromDayNum,
    classifyDay, buildDays, buildSlots, typesForDay,
    generate, validate, candidateReasons,
  };
});
