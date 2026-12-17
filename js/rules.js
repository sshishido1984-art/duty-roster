/*
 * 条件（ルール）の定義
 *
 * 画面で設定する1つ1つの条件は、ここに登録された「条件の種類」に
 * パラメータ・必須/努力目標・重みを組み合わせたものです。
 *
 *   保存される条件の形:
 *   { id, type: '種類のid', enabled: true, level: 'hard'|'soft', weight: 数値,
 *     params: {...}, label: '任意の名前', memo: 'メモ' }
 *
 * 新しい種類の条件を追加するには、このファイルの末尾にある register({...}) を
 * 1つ書き足します（docs/RULES.md に手順とひな形があります）。
 * params に書いた項目から、設定画面の入力フォームが自動で作られます。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DutyRules = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SHIFT_TYPES = [
    { id: 'weekdayNight', label: '平日夜勤', kind: 'weekday' },
    { id: 'holidayDay', label: '休日日勤', kind: 'holiday' },
    { id: 'holidayNight', label: '休日夜勤', kind: 'holiday' },
  ];
  const TYPE_IDS = SHIFT_TYPES.map((t) => t.id);
  const TYPE_LABEL = Object.fromEntries(SHIFT_TYPES.map((t) => [t.id, t.label]));
  /** 勤務区分の表示名を施設の呼び方に合わせて変える（設定画面から呼ぶ） */
  function setTypeLabels(map) {
    for (const t of SHIFT_TYPES) {
      const l = map && map[t.id];
      if (l) { t.label = l; TYPE_LABEL[t.id] = l; }
    }
  }
  const DOW_JA = ['日', '月', '火', '水', '木', '金', '土'];

  const registry = new Map();

  // ---------------- 共通の絞り込み ----------------
  /** 職員の絞り込み {mode:'all'|'tags'|'notTags'|'staff'|'depts'|'deptLeaders'|'empTypes'|'master',（master = 施設で作ったマスタの項目。items: ['マスタid:項目id']）（deptLeaders = その部署で「KP」の印がある職員） tags:[], ids:[], depts:[], empTypes:[]}（depts は部署マスタ、empTypes は雇用区分マスタの id。複数なら合わせて1つとして数える） */
  function matchStaff(sel, p) {
    if (!sel || !sel.mode || sel.mode === 'all') return true;
    const tags = p.tags || [];
    if (sel.mode === 'tags') return (sel.tags || []).some((t) => tags.includes(t));
    if (sel.mode === 'notTags') return !(sel.tags || []).some((t) => tags.includes(t));
    if (sel.mode === 'staff') return (sel.ids || []).includes(p.id);
    if (sel.mode === 'depts') return !!p.dept && (sel.depts || []).includes(p.dept);
    if (sel.mode === 'deptLeaders') return !!p.leader && !!p.dept && (sel.depts || []).includes(p.dept);
    if (sel.mode === 'empTypes') return !!p.empType && (sel.empTypes || []).includes(p.empType);
    if (sel.mode === 'master') {
      // items: ['マスタid:項目id', ...]。どれか1つでも持っていれば対象
      const at = p.attrs || {};
      return (sel.items || []).some((k) => { const x = k.indexOf(':'); return x > 0 && (at[k.slice(0, x)] || []).includes(k.slice(x + 1)); });
    }
    return true;
  }
  /** 対象の職員を選ぶ欄が空（部署・職員・項目などを1つも選んでいない）か。空の条件は「まだ設定中」とみなして使わない */
  function staffSelEmpty(sel) {
    if (!sel || !sel.mode || sel.mode === 'all' || sel.mode === 'notTags') return false;
    const key = { tags: 'tags', staff: 'ids', depts: 'depts', deptLeaders: 'depts', empTypes: 'empTypes', master: 'items' }[sel.mode];
    return !!key && !(sel[key] || []).length;
  }
  /** 勤務区分の絞り込み（空配列 = すべて） */
  function matchType(types, type) {
    return !types || types.length === 0 || types.includes(type);
  }
  /** 日の絞り込み {kind:'any'|'weekday'|'holiday'|'special', dows:[0-6]} */
  function matchDay(f, day) {
    if (!f) return true;
    if (f.kind === 'weekday' && day.isHoliday) return false;
    if (f.kind === 'holiday' && !day.isHoliday) return false;
    if (f.kind === 'special' && !(day.national || day.custom)) return false;
    if (f.dows && f.dows.length && !f.dows.includes(day.dow)) return false;
    return true;
  }

  /** 日付リスト（'YYYY-MM-DD' または毎年の 'MM-DD'）に含まれるか */
  function matchDates(list, dateStr) {
    return (list || []).some((d) => d === dateStr || (d.length === 5 && dateStr.slice(5) === d));
  }
  function dayFilterSet(f) { return !!f && ((f.kind && f.kind !== 'any') || (f.dows && f.dows.length > 0)); }

  // ---------------- 説明文の部品 ----------------
  function describeStaff(sel, h) {
    if (!sel || !sel.mode || sel.mode === 'all') return '全員';
    const tags = (sel.tags || []).join('・');
    if (sel.mode === 'tags') return tags ? 'タグ「' + tags + '」の職員' : '（タグ未選択）';
    if (sel.mode === 'notTags') return tags ? 'タグ「' + tags + '」以外の職員' : '全員';
    if (sel.mode === 'depts') {
      const d = (sel.depts || []).map((id) => (h && h.deptName ? h.deptName(id) : id));
      return d.length ? d.join('＋') + 'の職員' : '（部署未選択）';
    }
    if (sel.mode === 'deptLeaders') {
      const d = (sel.depts || []).map((id) => (h && h.deptName ? h.deptName(id) : id));
      return d.length ? d.join('＋') + 'のKP' : '（部署未選択）';
    }
    if (sel.mode === 'empTypes') {
      const d = (sel.empTypes || []).map((id) => (h && h.empTypeName ? h.empTypeName(id) : id));
      return d.length ? d.join('・') : '（雇用区分未選択）';
    }
    if (sel.mode === 'master') {
      const d = (sel.items || []).map((k) => (h && h.masterItemName ? h.masterItemName(k) : k));
      return d.length ? d.join('・') + 'の職員' : '（マスタの項目未選択）';
    }
    const names = (sel.ids || []).map((id) => (h && h.staffName ? h.staffName(id) : id));
    if (names.length === 0) return '（職員未選択）';
    return names.length <= 3 ? names.join('・') : names.slice(0, 3).join('・') + ' ほか' + (names.length - 3) + '名';
  }
  function describeTypes(types) {
    if (!types || types.length === 0 || types.length === TYPE_IDS.length) return 'すべての勤務';
    return types.map((t) => TYPE_LABEL[t] || t).join('・');
  }
  function describeDays(f) {
    if (!f) return '';
    const kind = { weekday: '平日', holiday: '休日', special: '祝日・施設休日' }[f.kind] || '';
    const dows = f.dows && f.dows.length ? '毎週' + f.dows.slice().sort().map((d) => DOW_JA[d]).join('・') + '曜' : '';
    if (kind && dows) return dows + '（' + kind + '）';
    return dows || kind;
  }
  function md(dateStr) { return Number(dateStr.slice(5, 7)) + '/' + Number(dateStr.slice(8)); }

  // ---------------- 登録 ----------------
  /*
   * 条件の種類の定義:
   * {
   *   id, name, description, example,
   *   levels: ['hard','soft'],  defaultLevel, defaultWeight,
   *   params: [{ key, label, type: 'int'|'number'|'bool'|'select'|'multi'|'types'|'days'|'staff'|'dates', default, min, max, options, help }],
   *            （multi は options から複数選ぶチェックボックス。値は選んだ value の配列）
   *            （namedDates は「12-29 年末年始」のような日付＋名前のリスト。値は [{date, name}]）
   *            showIf(params) → false のとき、その項目を入力画面で隠す（例: 期限の種類が「日数」のときだけ日数を出す）
   *   summary(params, h) → 画面に出す説明文
   *
   *   以下は必要なものだけ実装します（v は「いまの割当状況」を読むための窓口。scheduler.js の makeView を参照）
   *   check(v, staffId, slot, params)    → staffId を slot に入れたら破れる場合、その理由の配列（1人ずつの判定）
   *   checkInValidate: false             → 検証時に check を使わず finalIssues だけで判定する
   *   penalty(v, params)                 → 当直表全体の悪さ（努力目標のスコア。必須の場合も探索の手がかりに使う）
   *   pickCost(v, staffId, slot, params) → 自動作成で候補者を選ぶときの加点・減点（小さいほど選ばれやすい）
   *   finalIssues(v, params)             → 完成後に判定する違反 [{key?, staffId?, message, level?}]（level:'soft' で注意扱い）
   *   penaltyAlwaysWeighted: true        → 必須でも penalty / pickCost に重み（weight）をそのまま使う
   *   compOffDemand(v, staffId, params)  → 代休で解消すべき連続勤務の区間 [{start, end, len, max}]（dayNum）
   *   compOffCredits(v, staffId, params) → 代休が1日ずつ必要な勤務 [{day, from, to, label}]（from〜to に代休1日。休日勤務の代休など）
   *
   *   target: 'compOff' の種類（代休の条件）は次を実装します（v は代休用の窓口）
   *   checkCompOff(v, staffId, date, params) → その日を代休にすると破れる場合、その理由の配列
   *   costCompOff(v, staffId, date, params)  → 代休日を選ぶときの加点・減点（努力目標用。小さいほど選ばれやすい）
   * }
   */
  function register(def) {
    if (!def || !def.id || !def.name) throw new Error('条件の定義には id と name が必要です');
    def.target = def.target || 'duty';
    if (def.target === 'duty' && !def.check && !def.penalty && !def.finalIssues) throw new Error(def.id + ': check / penalty / finalIssues のいずれかが必要です');
    if (def.target === 'compOff' && !def.checkCompOff && !def.costCompOff) throw new Error(def.id + ': checkCompOff / costCompOff のいずれかが必要です');
    // target: 'calendar' は休日・診療日を決めるだけの種類（判定のメソッドは持たない。scheduler.js の effectiveSettings が読む）
    def.levels = def.levels || ['hard', 'soft'];
    def.defaultLevel = def.defaultLevel || def.levels[0];
    def.defaultWeight = def.defaultWeight ?? 5;
    def.params = def.params || [];
    registry.set(def.id, def);
    return def;
  }
  function get(id) { return registry.get(id); }
  function list() { return [...registry.values()]; }

  function defaultParamValue(p) {
    if (p.default !== undefined) return JSON.parse(JSON.stringify(p.default));
    switch (p.type) {
      case 'int': case 'number': return p.min ?? 0;
      case 'bool': return false;
      case 'select': return p.options[0].value;
      case 'types': return [];
      case 'multi': return [];
      case 'namedDates': return [];
      case 'days': return { kind: 'any', dows: [] };
      case 'staff': return { mode: 'all', tags: [], ids: [] };
      case 'dates': return [];
      default: return null;
    }
  }
  function fillParams(def, params) {
    const out = {};
    for (const p of def.params) out[p.key] = params && params[p.key] !== undefined ? params[p.key] : defaultParamValue(p);
    return out;
  }
  function newId() { return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function createRule(type, o) {
    const def = get(type);
    if (!def) throw new Error('不明な条件の種類: ' + type);
    o = o || {};
    return {
      id: o.id || newId(), type, enabled: o.enabled !== false,
      level: def.levels.includes(o.level) ? o.level : def.defaultLevel,
      weight: o.weight ?? def.defaultWeight,
      params: fillParams(def, o.params), label: o.label || '', memo: o.memo || '',
    };
  }
  function ruleName(rule) { const def = get(rule.type); return rule.label || (def ? def.name : rule.type); }
  function summarize(rule, h) {
    const def = get(rule.type);
    if (!def) return '（不明な条件: ' + rule.type + '）';
    try { return def.summary(fillParams(def, rule.params), h, rule); } catch (e) { return def.name; }
  }

  // 共通の職員パラメータ
  const STAFF_PARAM = { key: 'staff', label: '対象の職員', type: 'staff' };

  // =====================================================================
  // ここから組み込みの条件
  // =====================================================================

  // ---------------- 休日・診療日（カレンダー） ----------------
  const DOW_OPTIONS = [1, 2, 3, 4, 5, 6, 0].map((d) => ({ value: String(d), label: DOW_JA[d] + '曜' }));
  register({
    id: 'clinicCalendar',
    target: 'calendar',
    name: '休日・診療日',
    description: 'どの日を休日（休日日勤・休日夜勤の枠を作り、通常の出勤日にしない日）とし、どの日を診療日とするかを決めます。毎週の休み、第○週の休み（隔週の土曜など）、祝日、施設の休日（年末年始など）、休日でも診療する日を設定できます。複数作ると、休日はすべて合わせたものになり、「診療日にする日」が優先されます。',
    example: '日曜・祝日・年末年始は休日、土曜は第2・第4のみ休日',
    levels: ['hard'], defaultLevel: 'hard', defaultWeight: 0,
    params: [
      { key: 'weeklyOff', label: '毎週休みの曜日', type: 'multi', options: DOW_OPTIONS, default: ['0', '6'], help: '土曜が診療日なら「土曜」を外します' },
      { key: 'nthWeeks', label: '月の第何週だけ休みにするか', type: 'multi', options: [1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: '第' + n })),
        help: '例: 第2・第4 ＋ 下の曜日「土曜」→ 第2・第4土曜が休み（毎週休みの曜日に含めないでください）' },
      { key: 'nthDow', label: '第○週の休みの曜日', type: 'select', default: '6', options: DOW_OPTIONS, showIf: (p) => (p.nthWeeks || []).length > 0 },
      { key: 'national', label: '祝日・振替休日・国民の休日を休みにする', type: 'bool', default: true },
      { key: 'offDates', label: '施設の休日（年末年始など）', type: 'namedDates', help: '1行に1日。「12-29 年末年始」（毎年）または「2027-01-04 施設休日」（その年だけ）' },
      { key: 'workDates', label: '休みの日でも診療日にする日', type: 'namedDates', placeholder: '2027-05-03 祝日診療', help: '例:「2027-05-03 祝日診療」。この日は休日の枠を作らず、通常の出勤日にします' },
    ],
    summary(p) {
      const weekly = DOW_OPTIONS.filter((o) => (p.weeklyOff || []).includes(o.value)).map((o) => o.label);
      const parts = [];
      if (weekly.length) parts.push('毎週' + weekly.join('・'));
      if ((p.nthWeeks || []).length) parts.push(p.nthWeeks.slice().sort().map((n) => '第' + n).join('・') + DOW_JA[Number(p.nthDow)] + '曜');
      if (p.national) parts.push('祝日');
      if ((p.offDates || []).length) parts.push('施設の休日' + p.offDates.length + '日');
      return (parts.join('・') || '（休みの日なし）') + 'を休日にする' + ((p.workDates || []).length ? '（診療日にする日 ' + p.workDates.length + '日）' : '');
    },
  });

  register({
    id: 'sameDay',
    name: '同じ日の掛け持ち禁止',
    description: '1人が同じ日に2つ以上の勤務に入らないようにします。',
    example: '休日日勤と休日夜勤を同じ人が続けて担当しない',
    levels: ['hard', 'soft'], defaultLevel: 'hard', defaultWeight: 10,
    params: [
      { key: 'allowDayNight', label: '休日日勤→休日夜勤の連続は認める（勤務時間が重なる場合は認めません）', type: 'bool', default: false },
      STAFF_PARAM,
    ],
    summary: (p, h) => describeStaff(p.staff, h) + 'は、同じ日に2つ以上の勤務に入らない' + (p.allowDayNight ? '（休日日勤→休日夜勤の連続は可）' : ''),
    check(v, id, slot, p) {
      if (!matchStaff(p.staff, v.staff(id))) return [];
      for (const a of v.list(id)) {
        if (a.dayNum !== slot.dayNum) continue;
        const pair = new Set([a.type, slot.type]);
        if (p.allowDayNight && pair.has('holidayDay') && pair.has('holidayNight')) continue;
        return ['同じ日に' + TYPE_LABEL[a.type] + 'あり'];
      }
      return [];
    },
  });

  register({
    id: 'restInterval',
    name: '勤務間隔',
    description: 'ある勤務のあと、決めた日数のあいだ次の勤務を入れないようにします。勤務の種類ごとに設定できます。',
    example: '夜勤明けの日は入れない／休日夜勤のあと3日は勤務を入れない',
    levels: ['hard', 'soft'], defaultLevel: 'hard', defaultWeight: 8,
    params: [
      { key: 'days', label: '空ける日数', type: 'int', min: 1, max: 31, default: 1, help: '1 = 翌日（夜勤なら明けの日）は入れない。2 = 2日後まで入れない' },
      { key: 'fromTypes', label: '先の勤務', type: 'types', help: '何も選ばなければ、すべての勤務' },
      { key: 'toTypes', label: '後の勤務', type: 'types', help: '何も選ばなければ、すべての勤務' },
      STAFF_PARAM,
    ],
    summary: (p, h) => describeStaff(p.staff, h) + 'は、' + describeTypes(p.fromTypes) + 'のあと' + p.days + '日以内に' + describeTypes(p.toTypes) + 'を入れない',
    check(v, id, slot, p) {
      if (!matchStaff(p.staff, v.staff(id))) return [];
      const out = [];
      for (const a of v.list(id)) {
        const diff = slot.dayNum - a.dayNum; // 正: a が先
        if (diff > 0 && diff <= p.days && matchType(p.fromTypes, a.type) && matchType(p.toTypes, slot.type)) {
          out.push(md(a.date) + 'の' + TYPE_LABEL[a.type] + 'との間隔が' + diff + '日');
        } else if (diff < 0 && -diff <= p.days && matchType(p.fromTypes, slot.type) && matchType(p.toTypes, a.type)) {
          out.push(md(a.date) + 'の' + TYPE_LABEL[a.type] + 'との間隔が' + -diff + '日');
        }
      }
      return out.slice(0, 1);
    },
  });

  register({
    id: 'windowMax',
    name: '回数の上限',
    description: '決めた期間（その月・1週間・連続するN日間）に入れる回数の上限を決めます。日・曜日・勤務の種類で絞り込めます。',
    example: '夜勤は週1回まで／休日日勤は月1回まで／連続する7日間に2回まで／金曜の夜勤は月1回まで',
    levels: ['hard', 'soft'], defaultLevel: 'hard', defaultWeight: 6,
    params: [
      { key: 'max', label: '上限回数', type: 'int', min: 0, max: 31, default: 2 },
      { key: 'period', label: '期間', type: 'select', default: 'month', options: [
        { value: 'month', label: 'その月' }, { value: 'week', label: '1週間（暦の週）' }, { value: 'days', label: '連続するN日間' }] },
      { key: 'weekStart', label: '週の始まり', type: 'select', default: '1', options: [{ value: '1', label: '月曜〜日曜' }, { value: '0', label: '日曜〜土曜' }],
        showIf: (p) => p.period === 'week' },
      { key: 'crossMonth', label: '月をまたぐ週', type: 'select', default: 'no', options: [{ value: 'no', label: 'その月の勤務だけ数える' }, { value: 'yes', label: '前月・翌月の勤務表の勤務も数える' }],
        showIf: (p) => p.period === 'week' || p.period === 'days', help: '「その月だけ」だと、月末と月初で同じ週に上限を超えて入ることがあります（例: 12/31 と 1/2 に夜勤）' },
      { key: 'days', label: 'N（日間）', type: 'int', min: 2, max: 31, default: 7, showIf: (p) => p.period === 'days' },
      { key: 'types', label: '数える勤務', type: 'types' },
      { key: 'dayFilter', label: '数える日', type: 'days' },
      STAFF_PARAM,
    ],
    summary: (p, h) => describeStaff(p.staff, h) + 'の' + (describeDays(p.dayFilter) ? describeDays(p.dayFilter) + 'の' : '') + describeTypes(p.types) +
      'は、' + (p.period === 'month' ? '月' : p.period === 'week' ? '週（' + (p.weekStart === '0' ? '日〜土' : '月〜日') + '）' : '連続する' + p.days + '日間') + 'に' + p.max + '回まで' + (p.period !== 'month' && p.crossMonth === 'yes' ? '（前月・翌月の勤務も数える）' : ''),
    check(v, id, slot, p) {
      if (!matchStaff(p.staff, v.staff(id)) || !matchType(p.types, slot.type) || !matchDay(p.dayFilter, slot.day)) return [];
      const hits = v.list(id).filter((a) => matchType(p.types, a.type) && matchDay(p.dayFilter, a.day) && (p.crossMonth === 'yes' || !a.external));
      // 合わせて数えた勤務の日付（前月・翌月の勤務表のものはそう書く）
      const which = (list) => list.slice().sort((x, y) => x.dayNum - y.dayNum).map((a) => md(a.date) + (a.external ? (a.dayNum < v.monthFirst ? '［前月の勤務表］' : '［翌月の勤務表］') : '')).join('・');
      if (p.period === 'month') {
        const same = hits.filter((a) => !a.external);
        const n = same.length + 1;
        return n > p.max ? ['月の上限' + p.max + '回を超える（' + which(same) + ' と合わせて' + n + '回目）'] : [];
      }
      if (p.period === 'week') {
        // dayNum 0 = 1970-01-01（木曜）。週の始まりの曜日でそろえる
        const startOf = (dn) => dn - ((((dn + 4) % 7) - Number(p.weekStart || 1) + 7) % 7);
        const w = startOf(slot.dayNum);
        const same = hits.filter((a) => startOf(a.dayNum) === w);
        const n = same.length + 1;
        return n > p.max ? ['週（' + md(v.dateOf(w)) + '〜' + md(v.dateOf(w + 6)) + '）の上限' + p.max + '回を超える（' + which(same) + ' と合わせて' + n + '回目）'] : [];
      }
      const d = slot.dayNum, N = p.days;
      const nums = hits.map((a) => a.dayNum).filter((x) => x > d - N && x < d + N);
      for (let s = d - N + 1; s <= d; s++) {
        const n = nums.filter((x) => x >= s && x <= s + N - 1).length + 1;
        if (n > p.max) return [N + '日間で' + p.max + '回の上限を超える'];
      }
      return [];
    },
  });

  register({
    id: 'minCount',
    name: '回数の下限',
    description: '月に最低何回は入る、という下限を決めます（不足は完成後に判定します）。',
    example: '常勤者は月に3回以上／休日の勤務は月1回以上',
    levels: ['soft', 'hard'], defaultLevel: 'soft', defaultWeight: 5,
    params: [
      { key: 'min', label: '最低回数', type: 'int', min: 1, max: 31, default: 1 },
      { key: 'types', label: '数える勤務', type: 'types' },
      { key: 'dayFilter', label: '数える日', type: 'days' },
      STAFF_PARAM,
    ],
    summary: (p, h) => describeStaff(p.staff, h) + 'の' + (describeDays(p.dayFilter) ? describeDays(p.dayFilter) + 'の' : '') + describeTypes(p.types) + 'は、月に' + p.min + '回以上',
    _targets(v, p) {
      return v.staffList.filter((s) => s.active && matchStaff(p.staff, s) && TYPE_IDS.some((t) => s.types && s.types[t] && matchType(p.types, t)));
    },
    _count(v, id, p) { return v.monthList(id).filter((a) => matchType(p.types, a.type) && matchDay(p.dayFilter, a.day)).length; },
    penalty(v, p) {
      let pen = 0;
      for (const s of this._targets(v, p)) pen += Math.max(0, p.min - this._count(v, s.id, p));
      return pen;
    },
    pickCost(v, id, slot, p) {
      const s = v.staff(id);
      if (!matchStaff(p.staff, s) || !matchType(p.types, slot.type) || !matchDay(p.dayFilter, slot.day)) return 0;
      return this._count(v, id, p) < p.min ? -1 : 0;
    },
    finalIssues(v, p) {
      return this._targets(v, p).map((s) => ({ s, n: this._count(v, s.id, p) })).filter((x) => x.n < p.min)
        .map((x) => ({ staffId: x.s.id, message: x.s.name + 'さんが' + x.n + '回（最低' + p.min + '回）' }));
    },
  });

  register({
    id: 'forbid',
    name: '入れない日・勤務',
    description: '条件に当てはまる職員を、決めた日・曜日・勤務に入れないようにします。毎週決まった曜日の不可や、職種・経験による制限に使います。',
    example: '新人は休日夜勤に入れない／Aさんは毎週水曜に入れない',
    levels: ['hard', 'soft'], defaultLevel: 'hard', defaultWeight: 8,
    params: [
      STAFF_PARAM,
      { key: 'types', label: '入れない勤務', type: 'types' },
      { key: 'dayFilter', label: '入れない日', type: 'days' },
    ],
    summary: (p, h) => describeStaff(p.staff, h) + 'は、' + (describeDays(p.dayFilter) ? describeDays(p.dayFilter) + 'の' : '') + describeTypes(p.types) + 'に入れない',
    check(v, id, slot, p) {
      if (matchStaff(p.staff, v.staff(id)) && matchType(p.types, slot.type) && matchDay(p.dayFilter, slot.day)) return ['入れない設定の日・勤務'];
      return [];
    },
  });

  register({
    id: 'pairApart',
    name: '組み合わせの禁止',
    description: 'グループAの人とグループBの人を、同じ日（または近い日）に入れないようにします。AとBに同じタグを選ぶと「そのタグの人どうし」になります。',
    example: '新人どうしを同じ日にしない／AさんとBさんを同じ日にしない',
    levels: ['hard', 'soft'], defaultLevel: 'hard', defaultWeight: 6,
    params: [
      { key: 'staffA', label: 'グループA', type: 'staff', default: { mode: 'tags', tags: [], ids: [] } },
      { key: 'staffB', label: 'グループB', type: 'staff', default: { mode: 'tags', tags: [], ids: [] } },
      { key: 'days', label: '前後の日数', type: 'int', min: 0, max: 7, default: 0, help: '0 = 同じ日だけ。1 = 前後1日も含める' },
    ],
    summary: (p, h) => describeStaff(p.staffA, h) + 'と' + describeStaff(p.staffB, h) + 'を、' + (p.days === 0 ? '同じ日' : '前後' + p.days + '日以内') + 'に入れない',
    check(v, id, slot, p) {
      const me = v.staff(id);
      const groups = [];
      if (matchStaff(p.staffA, me)) groups.push(p.staffB);
      if (matchStaff(p.staffB, me)) groups.push(p.staffA);
      for (const g of groups) {
        for (const o of v.staffList) {
          if (o.id === id || !matchStaff(g, o)) continue;
          const hit = v.list(o.id).find((a) => Math.abs(a.dayNum - slot.dayNum) <= p.days);
          if (hit) return [o.name + 'さん（' + md(hit.date) + ' ' + TYPE_LABEL[hit.type] + '）と組み合わせ不可'];
        }
      }
      return [];
    },
  });

  register({
    id: 'dayCoverage',
    name: 'その日に必要な人',
    description: 'その日の担当者のなかに、条件に当てはまる人（例: 経験者）を必ず何人か含めるようにします。',
    example: '休日の日勤・夜勤のどちらかは経験者にする',
    levels: ['hard', 'soft'], defaultLevel: 'hard', defaultWeight: 8,
    checkInValidate: false,
    params: [
      { key: 'staff', label: '含めたい職員', type: 'staff', default: { mode: 'tags', tags: [], ids: [] } },
      { key: 'min', label: '最低人数', type: 'int', min: 1, max: 3, default: 1 },
      { key: 'types', label: '対象の勤務', type: 'types' },
      { key: 'dayFilter', label: '対象の日', type: 'days' },
    ],
    summary: (p, h) => (describeDays(p.dayFilter) || '毎日') + 'の' + describeTypes(p.types) + 'の担当者に、' + describeStaff(p.staff, h) + 'を' + p.min + '人以上含める',
    _daySlots(v, date, p) { return v.slotsOnDate(date).filter((s) => matchType(p.types, s.type) && matchDay(p.dayFilter, s.day)); },
    check(v, id, slot, p) {
      if (staffSelEmpty(p.staff) || !matchType(p.types, slot.type) || !matchDay(p.dayFilter, slot.day)) return [];
      let matched = matchStaff(p.staff, v.staff(id)) ? 1 : 0, open = 0;
      for (const s of this._daySlots(v, slot.date, p)) {
        if (s.key === slot.key) continue;
        const who = v.assignedTo(s.key);
        if (who === undefined) open++;
        else if (v.staff(who) && matchStaff(p.staff, v.staff(who))) matched++;
      }
      return matched + open < p.min ? ['この日の担当に「' + describeStaff(p.staff, v) + '」が足りなくなる'] : [];
    },
    _shortDays(v, p) {
      const out = [];
      if (staffSelEmpty(p.staff)) return out; // 対象が未選択の条件は使わない
      for (const day of v.days) {
        const slots = this._daySlots(v, day.date, p);
        if (!slots.length) continue;
        const n = slots.filter((s) => { const w = v.assignedTo(s.key); return w !== undefined && v.staff(w) && matchStaff(p.staff, v.staff(w)); }).length;
        if (n < p.min) out.push({ slots, n });
      }
      return out;
    },
    penalty(v, p) { return this._shortDays(v, p).length; },
    finalIssues(v, p) {
      return this._shortDays(v, p)
        .filter((x) => x.slots.every((s) => v.assignedTo(s.key) !== undefined))
        .map((x) => ({ key: x.slots[0].key, message: md(x.slots[0].date) + 'の担当に「' + describeStaff(p.staff, v) + '」が' + x.n + '人（最低' + p.min + '人）' }));
    },
  });

  register({
    id: 'balance',
    name: '回数の均等化',
    description: '職員どうしの回数の差が小さくなるようにします。「累計」の設定に応じて、前の月までの回数も含めて均等にします。',
    example: '勤務の種類ごとに回数をそろえる／休日の勤務の合計をそろえる',
    levels: ['soft'], defaultLevel: 'soft', defaultWeight: 10,
    params: [
      { key: 'mode', label: '数え方', type: 'select', default: 'perType', options: [{ value: 'perType', label: '勤務の種類ごとにそろえる' }, { value: 'sum', label: '選んだ勤務の合計でそろえる' }] },
      { key: 'scope', label: 'そろえる期間', type: 'select', default: 'setting', options: [
        { value: 'month', label: 'その月の回数でそろえる' }, { value: 'setting', label: '基本設定の「累計」に従う（前の月までの回数も含める）' }] },
      { key: 'types', label: '対象の勤務', type: 'types' },
      STAFF_PARAM,
    ],
    summary: (p, h) => describeStaff(p.staff, h) + 'の' + describeTypes(p.types) + 'の' + (p.scope === 'month' ? '月の' : '') + '回数を' + (p.mode === 'sum' ? '合計で' : '種類ごとに') + 'そろえる',
    _load(v, id, types, p) {
      const pr = p && p.scope === 'month' ? {} : v.prior(id), c = v.count(id);
      let n = 0;
      for (const t of types) n += (pr[t] || 0) + (c[t] || 0);
      return n;
    },
    penalty(v, p) {
      const types = v.activeTypes.filter((t) => matchType(p.types, t));
      const people = v.staffList.filter((s) => s.active && matchStaff(p.staff, s));
      if (p.mode === 'sum') {
        const el = people.filter((s) => types.some((t) => s.types && s.types[t]));
        return sumSqDev(el.map((s) => this._load(v, s.id, types, p)));
      }
      let pen = 0;
      for (const t of types) pen += sumSqDev(people.filter((s) => s.types && s.types[t]).map((s) => this._load(v, s.id, [t], p)));
      return pen;
    },
    pickCost(v, id, slot, p) {
      if (!matchType(p.types, slot.type) || !matchStaff(p.staff, v.staff(id))) return 0;
      return p.mode === 'sum' ? this._load(v, id, v.activeTypes.filter((t) => matchType(p.types, t)), p) : this._load(v, id, [slot.type], p);
    },
  });

  register({
    id: 'spread',
    name: '勤務を詰めすぎない',
    description: '同じ人の勤務と勤務のあいだが、なるべく空くようにします（勤務間隔の「必須」ほど厳しくない努力目標）。',
    example: 'できれば1週間はあける',
    levels: ['soft'], defaultLevel: 'soft', defaultWeight: 1.5,
    params: [{ key: 'window', label: 'なるべく空けたい日数', type: 'int', min: 2, max: 31, default: 7 }, STAFF_PARAM],
    summary: (p, h) => describeStaff(p.staff, h) + 'の勤務は、なるべく' + p.window + '日以上あける',
    penalty(v, p) {
      let pen = 0;
      for (const s of v.staffList) {
        if (!matchStaff(p.staff, s)) continue;
        const d = v.list(s.id).map((a) => a.dayNum).sort((a, b) => a - b);
        for (let i = 1; i < d.length; i++) if (d[i] - d[i - 1] < p.window) pen += p.window - (d[i] - d[i - 1]);
      }
      return pen;
    },
    pickCost(v, id, slot, p) {
      if (!matchStaff(p.staff, v.staff(id))) return 0;
      let nearest = Infinity;
      for (const a of v.list(id)) nearest = Math.min(nearest, Math.abs(a.dayNum - slot.dayNum));
      return nearest < p.window ? (p.window - nearest) * 2 : 0;
    },
  });

  register({
    id: 'wishes',
    name: '日勤希望（○）・夜勤希望を優先',
    description: '「不可日・年休・希望」で ○（日勤希望: その日は日勤で働きたい）、夜（夜勤希望: その日の夜勤に入りたい）を付けた日に、できるだけ希望どおりにします。○の日は、休日なら休日日勤に入ったときに希望どおりとみなし、休日・平日とも夜勤の入り・明けと代休をできるだけ入れません。夜の日は夜勤（日をまたぐ勤務）に入ったときだけ希望どおりとみなします。初期の重み（50）では、夜勤希望・休日日勤希望は回数の均等化などより優先され、必須の条件（夜勤は週1回まで など）に反しない限りほぼ必ず入ります。かなわなかった希望はチェック結果に出ます。',
    example: '',
    levels: ['soft'], defaultLevel: 'soft', defaultWeight: 50,
    params: [
      { key: 'nightBonus', label: '夜勤希望（夜）の優先度', type: 'number', min: 0, max: 5, default: 1.5, help: '大きいほど夜勤希望を優先します' },
      { key: 'dayBonus', label: '日勤希望（○）の優先度', type: 'number', min: 0, max: 5, default: 1.5, help: '休日の ○ の日を休日日勤に入れる強さ。○ の日には、夜勤の入り・明けと代休もこの強さで避けます' },
    ],
    summary: (p, h, r) => '日勤希望（○）・夜勤希望（夜）に合わせる' + (r && r.weight >= 40 ? '（ほぼ必須）' : ''),
    _hit(v, id, a, p) {
      const dayB = p.dayBonus === undefined ? 1.5 : Number(p.dayBonus);
      const wd = v.wishes(id);   // ○ = 日勤希望
      const night = v.isOvernight(a.type);
      if (wd.size) {
        if (wd.has(a.date)) return night ? -dayB : dayB;           // ○の日: 休日日勤なら希望どおり、夜勤の入りは避ける
        if (night && wd.has(v.dateOf(v.dayNum(a.date) + 1))) return -dayB; // 明けが○の日
      }
      if (night && v.wishNight(id).has(a.date)) return p.nightBonus;
      return 0;
    },
    penalty(v, p) {
      let n = 0;
      for (const s of v.staffList) for (const a of v.monthList(s.id)) n += this._hit(v, s.id, a, p);
      return -n;
    },
    pickCost(v, id, slot, p) { return -2 * this._hit(v, id, slot, p); },
    /** かなわなかった夜勤希望・休日日勤希望（休日の○）をお知らせする */
    finalIssues(v, p) {
      const out = [];
      const inMonth = new Set(v.days.map((d) => d.date));
      const holiday = new Set(v.days.filter((d) => d.isHoliday).map((d) => d.date));
      for (const s of v.staffList) {
        if (!s.active) continue;
        const list = v.monthList(s.id);
        for (const d of v.wishNight(s.id)) {
          if (!inMonth.has(d) || list.some((a) => a.date === d && v.isOvernight(a.type))) continue;
          out.push({ staffId: s.id, message: s.name + 'さんの夜勤希望（' + md(d) + '）が入っていません' });
        }
        for (const d of v.wishes(s.id)) {
          if (!holiday.has(d) || !v.slotsOnDate(d).some((x) => !v.isOvernight(x.type))) continue;
          if (list.some((a) => a.date === d && !v.isOvernight(a.type))) continue;
          out.push({ staffId: s.id, message: s.name + 'さんの休日日勤希望（○ ' + md(d) + '）が入っていません' });
        }
      }
      return out;
    },
    /** 日勤希望の日には代休を入れない（努力目標） */
    costCompOff(v, id, date, p) { return v.wishes(id).has(date) ? (p.dayBonus === undefined ? 1.5 : Number(p.dayBonus)) * 2 : 0; },
  });


  // =====================================================================
  // 連続勤務と代休
  // =====================================================================

  register({
    id: 'consecutiveWork',
    name: '連続勤務の上限',
    description: '通常の出勤日と夜勤・休日日勤を合わせて、連続して勤務する日数の上限を決めます。超える場合は、その区間の通常出勤日に代休を自動で入れます（代休は「代休の条件」を満たす日から選びます）。',
    example: '7日以上連続して勤務しない（超えたら代休を入れる）',
    levels: ['hard', 'soft'], defaultLevel: 'hard', defaultWeight: 5,
    penaltyAlwaysWeighted: true,
    params: [
      { key: 'maxDays', label: '連続勤務の上限（日）', type: 'int', min: 1, max: 13, default: 6, help: '6 = 7日連続にはしない' },
      { key: 'autoCompOff', label: '上限を超えるときは代休を自動で入れる', type: 'bool', default: true, help: 'オフにすると、上限を超える夜勤・休日日勤そのものを入れません' },
      { key: 'extraCompOff', label: '休日勤務の代休だけで解消できないときは、代休を追加する', type: 'bool', default: false, showIf: (p) => !!p.autoCompOff,
        help: 'オフ（既定）: 代休は「休日勤務の代休」などで発生した日数だけにし、その代休を区間の中に動かして解消します。解消できない区間はチェック結果に出ます。代休の条件がないときは、この設定に関係なく代休を入れます' },
      { key: 'countTypes', label: '勤務日として数える勤務', type: 'types' },
      { key: 'countPostNight', label: '夜勤明けの日も勤務日として数える', type: 'bool', default: true, help: '明けの日は朝まで勤務するため休日にはなりません。休日の確保を目的とする場合はオンのままにしてください' },
      STAFF_PARAM,
    ],
    summary: (p, h) => describeStaff(p.staff, h) + 'は、' + (p.maxDays + 1) + '日以上連続して勤務しない' +
      (p.autoCompOff ? (p.extraCompOff ? '（超えるときは代休を追加してでも解消する）' : '（超えるときは、休日勤務などの代休を区間の中に入れて解消する）') : '（超える夜勤・休日日勤は入れない）') +
      (p.countPostNight ? '。夜勤明けも勤務日に数える' : '。夜勤明けは勤務日に数えない'),
    _need(runs, max) { let n = 0; for (const r of runs) if (r.len > max) n += Math.floor(r.len / (max + 1)); return n; },
    _over(v, id, p, extraSlot) { return v.workRuns(id, p, extraSlot).filter((r) => r.len > p.maxDays && v.inMonth(r)); },
    check(v, id, slot, p) {
      if (p.autoCompOff || !matchStaff(p.staff, v.staff(id)) || !matchType(p.countTypes, slot.type)) return [];
      const hit = this._over(v, id, p, slot).find((r) => slot.dayNum >= r.start && slot.dayNum <= r.end + 1);
      return hit ? [hit.len + '日連続勤務になる'] : [];
    },
    penalty(v, p) {
      let n = 0;
      for (const s of v.staffList) if (s.active && matchStaff(p.staff, s)) n += this._need(this._over(v, s.id, p), p.maxDays);
      return n;
    },
    pickCost(v, id, slot, p) {
      if (!matchStaff(p.staff, v.staff(id)) || !matchType(p.countTypes, slot.type)) return 0;
      return this._need(this._over(v, id, p, slot), p.maxDays) - this._need(this._over(v, id, p), p.maxDays);
    },
    compOffDemand(v, id, p) {
      if (!p.autoCompOff || !matchStaff(p.staff, v.staff(id))) return [];
      return this._over(v, id, p).map((r) => Object.assign({ max: p.maxDays }, r));
    },
    finalIssues(v, p) {
      const out = [];
      for (const s of v.staffList) {
        if (!s.active || !matchStaff(p.staff, s)) continue;
        for (const r of this._over(v, s.id, p)) {
          const span = s.name + 'さん ' + md(v.dateOf(r.start)) + '〜' + md(v.dateOf(r.end)) + 'が' + r.len + '日連続勤務（上限' + p.maxDays + '日）';
          // 翌月にまたがり、翌月側で代休を入れれば解消できる区間は「注意」にとどめる
          if (p.autoCompOff && v.compOffMode === 'wish') out.push({ staffId: s.id, level: 'soft', message: span + '。この期間の中に代休の希望日（代）を入れると解消します' });
          else if (p.autoCompOff && r.end > v.monthLast) out.push({ staffId: s.id, level: 'soft', message: span + '。翌月の当直表を作るときに翌月の日へ代休が入ります（翌月の予定は通常勤務と仮定）' });
          else out.push({ staffId: s.id, message: span });
        }
      }
      return out;
    },
  });

  /**
   * 代休の「発生分」と、実際に入っている代休日を突き合わせる。
   * credits: [{day, from, to}]（day の勤務に対して from〜to のどこかに代休1日が必要）
   * offDays: 代休日（dayNum）の配列。戻り値: 代休が足りていない credits
   * 期限の早いものから、使える一番早い代休日を割り当てる（区間の割当として最適）。
   */
  function unmetCompOffCredits(credits, offDays) {
    const offs = offDays.slice().sort((a, b) => a - b);
    const used = new Set();
    const out = [];
    for (const c of credits.slice().sort((a, b) => a.to - b.to || a.from - b.from)) {
      const d = offs.find((x) => !used.has(x) && x >= c.from && x <= c.to);
      if (d === undefined) out.push(c); else used.add(d);
    }
    return out;
  }

  const OFF_KINDS = [
    { value: 'holiday', label: '休日（「休日・診療日」の条件で休みの日）' },
    { value: 'personal', label: 'その人の出勤しない平日（職員タブの出勤曜日以外）' },
  ];
  const LEGACY_OFF_KINDS = ['sat', 'sun', 'national', 'custom']; // 旧版の値。どれかが入っていれば「休日」として扱う
  /** 年月日の文字列から、その月（＋months か月後）の末日の dayNum */
  function monthEndNum(dateStr, months) {
    const y = Number(dateStr.slice(0, 4)), m = Number(dateStr.slice(5, 7));
    return Math.round(Date.UTC(y, m + (months || 0), 0) / 86400000);
  }

  register({
    id: 'holidayCompOff',
    name: '休日勤務の代休',
    description: '休みの日に勤務したら、代休が発生します（「基本設定」の「代休の日の決め方」で、職員の希望日だけにするか、自動で入れるかを選べます）。「どの日を休みの日とするか」「入りの日・明けの日を数えるか」「1日ごとか勤務1回ごとか」「何日分か」「いつまでに取るか」を選べます。部門や勤務ごとに条件を分けて複数作ることもでき、その場合は発生する代休を合計します。',
    example: '土日祝の勤務 → 1日につき代休1日（土曜夜勤は土・日で2日、金曜夜勤・日曜夜勤は1日）',
    levels: ['hard', 'soft'], defaultLevel: 'hard', defaultWeight: 5,
    params: [
      { key: 'offKinds', label: '休みの日とする日', type: 'multi', options: OFF_KINDS, default: ['holiday', 'personal'],
        help: 'どの日が休日かは「休日・診療日」の条件で決めます（土曜が診療日の施設はそちらで設定）' },
      { key: 'dayFilter', label: '数える日をさらに絞る', type: 'days', help: '例: 日曜と祝日の勤務だけ代休を付けるなら「祝日・施設休日のみ」＋曜日「日」などを組み合わせて、条件を分けて作ります' },
      { key: 'countStart', label: '勤務の開始日（夜勤の入りの日・日勤の日）が休みの日なら数える', type: 'bool', default: true },
      { key: 'countAke', label: '夜勤明けの日が休みの日なら数える', type: 'bool', default: true, help: 'オンなら土曜夜勤は土・日の2日分、金曜夜勤は明けの土曜の1日分' },
      { key: 'unit', label: '数え方', type: 'select', default: 'perDay', options: [
        { value: 'perDay', label: '休みの日1日ごと（土曜夜勤 → 2日分）' },
        { value: 'perShift', label: '勤務1回ごと（入り・明けのどちらかが休みの日なら1回分）' },
      ] },
      { key: 'amount', label: '1日（1回）あたりの代休の日数', type: 'int', min: 1, max: 5, default: 1 },
      { key: 'deadline', label: '代休を取る時期', type: 'select', default: 'monthAny', options: [
        { value: 'monthAny', label: '勤務と同じ月のうち（勤務の前の日でも後の日でもよい）' },
        { value: 'days', label: '勤務の後、決めた日数以内' },
        { value: 'month', label: '勤務と同じ月のうち（勤務の後の日）' },
        { value: 'nextMonth', label: '勤務の翌月末まで' },
      ] },
      { key: 'after', label: '期限の日数（勤務の何日後まで）', type: 'int', min: 1, max: 90, default: 30, showIf: (p) => p.deadline === 'days' },
      { key: 'before', label: '勤務の前に取ってもよい日数', type: 'int', min: 0, max: 60, default: 0, showIf: (p) => p.deadline !== 'monthAny', help: '0 = 勤務の後にだけ取る。例えば 7 にすると、勤務の7日前から代休にできます' },
      { key: 'types', label: '対象の勤務', type: 'types' },
      STAFF_PARAM,
    ],
    summary(p, h) {
      const sel = p.offKinds || [];
      const kinds = OFF_KINDS.filter((k) => sel.includes(k.value) || (k.value === 'holiday' && LEGACY_OFF_KINDS.some((x) => sel.includes(x))))
        .map((k) => k.label.replace(/（.*）/, '')).concat(describeDays(p.dayFilter) ? ['（' + describeDays(p.dayFilter) + 'のみ）'] : []);
      const when = [p.countStart ? '開始日' : '', p.countAke ? '夜勤明けの日' : ''].filter(Boolean).join('・') || '（数える日なし）';
      const any = p.deadline === 'monthAny';
      const dl = any ? '同じ月のうち（勤務の前でも後でもよい）に' : p.deadline === 'month' ? '同じ月のうちに' : p.deadline === 'nextMonth' ? '翌月末までに' : p.after + '日以内に';
      return describeStaff(p.staff, h) + 'の' + describeTypes(p.types) + 'で、' + when + 'が「' + (kinds.join('・') || '（未選択）') + '」なら、' +
        (p.unit === 'perShift' ? '勤務1回' : '1日') + 'につき代休' + p.amount + '日を' + dl + (!any && p.before > 0 ? '（' + p.before + '日前から）' : '') + '入れる';
    },
    /** その職員に必要な代休 [{day, from, to, label}]（1件 = 代休1日。前月・翌月の確定分の勤務も含む） */
    compOffCredits(v, id, p) {
      const s = v.staff(id);
      if (!s || !s.active || !matchStaff(p.staff, s)) return [];
      const dows = Array.isArray(s.workDows) ? s.workDows : [1, 2, 3, 4, 5];
      const kinds = new Set(p.offKinds || []);
      const holiday = kinds.has('holiday') || LEGACY_OFF_KINDS.some((k) => kinds.has(k));
      const isOff = (d) => ((holiday && d.isHoliday) || (kinds.has('personal') && !d.isHoliday && !dows.includes(d.dow))) && matchDay(p.dayFilter, d);
      const out = [], seenDay = new Set();
      const push = (baseDn, d, what) => {
        const any = p.deadline === 'monthAny'; // 同じ月のうちなら、勤務の前でも後でもよい
        const to = any || p.deadline === 'month' ? monthEndNum(d.date, 0) : p.deadline === 'nextMonth' ? monthEndNum(d.date, 1) : baseDn + p.after;
        const from = any ? monthEndNum(d.date, -1) + 1 : p.before > 0 ? baseDn - p.before : baseDn + 1;
        for (let k = 0; k < p.amount; k++) {
          out.push({ day: baseDn, from, to, get label() { return md(d.date) + '（' + DOW_JA[d.dow] + '）の' + what + (p.amount > 1 ? '（' + (k + 1) + '日目）' : ''); } });
        }
      };
      for (const a of v.list(id).slice().sort((x, y) => x.dayNum - y.dayNum)) {
        if (!matchType(p.types, a.type)) continue;
        const hits = [];
        if (p.countStart) { const d = v.dayInfoByNum(a.dayNum); if (isOff(d)) hits.push({ dn: a.dayNum, d, what: TYPE_LABEL[a.type] }); }
        if (p.countAke && v.isOvernight(a.type)) { const d = v.dayInfoByNum(a.dayNum + 1); if (isOff(d)) hits.push({ dn: a.dayNum + 1, d, what: TYPE_LABEL[a.type] + '明け' }); }
        if (p.unit === 'perShift') {
          if (hits.length) { const last = hits[hits.length - 1]; push(last.dn, v.dayInfoByNum(a.dayNum), TYPE_LABEL[a.type]); }
        } else {
          for (const h of hits) { if (!seenDay.has(h.dn)) { seenDay.add(h.dn); push(h.dn, h.d, h.what); } }
        }
      }
      return out.filter((c) => c.day >= v.rangeStart);
    },
    // 割当の探索中は代休がまだ入っていないので、採点（penalty）は持たない。代休の振り分けと完成後のチェックで使う
    finalIssues(v, p) {
      const out = [];
      for (const s of v.staffList) {
        for (const c of v.unmetCompOffCredits(s.id)) {
          if (c.params !== p || c.day > v.monthLast || c.to < v.monthFirst) continue;
          const head = s.name + 'さん ' + c.label + 'の代休が入っていません';
          if (v.compOffMode === 'wish') { out.push({ staffId: s.id, level: 'soft', message: s.name + 'さん ' + c.label + 'の代休の日が、まだ決まっていません（期限 ' + md(v.dateOf(c.to)) + '。職員が「代」で希望日を入れます）' }); continue; }
          if (c.to > v.monthLast) out.push({ staffId: s.id, level: 'soft', message: head + '（期限は' + md(v.dateOf(c.to)) + '。今月内に置けない場合は、翌月の当直表を作るときに入ります）' });
          else out.push({ staffId: s.id, message: head + '（期限 ' + md(v.dateOf(c.to)) + '）' });
        }
      }
      return out;
    },
  });

  register({
    id: 'compOffWindow',
    target: 'compOff',
    name: '代休を取る時期',
    description: '代休を、休日の勤務（休日日勤・休日夜勤）から決めた日数以内の日に取るようにします。',
    example: '代休は休日勤務から14日以内に取る',
    levels: ['hard', 'soft'], defaultLevel: 'hard', defaultWeight: 5,
    params: [
      { key: 'days', label: '日数', type: 'int', min: 1, max: 60, default: 14 },
      { key: 'direction', label: '時期', type: 'select', default: 'after', options: [{ value: 'after', label: '休日勤務の後' }, { value: 'both', label: '休日勤務の前後' }] },
      STAFF_PARAM,
    ],
    summary: (p, h) => describeStaff(p.staff, h) + 'の代休は、休日勤務の' + (p.direction === 'after' ? '後' : '前後') + p.days + '日以内に取る',
    checkCompOff(v, id, date, p) {
      if (!matchStaff(p.staff, v.staff(id))) return [];
      const d = v.dayNum(date);
      const ok = v.holidayWork(id).some((h) => (p.direction === 'after' ? d > h && d - h <= p.days : Math.abs(d - h) <= p.days));
      return ok ? [] : ['休日勤務から' + p.days + '日以内ではない'];
    },
  });

  register({
    id: 'compOffDailyMax',
    target: 'compOff',
    name: '同じ日の代休の人数',
    description: '同じ日に代休を取る人数の上限を決めます。タグで「この係の人どうし」に絞ったり、年休などの「休」の人も数えたりできます。',
    example: '代休は1日1人まで／細胞診の担当者は同じ日に休まない',
    levels: ['hard', 'soft'], defaultLevel: 'hard', defaultWeight: 5,
    params: [
      { key: 'max', label: '上限人数', type: 'int', min: 1, max: 20, default: 1 },
      { key: 'includeLeave', label: '年休の人も人数に含める', type: 'bool', default: true },
      { key: 'staff', label: '数える職員', type: 'staff' },
      { key: 'dayFilter', label: '対象の日', type: 'days' },
    ],
    summary: (p, h) => (describeDays(p.dayFilter) ? describeDays(p.dayFilter) + 'は、' : '') + describeStaff(p.staff, h) + 'のうち同じ日に代休' + (p.includeLeave ? '・年休' : '') + 'の人は' + p.max + '人まで',
    checkCompOff(v, id, date, p) {
      if (!matchStaff(p.staff, v.staff(id)) || !matchDay(p.dayFilter, v.dayInfo(date))) return [];
      const others = new Set(v.compOffOn(date).concat(p.includeLeave ? v.leaveOn(date) : []));
      others.delete(id);
      const n = [...others].filter((o) => v.staff(o) && matchStaff(p.staff, v.staff(o))).length + 1;
      return n > p.max ? ['この日の代休・年休が' + p.max + '人を超える'] : [];
    },
  });

  register({
    id: 'compOffForbid',
    target: 'compOff',
    name: '代休にしない日',
    description: '代休を入れない曜日・日を決めます。「努力目標」にすると「できれば避ける」になります。',
    example: '月曜は代休にしない／学会・監査の日は代休にしない',
    levels: ['hard', 'soft'], defaultLevel: 'hard', defaultWeight: 5,
    params: [
      { key: 'dayFilter', label: '曜日・日の種類', type: 'days' },
      { key: 'dates', label: '日付を指定', type: 'dates', help: '1行に1日。2027-01-15（その日のみ）または 01-15（毎年）' },
      STAFF_PARAM,
    ],
    summary: (p, h) => describeStaff(p.staff, h) + 'は、' + [describeDays(p.dayFilter), (p.dates || []).length ? (p.dates || []).slice(0, 3).join('・') + ((p.dates || []).length > 3 ? ' ほか' : '') : ''].filter(Boolean).join('、') + 'を代休にしない',
    checkCompOff(v, id, date, p) {
      if (!matchStaff(p.staff, v.staff(id))) return [];
      if ((dayFilterSet(p.dayFilter) && matchDay(p.dayFilter, v.dayInfo(date))) || matchDates(p.dates, date)) return ['代休にしない日'];
      return [];
    },
  });

  register({
    id: 'compOffPrefer',
    target: 'compOff',
    name: '代休に向いた日を優先',
    description: '代休にするなら、この日がよい、という希望を設定します（努力目標）。休日の前後にして連休にする、なども選べます。',
    example: '代休はなるべく休日の前後にして連休にする／水曜を優先',
    levels: ['soft'], defaultLevel: 'soft', defaultWeight: 3,
    params: [
      { key: 'adjacentToHoliday', label: '休日の前後の日を優先する（連休にする）', type: 'bool', default: true },
      { key: 'dayFilter', label: '優先する曜日・日の種類', type: 'days' },
      { key: 'dates', label: '優先する日付', type: 'dates' },
      STAFF_PARAM,
    ],
    summary: (p, h) => describeStaff(p.staff, h) + 'の代休は、' + [p.adjacentToHoliday ? '休日の前後' : '', describeDays(p.dayFilter), (p.dates || []).length ? '指定日' : ''].filter(Boolean).join('・') + 'をなるべく優先',
    costCompOff(v, id, date, p) {
      if (!matchStaff(p.staff, v.staff(id))) return 0;
      let c = 0;
      if (p.adjacentToHoliday) {
        const d = v.dayNum(date);
        if (v.isOffDay(id, d - 1) || v.isOffDay(id, d + 1)) c -= 1;
      }
      if (dayFilterSet(p.dayFilter) && matchDay(p.dayFilter, v.dayInfo(date))) c -= 1;
      if (matchDates(p.dates, date)) c -= 1;
      return c;
    },
  });


  // =====================================================================
  // 日勤の必要人数（部門ごと）
  // =====================================================================

  register({
    id: 'dayStaffMin',
    name: '日勤の必要人数',
    description: '部門（タグ）ごとに、日中に勤務している人の最低人数を決めます。夜勤の入り・明け、代休、年休で日勤が足りなくなる日を避けます。夜勤の割当と代休の振り分けの両方で守ります。',
    example: '病理は平日の日勤に2人以上／生化学は平日3人以上・土曜は1人以上',
    levels: ['hard', 'soft'], defaultLevel: 'hard', defaultWeight: 8,
    params: [
      { key: 'staff', label: '部門（数える職員）', type: 'staff', default: { mode: 'tags', tags: [], ids: [] } },
      { key: 'min', label: '必要人数', type: 'int', min: 1, max: 50, default: 1 },
      { key: 'dayFilter', label: '対象の日', type: 'days', default: { kind: 'weekday', dows: [] } },
    ],
    summary: (p, h) => (describeDays(p.dayFilter) || '毎日') + 'は、' + describeStaff(p.staff, h) + 'の日勤を' + p.min + '人以上にする',
    _present(v, p, dn, excludeId) {
      let n = 0;
      for (const s of v.staffList) {
        if (s.id === excludeId || !s.active || !matchStaff(p.staff, s)) continue;
        if (v.onDayShift(s.id, dn)) n++;
      }
      return n;
    },
    _short(v, p, dn, id) {
      // id がその日の日勤から抜けたときに不足するか（もともと日勤でなければ影響なし）
      if (staffSelEmpty(p.staff)) return false;
      if (dn < v.monthFirst || dn > v.monthLast) return false;
      if (!matchDay(p.dayFilter, v.dayInfo(v.dateOf(dn)))) return false;
      if (!v.onDayShift(id, dn)) return false;
      return this._present(v, p, dn, id) < p.min;
    },
    check(v, id, slot, p) {
      if (!matchStaff(p.staff, v.staff(id)) || !v.isOvernight(slot.type)) return [];
      const lost = v.ctx.settings.nightStartDayWork ? [slot.dayNum + 1] : [slot.dayNum, slot.dayNum + 1];
      for (const dn of lost) {
        if (this._short(v, p, dn, id)) return [md(v.dateOf(dn)) + 'の日勤（' + describeStaff(p.staff, v) + '）が' + p.min + '人を下回る'];
      }
      return [];
    },
    checkInValidate: false,
    checkCompOff(v, id, date, p) {
      if (!matchStaff(p.staff, v.staff(id))) return [];
      return this._short(v, p, v.dayNum(date), id) ? ['この日の日勤（' + describeStaff(p.staff, v) + '）が' + p.min + '人を下回る'] : [];
    },
    _shortDays(v, p) {
      const out = [];
      if (staffSelEmpty(p.staff)) return out; // 対象が未選択の条件は使わない
      for (const day of v.days) {
        if (!matchDay(p.dayFilter, day)) continue;
        const n = this._present(v, p, v.dayNum(day.date), null);
        if (n < p.min) out.push({ day, n });
      }
      return out;
    },
    penalty(v, p) { return this._shortDays(v, p).reduce((a, x) => a + (p.min - x.n), 0); },
    finalIssues(v, p) {
      return this._shortDays(v, p).map((x) => ({ date: x.day.date, message: md(x.day.date) + '（' + x.day.dowLabel + '）の日勤（' + describeStaff(p.staff, v) + '）が' + x.n + '人（必要' + p.min + '人）' }));
    },
  });

  function sumSqDev(values) {
    if (values.length === 0) return 0;
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    return values.reduce((a, x) => a + (x - mean) * (x - mean), 0);
  }

  return {
    SHIFT_TYPES, TYPE_IDS, TYPE_LABEL, DOW_JA,
    setTypeLabels, register, get, list, createRule, fillParams, ruleName, summarize,
    matchStaff, staffSelEmpty, matchType, matchDay, matchDates, describeStaff, describeTypes, describeDays, unmetCompOffCredits,
  };
});
