/*
 * 日本の祝日計算（「国民の祝日に関する法律」に基づく計算ロジック）
 *
 * 対応範囲: 2020〜2099年
 * 注意:
 *  - 春分の日・秋分の日は近似式で計算しています。正式な日付は国立天文台が
 *    前年2月に「暦要項」で公表するため、必ずしも一致する保証はありません
 *    （1980〜2099年の範囲で広く使われている式です）。
 *  - 法改正や特例（例: 2020・2021年の五輪特例）は既知のもののみ反映しています。
 *    将来の法改正は反映されないため、必要に応じて設定画面の「施設独自の休日」
 *    で補正してください。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.JPHolidays = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MIN_YEAR = 2020;
  const MAX_YEAR = 2099;
  const cache = new Map();

  function pad2(n) { return String(n).padStart(2, '0'); }
  function ymd(y, m, d) { return y + '-' + pad2(m) + '-' + pad2(d); }
  function dowOf(y, m, d) { return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); }
  function shift(dateStr, days) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d + days));
    return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
  }
  // その月の第n月曜日（日）
  function nthMonday(y, m, n) {
    const first = dowOf(y, m, 1);
    return 1 + ((8 - first) % 7) + (n - 1) * 7;
  }
  function vernalEquinoxDay(y) {
    return Math.floor(20.8431 + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));
  }
  function autumnalEquinoxDay(y) {
    return Math.floor(23.2488 + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));
  }

  // 「国民の祝日」本体（振替休日・国民の休日を除く）
  function baseHolidays(y) {
    const h = new Map();
    const add = (m, d, name) => h.set(ymd(y, m, d), name);

    add(1, 1, '元日');
    add(1, nthMonday(y, 1, 2), '成人の日');
    add(2, 11, '建国記念の日');
    add(2, 23, '天皇誕生日');
    add(3, vernalEquinoxDay(y), '春分の日');
    add(4, 29, '昭和の日');
    add(5, 3, '憲法記念日');
    add(5, 4, 'みどりの日');
    add(5, 5, 'こどもの日');

    // 海の日・スポーツの日・山の日（2020・2021年は東京五輪の特例）
    if (y === 2020) { add(7, 23, '海の日'); add(7, 24, 'スポーツの日'); add(8, 10, '山の日'); }
    else if (y === 2021) { add(7, 22, '海の日'); add(7, 23, 'スポーツの日'); add(8, 8, '山の日'); }
    else {
      add(7, nthMonday(y, 7, 3), '海の日');
      add(8, 11, '山の日');
      add(10, nthMonday(y, 10, 2), 'スポーツの日');
    }

    add(9, nthMonday(y, 9, 3), '敬老の日');
    add(9, autumnalEquinoxDay(y), '秋分の日');
    add(11, 3, '文化の日');
    add(11, 23, '勤労感謝の日');
    return h;
  }

  function holidaysOfYear(y) {
    if (cache.has(y)) return cache.get(y);
    const base = baseHolidays(y);
    const all = new Map(base);

    // 振替休日: 祝日が日曜日に当たるとき、その日後の最も近い「祝日でない日」
    for (const date of base.keys()) {
      const [yy, mm, dd] = date.split('-').map(Number);
      if (dowOf(yy, mm, dd) !== 0) continue;
      let next = shift(date, 1);
      while (base.has(next)) next = shift(next, 1);
      if (!all.has(next)) all.set(next, '振替休日');
    }

    // 国民の休日: 前日と翌日が祝日で、その日自体は祝日でない日
    const start = Date.UTC(y, 0, 1);
    for (let i = 0; i < 366; i++) {
      const t = new Date(start + i * 86400000);
      if (t.getUTCFullYear() !== y) break;
      const date = ymd(y, t.getUTCMonth() + 1, t.getUTCDate());
      if (all.has(date)) continue;
      if (base.has(shift(date, -1)) && base.has(shift(date, 1))) all.set(date, '国民の休日');
    }

    cache.set(y, all);
    return all;
  }

  function isSupportedYear(y) { return y >= MIN_YEAR && y <= MAX_YEAR; }

  /** 'YYYY-MM-DD' → 祝日名（祝日でなければ空文字） */
  function getHolidayName(dateStr) {
    const y = Number(dateStr.slice(0, 4));
    if (!isSupportedYear(y)) return '';
    return holidaysOfYear(y).get(dateStr) || '';
  }

  /** その年の祝日一覧 [{date, name}]（日付順） */
  function listHolidays(y) {
    if (!isSupportedYear(y)) return [];
    return [...holidaysOfYear(y).entries()]
      .map(([date, name]) => ({ date, name }))
      .sort((a, b) => (a.date < b.date ? -1 : 1));
  }

  return { getHolidayName, listHolidays, isSupportedYear, MIN_YEAR, MAX_YEAR };
});
