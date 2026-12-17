/*
 * 当直表 自動割当・検証エンジン（UIに依存しない純粋な関数群）
 *
 * 用語:
 *  slot   … 「ある日のある勤務区分」1枠。key は 'YYYY-MM-DD|type'
 *  staff  … 職員 {id, name, tags:[], types:{weekdayNight,holidayDay,holidayNight}, maxPerMonth, nightMax（夜勤の月上限）, active}
 *  rule   … 条件（js/rules.js の種類 + パラメータ + 必須/努力目標 + 重み）
 *
 * 基本条件（常に必須・削除不可）: 在籍、担当する勤務区分、不可日、職員ごとの月上限
 * それ以外の条件はすべて rules で設定する。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./holidays.js'), require('./rules.js'));
  else root.DutyScheduler = factory(root.JPHolidays, root.DutyRules);
})(typeof self !== 'undefined' ? self : this, function (H, R) {
  'use strict';

  const SHIFT_TYPES = R.SHIFT_TYPES;
  const TYPE_IDS = R.TYPE_IDS;
  const DOW_JA = R.DOW_JA;

  const W = {
    UNFILLED: 10000, // 未割当1枠あたり
    HARD_FINAL: 1000, // 完成後に判定する必須条件（下限・必要人数など）の違反1単位あたり
    HARD_PICK: 30, // 必須条件の pickCost にかける重み
    SOFT_CHECK_PICK: 2, // 努力目標の check 違反を候補選びで嫌う度合い（× 重み）
  };

  function defaultSettings() {
    return {
      enabledTypes: { weekdayNight: true, holidayDay: true, holidayNight: true },
      saturdayAsHoliday: true,
      customHolidays: [], // [{date:'YYYY-MM-DD' または 'MM-DD'(毎年), name}]
      cumulativeScope: 'fiscalYear', // 'none' | 'fiscalYear'(4月始まり) | 'calendarYear'
      iterations: 20,
      // 勤務の名前と時間（終了が開始より前なら翌日にまたがる＝夜勤）
      shiftDefs: {
        weekdayNight: { label: '平日夜勤', start: '16:30', end: '09:30' },
        holidayDay: { label: '休日日勤', start: '08:30', end: '17:15' },
        holidayNight: { label: '休日夜勤', start: '16:30', end: '09:30' },
      },
      regularDay: { label: '日勤', start: '08:30', end: '17:15' }, // 平日の通常勤務（表示用）
      nightStartDayWork: false, // 夜勤入りの日に日中の日勤もするか（表示用）
      compOffMode: 'wish', // 代休の日の決め方: 'wish'＝職員の希望日（代）だけ / 'auto'＝希望日を優先し、残りは自動
      // 以下は旧版の設定。defaultRules() で条件に変換するためだけに残している
      restDays: 1,
      allowSameDayDayNight: false,
    };
  }

  /** 夜勤・休日日勤の回数の初期条件: 月の回数を均等にし、夜勤は週1回・休日日勤は月1回まで */
  function shiftCountRules() {
    return [
      R.createRule('balance', { label: '夜勤の回数の均等化', weight: 10, params: { mode: 'sum', scope: 'month', types: ['weekdayNight', 'holidayNight'] } }),
      R.createRule('balance', { label: '休日日勤の回数の均等化', weight: 10, params: { mode: 'sum', scope: 'month', types: ['holidayDay'] } }),
      R.createRule('balance', { label: '休日夜勤の回数の均等化', weight: 4, params: { mode: 'sum', scope: 'month', types: ['holidayNight'] } }),
      R.createRule('windowMax', { label: '夜勤は週1回まで', params: { max: 1, period: 'week', weekStart: '1', types: ['weekdayNight', 'holidayNight'] } }),
      R.createRule('windowMax', { label: '休日日勤は月1回まで', params: { max: 1, period: 'month', types: ['holidayDay'] } }),
    ];
  }

  /** 初期状態の条件セット（旧版の設定からの移行にも使う） */
  /** 年末年始の休日（毎年）: 12/29〜12/31、1/2・1/3（1/1 は祝日） */
  const NEW_YEAR_OFF = ['12-29', '12-30', '12-31', '01-02', '01-03'].map((date) => ({ date, name: '年末年始' }));
  /** 施設の休日に、年末年始のうち入っていない日を足す */
  function withNewYear(list) {
    const have = new Set((list || []).map((h) => h.date));
    return (list || []).concat(NEW_YEAR_OFF.filter((h) => !have.has(h.date)).map((h) => Object.assign({}, h)));
  }
  function defaultRules(settings) {
    const s = Object.assign(defaultSettings(), settings || {});
    return [
      R.createRule('clinicCalendar', { params: {
        weeklyOff: s.saturdayAsHoliday === false ? ['0'] : ['0', '6'], national: true,
        offDates: withNewYear((s.customHolidays || []).map((h) => ({ date: h.date, name: h.name || '施設休日' }))),
      } }),
      R.createRule('sameDay', { params: { allowDayNight: !!s.allowSameDayDayNight } }),
      R.createRule('restInterval', { params: { days: Math.max(1, Number(s.restDays) || 1) }, enabled: Number(s.restDays) !== 0 }),
      ...shiftCountRules(),
      R.createRule('spread', { weight: 1.5 }),
      R.createRule('wishes', { weight: 50 }),
      R.createRule('consecutiveWork', { params: { maxDays: 6, autoCompOff: true, countPostNight: true } }),
      R.createRule('holidayCompOff', { params: { countStart: true, countAke: true, deadline: 'monthAny', after: 30, before: 6 } }),
    ];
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
  function namedDate(list, dateStr) {
    for (const h of list || []) if (h.date === dateStr || (h.date.length === 5 && dateStr.slice(5) === h.date)) return h.name || '施設休日';
    return '';
  }
  function classifyDay(dateStr, settings) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    const cal = settings.calendar;
    if (!cal) {
      // 「休日・診療日」の条件がないとき（旧版のデータ）は、基本設定の値を使う
      const national = H.getHolidayName(dateStr);
      const custom = customHolidayName(dateStr, settings);
      const isHoliday = dow === 0 || !!national || !!custom || (dow === 6 && !!settings.saturdayAsHoliday);
      return { date: dateStr, dow, dowLabel: DOW_JA[dow], national, custom, isHoliday };
    }
    const nationalName = H.getHolidayName(dateStr);
    const national = cal.national ? nationalName : '';
    const custom = namedDate(cal.offDates, dateStr);
    const nth = Math.floor((d - 1) / 7) + 1;
    const workday = namedDate(cal.workDates, dateStr);
    const off = cal.weeklyOff.has(dow) || cal.nth.some((x) => x.dow === dow && x.weeks.has(nth)) || !!national || !!custom;
    const isHoliday = off && !workday;
    return { date: dateStr, dow, dowLabel: DOW_JA[dow], national: isHoliday ? national : '', custom: isHoliday ? custom : '', isHoliday, clinicDay: workday || '' };
  }

  /**
   * 「休日・診療日」の条件（target: 'calendar'）を settings.calendar にまとめた設定を返す。
   * 条件が1つもなければ calendar は付けず、基本設定（旧版）の値で判定する。
   */
  function effectiveSettings(settings, rules) {
    const s = Object.assign({}, settings || {});
    const list = (rules || []).filter((r) => r && r.enabled !== false && r.type === 'clinicCalendar');
    if (!list.length) { delete s.calendar; return s; }
    const cal = { weeklyOff: new Set(), nth: [], national: false, offDates: [], workDates: [] };
    for (const r of list) {
      const p = R.fillParams(R.get('clinicCalendar'), r.params);
      for (const d of p.weeklyOff || []) cal.weeklyOff.add(Number(d));
      if ((p.nthWeeks || []).length) cal.nth.push({ dow: Number(p.nthDow), weeks: new Set(p.nthWeeks.map(Number)) });
      if (p.national) cal.national = true;
      cal.offDates.push(...(p.offDates || []));
      cal.workDates.push(...(p.workDates || []));
    }
    s.calendar = cal;
    return s;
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

  // ---------- コンテキスト ----------
  /*
   * input = {
   *   year, month, staff, settings, rules, departments: [{id, name}]（部署マスタ。職員の dept はこの id）, empTypes: [{id, name}]（雇用区分マスタ。職員の empType）,
   *   unavailable: {staffId: ['YYYY-MM-DD', ...]}, wishes: {staffId: [...]}  … ○＝日勤希望（休日はその日の休日日勤に入りたい。夜勤の入り・明け・代休にしない）,
   *   wishNight: {staffId: [...]}  … 夜勤希望（その日に夜勤＝日をまたぐ勤務に入りたい）,
   *   wishDay: {staffId: [...]}  … 旧形式の日勤希望。wishes に合わせて扱う
   *   assignments: {slotKey: staffId}, locks: {slotKey: true},
   *   leave: {staffId: ['YYYY-MM-DD', ...]}  … 「休」（年休など出勤しない日）。前月・翌月分を含めてよい
   *   leaveAM / leavePM: {staffId: ['YYYY-MM-DD', ...]} … 午前休・午後休（年休0.5日）。その日に始まる勤務と、明けがその日の夜勤に入れず、日勤人数に数えない
   *   trip: {staffId: ['YYYY-MM-DD', ...]}   … 出張。夜勤・休日日勤に入れず（前日の夜勤も）、職場の日勤人数に数えない。休日でも代休は発生しない。前月・翌月分を含めてよい
   *   compOff: {staffId: [{date, auto}]}     … 代休。auto=true は自動で入れたもの（再計算で入れ直す）。前月・翌月分は固定扱い
   *   external: [{date, type, staffId}]  … 前月・翌月の確定済み勤務
   *   priorCounts: {staffId: {weekdayNight, holidayDay, holidayNight}} … 累計
   * }
   */
  /** 施設で作ったマスタの項目名（k = 'マスタid:項目id'） */
  function masterItemName(masters, k) {
    const x = String(k).indexOf(':');
    const m = (masters || []).find((d) => d.id === String(k).slice(0, x));
    const it = m && (m.items || []).find((d) => d.id === String(k).slice(x + 1));
    return it ? it.name : '（削除済みの項目）';
  }
  function compileRules(rules) {
    const out = [];
    for (const r of rules || []) {
      if (!r || r.enabled === false) continue;
      const def = R.get(r.type);
      if (!def) continue; // 未知の種類は無視（新しい版で作ったデータ等）
      out.push({
        id: r.id, def, params: R.fillParams(def, r.params),
        level: def.levels.includes(r.level) ? r.level : def.defaultLevel,
        weight: Number(r.weight ?? def.defaultWeight) || 0,
        name: R.ruleName(r), target: def.target,
      });
    }
    return out;
  }

  function toMin(hhmm) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  }
  /** 勤務区分ごとの時間 {start, end}（分。日付の0時から。翌日にまたがるなら end > 1440） */
  function shiftTimes(settings) {
    const defs = Object.assign({}, defaultSettings().shiftDefs, settings.shiftDefs || {});
    const out = {};
    for (const t of TYPE_IDS) {
      const d = Object.assign({}, defaultSettings().shiftDefs[t], defs[t] || {});
      let s = toMin(d.start), e = toMin(d.end);
      if (s === null || e === null) { s = toMin(defaultSettings().shiftDefs[t].start); e = toMin(defaultSettings().shiftDefs[t].end); }
      if (e <= s) e += 1440;
      out[t] = { start: s, end: e, overnight: e > 1440 };
    }
    return out;
  }

  function createContext(input) {
    const settings = effectiveSettings(Object.assign(defaultSettings(), input.settings || {}), input.rules || defaultRules(input.settings));
    settings.enabledTypes = Object.assign(defaultSettings().enabledTypes, settings.enabledTypes || {});
    const times = shiftTimes(settings);
    const days = buildDays(input.year, input.month, settings);
    const slots = buildSlots(input.year, input.month, settings);
    const slotByKey = new Map(slots.map((s) => [s.key, s]));
    const slotsByDate = new Map();
    for (const s of slots) { if (!slotsByDate.has(s.date)) slotsByDate.set(s.date, []); slotsByDate.get(s.date).push(s); }
    // 雇用区分マスタで「入れない」にした勤務は、その区分の職員には割り当てない（職員ごとの設定より優先）
    // マスタの項目（施設で作ったもの）でも同じ。項目に「入れない」勤務があれば、その項目を持つ職員は入れない
    const empById = new Map((input.empTypes || []).map((d) => [d.id, d]));
    const staff = (input.staff || []).map((p) => {
      const q = Object.assign({ tags: [] }, p);
      const blocks = [];
      const et = p.empType && empById.get(p.empType);
      if (et && et.types) blocks.push(et.types);
      for (const m of input.masters || []) {
        const mine = (p.attrs && p.attrs[m.id]) || [];
        for (const it of m.items || []) if (it.types && mine.includes(it.id)) blocks.push(it.types);
      }
      if (blocks.length && p.types) q.types = Object.fromEntries(Object.entries(p.types).map(([t, ok]) => [t, !!ok && blocks.every((b) => b[t] !== false)]));
      return q;
    });
    const staffById = new Map(staff.map((p) => [p.id, p]));
    const toSet = (obj, id) => new Set((obj && obj[id]) || []);
    const unavailable = new Map(staff.map((p) => [p.id, toSet(input.unavailable, p.id)]));
    const wishes = new Map(staff.map((p) => [p.id, new Set([...toSet(input.wishes, p.id), ...toSet(input.wishDay, p.id)])]));
    const wishNight = new Map(staff.map((p) => [p.id, toSet(input.wishNight, p.id)]));
    const prior = new Map(staff.map((p) => {
      const c = (input.priorCounts && input.priorCounts[p.id]) || {};
      const row = {};
      for (const t of TYPE_IDS) row[t] = c[t] || 0;
      return [p.id, row];
    }));
    const external = (input.external || [])
      .filter((e) => staffById.has(e.staffId))
      .map((e) => ({ key: 'ext:' + e.date + '|' + e.type, date: e.date, dayNum: toDayNum(e.date), type: e.type, staffId: e.staffId, day: classifyDay(e.date, settings), external: true }));
    const activeTypes = TYPE_IDS.filter((t) => settings.enabledTypes[t] && slots.some((s) => s.type === t));
    const allRules = compileRules(input.rules || defaultRules(settings));
    const rules = allRules.filter((r) => r.target === 'duty');
    // 代休の条件 = 代休専用の種類 ＋ 当直側の種類でも代休の判定を持つもの（日勤の必要人数など）
    const compOffRules = allRules.filter((r) => r.target === 'compOff' || r.def.checkCompOff || r.def.costCompOff);

    // 勤務カレンダー: 今月の前後14日を含めて、職員ごとの「通常の出勤日」を持つ
    const first = toDayNum(days[0].date), last = toDayNum(days[days.length - 1].date);
    const rangeStart = first - 14, rangeLen = (last - first + 1) + 28;
    const rangeDays = [];
    for (let i = 0; i < rangeLen; i++) rangeDays.push(classifyDay(fromDayNum(rangeStart + i), settings));
    const leave = new Map(staff.map((p) => [p.id, new Set(((input.leave || {})[p.id]) || [])]));
    const trip = new Map(staff.map((p) => [p.id, new Set(((input.trip || {})[p.id]) || [])]));
    // 半休: {日付: 'leaveAM'|'leavePM'}
    const half = new Map(staff.map((p) => { const m = new Map(); for (const k of ['leaveAM', 'leavePM']) for (const d of ((input[k] || {})[p.id]) || []) m.set(d, k); return [p.id, m]; }));
    const regular = new Map(staff.map((p) => {
      const dows = Array.isArray(p.workDows) ? p.workDows : [1, 2, 3, 4, 5];
      const arr = new Uint8Array(rangeLen);
      for (let i = 0; i < rangeLen; i++) {
        const d = rangeDays[i];
        arr[i] = !d.isHoliday && dows.includes(d.dow) && !leave.get(p.id).has(d.date) && !trip.get(p.id).has(d.date) && !half.get(p.id).has(d.date) ? 1 : 0;
      }
      return [p.id, arr];
    }));
    const compOffAll = new Map(), compOffFixed = new Map();
    for (const p of staff) {
      const all = new Set(), fixed = new Set();
      for (const e of ((input.compOff || {})[p.id]) || []) {
        const dn = toDayNum(e.date);
        all.add(dn);
        if (!e.auto || dn < first || dn > last) fixed.add(dn);
      }
      compOffAll.set(p.id, all); compOffFixed.set(p.id, fixed);
    }
    return {
      input, settings, days, slots, slotByKey, slotsByDate, staff, staffById, unavailable, wishes, wishNight, prior, external, activeTypes,
      first, last, rangeStart, rangeLen, rangeDays, leave, trip, half, regular, compOffAll, compOffFixed, times,
      rules, compOffRules, hardChecks: rules.filter((r) => r.level === 'hard' && r.def.check), softChecks: rules.filter((r) => r.level === 'soft' && r.def.check),
    };
  }

  // ---------- 状態 ----------
  /** includeAutoCompOff: true なら自動で入れた代休も含める（検証用）。false なら固定分のみ（自動作成用） */
  function emptyState(ctx, includeAutoCompOff) {
    const st = { assign: new Map(), byStaff: new Map(), cnt: new Map(), compOff: new Map() };
    for (const p of ctx.staff) st.compOff.set(p.id, new Set((includeAutoCompOff ? ctx.compOffAll : ctx.compOffFixed).get(p.id)));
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
    list.push({ key: slot.key, date: slot.date, dayNum: slot.dayNum, type: slot.type, day: slot.day });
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
    const n = { assign: new Map(st.assign), byStaff: new Map(), cnt: new Map(), compOff: new Map() };
    for (const [id, set] of st.compOff) n.compOff.set(id, new Set(set));
    for (const [id, list] of st.byStaff) n.byStaff.set(id, list.slice());
    for (const [id, c] of st.cnt) n.cnt.set(id, Object.assign({}, c));
    return n;
  }

  /*
   * 条件が「いまの割当状況」を読むための窓口。
   * ignore に入れた枠は、無いものとして扱う（自分自身の枠を除いて判定するため）。
   */
  /** 代休が1日ずつ必要な勤務を、compOffCredits を持つすべての条件から集める */
  function creditsOf(ctx, v, id) {
    const out = [];
    for (const r of ctx.rules) {
      if (!r.def.compOffCredits) continue;
      for (const c of r.def.compOffCredits(v, id, r.params)) { c.params = r.params; c.ruleId = r.id; c.ruleName = r.name; out.push(c); }
    }
    return out;
  }

  function makeView(ctx, st, ignore) {
    const has = ignore && ignore.size > 0;
    return {
      ctx, st,
      days: ctx.days, slots: ctx.slots, staffList: ctx.staff, activeTypes: ctx.activeTypes,
      staff: (id) => ctx.staffById.get(id),
      staffName: (id) => { const p = ctx.staffById.get(id); return p ? p.name : '（削除済み）'; },
      empTypeName: (id) => { const d = (ctx.input.empTypes || []).find((x) => x.id === id); return d ? d.name : '（削除済みの区分）'; },
      deptName: (id) => { const d = (ctx.input.departments || []).find((x) => x.id === id); return d ? d.name : '（削除済みの部署）'; },
      masterItemName: (k) => masterItemName(ctx.input.masters, k),
      /** その職員の勤務一覧（前月・翌月の確定分を含む）[{key,date,dayNum,type,day,external?}] */
      list: (id) => { const l = st.byStaff.get(id) || []; return has ? l.filter((a) => !ignore.has(a.key)) : l; },
      /** その職員の今月の勤務一覧 */
      monthList: (id) => (st.byStaff.get(id) || []).filter((a) => !a.external && !(has && ignore.has(a.key))),
      count: (id) => st.cnt.get(id) || {},
      prior: (id) => ctx.prior.get(id) || {},
      /** ○（日勤希望）の日 */
      wishes: (id) => ctx.wishes.get(id) || new Set(),
      /** 夜勤希望の日 */
      wishNight: (id) => ctx.wishNight.get(id) || new Set(),
      /** 旧名。○ と同じ */
      wishDay: (id) => ctx.wishes.get(id) || new Set(),
      /** 代休の日の決め方（'wish' = 職員の希望日だけ） */
      compOffMode: ctx.settings.compOffMode === 'wish' ? 'wish' : 'auto',
      assignedTo: (key) => (has && ignore.has(key) ? undefined : st.assign.get(key)),
      slotsOnDate: (date) => ctx.slotsByDate.get(date) || [],
      // --- 勤務カレンダー・代休 ---
      dayNum: toDayNum,
      dateOf: fromDayNum,
      dayInfo: (date) => { const i = toDayNum(date) - ctx.rangeStart; return ctx.rangeDays[i] || classifyDay(date, ctx.settings); },
      dayInfoByNum: (dn) => ctx.rangeDays[dn - ctx.rangeStart] || classifyDay(fromDayNum(dn), ctx.settings),
      inMonth: (run) => run.end >= ctx.first && run.start <= ctx.last,
      monthFirst: ctx.first, monthLast: ctx.last, rangeStart: ctx.rangeStart,
      isOvernight: (type) => !!(ctx.times[type] && ctx.times[type].overnight),
      /**
       * その日（dayNum）の日中に勤務しているか（日勤の人数の判定用）。
       * 平日の通常勤務（休・代休・夜勤入り・夜勤明けを除く）または、日をまたがない勤務（休日日勤）がある日。
       */
      onDayShift: (id, dn) => {
        const i = dn - ctx.rangeStart;
        const base = ctx.regular.get(id);
        if (!base || i < 0 || i >= ctx.rangeLen) return false;
        let nightIn = false, ake = false, dayDuty = false;
        for (const a of st.byStaff.get(id) || []) {
          if (has && ignore.has(a.key)) continue;
          const t = ctx.times[a.type];
          if (a.dayNum === dn) { if (t.overnight) nightIn = true; else dayDuty = true; }
          else if (a.dayNum === dn - 1 && t.overnight) ake = true;
        }
        if (dayDuty) return true;
        if (!base[i] || ake || (nightIn && !ctx.settings.nightStartDayWork)) return false;
        return !(st.compOff.get(id) || new Set()).has(dn);
      },
      /** 連続勤務の区間 [{start,end,len}]（dayNum）。p.countTypes / p.countPostNight に従う。extraSlot を足して判定もできる */
      workRuns: (id, p, extraSlot) => {
        const base = ctx.regular.get(id);
        if (!base) return [];
        const off = st.compOff.get(id) || new Set();
        const n = ctx.rangeLen, rs = ctx.rangeStart;
        const w = new Uint8Array(n);
        for (let i = 0; i < n; i++) w[i] = base[i] && !off.has(rs + i) ? 1 : 0;
        const mark = (a) => {
          if (!R.matchType(p.countTypes, a.type)) return;
          const i = a.dayNum - rs;
          if (i >= 0 && i < n) w[i] = 1;
          if (p.countPostNight && ctx.times[a.type].overnight && i + 1 >= 0 && i + 1 < n) w[i + 1] = 1;
        };
        const l = st.byStaff.get(id) || [];
        for (const a of l) if (!(has && ignore.has(a.key))) mark(a);
        if (extraSlot) mark(extraSlot);
        const runs = [];
        let s0 = -1;
        for (let i = 0; i <= n; i++) {
          if (i < n && w[i]) { if (s0 < 0) s0 = i; }
          else if (s0 >= 0) { runs.push({ start: rs + s0, end: rs + i - 1, len: i - s0 }); s0 = -1; }
        }
        return runs;
      },
      /** その職員がその日（dayNum）に出勤しない日か（休日・休・代休で、夜勤・休日日勤もない） */
      isOffDay: (id, dn) => {
        const i = dn - ctx.rangeStart;
        const base = ctx.regular.get(id);
        if (!base || i < 0 || i >= ctx.rangeLen) return false;
        const working = (base[i] && !(st.compOff.get(id) || new Set()).has(dn)) || (st.byStaff.get(id) || []).some((a) => a.dayNum === dn);
        return !working;
      },
      /** 休日勤務の代休など、まだ代休が入っていない分（すべての条件の分を合わせて突き合わせる）[{day, from, to, label, params, ruleId, ruleName}] */
      unmetCompOffCredits: (id) => R.unmetCompOffCredits(creditsOf(ctx, makeView(ctx, st, ignore), id), [...(st.compOff.get(id) || [])]),
      compOffOn: (date) => { const dn = toDayNum(date); return ctx.staff.filter((p) => (st.compOff.get(p.id) || new Set()).has(dn)).map((p) => p.id); },
      leaveOn: (date) => ctx.staff.filter((p) => ctx.leave.get(p.id).has(date)).map((p) => p.id),
      compOffsOf: (id) => [...(st.compOff.get(id) || [])].sort((a, b) => a - b),
      /** 休日（土日祝・施設休日）の夜勤・休日日勤の日（dayNum）。前月・翌月の確定分を含む */
      holidayWork: (id) => (st.byStaff.get(id) || []).filter((a) => a.day && a.day.isHoliday).map((a) => a.dayNum),
    };
  }

  // ---------- 判定 ----------
  function coreViolations(ctx, st, staffId, slot, ignore) {
    const p = ctx.staffById.get(staffId);
    if (!p) return [{ ruleId: null, ruleName: '基本', message: '職員データがありません' }];
    const out = [];
    const add = (message) => out.push({ ruleId: null, ruleName: '基本', message });
    if (!p.active) add('休止中の職員');
    if (!p.types || !p.types[slot.type]) add('この勤務区分の対象外');
    if (ctx.unavailable.get(staffId).has(slot.date)) add('不可日');
    if (ctx.leave.get(staffId).has(slot.date)) add('年休');
    else if (ctx.times[slot.type] && ctx.times[slot.type].overnight && ctx.leave.get(staffId).has(fromDayNum(slot.dayNum + 1))) add('翌日が年休（明けの日）');
    if (ctx.half.get(staffId).has(slot.date)) add(ctx.half.get(staffId).get(slot.date) === 'leaveAM' ? '午前休' : '午後休');
    else if (ctx.times[slot.type] && ctx.times[slot.type].overnight && ctx.half.get(staffId).has(fromDayNum(slot.dayNum + 1))) add('翌日が半休（明けの日）');
    if (ctx.trip.get(staffId).has(slot.date)) add('出張');
    else if (ctx.times[slot.type] && ctx.times[slot.type].overnight && ctx.trip.get(staffId).has(fromDayNum(slot.dayNum + 1))) add('翌日が出張（明けの日）');
    if ((st.compOff.get(staffId) || new Set()).has(slot.dayNum)) add('代休日');
    // 出勤曜日（職員設定）: 勤務の始まる日が出勤日でなければ入れない。祝日・施設の休日は「祝」(7) で判定
    if (Array.isArray(p.workDows)) {
      const d = ctx.rangeDays[slot.dayNum - ctx.rangeStart];
      if (d) {
        const key = d.isHoliday && (d.national || d.custom) ? 7 : d.dow;
        if (!p.workDows.map(Number).includes(key)) add('出勤日以外（' + (key === 7 ? '祝日' : DOW_JA[d.dow] + '曜') + '）');
      }
    }
    // 勤務時間の重なり（夜勤明けの朝と休日日勤、休日日勤と同じ日の夜勤 など。1人では物理的に入れない）
    const t = ctx.times[slot.type];
    const s0 = slot.dayNum * 1440 + t.start, e0 = slot.dayNum * 1440 + t.end;
    for (const a of st.byStaff.get(staffId) || []) {
      if (ignore.has(a.key)) continue;
      const ta = ctx.times[a.type];
      if (!ta) continue;
      const s1 = a.dayNum * 1440 + ta.start, e1 = a.dayNum * 1440 + ta.end;
      if (s0 < e1 && s1 < e0) {
        add(Number(a.date.slice(5, 7)) + '/' + Number(a.date.slice(8)) + 'の' + R.TYPE_LABEL[a.type] + (a.dayNum < slot.dayNum ? '（明け）' : '') + 'と勤務時間が重なる');
        break;
      }
    }
    if (p.maxPerMonth !== null && p.maxPerMonth !== undefined && p.maxPerMonth !== '') {
      let total = 0;
      for (const a of st.byStaff.get(staffId)) if (!a.external && !ignore.has(a.key)) total++;
      if (total + 1 > Number(p.maxPerMonth)) add('月の上限回数（' + p.maxPerMonth + '回）超過');
    }
    // 夜勤（日をまたぐ勤務）の月の上限（職員ごと。例: 夜勤は月1回のみ）
    if (t.overnight && p.nightMax !== null && p.nightMax !== undefined && p.nightMax !== '') {
      let n = 0;
      for (const a of st.byStaff.get(staffId)) if (!a.external && !ignore.has(a.key) && ctx.times[a.type] && ctx.times[a.type].overnight) n++;
      if (n + 1 > Number(p.nightMax)) add(Number(p.nightMax) === 0 ? '夜勤免除' : '月の夜勤の上限（' + p.nightMax + '回）超過');
    }
    return out;
  }

  function ruleViolations(ctx, st, staffId, slot, ignore, rules) {
    if (!ctx.staffById.has(staffId)) return [];
    const v = makeView(ctx, st, ignore);
    const out = [];
    for (const r of rules) {
      for (const message of r.def.check(v, staffId, slot, r.params) || []) out.push({ ruleId: r.id, ruleName: r.name, message });
    }
    return out;
  }

  function ignoreSet(slot, ignoreKeys) {
    const s = new Set(ignoreKeys || []);
    s.add(slot.key);
    return s;
  }

  /** 必須条件の違反 [{ruleId, ruleName, message}]（空なら割当可能） */
  function hardViolations(ctx, st, staffId, slot, ignoreKeys) {
    const ignore = ignoreSet(slot, ignoreKeys);
    const core = coreViolations(ctx, st, staffId, slot, ignore);
    return core.concat(ruleViolations(ctx, st, staffId, slot, ignore, ctx.hardChecks));
  }
  function softViolations(ctx, st, staffId, slot, ignoreKeys) {
    return ruleViolations(ctx, st, staffId, slot, ignoreSet(slot, ignoreKeys), ctx.softChecks);
  }
  function canAssign(ctx, st, staffId, slot) {
    const ignore = ignoreSet(slot);
    if (coreViolations(ctx, st, staffId, slot, ignore).length) return false;
    const v = makeView(ctx, st, ignore);
    for (const r of ctx.hardChecks) if ((r.def.check(v, staffId, slot, r.params) || []).length) return false;
    return true;
  }

  // ---------- スコア（小さいほど良い） ----------
  function objective(ctx, st) {
    let score = 0;
    for (const slot of ctx.slots) if (!st.assign.has(slot.key)) score += W.UNFILLED;
    const vAll = makeView(ctx, st, null);
    for (const r of ctx.rules) {
      if (r.def.penalty) {
        score += (r.level === 'hard' && !r.def.penaltyAlwaysWeighted ? W.HARD_FINAL : r.weight) * r.def.penalty(vAll, r.params);
      } else if (r.level === 'soft' && r.def.check) {
        let n = 0;
        for (const [key, id] of st.assign) {
          const slot = ctx.slotByKey.get(key);
          if (!slot || !ctx.staffById.has(id)) continue;
          if ((r.def.check(makeView(ctx, st, new Set([key])), id, slot, r.params) || []).length) n++;
        }
        score += r.weight * n;
      }
    }
    return score;
  }

  function pickCost(ctx, st, staffId, slot, rnd) {
    const v = makeView(ctx, st, null);
    let cost = 0;
    for (const r of ctx.rules) {
      const w = r.level === 'hard' && !r.def.penaltyAlwaysWeighted ? W.HARD_PICK : r.weight;
      if (r.def.pickCost) cost += w * r.def.pickCost(v, staffId, slot, r.params);
      else if (r.level === 'soft' && r.def.check && (r.def.check(v, staffId, slot, r.params) || []).length) cost += r.weight * W.SOFT_CHECK_PICK;
    }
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

  // ---------- 局所探索（付け替え・入れ替えで改善） ----------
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

  // ---------- 代休 ----------
  function compOffViolations(ctx, st, staffId, dn, rules) {
    const date = fromDayNum(dn);
    const had = st.compOff.get(staffId).has(dn);
    st.compOff.get(staffId).delete(dn); // 自分自身を除いて判定
    const v = makeView(ctx, st, null);
    const out = [];
    for (const r of rules) {
      if (!r.def.checkCompOff) continue;
      for (const message of r.def.checkCompOff(v, staffId, date, r.params) || []) out.push({ ruleId: r.id, ruleName: r.name, message });
    }
    if (had) st.compOff.get(staffId).add(dn);
    return out;
  }

  /** 代休を入れられる日か（基本条件）: 今月内・通常の出勤日・その日に勤務がない・夜勤明けでない・まだ代休でない */
  function compOffBasicOk(ctx, st, staffId, dn) {
    if (dn < ctx.first || dn > ctx.last) return false;
    if (!ctx.regular.get(staffId)[dn - ctx.rangeStart]) return false;
    if (st.compOff.get(staffId).has(dn)) return false;
    return !(st.byStaff.get(staffId) || []).some((a) => a.dayNum === dn || (a.dayNum === dn - 1 && ctx.times[a.type].overnight));
  }

  /**
   * 代休を入れていく。先に「休日勤務の代休」など1日ずつ発生する分（compOffCredits）を入れ、
   * 次に連続勤務の条件（compOffDemand を持つ条件）が求める区間に入れる。
   * 代休日は「代休の条件」（target: 'compOff'）の必須を満たす日から、努力目標のスコアが良い日を選ぶ。
   * 戻り値: notes [{staffId, ruleId, ruleName, message}]（入れられなかった区間）
   */
  function placeCompOffs(ctx, st) {
    const notes = [];
    if (ctx.settings.compOffMode === 'wish') return notes; // 希望制: 代休の日は職員の希望（手で入れた代休）だけ
    const demandRules = ctx.rules.filter((r) => r.def.compOffDemand);
    const creditRules = ctx.rules.filter((r) => r.def.compOffCredits);
    const hard = ctx.compOffRules.filter((r) => r.level === 'hard');
    const soft = ctx.compOffRules.filter((r) => r.level === 'soft');
    const softCost = (v, id, dn) => {
      let cost = 0;
      for (const sr of soft) {
        if (sr.def.costCompOff) cost += sr.weight * sr.def.costCompOff(v, id, fromDayNum(dn), sr.params);
        else if ((sr.def.checkCompOff(v, id, fromDayNum(dn), sr.params) || []).length) cost += sr.weight * 2;
      }
      return cost;
    };
    const runExcess = (v, id) => {
      let n = 0;
      for (const r of demandRules) for (const x of r.def.compOffDemand(v, id, r.params)) n += x.len - x.max;
      return n;
    };

    // 1) 休日勤務などで「1日ずつ」発生する代休（すべての条件の分を合わせて、期限の早いものから）
    if (creditRules.length) {
      for (const p of ctx.staff) {
        if (!p.active) continue;
        const skipped = new Map(); // 「条件:日」ごとに、置けなかった件数
        for (let guard = 0; guard < 80; guard++) {
          const unmet = R.unmetCompOffCredits(creditsOf(ctx, makeView(ctx, st, null), p.id), [...st.compOff.get(p.id)]);
          const seen = new Map();
          const todo = unmet.filter((c) => {
            const k = c.ruleId + ':' + c.day, n = seen.get(k) || 0;
            seen.set(k, n + 1);
            return n >= (skipped.get(k) || 0) && c.to >= ctx.first && c.day <= ctx.last;
          }).sort((x, y) => x.to - y.to || x.day - y.day);
          if (!todo.length) break;
          const c = todo[0];
          let best = null;
          for (let dn = Math.max(c.from, ctx.first); dn <= Math.min(c.to, ctx.last); dn++) {
            if (!compOffBasicOk(ctx, st, p.id, dn)) continue;
            if (compOffViolations(ctx, st, p.id, dn, hard).length) continue;
            st.compOff.get(p.id).add(dn);
            const v = makeView(ctx, st, null);
            // 努力目標 → 連続勤務の解消 → 同じ日に代休が重ならない → 勤務に近い日 の順に良い日を選ぶ
            const key = softCost(v, p.id, dn) * 10 + runExcess(v, p.id) * 50 + v.compOffOn(fromDayNum(dn)).length * 3 + Math.abs(dn - c.day) * 0.05;
            st.compOff.get(p.id).delete(dn);
            if (!best || key < best.key) best = { dn, key };
          }
          if (!best) {
            skipped.set(c.ruleId + ':' + c.day, (skipped.get(c.ruleId + ':' + c.day) || 0) + 1);
            const cross = c.to > ctx.last;
            notes.push({
              staffId: p.id, ruleId: c.ruleId, ruleName: c.ruleName, crossMonth: cross || c.day < ctx.first,
              message: p.name + 'さん ' + c.label + 'の代休: ' + (cross ? '今月内に置ける日がないため、翌月の当直表を作るときに翌月の日へ入ります' : '期限（' + Number(fromDayNum(c.to).slice(5, 7)) + '/' + Number(fromDayNum(c.to).slice(8)) + '）までに、代休の条件を満たす日がありません'),
            });
            continue;
          }
          st.compOff.get(p.id).add(best.dn);
        }
      }
    }

    // 2) 連続勤務の上限を超える区間を解消する。
    //    休日勤務などの代休の条件があるときは、まず入れた代休を区間の中へ動かす（代休の日数は増やさない）。
    //    それでも解消できないとき、代休を追加するのは条件で「代休を追加する」をオンにしたときだけ
    for (const r of demandRules) {
      const allowExtra = !creditRules.length || !!r.params.extraCompOff;
      for (const p of ctx.staff) {
        if (!p.active) continue;
        const skipped = new Set();
        const set = st.compOff.get(p.id), fixed = ctx.compOffFixed.get(p.id);
        const excessOf = (list) => list.reduce((a, x) => a + (x.len - x.max), 0);
        const unmetN = () => R.unmetCompOffCredits(creditsOf(ctx, makeView(ctx, st, null), p.id), [...set]).length;
        for (let guard = 0; guard < 40; guard++) {
          const runs = r.def.compOffDemand(makeView(ctx, st, null), p.id, r.params).filter((x) => !skipped.has(x.start + ':' + x.end));
          if (!runs.length) break;
          const run = runs[0];
          if (creditRules.length) {
            const baseUnmet = unmetN();
            const baseEx = excessOf(r.def.compOffDemand(makeView(ctx, st, null), p.id, r.params));
            let mv = null;
            for (const c of [...set]) {
              if (fixed.has(c) || c < ctx.first || c > ctx.last || (c >= run.start && c <= run.end)) continue;
              for (let dn = Math.max(run.start, ctx.first); dn <= Math.min(run.end, ctx.last); dn++) {
                if (!compOffBasicOk(ctx, st, p.id, dn)) continue;
                set.delete(c); set.add(dn);
                const ok = !compOffViolations(ctx, st, p.id, dn, hard).length && unmetN() <= baseUnmet;
                let key = null;
                if (ok) {
                  const v = makeView(ctx, st, null);
                  const after = r.def.compOffDemand(v, p.id, r.params);
                  const ex = excessOf(after);
                  if (ex < baseEx) key = after.length * 1000 + ex * 50 + softCost(v, p.id, dn) + v.compOffOn(fromDayNum(dn)).length * 0.5;
                }
                set.delete(dn); set.add(c);
                if (key !== null && (!mv || key < mv.key)) mv = { from: c, to: dn, key };
              }
            }
            if (mv) { set.delete(mv.from); set.add(mv.to); continue; }
          }
          if (!allowExtra) { skipped.add(run.start + ':' + run.end); continue; } // 区間はチェック結果に出る
          let best = null;
          for (let dn = Math.max(run.start, ctx.first); dn <= Math.min(run.end, ctx.last); dn++) {
            if (!compOffBasicOk(ctx, st, p.id, dn)) continue;
            if (compOffViolations(ctx, st, p.id, dn, hard).length) continue;
            st.compOff.get(p.id).add(dn);
            const v = makeView(ctx, st, null);
            const after = r.def.compOffDemand(v, p.id, r.params);
            const cost = softCost(v, p.id, dn);
            st.compOff.get(p.id).delete(dn);
            const excess = after.reduce((a, x) => a + (x.len - x.max), 0);
            const key = after.length * 1000 + excess * 50 + cost + v.compOffOn(fromDayNum(dn)).length * 0.5;
            if (!best || key < best.key) best = { dn, key };
          }
          if (!best) {
            skipped.add(run.start + ':' + run.end);
            const inMonthOnlyOutside = run.end < ctx.first || run.start > ctx.last;
            notes.push({
              staffId: p.id, ruleId: r.id, ruleName: r.name, crossMonth: inMonthOnlyOutside || run.end > ctx.last,
              message: p.name + 'さん ' + Number(fromDayNum(run.start).slice(5, 7)) + '/' + Number(fromDayNum(run.start).slice(8)) + '〜' +
                Number(fromDayNum(run.end).slice(5, 7)) + '/' + Number(fromDayNum(run.end).slice(8)) + '（' + run.len + '日連続）: ' +
                (inMonthOnlyOutside ? '今月の外の区間です' : run.end > ctx.last ? '今月内に置ける日がないため、翌月の当直表を作るときに翌月の日へ代休が入ります' : '代休の条件を満たす日が今月内にありません'),
            });
            continue;
          }
          st.compOff.get(p.id).add(best.dn);
        }
      }
    }
    return notes;
  }

  /** 今月分の代休を {staffId: [{date, auto}]} にする */
  function exportCompOff(ctx, st) {
    const out = {};
    for (const p of ctx.staff) {
      const fixed = ctx.compOffFixed.get(p.id);
      const list = [...st.compOff.get(p.id)].filter((dn) => dn >= ctx.first && dn <= ctx.last).sort((a, b) => a - b)
        .map((dn) => ({ date: fromDayNum(dn), auto: !fixed.has(dn) }));
      if (list.length) out[p.id] = list;
    }
    return out;
  }

  /** 夜勤・休日日勤はそのままで、自動の代休だけを入れ直す（手動で直したあとなどに使う） */
  function recomputeCompOffs(input) {
    const ctx = createContext(input);
    const st = emptyState(ctx, false);
    const given = input.assignments || {};
    for (const slot of ctx.slots) if (given[slot.key] && ctx.staffById.has(given[slot.key])) assign(ctx, st, slot, given[slot.key]);
    const notes = placeCompOffs(ctx, st);
    return { compOff: exportCompOff(ctx, st), compOffNotes: notes };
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

    const base = emptyState(ctx, false);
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
      let score = improve(ctx, st, freeSlots, opts.passes);
      // 代休まで入れてみて、代休を置けない連続勤務が残る案は不利にする（今月内で解消できるはずの区間のみ）
      if (ctx.rules.some((r) => r.def.compOffDemand || r.def.compOffCredits)) {
        const trial = cloneState(st);
        const notes = placeCompOffs(ctx, trial);
        score += notes.filter((n) => !n.crossMonth).length * W.HARD_FINAL;
      }
      if (!best || score < best.score) best = { st, score };
    }

    const assignments = {};
    for (const [k, v] of best.st.assign) assignments[k] = v;
    const unfilled = ctx.slots
      .filter((s) => !best.st.assign.has(s.key))
      .map((s) => ({ key: s.key, reason: explainUnfillable(ctx, best.st, s) }));
    const compOffNotes = placeCompOffs(ctx, best.st);
    return { assignments, unfilled, score: best.score, compOff: exportCompOff(ctx, best.st), compOffNotes };
  }

  function explainUnfillable(ctx, st, slot) {
    const tally = new Map();
    let eligible = 0;
    for (const p of ctx.staff) {
      if (!p.active || !p.types || !p.types[slot.type]) continue;
      eligible++;
      const r = hardViolations(ctx, st, p.id, slot);
      const head = r.length ? (r[0].ruleId ? r[0].ruleName : r[0].message) : '他の枠との兼ね合い';
      tally.set(head, (tally.get(head) || 0) + 1);
    }
    if (eligible === 0) return 'この区分の対象職員がいません';
    return '対象' + eligible + '人が全員条件外（' + [...tally].map(([k, n]) => k + ' ' + n + '人').join('・') + '）';
  }

  // ---------- 検証（手動調整後のチェック） ----------
  /**
   * 戻り値: {issues, counts}
   *  issues: [{key, staffId, level, message, ruleId, ruleName}]
   *    level: 'error' = 必須条件の違反 / 'warn' = 未割当 / 'soft' = 努力目標の未達
   */
  function validate(input) {
    const ctx = createContext(input);
    const st = emptyState(ctx, true);
    const given = input.assignments || {};
    for (const slot of ctx.slots) {
      const id = given[slot.key];
      if (id) assign(ctx, st, slot, id);
    }
    const issues = [];
    const push = (key, staffId, level, x) => issues.push({ key, staffId, level, message: x.message, ruleId: x.ruleId || null, ruleName: x.ruleName || '基本', date: x.date || null });
    const softForValidate = ctx.softChecks.filter((r) => r.def.checkInValidate !== false);
    const hardForValidate = ctx.hardChecks.filter((r) => r.def.checkInValidate !== false);
    for (const slot of ctx.slots) {
      const id = st.assign.get(slot.key);
      if (id === undefined) { push(slot.key, null, 'warn', { message: '未割当' }); continue; }
      if (!ctx.staffById.has(id)) { push(slot.key, id, 'error', { message: '削除された職員が割り当てられています' }); continue; }
      const ignore = ignoreSet(slot);
      for (const x of coreViolations(ctx, st, id, slot, ignore)) push(slot.key, id, 'error', x);
      for (const x of ruleViolations(ctx, st, id, slot, ignore, hardForValidate)) push(slot.key, id, 'error', x);
      for (const x of ruleViolations(ctx, st, id, slot, ignore, softForValidate)) push(slot.key, id, 'soft', x);
    }
    const vAll = makeView(ctx, st, null);
    for (const r of ctx.rules) {
      if (!r.def.finalIssues) continue;
      for (const f of r.def.finalIssues(vAll, r.params) || []) {
        push(f.key || null, f.staffId || null, f.level === 'soft' || r.level !== 'hard' ? 'soft' : 'error', { message: f.message, ruleId: r.id, ruleName: r.name, date: f.date });
      }
    }
    // 代休のチェック
    for (const p of ctx.staff) {
      for (const dn of [...st.compOff.get(p.id)]) {
        if (dn < ctx.first || dn > ctx.last) continue;
        const date = fromDayNum(dn);
        const label = Number(date.slice(5, 7)) + '/' + Number(date.slice(8)) + 'の代休: ';
        const pushOff = (level, x) => issues.push({ key: null, staffId: p.id, level, message: label + x.message, ruleId: x.ruleId || null, ruleName: x.ruleName || '代休', compOffDate: date });
        if ((st.byStaff.get(p.id) || []).some((a) => a.dayNum === dn)) pushOff('error', { message: '同じ日に勤務（夜勤・休日日勤）あり' });
        else if ((st.byStaff.get(p.id) || []).some((a) => a.dayNum === dn - 1 && ctx.times[a.type].overnight)) pushOff('soft', { message: '夜勤明けの日です（明けの日は休日になりません）' });
        else if (!ctx.regular.get(p.id)[dn - ctx.rangeStart]) pushOff('soft', { message: 'もともと出勤しない日です' });
        for (const x of compOffViolations(ctx, st, p.id, dn, ctx.compOffRules.filter((r) => r.level === 'hard'))) pushOff('error', x);
        for (const x of compOffViolations(ctx, st, p.id, dn, ctx.compOffRules.filter((r) => r.level === 'soft'))) pushOff('soft', x);
      }
    }
    // 発生した代休の日数より多く代休を入れていないか（休日勤務の代休などの条件があるとき）
    const creditRuleList = ctx.rules.filter((r) => r.def.compOffCredits);
    if (creditRuleList.length && !ctx.rules.some((r) => r.def.compOffDemand && r.params.extraCompOff)) {
      for (const p of ctx.staff) {
        if (!p.active) continue;
        const offs = [...st.compOff.get(p.id)].sort((a, b) => a - b);
        const used = new Set();
        for (const c of creditsOf(ctx, vAll, p.id).sort((a, b) => a.to - b.to || a.from - b.from)) {
          const d = offs.find((x) => !used.has(x) && x >= c.from && x <= c.to);
          if (d !== undefined) used.add(d);
        }
        const extra = offs.filter((dn) => !used.has(dn) && dn >= ctx.first && dn <= ctx.last);
        if (extra.length) {
          issues.push({ key: null, staffId: p.id, level: 'soft', ruleId: null, ruleName: '代休',
            message: p.name + 'さん: 代休が、休日勤務などで発生した日数より' + extra.length + '日多くなっています（' + extra.map((dn) => Number(fromDayNum(dn).slice(5, 7)) + '/' + Number(fromDayNum(dn).slice(8))).join('・') + '。期限の外の日も含みます）' });
        }
      }
    }
    const counts = {};
    for (const [id, c] of st.cnt) counts[id] = Object.assign({}, c, { compOff: [...st.compOff.get(id)].filter((dn) => dn >= ctx.first && dn <= ctx.last).length });
    return { issues, counts };
  }

  /** 候補者ごとの理由（UIの選択肢用）: {staffId: {hard:[文], soft:[文]}} */
  function candidateReasons(input, slotKey) {
    const ctx = createContext(input);
    const slot = ctx.slotByKey.get(slotKey);
    if (!slot) return {};
    const st = emptyState(ctx, true);
    const given = input.assignments || {};
    for (const s of ctx.slots) if (given[s.key] && s.key !== slotKey && ctx.staffById.has(given[s.key])) assign(ctx, st, s, given[s.key]);
    const out = {};
    const fmt = (x) => x.message;
    for (const p of ctx.staff) {
      out[p.id] = { hard: hardViolations(ctx, st, p.id, slot).map(fmt), soft: softViolations(ctx, st, p.id, slot).map(fmt) };
    }
    return out;
  }

  /**
   * 勤務希望（夜 = 夜勤希望、○ = 日勤希望）が、いまの勤務表でかなっていないものの一覧（表示用）。
   * 条件の設定に関係なく、希望の印と勤務表を突き合わせて出す。
   * 戻り値: [{staffId, date, wish:'night'|'day', problem, actual, holders:[{type, staffId}], reasons:[文], swappable}]
   *  problem: 'noNight'（夜勤が入っていない）'noHolidayDay'（休日日勤が入っていない）
   *           'nightIn'（○の日に夜勤の入り）'ake'（○の日が夜勤明け）'compOff'（○の日に代休）
   */
  function wishReport(input) {
    const ctx = createContext(input);
    const st = emptyState(ctx, true);
    const given = input.assignments || {};
    for (const slot of ctx.slots) if (given[slot.key] && ctx.staffById.has(given[slot.key])) assign(ctx, st, slot, given[slot.key]);
    const inMonth = new Set(ctx.days.map((d) => d.date));
    const over = (t) => !!(ctx.times[t] && ctx.times[t].overnight);
    const md = (d) => Number(d.slice(5, 7)) + '/' + Number(d.slice(8));
    const label = (t) => R.TYPE_LABEL[t] || t;
    const out = [];
    // その日のどの枠にも入れない理由（必須の条件）。1つでも入れる枠があれば、入れ替えで入れられる
    const why = (id, slots) => {
      const reasons = [];
      let swappable = false;
      for (const slot of slots) {
        const hv = hardViolations(ctx, st, id, slot).map((x) => x.message);
        if (!hv.length) swappable = true;
        for (const m of hv) if (!reasons.includes(m)) reasons.push(m);
      }
      return { reasons: swappable ? [] : reasons, swappable };
    };
    for (const p of ctx.staff) {
      if (!p.active) continue;
      const list = st.byStaff.get(p.id) || [];
      const dayOf = (d) => {
        const dn = toDayNum(d);
        const duty = list.filter((a) => a.dayNum === dn);
        const parts = [];
        if (list.some((a) => a.dayNum === dn - 1 && over(a.type))) parts.push('夜勤明け');
        for (const a of duty) parts.push(label(a.type) + (over(a.type) ? '（入り）' : ''));
        if (st.compOff.get(p.id).has(dn)) parts.push('代休');
        if (ctx.leave.get(p.id).has(d)) parts.push('年休');
        if (ctx.trip.get(p.id).has(d)) parts.push('出張');
        if (ctx.half.get(p.id).has(d)) parts.push(ctx.half.get(p.id).get(d) === 'leaveAM' ? '午前休' : '午後休');
        if (!parts.length) parts.push(ctx.regular.get(p.id)[dn - ctx.rangeStart] ? '日勤' : '休み');
        return parts.join('・');
      };
      const holders = (slots) => slots.map((s) => ({ type: s.type, staffId: st.assign.get(s.key) || null }));
      for (const d of [...ctx.wishNight.get(p.id)].sort()) {
        if (!inMonth.has(d)) continue;
        const dn = toDayNum(d);
        if (list.some((a) => a.dayNum === dn && over(a.type))) continue;
        const slots = (ctx.slotsByDate.get(d) || []).filter((s) => over(s.type));
        const w = slots.length ? why(p.id, slots) : { reasons: ['この日は夜勤の枠がありません'], swappable: false };
        out.push({ staffId: p.id, date: d, wish: 'night', problem: 'noNight', actual: dayOf(d), holders: holders(slots), reasons: w.reasons, swappable: w.swappable });
      }
      for (const d of [...ctx.wishes.get(p.id)].sort()) {
        if (!inMonth.has(d)) continue;
        const dn = toDayNum(d);
        const day = ctx.days.find((x) => x.date === d);
        const nightIn = list.find((a) => a.dayNum === dn && over(a.type));
        const ake = list.find((a) => a.dayNum === dn - 1 && over(a.type));
        if (nightIn) out.push({ staffId: p.id, date: d, wish: 'day', problem: 'nightIn', actual: dayOf(d), holders: [], reasons: [label(nightIn.type) + 'の入りが入っています'], swappable: true });
        if (ake) out.push({ staffId: p.id, date: d, wish: 'day', problem: 'ake', actual: dayOf(d), holders: [], reasons: [(ake.external ? '前月の勤務表の' : md(ake.date) + 'の') + label(ake.type) + 'の明けの日です'], swappable: !ake.external });
        if (st.compOff.get(p.id).has(dn)) out.push({ staffId: p.id, date: d, wish: 'day', problem: 'compOff', actual: dayOf(d), holders: [], reasons: ['代休が入っています'], swappable: true });
        if (day && day.isHoliday && !nightIn) {
          const slots = (ctx.slotsByDate.get(d) || []).filter((s) => !over(s.type));
          if (slots.length && !list.some((a) => a.dayNum === dn && !over(a.type))) {
            const w = why(p.id, slots);
            out.push({ staffId: p.id, date: d, wish: 'day', problem: 'noHolidayDay', actual: dayOf(d), holders: holders(slots), reasons: w.reasons, swappable: w.swappable });
          }
        }
      }
    }
    return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }

  // ---------- 個人別勤務表 ----------
  /**
   * 職員ごと・日ごとの勤務の状態を返す（表示用）。
   * 戻り値: {days, rows:[{staffId, cells:[{codes:[...], date}], totals}]}
   *  codes の値: 'day'(日勤) 'nightIn'(夜勤入り) 'ake'(夜勤明け) 'holidayDay'(休日日勤) 'leave'(休) 'leaveAM'(午前休) 'leavePM'(午後休) 'trip'(出張) 'compOff'(代休) 'off'(出勤しない日)
   */
  function personalSchedule(input) {
    const ctx = createContext(input);
    const st = emptyState(ctx, true);
    const given = input.assignments || {};
    for (const slot of ctx.slots) if (given[slot.key] && ctx.staffById.has(given[slot.key])) assign(ctx, st, slot, given[slot.key]);
    const rows = [];
    for (const p of ctx.staff) {
      const list = st.byStaff.get(p.id) || [];
      const totals = { workDays: 0, day: 0, nightIn: 0, holidayDay: 0, compOff: 0, leave: 0, trip: 0 };
      const cells = ctx.days.map((day) => {
        const dn = toDayNum(day.date);
        const codes = [];
        const duties = list.filter((a) => a.dayNum === dn);
        const ake = list.some((a) => a.dayNum === dn - 1 && ctx.times[a.type].overnight);
        const isOffComp = st.compOff.get(p.id).has(dn);
        const isLeave = ctx.leave.get(p.id).has(day.date);
        const regular = ctx.regular.get(p.id)[dn - ctx.rangeStart] === 1 || (!day.isHoliday && (p.workDows || [1, 2, 3, 4, 5]).includes(day.dow) && isLeave);
        if (ake) codes.push('ake');
        const isTrip = ctx.trip.get(p.id).has(day.date);
        if (isOffComp) codes.push('compOff');
        else if (isLeave) codes.push('leave');
        else if (isTrip) codes.push('trip');
        else if (ctx.half.get(p.id).has(day.date)) codes.push(ctx.half.get(p.id).get(day.date));
        const nightIn = duties.some((a) => ctx.times[a.type].overnight);
        if (regular && !ake && !isOffComp && !isLeave && (!nightIn || ctx.settings.nightStartDayWork)) codes.push('day');
        for (const a of duties) codes.push(ctx.times[a.type].overnight ? 'nightIn' : 'holidayDay');
        if (!codes.length) codes.push('off');
        for (const c of codes) if (c in totals) totals[c]++;
        if (codes.includes('leaveAM') || codes.includes('leavePM')) totals.leave += 0.5; // 半休は年休0.5日
        if (codes.some((c) => c === 'day' || c === 'nightIn' || c === 'ake' || c === 'holidayDay' || c === 'trip' || c === 'leaveAM' || c === 'leavePM')) totals.workDays++; // 出張は出勤日に数える
        return { date: day.date, codes };
      });
      rows.push({ staffId: p.id, cells, totals });
    }
    return { days: ctx.days, rows };
  }

  return {
    SHIFT_TYPES, TYPE_IDS, DOW_JA, defaultSettings, defaultRules, shiftCountRules, withNewYear, NEW_YEAR_OFF, effectiveSettings, shiftTimes, personalSchedule,
    ymd, ymKey, daysInMonth, addMonths, toDayNum, fromDayNum,
    classifyDay, buildDays, buildSlots, typesForDay,
    generate, validate, candidateReasons, recomputeCompOffs, masterItemName, wishReport,
  };
});
