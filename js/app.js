/* 当直表アシスト — 画面とデータ保存 */
(function () {
  'use strict';
  const S = window.DutyScheduler;
  const H = window.JPHolidays;
  const STORAGE_KEY = 'dutyRoster.v1';
  const TYPES = S.SHIFT_TYPES;
  const TYPE_LABEL = Object.fromEntries(TYPES.map((t) => [t.id, t.label]));

  // ---------------- 状態・保存 ----------------
  function defaultState() {
    return { version: 1, settings: S.defaultSettings(), staff: [], months: {} };
  }

  let storageOk = true;
  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      return normalize(JSON.parse(raw));
    } catch (e) {
      storageOk = false;
      return null;
    }
  }
  function save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
    catch (e) { storageOk = false; showStorageWarning(); }
  }
  function normalize(obj) {
    const st = defaultState();
    if (!obj || typeof obj !== 'object') return st;
    st.settings = Object.assign(S.defaultSettings(), obj.settings || {});
    st.settings.enabledTypes = Object.assign(S.defaultSettings().enabledTypes, (obj.settings || {}).enabledTypes || {});
    st.staff = Array.isArray(obj.staff) ? obj.staff.map((p) => ({
      id: String(p.id), name: String(p.name || ''), active: p.active !== false,
      maxPerMonth: p.maxPerMonth === '' || p.maxPerMonth === undefined ? null : p.maxPerMonth,
      types: Object.assign({ weekdayNight: true, holidayDay: true, holidayNight: true }, p.types || {}),
    })) : [];
    st.months = obj.months && typeof obj.months === 'object' ? obj.months : {};
    return st;
  }

  let state = load() || defaultState();
  const today = new Date();
  const next = S.addMonths(today.getFullYear(), today.getMonth() + 1, 1); // 既定は翌月（来月分を作る想定）
  const ui = { tab: 'roster', y: next.y, m: next.m, busy: false };

  function ym() { return S.ymKey(ui.y, ui.m); }
  function monthData(key) {
    key = key || ym();
    if (!state.months[key]) state.months[key] = { assignments: {}, locks: {}, unavailable: {}, wishes: {} };
    const md = state.months[key];
    for (const f of ['assignments', 'locks', 'unavailable', 'wishes']) if (!md[f]) md[f] = {};
    return md;
  }
  function peekMonth(key) { return state.months[key] || null; }
  function staffName(id) { const p = state.staff.find((x) => x.id === id); return p ? p.name : '（削除済み）'; }
  function uid() { return 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

  // ---------------- 割当ロジックへの入力 ----------------
  function priorCounts() {
    const scope = state.settings.cumulativeScope;
    const out = {};
    if (scope === 'none') return out;
    const startY = scope === 'fiscalYear' ? (ui.m >= 4 ? ui.y : ui.y - 1) : ui.y;
    const startM = scope === 'fiscalYear' ? 4 : 1;
    let cur = { y: startY, m: startM };
    while (cur.y * 12 + cur.m < ui.y * 12 + ui.m) {
      const md = peekMonth(S.ymKey(cur.y, cur.m));
      if (md) {
        for (const [key, id] of Object.entries(md.assignments || {})) {
          const type = key.split('|')[1];
          out[id] = out[id] || { weekdayNight: 0, holidayDay: 0, holidayNight: 0 };
          if (type in out[id]) out[id][type]++;
        }
      }
      cur = S.addMonths(cur.y, cur.m, 1);
    }
    return out;
  }

  function externalAssignments() {
    // 前月末・翌月初の勤務（勤務間隔のチェックと「詰めすぎ」判定に使う）
    const windowDays = (Number(state.settings.restDays) || 0) + 7;
    const firstDay = S.toDayNum(S.ymd(ui.y, ui.m, 1));
    const lastDay = S.toDayNum(S.ymd(ui.y, ui.m, S.daysInMonth(ui.y, ui.m)));
    const out = [];
    for (const delta of [-1, 1]) {
      const o = S.addMonths(ui.y, ui.m, delta);
      const md = peekMonth(S.ymKey(o.y, o.m));
      if (!md) continue;
      for (const [key, id] of Object.entries(md.assignments || {})) {
        const [date, type] = key.split('|');
        const dn = S.toDayNum(date);
        if ((delta < 0 && firstDay - dn <= windowDays) || (delta > 0 && dn - lastDay <= windowDays)) out.push({ date, type, staffId: id });
      }
    }
    return out;
  }

  function buildInput() {
    const md = monthData();
    return {
      year: ui.y, month: ui.m, staff: state.staff, settings: state.settings,
      unavailable: md.unavailable, wishes: md.wishes, assignments: md.assignments, locks: md.locks,
      external: externalAssignments(), priorCounts: priorCounts(),
    };
  }

  // ---------------- 共通UI ----------------
  const $view = document.getElementById('view');
  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  let toastTimer = null;
  function toast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }
  function showStorageWarning() { document.getElementById('storage-warning').hidden = storageOk; }
  function download(filename, text, mime) {
    const blob = new Blob([text], { type: mime });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  }
  function dayClass(day) {
    if (day.national || day.custom || day.dow === 0) return 'is-sun';
    if (day.dow === 6) return 'is-sat';
    return '';
  }
  function enabledTypes() { return TYPES.filter((t) => state.settings.enabledTypes[t.id]); }

  function render() {
    document.getElementById('month-label').textContent = ui.y + '年' + ui.m + '月';
    document.querySelectorAll('.tabs [data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === ui.tab)));
    showStorageWarning();
    const fn = { roster: renderRoster, requests: renderRequests, staff: renderStaff, settings: renderSettings, data: renderData }[ui.tab];
    $view.innerHTML = fn();
  }

  function emptyStaffNotice() {
    return '<div class="empty"><p>まだ職員が登録されていません。</p>' +
      '<button type="button" class="btn primary" data-action="goto-staff">職員を登録する</button> ' +
      '<button type="button" class="btn" data-action="add-sample">サンプル職員10名で試す</button></div>';
  }

  // ---------------- 当直表 ----------------
  function renderRoster() {
    if (state.staff.length === 0) return emptyStaffNotice();
    const md = monthData();
    const input = buildInput();
    const days = S.buildDays(ui.y, ui.m, state.settings);
    const types = enabledTypes();
    const result = S.validate(input);
    const issuesByKey = {};
    for (const i of result.issues) (issuesByKey[i.key] = issuesByKey[i.key] || []).push(i);

    const errors = result.issues.filter((i) => i.level === 'error');
    const unfilled = result.issues.filter((i) => i.message === '未割当');

    let html = '<section class="toolbar">' +
      '<button type="button" class="btn primary" data-action="generate"' + (ui.busy ? ' disabled' : '') + '>' + (ui.busy ? '作成中…' : '自動作成') + '</button>' +
      '<button type="button" class="btn" data-action="clear-unlocked">ロック以外をクリア</button>' +
      '<button type="button" class="btn" data-action="lock-all">すべてロック</button>' +
      '<button type="button" class="btn" data-action="unlock-all">ロック解除</button>' +
      '<span class="spacer"></span>' +
      '<button type="button" class="btn" data-action="export-csv">CSV出力</button>' +
      '<button type="button" class="btn" data-action="print">印刷</button>' +
      '</section>' +
      '<p class="hint">「自動作成」はロック（🔒）した枠を残して、残りを割り当て直します。手で変更した枠は自動でロックされます。</p>';

    html += '<div class="status-row">' +
      statusChip(errors.length === 0 ? 'ok' : 'error', errors.length === 0 ? '必須ルール違反なし' : '必須ルール違反 ' + errors.length + '件') +
      statusChip(unfilled.length === 0 ? 'ok' : 'warn', unfilled.length === 0 ? '全枠割当済み' : '未割当 ' + unfilled.length + '枠') +
      '</div>';

    html += '<div class="layout-2col"><div class="table-wrap roster-wrap"><table class="roster"><thead><tr><th>日付</th><th>曜</th><th>区分</th>' +
      types.map((t) => '<th>' + esc(t.label) + '</th>').join('') + '</tr></thead><tbody>';

    for (const day of days) {
      const dayTypes = S.typesForDay(day, state.settings);
      const label = day.national || day.custom || (day.isHoliday ? '休日' : '');
      html += '<tr class="' + dayClass(day) + (day.isHoliday ? ' holiday-row' : '') + '">' +
        '<td class="date">' + Number(day.date.slice(8)) + '</td><td class="dow">' + day.dowLabel + '</td>' +
        '<td class="daykind">' + esc(label) + '</td>';
      for (const t of types) {
        if (!dayTypes.includes(t.id)) { html += '<td class="na">—</td>'; continue; }
        const key = day.date + '|' + t.id;
        html += rosterCell(key, md, issuesByKey[key] || [], input);
      }
      html += '</tr>';
    }
    html += '</tbody></table></div>';

    html += '<aside class="side">' + renderStats(result.counts, input.priorCounts) + renderIssues(result.issues) + '</aside></div>';
    return html;
  }

  function statusChip(level, text) { return '<span class="chip ' + level + '">' + esc(text) + '</span>'; }

  function rosterCell(key, md, issues, input) {
    const current = md.assignments[key] || '';
    const locked = !!md.locks[key];
    const reasons = S.candidateReasons(input, key);
    const ok = [], ng = [];
    for (const p of state.staff) {
      const r = reasons[p.id] || [];
      (r.length ? ng : ok).push({ p, r });
    }
    const wish = (id) => ((md.wishes[id] || []).includes(key.split('|')[0]) ? ' ★希望' : '');
    let opts = '<option value="">— 未割当 —</option>';
    if (ok.length) opts += '<optgroup label="割当可能">' + ok.map(({ p }) =>
      '<option value="' + esc(p.id) + '"' + (p.id === current ? ' selected' : '') + '>' + esc(p.name) + wish(p.id) + '</option>').join('') + '</optgroup>';
    if (ng.length) opts += '<optgroup label="条件外">' + ng.map(({ p, r }) =>
      '<option value="' + esc(p.id) + '"' + (p.id === current ? ' selected' : '') + '>⚠ ' + esc(p.name) + '（' + esc(r[0]) + '）</option>').join('') + '</optgroup>';
    if (current && !state.staff.some((p) => p.id === current)) opts += '<option value="' + esc(current) + '" selected>（削除済み）</option>';

    const err = issues.filter((i) => i.level === 'error');
    const cls = err.length ? 'has-error' : (!current ? 'is-empty' : '');
    const title = issues.map((i) => i.message).join(' / ');
    return '<td class="cell ' + cls + '"' + (title ? ' title="' + esc(title) + '"' : '') + '><div class="cell-inner">' +
      '<select data-slot="' + esc(key) + '" aria-label="' + esc(key) + '">' + opts + '</select>' +
      '<button type="button" class="lock' + (locked ? ' on' : '') + '" data-action="toggle-lock" data-slot="' + esc(key) + '" title="' +
      (locked ? 'ロック中（自動作成で変更しない）' : 'ロックする') + '" aria-pressed="' + locked + '">' + (locked ? '🔒' : '🔓') + '</button>' +
      '</div></td>';
  }

  function renderStats(counts, prior) {
    const types = enabledTypes();
    const cum = state.settings.cumulativeScope !== 'none';
    const scopeLabel = { fiscalYear: '年度累計', calendarYear: '年累計' }[state.settings.cumulativeScope];
    const rows = state.staff.filter((p) => p.active || (counts[p.id] && counts[p.id].total > 0));
    let html = '<h2>回数の集計</h2>' + (cum ? '<p class="hint">カッコ内は今月を含む' + scopeLabel + '</p>' : '') +
      '<table class="stats"><thead><tr><th>職員</th>' + types.map((t) => '<th>' + esc(t.label.replace('休日', '休')) + '</th>').join('') + '<th>計</th></tr></thead><tbody>';
    for (const p of rows) {
      const c = counts[p.id] || {};
      const pr = prior[p.id] || {};
      let total = 0, totalCum = 0;
      html += '<tr' + (p.active ? '' : ' class="inactive"') + '><td>' + esc(p.name) + '</td>';
      for (const t of types) {
        const v = c[t.id] || 0, vc = v + (pr[t.id] || 0);
        total += v; totalCum += vc;
        html += '<td>' + (p.types[t.id] ? v + (cum ? ' <small>(' + vc + ')</small>' : '') : '<span class="muted">—</span>') + '</td>';
      }
      html += '<td><b>' + total + '</b>' + (cum ? ' <small>(' + totalCum + ')</small>' : '') + '</td></tr>';
    }
    return html + '</tbody></table>';
  }

  function renderIssues(issues) {
    const errors = issues.filter((i) => i.level === 'error');
    let html = '<h2>チェック結果</h2>';
    if (errors.length === 0) html += '<p class="ok-text">必須ルールの違反はありません。</p>';
    else html += '<ul class="issues">' + errors.map((i) => {
      const [date, type] = i.key.split('|');
      return '<li><b>' + Number(date.slice(5, 7)) + '/' + Number(date.slice(8)) + ' ' + esc(TYPE_LABEL[type]) + '</b> ' +
        esc(staffName(i.staffId)) + '：' + esc(i.message) + '</li>';
    }).join('') + '</ul>';
    const lastUnfilled = monthData().lastUnfilled || [];
    if (lastUnfilled.length) {
      html += '<h3>自動作成で埋まらなかった枠</h3><ul class="issues warn">' + lastUnfilled.map((u) => {
        const [date, type] = u.key.split('|');
        return '<li><b>' + Number(date.slice(5, 7)) + '/' + Number(date.slice(8)) + ' ' + esc(TYPE_LABEL[type]) + '</b> ' + esc(u.reason) + '</li>';
      }).join('') + '</ul>';
    }
    return html;
  }

  function generateNow() {
    if (ui.busy) return;
    ui.busy = true;
    render();
    setTimeout(() => {
      try {
        const md = monthData();
        const r = S.generate(buildInput());
        md.assignments = r.assignments;
        md.lastUnfilled = r.unfilled;
        save();
        toast(r.unfilled.length ? '作成しました（未割当 ' + r.unfilled.length + '枠）' : '作成しました');
      } finally {
        ui.busy = false;
        render();
      }
    }, 30);
  }

  function rosterCsv() {
    const md = monthData();
    const types = enabledTypes();
    const rows = [['日付', '曜日', '区分'].concat(types.map((t) => t.label))];
    for (const day of S.buildDays(ui.y, ui.m, state.settings)) {
      const dayTypes = S.typesForDay(day, state.settings);
      rows.push([day.date, day.dowLabel, day.national || day.custom || (day.isHoliday ? '休日' : '平日')]
        .concat(types.map((t) => (dayTypes.includes(t.id) ? (md.assignments[day.date + '|' + t.id] ? staffName(md.assignments[day.date + '|' + t.id]) : '') : '-'))));
    }
    const cell = (v) => (/[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);
    return '﻿' + rows.map((r) => r.map((v) => cell(String(v))).join(',')).join('\r\n') + '\r\n';
  }

  function printRoster() {
    const md = monthData();
    const types = enabledTypes();
    const counts = S.validate(buildInput()).counts;
    let html = '<h1>' + ui.y + '年' + ui.m + '月 当直表</h1><table class="print-table"><thead><tr><th>日</th><th>曜</th><th>区分</th>' +
      types.map((t) => '<th>' + esc(t.label) + '</th>').join('') + '</tr></thead><tbody>';
    for (const day of S.buildDays(ui.y, ui.m, state.settings)) {
      const dayTypes = S.typesForDay(day, state.settings);
      html += '<tr class="' + dayClass(day) + '"><td>' + Number(day.date.slice(8)) + '</td><td>' + day.dowLabel + '</td><td>' +
        esc(day.national || day.custom || '') + '</td>' + types.map((t) => {
        const id = md.assignments[day.date + '|' + t.id];
        return '<td>' + (dayTypes.includes(t.id) ? esc(id ? staffName(id) : '') : '—') + '</td>';
      }).join('') + '</tr>';
    }
    html += '</tbody></table><h2>回数</h2><table class="print-table small"><tbody>' + state.staff.filter((p) => p.active).map((p) =>
      '<tr><td>' + esc(p.name) + '</td>' + types.map((t) => '<td>' + esc(t.label) + ' ' + ((counts[p.id] || {})[t.id] || 0) + '</td>').join('') +
      '<td>計 ' + ((counts[p.id] || {}).total || 0) + '</td></tr>').join('') + '</tbody></table>';
    document.getElementById('print-area').innerHTML = html;
    window.print();
  }

  // ---------------- 不可日・希望日 ----------------
  function renderRequests() {
    if (state.staff.length === 0) return emptyStaffNotice();
    const md = monthData();
    const days = S.buildDays(ui.y, ui.m, state.settings);
    const people = state.staff.filter((p) => p.active);
    let html = '<p class="hint">マスをクリックするたびに <b class="mark-ng">×</b> 不可日（必ず外す）→ <b class="mark-wish">○</b> 希望日（できるだけ入れる）→ 空欄 と切り替わります。</p>' +
      '<div class="table-wrap"><table class="requests"><thead><tr><th class="sticky">職員</th>' +
      days.map((d) => '<th class="' + dayClass(d) + '" title="' + esc(d.national || d.custom || '') + '">' + Number(d.date.slice(8)) + '<br><small>' + d.dowLabel + '</small></th>').join('') +
      '<th>×</th><th>○</th></tr></thead><tbody>';
    for (const p of people) {
      const ng = new Set(md.unavailable[p.id] || []);
      const wish = new Set(md.wishes[p.id] || []);
      html += '<tr><th class="sticky">' + esc(p.name) + '</th>' + days.map((d) => {
        const v = ng.has(d.date) ? 'ng' : wish.has(d.date) ? 'wish' : '';
        return '<td class="req ' + dayClass(d) + ' ' + v + '"><button type="button" data-action="toggle-req" data-staff="' + esc(p.id) + '" data-date="' + d.date + '" aria-label="' +
          esc(p.name + ' ' + d.date) + '">' + (v === 'ng' ? '×' : v === 'wish' ? '○' : '') + '</button></td>';
      }).join('') + '<td class="num">' + ng.size + '</td><td class="num">' + wish.size + '</td></tr>';
    }
    return html + '</tbody></table></div>';
  }

  function toggleRequest(id, date) {
    const md = monthData();
    const ng = new Set(md.unavailable[id] || []);
    const wish = new Set(md.wishes[id] || []);
    if (ng.has(date)) { ng.delete(date); wish.add(date); }
    else if (wish.has(date)) { wish.delete(date); }
    else { ng.add(date); }
    md.unavailable[id] = [...ng].sort();
    md.wishes[id] = [...wish].sort();
    save();
    render();
  }

  // ---------------- 職員 ----------------
  function renderStaff() {
    let html = '<section class="card"><h2>職員を追加</h2><p class="hint">1行に1名ずつ入力すると、まとめて追加できます。</p>' +
      '<textarea id="new-staff" rows="3" placeholder="例）\n山田 太郎\n佐藤 花子"></textarea>' +
      '<div><button type="button" class="btn primary" data-action="add-staff">追加</button></div></section>';
    if (state.staff.length === 0) return html + '<p class="hint">登録済みの職員はいません。</p>';
    html += '<section class="card"><h2>登録済みの職員（' + state.staff.length + '名）</h2>' +
      '<p class="hint">チェックを外した勤務区分には割り当てません。「月上限」が空欄なら上限なし。休止中の職員は自動作成の対象外です。</p>' +
      '<div class="table-wrap"><table class="staff"><thead><tr><th>名前</th>' + TYPES.map((t) => '<th>' + esc(t.label) + '</th>').join('') +
      '<th>月上限</th><th>在籍</th><th></th></tr></thead><tbody>';
    state.staff.forEach((p, idx) => {
      html += '<tr' + (p.active ? '' : ' class="inactive"') + '>' +
        '<td><input type="text" value="' + esc(p.name) + '" data-field="name" data-staff="' + esc(p.id) + '" aria-label="名前"></td>' +
        TYPES.map((t) => '<td class="center"><input type="checkbox" data-field="type" data-type="' + t.id + '" data-staff="' + esc(p.id) + '"' + (p.types[t.id] ? ' checked' : '') + ' aria-label="' + esc(t.label) + '"></td>').join('') +
        '<td><input type="number" min="0" max="31" class="num-input" value="' + (p.maxPerMonth ?? '') + '" data-field="max" data-staff="' + esc(p.id) + '" aria-label="月上限"></td>' +
        '<td class="center"><input type="checkbox" data-field="active" data-staff="' + esc(p.id) + '"' + (p.active ? ' checked' : '') + ' aria-label="在籍"></td>' +
        '<td class="nowrap"><button type="button" class="btn small ghost" data-action="move-staff" data-dir="-1" data-staff="' + esc(p.id) + '"' + (idx === 0 ? ' disabled' : '') + ' aria-label="上へ">↑</button>' +
        '<button type="button" class="btn small ghost" data-action="move-staff" data-dir="1" data-staff="' + esc(p.id) + '"' + (idx === state.staff.length - 1 ? ' disabled' : '') + ' aria-label="下へ">↓</button>' +
        '<button type="button" class="btn small danger" data-action="delete-staff" data-staff="' + esc(p.id) + '">削除</button></td></tr>';
    });
    return html + '</tbody></table></div></section>';
  }

  function addStaff(names) {
    const list = names.map((s) => s.trim()).filter(Boolean);
    for (const name of list) state.staff.push({ id: uid(), name, active: true, maxPerMonth: null, types: { weekdayNight: true, holidayDay: true, holidayNight: true } });
    save();
    return list.length;
  }

  // ---------------- ルール設定 ----------------
  function renderSettings() {
    const s = state.settings;
    const customText = (s.customHolidays || []).map((h) => h.date + (h.name ? ' ' + h.name : '')).join('\n');
    const hol = H.listHolidays(ui.y);
    let html = '<section class="card"><h2>勤務区分</h2>' +
      TYPES.map((t) => '<label class="check"><input type="checkbox" data-setting="type" data-type="' + t.id + '"' + (s.enabledTypes[t.id] ? ' checked' : '') + '> ' + esc(t.label) + '</label>').join('') +
      '<label class="check"><input type="checkbox" data-setting="saturdayAsHoliday"' + (s.saturdayAsHoliday ? ' checked' : '') + '> 土曜日を休日として扱う（休日日直・休日当直の枠を作る）</label></section>';

    html += '<section class="card"><h2>勤務間隔</h2>' +
      '<label class="field">勤務の前後 <input type="number" min="0" max="14" class="num-input" data-setting="restDays" value="' + Number(s.restDays) + '"> 日以内に、同じ人の別の勤務を入れない</label>' +
      '<p class="hint">例: 1 = 当直明けの翌日には入れない（中1日以上あける）。2 = 前後2日は入れない。0 = 制限なし。前月・翌月に保存済みの当直表があれば月またぎもチェックします。</p>' +
      '<label class="check"><input type="checkbox" data-setting="allowSameDayDayNight"' + (s.allowSameDayDayNight ? ' checked' : '') + '> 同じ日の「休日日直＋休日当直」を同じ人が続けて担当してよい</label></section>';

    html += '<section class="card"><h2>回数の均等化</h2>' +
      ['none:今月だけで均等にする', 'fiscalYear:年度（4月〜翌3月）の累計で均等にする', 'calendarYear:暦年（1月〜12月）の累計で均等にする'].map((o) => {
        const [v, l] = o.split(':');
        return '<label class="check"><input type="radio" name="cum" data-setting="cumulativeScope" value="' + v + '"' + (s.cumulativeScope === v ? ' checked' : '') + '> ' + l + '</label>';
      }).join('') +
      '<p class="hint">累計を使うと、前の月に少なかった人へ多めに割り当てます。年度途中で加わった職員は累計が少ないため、多めに割り当てられる点に注意してください（その場合は「今月だけ」に切り替えるか、手動で調整してください）。</p></section>';

    html += '<section class="card"><h2>施設独自の休日</h2>' +
      '<p class="hint">年末年始など、祝日以外で休日扱いにしたい日を1行ずつ入力します。<code>12-29 年末年始</code>（毎年）または <code>2027-01-04 施設休日</code>（その年のみ）の形式です。</p>' +
      '<textarea id="custom-holidays" rows="6" placeholder="12-29 年末年始\n12-30 年末年始\n12-31 年末年始\n01-02 年末年始\n01-03 年末年始">' + esc(customText) + '</textarea>' +
      '<div><button type="button" class="btn primary" data-action="save-holidays">休日を保存</button> ' +
      '<button type="button" class="btn" data-action="preset-newyear">年末年始（12/29〜1/3）を入れる</button></div></section>';

    html += '<section class="card"><h2>' + ui.y + '年の祝日（自動計算）</h2>' +
      (hol.length ? '<ul class="holiday-list">' + hol.map((h) => '<li><span>' + Number(h.date.slice(5, 7)) + '/' + Number(h.date.slice(8)) + '（' + S.DOW_JA[new Date(h.date + 'T00:00:00Z').getUTCDay()] + '）</span> ' + esc(h.name) + '</li>').join('') + '</ul>'
        : '<p class="warn-text">この年は祝日の自動計算の対象外です（対応: ' + H.MIN_YEAR + '〜' + H.MAX_YEAR + '年）。施設独自の休日で登録してください。</p>') +
      '<p class="hint">祝日は「国民の祝日に関する法律」に沿って計算しています。春分の日・秋分の日は近似式による計算のため、国立天文台が毎年2月に公表する翌年の暦要項（内閣府の祝日一覧）と照合してください。法改正による変更は自動では反映されません。</p></section>';
    return html;
  }

  function parseCustomHolidays(text) {
    const out = [], bad = [];
    for (const line of text.split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      const m = t.match(/^(\d{4}-\d{2}-\d{2}|\d{2}-\d{2})(?:\s+(.+))?$/);
      if (!m) { bad.push(t); continue; }
      out.push({ date: m[1], name: (m[2] || '').trim() });
    }
    return { out, bad };
  }

  // ---------------- データ管理 ----------------
  function renderData() {
    const months = Object.keys(state.months).filter((k) => Object.keys(state.months[k].assignments || {}).length).sort();
    return '<section class="card"><h2>バックアップ</h2>' +
      '<p class="hint">データはこのパソコンのブラウザ内にだけ保存されています（サーバーには送信しません）。ブラウザのデータ削除やPCの入れ替えで消えるため、定期的にファイルへ保存してください。</p>' +
      '<button type="button" class="btn primary" data-action="export-json">JSONファイルに保存</button> ' +
      '<label class="btn">JSONファイルから読み込む<input type="file" id="import-json" accept="application/json,.json" hidden></label></section>' +
      '<section class="card"><h2>保存済みの月</h2>' + (months.length ? '<p>' + months.map(esc).join('、') + '</p>' : '<p class="hint">まだありません。</p>') +
      '<button type="button" class="btn" data-action="clear-month">' + ui.y + '年' + ui.m + '月の割当・不可日をすべて消す</button></section>' +
      '<section class="card"><h2>初期化</h2><p class="hint">職員・設定・すべての月のデータを削除します。元に戻せません。</p>' +
      '<button type="button" class="btn danger" data-action="reset-all">すべて初期化</button></section>' +
      '<section class="card"><h2>個人情報について</h2><p class="hint">このアプリに入力するのは職員の氏名と勤務希望のみを想定しています。患者情報は入力しないでください。院内PCで使う場合は、所属施設の情報セキュリティ規程に従ってください。</p></section>';
  }

  // ---------------- イベント ----------------
  document.querySelector('.tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    ui.tab = b.dataset.tab;
    render();
  });
  document.querySelector('.month-nav').addEventListener('click', (e) => {
    const b = e.target.closest('[data-action]');
    if (!b) return;
    const n = S.addMonths(ui.y, ui.m, b.dataset.action === 'prev-month' ? -1 : 1);
    ui.y = n.y; ui.m = n.m;
    render();
  });

  $view.addEventListener('click', (e) => {
    const b = e.target.closest('[data-action]');
    if (!b) return;
    const md = monthData();
    switch (b.dataset.action) {
      case 'goto-staff': ui.tab = 'staff'; break;
      case 'add-sample':
        addStaff(['技師A', '技師B', '技師C', '技師D', '技師E', '技師F', '技師G', '技師H', '技師I', '技師J']);
        toast('サンプル職員を10名追加しました');
        break;
      case 'generate': generateNow(); return;
      case 'clear-unlocked':
        for (const k of Object.keys(md.assignments)) if (!md.locks[k]) delete md.assignments[k];
        md.lastUnfilled = [];
        save(); toast('ロック以外の割当を消しました');
        break;
      case 'lock-all':
        for (const k of Object.keys(md.assignments)) md.locks[k] = true;
        save(); toast('割当済みの枠をすべてロックしました');
        break;
      case 'unlock-all': md.locks = {}; save(); toast('ロックを解除しました'); break;
      case 'toggle-lock': {
        const k = b.dataset.slot;
        if (md.locks[k]) delete md.locks[k]; else md.locks[k] = true;
        save();
        break;
      }
      case 'export-csv': download('当直表_' + ym() + '.csv', rosterCsv(), 'text/csv'); return;
      case 'print': printRoster(); return;
      case 'toggle-req': toggleRequest(b.dataset.staff, b.dataset.date); return;
      case 'add-staff': {
        const n = addStaff(document.getElementById('new-staff').value.split(/\r?\n/));
        toast(n ? n + '名追加しました' : '名前を入力してください');
        break;
      }
      case 'move-staff': {
        const i = state.staff.findIndex((p) => p.id === b.dataset.staff);
        const j = i + Number(b.dataset.dir);
        if (i < 0 || j < 0 || j >= state.staff.length) return;
        [state.staff[i], state.staff[j]] = [state.staff[j], state.staff[i]];
        save();
        break;
      }
      case 'delete-staff': {
        const p = state.staff.find((x) => x.id === b.dataset.staff);
        if (!p || !confirm(p.name + ' さんを削除しますか？\n（過去の当直表では「削除済み」と表示されます。休止にするだけなら「在籍」のチェックを外してください）')) return;
        state.staff = state.staff.filter((x) => x.id !== p.id);
        save();
        break;
      }
      case 'save-holidays': {
        const { out, bad } = parseCustomHolidays(document.getElementById('custom-holidays').value);
        if (bad.length) { alert('形式が正しくない行があります:\n' + bad.join('\n') + '\n\n「12-29 年末年始」または「2027-01-04 施設休日」の形式で入力してください。'); return; }
        state.settings.customHolidays = out;
        save(); toast('施設独自の休日を保存しました');
        break;
      }
      case 'preset-newyear': {
        const ta = document.getElementById('custom-holidays');
        const preset = ['12-29 年末年始', '12-30 年末年始', '12-31 年末年始', '01-02 年末年始', '01-03 年末年始'];
        const lines = ta.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        for (const l of preset) if (!lines.some((x) => x.slice(0, 5) === l.slice(0, 5))) lines.push(l);
        ta.value = lines.join('\n');
        toast('入力欄に追加しました。「休日を保存」を押すと反映されます（1/1は祝日として自動計算されます）');
        return;
      }
      case 'export-json': {
        const d = new Date();
        download('当直表データ_' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') + '.json',
          JSON.stringify(state, null, 2), 'application/json');
        return;
      }
      case 'clear-month':
        if (!confirm(ui.y + '年' + ui.m + '月の割当・ロック・不可日・希望日をすべて消しますか？')) return;
        delete state.months[ym()];
        save();
        break;
      case 'reset-all':
        if (!confirm('すべてのデータを削除します。よろしいですか？\n（先にJSONファイルに保存しておくことをおすすめします）')) return;
        state = defaultState();
        save();
        break;
      default: return;
    }
    render();
  });

  $view.addEventListener('change', (e) => {
    const el = e.target;
    if (el.matches('select[data-slot]')) {
      const md = monthData();
      const k = el.dataset.slot;
      if (el.value) md.assignments[k] = el.value; else delete md.assignments[k];
      md.locks[k] = true; // 手で決めた枠は自動作成で上書きしない
      save();
      render();
      return;
    }
    if (el.dataset.field) {
      const p = state.staff.find((x) => x.id === el.dataset.staff);
      if (!p) return;
      if (el.dataset.field === 'name') p.name = el.value.trim() || p.name;
      if (el.dataset.field === 'type') p.types[el.dataset.type] = el.checked;
      if (el.dataset.field === 'active') p.active = el.checked;
      if (el.dataset.field === 'max') p.maxPerMonth = el.value === '' ? null : Math.max(0, Number(el.value));
      save();
      render();
      return;
    }
    if (el.dataset.setting) {
      const s = state.settings;
      const k = el.dataset.setting;
      if (k === 'type') s.enabledTypes[el.dataset.type] = el.checked;
      else if (k === 'restDays') s.restDays = Math.max(0, Math.min(14, Number(el.value) || 0));
      else if (k === 'cumulativeScope') s.cumulativeScope = el.value;
      else s[k] = el.checked;
      save();
      render();
      toast('設定を保存しました');
      return;
    }
    if (el.id === 'import-json' && el.files && el.files[0]) {
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const obj = JSON.parse(reader.result);
          if (!obj || !Array.isArray(obj.staff)) throw new Error('当直表アシストのデータではありません');
          if (!confirm('現在のデータを、読み込んだファイルの内容で置き換えます。よろしいですか？')) return;
          state = normalize(obj);
          save();
          render();
          toast('読み込みました');
        } catch (err) {
          alert('読み込めませんでした: ' + err.message);
        }
      };
      reader.readAsText(el.files[0]);
    }
  });

  if (!storageOk) showStorageWarning();
  render();
})();
