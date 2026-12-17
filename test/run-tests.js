// 実行: node test/run-tests.js
'use strict';
const assert = require('assert');
const H = require('../js/holidays.js');
const S = require('../js/scheduler.js');
const R = require('../js/rules.js');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ok  ' + name); }
  catch (e) { console.error('  NG  ' + name + '\n      ' + e.message); process.exitCode = 1; }
}

console.log('祝日');
test('2025年の祝日（振替休日を含む）', () => {
  const got = H.listHolidays(2025).map((h) => h.date.slice(5) + ' ' + h.name);
  assert.deepStrictEqual(got, [
    '01-01 元日', '01-13 成人の日', '02-11 建国記念の日', '02-23 天皇誕生日', '02-24 振替休日',
    '03-20 春分の日', '04-29 昭和の日', '05-03 憲法記念日', '05-04 みどりの日', '05-05 こどもの日',
    '05-06 振替休日', '07-21 海の日', '08-11 山の日', '09-15 敬老の日', '09-23 秋分の日',
    '10-13 スポーツの日', '11-03 文化の日', '11-23 勤労感謝の日', '11-24 振替休日',
  ]);
});
test('2026年: 5/6振替休日と9/22国民の休日', () => {
  assert.strictEqual(H.getHolidayName('2026-05-06'), '振替休日');
  assert.strictEqual(H.getHolidayName('2026-09-21'), '敬老の日');
  assert.strictEqual(H.getHolidayName('2026-09-22'), '国民の休日');
  assert.strictEqual(H.getHolidayName('2026-09-23'), '秋分の日');
  assert.strictEqual(H.getHolidayName('2026-03-20'), '春分の日');
});
test('2020・2021年の五輪特例', () => {
  assert.strictEqual(H.getHolidayName('2020-07-24'), 'スポーツの日');
  assert.strictEqual(H.getHolidayName('2021-08-08'), '山の日');
  assert.strictEqual(H.getHolidayName('2021-08-09'), '振替休日');
  assert.strictEqual(H.getHolidayName('2021-10-11'), '');
});

// ---- 当直割当 ----
function makeStaff(n, opts) {
  return Array.from({ length: n }, (_, i) => Object.assign({
    id: 'p' + i, name: '職員' + i, active: true, maxPerMonth: null,
    types: { weekdayNight: true, holidayDay: true, holidayNight: true },
  }, opts && opts(i)));
}
function baseInput(extra) {
  return Object.assign({ year: 2026, month: 12, staff: makeStaff(12), settings: { cumulativeScope: 'none', compOffMode: 'auto' } }, extra);
}
function withRules(extraRules, base) {
  return S.defaultRules({}).concat(extraRules.map(([type, o]) => R.createRule(type, o)));
}
function countBy(assignments, pred) { return Object.entries(assignments).filter(([k, id]) => pred(k.split('|')[0], k.split('|')[1], id)).length; }

console.log('割当');
test('2026年12月: 土日祝の枠と平日の枠が正しく作られる', () => {
  const slots = S.buildSlots(2026, 12, S.defaultSettings());
  // 2026年12月: 31日, 土日 = 8日分(5,6,12,13,19,20,26,27) ※祝日なし
  assert.strictEqual(slots.filter((s) => s.type === 'weekdayNight').length, 23);
  assert.strictEqual(slots.filter((s) => s.type === 'holidayDay').length, 8);
  assert.strictEqual(slots.filter((s) => s.type === 'holidayNight').length, 8);
});
test('施設独自の休日（毎年 12-29〜）が休日扱いになる', () => {
  const settings = Object.assign(S.defaultSettings(), { customHolidays: [{ date: '12-29', name: '年末年始' }, { date: '12-30', name: '年末年始' }] });
  const day = S.classifyDay('2026-12-29', settings);
  assert.strictEqual(day.isHoliday, true);
  assert.strictEqual(day.custom, '年末年始');
});

test('全枠が埋まり、必須条件違反がない', () => {
  const input = baseInput();
  const r = S.generate(input, { seed: 1 });
  assert.strictEqual(r.unfilled.length, 0);
  const v = S.validate(Object.assign({}, input, { assignments: r.assignments, compOff: r.compOff }));
  assert.deepStrictEqual(v.issues.filter((i) => i.level === 'error' || i.level === 'warn'), []);
});

test('月の夜勤の回数（平日＋休日）・休日日勤・休日夜勤の回数が均等（差が1以内）', () => {
  const input = baseInput();
  const r = S.generate(input, { seed: 2 });
  const v = S.validate(Object.assign({}, input, { assignments: r.assignments }));
  const groups = { 夜勤: ['weekdayNight', 'holidayNight'], 休日日勤: ['holidayDay'], 休日夜勤: ['holidayNight'] };
  for (const [name, types] of Object.entries(groups)) {
    const c = Object.values(v.counts).map((x) => types.reduce((a, t) => a + x[t], 0));
    assert.ok(Math.max(...c) - Math.min(...c) <= 1, name + ': ' + c.join(','));
  }
});
test('初期の条件: 夜勤は週（月〜日）1回まで・休日日勤は月1回まで', () => {
  const input = baseInput();
  const r = S.generate(input, { seed: 3 });
  assert.strictEqual(r.unfilled.length, 0);
  const v = S.validate(Object.assign({}, input, { assignments: r.assignments, compOff: r.compOff }));
  assert.deepStrictEqual(v.issues.filter((i) => i.level === 'error').map((i) => i.message), []);
  const byStaff = {};
  for (const [k, id] of Object.entries(r.assignments)) (byStaff[id] = byStaff[id] || []).push(k.split('|'));
  for (const [id, list] of Object.entries(byStaff)) {
    assert.ok(list.filter(([, t]) => t === 'holidayDay').length <= 1, id + ' 休日日勤');
    const weeks = {};
    for (const [d, t] of list) {
      if (t === 'holidayDay') continue;
      const dn = S.toDayNum(d), w = dn - ((((dn + 4) % 7) - 1 + 7) % 7);
      weeks[w] = (weeks[w] || 0) + 1;
      assert.ok(weeks[w] <= 1, id + ' ' + d + ' の週に夜勤2回');
    }
  }
});
test('週の上限は、既定ではその月の勤務だけ数える（前月 11/30 の夜勤は数えない）', () => {
  const v = S.validate(baseInput({ external: [{ date: '2026-11-30', type: 'weekdayNight', staffId: 'p0' }], assignments: { '2026-12-02|weekdayNight': 'p0' } }));
  assert.ok(!v.issues.some((i) => /週（.*）の上限/.test(i.message)), JSON.stringify(v.issues.filter((i) => i.level === 'error')));
  // その月の中で同じ週に2回なら違反
  const v2 = S.validate(baseInput({ assignments: { '2026-12-01|weekdayNight': 'p0', '2026-12-03|weekdayNight': 'p0' } }));
  assert.ok(v2.issues.some((i) => i.level === 'error' && /週（11\/30〜12\/6）の上限/.test(i.message)));
});
test('「前月・翌月の勤務表の勤務も数える」にすると、週の上限は前月の勤務も数え、手で入れた違反は検出される', () => {
  // 2026-12-01(火)。前月 11/30(月) に夜勤済みなら、同じ週の 12/2 の夜勤は違反
  const rules = S.defaultRules({}).map((r) => (r.type === 'windowMax' && r.params.period === 'week' ? Object.assign(r, { params: Object.assign({}, r.params, { crossMonth: 'yes' }) }) : r));
  const input = baseInput({ rules, external: [{ date: '2026-11-30', type: 'weekdayNight', staffId: 'p0' }], assignments: { '2026-12-02|weekdayNight': 'p0' } });
  const v = S.validate(input);
  assert.ok(v.issues.some((i) => i.level === 'error' && /週（11\/30〜12\/6）の上限/.test(i.message) && i.message.includes('11/30［前月の勤務表］')), JSON.stringify(v.issues.filter((i) => i.level !== 'warn')));
  const ok = S.validate(baseInput({ rules, external: [{ date: '2026-11-29', type: 'holidayNight', staffId: 'p0' }], assignments: { '2026-12-02|weekdayNight': 'p0' } }));
  assert.ok(!ok.issues.some((i) => /週（.*）の上限/.test(i.message)));
});
test('上限は条件で変えられる（夜勤 週2回・休日日勤 月2回）', () => {
  const rules = S.defaultRules({}).map((r) => (r.type === 'windowMax' ? Object.assign(r, { params: Object.assign({}, r.params, { max: 2 }) }) : r));
  const staff = makeStaff(5);
  const r = S.generate(baseInput({ staff, rules }), { seed: 4 });
  const v = S.validate(baseInput({ staff, rules, assignments: r.assignments }));
  assert.ok(Object.values(v.counts).some((c) => c.holidayDay === 2), JSON.stringify(v.counts));
  assert.ok(!v.issues.some((i) => i.level === 'error' && /週の上限|月の上限/.test(i.message)));
});

test('不可日・対象外区分・月上限が守られる', () => {
  const staff = makeStaff(10, (i) => i === 0 ? { types: { weekdayNight: true, holidayDay: false, holidayNight: false } }
    : i === 1 ? { maxPerMonth: 1 } : {});
  const unavailable = { p2: ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'] };
  const input = baseInput({ staff, unavailable });
  const r = S.generate(input, { seed: 3 });
  for (const [key, id] of Object.entries(r.assignments)) {
    const [date, type] = key.split('|');
    if (id === 'p0') assert.strictEqual(type, 'weekdayNight');
    if (id === 'p2') assert.ok(!unavailable.p2.includes(date), 'p2 が不可日に入っている: ' + date);
  }
  assert.ok(Object.values(r.assignments).filter((id) => id === 'p1').length <= 1);
});

test('勤務間隔（前後2日空ける）が守られる', () => {
  const input = baseInput({ settings: { cumulativeScope: 'none', compOffMode: 'auto', restDays: 2 } });
  const r = S.generate(input, { seed: 4 });
  assert.strictEqual(r.unfilled.length, 0);
  const byStaff = {};
  for (const [key, id] of Object.entries(r.assignments)) (byStaff[id] = byStaff[id] || []).push(S.toDayNum(key.split('|')[0]));
  for (const days of Object.values(byStaff)) {
    days.sort((a, b) => a - b);
    for (let i = 1; i < days.length; i++) assert.ok(days[i] - days[i - 1] > 2);
  }
});

test('前月末の勤務も間隔チェックに使われる', () => {
  const input = baseInput({ external: [{ date: '2026-11-30', type: 'weekdayNight', staffId: 'p0' }] });
  const r = S.generate(input, { seed: 5 });
  assert.notStrictEqual(r.assignments['2026-12-01|weekdayNight'], 'p0');
});

test('ロックした枠は維持される', () => {
  const input = baseInput({ assignments: { '2026-12-01|weekdayNight': 'p7' }, locks: { '2026-12-01|weekdayNight': true } });
  const r = S.generate(input, { seed: 6 });
  assert.strictEqual(r.assignments['2026-12-01|weekdayNight'], 'p7');
});

test('累計回数が少ない人が多めに割り当てられる', () => {
  const priorCounts = {};
  for (let i = 0; i < 10; i++) priorCounts['p' + i] = { weekdayNight: i === 0 ? 0 : 6, holidayDay: 2, holidayNight: 2 };
  // 「そろえる期間」を基本設定の累計に従う設定にする
  const rules = S.defaultRules({}).map((r) => (r.type === 'balance' ? Object.assign(r, { params: Object.assign({}, r.params, { scope: 'setting' }) }) : r))
    .concat([R.createRule('balance', { weight: 10, params: { mode: 'perType', scope: 'setting' } })]);
  const input = baseInput({ priorCounts, rules });
  const r = S.generate(input, { seed: 7 });
  const v = S.validate(Object.assign({}, input, { assignments: r.assignments }));
  const others = Object.entries(v.counts).filter(([id]) => id !== 'p0').map(([, c]) => c.weekdayNight);
  assert.ok(v.counts.p0.weekdayNight > Math.max(...others), 'p0=' + v.counts.p0.weekdayNight + ' others=' + others);
});

test('人手不足のときは未割当として理由を返す', () => {
  const input = baseInput({ staff: makeStaff(2) });
  const r = S.generate(input, { seed: 8, iterations: 5 });
  assert.ok(r.unfilled.length > 0);
  assert.ok(r.unfilled[0].reason.includes('条件外'));
});

test('validate が手動の違反を検出する', () => {
  const input = baseInput({
    assignments: { '2026-12-01|weekdayNight': 'p0', '2026-12-02|weekdayNight': 'p0' },
    unavailable: { p0: ['2026-12-01'] },
  });
  const v = S.validate(input);
  const msgs = v.issues.filter((i) => i.staffId === 'p0').map((i) => i.message).join(' / ');
  assert.ok(msgs.includes('不可日'), msgs);
  assert.ok(msgs.includes('間隔'), msgs);
});


console.log('条件エンジン');
test('入れない日・勤務: タグ「新人」は休日当直に入らない', () => {
  const staff = makeStaff(12, (i) => (i < 3 ? { tags: ['新人'] } : {}));
  const rules = withRules([['forbid', { params: { staff: { mode: 'tags', tags: ['新人'] }, types: ['holidayNight'] } }]]);
  const r = S.generate(baseInput({ staff, rules }), { seed: 11 });
  assert.strictEqual(r.unfilled.length, 0);
  assert.strictEqual(countBy(r.assignments, (d, t, id) => t === 'holidayNight' && ['p0', 'p1', 'p2'].includes(id)), 0);
});
test('入れない日・勤務: 毎週水曜は入らない（個人指定）', () => {
  const rules = withRules([['forbid', { params: { staff: { mode: 'staff', ids: ['p4'] }, dayFilter: { kind: 'any', dows: [3] } } }]]);
  const r = S.generate(baseInput({ rules }), { seed: 12 });
  assert.strictEqual(countBy(r.assignments, (d, t, id) => id === 'p4' && new Date(d + 'T00:00:00Z').getUTCDay() === 3), 0);
});
test('回数の上限: 休日の勤務は月1回まで', () => {
  const rules = withRules([['windowMax', { params: { max: 1, period: 'month', dayFilter: { kind: 'holiday', dows: [] } } }]]);
  const staff = makeStaff(16);
  const r = S.generate(baseInput({ staff, rules }), { seed: 13 });
  for (const p of staff) assert.ok(countBy(r.assignments, (d, t, id) => id === p.id && t !== 'weekdayNight') <= 1, p.id);
});
test('組み合わせの禁止: 新人どうしを同じ日にしない', () => {
  const staff = makeStaff(10, (i) => (i < 4 ? { tags: ['新人'] } : {}));
  const sel = { mode: 'tags', tags: ['新人'] };
  const rules = withRules([['pairApart', { params: { staffA: sel, staffB: sel, days: 0 } }]]);
  const r = S.generate(baseInput({ staff, rules }), { seed: 14 });
  const byDate = {};
  for (const [k, id] of Object.entries(r.assignments)) if (['p0', 'p1', 'p2', 'p3'].includes(id)) (byDate[k.split('|')[0]] = byDate[k.split('|')[0]] || []).push(id);
  for (const ids of Object.values(byDate)) assert.ok(ids.length <= 1, JSON.stringify(byDate));
});
test('その日に必要な人: 休日は日直・当直のどちらかに経験者', () => {
  const staff = makeStaff(10, (i) => (i < 3 ? { tags: ['経験者'] } : {}));
  const rules = withRules([['dayCoverage', { params: { staff: { mode: 'tags', tags: ['経験者'] }, min: 1, dayFilter: { kind: 'holiday', dows: [] } } }]]);
  const input = baseInput({ staff, rules });
  const r = S.generate(input, { seed: 15 });
  const v = S.validate(Object.assign({}, input, { assignments: r.assignments, compOff: r.compOff }));
  assert.deepStrictEqual(v.issues.filter((i) => i.level === 'error'), []);
});
test('回数の下限（努力目標）: 指定した人が月5回以上', () => {
  const rules = withRules([['minCount', { params: { min: 5, staff: { mode: 'staff', ids: ['p9'] } }, weight: 100 }]]);
  const r = S.generate(baseInput({ rules }), { seed: 16 });
  const n = countBy(r.assignments, (d, t, id) => id === 'p9');
  assert.ok(n >= 5, 'p9=' + n);
});
test('無効にした条件は使われない', () => {
  const rules = withRules([['forbid', { enabled: false, params: { staff: { mode: 'all' } } }]]);
  const r = S.generate(baseInput({ rules }), { seed: 17 });
  assert.strictEqual(r.unfilled.length, 0);
});

console.log('連続勤務と代休');
// 3人で休日を回す → 平日勤務と休日勤務がつながり、7日以上の連続勤務が必ず発生する
// 土曜の休日当直 → 日曜が当直明け（勤務日に数える）→ 月〜日の7日連続になり、代休が必要になる
function compOffInput(extraRules, extra) {
  const staff = makeStaff(4);
  const rules = S.defaultRules({}).map((r) => (r.type === 'consecutiveWork' ? Object.assign(r, { params: Object.assign({}, r.params, { countPostNight: true }) }) : r))
    .concat((extraRules || []).map(([t, o]) => R.createRule(t, o)));
  return baseInput(Object.assign({ staff, rules, settings: { cumulativeScope: 'none', compOffMode: 'auto', enabledTypes: { weekdayNight: false, holidayDay: false, holidayNight: true } } }, extra));
}
function maxRun(input, r, id) {
  // validate の finalIssues で連続勤務違反がないことを見る代わりに、日ごとに勤務を再計算
  const v = S.validate(Object.assign({}, input, { assignments: r.assignments, compOff: r.compOff }));
  return v.issues.filter((i) => i.ruleName === '連続勤務の上限' && (!id || i.staffId === id));
}
test('7日以上の連続勤務には代休が自動で入り、違反が残らない', () => {
  const input = compOffInput();
  const r = S.generate(input, { seed: 21 });
  const total = Object.values(r.compOff).reduce((a, l) => a + l.length, 0);
  assert.ok(total > 0, '代休が入っていない');
  assert.deepStrictEqual(maxRun(input, r), []);
  // 代休は通常の出勤日（平日）に入り、その日に日直はない
  for (const [id, list] of Object.entries(r.compOff)) for (const c of list) {
    const day = S.classifyDay(c.date, S.defaultSettings());
    assert.ok(!day.isHoliday, c.date);
    assert.ok(!Object.entries(r.assignments).some(([k, who]) => who === id && k.startsWith(c.date)));
    assert.strictEqual(c.auto, true);
  }
});
test('代休の条件: 同じ日の代休は1人まで・月曜は代休にしない が守られる', () => {
  const input = compOffInput([
    ['compOffDailyMax', { params: { max: 1 } }],
    ['compOffForbid', { params: { dayFilter: { kind: 'any', dows: [1] } } }],
  ]);
  const r = S.generate(input, { seed: 22 });
  const perDay = {};
  for (const list of Object.values(r.compOff)) for (const c of list) {
    perDay[c.date] = (perDay[c.date] || 0) + 1;
    assert.notStrictEqual(new Date(c.date + 'T00:00:00Z').getUTCDay(), 1, '月曜に代休: ' + c.date);
  }
  for (const [d, n] of Object.entries(perDay)) assert.ok(n <= 1, d + ' に ' + n + '人');
  const v = S.validate(Object.assign({}, input, { assignments: r.assignments, compOff: r.compOff }));
  assert.deepStrictEqual(v.issues.filter((i) => i.level === 'error' && i.compOffDate), []);
});
test('代休の条件: 休日勤務から7日以内', () => {
  const input = compOffInput([['compOffWindow', { params: { days: 7, direction: 'after' } }]]);
  const r = S.generate(input, { seed: 23 });
  for (const [id, list] of Object.entries(r.compOff)) for (const c of list) {
    const d = S.toDayNum(c.date);
    const ok = Object.entries(r.assignments).some(([k, who]) => who === id && d - S.toDayNum(k.split('|')[0]) > 0 && d - S.toDayNum(k.split('|')[0]) <= 7);
    assert.ok(ok, id + ' ' + c.date);
  }
});
test('「休」の日は当直に入らず、勤務日にも数えない', () => {
  const input = compOffInput([], { leave: { p0: ['2026-12-05', '2026-12-06'] } });
  const r = S.generate(input, { seed: 24 });
  assert.notStrictEqual(r.assignments['2026-12-05|holidayNight'], 'p0');
  assert.notStrictEqual(r.assignments['2026-12-06|holidayNight'], 'p0');
});
test('代休で解消しない設定なら、連続勤務になる日直そのものを入れない', () => {
  const staff = makeStaff(10);
  // 休日勤務の代休も外して、連続勤務の条件だけで判定する
  const rules = S.defaultRules({}).filter((r) => r.type !== 'holidayCompOff')
    .map((r) => (r.type === 'consecutiveWork' ? Object.assign(r, { params: Object.assign({}, r.params, { autoCompOff: false }) }) : r));
  const input = baseInput({ staff, rules, settings: { cumulativeScope: 'none', compOffMode: 'auto', enabledTypes: { weekdayNight: false, holidayDay: true, holidayNight: false } } });
  const r = S.generate(input, { seed: 25 });
  assert.deepStrictEqual(r.compOff, {});
  assert.deepStrictEqual(maxRun(input, r), []);
});
test('手動の代休は再計算で消えない・当直を手で変えたら代休を入れ直せる', () => {
  const input = compOffInput();
  const r = S.generate(input, { seed: 26 });
  const manual = { p0: [{ date: '2026-12-16', auto: false }] };
  const rc = S.recomputeCompOffs(Object.assign({}, input, { assignments: r.assignments, compOff: manual }));
  assert.ok(rc.compOff.p0.some((c) => c.date === '2026-12-16' && c.auto === false));
});
test('当直明けを勤務日に数える設定', () => {
  const rules = S.defaultRules({}).map((r) => (r.type === 'consecutiveWork' ? Object.assign(r, { params: Object.assign({}, r.params, { countPostNight: true }) }) : r));
  const input = baseInput({ staff: makeStaff(5), rules });
  const r = S.generate(input, { seed: 27 });
  assert.deepStrictEqual(maxRun(Object.assign({}, input), r), []);
});

test('月をまたぐ連続勤務は、翌月の作成時に翌月の日へ代休が入る', () => {
  const jan = compOffInput([], { year: 2027, month: 1 });
  const rj = S.generate(jan, { seed: 31 });
  const vj = S.validate(Object.assign({}, jan, { assignments: rj.assignments, compOff: rj.compOff }));
  const crossing = vj.issues.filter((i) => i.ruleName === '連続勤務の上限');
  assert.ok(crossing.every((i) => i.level === 'soft'), '1月に必須違反が残っている');
  const external = Object.entries(rj.assignments).map(([k, id]) => ({ date: k.split('|')[0], type: k.split('|')[1], staffId: id }));
  const compOffJan = {};
  for (const [id, l] of Object.entries(rj.compOff)) compOffJan[id] = l.map((c) => ({ date: c.date, auto: false }));
  const feb = compOffInput([], { year: 2027, month: 2, external, compOff: compOffJan });
  const rf = S.generate(feb, { seed: 32 });
  const vf = S.validate(Object.assign({}, feb, { assignments: rf.assignments, compOff: Object.fromEntries(Object.keys(compOffJan).concat(Object.keys(rf.compOff)).map((id) => [id, (compOffJan[id] || []).concat(rf.compOff[id] || [])])) }));
  const errs = vf.issues.filter((i) => i.level === 'error');
  assert.deepStrictEqual(errs, []);
  if (crossing.length) {
    const who = crossing[0].staffId;
    assert.ok((rf.compOff[who] || []).some((c) => c.date <= '2027-02-07'), who + ' に2月初めの代休がない');
  }
});

console.log('勤務時間・夜勤明け');
function overlaps(assignments) {
  // 夜勤(16:30-翌9:30)の翌日に休日日勤(8:30-)、同じ日の休日日勤(-17:15)と夜勤(16:30-) は1人では不可能
  const bad = [];
  const byStaff = {};
  for (const [k, id] of Object.entries(assignments)) (byStaff[id] = byStaff[id] || []).push(k.split('|'));
  for (const [id, list] of Object.entries(byStaff)) for (const [d1, t1] of list) for (const [d2, t2] of list) {
    if (d1 === d2 && t1 === t2) continue;
    const next = S.fromDayNum(S.toDayNum(d1) + 1);
    if (t1 !== 'holidayDay' && d2 === next && t2 === 'holidayDay') bad.push(id + ' ' + d1 + t1 + '→' + d2 + t2);
    if (d1 === d2 && t1 === 'holidayDay' && t2 === 'holidayNight') bad.push(id + ' ' + d1);
  }
  return bad;
}
test('勤務間隔の条件を外しても、夜勤明けと休日日勤・同日の日勤と夜勤は重ならない', () => {
  const rules = S.defaultRules({}).filter((r) => r.type !== 'restInterval' && r.type !== 'sameDay');
  const r = S.generate(baseInput({ staff: makeStaff(6), rules }), { seed: 41 });
  assert.deepStrictEqual(overlaps(r.assignments), []);
});
test('時間を変えて重ならなくすれば、同じ日の日勤→夜勤も可能になる', () => {
  const settings = { cumulativeScope: 'none', shiftDefs: { holidayDay: { label: '休日日勤', start: '08:30', end: '16:30' } } };
  const input = baseInput({ settings, rules: S.defaultRules({}).filter((r) => r.type !== 'sameDay') });
  const v = S.validate(Object.assign({}, input, { assignments: { '2026-12-05|holidayDay': 'p0', '2026-12-05|holidayNight': 'p0' } }));
  assert.ok(!v.issues.some((i) => i.message.includes('重なる')));
  const v2 = S.validate(Object.assign({}, baseInput({ rules: S.defaultRules({}).filter((r) => r.type !== 'sameDay') }), { assignments: { '2026-12-05|holidayDay': 'p0', '2026-12-05|holidayNight': 'p0' } }));
  assert.ok(v2.issues.some((i) => i.message.includes('重なる')));
});
test('個人別勤務表: 夜勤入り・明け・日勤・休日日勤・代休が区別される', () => {
  const input = baseInput({
    assignments: { '2026-12-01|weekdayNight': 'p0', '2026-12-05|holidayDay': 'p1', '2026-12-05|holidayNight': 'p0' },
    compOff: { p1: [{ date: '2026-12-08', auto: false }] }, leave: { p2: ['2026-12-03'] },
  });
  const ps = S.personalSchedule(input);
  const row = (id) => ps.rows.find((r) => r.staffId === id).cells;
  const at = (id, d) => row(id)[d - 1].codes.join(',');
  assert.strictEqual(at('p0', 1), 'nightIn');      // 火: 夜勤入り（日中の日勤なし）
  assert.strictEqual(at('p0', 2), 'ake');          // 水: 明け
  assert.strictEqual(at('p0', 3), 'day');          // 木: 日勤
  assert.strictEqual(at('p0', 5), 'nightIn');      // 土: 休日夜勤入り
  assert.strictEqual(at('p0', 6), 'ake');          // 日: 明け
  assert.strictEqual(at('p1', 5), 'holidayDay');   // 土: 休日日勤
  assert.strictEqual(at('p1', 6), 'off');          // 日: 休み
  assert.strictEqual(at('p1', 8), 'compOff');      // 火: 代休
  assert.strictEqual(at('p2', 3), 'leave');        // 木: 休
  const s2 = S.personalSchedule(Object.assign({}, input, { settings: { cumulativeScope: 'none', compOffMode: 'auto', nightStartDayWork: true } }));
  assert.strictEqual(s2.rows[0].cells[0].codes.join(','), 'day,nightIn');
});
test('代休は夜勤明けの日には入らない', () => {
  const r = S.generate(baseInput({ staff: makeStaff(5) }), { seed: 42 });
  for (const [id, list] of Object.entries(r.compOff)) for (const c of list) {
    const prev = S.fromDayNum(S.toDayNum(c.date) - 1);
    assert.ok(!['weekdayNight', 'holidayNight'].some((t) => r.assignments[prev + '|' + t] === id), id + ' ' + c.date + ' は明け');
  }
});

console.log('日勤の必要人数（部門ごと）');
function deptInput(extraRules, extra) {
  // 病理3人・生化学9人。全員が夜勤に入る（年末年始で休日の枠が増えるため12人）
  const staff = makeStaff(12, (i) => ({ tags: [i < 3 ? '病理' : '生化学'] }));
  const rules = S.defaultRules({}).concat(extraRules.map(([t, o]) => R.createRule(t, o)));
  return baseInput(Object.assign({ staff, rules }, extra));
}
function dayCounts(input, r, tag) {
  const ps = S.personalSchedule(Object.assign({}, input, { assignments: r.assignments, compOff: r.compOff }));
  return ps.days.map((d, i) => ({ d, n: ps.rows.filter((row) => input.staff.find((p) => p.id === row.staffId).tags.includes(tag) && row.cells[i].codes.some((c) => c === 'day' || c === 'holidayDay')).length }));
}
test('病理は平日の日勤2人以上: 夜勤の入り・明けと代休を考慮して守られる', () => {
  const input = deptInput([['dayStaffMin', { params: { staff: { mode: 'tags', tags: ['病理'] }, min: 2, dayFilter: { kind: 'weekday', dows: [] } } }]]);
  const r = S.generate(input, { seed: 51 });
  assert.strictEqual(r.unfilled.length, 0);
  const short = dayCounts(input, r, '病理').filter((x) => !x.d.isHoliday && x.n < 2);
  assert.deepStrictEqual(short.map((x) => x.d.date + ':' + x.n), []);
  const v = S.validate(Object.assign({}, input, { assignments: r.assignments, compOff: r.compOff }));
  assert.deepStrictEqual(v.issues.filter((i) => i.level === 'error'), []);
});
test('新人だけにしない（病理のKP p0・p1 のうち1人が日勤）と、部署の最低人数（病理2人）を同時に守る', () => {
  const rules = [
    ['dayStaffMin', { params: { staff: { mode: 'tags', tags: ['病理'] }, min: 2, dayFilter: { kind: 'weekday', dows: [] } } }],
    ['dayStaffMin', { params: { staff: { mode: 'deptLeaders', depts: ['dp'] }, min: 1, dayFilter: { kind: 'weekday', dows: [] } } }],
  ];
  const staff = makeStaff(12, (i) => ({ tags: [i < 3 ? '病理' : '生化学'], dept: i < 3 || i === 5 ? 'dp' : 'dc', leader: i <= 1 || i === 5 ? true : undefined }));
  for (const seed of [61, 62, 63]) {
    const input = deptInput(rules, { staff });
    const r = S.generate(input, { seed });
    assert.strictEqual(r.unfilled.length, 0, 'seed ' + seed);
    const ps = S.personalSchedule(Object.assign({}, input, { assignments: r.assignments, compOff: r.compOff }));
    const on = (id, i) => ps.rows.find((row) => row.staffId === id).cells[i].codes.includes('day');
    ps.days.forEach((d, i) => {
      if (d.isHoliday) return;
      assert.ok(on('p0', i) || on('p1', i) || on('p5', i), 'seed ' + seed + ' ' + d.date + ' KPなし');
      assert.ok(['p0', 'p1', 'p2'].filter((id) => on(id, i)).length >= 2, 'seed ' + seed + ' ' + d.date + ' 病理不足');
    });
    // p0・p1 も夜勤に入れる（条件のせいで夜勤から外れきらない）
    const nights = (id) => Object.entries(r.assignments).filter(([k, x]) => x === id && /Night$/.test(k)).length;
    assert.ok(nights('p0') + nights('p1') > 0, 'seed ' + seed);
  }
});
test('部署のKP（deptLeaders）: 部署が合い、KPの印がある職員だけを数える', () => {
  const sel = { mode: 'deptLeaders', depts: ['dp'] };
  assert.strictEqual(R.matchStaff(sel, { dept: 'dp', leader: true }), true);
  assert.strictEqual(R.matchStaff(sel, { dept: 'dp' }), false);
  assert.strictEqual(R.matchStaff(sel, { dept: 'dc', leader: true }), false);
  assert.strictEqual(R.describeStaff(sel, { deptName: () => '病理' }), '病理のKP');
});
test('施設で作ったマスタの項目で職員を選べる（どれか1つでも持っていれば対象）', () => {
  const sel = { mode: 'master', items: ['mq:c', 'mq:t'] };
  assert.strictEqual(R.matchStaff(sel, { attrs: { mq: ['c'] } }), true);
  assert.strictEqual(R.matchStaff(sel, { attrs: { mq: ['x', 't'] } }), true);
  assert.strictEqual(R.matchStaff(sel, { attrs: { mx: ['c'] } }), false);
  assert.strictEqual(R.matchStaff(sel, {}), false);
  const masters = [{ id: 'mq', name: '資格', items: [{ id: 'c', name: '細胞検査士' }, { id: 't', name: '認定輸血' }] }];
  assert.strictEqual(R.describeStaff(sel, { masterItemName: (k) => S.masterItemName(masters, k) }), '細胞検査士・認定輸血の職員');
});
test('マスタの項目（細胞検査士）を平日の日勤に1人以上', () => {
  const staff = makeStaff(12, (i) => ({ attrs: i === 2 || i === 7 ? { mq: ['c'] } : {} }));
  const input = deptInput([['dayStaffMin', { params: { staff: { mode: 'master', items: ['mq:c'] }, min: 1, dayFilter: { kind: 'weekday', dows: [] } } }]], { staff });
  for (const seed of [71, 72]) {
    const r = S.generate(input, { seed });
    const ps = S.personalSchedule(Object.assign({}, input, { assignments: r.assignments, compOff: r.compOff }));
    const on = (id, i) => ps.rows.find((row) => row.staffId === id).cells[i].codes.includes('day');
    ps.days.forEach((d, i) => { if (!d.isHoliday) assert.ok(on('p2', i) || on('p7', i), 'seed ' + seed + ' ' + d.date); });
  }
});
test('KPが年休で重なる日は、チェック結果に出る', () => {
  const staff = makeStaff(12, (i) => ({ dept: i < 3 ? 'dp' : 'dc', leader: i <= 1 ? true : undefined }));
  const input = deptInput([['dayStaffMin', { params: { staff: { mode: 'deptLeaders', depts: ['dp'] }, min: 1, dayFilter: { kind: 'weekday', dows: [] } } }]], { staff, leave: { p0: ['2026-12-09'], p1: ['2026-12-09'] } });
  const r = S.generate(input, { seed: 64 });
  const v = S.validate(Object.assign({}, input, { assignments: r.assignments, compOff: r.compOff }));
  assert.ok(v.issues.some((i) => i.level === 'error' && i.message.includes('12/9')), JSON.stringify(v.issues.map((i) => i.message)));
});
test('部門ごとに別の人数を設定できる（病理2人・生化学6人）', () => {
  const input = deptInput([
    ['dayStaffMin', { params: { staff: { mode: 'tags', tags: ['病理'] }, min: 2 } }],
    ['dayStaffMin', { params: { staff: { mode: 'tags', tags: ['生化学'] }, min: 6 } }],
  ]);
  const r = S.generate(input, { seed: 52 });
  for (const [tag, min] of [['病理', 2], ['生化学', 6]]) {
    const short = dayCounts(input, r, tag).filter((x) => !x.d.isHoliday && x.n < min);
    assert.deepStrictEqual(short.map((x) => tag + x.d.date + ':' + x.n), []);
  }
});
test('休みで人数が足りない日は、チェック結果に出る', () => {
  const input = deptInput([['dayStaffMin', { params: { staff: { mode: 'tags', tags: ['病理'] }, min: 2 } }]], { leave: { p0: ['2026-12-09'], p1: ['2026-12-09'] } });
  const r = S.generate(input, { seed: 53 });
  const v = S.validate(Object.assign({}, input, { assignments: r.assignments, compOff: r.compOff }));
  assert.ok(v.issues.some((i) => i.level === 'error' && i.message.includes('12/9')), JSON.stringify(v.issues.map((i) => i.message)));
});
test('夜勤1回は入りと明けの2日の勤務として出勤日数に数える', () => {
  const input = baseInput({ assignments: { '2026-12-05|holidayNight': 'p0' } });
  const row = S.personalSchedule(input).rows[0];
  // 12/5(土)入り・12/6(日)明け → 平日の日勤（年末年始 12/29〜31 は休日）+ 2日
  const weekdays = S.buildDays(2026, 12, S.effectiveSettings(S.defaultSettings(), S.defaultRules({}))).filter((d) => !d.isHoliday).length;
  assert.strictEqual(weekdays, 20);
  assert.strictEqual(row.totals.workDays, weekdays + 2);
});


console.log('休日勤務の代休');
function compOffCount(r) { const o = {}; for (const [id, l] of Object.entries(r.compOff)) o[id] = l.length; return o; }
const HOLIDAY_CASES = {
  '2026-12-05|holidayNight': 'p0', // 土曜夜勤: 土(入り)・日(明け) → 2日
  '2026-12-06|holidayDay': 'p1',   // 日曜日勤 → 1日
  '2026-12-04|weekdayNight': 'p2', // 金曜夜勤: 明けの土曜 → 1日
  '2026-12-06|holidayNight': 'p3', // 日曜夜勤: 入りの日曜 → 1日（明けは月曜＝出勤日）
  '2026-12-09|weekdayNight': 'p4', // 水曜夜勤 → 0日
};
test('土曜夜勤は代休2日・日曜日勤1日・金曜夜勤1日・日曜夜勤1日・平日夜勤0日', () => {
  const rules = withRules([]).filter((r) => r.type !== 'consecutiveWork')
    .map((r) => (r.type === 'holidayCompOff' ? Object.assign(r, { params: Object.assign({}, r.params, { deadline: 'days', before: 0 }) }) : r)); // 勤務の後にだけ取る
  const r = S.recomputeCompOffs(baseInput({ rules, assignments: HOLIDAY_CASES }));
  assert.deepStrictEqual(compOffCount(r), { p0: 2, p1: 1, p2: 1, p3: 1 });
  assert.deepStrictEqual(r.compOffNotes, []);
  for (const [id, list] of Object.entries(r.compOff)) {
    for (const c of list) {
      const d = S.classifyDay(c.date, S.defaultSettings());
      assert.ok(!d.isHoliday, id + ' の代休 ' + c.date + ' が休日');
    }
  }
  // 土曜夜勤の人の代休は、明けの日曜より後で、月曜（12/7）は明けではないので入ってよい
  assert.ok(r.compOff.p0.every((c) => c.date > '2026-12-06'));
});
test('「夜勤明けの日を数える」をオフにすると、土曜夜勤は1日・金曜夜勤は0日', () => {
  const rules = withRules([]).filter((r) => r.type !== 'consecutiveWork')
    .map((r) => (r.type === 'holidayCompOff' ? Object.assign(r, { params: Object.assign({}, r.params, { countAke: false }) }) : r));
  const r = S.recomputeCompOffs(baseInput({ rules, assignments: HOLIDAY_CASES }));
  assert.deepStrictEqual(compOffCount(r), { p0: 1, p1: 1, p3: 1 });
});
test('休日勤務の代休が入っていなければ、チェック結果に必須の違反として出る', () => {
  const days30 = S.defaultRules({}).map((r) => (r.type === 'holidayCompOff' ? Object.assign(r, { params: Object.assign({}, r.params, { deadline: 'days' }) }) : r));
  const v = S.validate(baseInput({ rules: days30, assignments: { '2026-12-05|holidayNight': 'p0' } }));
  // 12/5(土)夜勤 → 期限（30日後）は翌月なので「注意」。期限が今月内なら必須の違反
  const soft = v.issues.filter((i) => i.level === 'soft' && i.message.includes('代休が入っていません'));
  assert.strictEqual(soft.length, 2, JSON.stringify(v.issues.map((i) => i.message)));
  const rules7 = S.defaultRules({}).map((r) => (r.type === 'holidayCompOff' ? Object.assign(r, { params: Object.assign({}, r.params, { deadline: 'days', after: 7 }) }) : r));
  const v7 = S.validate(baseInput({ rules: rules7, assignments: { '2026-12-05|holidayNight': 'p0' } }));
  assert.strictEqual(v7.issues.filter((i) => i.level === 'error' && i.message.includes('代休が入っていません')).length, 2);
  const r = S.recomputeCompOffs(baseInput({ assignments: { '2026-12-05|holidayNight': 'p0' } }));
  const v2 = S.validate(baseInput({ assignments: { '2026-12-05|holidayNight': 'p0' }, compOff: r.compOff }));
  assert.ok(!v2.issues.some((i) => i.message.includes('代休が入っていません')));
});
test('月末の土曜夜勤で今月に置けない分は、翌月の作成時に翌月の日へ入る', () => {
  // 12/26(土)夜勤。12/28〜31 を「休」にして今月内に代休を置けなくする
  const leave = { p0: ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31'] };
  // 代休を勤務の後にだけ取る設定（before 0）で確かめる
  const after0 = withRules([]).map((r) => (r.type === 'holidayCompOff' ? Object.assign(r, { params: Object.assign({}, r.params, { deadline: 'days', before: 0 }) }) : r));
  const dec = S.recomputeCompOffs(baseInput({ leave, rules: after0, assignments: { '2026-12-26|holidayNight': 'p0' } }));
  // 土曜夜勤の分は今月内には入らない
  assert.ok(!(dec.compOff.p0 || []).some((c) => c.date > '2026-12-26'));
  assert.strictEqual(dec.compOffNotes.length, 2);
  assert.ok(dec.compOffNotes.every((n) => n.crossMonth));
  const vDec = S.validate(baseInput({ leave, rules: after0, assignments: { '2026-12-26|holidayNight': 'p0' }, compOff: dec.compOff }));
  assert.ok(!vDec.issues.some((i) => i.level === 'error' && i.message.includes('代休')), '翌月に回る分は必須の違反にしない');
  const jan = S.generate({ year: 2027, month: 1, staff: makeStaff(10), settings: { cumulativeScope: 'none', compOffMode: 'auto' }, leave,
    external: [{ date: '2026-12-26', type: 'holidayNight', staffId: 'p0' }] }, { seed: 3 });
  const p0 = (jan.compOff.p0 || []).map((c) => c.date);
  const forDec = p0.filter((d) => d <= '2027-01-25');
  assert.ok(forDec.length >= 2, '1月に12月分の代休が入る: ' + p0.join(','));
});
test('自動作成: 休日勤務の代休が全員分入り、必須の違反がない', () => {
  const input = baseInput({});
  const r = S.generate(input, { seed: 11 });
  const v = S.validate(Object.assign({}, input, { assignments: r.assignments, compOff: r.compOff }));
  const errs = v.issues.filter((i) => i.level === 'error');
  assert.deepStrictEqual(errs.map((i) => i.message), []);
  assert.ok(!r.compOffNotes.some((n) => !n.crossMonth), JSON.stringify(r.compOffNotes));
  // 発生した代休の日数（今月の土日の勤務で、今月内に期限が来るもの）以上の代休が入っている
  const total = Object.values(r.compOff).reduce((a, l) => a + l.length, 0);
  const holidayDuty = Object.keys(r.assignments).filter((k) => !k.endsWith('weekdayNight')).length;
  assert.ok(total >= holidayDuty, total + ' < ' + holidayDuty);
});

test('汎用設定: 土日祝だけを休みの日にすると、出勤しない平日の勤務には代休が付かない', () => {
  const staff = makeStaff(10, (i) => (i === 0 ? { workDows: [1, 2, 4, 5] } : {})); // p0 は水曜が休み
  const mk = (kinds) => withRules([]).filter((r) => r.type !== 'consecutiveWork')
    .map((r) => (r.type === 'holidayCompOff' ? Object.assign(r, { params: Object.assign({}, r.params, { offKinds: kinds }) }) : r));
  const asg = { '2026-12-09|weekdayNight': 'p0' }; // 水曜夜勤
  const a = S.recomputeCompOffs(baseInput({ staff, rules: mk(['sat', 'sun', 'national', 'custom', 'personal']), assignments: asg }));
  const b = S.recomputeCompOffs(baseInput({ staff, rules: mk(['sat', 'sun', 'national']), assignments: asg }));
  assert.strictEqual((a.compOff.p0 || []).length, 1);
  assert.strictEqual((b.compOff.p0 || []).length, 0);
});
test('汎用設定: 勤務1回ごと（土曜夜勤 → 1日）・1回につき2日', () => {
  const mk = (extra) => withRules([]).filter((r) => r.type !== 'consecutiveWork')
    .map((r) => (r.type === 'holidayCompOff' ? Object.assign(r, { params: Object.assign({}, r.params, extra) }) : r));
  const asg = { '2026-12-05|holidayNight': 'p0', '2026-12-06|holidayDay': 'p1' };
  const a = S.recomputeCompOffs(baseInput({ rules: mk({ unit: 'perShift' }), assignments: asg }));
  assert.deepStrictEqual(compOffCount(a), { p0: 1, p1: 1 });
  const b = S.recomputeCompOffs(baseInput({ rules: mk({ unit: 'perShift', amount: 2 }), assignments: asg }));
  assert.deepStrictEqual(compOffCount(b), { p0: 2, p1: 2 });
});
test('代休は休日勤務で発生した日数だけ。連続勤務は、その代休を動かして解消する（追加しない）', () => {
  // 月〜金の通常勤務のあと土曜夜勤（12/19）→ 12/14〜20 が7日連続。代休は土・日の2日分だけ
  const asg = { '2026-12-19|holidayNight': 'p0' };
  const r = S.recomputeCompOffs(baseInput({ assignments: asg }));
  assert.strictEqual((r.compOff.p0 || []).length, 2, JSON.stringify(r.compOff.p0));
  assert.ok(r.compOff.p0.some((c) => c.date >= '2026-12-14' && c.date <= '2026-12-18'), '勤務の前の平日に1日入って7日連続を解消: ' + JSON.stringify(r.compOff.p0));
  const v = S.validate(baseInput({ assignments: asg, compOff: r.compOff }));
  assert.ok(!v.issues.some((i) => i.level === 'error' && /連続勤務/.test(i.message)), JSON.stringify(v.issues.filter((i) => i.level === 'error')));
  // 自動作成でも、どの職員も代休が休日勤務の分を超えない
  const input = baseInput({});
  const g = S.generate(input, { seed: 21 });
  const cal = S.effectiveSettings(input.settings, S.defaultRules({}));
  const days = new Map(S.buildDays(2026, 12, cal).map((d) => [d.date, d]));
  for (const p of input.staff) {
    let credits = 0;
    for (const [k, id] of Object.entries(g.assignments)) {
      if (id !== p.id) continue;
      const [date, type] = k.split('|');
      if (type === 'holidayDay') { credits++; continue; }
      if (days.get(date).isHoliday) credits++;
      const nx = new Date(date + 'T00:00:00Z'); nx.setUTCDate(nx.getUTCDate() + 1);
      const nd = days.get(nx.toISOString().slice(0, 10));
      if (nd ? nd.isHoliday : true) credits++; // 翌月1日（金）は… 12/31夜勤の明け 1/1 は元日
    }
    assert.ok((g.compOff[p.id] || []).length <= credits, p.id + ' 代休' + (g.compOff[p.id] || []).length + ' > 発生' + credits);
  }
});
test('連続勤務の条件で「代休を追加する」をオンにすると、足りない分を追加する', () => {
  const rules = withRules([]).map((r) => {
    if (r.type === 'holidayCompOff') return Object.assign(r, { params: Object.assign({}, r.params, { deadline: 'days', before: 0 }) });
    if (r.type === 'consecutiveWork') return Object.assign(r, { params: Object.assign({}, r.params, { extraCompOff: true }) });
    return r;
  });
  const asg = { '2026-12-19|holidayNight': 'p0' };
  const off = S.recomputeCompOffs(baseInput({ rules: rules.map((r) => (r.type === 'consecutiveWork' ? Object.assign({}, r, { params: Object.assign({}, r.params, { extraCompOff: false }) }) : r)), assignments: asg }));
  assert.strictEqual(off.compOff.p0.length, 2, '追加しない: ' + JSON.stringify(off.compOff.p0));
  const on = S.recomputeCompOffs(baseInput({ rules, assignments: asg }));
  assert.strictEqual(on.compOff.p0.length, 3, '追加する: ' + JSON.stringify(on.compOff.p0));
});
test('既定: 休日勤務の代休は発生した月のうちに取る（勤務の前の日でもよい・翌月には回さない）', () => {
  const rules = withRules([]).filter((r) => r.type !== 'consecutiveWork');
  assert.strictEqual(rules.find((r) => r.type === 'holidayCompOff').params.deadline, 'monthAny');
  // 12/26(土)夜勤 → 土・日の2日分。12/28〜31 を年休にしても、勤務の前（12/1〜25）に置ける
  const leave = { p0: ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31'] };
  const asg = { '2026-12-26|holidayNight': 'p0' };
  const r = S.recomputeCompOffs(baseInput({ leave, rules, assignments: asg }));
  assert.strictEqual(r.compOff.p0.length, 2, JSON.stringify(r.compOff));
  assert.ok(r.compOff.p0.every((c) => c.date >= '2026-12-01' && c.date < '2026-12-26'), JSON.stringify(r.compOff.p0));
  // 職員が月初の日（勤務より前）を「代」で選んでも、期限内として数える
  const v = S.validate(baseInput({ rules, settings: { cumulativeScope: 'none', compOffMode: 'wish' }, assignments: asg,
    compOff: { p0: [{ date: '2026-12-02', auto: false }, { date: '2026-12-03', auto: false }] } }));
  assert.ok(!v.issues.some((i) => /代休/.test(i.message)), JSON.stringify(v.issues.filter((i) => /代休/.test(i.message)).map((i) => i.message)));
  // 翌月の日は、12月の勤務の代休にならない
  const v2 = S.validate(baseInput({ rules, settings: { cumulativeScope: 'none', compOffMode: 'wish' }, assignments: { '2026-12-26|holidayDay': 'p0' } }));
  assert.ok(v2.issues.some((i) => /まだ決まっていません（期限 12\/31/.test(i.message)), JSON.stringify(v2.issues.map((i) => i.message)));
});
test('汎用設定: 期限「同じ月のうち」・勤務の前にも取れる', () => {
  const mk = (extra) => withRules([]).filter((r) => r.type !== 'consecutiveWork')
    .map((r) => (r.type === 'holidayCompOff' ? Object.assign(r, { params: Object.assign({}, r.params, extra) }) : r));
  const asg = { '2026-12-26|holidayNight': 'p0' };
  const a = S.recomputeCompOffs(baseInput({ rules: mk({ deadline: 'month', before: 0 }), assignments: asg }));
  assert.ok(a.compOff.p0.every((c) => c.date > '2026-12-27' && c.date <= '2026-12-31'), JSON.stringify(a.compOff));
  // 12/28〜31 を休みにすると今月内に置けず、期限が今月なので翌月には回らない（違反として残る）
  const leave = { p0: ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31'] };
  const b = S.recomputeCompOffs(baseInput({ leave, rules: mk({ deadline: 'month', before: 0 }), assignments: asg }));
  assert.ok(b.compOffNotes.length === 2 && b.compOffNotes.every((n) => !n.crossMonth), JSON.stringify(b.compOffNotes));
  // 勤務の7日前から取ってよいなら、12/21〜25 にも置ける
  const c = S.recomputeCompOffs(baseInput({ leave, rules: mk({ deadline: 'month', before: 7 }), assignments: asg }));
  assert.strictEqual(c.compOff.p0.length, 2);
  assert.ok(c.compOff.p0.every((x) => x.date >= '2026-12-19' && x.date < '2026-12-26'));
});
test('汎用設定: 条件を複数作ると代休は合計される（タグ「部門A」は休日夜勤で代休を1日追加）', () => {
  const staff = makeStaff(10, (i) => ({ tags: i < 5 ? ['部門A'] : [] }));
  const rules = withRules([['holidayCompOff', { params: { types: ['holidayNight'], countAke: false, staff: { mode: 'tags', tags: ['部門A'], ids: [] } } }]])
    .filter((r) => r.type !== 'consecutiveWork');
  const asg = { '2026-12-05|holidayNight': 'p0', '2026-12-12|holidayNight': 'p6' };
  const r = S.recomputeCompOffs(baseInput({ staff, rules, assignments: asg }));
  assert.deepStrictEqual(compOffCount(r), { p0: 3, p6: 2 });
  const v = S.validate(baseInput({ staff, rules, assignments: asg, compOff: r.compOff }));
  assert.ok(!v.issues.some((i) => i.message.includes('代休が入っていません')), JSON.stringify(v.issues.filter((i) => i.level !== 'warn').map((i) => i.message)));
});
test('古い設定（新しい項目なし）でも、土曜夜勤 → 2日のまま', () => {
  const rules = [R.createRule('holidayCompOff', { params: { countStart: true, countAke: true, after: 30 } })];
  rules[0].params = { countStart: true, countAke: true, after: 30 };
  const r = S.recomputeCompOffs(baseInput({ rules, assignments: { '2026-12-05|holidayNight': 'p0' } }));
  assert.deepStrictEqual(compOffCount(r), { p0: 2 });
});

console.log('休日・診療日（条件）');
function calRules(params) {
  return withRules([]).map((r) => (r.type === 'clinicCalendar' ? Object.assign(r, { params: Object.assign({}, r.params, params) }) : r));
}
test('初期の条件に「休日・診療日」があり、土日祝が休日になる', () => {
  const rules = S.defaultRules({});
  assert.strictEqual(rules[0].type, 'clinicCalendar');
  const st = S.effectiveSettings(S.defaultSettings(), rules);
  assert.ok(S.classifyDay('2026-12-05', st).isHoliday); // 土
  assert.ok(S.classifyDay('2026-12-06', st).isHoliday); // 日
  assert.ok(!S.classifyDay('2026-12-07', st).isHoliday); // 月
  assert.ok(S.classifyDay('2027-01-11', st).isHoliday); // 成人の日
});
test('土曜を診療日にすると、土曜は平日の枠になり、土曜夜勤の代休は明けの日曜の1日', () => {
  const rules = calRules({ weeklyOff: ['0'] });
  const st = S.effectiveSettings(S.defaultSettings(), rules);
  const slots = S.buildSlots(2026, 12, st);
  assert.ok(slots.some((x) => x.key === '2026-12-05|weekdayNight'));
  assert.ok(!slots.some((x) => x.key.startsWith('2026-12-05|holiday')));
  // 職員の出勤曜日に土曜を含める（含めないと、その人にとって土曜は「出勤しない日」なので代休が付く）
  const staff = makeStaff(10, () => ({ workDows: [1, 2, 3, 4, 5, 6] }));
  const r = S.recomputeCompOffs(baseInput({ staff, rules: rules.filter((x) => x.type !== 'consecutiveWork'), assignments: { '2026-12-05|weekdayNight': 'p0' } }));
  assert.deepStrictEqual(compOffCount(r), { p0: 1 });
  const r2 = S.recomputeCompOffs(baseInput({ rules: rules.filter((x) => x.type !== 'consecutiveWork'), assignments: { '2026-12-05|weekdayNight': 'p0' } }));
  assert.deepStrictEqual(compOffCount(r2), { p0: 2 });
});
test('初期の条件で、年末年始（12/29〜31・1/2・1/3）が休日になる', () => {
  const cal = S.effectiveSettings(S.defaultSettings(), S.defaultRules({}));
  for (const d of ['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-02', '2027-01-03', '2027-12-29']) {
    const c = S.classifyDay(d, cal);
    assert.ok(c.isHoliday && c.custom === '年末年始', d);
  }
  assert.strictEqual(S.classifyDay('2027-01-01', cal).national, '元日');
  assert.ok(!S.classifyDay('2026-12-28', cal).isHoliday && !S.classifyDay('2027-01-04', cal).isHoliday);
  // すでに入っている日は重ねない
  assert.strictEqual(S.withNewYear([{ date: '12-29', name: '御用納め後' }]).length, 5);
});
test('第2・第4土曜だけ休み', () => {
  const st = S.effectiveSettings(S.defaultSettings(), calRules({ weeklyOff: ['0'], nthWeeks: ['2', '4'], nthDow: '6' }));
  const sats = ['2026-12-05', '2026-12-12', '2026-12-19', '2026-12-26'].map((d) => S.classifyDay(d, st).isHoliday);
  assert.deepStrictEqual(sats, [false, true, false, true]);
});
test('施設の休日（毎年）と、祝日でも診療日にする日', () => {
  const st = S.effectiveSettings(S.defaultSettings(), calRules({
    offDates: [{ date: '12-29', name: '年末年始' }], workDates: [{ date: '2027-01-11', name: '祝日診療' }] }));
  const d1 = S.classifyDay('2026-12-29', st);
  assert.ok(d1.isHoliday && d1.custom === '年末年始');
  const d2 = S.classifyDay('2027-01-11', st);
  assert.ok(!d2.isHoliday && d2.clinicDay === '祝日診療');
  assert.ok(S.buildSlots(2027, 1, st).some((x) => x.key === '2027-01-11|weekdayNight'));
});
test('旧版の基本設定（土曜は出勤日・施設休日）は、条件に引き継がれる', () => {
  const rules = S.defaultRules({ saturdayAsHoliday: false, customHolidays: [{ date: '12-30', name: '年末' }] });
  const st = S.effectiveSettings(S.defaultSettings(), rules);
  assert.ok(!S.classifyDay('2026-12-05', st).isHoliday);
  assert.strictEqual(S.classifyDay('2026-12-30', st).custom, '年末');
});

console.log('部署マスタ');
test('部署を選ぶ絞り込み: 複数の部署を合わせて1つとして数える', () => {
  const sel = { mode: 'depts', depts: ['d1', 'd2'] };
  assert.ok(R.matchStaff(sel, { id: 'a', dept: 'd1' }));
  assert.ok(R.matchStaff(sel, { id: 'b', dept: 'd2' }));
  assert.ok(!R.matchStaff(sel, { id: 'c', dept: 'd3' }));
  assert.ok(!R.matchStaff(sel, { id: 'd' }));
  assert.strictEqual(R.describeStaff(sel, { deptName: (id) => ({ d1: '生化学', d2: '血液' })[id] }), '生化学＋血液の職員');
});
test('生化学＋血液を合わせて平日の日勤4人以上・病理2人以上が守られる', () => {
  // 病理3人(d1)・生化学4人(d2)・血液3人(d3)
  const staff = makeStaff(12, (i) => ({ dept: i < 3 ? 'd1' : i < 7 ? 'd2' : 'd3' }));
  const rules = S.defaultRules({}).concat([
    R.createRule('dayStaffMin', { params: { staff: { mode: 'depts', depts: ['d1'] }, min: 2, dayFilter: { kind: 'weekday', dows: [] } } }),
    R.createRule('dayStaffMin', { params: { staff: { mode: 'depts', depts: ['d2', 'd3'] }, min: 4, dayFilter: { kind: 'weekday', dows: [] } } }),
  ]);
  const input = baseInput({ staff, rules });
  const r = S.generate(input, { seed: 61 });
  assert.strictEqual(r.unfilled.length, 0);
  const ps = S.personalSchedule(Object.assign({}, input, { assignments: r.assignments, compOff: r.compOff }));
  const count = (depts, i) => ps.rows.filter((row) => depts.includes(staff.find((p) => p.id === row.staffId).dept) && row.cells[i].codes.some((c) => c === 'day' || c === 'holidayDay')).length;
  const short = [];
  ps.days.forEach((d, i) => {
    if (d.isHoliday) return;
    if (count(['d1'], i) < 2) short.push('病理 ' + d.date);
    if (count(['d2', 'd3'], i) < 4) short.push('生化学＋血液 ' + d.date);
  });
  assert.deepStrictEqual(short, []);
  const v = S.validate(Object.assign({}, input, { assignments: r.assignments, compOff: r.compOff }));
  assert.deepStrictEqual(v.issues.filter((i) => i.level === 'error').map((i) => i.message), []);
});

console.log('夜勤希望');
test('夜勤希望（夜）の日は、その日の夜勤に入る', () => {
  const wishNight = { p0: ['2026-12-05'], p1: ['2026-12-09'], p2: ['2026-12-19'], p3: ['2026-12-23'] };
  const input = baseInput({ wishNight });
  const r = S.generate(input, { seed: 71 });
  assert.strictEqual(r.assignments['2026-12-05|holidayNight'], 'p0');
  assert.strictEqual(r.assignments['2026-12-09|weekdayNight'], 'p1');
  assert.strictEqual(r.assignments['2026-12-19|holidayNight'], 'p2');
  assert.strictEqual(r.assignments['2026-12-23|weekdayNight'], 'p3');
});
test('夜勤希望の日の休日日勤は、希望どおりとみなさない', () => {
  // 日勤ではなく夜勤が選ばれることで確認する（複数の乱数で）
  for (const seed of [72, 73, 74]) {
    const r = S.generate(baseInput({ wishNight: { p0: ['2026-12-05'] } }), { seed });
    assert.strictEqual(r.assignments['2026-12-05|holidayNight'], 'p0', 'seed ' + seed);
    assert.notStrictEqual(r.assignments['2026-12-05|holidayDay'], 'p0', 'seed ' + seed);
  }
});

test('年休の日を夜勤明けにしない（前日の夜勤に入れない。必須）', () => {
  // 12/10(木) p0 は年休 → 12/9(水) の平日夜勤に入らない。12/6(日) p1 は年休 → 12/5(土) の休日夜勤に入らない
  for (const seed of [81, 82, 83]) {
    const input = baseInput({ leave: { p0: ['2026-12-10'], p1: ['2026-12-06'] }, wishNight: { p0: ['2026-12-09'], p1: ['2026-12-05'] } });
    const r = S.generate(input, { seed });
    assert.notStrictEqual(r.assignments['2026-12-09|weekdayNight'], 'p0', 'seed ' + seed);
    assert.notStrictEqual(r.assignments['2026-12-05|holidayNight'], 'p1', 'seed ' + seed);
  }
  // 手で入れたら必須の条件の違反になる
  const v = S.validate(baseInput({ leave: { p0: ['2026-12-10'] }, assignments: { '2026-12-09|weekdayNight': 'p0' } }));
  assert.ok(v.issues.some((i) => i.level === 'error' && i.message === '翌日が年休（明けの日）'));
  const why = S.candidateReasons(baseInput({ leave: { p0: ['2026-12-10'] } }), '2026-12-09|weekdayNight');
  assert.ok(why.p0.hard.includes('翌日が年休（明けの日）'));
  // 年休の前日でも、夜勤でない休日日勤には入れる
  const ok = S.candidateReasons(baseInput({ leave: { p1: ['2026-12-06'] } }), '2026-12-05|holidayDay');
  assert.deepStrictEqual(ok.p1.hard, []);
});

test('希望どおりでない勤務の一覧（wishReport）: 夜勤希望の未反映・○の日の夜勤入り/明け・休日日勤希望の未反映を、理由つきで出す', () => {
  // 12/5(土)休日夜勤は p1、p0 は夜勤希望。12/9(水) p2 は○なのに夜勤入り、12/10 は明け。12/6(日) p3 は○だが休日日勤は p4
  const input = baseInput({
    wishNight: { p0: ['2026-12-05'] }, wishes: { p2: ['2026-12-09', '2026-12-10'], p3: ['2026-12-06'] },
    unavailable: { p5: ['2026-12-12'] },
    assignments: { '2026-12-05|holidayNight': 'p1', '2026-12-09|weekdayNight': 'p2', '2026-12-06|holidayDay': 'p4' },
  });
  const rep = S.wishReport(input);
  const pick = (id, d) => rep.filter((w) => w.staffId === id && w.date === d).map((w) => w.problem);
  assert.deepStrictEqual(pick('p0', '2026-12-05'), ['noNight']);
  const w0 = rep.find((w) => w.staffId === 'p0');
  assert.deepStrictEqual(w0.holders, [{ type: 'holidayNight', staffId: 'p1' }]);
  assert.strictEqual(w0.swappable, true);
  assert.deepStrictEqual(pick('p2', '2026-12-09'), ['nightIn']);
  assert.deepStrictEqual(pick('p2', '2026-12-10'), ['ake']);
  assert.deepStrictEqual(pick('p3', '2026-12-06'), ['noHolidayDay']);
  // かなっている希望は出ない
  const ok = S.wishReport(Object.assign({}, input, { assignments: { '2026-12-05|holidayNight': 'p0', '2026-12-06|holidayDay': 'p3' }, wishes: {} }));
  assert.deepStrictEqual(ok, []);
  // 不可日の夜勤希望は、入れられない理由を出す
  const ng = S.wishReport(baseInput({ wishNight: { p5: ['2026-12-12'] }, unavailable: { p5: ['2026-12-12'] }, assignments: { '2026-12-12|holidayNight': 'p1' } }));
  assert.strictEqual(ng.length, 1);
  assert.strictEqual(ng[0].swappable, false);
  assert.ok(ng[0].reasons.includes('不可日'), ng[0].reasons.join());
});

test('○（日勤希望）: 休日はその日の休日日勤に入り、その日に夜勤の入り・明け・代休を入れない', () => {
  // 12/6(日) p0 は日勤希望、12/9(水) p1 は日勤希望（夜勤の入り12/9・明けになる12/8入りを避ける）
  for (const seed of [75, 76, 77]) {
    const input = baseInput({ wishes: { p0: ['2026-12-06'], p1: ['2026-12-09'] } });
    const r = S.generate(input, { seed });
    assert.strictEqual(r.assignments['2026-12-06|holidayDay'], 'p0', 'seed ' + seed);
    assert.notStrictEqual(r.assignments['2026-12-06|holidayNight'], 'p0');
    assert.notStrictEqual(r.assignments['2026-12-09|weekdayNight'], 'p1', 'seed ' + seed);
    assert.notStrictEqual(r.assignments['2026-12-08|weekdayNight'], 'p1', 'seed ' + seed);
    assert.ok(!(r.compOff.p1 || []).some((c) => c.date === '2026-12-09'));
  }
});

test('旧形式の日勤希望（wishDay）も ○ と同じに扱う', () => {
  const r = S.generate(baseInput({ wishDay: { p0: ['2026-12-06'] } }), { seed: 75 });
  assert.strictEqual(r.assignments['2026-12-06|holidayDay'], 'p0');
});

test('職員ごとの制限: 夜勤は月1回のみ・夜勤免除・休日日勤免除・当直なし', () => {
  const staff = makeStaff(14, (i) => (
    i === 0 ? { nightMax: 1 } :
    i === 1 ? { types: { weekdayNight: false, holidayDay: true, holidayNight: false } } :
    i === 2 ? { types: { weekdayNight: true, holidayDay: false, holidayNight: true } } :
    i === 3 ? { types: { weekdayNight: false, holidayDay: false, holidayNight: false } } : {}));
  const input = baseInput({ staff });
  const r = S.generate(input, { seed: 85 });
  const of = (id, re) => Object.entries(r.assignments).filter(([k, x]) => x === id && re.test(k)).length;
  assert.ok(of('p0', /Night$/) <= 1, 'p0 夜勤 ' + of('p0', /Night$/));
  assert.strictEqual(of('p1', /Night$/), 0);
  assert.strictEqual(of('p2', /holidayDay$/), 0);
  assert.strictEqual(of('p3', /./), 0);
  // 手で入れると理由が出る
  const a = Object.assign({}, r.assignments);
  const nights = Object.keys(a).filter((k) => /Night$/.test(k) && a[k] !== 'p0').slice(0, 2);
  for (const k of nights) a[k] = 'p0';
  const v = S.validate(Object.assign({}, input, { assignments: a, compOff: r.compOff }));
  assert.ok(JSON.stringify(v.issues).includes('月の夜勤の上限（1回）超過'));
});

console.log('代休の希望制');
test('希望制: 代休は自動で入らず、職員の希望日（代）だけ。未定の分は注意として出る', () => {
  const settings = { cumulativeScope: 'none', compOffMode: 'wish' };
  const asg = { '2026-12-19|holidayNight': 'p0' }; // 土曜夜勤 → 代休2日
  const none = S.recomputeCompOffs(baseInput({ settings, assignments: asg }));
  assert.deepStrictEqual(none.compOff, {});
  const v0 = S.validate(baseInput({ settings, assignments: asg }));
  const pend = v0.issues.filter((i) => /代休の日が、まだ決まっていません/.test(i.message));
  assert.strictEqual(pend.length, 2);
  assert.ok(pend.every((i) => i.level === 'soft'));
  assert.ok(!v0.issues.some((i) => i.level === 'error' && /代休|連続勤務/.test(i.message)), '希望待ちの間は必須の違反にしない');
  // 希望日を1日入れると、残りは1日
  const compOff = { p0: [{ date: '2026-12-22', auto: false }] };
  const one = S.recomputeCompOffs(baseInput({ settings, assignments: asg, compOff }));
  assert.deepStrictEqual(one.compOff.p0.map((c) => c.date), ['2026-12-22']);
  const v1 = S.validate(baseInput({ settings, assignments: asg, compOff }));
  assert.strictEqual(v1.issues.filter((i) => /まだ決まっていません/.test(i.message)).length, 1);
  // 自動作成でも代休は入らない
  const g = S.generate(baseInput({ settings }), { seed: 31 });
  assert.deepStrictEqual(g.compOff, {});
});
test('発生した日数より多く代休を入れると注意が出る', () => {
  const settings = { cumulativeScope: 'none', compOffMode: 'wish' };
  const asg = { '2026-12-04|weekdayNight': 'p0' }; // 金曜夜勤 → 代休1日
  const compOff = { p0: [{ date: '2026-12-08', auto: false }, { date: '2026-12-10', auto: false }] };
  const v = S.validate(baseInput({ settings, assignments: asg, compOff }));
  const extra = v.issues.filter((i) => /発生した日数より1日多く/.test(i.message));
  assert.strictEqual(extra.length, 1, JSON.stringify(v.issues.map((i) => i.message)));
});

console.log('雇用区分');
test('雇用区分マスタで「入れない」にした勤務には、その区分の職員を入れない（嘱託職員は夜勤・休日日勤なし）', () => {
  const staff = makeStaff(14, (i) => ({ empType: i < 2 ? 'e2' : 'e1' }));
  const empTypes = [{ id: 'e1', name: '正職員' }, { id: 'e2', name: '嘱託職員', types: { weekdayNight: false, holidayDay: false, holidayNight: false } }];
  const input = baseInput({ staff, empTypes });
  const r = S.generate(input, { seed: 82 });
  assert.strictEqual(r.unfilled.length, 0);
  for (const [k, id] of Object.entries(r.assignments)) assert.ok(!['p0', 'p1'].includes(id), k + ' ' + id);
  // 区分に types がなければ、これまでどおり職員の設定だけで決まる
  const r2 = S.generate(baseInput({ staff, empTypes: [{ id: 'e1', name: '正職員' }, { id: 'e2', name: '嘱託職員' }] }), { seed: 82 });
  assert.ok(Object.values(r2.assignments).some((id) => id === 'p0' || id === 'p1'));
});
test('マスタの項目で「入れない」にした勤務には、その項目を持つ職員を入れない', () => {
  const staff = makeStaff(14, (i) => ({ attrs: i < 2 ? { mw: ['nn'] } : {} }));
  const masters = [{ id: 'mw', name: '勤務形態', items: [{ id: 'nn', name: '夜勤なし', types: { weekdayNight: false, holidayNight: false } }] }];
  const r = S.generate(baseInput({ staff, masters }), { seed: 83 });
  assert.strictEqual(r.unfilled.length, 0);
  for (const [k, id] of Object.entries(r.assignments)) if (['p0', 'p1'].includes(id)) assert.ok(k.endsWith('holidayDay'), k + ' ' + id);
});
test('対象の職員が未選択の「日勤の必要人数」は使わない（毎日「不足」と出さない）', () => {
  const input = deptInput([
    ['dayStaffMin', { params: { staff: { mode: 'depts', depts: [] }, min: 1 } }],
    ['dayStaffMin', { params: { staff: { mode: 'staff', ids: [] }, min: 1 } }],
  ]);
  const r = S.generate(input, { seed: 84 });
  assert.strictEqual(r.unfilled.length, 0);
  const v = S.validate(Object.assign({}, input, { assignments: r.assignments, compOff: r.compOff }));
  assert.deepStrictEqual(v.issues.filter((i) => /未選択/.test(i.message)).map((i) => i.message), []);
  assert.strictEqual(R.staffSelEmpty({ mode: 'depts', depts: [] }), true);
  assert.strictEqual(R.staffSelEmpty({ mode: 'all' }), false);
});
test('出張: その日と前日の夜勤に入れず、休日の出張でも代休は発生しない。出勤日数には数える', () => {
  // p0 は 12/5(土)〜12/6(日) と 12/9(水) が出張
  const trip = { p0: ['2026-12-05', '2026-12-06', '2026-12-09'] };
  for (const seed of [91, 92]) {
    const input = baseInput({ trip });
    const r = S.generate(input, { seed });
    assert.strictEqual(r.unfilled.length, 0);
    for (const [k, id] of Object.entries(r.assignments)) {
      if (id !== 'p0') continue;
      assert.ok(!/^2026-12-0[569]\|/.test(k), 'seed ' + seed + ' ' + k);
      assert.ok(!/^2026-12-0[48]\|.*Night$/.test(k), 'seed ' + seed + ' 前日夜勤 ' + k);
    }
    const ps = S.personalSchedule(Object.assign({}, input, { assignments: r.assignments, compOff: r.compOff }));
    const row = ps.rows.find((x) => x.staffId === 'p0');
    assert.strictEqual(row.totals.trip, 3);
    assert.deepStrictEqual(row.cells.filter((c) => c.codes.includes('trip')).map((c) => c.date), trip.p0);
    // 出張の日は代休にしない
    assert.ok(!(r.compOff.p0 || []).some((c) => trip.p0.includes(c.date)));
  }
  // 休日の出張だけでは代休は発生しない（勤務がなければ代休0）
  const staff = makeStaff(12, (i) => (i === 0 ? { types: { weekdayNight: false, holidayDay: false, holidayNight: false } } : {}));
  const r2 = S.generate(baseInput({ staff, trip: { p0: ['2026-12-05', '2026-12-06'] } }), { seed: 93 });
  assert.strictEqual((r2.compOff.p0 || []).length, 0);
});
test('午前休・午後休: その日に始まる勤務と明けがその日の夜勤に入れず、年休0.5日・出勤日数1日', () => {
  const leaveAM = { p0: ['2026-12-09'] }, leavePM = { p0: ['2026-12-05'] };
  for (const seed of [94, 95]) {
    const input = baseInput({ leaveAM, leavePM });
    const r = S.generate(input, { seed });
    for (const [k, id] of Object.entries(r.assignments)) {
      if (id !== 'p0') continue;
      assert.ok(!/^2026-12-0[59]\|/.test(k), 'seed ' + seed + ' ' + k);
      assert.ok(!/^2026-12-0[48]\|.*Night$/.test(k), 'seed ' + seed + ' ' + k);
    }
    const ps = S.personalSchedule(Object.assign({}, input, { assignments: r.assignments, compOff: r.compOff }));
    const row = ps.rows.find((x) => x.staffId === 'p0');
    assert.strictEqual(row.totals.leave, 1);
    assert.ok(row.cells.find((c) => c.date === '2026-12-09').codes.includes('leaveAM'));
    assert.ok(row.cells.find((c) => c.date === '2026-12-05').codes.includes('leavePM'));
  }
});
test('雇用区分で条件を付けられる（嘱託職員は休日夜勤に入らない・夜勤は月2回まで）', () => {
  const staff = makeStaff(10, (i) => ({ empType: i < 3 ? 'e2' : 'e1' }));
  const sel = { mode: 'empTypes', empTypes: ['e2'] };
  assert.strictEqual(R.describeStaff(sel, { empTypeName: (id) => ({ e1: '正職員', e2: '嘱託職員' })[id] }), '嘱託職員');
  const rules = S.defaultRules({}).concat([
    R.createRule('forbid', { params: { staff: sel, types: ['holidayNight'] } }),
    R.createRule('windowMax', { params: { staff: sel, max: 2, period: 'month', types: ['weekdayNight', 'holidayNight'] } }),
  ]);
  const input = baseInput({ staff, rules, empTypes: [{ id: 'e1', name: '正職員' }, { id: 'e2', name: '嘱託職員' }] });
  const r = S.generate(input, { seed: 81 });
  for (const [k, id] of Object.entries(r.assignments)) {
    if (['p0', 'p1', 'p2'].includes(id)) assert.ok(!k.endsWith('holidayNight'), k + ' ' + id);
  }
  for (const id of ['p0', 'p1', 'p2']) {
    const n = Object.entries(r.assignments).filter(([k, x]) => x === id && /Night$/.test(k)).length;
    assert.ok(n <= 2, id + ' 夜勤' + n + '回');
  }
});

console.log('出勤曜日');
test('出勤曜日にない日（土日祝）には当直を入れない。祝(7)は祝日の判定', () => {
  const ALL = [1, 2, 3, 4, 5, 6, 0, 7];
  // 12/23 を施設の休日（祝として扱う）にして、祝(7)の判定も確かめる
  const staff = makeStaff(12, (i) => ({ workDows: i < 3 ? [1, 2, 3, 4, 5] : i === 3 ? [1, 2, 3, 4, 5, 6, 0] : ALL }));
  const rules = S.defaultRules({});
  rules[0].params.offDates = [{ date: '2026-12-23', name: '創立記念日' }];
  const input = baseInput({ staff, rules });
  const r = S.generate(input, { seed: 91 });
  for (const [k, id] of Object.entries(r.assignments)) {
    const date = k.split('|')[0];
    const dow = new Date(date + 'T00:00:00Z').getUTCDay();
    if (['p0', 'p1', 'p2'].includes(id)) assert.ok(dow >= 1 && dow <= 5 && date !== '2026-12-23', k + ' ' + id);
    if (id === 'p3') assert.ok(date !== '2026-12-23', k + ' ' + id);
  }
  assert.ok(Object.values(r.assignments).filter((x) => ['p0', 'p1', 'p2'].includes(x)).length > 0, '月〜金の職員も平日夜勤には入る');
  // 手で入れたときは理由つきで知らせる
  const a = Object.assign({}, r.assignments, { '2026-12-05|holidayNight': 'p0', '2026-12-23|holidayNight': 'p3' });
  const v = S.validate(Object.assign({}, input, { assignments: a, compOff: r.compOff }));
  const msgs = JSON.stringify(v);
  assert.ok(msgs.includes('出勤日以外（土曜）'), msgs.slice(0, 300));
  assert.ok(msgs.includes('出勤日以外（祝日）'));
});
test('出勤曜日が未設定（旧データ）の職員は、これまでどおり制限しない', () => {
  const r = S.generate(baseInput(), { seed: 92 });
  assert.strictEqual(Object.values(r.assignments).filter((x) => !x).length, 0);
});

console.log('ログイン・配布');
const Acc = require('../js/access.js');
test('SHA-256 が標準の値と一致する（日本語を含む）', () => {
  const c = require('crypto');
  for (const t of ['', 'abc', 'あいう'.repeat(50), 'x'.repeat(1000)]) assert.strictEqual(Acc.sha256Hex(t), c.createHash('sha256').update(t).digest('hex'));
  assert.notStrictEqual(Acc.pinHash('s1', '1234'), Acc.pinHash('s2', '1234'), '同じPINでも職員ごとに違うハッシュ');
  assert.strictEqual(Acc.normId(' ｙａ '), 'YA');
});
(async () => {
  async function atest(name, fn) {
    try { await fn(); passed++; console.log('  ok  ' + name); }
    catch (e) { console.error('  NG  ' + name + '\n      ' + e.message); process.exitCode = 1; }
  }
  await atest('返送コード: 本文に混ざっていても読み取れ、PINが違う・書き換えたものは確認できない', async () => {
    const ph = Acc.pinHash('s1', '0420');
    const code = await Acc.makeReply('s1', 'YT', '2027-01', { ng: [5, 3], leave: [10], wish: [], wishNight: [20] }, ph, 1000);
    const found = Acc.findReplies('お疲れさまです\n' + code + '\nよろしく');
    assert.strictEqual(found.length, 1);
    const r = await Acc.readReply(found[0]);
    assert.deepStrictEqual(r.marks, { ng: [3, 5], leave: [10], leaveAM: [], leavePM: [], trip: [], wish: [], wishNight: [20], off: [] });
    assert.ok(Acc.verifyReply(r, ph));
    assert.ok(!Acc.verifyReply(r, Acc.pinHash('s1', '0421')));
    r.core[4].ng.push(7);
    assert.ok(!Acc.verifyReply(r, ph), '内容を書き換えると確認できない');
  });
  await atest('配布リンクのデータを圧縮して元に戻せる', async () => {
    const pkg = { k: 'duty-roster-member', v: 1, at: 1, staff: [{ id: 's1', name: '技師A', lid: 'YT', ph: 'x' }], months: { '2027-01': { days: [], marks: {}, roster: null } } };
    const code = await Acc.makeJoinCode(pkg);
    assert.deepStrictEqual(await Acc.readJoinCode(code), pkg);
    await assert.rejects(Acc.readJoinCode(await Acc.pack({ k: 'other' })));
  });
  console.log(`\n${passed} 件成功` + (process.exitCode ? '（失敗あり）' : ''));
})();
