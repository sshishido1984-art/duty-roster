// 実行: node test/run-tests.js
'use strict';
const assert = require('assert');
const H = require('../js/holidays.js');
const S = require('../js/scheduler.js');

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
  return Object.assign({ year: 2026, month: 12, staff: makeStaff(10), settings: { cumulativeScope: 'none' } }, extra);
}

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
  const v = S.validate(Object.assign({}, input, { assignments: r.assignments }));
  assert.deepStrictEqual(v.issues, []);
});

test('回数が均等（区分ごとの差が1以内）', () => {
  const input = baseInput();
  const r = S.generate(input, { seed: 2 });
  const v = S.validate(Object.assign({}, input, { assignments: r.assignments }));
  for (const t of S.TYPE_IDS) {
    const c = Object.values(v.counts).map((x) => x[t]);
    assert.ok(Math.max(...c) - Math.min(...c) <= 1, t + ': ' + c.join(','));
  }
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
  const input = baseInput({ settings: { cumulativeScope: 'none', restDays: 2 } });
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
  const input = baseInput({ priorCounts });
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

console.log(`\n${passed} 件成功` + (process.exitCode ? '（失敗あり）' : ''));
