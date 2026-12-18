/* 当直表アシスト — 画面とデータ保存 */
(function () {
  'use strict';
  const S = window.DutyScheduler;
  const H = window.JPHolidays;
  const R = window.DutyRules;
  const A = window.DutyAccess;
  const MEMBER_KEY = 'dutyRoster.member'; // 職員の端末: 配布リンクで受け取ったデータと、入力中の希望
  const SESSION_KEY = 'dutyRoster.session';
  const STORAGE_KEY = 'dutyRoster.v1'; // 旧版のデータもこのキーのまま読み込んで移行する
  const TYPES = S.SHIFT_TYPES;
  const TYPE_LABEL = R.TYPE_LABEL; // 設定の「勤務の名前」で書き換わる
  const DOW = S.DOW_JA;
  const DEFAULT_WORK_DOWS = [1, 2, 3, 4, 5];
  const ALL_WORK_DOWS = [1, 2, 3, 4, 5, 6, 0, 7]; // 7 = 祝日・施設の休日
  const DOW_ORDER = [1, 2, 3, 4, 5, 6, 0, 7];
  const dowLabel = (d) => d === 7 ? '祝' : DOW[d];

  // ---------------- 状態・保存 ----------------
  function defaultState() {
    const settings = S.defaultSettings();
    return { version: 13, settings, departments: [], empTypes: [], masters: [], staff: [], rules: S.defaultRules(settings), months: {}, auth: defaultAuth() };
  }
  function defaultAuth() { return { enabled: false, adminSalt: '', adminHash: '' };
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
    const defs = S.defaultSettings().shiftDefs, saved = (obj.settings || {}).shiftDefs || {};
    st.settings.shiftDefs = Object.fromEntries(Object.keys(defs).map((k) => [k, Object.assign({}, defs[k], saved[k] || {})]));
    st.settings.regularDay = Object.assign(S.defaultSettings().regularDay, (obj.settings || {}).regularDay || {});
    st.staff = Array.isArray(obj.staff) ? obj.staff.map((p) => ({
      id: String(p.id), name: String(p.name || ''), active: p.active !== false,
      maxPerMonth: p.maxPerMonth === '' || p.maxPerMonth === undefined ? null : p.maxPerMonth,
      nightMax: p.nightMax === '' || p.nightMax === undefined || p.nightMax === null ? null : Number(p.nightMax),
      dutyPreset: p.dutyPreset ? String(p.dutyPreset) : '',
      types: Object.assign({ weekdayNight: true, holidayDay: true, holidayNight: true }, p.types || {}),
      tags: Array.isArray(p.tags) ? p.tags.map(String) : [],
      workDows: Array.isArray(p.workDows) ? p.workDows.map(Number) : DEFAULT_WORK_DOWS.slice(),
      dept: p.dept ? String(p.dept) : '',
      leader: !!p.leader,
      empType: p.empType ? String(p.empType) : '',
      loginId: p.loginId ? String(p.loginId) : '',
      pinHash: p.pinHash ? String(p.pinHash) : '',
      // 施設で作ったマスタの項目 {マスタid: [項目id]}
      attrs: p.attrs && typeof p.attrs === 'object' ? Object.fromEntries(Object.entries(p.attrs).map(([k, v]) => [String(k), Array.isArray(v) ? v.map(String) : []])) : {},
    })) : [];
    st.auth = Object.assign(defaultAuth(), obj.auth || {});
    if (!st.auth.adminHash) st.auth.enabled = false;
    st.empTypes = Array.isArray(obj.empTypes) ? obj.empTypes.filter((d) => d && d.id).map((d) => ({
      id: String(d.id), name: String(d.name || ''),
      // 区分の既定の出勤曜日（null = 指定なし）。旧データでは正職員・正規職員だけ月〜金にする
      workDows: Array.isArray(d.workDows) ? d.workDows.map(Number) : d.workDows === null ? null : defaultEmpDows(String(d.name || '')),
      // 区分として入れる勤務（false = この区分の職員は入れない）。未設定の旧データは、正職員だけ入れる
      types: Object.assign(defaultEmpTypes(String(d.name || '')), d.types && typeof d.types === 'object' ? d.types : {}),
    })) : [];
    st.masters = Array.isArray(obj.masters) ? obj.masters.filter((m) => m && m.id).map((m) => ({ id: String(m.id), name: String(m.name || ''), multi: !!m.multi, items: Array.isArray(m.items) ? m.items.filter((d) => d && d.id).map((d) => Object.assign({ id: String(d.id), name: String(d.name || '') }, d.types && typeof d.types === 'object' ? { types: Object.assign({}, d.types) } : {})) : [] })) : [];
    st.departments = Array.isArray(obj.departments) ? obj.departments.filter((d) => d && d.id).map((d) => ({ id: String(d.id), name: String(d.name || '') })) : [];
    // 旧版（条件の仕組みがない版）は、勤務間隔などの設定から条件を作る
    st.rules = Array.isArray(obj.rules) ? obj.rules : S.defaultRules(st.settings);
    // 版3: 休日勤務の代休（土曜夜勤 → 代休2日など）を初期の条件に追加した
    if (Array.isArray(obj.rules) && (obj.version || 1) < 3 && !st.rules.some((r) => r.type === 'holidayCompOff')) {
      st.rules.push(R.createRule('holidayCompOff', { params: { countStart: true, countAke: true, after: 30, before: 6 } }));
    }
    // 版4: 土曜の扱い・施設の休日を、基本設定から「休日・診療日」の条件へ移した
    if (Array.isArray(obj.rules) && (obj.version || 1) < 4 && !st.rules.some((r) => r.type === 'clinicCalendar')) {
      st.rules.unshift(S.defaultRules(st.settings)[0]);
    }
    // 版5: 回数の初期条件を「月の夜勤・休日日勤の均等化」「夜勤は週1回まで」「休日日勤は月1回まで」に変えた。
    //      旧版の初期のままの均等化の条件だけを置き換える（利用者が作った条件はそのまま）
    if (Array.isArray(obj.rules) && (obj.version || 1) < 5) {
      const isOldDefault = (r) => r.type === 'balance' && ((!r.label && (r.params || {}).mode !== 'sum' && !((r.params || {}).types || []).length) || r.label === '合計回数の均等化');
      const at = st.rules.findIndex(isOldDefault);
      if (at >= 0 && !st.rules.some((r) => r.label === '夜勤は週1回まで')) {
        st.rules = st.rules.filter((r) => !isOldDefault(r));
        st.rules.splice(Math.min(at, st.rules.length), 0, ...S.shiftCountRules());
      }
    }
    // 版6: 出勤曜日を当直の対象日にも使うようにした（祝 = 7 を追加）。全職員 月〜金、正職員だけ土日祝も出勤日にする。
    //      雇用区分が未設定の職員は、これまでどおり休日の当直に入れるよう土日祝も出勤日にする
    if ((obj.version || 1) < 6) {
      const regularIds = new Set();
      for (const d of st.empTypes) {
        if (isRegularEmp(d.name)) { d.workDows = [...new Set([...(d.workDows || []), ...ALL_WORK_DOWS])].sort(); regularIds.add(d.id); }
        else if (!Array.isArray(d.workDows) || !d.workDows.length) d.workDows = DEFAULT_WORK_DOWS.slice();
      }
      const known = new Set(st.empTypes.map((d) => d.id));
      for (const p of st.staff) {
        if (regularIds.has(p.empType) || !p.empType || !known.has(p.empType)) p.workDows = [...new Set([...p.workDows, 6, 0, 7])].sort();
      }
    }
    // 版7: 連続勤務の代休は、休日勤務の代休の日数を超えて追加しない（既定）。そのため休日勤務の代休を
    //      勤務の6日前から取れるようにする（月〜金の勤務のあと土曜夜勤をすると7日連続になるため）
    if (Array.isArray(obj.rules) && (obj.version || 1) < 7) {
      for (const r of st.rules) if (r.type === 'holidayCompOff' && r.params && !(Number(r.params.before) > 0)) r.params.before = 6;
    }
    // 版8: 年末年始（12/29〜31・1/2・1/3）を施設の休日に入れる（「診療日にする日」に入れた日は除く）
    if (Array.isArray(obj.rules) && (obj.version || 1) < 8) {
      const cal = st.rules.find((r) => r.type === 'clinicCalendar');
      if (cal) {
        cal.params = cal.params || {};
        const work = new Set((cal.params.workDates || []).map((h) => h.date));
        cal.params.offDates = S.withNewYear(cal.params.offDates).filter((h) => !(work.has(h.date) && S.NEW_YEAR_OFF.some((x) => x.date === h.date)));
      }
    }
    st.months = obj.months && typeof obj.months === 'object' ? obj.months : {};
    // 版9: 「日」（日勤希望）は「○」に一本化。これまでの「日」は「○」へ移す
    if ((obj.version || 1) < 9) {
      for (const md of Object.values(st.months)) {
        if (!md || !md.wishDay) continue;
        md.wishes = md.wishes || {};
        for (const [id, list] of Object.entries(md.wishDay)) md.wishes[id] = [...new Set((md.wishes[id] || []).concat(list || []))].sort();
        delete md.wishDay;
      }
    }
    // 版10: 「新人だけにしない」を職員のKPの印＋部署ごとの必要人数に変更（職員を個別に選んでいた設定を移す）
    if (Array.isArray(obj.rules) && (obj.version || 1) < 10) {
      for (const r of st.rules) {
        const sf = r.type === 'dayStaffMin' && r.params && r.params.staff;
        if (!sf || sf.mode !== 'staff' || !sf.dept) continue;
        for (const p of st.staff) if ((sf.ids || []).includes(p.id)) p.leader = true;
        r.params.staff = { mode: 'deptLeaders', depts: [sf.dept], tags: [], ids: [] };
      }
    }
    // 版11: 以前の「欠かせない職員」で職員を選ばずに残った空の条件を消す（誰も当てはまらず、毎日「不足」と出ていた）
    if (Array.isArray(obj.rules) && (obj.version || 1) < 11) {
      st.rules = st.rules.filter((r) => !(r.type === 'dayStaffMin' && r.params && r.params.staff && r.params.staff.mode === 'staff' && 'dept' in r.params.staff && !(r.params.staff.ids || []).length));
    }
    // 版12: 夜勤希望・休日日勤希望をほぼ必須にする（希望の条件の重みを 50 に引き上げる。すでに 50 以上ならそのまま）
    if (Array.isArray(obj.rules) && (obj.version || 1) < 12) {
      for (const r of st.rules) if (r.type === 'wishes' && r.level !== 'hard' && !(Number(r.weight) >= 50)) r.weight = 50;
    }
    // 版13: 休日勤務の代休は、発生した月のうちに取る（勤務の前の日でもよい）
    if (Array.isArray(obj.rules) && (obj.version || 1) < 13) {
      for (const r of st.rules) if (r.type === 'holidayCompOff' && r.params) r.params.deadline = 'monthAny';
    }
    st.version = 13;
    return st;
  }

  let state = load() || defaultState();
  function applyLabels() {
    R.setTypeLabels(Object.fromEntries(Object.entries(state.settings.shiftDefs || {}).map(([k, d]) => [k, d.label])));
  }
  applyLabels();
  function timeRange(d) { return d ? d.start + '〜' + (d.end <= d.start ? '翌' : '') + d.end : ''; }
  const today = new Date();
  const next = S.addMonths(today.getFullYear(), today.getMonth() + 1, 1); // 既定は翌月（来月分を作る想定）
  const ui = { tab: 'roster', y: next.y, m: next.m, busy: false };

  function ym() { return S.ymKey(ui.y, ui.m); }
  function monthData(key) {
    key = key || ym();
    if (!state.months[key]) state.months[key] = {};
    const md = state.months[key];
    for (const f of ['assignments', 'locks', 'unavailable', 'wishes', 'wishNight', 'leave', 'leaveAM', 'leavePM', 'trip', 'compOff']) if (!md[f]) md[f] = {};
    return md;
  }
  function peekMonth(key) { return state.months[key] || null; }
  function staffById(id) { return state.staff.find((x) => x.id === id); }
  function staffName(id) { const p = staffById(id); return p ? p.name : '（削除済み）'; }
  function uid() { return 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function allTags() { return [...new Set(state.staff.flatMap((p) => p.tags || []))].sort(); }
  function deptById(id) { return (state.departments || []).find((d) => d.id === id); }
  function deptName(id) { const d = deptById(id); return d ? d.name : '（削除済みの部署）'; }
  function findOrAddDept(name) {
    const n = String(name || '').trim();
    if (!n) return '';
    let d = state.departments.find((x) => x.name === n);
    if (!d) { d = { id: 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: n }; state.departments.push(d); }
    return d.id;
  }
  function empTypeById(id) { return (state.empTypes || []).find((d) => d.id === id); }
  function empTypeName(id) { const d = empTypeById(id); return d ? d.name : '（削除済みの区分）'; }
  /** 区分名から既定の出勤曜日を決める: 全職員 月〜金、正職員・正規職員だけ土日祝も */
  function isRegularEmp(name) { return /^正(規)?職員$/.test(String(name || '').trim()); }
  /** 区分の既定の「入れる勤務」: 正職員（正規職員）だけ夜勤・休日日勤に入れる */
  function defaultEmpTypes(name) { const ok = isRegularEmp(name); return Object.fromEntries(S.SHIFT_TYPES.map((t) => [t.id, ok])); }
  function defaultEmpDows(name) { return isRegularEmp(name) ? ALL_WORK_DOWS.slice() : DEFAULT_WORK_DOWS.slice(); }
  function findOrAddEmpType(name) {
    const n = String(name || '').trim();
    if (!n) return '';
    let d = state.empTypes.find((x) => x.name === n);
    if (!d) { d = { id: 'e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: n, workDows: defaultEmpDows(n), types: defaultEmpTypes(n) }; state.empTypes.push(d); }
    return d.id;
  }
  /** 職員に、雇用区分の既定の出勤曜日を当てはめる（区分に指定がなければ何もしない） */
  function applyEmpDows(p) {
    const t = empTypeById(p.empType);
    if (t && Array.isArray(t.workDows) && t.workDows.length) p.workDows = t.workDows.slice().sort();
  }
  const EMP_PRESET = ['正職員', '嘱託職員', 'パート職員', '臨時職員'];
  const H_NAMES = { staffName, deptName, empTypeName, masterItemName: (k) => S.masterItemName(state.masters, k) };
  function mdLabel(date) { return Number(date.slice(5, 7)) + '/' + Number(date.slice(8)); }

  // ---------------- 割当エンジンへの入力 ----------------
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

  /** 前月・翌月の当直、休、代休（勤務間隔・連続勤務の月またぎ判定に使う） */
  function adjacentData() {
    const external = [], leave = {}, trip = {}, leaveAM = {}, leavePM = {}, compOff = {};
    for (const delta of [-1, 1]) {
      const o = S.addMonths(ui.y, ui.m, delta);
      const md = peekMonth(S.ymKey(o.y, o.m));
      if (!md) continue;
      for (const [key, id] of Object.entries(md.assignments || {})) {
        const [date, type] = key.split('|');
        external.push({ date, type, staffId: id });
      }
      for (const [id, dates] of Object.entries(md.leave || {})) (leave[id] = leave[id] || []).push(...dates);
      for (const [id, dates] of Object.entries(md.trip || {})) (trip[id] = trip[id] || []).push(...dates);
      for (const [id, dates] of Object.entries(md.leaveAM || {})) (leaveAM[id] = leaveAM[id] || []).push(...dates);
      for (const [id, dates] of Object.entries(md.leavePM || {})) (leavePM[id] = leavePM[id] || []).push(...dates);
      for (const [id, list] of Object.entries(md.compOff || {})) (compOff[id] = compOff[id] || []).push(...list.map((c) => ({ date: c.date, auto: false })));
    }
    return { external, leave, trip, leaveAM, leavePM, compOff };
  }

  function buildInput() {
    const md = monthData();
    const adj = adjacentData();
    const leave = {}, trip = {}, leaveAM = {}, leavePM = {}, compOff = {};
    for (const p of state.staff) {
      leave[p.id] = (md.leave[p.id] || []).concat(adj.leave[p.id] || []);
      trip[p.id] = (md.trip[p.id] || []).concat(adj.trip[p.id] || []);
      leaveAM[p.id] = (md.leaveAM[p.id] || []).concat(adj.leaveAM[p.id] || []);
      leavePM[p.id] = (md.leavePM[p.id] || []).concat(adj.leavePM[p.id] || []);
      compOff[p.id] = (md.compOff[p.id] || []).concat(adj.compOff[p.id] || []);
    }
    return {
      year: ui.y, month: ui.m, staff: state.staff, departments: state.departments, empTypes: state.empTypes, masters: state.masters, settings: state.settings, rules: state.rules,
      unavailable: md.unavailable, wishes: md.wishes, wishNight: md.wishNight, assignments: md.assignments, locks: md.locks,
      leave, trip, leaveAM, leavePM, compOff, external: adj.external, priorCounts: priorCounts(),
    };
  }

  /** 当直・休などを手で変えたあと、自動の代休を入れ直す */
  function refreshCompOff() {
    const md = monthData();
    const r = S.recomputeCompOffs(buildInput());
    md.compOff = r.compOff;
    md.compOffNotes = r.compOffNotes;
  }

  // ---------------- 共通UI ----------------
  const $view = document.getElementById('view');
  const $dialog = document.getElementById('rule-dialog');
  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  let toastTimer = null;
  function toast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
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
  function readJsonFile(file, onLoad) {
    const reader = new FileReader();
    reader.onload = () => {
      try { onLoad(JSON.parse(reader.result)); }
      catch (err) { alert('読み込めませんでした: ' + err.message); }
    };
    reader.readAsText(file);
  }
  function dayClass(day) {
    if (day.national || day.custom || day.dow === 0) return 'is-sun';
    if (day.dow === 6) return 'is-sat';
    return '';
  }
  function enabledTypes() { return TYPES.filter((t) => state.settings.enabledTypes[t.id]); }
  function compOffOnDate(md, date) {
    const out = [];
    for (const [id, list] of Object.entries(md.compOff)) {
      const c = list.find((x) => x.date === date);
      if (c) out.push({ id, auto: c.auto });
    }
    return out;
  }
  /** 「休日・診療日」の条件を反映した設定（日の休日判定・枠の作成に使う） */
  function calSettings() { return S.effectiveSettings(state.settings, state.rules); }
  function hasCompOffRule() {
    return state.rules.some((r) => { const d = r.enabled !== false && R.get(r.type); return d && (d.compOffDemand || d.compOffCredits); });
  }

  function render() {
    document.getElementById('month-label').textContent = ui.y + '年' + ui.m + '月';
    showStorageWarning();
    renderSessionBar();
    const tabs = document.querySelector('.tabs'), nav = document.querySelector('.month-nav');
    document.body.classList.toggle('member-mode', memberMode());
    // 職員の端末（配布リンクを受け取った端末）
    if (memberMode()) { tabs.hidden = true; nav.hidden = true; $view.innerHTML = renderMember(); return; }
    // ログイン機能がオンで、まだログインしていない
    if (!isAdmin() && !isStaffRole()) { tabs.hidden = true; nav.hidden = true; $view.innerHTML = renderLogin(); return; }
    tabs.hidden = false; nav.hidden = false;
    const staffRole = isStaffRole();
    if (staffRole && !STAFF_TABS.includes(ui.tab)) ui.tab = 'requests';
    document.querySelectorAll('.tabs [data-tab]').forEach((b) => {
      b.hidden = staffRole && !STAFF_TABS.includes(b.dataset.tab);
      b.setAttribute('aria-selected', String(b.dataset.tab === ui.tab));
    });
    if (staffRole) {
      if (ui.tab !== 'requests' && !staffCanSee(ym())) { $view.innerHTML = notPublishedNotice(); return; }
      $view.innerHTML = ui.tab === 'requests' ? renderMyRequests() : ui.tab === 'roster' ? renderRosterReadOnly() : renderPersonal();
      return;
    }
    const fn = { roster: renderRoster, personal: renderPersonal, requests: renderRequests, rules: renderRules, staff: renderStaff, depts: renderDepts, masters: renderMasters, settings: renderSettings, data: renderData, access: renderAccess }[ui.tab];
    $view.innerHTML = (ui.tab === 'roster' || ui.tab === 'personal' ? publishBar() : '') + fn();
  }

  // ---------------- 職員への公開（翌月までは自動、2か月先からは管理者が公開） ----------------
  function autoPublishLimit() {
    const now = new Date();
    const n = S.addMonths(now.getFullYear(), now.getMonth() + 1, 1);
    return S.ymKey(n.y, n.m);
  }
  /** 職員がこの月の勤務表を見られるか（当月以前と翌月は常に。2か月以上先は管理者が公開した月だけ） */
  function staffCanSee(key) { return key <= autoPublishLimit() || !!(state.months[key] && state.months[key].published); }
  function notPublishedNotice() {
    return '<section class="card"><h2>' + ui.y + '年' + ui.m + '月の勤務表</h2><p>この月の勤務表は、まだ公開されていません。管理者が公開すると見られるようになります。</p>' +
      '<p class="hint">翌月までの勤務表はいつでも見られます。希望の入力は「不可日・年休・希望」タブから先の月の分もできます。</p></section>';
  }
  function publishBar() {
    if (!state.staff.length) return '';
    const key = ym();
    if (key <= autoPublishLimit()) return '<p class="publish-bar auto">職員への公開: <b>公開中</b>（翌月までは自動で公開されます）</p>';
    const on = !!(state.months[key] && state.months[key].published);
    return '<p class="publish-bar' + (on ? ' on' : '') + '"><label class="check-inline"><input type="checkbox" data-publish="' + key + '"' + (on ? ' checked' : '') + '> ' + ui.y + '年' + ui.m + '月の勤務表を職員に公開する</label>' +
      ' <small class="hint">' + (on ? '職員のログイン画面と、これから作る配布リンクで見られます。' : '2か月以上先の月は、公開するまで職員には見えません（希望の入力はできます）。') + '</small></p>';
  }

  function emptyStaffNotice() {
    return '<div class="empty"><p>まだ職員が登録されていません。</p>' +
      '<button type="button" class="btn primary" data-action="goto-staff">職員を登録する</button> ' +
      '<div class="sample-row empty-sample">' + sampleControl() + '</div></div>';
  }
  /** サンプル職員の人数を入れて追加する入力欄（人数は前回の値を覚えておく） */
  function sampleControl() {
    return '<label class="sample-n">サンプル職員を <input type="number" id="sample-n" class="num-input" min="1" max="100" value="' + (ui.sampleN || 10) + '" aria-label="サンプル職員の人数"> 名</label> ' +
      '<label class="check-inline"><input type="checkbox" id="sample-assign"' + (ui.sampleAssign === false ? '' : ' checked') + '> 部署・雇用区分も自動で振り分ける</label> ' +
      '<button type="button" class="btn" data-action="add-sample">追加して試す</button>';
  }
  const SAMPLE_DEPTS = ['病理', '生理', '生化学', '血液', '輸血'];
  /**
   * 試用のため、部署・雇用区分が未設定の職員に自動で振り分ける。
   * 一覧が空なら、部署は 病理・生理・生化学・血液・輸血、雇用区分は 正職員・嘱託職員・パート職員・臨時職員 を作る。
   * 部署は一覧の順に均等に、雇用区分は10人に8人を正職員、1人を嘱託職員、1人をパート職員にする。戻り値: 振り分けた人数
   */
  function autoAssignSample(list) {
    if (!state.departments.length) SAMPLE_DEPTS.forEach(findOrAddDept);
    if (!state.empTypes.length) EMP_PRESET.forEach(findOrAddEmpType);
    const depts = state.departments, emps = state.empTypes;
    const byName = (n) => (emps.find((e) => e.name === n) || emps[0]).id;
    const regular = byName('正職員'), shokutaku = byName('嘱託職員'), part = byName('パート職員');
    let changed = 0, di = state.staff.filter((p) => p.dept && deptById(p.dept)).length, ei = state.staff.filter((p) => p.empType && empTypeById(p.empType)).length;
    for (const p of list) {
      let c = false;
      if (!p.dept || !deptById(p.dept)) { p.dept = depts[di++ % depts.length].id; c = true; }
      if (!p.empType || !empTypeById(p.empType)) { const k = ei++ % 10; p.empType = k === 3 ? shokutaku : k === 6 ? part : regular; applyEmpDows(p); c = true; }
      if (c) changed++;
    }
    return changed;
  }
  /** 既存の名前と重ならないサンプル名（技師A〜Z、27人目からは 技師27 のように番号） */
  function sampleNames(n) {
    const used = new Set(state.staff.map((p) => p.name));
    const out = [];
    for (let i = 0; out.length < n && i < 1000; i++) {
      const name = '技師' + (i < 26 ? String.fromCharCode(65 + i) : String(i + 1));
      if (!used.has(name)) out.push(name);
    }
    return out;
  }

  // ---------------- 当直表 ----------------
  function renderRoster() {
    if (state.staff.length === 0) return emptyStaffNotice();
    const md = monthData();
    const input = buildInput();
    const days = S.buildDays(ui.y, ui.m, calSettings());
    const types = enabledTypes();
    const result = S.validate(input);
    const issuesByKey = {};
    for (const i of result.issues) if (i.key) (issuesByKey[i.key] = issuesByKey[i.key] || []).push(i);

    const errors = result.issues.filter((i) => i.level === 'error');
    const wishMiss = S.wishReport(input);
    const wishMissN = wishMiss.length;
    const softs = result.issues.filter((i) => i.level === 'soft' && !(i.ruleId && (ruleById(i.ruleId) || {}).type === 'wishes'));
    const unfilled = result.issues.filter((i) => i.level === 'warn');
    const showCompOff = hasCompOffRule() || Object.keys(md.compOff).length > 0;

    let html = '<section class="toolbar">' +
      '<button type="button" class="btn primary" data-action="generate"' + (ui.busy ? ' disabled' : '') + '>' + (ui.busy ? '作成中…' : '自動作成') + '</button>' +
      '<button type="button" class="btn" data-action="clear-unlocked">ロック以外をクリア</button>' +
      '<button type="button" class="btn" data-action="lock-all">すべてロック</button>' +
      '<button type="button" class="btn" data-action="unlock-all">ロック解除</button>' +
      (showCompOff ? '<button type="button" class="btn" data-action="recompute-compoff">代休を入れ直す</button>' : '') +
      '<span class="spacer"></span>' +
      '<button type="button" class="btn" data-action="export-csv">CSV出力</button>' +
      '<button type="button" class="btn" data-action="print">印刷</button>' +
      '</section>' +
      '<p class="hint">「自動作成」はロック（🔒）した枠を残して割り当て直し、連続勤務が上限を超える人には代休を入れます。手で変更した枠は自動でロックされ、代休も入れ直されます。</p>';

    html += '<div class="status-row">' +
      statusChip(errors.length === 0 ? 'ok' : 'error', errors.length === 0 ? '必須の条件の違反なし' : '必須の条件の違反 ' + errors.length + '件') +
      statusChip(unfilled.length === 0 ? 'ok' : 'warn', unfilled.length === 0 ? '全枠割当済み' : '未割当 ' + unfilled.length + '枠') +
      (wishMissN === 0 ? statusChip('ok', '勤務希望はすべて反映') : '<a class="chip warn" href="#wish-miss" data-action="goto-wishmiss">希望どおりでない勤務 ' + wishMissN + '件 ▼</a>') +
      statusChip(softs.length === 0 ? 'ok' : 'soft', softs.length === 0 ? '努力目標もすべて達成' : '努力目標の未達 ' + softs.length + '件') +
      '</div>';
    html += wishMissPanel(wishMiss, md);

    const akeByDate = akeMap(md);
    html += '<div class="layout-2col"><div class="table-wrap roster-wrap"><table class="roster' + (showCompOff ? ' with-compoff' : '') + '"><thead><tr><th>日付</th><th>曜</th><th>区分</th>' +
      types.map((t) => '<th>' + esc(t.label) + '<br><small>' + esc(timeRange(state.settings.shiftDefs[t.id])) + '</small></th>').join('') +
      '<th class="col-ake">夜勤明け<br><small>〜' + esc(nightEnd()) + '</small></th>' + (showCompOff ? '<th class="col-compoff">代休</th>' : '') + '</tr></thead><tbody>';

    for (const day of days) {
      const dayTypes = S.typesForDay(day, calSettings());
      const label = day.national || day.custom || (day.isHoliday ? '休日' : '');
      html += '<tr class="' + dayClass(day) + (day.isHoliday ? ' holiday-row' : '') + (wishMiss.some((w) => w.date === day.date) ? ' wish-miss-row' : '') + '" data-date="' + day.date + '">' +
        '<td class="date">' + Number(day.date.slice(8)) + '</td><td class="dow">' + day.dowLabel + '</td>' +
        '<td class="daykind">' + esc(label) + '</td>';
      for (const t of types) {
        if (!dayTypes.includes(t.id)) { html += '<td class="na">—</td>'; continue; }
        const key = day.date + '|' + t.id;
        html += rosterCell(key, md, issuesByKey[key] || [], input);
      }
      html += '<td class="ake-cell">' + (akeByDate[day.date] || []).map((id) => '<span class="tag-ake">' + esc(staffName(id)) + '</span>').join('') + '</td>';
      if (showCompOff) {
        html += '<td class="compoff-cell">' + compOffOnDate(md, day.date).map((c) =>
          '<span class="tag-off' + (c.auto ? ' auto' : '') + '" title="' + (c.auto ? '自動で入れた代休' : '手動で入れた代休') + '">' + esc(staffName(c.id)) + '</span>').join('') + '</td>';
      }
      html += '</tr>';
    }
    html += '</tbody></table></div>';

    html += '<aside class="side">' + renderStats(result.counts, input.priorCounts, showCompOff) + renderIssues(result.issues, md) + '</aside></div>';
    return html;
  }

  /** 勤務希望（夜・○）が勤務表でかなっていないものの一覧表（当直表タブの上に出す） */
  const WISH_PROBLEM = {
    noNight: '夜勤に入っていない', noHolidayDay: '休日日勤に入っていない',
    nightIn: '夜勤の入りになっている', ake: '夜勤明けになっている', compOff: '代休になっている',
  };
  function wishLabel(w) {
    return w.wish === 'night' ? '<b class="mark-wishNight">夜</b> 夜勤希望' : '<b class="mark-wish">○</b> ' + (w.problem === 'noHolidayDay' ? '休日日勤希望' : '日勤希望');
  }
  function wishMissPanel(list, md) {
    if (!list.length) return '';
    const rows = list.map((w) => {
      const holders = w.holders.map((h) => esc(TYPE_LABEL[h.type]) + ': ' + (h.staffId ? esc(staffName(h.staffId)) + (((w.wish === 'night' ? md.wishNight : md.wishes)[h.staffId] || []).includes(w.date) ? '<small class="also-wish">（同じく希望）</small>' : '') : '<i>未割当</i>')).join('<br>');
      let how;
      if (w.problem === 'noNight' || w.problem === 'noHolidayDay') {
        how = w.swappable ? '<span class="can">入れ替えれば入れられます</span>' : '<span class="cannot">入れられない理由: ' + esc(w.reasons.join('、')) + '</span>';
      } else {
        how = w.problem === 'nightIn' ? '<span class="can">この日の夜勤を別の人に替える</span>'
          : w.problem === 'compOff' ? '<span class="can">代休を別の日に動かす</span>'
          : w.swappable ? esc(w.reasons[0]) + '。<br><span class="can">前日の夜勤を別の人に替える</span>'
          : esc(w.reasons[0]) + '。<br><span class="cannot">今月の当直表では直せません</span>';
      }
      return '<tr><td class="nowrap"><button type="button" class="linklike" data-action="goto-date" data-date="' + w.date + '">' + mdLabel(w.date) + '（' + S.DOW_JA[new Date(w.date + 'T00:00:00Z').getUTCDay()] + '）</button></td>' +
        '<td class="nowrap"><b>' + esc(staffName(w.staffId)) + '</b></td><td class="nowrap">' + wishLabel(w) + '</td>' +
        '<td class="miss">' + esc(WISH_PROBLEM[w.problem]) + '<br><small>この日: ' + esc(w.actual) + '</small></td>' +
        '<td>' + (holders || '—') + '</td><td>' + how + '</td></tr>';
    }).join('');
    return '<section class="wish-miss" id="wish-miss"><details open><summary>希望どおりになっていない勤務（' + list.length + '件）</summary>' +
      '<p class="hint">「不可日・年休・希望」タブの <b class="mark-wishNight">夜</b>（夜勤希望）と <b class="mark-wish">○</b>（日勤希望）を、いまの当直表と突き合わせた結果です。日付を押すと当直表のその日に移ります。表の中の該当する日は、黄色の帯で示します。</p>' +
      '<div class="table-wrap"><table class="wish-miss-table"><thead><tr><th>日付</th><th>職員</th><th>希望</th><th>勤務表では</th><th>その日の担当</th><th>どうすれば</th></tr></thead><tbody>' + rows + '</tbody></table></div></details></section>';
  }

  /** 夜勤（日付をまたぐ勤務）の翌日 = 明けの日 → 職員IDの一覧（前月末の夜勤も含む） */
  function akeMap(md) {
    const out = {};
    const add = (date, type, id) => {
      const d = state.settings.shiftDefs[type];
      if (!d || !(d.end <= d.start)) return;
      const next = S.fromDayNum(S.toDayNum(date) + 1);
      (out[next] = out[next] || []).push(id);
    };
    for (const [k, id] of Object.entries(md.assignments)) { const [date, type] = k.split('|'); add(date, type, id); }
    const prev = S.addMonths(ui.y, ui.m, -1);
    const pm = peekMonth(S.ymKey(prev.y, prev.m));
    if (pm) for (const [k, id] of Object.entries(pm.assignments || {})) { const [date, type] = k.split('|'); add(date, type, id); }
    return out;
  }
  /**
   * 当直表で割り当てた勤務を、希望入力の画面に重ねて出すための表: 「職員ID|日付」→ [{m:'入'|'明'|'日', t:説明}]
   * 入 = 夜勤（日をまたぐ勤務）の入り、明 = 夜勤明け、日 = 休日日勤など日中の勤務
   */
  function dutyOverlay(md) {
    const out = new Map();
    const put = (id, date, m, t) => { const k = id + '|' + date; if (!out.has(k)) out.set(k, []); out.get(k).push({ m, t }); };
    const sd = state.settings.shiftDefs;
    for (const [k, id] of Object.entries(md.assignments || {})) {
      const [date, type] = k.split('|');
      const d = sd[type];
      if (!d) continue;
      put(id, date, d.end <= d.start ? '入' : '日', TYPE_LABEL[type] + (d.end <= d.start ? '（入り）' : ''));
    }
    for (const [date, ids] of Object.entries(akeMap(md))) for (const id of ids) put(id, date, '明', '夜勤明け');
    return out;
  }
  /** 配布リンクの勤務表（名前の表）から、同じ形の表を作る（職員の端末用） */
  function dutyOverlayFromRoster(roster, people) {
    const out = new Map();
    if (!roster || !roster.head) return out;
    const idByName = new Map((people || []).map((p) => [p.name, p.id]));
    const akeCol = roster.head.indexOf('夜勤明け');
    const night = roster.night || roster.head.map((h) => /夜/.test(h)); // 古いリンクは勤務の名前で判断
    const put = (name, date, m, t) => { const id = idByName.get(name); if (!id) return; const k = id + '|' + date; if (!out.has(k)) out.set(k, []); out.get(k).push({ m, t }); };
    for (const cells of roster.rows || []) {
      const date = String(cells[0]);
      cells.forEach((c, i) => {
        if (i < 3 || !c || c === '-') return;
        for (const name of String(c).split('・')) {
          if (i === akeCol) put(name, date, '明', '夜勤明け');
          else if (akeCol < 0 || i < akeCol) put(name, date, night[i] ? '入' : '日', roster.head[i] + (night[i] ? '（入り）' : ''));
        }
      });
    }
    return out;
  }
  function dutyBadges(list) {
    return (list || []).map((x) => '<span class="duty-badge d-' + (x.m === '入' ? 'in' : x.m === '明' ? 'ake' : 'day') + '" title="' + esc(x.t) + '">' + x.m + '</span>').join('');
  }
  const DUTY_LEGEND = '<span class="duty-badge d-in">入</span> 夜勤の入り・<span class="duty-badge d-ake">明</span> 夜勤明け・<span class="duty-badge d-day">日</span> 休日日勤';

  function nightEnd() {
    const n = Object.values(state.settings.shiftDefs).find((d) => d.end <= d.start);
    return n ? n.end : '';
  }

  function statusChip(level, text) { return '<span class="chip ' + level + '">' + esc(text) + '</span>'; }

  function rosterCell(key, md, issues, input) {
    const current = md.assignments[key] || '';
    const locked = !!md.locks[key];
    const reasons = S.candidateReasons(input, key);
    const ok = [], soft = [], ng = [];
    for (const p of state.staff) {
      const r = reasons[p.id] || { hard: [], soft: [] };
      if (r.hard.length) ng.push({ p, r: r.hard }); else if (r.soft.length) soft.push({ p, r: r.soft }); else ok.push({ p });
    }
    const [kDate, kType] = key.split('|');
    const overnight = state.settings.shiftDefs[kType] && state.settings.shiftDefs[kType].end <= state.settings.shiftDefs[kType].start;
    const wish = (id) => ((md.wishNight[id] || []).includes(kDate) && overnight ? ' ★夜勤希望' : (md.wishes[id] || []).includes(kDate) ? (overnight ? ' ▲日勤希望の日' : ' ★日勤希望') : '');
    const opt = (p, prefix, suffix) => '<option value="' + esc(p.id) + '"' + (p.id === current ? ' selected' : '') + '>' + prefix + esc(p.name) + suffix + '</option>';
    let opts = '<option value="">— 未割当 —</option>';
    if (ok.length) opts += '<optgroup label="割当可能">' + ok.map(({ p }) => opt(p, '', wish(p.id))).join('') + '</optgroup>';
    if (soft.length) opts += '<optgroup label="努力目標に反する">' + soft.map(({ p, r }) => opt(p, '△ ', '（' + esc(r[0]) + '）')).join('') + '</optgroup>';
    if (ng.length) opts += '<optgroup label="必須の条件に反する">' + ng.map(({ p, r }) => opt(p, '⚠ ', '（' + esc(r[0]) + '）')).join('') + '</optgroup>';
    if (current && !staffById(current)) opts += '<option value="' + esc(current) + '" selected>（削除済み）</option>';

    const err = issues.filter((i) => i.level === 'error');
    const sft = issues.filter((i) => i.level === 'soft');
    const cls = err.length ? 'has-error' : sft.length ? 'has-soft' : (!current ? 'is-empty' : '');
    const title = issues.map((i) => (i.ruleName && i.ruleName !== '基本' ? '［' + i.ruleName + '］' : '') + i.message).join(' / ');
    return '<td class="cell ' + cls + '"' + (title ? ' title="' + esc(title) + '"' : '') + '><div class="cell-inner">' +
      '<select data-slot="' + esc(key) + '" aria-label="' + esc(key) + '">' + opts + '</select>' +
      '<button type="button" class="lock' + (locked ? ' on' : '') + '" data-action="toggle-lock" data-slot="' + esc(key) + '" title="' +
      (locked ? 'ロック中（自動作成で変更しない）' : 'ロックする') + '" aria-pressed="' + locked + '">' + (locked ? '🔒' : '🔓') + '</button>' +
      '</div></td>';
  }

  function renderStats(counts, prior, showCompOff) {
    const types = enabledTypes();
    const cum = state.settings.cumulativeScope !== 'none';
    const scopeLabel = { fiscalYear: '年度累計', calendarYear: '年累計' }[state.settings.cumulativeScope];
    const rows = state.staff.filter((p) => p.active || (counts[p.id] && counts[p.id].total > 0));
    let html = '<h2>回数の集計</h2>' + (cum ? '<p class="hint">カッコ内は今月を含む' + scopeLabel + '</p>' : '') +
      '<table class="stats"><thead><tr><th>職員</th>' + types.map((t) => '<th>' + esc(t.label.replace('休日', '休')) + '</th>').join('') + '<th>計</th>' + (showCompOff ? '<th>代休</th>' : '') + '</tr></thead><tbody>';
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
      html += '<td><b>' + total + '</b>' + (cum ? ' <small>(' + totalCum + ')</small>' : '') + '</td>' + (showCompOff ? '<td>' + (c.compOff || 0) + '</td>' : '') + '</tr>';
    }
    return html + '</tbody></table>';
  }

  function issueLine(i) {
    let where = '';
    if (i.key) { const [date, type] = i.key.split('|'); where = '<b>' + mdLabel(date) + ' ' + esc(TYPE_LABEL[type]) + '</b> ' + (i.staffId ? esc(staffName(i.staffId)) + '：' : ''); }
    else if (i.staffId && !i.message.includes(staffName(i.staffId))) where = '<b>' + esc(staffName(i.staffId)) + '</b> ';
    return '<li>' + where + esc(i.message) + (i.ruleName && i.ruleName !== '基本' ? ' <span class="rule-ref">［' + esc(i.ruleName) + '］</span>' : '') + '</li>';
  }

  function renderIssues(issues, md) {
    const errors = issues.filter((i) => i.level === 'error');
    // 夜勤希望・休日日勤希望がかなわなかったものは、ほぼ必須の扱いなので別に開いて出す
    const isWish = (i) => { const r = i.ruleId && ruleById(i.ruleId); return !!r && r.type === 'wishes'; };
    const wishMiss = issues.filter((i) => i.level === 'soft' && isWish(i));
    const softs = issues.filter((i) => i.level === 'soft' && !isWish(i));
    let html = '<h2>チェック結果</h2>';
    html += errors.length === 0 ? '<p class="ok-text">必須の条件の違反はありません。</p>' : '<ul class="issues">' + errors.map(issueLine).join('') + '</ul>';
    if (wishMiss.length) html += '<p class="hint">勤務希望がかなっていないものは、表の上の「希望どおりになっていない勤務」に出しています。</p>';
    if (softs.length) html += '<details class="soft-list"><summary>努力目標の未達（' + softs.length + '件）</summary><ul class="issues soft">' + softs.map(issueLine).join('') + '</ul></details>';
    const lastUnfilled = md.lastUnfilled || [];
    if (lastUnfilled.length) {
      html += '<h3>自動作成で埋まらなかった枠</h3><ul class="issues warn">' + lastUnfilled.map((u) => {
        const [date, type] = u.key.split('|');
        return '<li><b>' + mdLabel(date) + ' ' + esc(TYPE_LABEL[type]) + '</b> ' + esc(u.reason) + '</li>';
      }).join('') + '</ul>';
    }
    // 翌月に回る分は、条件のチェック結果（注意）に同じ内容が出るので、ここでは今月内で解消できないものだけを出す
    const notes = (md.compOffNotes || []).filter((n) => !n.crossMonth);
    if (notes.length) html += '<h3>入れられなかった代休</h3><ul class="issues warn">' + notes.map((n) => '<li>' + esc(n.message) + '</li>').join('') + '</ul>';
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
        md.compOff = r.compOff;
        md.compOffNotes = r.compOffNotes;
        md.lastUnfilled = r.unfilled;
        save();
        const nOff = Object.values(r.compOff).reduce((a, l) => a + l.filter((c) => c.auto).length, 0);
        toast('作成しました' + (r.unfilled.length ? '（未割当 ' + r.unfilled.length + '枠）' : '') + (nOff ? '。代休 ' + nOff + '日を自動で入れました' : ''));
      } catch (e) {
        alert('自動作成でエラーが起きました: ' + e.message);
      } finally {
        ui.busy = false;
        render();
      }
    }, 30);
  }

  function rosterRows() {
    const md = monthData();
    const types = enabledTypes();
    const showCompOff = hasCompOffRule() || Object.keys(md.compOff).length > 0;
    const head = ['日付', '曜日', '区分'].concat(types.map((t) => t.label), ['夜勤明け'], showCompOff ? ['代休'] : []);
    const rows = [];
    const ake = akeMap(md);
    for (const day of S.buildDays(ui.y, ui.m, calSettings())) {
      const dayTypes = S.typesForDay(day, calSettings());
      rows.push({
        day,
        cells: [day.date, day.dowLabel, day.national || day.custom || (day.isHoliday ? '休日' : '平日')]
          .concat(types.map((t) => (dayTypes.includes(t.id) ? (md.assignments[day.date + '|' + t.id] ? staffName(md.assignments[day.date + '|' + t.id]) : '') : '-')),
            [(ake[day.date] || []).map(staffName).join('・')],
            showCompOff ? [compOffOnDate(md, day.date).map((c) => staffName(c.id)).join('・')] : []),
      });
    }
    return { head, rows };
  }

  function rosterCsv() {
    const { head, rows } = rosterRows();
    const cell = (v) => (/[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);
    return '﻿' + [head].concat(rows.map((r) => r.cells)).map((r) => r.map((v) => cell(String(v))).join(',')).join('\r\n') + '\r\n';
  }

  function printRoster() {
    const { head, rows } = rosterRows();
    const counts = S.validate(buildInput()).counts;
    const types = enabledTypes();
    let html = '<h1>' + ui.y + '年' + ui.m + '月 当直表</h1><p class="print-note">' + esc(TYPES.filter((t) => state.settings.enabledTypes[t.id]).map((t) => t.label + ' ' + timeRange(state.settings.shiftDefs[t.id])).join('　')) + '</p><table class="print-table"><thead><tr>' + head.map((h, i) => '<th>' + esc(i === 0 ? '日' : h) + '</th>').join('') + '</tr></thead><tbody>';
    for (const r of rows) html += '<tr class="' + dayClass(r.day) + '">' + r.cells.map((c, i) => '<td>' + esc(i === 0 ? String(Number(c.slice(8))) : i === 2 && c === '平日' ? '' : c) + '</td>').join('') + '</tr>';
    html += '</tbody></table><h2>回数</h2><table class="print-table small"><tbody>' + state.staff.filter((p) => p.active).map((p) =>
      '<tr><td>' + esc(p.name) + '</td>' + types.map((t) => '<td>' + esc(t.label) + ' ' + ((counts[p.id] || {})[t.id] || 0) + '</td>').join('') +
      '<td>計 ' + ((counts[p.id] || {}).total || 0) + '</td><td>代休 ' + ((counts[p.id] || {}).compOff || 0) + '</td></tr>').join('') + '</tbody></table>';
    document.getElementById('print-area').innerHTML = html;
    window.print();
  }

  // ---------------- 個人別勤務表 ----------------
  function codeDefs() {
    const sd = state.settings.shiftDefs, rd = state.settings.regularDay;
    const night = Object.values(sd).find((d) => d.end <= d.start) || { start: '', end: '' };
    return {
      day: { mark: '日', name: rd.label, time: rd.start + '〜' + rd.end },
      holidayDay: { mark: '日', name: sd.holidayDay.label, time: sd.holidayDay.start + '〜' + sd.holidayDay.end },
      nightIn: { mark: '入', name: '夜勤入り', time: night.start + '〜' },
      ake: { mark: '明', name: '夜勤明け', time: '〜' + night.end },
      compOff: { mark: '代', name: '代休', time: '' },
      leave: { mark: '年', name: '年休', time: '' },
      leaveAM: { mark: '前', name: '午前休', time: '' },
      leavePM: { mark: '後', name: '午後休', time: '' },
      trip: { mark: '張', name: '出張', time: '' },
      off: { mark: '', name: '出勤しない日', time: '' },
    };
  }

  function personalData() {
    return S.personalSchedule(buildInput());
  }

  function renderPersonal() {
    if (state.staff.length === 0) return emptyStaffNotice();
    const md = monthData();
    const ps = personalData();
    const C = codeDefs();
    const people = ps.rows.filter((r) => { const p = staffById(r.staffId); return p && p.active; });
    const miss = wishMissMap(md);
    let html = '<section class="toolbar"><div class="legend">' +
      ['day', 'holidayDay', 'nightIn', 'ake', 'compOff', 'leave', 'leaveAM', 'leavePM', 'trip'].map((k) => '<span class="lg"><b class="code c-' + k + '">' + C[k].mark + '</b>' + esc(C[k].name) + (C[k].time ? ' <small>' + esc(C[k].time) + '</small>' : '') + '</span>').join('') +
      (miss.size ? '<span class="lg"><b class="code wish-miss-demo">!</b>希望どおりでない日</span>' : '') +
      '</div><span class="spacer"></span><button type="button" class="btn" data-action="export-personal-csv">CSV出力</button><button type="button" class="btn" data-action="print-personal">印刷</button></section>' +
      '<p class="hint">夜勤は「入」の日の' + esc(C.nightIn.time) + 'から、「明」の日の' + esc(C.ake.time.replace('〜', '')) + 'までで、<b>夜勤1回＝入りと明けの2日の勤務</b>として出勤日数に数えます。休日の欄の「日」は休日日勤です。' +
      '職員は部署ごと（「部署」タブの並び順。部署未設定の人は最後）に並べています。表の下に、その日に日勤（休日日勤を含む）で出勤している人数を、全体と部署ごとに示します（夜勤の入り・明け・代休・年休の人は数えません）。部署ごとの最低人数（「部署」タブ）を設定すると「必要」の数が付き、下回る日が赤くなります。</p>' +
      '<div class="table-wrap"><table class="personal"><thead><tr><th class="sticky">職員</th>' +
      ps.days.map((d) => '<th class="' + dayClass(d) + '" title="' + esc(d.national || d.custom || '') + '">' + Number(d.date.slice(8)) + '<br><small>' + d.dowLabel + '</small></th>').join('') +
      '<th>出勤<br>日数</th><th>夜勤<br><small>回</small></th><th>休日<br>日勤</th><th>代休</th><th>年休</th><th>出張</th></tr></thead><tbody>';
    const dayCount = ps.days.map(() => 0);
    const groups = groupByDept(people, (r) => r.staffId);
    for (const g of groups) {
    if (g.label) html += '<tr class="group-head"><th class="sticky">' + esc(g.label) + ' <small>' + g.items.length + '名</small></th><td colspan="' + (ps.days.length + 6) + '"></td></tr>';
    g.items.forEach((r, gi) => {
      html += '<tr' + (g.label && gi === 0 ? ' class="group-first"' : '') + '><th class="sticky">' + esc(staffName(r.staffId)) + '</th>' + r.cells.map((c, i) => {
        const day = ps.days[i];
        if (c.codes.includes('day') || c.codes.includes('holidayDay')) dayCount[i]++;
        const nightType = TYPES.find((t) => md.assignments[c.date + '|' + t.id] === r.staffId && state.settings.shiftDefs[t.id].end <= state.settings.shiftDefs[t.id].start);
        const mi = miss.get(r.staffId + '|' + c.date);
        const title = c.codes.map((k) => (k === 'nightIn' && nightType ? nightType.label + '（入り）' : C[k].name) + (C[k].time ? ' ' + C[k].time : '')).join(' / ') + (mi ? ' ／ ⚠ ' + mi : '');
        return '<td class="pc ' + dayClass(day) + ' ' + c.codes.map((k) => 'c-' + k).join(' ') + (mi ? ' wish-miss' : '') + '" title="' + esc(title) + '">' +
          c.codes.filter((k) => k !== 'off').map((k) => '<span class="code c-' + k + '">' + C[k].mark + '</span>').join('') + '</td>';
      }).join('') +
        '<td class="num">' + r.totals.workDays + '</td><td class="num">' + r.totals.nightIn + '</td><td class="num">' + r.totals.holidayDay + '</td><td class="num">' + r.totals.compOff + '</td><td class="num">' + r.totals.leave + '</td><td class="num">' + r.totals.trip + '</td></tr>';
    });
    }
    html += '</tbody><tfoot><tr><th class="sticky">日勤の人数（全体）</th>' + dayCount.map((n, i) => '<td class="num ' + dayClass(ps.days[i]) + '">' + n + '</td>').join('') + '<td colspan="6"></td></tr>';
    // 部署ごとの日勤の人数（必要人数の条件があれば不足を赤く）、部署を合わせた単位・タグの条件の人数
    const cr = deptCountRows(ps);
    if (cr.length) html += '<tr class="dept-head"><th class="sticky">部署ごとの日勤の人数</th><td colspan="' + (ps.days.length + 6) + '"></td></tr>';
    for (const row of cr) {
      html += '<tr class="dept-row' + (row.kind === 'rule' ? ' unit-row' : '') + '"><th class="sticky" title="' + esc(row.title) + '">' + esc(row.label) + (row.min !== null ? ' <small>必要' + row.min + '</small>' : '') + '</th>' +
        row.counts.map((n, i) => '<td class="num ' + dayClass(ps.days[i]) + (row.short[i] ? ' short' : '') + (row.muted[i] ? ' muted' : '') + '">' + n + '</td>').join('') + '<td colspan="6"></td></tr>';
    }
    html += '</tfoot></table></div>';
    return html;
  }

  /**
   * 個人別勤務表の下に出す人数の行。
   * 1) 部署ごと（部署の一覧の順。所属する職員がいる部署のみ）。その部署だけを対象にした「日勤の必要人数」があれば、必要人数と不足も付ける
   * 2) 部署が未設定の職員
   * 3) 複数の部署を合わせた単位・タグで決めた「日勤の必要人数」
   * 戻り値: [{label, title, min, counts:[n], short:[bool], muted:[bool], kind}]
   */
  function deptCountRows(ps) {
    const people = ps.rows.filter((r) => { const p = staffById(r.staffId); return p && p.active; });
    const working = (row, i) => row.cells[i].codes.some((c) => c === 'day' || c === 'holidayDay');
    const minRules = state.rules.filter((r) => r.enabled !== false && r.type === 'dayStaffMin').map((r) => ({ r, p: R.fillParams(R.get('dayStaffMin'), r.params) })).filter((x) => !R.staffSelEmpty(x.p.staff)); // 対象が未選択の条件は出さない
    const single = (x, id) => x.p.staff.mode === 'depts' && (x.p.staff.depts || []).length === 1 && x.p.staff.depts[0] === id;
    const out = [];
    const make = (label, title, members, rules, kind) => {
      const counts = ps.days.map((d, i) => members.filter((row) => working(row, i)).length);
      const target = ps.days.map((d) => rules.some((x) => R.matchDay(x.p.dayFilter, d)));
      const min = rules.length ? Math.max(...rules.map((x) => x.p.min)) : null;
      const need = ps.days.map((d) => Math.max(0, ...rules.filter((x) => R.matchDay(x.p.dayFilter, d)).map((x) => x.p.min)));
      out.push({ label, title, min, kind, counts, short: counts.map((n, i) => rules.length > 0 && target[i] && n < need[i]), muted: counts.map((n, i) => rules.length > 0 && !target[i]) });
    };
    const used = new Set();
    for (const d of state.departments) {
      const members = people.filter((row) => staffById(row.staffId).dept === d.id);
      if (!members.length) continue;
      const rules = minRules.filter((x) => single(x, d.id));
      rules.forEach((x) => used.add(x.r.id));
      make(d.name, d.name + '（' + members.length + '名）' + (rules.length ? '／' + rules.map((x) => R.summarize(x.r, H_NAMES)).join('／') : ''), members, rules, 'dept');
    }
    const none = people.filter((row) => { const p = staffById(row.staffId); return !p.dept || !deptById(p.dept); });
    if (none.length && state.departments.length) make('部署未設定', '部署が未設定の職員（' + none.length + '名）', none, [], 'none');
    for (const x of minRules) {
      if (used.has(x.r.id)) continue;
      const members = people.filter((row) => R.matchStaff(x.p.staff, staffById(row.staffId)));
      make(x.r.label || R.describeStaff(x.p.staff, H_NAMES).replace(/^タグ「(.+)」の職員$/, '$1').replace(/の職員$/, ''), R.summarize(x.r, H_NAMES), members, [x], 'rule');
    }
    return out;
  }

  /**
   * 職員の行を部署ごとにまとめる（部署の一覧の順。部署未設定・削除済みの部署の人は最後）。
   * 部署が1つも使われていなければ、見出しなしの1グループ。戻り値: [{label, items}]
   */
  /** 部署ごとに分ける。deptOf(item) と depts([{id,name}]) を省くと、この端末の職員・部署の設定を使う */
  function groupByDept(items, idOf, deptOf, depts) {
    const list = depts || state.departments || [];
    const order = list.map((d) => d.id);
    const nameOf = new Map(list.map((d) => [d.id, d.name]));
    const byDept = new Map(order.map((id) => [id, []]));
    const unset = [];
    for (const it of items) {
      let dept;
      if (deptOf) dept = deptOf(it); else { const p = staffById(idOf(it)); dept = p && p.dept; }
      if (dept && byDept.has(dept)) byDept.get(dept).push(it); else unset.push(it);
    }
    const groups = order.filter((id) => byDept.get(id).length).map((id) => ({ label: nameOf.get(id), items: byDept.get(id) }));
    if (!groups.length) return [{ label: '', items: unset }];
    if (unset.length) groups.push({ label: '部署未設定', items: unset });
    return groups;
  }

  function personalRows() {
    const ps = personalData();
    const C = codeDefs();
    const head = ['職員'].concat(ps.days.map((d) => Number(d.date.slice(8)) + '(' + d.dowLabel + ')'), ['出勤日数', '夜勤', '休日日勤', '代休', '年休', '出張']);
    const rows = ps.rows.filter((r) => { const p = staffById(r.staffId); return p && p.active; }).map((r) => ({
      staffId: r.staffId,
      name: staffName(r.staffId),
      cells: r.cells.map((c) => c.codes.filter((k) => k !== 'off').map((k) => C[k].mark).join('/')),
      totals: [r.totals.workDays, r.totals.nightIn, r.totals.holidayDay, r.totals.compOff, r.totals.leave, r.totals.trip],
    }));
    const groups = groupByDept(rows, (r) => r.staffId);
    return { head, rows: groups.flatMap((g) => g.items), groups, days: ps.days, C, counts: deptCountRows(ps) };
  }

  function personalCsv() {
    const { head, groups, C } = personalRows();
    const cell = (v) => (/[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);
    const legend = ['day', 'holidayDay', 'nightIn', 'ake', 'compOff', 'leave', 'leaveAM', 'leavePM', 'trip'].map((k) => C[k].mark + '=' + C[k].name + (C[k].time ? ' ' + C[k].time : '')).join(' ');
    const { counts } = personalRows();
    const body = groups.flatMap((g) => (g.label ? [['【' + g.label + '】' + g.items.length + '名']] : []).concat(g.items.map((r) => [r.name].concat(r.cells, r.totals))));
    const lines = [[ui.y + '年' + ui.m + '月 個人別勤務表'], [legend], head].concat(body,
      counts.length ? [['部署ごとの日勤の人数']].concat(counts.map((c) => [c.label + (c.min !== null ? '（必要' + c.min + '）' : '')].concat(c.counts.map((n, i) => n + (c.short[i] ? '※不足' : ''))))) : []);
    return '\ufeff' + lines.map((l) => l.map((v) => cell(String(v))).join(',')).join('\r\n') + '\r\n';
  }

  function printPersonal() {
    const { head, groups, days, C, counts } = personalRows();
    let html = '<h1>' + ui.y + '年' + ui.m + '月 個人別勤務表</h1><p class="print-note">' +
      esc(['day', 'holidayDay', 'nightIn', 'ake', 'compOff', 'leave', 'leaveAM', 'leavePM', 'trip'].map((k) => C[k].mark + '：' + C[k].name + (C[k].time ? ' ' + C[k].time : '')).join('　')) + '</p>' +
      '<table class="print-table personal-print"><thead><tr>' + head.map((h, i) => '<th class="' + (i > 0 && i <= days.length ? dayClass(days[i - 1]) : '') + '">' + esc(h).replace('(', '<br>').replace(')', '') + '</th>').join('') + '</tr></thead><tbody>' +
      groups.map((g) => (g.label ? '<tr class="group-head"><th colspan="' + head.length + '">' + esc(g.label) + '（' + g.items.length + '名）</th></tr>' : '') +
        g.items.map((r) => '<tr><td>' + esc(r.name) + '</td>' + r.cells.map((c, i) => '<td class="' + dayClass(days[i]) + '">' + esc(c) + '</td>').join('') + r.totals.map((t) => '<td>' + t + '</td>').join('') + '</tr>').join('')).join('') +
      '</tbody>' + (counts.length ? '<tfoot><tr><th colspan="' + head.length + '" class="print-sub">部署ごとの日勤の人数' + (counts.some((c) => c.short.some(Boolean)) ? '（※ は必要人数を下回る日）' : '') + '</th></tr>' +
        counts.map((c) => '<tr><td>' + esc(c.label) + (c.min !== null ? '<br><small>必要' + c.min + '</small>' : '') + '</td>' + c.counts.map((n, i) => '<td class="' + dayClass(days[i]) + '">' + n + (c.short[i] ? '※' : '') + '</td>').join('') + '<td colspan="6"></td></tr>').join('') + '</tfoot>' : '') +
      '</table>';
    document.getElementById('print-area').innerHTML = html;
    const pageStyle = document.createElement('style');
    pageStyle.textContent = '@page { size: A4 landscape; margin: 8mm; }';
    document.head.appendChild(pageStyle);
    window.print();
    pageStyle.remove();
  }

  // ---------------- 不可日・希望日・休・代休 ----------------
  const MARKS = {
    ng: { label: '×', name: '不可日', desc: '夜勤・休日日勤に入れない（平日の日勤はする）' },
    leave: { label: '年', name: '年休', desc: '出勤せず、夜勤・休日日勤にも、明けがその日になる前日の夜勤にも入れない' },
    leaveAM: { label: '前', name: '午前休', desc: '午前に年休（0.5日）。その日に始まる夜勤・休日日勤と、明けがその日の夜勤に入れない' },
    leavePM: { label: '後', name: '午後休', desc: '午後に年休（0.5日）。その日に始まる夜勤・休日日勤と、明けがその日の夜勤に入れない' },
    trip: { label: '張', name: '出張', desc: '夜勤・休日日勤（前日の夜勤も）に入れない。休日の出張でも代休は発生しない' },
    wish: { label: '○', name: '日勤希望', desc: '日勤で働きたい日。休日はその日の休日日勤にできるだけ入れ、夜勤の入り・明けと代休はできるだけ入れない' },
    wishNight: { label: '夜', name: '夜勤希望', desc: 'その日の夜勤（入り）にできるだけ入れる' },
    off: { label: '代', name: '代休希望', desc: '代休を取りたい日（休日勤務などで発生した日数まで）。自動作成でも動かさない' },
  };
  const CYCLE = ['', 'ng', 'leave', 'leaveAM', 'leavePM', 'trip', 'wish', 'wishNight', 'off'];
  const MARK_KEYS = ['ng', 'leave', 'leaveAM', 'leavePM', 'trip', 'wish', 'wishNight', 'off'];

  function markOf(md, id, date) {
    if ((md.unavailable[id] || []).includes(date)) return 'ng';
    if ((md.leave[id] || []).includes(date)) return 'leave';
    if ((md.leaveAM[id] || []).includes(date)) return 'leaveAM';
    if ((md.leavePM[id] || []).includes(date)) return 'leavePM';
    if ((md.trip[id] || []).includes(date)) return 'trip';
    if ((md.wishes[id] || []).includes(date)) return 'wish';
    if ((md.wishNight[id] || []).includes(date)) return 'wishNight';
    const c = (md.compOff[id] || []).find((x) => x.date === date);
    if (c) return c.auto ? 'autoOff' : 'off';
    return '';
  }

  /** 「職員ID|日付」→ 希望どおりでない内容（当直表に割り当てがあるときだけ） */
  function wishMissMap(md) {
    const m = new Map();
    if (!Object.keys(md.assignments || {}).length) return m;
    for (const w of S.wishReport(buildInput())) {
      const k = w.staffId + '|' + w.date;
      m.set(k, (m.has(k) ? m.get(k) + '、' : '') + (w.wish === 'night' ? '夜勤希望' : '○ 日勤希望') + 'なのに' + WISH_PROBLEM[w.problem]);
    }
    return m;
  }

  function renderRequests() {
    if (state.staff.length === 0) return emptyStaffNotice();
    const md = monthData();
    const days = S.buildDays(ui.y, ui.m, calSettings());
    const people = state.staff.filter((p) => p.active);
    const mode = ui.reqMode || 'cycle';
    const miss = wishMissMap(md);
    const duty = dutyOverlay(md);
    const palBtn = (k, label, title) => '<button type="button" class="btn small pal' + (mode === k ? ' active' : '') + '" data-action="req-mode" data-mode="' + k + '" aria-pressed="' + (mode === k) + '" title="' + esc(title) + '">' + label + '</button>';
    let html = '<section class="toolbar req-palette"><span class="pal-label">入力する印:</span>' +
      palBtn('cycle', '順に切り替え', 'クリックするたびに ' + CYCLE.slice(1).map((k) => MARKS[k].label).join(' → ') + ' → 空欄') +
      MARK_KEYS.map((k) => palBtn(k, '<b class="mark-' + k + '">' + MARKS[k].label + '</b> ' + MARKS[k].name, MARKS[k].desc)).join('') +
      palBtn('clear', '消す', '印を消す') + '</section>' +
      '<p class="hint">' + (mode === 'cycle'
        ? 'マスをクリックするたびに ' + CYCLE.slice(1).map((k) => '<b class="mark-' + k + '">' + MARKS[k].label + '</b>').join(' → ') + ' → 空欄 と切り替わります。上のボタンで印を選ぶと、クリックしたマスにその印を入れます（同じ印をもう一度押すと消えます）。'
        : mode === 'clear' ? 'クリックしたマスの印を消します。' : 'クリックしたマスに <b class="mark-' + mode + '">' + MARKS[mode].label + '</b> ' + MARKS[mode].name + '（' + MARKS[mode].desc + '）を入れます。同じマスをもう一度押すと消えます。') +
      ' ' + MARK_KEYS.map((k) => '<b class="mark-' + k + '">' + MARKS[k].label + '</b> ' + MARKS[k].name + '＝' + MARKS[k].desc).join('／') +
      '。<span class="mark-autoOff">代</span>（薄い字）は自動で入った代休です。灰色の日は、その人がもともと出勤しない日です。' +
      (duty.size ? ' 当直表で割り当てた勤務を、マスの右上に小さく出しています（' + DUTY_LEGEND + '）。' : '') +
      (miss.size ? '<b class="wish-miss-note">赤い枠のマスは、当直表で希望どおりになっていない日です（' + miss.size + '件。当直表タブに一覧があります）。</b>' : '') + '</p>' +
      '<div class="table-wrap"><table class="requests"><thead><tr><th class="sticky">職員</th>' +
      days.map((d) => '<th class="' + dayClass(d) + '" title="' + esc(d.national || d.custom || '') + '">' + Number(d.date.slice(8)) + '<br><small>' + d.dowLabel + '</small></th>').join('') +
      MARK_KEYS.map((k) => '<th>' + MARKS[k].label + '</th>').join('') + '</tr></thead><tbody>';
    for (const g of groupByDept(people, (p) => p.id)) {
    if (g.label) html += '<tr class="group-head"><th class="sticky">' + esc(g.label) + ' <small>' + g.items.length + '名</small></th><td colspan="' + (days.length + MARK_KEYS.length) + '"></td></tr>';
    for (const p of g.items) {
      const dows = p.workDows || DEFAULT_WORK_DOWS;
      const cnt = { ng: 0, leave: 0, leaveAM: 0, leavePM: 0, trip: 0, wish: 0, wishNight: 0, off: 0 };
      html += '<tr><th class="sticky">' + esc(p.name) + '</th>' + days.map((d) => {
        const v = markOf(md, p.id, d.date);
        if (v) cnt[v === 'autoOff' ? 'off' : v]++;
        const nonWork = d.isHoliday || !dows.includes(d.dow);
        const label = v === 'autoOff' ? '代' : v ? MARKS[v].label : '';
        const mi = miss.get(p.id + '|' + d.date);
        return '<td class="req ' + dayClass(d) + (nonWork ? ' nonwork' : '') + ' ' + v + (mi ? ' wish-miss' : '') + '"' + (mi ? ' title="' + esc('⚠ ' + mi) + '"' : '') + '><button type="button" data-action="toggle-req" data-staff="' + esc(p.id) + '" data-date="' + d.date + '" aria-label="' +
          esc(p.name + ' ' + d.date + (v ? ' ' + (v === 'autoOff' ? '代休（自動）' : MARKS[v].name) : '') + (mi ? ' ' + mi : '') + (duty.get(p.id + '|' + d.date) || []).map((x) => ' ' + x.t).join('')) + '">' + label + '</button>' + dutyBadges(duty.get(p.id + '|' + d.date)) + '</td>';
      }).join('') + MARK_KEYS.map((k) => '<td class="num">' + cnt[k] + '</td>').join('') + '</tr>';
    }
    }
    return html + '</tbody></table></div>';
  }

  function setMark(md, id, date, mark) {
    const rm = (obj) => { obj[id] = (obj[id] || []).filter((d) => d !== date); };
    rm(md.unavailable); rm(md.leave); rm(md.leaveAM); rm(md.leavePM); rm(md.trip); rm(md.wishes); rm(md.wishNight);
    if (md.wishDay) rm(md.wishDay);
    md.compOff[id] = (md.compOff[id] || []).filter((c) => c.date !== date);
    const add = (obj) => { obj[id] = (obj[id] || []).concat(date).sort(); };
    if (mark === 'ng') add(md.unavailable);
    if (mark === 'leave') add(md.leave);
    if (mark === 'leaveAM') add(md.leaveAM);
    if (mark === 'leavePM') add(md.leavePM);
    if (mark === 'trip') add(md.trip);
    if (mark === 'wish' || mark === 'wishDay') add(md.wishes); // wishDay は旧形式（○と同じ）
    if (mark === 'wishNight') add(md.wishNight);
    if (mark === 'off') md.compOff[id] = md.compOff[id].concat({ date, auto: false }).sort((a, b) => (a.date < b.date ? -1 : 1));
    if (!md.compOff[id].length) delete md.compOff[id];
  }

  function toggleRequest(id, date) {
    const md = monthData();
    const cur = markOf(md, id, date);
    const mode = ui.reqMode || 'cycle';
    let nextMark;
    if (mode === 'cycle') nextMark = cur === 'autoOff' ? 'off' : CYCLE[(CYCLE.indexOf(cur) + 1) % CYCLE.length];
    else if (mode === 'clear') nextMark = '';
    else nextMark = cur === mode ? '' : mode; // 同じ印をもう一度押すと消す
    setMark(md, id, date, nextMark);
    if (hasCompOffRule()) refreshCompOff();
    save();
    render();
  }

  // ---------------- 条件 ----------------
  function ruleGroup(def) {
    if (def.id === 'dayStaffMin') return 'staffing';
    if (def.target === 'calendar') return 'calendar';
    return def.target === 'compOff' || def.compOffDemand || def.compOffCredits ? 'compOff' : 'duty';
  }
  const GROUPS = [
    { id: 'calendar', title: '休日・診療日', hint: 'どの日を休日（休日日勤・休日夜勤の枠を作り、通常の出勤日にしない日）にするかを決めます。土曜が診療日、第2・第4土曜だけ休み、年末年始、祝日に診療する日などはここで設定します。' },
    { id: 'duty', title: '夜勤・休日日勤の条件', hint: '誰をどの枠に入れるかの条件です。' },
    { id: 'staffing', title: '日勤の必要人数（部門ごと）', hint: '部門は職員のタグで表します（「職員」タブでタグに部門名を入れてください）。部門ごと・曜日ごとに条件を分けて何個でも設定できます。夜勤の入り・明けと代休はこの人数を下回らないように入れます。年休の入力で下回る日はチェック結果に出ます。' },
    { id: 'compOff', title: '代休の条件', hint: '代休が発生する条件（休日勤務・連続勤務の上限）と、代休を入れる日の条件です。代休は「必須」の条件をすべて満たす日から選び、「努力目標」はなるべく満たします。' },
  ];

  function renderRules() {
    const result = state.staff.length ? S.validate(buildInput()) : { issues: [] };
    const byRule = {};
    for (const i of result.issues) if (i.ruleId) byRule[i.ruleId] = (byRule[i.ruleId] || 0) + 1;
    let html = '<section class="toolbar"><button type="button" class="btn primary" data-action="rule-new">＋ 条件を追加</button>' +
      '<span class="spacer"></span>' +
      '<button type="button" class="btn" data-action="rules-export">条件を書き出す</button>' +
      '<label class="btn">条件を読み込む<input type="file" id="import-rules" accept="application/json,.json" hidden></label>' +
      '<button type="button" class="btn ghost" data-action="rules-reset">初期の条件に戻す</button></section>' +
      '<p class="hint">条件は上から順に並べ替えられます（並び順は結果に影響しません）。<b>必須</b>は必ず守り、<b>努力目標</b>は「重み」が大きいものほど優先してなるべく守ります。' +
      '職員の「担当する勤務」「月上限」「不可日・休」は基本の条件として常に守ります。</p>';
    for (const g of GROUPS) {
      const list = state.rules.map((r, idx) => ({ r, idx, def: R.get(r.type) })).filter((x) => x.def && ruleGroup(x.def) === g.id);
      html += '<section class="rule-group"><h2>' + esc(g.title) + '</h2><p class="hint">' + esc(g.hint) + '</p>';
      if (!list.length) html += '<p class="hint">まだありません。「＋ 条件を追加」から追加できます。</p>';
      html += list.map(({ r, idx, def }) => ruleCard(r, idx, def, byRule[r.id] || 0)).join('');
      html += '</section>';
    }
    const unknown = state.rules.filter((r) => !R.get(r.type));
    if (unknown.length) html += '<p class="warn-text">この版では使えない条件が' + unknown.length + '件あります（新しい版で作られた条件の可能性があります）。</p>';
    return html;
  }

  function ruleCard(r, idx, def, nIssues) {
    const enabled = r.enabled !== false;
    const levelBadge = r.level === 'hard' ? '<span class="badge hard">必須</span>' : '<span class="badge soft">努力目標・重み ' + esc(r.weight) + '</span>';
    return '<article class="rule-card' + (enabled ? '' : ' disabled') + '">' +
      '<label class="switch" title="この条件を使う"><input type="checkbox" data-action="rule-toggle" data-rule="' + esc(r.id) + '"' + (enabled ? ' checked' : '') + '><span></span></label>' +
      '<div class="rule-body"><div class="rule-head">' + levelBadge + '<b>' + esc(R.ruleName(r)) + '</b>' +
      (enabled && nIssues ? '<span class="badge issue">今月 ' + nIssues + '件</span>' : '') +
      (enabled && r.params && r.params.staff && R.staffSelEmpty(r.params.staff) ? '<span class="badge issue" title="対象の職員（部署・職員・項目など）を選ぶまで、この条件は使われません">対象が未選択のため使われていません</span>' : '') + '</div>' +
      '<p class="rule-summary">' + esc(R.summarize(r, H_NAMES)) + '</p>' + (r.memo ? '<p class="rule-memo">' + esc(r.memo) + '</p>' : '') + '</div>' +
      '<div class="rule-actions">' +
      '<button type="button" class="btn small" data-action="rule-edit" data-rule="' + esc(r.id) + '">編集</button>' +
      '<button type="button" class="btn small ghost" data-action="rule-dup" data-rule="' + esc(r.id) + '">複製</button>' +
      '<button type="button" class="btn small ghost" data-action="rule-move" data-dir="-1" data-rule="' + esc(r.id) + '" aria-label="上へ"' + (idx === 0 ? ' disabled' : '') + '>↑</button>' +
      '<button type="button" class="btn small ghost" data-action="rule-move" data-dir="1" data-rule="' + esc(r.id) + '" aria-label="下へ"' + (idx === state.rules.length - 1 ? ' disabled' : '') + '>↓</button>' +
      '<button type="button" class="btn small danger" data-action="rule-delete" data-rule="' + esc(r.id) + '">削除</button>' +
      '</div></article>';
  }

  // --- 条件の編集ダイアログ（入力欄は条件の種類の params から自動で作る） ---
  let editing = null; // {rule, isNew}

  function openCatalog() {
    let html = '<form method="dialog" class="dlg"><header><h2>条件を追加</h2><button class="btn ghost" value="cancel" aria-label="閉じる">✕</button></header><div class="dlg-body">';
    for (const g of GROUPS) {
      html += '<h3>' + esc(g.title) + '</h3><div class="catalog">' + R.list().filter((d) => ruleGroup(d) === g.id).map((d) =>
        '<button type="button" class="catalog-item" data-action="rule-pick" data-type="' + esc(d.id) + '"><b>' + esc(d.name) + '</b><span>' + esc(d.description) + '</span>' +
        (d.example ? '<small>例：' + esc(d.example) + '</small>' : '') + '</button>').join('') + '</div>';
    }
    $dialog.innerHTML = html + '</div></form>';
    if (!$dialog.open) $dialog.showModal();
  }

  function openEditor(rule, isNew) {
    editing = { rule: JSON.parse(JSON.stringify(rule)), isNew };
    const def = R.get(rule.type);
    const p = R.fillParams(def, rule.params);
    let html = '<form class="dlg" id="rule-form"><header><h2>' + esc(def.name) + '</h2><button type="button" class="btn ghost" data-action="dlg-close" aria-label="閉じる">✕</button></header><div class="dlg-body">' +
      '<p class="hint">' + esc(def.description) + '</p>' +
      '<div class="preview" id="rule-preview"></div>' +
      '<div class="field-row"><label>名前（任意）<input type="text" name="__label" value="' + esc(rule.label || '') + '" placeholder="' + esc(def.name) + '"></label></div>';
    if (def.levels.length > 1) {
      html += '<fieldset class="field-row"><legend>守り方</legend>' +
        '<label class="check-inline"><input type="radio" name="__level" value="hard"' + (rule.level === 'hard' ? ' checked' : '') + '> 必須（必ず守る）</label>' +
        '<label class="check-inline"><input type="radio" name="__level" value="soft"' + (rule.level === 'soft' ? ' checked' : '') + '> 努力目標（なるべく守る）</label></fieldset>';
    }
    html += '<div class="field-row" id="weight-row"><label>重み <input type="number" name="__weight" min="0" max="100" step="0.5" value="' + esc(rule.weight) + '" class="num-input"></label>' +
      '<span class="hint">努力目標どうしの優先度です。大きいほど優先します（目安: 1〜20）。' + (def.penaltyAlwaysWeighted ? 'この条件では、必須でも「代休をなるべく減らす」度合いとして使います。' : '') + '</span></div>';
    html += def.params.map((pd) => paramField(pd, p[pd.key])).join('');
    html += '<div class="field-row"><label>メモ<textarea name="__memo" rows="2" placeholder="この条件を設けた理由など">' + esc(rule.memo || '') + '</textarea></label></div>';
    html += '</div><footer>' + (isNew ? '<button type="button" class="btn ghost" data-action="rule-back">← 種類を選び直す</button>' : '') +
      '<span class="spacer"></span><button type="button" class="btn" data-action="dlg-close">キャンセル</button>' +
      '<button type="submit" class="btn primary">' + (isNew ? '追加する' : '保存する') + '</button></footer></form>';
    $dialog.innerHTML = html;
    if (!$dialog.open) $dialog.showModal();
    syncEditor();
  }

  function paramField(pd, value) {
    const name = 'p_' + pd.key;
    const help = pd.help ? '<span class="hint">' + esc(pd.help) + '</span>' : '';
    const wrap = (inner) => '<div class="field-row" data-param="' + esc(pd.key) + '"><div class="field-label">' + esc(pd.label) + '</div>' + inner + help + '</div>';
    switch (pd.type) {
      case 'int': case 'number':
        return wrap('<input type="number" class="num-input" name="' + name + '" min="' + (pd.min ?? '') + '" max="' + (pd.max ?? '') + '" step="' + (pd.type === 'int' ? 1 : 0.5) + '" value="' + esc(value) + '">');
      case 'bool':
        return '<div class="field-row" data-param="' + esc(pd.key) + '"><label class="check"><input type="checkbox" name="' + name + '"' + (value ? ' checked' : '') + '> ' + esc(pd.label) + '</label>' + help + '</div>';
      case 'select':
        return wrap('<select name="' + name + '">' + pd.options.map((o) => '<option value="' + esc(o.value) + '"' + (o.value === value ? ' selected' : '') + '>' + esc(o.label) + '</option>').join('') + '</select>');
      case 'multi':
        return wrap('<div class="chips">' + pd.options.map((o) => '<label class="check-inline"><input type="checkbox" name="' + name + '" value="' + esc(o.value) + '"' + ((value || []).includes(o.value) ? ' checked' : '') + '> ' + esc(o.label) + '</label>').join('') + '</div>');
      case 'types':
        return wrap('<div class="chips">' + TYPES.map((t) => '<label class="check-inline"><input type="checkbox" name="' + name + '" value="' + t.id + '"' + ((value || []).includes(t.id) ? ' checked' : '') + '> ' + esc(t.label) + '</label>').join('') + '</div>' +
          '<span class="hint">何も選ばなければ、すべての勤務が対象です。</span>');
      case 'days': {
        const v = value || { kind: 'any', dows: [] };
        return wrap('<select name="' + name + '__kind">' + [['any', 'すべての日'], ['weekday', '平日のみ'], ['holiday', '休日（土日祝・施設休日）のみ'], ['special', '祝日・施設休日のみ']]
          .map(([k, l]) => '<option value="' + k + '"' + (v.kind === k ? ' selected' : '') + '>' + l + '</option>').join('') + '</select>' +
          '<div class="chips">' + [1, 2, 3, 4, 5, 6, 0].map((d) => '<label class="check-inline"><input type="checkbox" name="' + name + '__dows" value="' + d + '"' + ((v.dows || []).includes(d) ? ' checked' : '') + '> ' + DOW[d] + '</label>').join('') + '</div>' +
          '<span class="hint">曜日を選ぶと、その曜日だけが対象です（選ばなければ全曜日）。</span>');
      }
      case 'namedDates':
        return wrap('<textarea name="' + name + '" rows="4" placeholder="' + esc(pd.placeholder || '12-29 年末年始\n2027-01-04 施設休日').replace(/\n/g, '&#10;') + '">' + esc((value || []).map((h) => h.date + (h.name ? ' ' + h.name : '')).join('\n')) + '</textarea>' +
          (pd.key === 'offDates' ? '<button type="button" class="btn small" data-action="preset-newyear" data-target="' + name + '">年末年始（12/29〜1/3）を入れる</button>' : ''));
      case 'dates':
        return wrap('<textarea name="' + name + '" rows="3" placeholder="2027-01-15&#10;12-29">' + esc((value || []).join('\n')) + '</textarea>');
      case 'staff': {
        const v = value || { mode: 'all', tags: [], ids: [] };
        const tags = allTags();
        return wrap('<select name="' + name + '__mode">' + [['all', '全員'], ['depts', '部署を選ぶ（複数なら合わせて数える）'], ['empTypes', '雇用区分を選ぶ（嘱託職員など）'], ['tags', 'タグを持つ職員'], ['notTags', 'タグを持たない職員'], ['deptLeaders', '部署のKP（「職員」タブでKPに印を付けた人）'], ['master', 'マスタの項目を選ぶ（資格など。「マスタ」タブで作成）'], ['staff', '職員を個別に選ぶ']]
          .map(([k, l]) => '<option value="' + k + '"' + (v.mode === k ? ' selected' : '') + '>' + l + '</option>').join('') + '</select>' +
          '<div class="chips sel-tags">' + (tags.length ? tags.map((t) => '<label class="check-inline"><input type="checkbox" name="' + name + '__tags" value="' + esc(t) + '"' + ((v.tags || []).includes(t) ? ' checked' : '') + '> ' + esc(t) + '</label>').join('')
            : '<span class="hint">タグがまだありません。「職員」タブで職員にタグ（例: 新人、経験者）を付けると選べます。</span>') + '</div>' +
          '<div class="chips sel-depts">' + (state.departments.length ? state.departments.map((d) => '<label class="check-inline"><input type="checkbox" name="' + name + '__depts" value="' + esc(d.id) + '"' + ((v.depts || []).includes(d.id) ? ' checked' : '') + '> ' + esc(d.name) + '</label>').join('')
            : '<span class="hint">部署がまだありません。「部署」タブで登録してください。</span>') + '</div>' +
          '<div class="chips sel-emptypes">' + (state.empTypes.length ? state.empTypes.map((d) => '<label class="check-inline"><input type="checkbox" name="' + name + '__empTypes" value="' + esc(d.id) + '"' + ((v.empTypes || []).includes(d.id) ? ' checked' : '') + '> ' + esc(d.name) + '</label>').join('')
            : '<span class="hint">雇用区分がまだありません。「職員」タブで登録してください。</span>') + '</div>' +
          '<div class="sel-masters">' + (state.masters.length ? state.masters.map((m) => '<div class="chips"><small>' + esc(m.name) + ':</small> ' + (m.items.length ? m.items.map((it) => { const k = m.id + ':' + it.id; return '<label class="check-inline"><input type="checkbox" name="' + name + '__items" value="' + esc(k) + '"' + ((v.items || []).includes(k) ? ' checked' : '') + '> ' + esc(it.name) + '</label>'; }).join('') : '<small class="hint">項目がありません</small>') + '</div>').join('') + '<p class="hint">選んだ項目のどれか1つでも持っている職員が対象です。</p>'
            : '<span class="hint">マスタがまだありません。「マスタ」タブで作成してください。</span>') + '</div>' +
          '<div class="chips sel-staff">' + state.staff.map((s) => '<label class="check-inline"><input type="checkbox" name="' + name + '__ids" value="' + esc(s.id) + '"' + ((v.ids || []).includes(s.id) ? ' checked' : '') + '> ' + esc(s.name) + '</label>').join('') + '</div>');
      }
      default:
        return '';
    }
  }

  function readEditor() {
    const form = document.getElementById('rule-form');
    const def = R.get(editing.rule.type);
    const fd = new FormData(form);
    const rule = Object.assign({}, editing.rule);
    rule.label = String(fd.get('__label') || '').trim();
    rule.memo = String(fd.get('__memo') || '').trim();
    if (fd.get('__level')) rule.level = fd.get('__level');
    rule.weight = Math.max(0, Number(fd.get('__weight')) || 0);
    const params = {};
    for (const pd of def.params) {
      const name = 'p_' + pd.key;
      switch (pd.type) {
        case 'int': {
          let n = Math.round(Number(fd.get(name)));
          if (!Number.isFinite(n)) n = pd.default ?? pd.min ?? 0;
          if (pd.min !== undefined) n = Math.max(pd.min, n);
          if (pd.max !== undefined) n = Math.min(pd.max, n);
          params[pd.key] = n;
          break;
        }
        case 'number': params[pd.key] = Number(fd.get(name)) || 0; break;
        case 'bool': params[pd.key] = fd.get(name) === 'on'; break;
        case 'select': params[pd.key] = fd.get(name); break;
        case 'types': case 'multi': params[pd.key] = fd.getAll(name); break;
        case 'days': params[pd.key] = { kind: fd.get(name + '__kind') || 'any', dows: fd.getAll(name + '__dows').map(Number) }; break;
        case 'namedDates': params[pd.key] = parseCustomHolidays(String(fd.get(name) || '')).out; break;
        case 'dates': params[pd.key] = String(fd.get(name) || '').split(/[\s,、]+/).map((s) => s.trim()).filter((s) => /^(\d{4}-)?\d{2}-\d{2}$/.test(s)); break;
        case 'staff': params[pd.key] = { mode: fd.get(name + '__mode') || 'all', tags: fd.getAll(name + '__tags'), ids: fd.getAll(name + '__ids'), depts: fd.getAll(name + '__depts'), empTypes: fd.getAll(name + '__empTypes'), items: fd.getAll(name + '__items') }; break;
        default: break;
      }
    }
    rule.params = params;
    return rule;
  }

  function syncEditor() {
    const form = document.getElementById('rule-form');
    if (!form || !editing) return;
    const rule = readEditor();
    const def = R.get(rule.type);
    document.getElementById('rule-preview').textContent = R.summarize(rule, H_NAMES);
    document.getElementById('weight-row').hidden = !(rule.level === 'soft' || def.penaltyAlwaysWeighted);
    form.querySelectorAll('[data-param]').forEach((row) => {
      const mode = row.querySelector('select[name$="__mode"]');
      if (mode) {
        row.querySelector('.sel-tags').hidden = !(mode.value === 'tags' || mode.value === 'notTags');
        row.querySelector('.sel-staff').hidden = mode.value !== 'staff';
        row.querySelector('.sel-depts').hidden = !(mode.value === 'depts' || mode.value === 'deptLeaders');
        row.querySelector('.sel-emptypes').hidden = mode.value !== 'empTypes';
        row.querySelector('.sel-masters').hidden = mode.value !== 'master';
      }
    });
    // 項目の定義に showIf(params) があれば、条件に合うときだけ表示する
    for (const pd of def.params) {
      if (typeof pd.showIf !== 'function') continue;
      const row = form.querySelector('[data-param="' + pd.key + '"]');
      if (row) row.hidden = !pd.showIf(rule.params);
    }
  }

  function saveEditor() {
    const rule = readEditor();
    if (editing.isNew) state.rules.push(rule);
    else state.rules = state.rules.map((r) => (r.id === rule.id ? rule : r));
    afterRulesChanged();
    $dialog.close();
    toast(editing.isNew ? '条件を追加しました' : '条件を保存しました');
    editing = null;
    render();
  }

  function afterRulesChanged() {
    if (state.staff.length && Object.keys(monthData().assignments).length) refreshCompOff();
    save();
  }

  $dialog.addEventListener('click', (e) => {
    const b = e.target.closest('[data-action]');
    if (!b) return;
    if (b.dataset.action === 'rule-pick') openEditor(R.createRule(b.dataset.type), true);
    if (b.dataset.action === 'rule-back') openCatalog();
    if (b.dataset.action === 'dlg-close') { editing = null; $dialog.close(); }
    if (b.dataset.action === 'preset-newyear') {
      const ta = document.querySelector('textarea[name="' + b.dataset.target + '"]');
      if (!ta) return;
      const preset = ['12-29 年末年始', '12-30 年末年始', '12-31 年末年始', '01-02 年末年始', '01-03 年末年始'];
      const lines = ta.value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      for (const l of preset) if (!lines.some((x) => x.slice(0, 5) === l.slice(0, 5))) lines.push(l);
      ta.value = lines.join('\n');
      syncEditor();
      toast('入力欄に追加しました。「保存する」を押すと反映されます（1/1は祝日として自動計算されます）');
    }
  });
  $dialog.addEventListener('input', syncEditor);
  $dialog.addEventListener('change', syncEditor);
  $dialog.addEventListener('submit', (e) => {
    if (e.target.id !== 'rule-form') return;
    e.preventDefault();
    saveEditor();
  });

  // ---------------- 職員 ----------------
  function renderStaff() {
    let html = '<section class="card"><h2>職員を追加</h2><p class="hint">1行に1名ずつ入力すると、まとめて追加できます。</p>' +
      '<p class="hint">「名前,部署,雇用区分」と書くと部署・雇用区分も一緒に登録できます（どちらも省略可。一覧になければ追加されます）。</p>' +
      '<textarea id="new-staff" rows="3" placeholder="例）\n山田 太郎,病理,正職員\n佐藤 花子,生化学,嘱託職員"></textarea>' +
      '<div><button type="button" class="btn primary" data-action="add-staff">追加</button></div>' +
      '<p class="hint sample-hint">動作を試すだけなら、人数を決めてサンプル職員（技師A、技師B…）をまとめて追加できます（あとで削除できます）。</p><div class="sample-row">' + sampleControl() + '</div></section>';
    html += renderEmpTypes();
    if (state.staff.length === 0) return html + '<p class="hint">登録済みの職員はいません。</p>';
    const unsetN = state.staff.filter((p) => !p.dept || !deptById(p.dept) || !p.empType || !empTypeById(p.empType)).length;
    html += '<section class="card wide"><h2>登録済みの職員（' + state.staff.length + '名）</h2>' +
      (unsetN ? '<p class="hint">部署・雇用区分が未設定の職員が ' + unsetN + '名います。 <button type="button" class="btn small" data-action="auto-assign">試用向けに自動で振り分ける</button></p>' : '') +
      '<p class="hint">チェックを外した勤務区分には割り当てません。<b>勤務の制限</b>で「夜勤免除」「休日日勤免除」「夜勤は月1回のみ」「休日日勤のみ」などを選ぶと、左のチェックと「夜勤 月上限」がまとめて設定されます（休日日勤のみ＝夜勤免除と同じ設定です）。「夜勤 月上限」は平日夜勤と休日夜勤を合わせた回数、「月上限」はすべての当直を合わせた回数で、空欄なら上限なし。<b>タグ</b>は部門や経験など、条件の対象を決めるのに使います（読点やカンマで区切って複数可。例: 病理、新人）。' +
      '<b>出勤曜日</b>: チェックのない日には当直（夜勤・休日日勤）を入れません（勤務の始まる日で判定。「祝」は祝日・施設の休日）。平日の通常勤務と連続勤務の計算にも使います。既定は全職員 月〜金、正職員だけ土日祝も出勤日です（雇用区分を選ぶと区分の既定が入ります）。</p>' +
      '<div class="table-wrap"><table class="staff"><thead><tr><th>名前</th>' + TYPES.map((t) => '<th>' + esc(t.label) + '</th>').join('') +
      '<th>勤務の制限</th><th>夜勤<br>月上限</th><th>月上限</th><th>部署</th><th>KP</th><th>雇用区分</th>' + state.masters.map((m) => '<th>' + esc(m.name) + '</th>').join('') + '<th>タグ</th><th>出勤曜日</th><th>在籍</th><th></th></tr></thead><tbody>';
    state.staff.forEach((p, idx) => {
      const dows = p.workDows || DEFAULT_WORK_DOWS;
      html += '<tr' + (p.active ? '' : ' class="inactive"') + '>' +
        '<td><input type="text" value="' + esc(p.name) + '" data-field="name" data-staff="' + esc(p.id) + '" aria-label="名前"></td>' +
        TYPES.map((t) => {
          const why = typeBlockedBy(p, t.id);
          if (why) return '<td class="center emp-blocked" title="' + esc(why) + 'は' + esc(t.label) + 'に入れません（設定を変えるときは、' + (why.startsWith('雇用区分') ? 'この上の「雇用区分」' : '「マスタ」タブ') + 'で）"><input type="checkbox" disabled aria-label="' + esc(t.label) + '（' + esc(why) + 'で不可）"></td>';
          return '<td class="center"><input type="checkbox" data-field="type" data-type="' + t.id + '" data-staff="' + esc(p.id) + '"' + (p.types[t.id] ? ' checked' : '') + ' aria-label="' + esc(t.label) + '"></td>';
        }).join('') +
        '<td>' + dutyPresetSelect(p) + '</td>' +
        '<td><input type="number" min="0" max="31" class="num-input" value="' + (p.nightMax ?? '') + '" data-field="nightMax" data-staff="' + esc(p.id) + '" aria-label="夜勤の月上限"></td>' +
        '<td><input type="number" min="0" max="31" class="num-input" value="' + (p.maxPerMonth ?? '') + '" data-field="max" data-staff="' + esc(p.id) + '" aria-label="月上限"></td>' +
        '<td>' + deptSelect(p) + '</td>' +
        '<td class="center"><input type="checkbox" data-field="leader" data-staff="' + esc(p.id) + '"' + (p.leader ? ' checked' : '') + ' aria-label="KP"></td>' +
        '<td>' + empTypeSelect(p) + '</td>' +
        state.masters.map((m) => '<td>' + masterPicker(m, p) + '</td>').join('') +
        '<td><input type="text" class="tags-input" value="' + esc((p.tags || []).join('、')) + '" data-field="tags" data-staff="' + esc(p.id) + '" aria-label="タグ"></td>' +
        '<td class="nowrap dows">' + DOW_ORDER.map((d) => '<label title="' + (d === 7 ? '祝日・施設の休日' : DOW[d] + '曜') + '"><input type="checkbox" data-field="dow" data-dow="' + d + '" data-staff="' + esc(p.id) + '"' + (dows.includes(d) ? ' checked' : '') + '>' + dowLabel(d) + '</label>').join('') + '</td>' +
        '<td class="center"><input type="checkbox" data-field="active" data-staff="' + esc(p.id) + '"' + (p.active ? ' checked' : '') + ' aria-label="在籍"></td>' +
        '<td class="nowrap"><button type="button" class="btn small ghost" data-action="move-staff" data-dir="-1" data-staff="' + esc(p.id) + '"' + (idx === 0 ? ' disabled' : '') + ' aria-label="上へ">↑</button>' +
        '<button type="button" class="btn small ghost" data-action="move-staff" data-dir="1" data-staff="' + esc(p.id) + '"' + (idx === state.staff.length - 1 ? ' disabled' : '') + ' aria-label="下へ">↓</button>' +
        '<button type="button" class="btn small danger" data-action="delete-staff" data-staff="' + esc(p.id) + '">削除</button></td></tr>';
    });
    return html + '</tbody></table></div></section>';
  }

  // ---------------- 職員ごとの勤務の制限（夜勤免除など） ----------------
  const ALL_ON = { weekdayNight: true, holidayDay: true, holidayNight: true };
  const DUTY_PRESETS = [
    { v: 'normal', label: '制限なし', types: ALL_ON, nightMax: null },
    { v: 'noNight', label: '夜勤免除', types: { weekdayNight: false, holidayDay: true, holidayNight: false }, nightMax: null },
    { v: 'noHolidayDay', label: '休日日勤免除', types: { weekdayNight: true, holidayDay: false, holidayNight: true }, nightMax: null },
    { v: 'nightOnce', label: '夜勤は月1回のみ', types: ALL_ON, nightMax: 1 },
    { v: 'holidayDayOnly', label: '休日日勤のみ', types: { weekdayNight: false, holidayDay: true, holidayNight: false }, nightMax: null },
    { v: 'none', label: '当直なし（すべて免除）', types: { weekdayNight: false, holidayDay: false, holidayNight: false }, nightMax: null },
  ];
  /** 今の設定に合う制限（選んだものが今の設定と合っていればそれ。手で変えたら「個別設定」） */
  function dutyPresetOf(p) {
    const same = (d) => TYPES.every((t) => !!p.types[t.id] === !!d.types[t.id]) && (p.nightMax ?? null) === d.nightMax;
    const chosen = DUTY_PRESETS.find((d) => d.v === p.dutyPreset);
    if (chosen && same(chosen)) return chosen.v;
    const hit = DUTY_PRESETS.find(same);
    return hit ? hit.v : 'custom';
  }
  function dutyPresetSelect(p) {
    const cur = dutyPresetOf(p);
    return '<select data-field="dutyPreset" data-staff="' + esc(p.id) + '" aria-label="勤務の制限"' + (cur !== 'normal' ? ' class="preset-on"' : '') + '>' +
      DUTY_PRESETS.map((d) => '<option value="' + d.v + '"' + (cur === d.v ? ' selected' : '') + '>' + esc(d.label) + '</option>').join('') +
      (cur === 'custom' ? '<option value="custom" selected>個別設定</option>' : '') + '</select>';
  }
  function applyDutyPreset(p, v) {
    const d = DUTY_PRESETS.find((x) => x.v === v);
    if (!d) return;
    p.types = Object.assign({}, d.types);
    p.nightMax = d.nightMax;
    p.dutyPreset = v;
  }

  function addStaff(names) {
    // 1行に「名前」または「名前,部署」（カンマ・タブ区切り）。部署がマスタになければ追加する
    const list = names.map((s) => s.trim()).filter(Boolean);
    for (const line of list) {
      const [name, dept, emp] = line.split(/\s*[\t,，]\s*/);
      if (!name) continue;
      state.staff.push({ id: uid(), name, active: true, maxPerMonth: null, types: { weekdayNight: true, holidayDay: true, holidayNight: true }, tags: [], workDows: ALL_WORK_DOWS.slice(), dept: findOrAddDept(dept), empType: findOrAddEmpType(emp) });
      applyEmpDows(state.staff[state.staff.length - 1]);
    }
    save();
    return list.length;
  }

  // ---------------- 雇用区分 ----------------
  function empTypeSelect(p) {
    return '<select data-field="empType" data-staff="' + esc(p.id) + '" aria-label="雇用区分"><option value="">（未設定）</option>' +
      state.empTypes.map((d) => '<option value="' + esc(d.id) + '"' + (p.empType === d.id ? ' selected' : '') + '>' + esc(d.name) + '</option>').join('') +
      (p.empType && !empTypeById(p.empType) ? '<option value="' + esc(p.empType) + '" selected>（削除済みの区分）</option>' : '') + '</select>';
  }
  function renderEmpTypes() {
    const list = state.empTypes;
    const count = (id) => state.staff.filter((p) => p.empType === id).length;
    let html = '<section class="card wide"><h2>雇用区分</h2>' +
      '<p class="hint">正職員・嘱託職員・パートなどの区分を登録し、下の職員一覧の「雇用区分」で選びます。条件の「対象の職員」で「雇用区分を選ぶ」にすると、区分ごとに条件を付けられます（例: 嘱託職員は休日夜勤に入らない、パート職員の夜勤は月2回まで）。</p>' +
      '<div class="inline-add"><input type="text" id="new-emptype" placeholder="区分名（例: 再雇用職員）" aria-label="追加する雇用区分"> ' +
      '<button type="button" class="btn primary small" data-action="add-emptype">追加</button> ' +
      '<button type="button" class="btn small" data-action="preset-emptype">よく使う区分（' + EMP_PRESET.join('・') + '）を入れる</button></div>';
    if (list.length) {
      html += '<p class="hint"><b>出勤曜日の既定</b>: チェックした曜日が、その区分を選んだ職員の出勤曜日に自動で入ります（既定: 正職員は月〜金＋土日祝、それ以外の区分は月〜金）。何もチェックしなければ「指定なし」で、職員ごとに設定します。既定を変えたら「この区分の職員に反映」で、登録済みの職員にもまとめて反映できます。</p>' +
        '<p class="hint"><b>入れる勤務</b>: チェックを外した勤務には、その区分の職員を割り当てません（職員ごとの設定より優先）。既定は、正職員（正規職員）だけ夜勤・休日日勤に入れ、それ以外の区分は入れません。</p>' +
        '<div class="table-wrap"><table class="depts emptypes"><thead><tr><th>区分名</th><th>入れる勤務</th><th>出勤曜日の既定</th><th>職員</th><th></th></tr></thead><tbody>' + list.map((d, i) =>
        '<tr><td><input type="text" value="' + esc(d.name) + '" data-emp-field="name" data-emp="' + esc(d.id) + '" aria-label="区分名"></td>' +
        '<td class="nowrap">' + TYPES.filter((t) => state.settings.enabledTypes[t.id]).map((t) => '<label class="check-inline"><input type="checkbox" data-emp-field="type" data-type="' + t.id + '" data-emp="' + esc(d.id) + '"' + (!d.types || d.types[t.id] !== false ? ' checked' : '') + '> ' + esc(t.label) + '</label>').join('') + '</td>' +
        '<td class="nowrap dows">' + DOW_ORDER.map((w) => '<label title="' + (w === 7 ? '祝日・施設の休日' : DOW[w] + '曜') + '"><input type="checkbox" data-emp-field="dow" data-dow="' + w + '" data-emp="' + esc(d.id) + '"' + ((d.workDows || []).includes(w) ? ' checked' : '') + '>' + dowLabel(w) + '</label>').join('') +
          (Array.isArray(d.workDows) && d.workDows.length ? '' : ' <small class="hint">指定なし</small>') + '</td>' +
        '<td class="num nowrap">' + count(d.id) + '名' + (count(d.id) && Array.isArray(d.workDows) && d.workDows.length ? ' <button type="button" class="btn small" data-action="apply-emp-dows" data-emp="' + esc(d.id) + '">この区分の職員に反映</button>' : '') + '</td>' +
        '<td class="nowrap"><button type="button" class="btn small ghost" data-action="move-emptype" data-dir="-1" data-emp="' + esc(d.id) + '"' + (i === 0 ? ' disabled' : '') + ' aria-label="上へ">↑</button>' +
        '<button type="button" class="btn small ghost" data-action="move-emptype" data-dir="1" data-emp="' + esc(d.id) + '"' + (i === list.length - 1 ? ' disabled' : '') + ' aria-label="下へ">↓</button>' +
        '<button type="button" class="btn small danger" data-action="delete-emptype" data-emp="' + esc(d.id) + '">削除</button></td></tr>').join('') + '</tbody></table></div>';
    }
    return html + '</section>';
  }

  // ---------------- マスタ（施設で自由に作る分類） ----------------
  const newMid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  /** その職員がこの勤務に入れない理由（雇用区分やマスタの項目で「入れない」になっているとき）。なければ '' */
  function typeBlockedBy(p, type) {
    const et = empTypeById(p.empType);
    if (et && et.types && et.types[type] === false) return '雇用区分「' + et.name + '」';
    for (const m of state.masters || []) for (const it of m.items) if (it.types && it.types[type] === false && ((p.attrs || {})[m.id] || []).includes(it.id)) return m.name + '「' + it.name + '」';
    return '';
  }
  function masterById(id) { return (state.masters || []).find((m) => m.id === id); }
  function splitLines(t) { return [...new Set(String(t || '').split(/[\n、,，]+/).map((x) => x.trim()).filter(Boolean))]; }
  /** 職員の行で、そのマスタの項目を選ぶ部品（1つだけ: 選択欄／複数: チェック） */
  function masterPicker(m, p) {
    const cur = (p.attrs && p.attrs[m.id]) || [];
    if (m.multi) {
      // 複数選べるマスタは、選んだ項目だけを表示し、押すと縦に開いてチェックで選ぶ
      const key = p.id + '|' + m.id;
      const names = m.items.filter((it) => cur.includes(it.id)).map((it) => it.name);
      return '<details class="mpick" data-pick="' + esc(key) + '"' + (ui.openPick === key ? ' open' : '') + '><summary title="' + esc(names.join('、')) + '">' +
        (names.length ? esc(names[0]) + (names.length > 1 ? ' <small>ほか' + (names.length - 1) + '</small>' : '') : '<span class="muted">（なし）</span>') + '</summary>' +
        '<div class="mpick-list">' + (m.items.length ? m.items.map((it) => '<label><input type="checkbox" data-field="attr" data-master="' + esc(m.id) + '" data-item="' + esc(it.id) + '" data-staff="' + esc(p.id) + '"' + (cur.includes(it.id) ? ' checked' : '') + '> ' + esc(it.name) + '</label>').join('') : '<small>項目がありません</small>') + '</div></details>';
    }
    return '<select data-field="attr" data-master="' + esc(m.id) + '" data-staff="' + esc(p.id) + '" aria-label="' + esc(m.name) + '"><option value="">（なし）</option>' +
      m.items.map((it) => '<option value="' + esc(it.id) + '"' + (cur.includes(it.id) ? ' selected' : '') + '>' + esc(it.name) + '</option>').join('') + '</select>';
  }
  function renderMasters() {
    const ms = state.masters;
    let html = '<section class="card wide"><h2>マスタを作る</h2>' +
      '<p class="hint">部署・雇用区分のほかに、施設で使う分類（マスタ）を自由に作れます。項目ごとに<b>入れる勤務</b>も決められ、チェックを外した勤務には、その項目を持つ職員を入れません（例: 「勤務形態」マスタの「夜勤なし」で夜勤を外す）。例: 「資格」（細胞検査士・認定輸血検査技師…）、「経験」（新人・2年目・中堅…）、「担当」（切り出し・細胞診…）。' +
      '作ったマスタは「職員」タブに列として出るので、職員ごとに選びます。「条件」の「対象の職員」で<b>マスタの項目を選ぶ</b>にすると、条件に使えます（例: 細胞検査士を平日の日勤に1人以上／新人は休日夜勤に入れない）。</p>' +
      '<div class="master-new"><label>マスタの名前 <input type="text" id="new-master-name" placeholder="例: 資格"></label>' +
      '<label>項目（1行に1つ。あとから追加もできます）<textarea id="new-master-items" rows="3" placeholder="例）&#10;細胞検査士&#10;認定輸血検査技師"></textarea></label>' +
      '<label class="check-inline"><input type="checkbox" id="new-master-multi"> 1人が複数の項目を持てる（資格など）</label>' +
      '<div><button type="button" class="btn primary" data-action="master-add">マスタを作る</button></div></div></section>';
    ms.forEach((m, mi) => {
      const used = (it) => state.staff.filter((p) => ((p.attrs || {})[m.id] || []).includes(it.id)).length;
      html += '<section class="card wide master-card"><div class="master-head"><input type="text" class="master-name" value="' + esc(m.name) + '" data-master-field="name" data-master="' + esc(m.id) + '" aria-label="マスタの名前">' +
        '<label class="check-inline"><input type="checkbox" data-master-field="multi" data-master="' + esc(m.id) + '"' + (m.multi ? ' checked' : '') + '> 1人が複数の項目を持てる</label>' +
        '<span class="spacer"></span>' +
        '<button type="button" class="btn small ghost" data-action="master-move" data-dir="-1" data-master="' + esc(m.id) + '"' + (mi === 0 ? ' disabled' : '') + ' aria-label="上へ">↑</button>' +
        '<button type="button" class="btn small ghost" data-action="master-move" data-dir="1" data-master="' + esc(m.id) + '"' + (mi === ms.length - 1 ? ' disabled' : '') + ' aria-label="下へ">↓</button>' +
        '<button type="button" class="btn small danger" data-action="master-delete" data-master="' + esc(m.id) + '">このマスタを削除</button></div>';
      if (m.items.length) {
        html += '<table class="depts"><thead><tr><th>項目</th><th>入れる勤務 <small>（外すと、この項目の職員は入れない）</small></th><th>職員</th><th></th></tr></thead><tbody>' + m.items.map((it, i) =>
          '<tr><td><input type="text" value="' + esc(it.name) + '" data-master-field="item" data-master="' + esc(m.id) + '" data-item="' + esc(it.id) + '" aria-label="項目名"></td>' +
          '<td class="nowrap">' + TYPES.filter((t) => state.settings.enabledTypes[t.id]).map((t) => '<label class="check-inline"><input type="checkbox" data-master-field="itemType" data-master="' + esc(m.id) + '" data-item="' + esc(it.id) + '" data-type="' + t.id + '"' + (!it.types || it.types[t.id] !== false ? ' checked' : '') + '> ' + esc(t.label) + '</label>').join('') + '</td>' +
          '<td class="num">' + used(it) + '名</td>' +
          '<td class="nowrap"><button type="button" class="btn small ghost" data-action="item-move" data-dir="-1" data-master="' + esc(m.id) + '" data-item="' + esc(it.id) + '"' + (i === 0 ? ' disabled' : '') + ' aria-label="上へ">↑</button>' +
          '<button type="button" class="btn small ghost" data-action="item-move" data-dir="1" data-master="' + esc(m.id) + '" data-item="' + esc(it.id) + '"' + (i === m.items.length - 1 ? ' disabled' : '') + ' aria-label="下へ">↓</button>' +
          '<button type="button" class="btn small danger" data-action="item-delete" data-master="' + esc(m.id) + '" data-item="' + esc(it.id) + '">削除</button></td></tr>').join('') + '</tbody></table>';
      } else html += '<p class="hint">項目がまだありません。</p>';
      html += '<div class="inline-add"><textarea rows="1" data-item-new="' + esc(m.id) + '" placeholder="追加する項目（複数なら1行に1つ）" aria-label="追加する項目"></textarea> <button type="button" class="btn small primary" data-action="item-add" data-master="' + esc(m.id) + '">項目を追加</button></div>';
      if (state.staff.length && m.items.length) {
        html += '<details class="master-assign"' + (ui.openMaster === m.id ? ' open' : '') + ' data-master-assign="' + esc(m.id) + '"><summary>職員に割り当てる（「職員」タブの「' + esc(m.name) + '」列と同じ）</summary><div class="dept-assign">' +
          state.staff.map((p) => '<div class="dept-assign-item"><span>' + esc(p.name) + '</span>' + masterPicker(m, p) + '</div>').join('') + '</div></details>';
      }
      html += '</section>';
    });
    return html;
  }
  /** マスタや項目を消したとき、職員の割り当てと条件の対象から取り除く */
  function purgeMasterRefs(masterId, itemId) {
    for (const p of state.staff) {
      if (!p.attrs || !p.attrs[masterId]) continue;
      if (itemId) p.attrs[masterId] = p.attrs[masterId].filter((x) => x !== itemId); else p.attrs[masterId] = [];
      if (!p.attrs[masterId].length) delete p.attrs[masterId];
    }
    const prefix = masterId + ':';
    let off = 0;
    for (const r of state.rules) for (const v of Object.values(r.params || {})) {
      if (!v || typeof v !== 'object' || !Array.isArray(v.items) || !v.items.length) continue;
      v.items = v.items.filter((k) => itemId ? k !== prefix + itemId : !k.startsWith(prefix));
      // 対象が空になった条件は、誰も当てはまらず誤った警告になるので無効にする
      if (v.mode === 'master' && !v.items.length && r.enabled !== false) { r.enabled = false; off++; }
    }
    if (off) toast('対象の項目がなくなった条件 ' + off + ' 件を無効にしました（「条件」タブで確認できます）');
  }

  // ---------------- 部署 ----------------
  const DEPT_PRESET = ['病理', '生理', '生化学', '血液', '輸血', '一般', '微生物'];
  function deptSelect(p) {
    return '<select data-field="dept" data-staff="' + esc(p.id) + '" aria-label="部署"><option value="">（未設定）</option>' +
      state.departments.map((d) => '<option value="' + esc(d.id) + '"' + (p.dept === d.id ? ' selected' : '') + '>' + esc(d.name) + '</option>').join('') +
      (p.dept && !deptById(p.dept) ? '<option value="' + esc(p.dept) + '" selected>（削除済みの部署）</option>' : '') + '</select>';
  }
  /** 部署で数える「日勤の必要人数」の条件（部署タブで扱うもの） */
  function unitRules() { return state.rules.filter((r) => r.type === 'dayStaffMin' && r.params && r.params.staff && r.params.staff.mode === 'depts'); }
  /** 「その部署のKPが日勤に N 人以上」の条件（部署タブの「新人だけにしない」。1部署に1つ） */
  function keyRules() { return state.rules.filter((r) => r.type === 'dayStaffMin' && r.params && r.params.staff && r.params.staff.mode === 'deptLeaders' && (r.params.staff.depts || []).length === 1); }
  function leaderRule(deptId) { return keyRules().find((r) => r.params.staff.depts[0] === deptId); }
  function newUnitRule(deptIds, label) {
    return R.createRule('dayStaffMin', { label: label || '', params: { staff: { mode: 'depts', depts: deptIds, tags: [], ids: [] }, min: 1, dayFilter: { kind: 'weekday', dows: [] } } });
  }

  function renderDepts() {
    const depts = state.departments;
    const count = (id) => state.staff.filter((p) => p.dept === id).length;
    let html = '<section class="card"><h2>部署の一覧</h2>' +
      '<p class="hint">ここで登録した部署を、職員に割り当てます。1行に1つずつ入力すると、まとめて追加できます。</p>' +
      '<textarea id="new-depts" rows="3" placeholder="例）\n病理\n生化学"></textarea>' +
      '<div><button type="button" class="btn primary" data-action="add-depts">追加</button> ' +
      '<button type="button" class="btn" data-action="preset-depts">検査部門の例（' + DEPT_PRESET.join('・') + '）を入れる</button></div>';
    if (depts.length) {
      html += '<table class="depts"><thead><tr><th>部署名</th><th>職員</th><th></th></tr></thead><tbody>' + depts.map((d, i) =>
        '<tr><td><input type="text" value="' + esc(d.name) + '" data-dept-field="name" data-dept="' + esc(d.id) + '" aria-label="部署名"></td>' +
        '<td class="num">' + count(d.id) + '名</td>' +
        '<td class="nowrap"><button type="button" class="btn small ghost" data-action="move-dept" data-dir="-1" data-dept="' + esc(d.id) + '"' + (i === 0 ? ' disabled' : '') + ' aria-label="上へ">↑</button>' +
        '<button type="button" class="btn small ghost" data-action="move-dept" data-dir="1" data-dept="' + esc(d.id) + '"' + (i === depts.length - 1 ? ' disabled' : '') + ' aria-label="下へ">↓</button>' +
        '<button type="button" class="btn small danger" data-action="delete-dept" data-dept="' + esc(d.id) + '">削除</button></td></tr>').join('') + '</tbody></table>';
    }
    html += '</section>';

    if (state.staff.length) {
      const none = state.staff.filter((p) => !p.dept || !deptById(p.dept)).length;
      html += '<section class="card"><h2>職員の部署</h2>' +
        '<p class="hint">各職員の部署を選び、新人を任せられる職員には「KP」に印を付けます（「職員」タブでも変更できます）。' + (none ? '<b>部署が未設定の職員: ' + none + '名</b>' : '') + '</p>' +
        '<div class="dept-assign">' + state.staff.map((p) => '<div class="dept-assign-item"><span>' + esc(p.name) + '</span>' + deptSelect(p) +
          '<label class="check-inline leader-check" title="新人を任せられる職員"><input type="checkbox" data-field="leader" data-staff="' + esc(p.id) + '"' + (p.leader ? ' checked' : '') + '> KP</label></div>').join('') + '</div></section>';
    }

    const units = unitRules();
    html += '<section class="card wide"><h2>部署ごとの日勤の最低人数</h2>' +
      '<p class="hint">「含める部署」を複数選ぶと、その部署の人数を<b>合わせて1つの部署として</b>数えます（例: 生化学＋血液で4人以上）。人数は、その日に日勤で出勤している人（夜勤の入り・明け・代休・年休の人を除く）です。' +
      '夜勤・代休はこの人数を下回らないように自動で入れ、年休の入力などで下回る日はチェック結果と「個人別勤務表」に出ます。曜日の指定などの詳しい設定は「詳細」から行えます。</p>';
    if (!depts.length) html += '<p class="hint">先に部署を登録してください。</p>';
    else {
      html += '<div><button type="button" class="btn primary" data-action="unit-add">＋ 最低人数を追加</button> ' +
        '<button type="button" class="btn" data-action="unit-per-dept">職員がいて、まだ設定のない部署に1つずつ作る</button></div>';
      if (units.length) {
        html += '<div class="table-wrap"><table class="units"><thead><tr><th>有効</th><th>名前（任意）</th><th>含める部署</th><th>最低人数</th><th>対象の日</th><th>守り方</th><th></th></tr></thead><tbody>' +
          units.map((r) => {
            const p = R.fillParams(R.get('dayStaffMin'), r.params);
            const sel = p.staff.depts || [];
            const noDept = !sel.length ? '<br><small class="warn-text">部署を選んでください（選ぶまでは使われません）</small>' : '';
            return '<tr' + (r.enabled === false || !sel.length ? ' class="inactive"' : '') + '><td class="center"><input type="checkbox" data-unit="' + esc(r.id) + '" data-unit-field="enabled"' + (r.enabled !== false ? ' checked' : '') + ' aria-label="有効"></td>' +
              '<td><input type="text" value="' + esc(r.label || '') + '" placeholder="' + esc(sel.map(deptName).join('＋') || '名前') + '" data-unit="' + esc(r.id) + '" data-unit-field="label" aria-label="名前"></td>' +
              '<td><div class="chips">' + depts.map((d) => '<label class="check-inline"><input type="checkbox" data-unit="' + esc(r.id) + '" data-unit-field="dept" data-dept="' + esc(d.id) + '"' + (sel.includes(d.id) ? ' checked' : '') + '> ' + esc(d.name) + '</label>').join('') + '</div>' + noDept + '</td>' +
              '<td><input type="number" class="num-input" min="1" max="50" value="' + p.min + '" data-unit="' + esc(r.id) + '" data-unit-field="min" aria-label="最低人数">人</td>' +
              '<td class="nowrap">' + esc(R.describeDays(p.dayFilter) || '毎日') + '</td>' +
              '<td><select data-unit="' + esc(r.id) + '" data-unit-field="level" aria-label="守り方"><option value="hard"' + (r.level === 'hard' ? ' selected' : '') + '>必須</option><option value="soft"' + (r.level === 'soft' ? ' selected' : '') + '>努力目標</option></select></td>' +
              '<td class="nowrap"><button type="button" class="btn small" data-action="rule-edit" data-rule="' + esc(r.id) + '">詳細</button>' +
              '<button type="button" class="btn small danger" data-action="unit-delete" data-rule="' + esc(r.id) + '">削除</button></td></tr>';
          }).join('') + '</tbody></table></div>';
      }
      const other = state.rules.filter((r) => r.type === 'dayStaffMin' && !unitRules().includes(r) && !keyRules().includes(r)).length;
      if (other) html += '<p class="hint">タグなど部署以外で対象を決めた「日勤の必要人数」の条件が ' + other + ' 件あります（「条件」タブで確認できます）。</p>';
    }
    html += '</section>';
    return html + renderKeyStaff();
  }

  function renderKeyStaff() {
    const depts = state.departments;
    let html = '<section class="card wide"><h2>新人だけにしない（部署ごとのKP）</h2>' +
      '<p class="hint">「職員」タブ（または上の「職員の部署」）で、新人を任せられる職員に<b>KP</b>の印を付けます。ここで部署ごとに、<b>日勤に最低何人のKPが必要か</b>を選ぶと、その人数を下回らないように夜勤（入り・明け）と代休を入れます。' +
      '上の「部署ごとの日勤の最低人数」と同時に守ります。年休が重なるなど、どうしても足りない日は、チェック結果と「個人別勤務表」の下の行（赤）でお知らせします（年休そのものは動かしません）。</p>';
    if (!depts.length) return html + '<p class="hint">先に部署を登録してください。</p></section>';
    html += '<div class="table-wrap"><table class="units leaders"><thead><tr><th>部署</th><th>KP（日勤に出る人）</th><th>必要なKP</th><th>対象の日</th><th>守り方</th><th></th></tr></thead><tbody>' +
      depts.map((d) => {
        const r = leaderRule(d.id);
        const p = r ? R.fillParams(R.get('dayStaffMin'), r.params) : null;
        const leaders = state.staff.filter((x) => x.dept === d.id && x.leader && x.active);
        const need = r && r.enabled !== false ? p.min : 0;
        const warn = need && leaders.length < need ? '<br><small class="warn-text">KPが' + leaders.length + '人しかいません</small>'
          : need && leaders.length === need ? '<br><small class="warn-text">KPが必要数ちょうどのため、その人たちは平日の夜勤・代休がほとんど入りません</small>' : '';
        return '<tr' + (need ? '' : ' class="inactive"') + '><th>' + esc(d.name) + '</th>' +
          '<td>' + (leaders.length ? leaders.map((x) => esc(x.name)).join('・') + ' <small>（' + leaders.length + '名）</small>' : '<small>KPの印が付いた職員がいません</small>') + warn + '</td>' +
          '<td><select data-leader-dept="' + esc(d.id) + '" data-leader-field="min" aria-label="' + esc(d.name) + 'の必要なKP">' +
            [0, 1, 2, 3, 4, 5].map((n) => '<option value="' + n + '"' + (n === need ? ' selected' : '') + '>' + (n ? n + '人以上' : '設定しない') + '</option>').join('') + '</select></td>' +
          '<td class="nowrap">' + (need ? esc(R.describeDays(p.dayFilter) || '毎日') : '') + '</td>' +
          '<td>' + (need ? '<select data-unit="' + esc(r.id) + '" data-unit-field="level" aria-label="守り方"><option value="hard"' + (r.level === 'hard' ? ' selected' : '') + '>必須</option><option value="soft"' + (r.level === 'soft' ? ' selected' : '') + '>努力目標</option></select>' : '') + '</td>' +
          '<td class="nowrap">' + (need ? '<button type="button" class="btn small" data-action="rule-edit" data-rule="' + esc(r.id) + '">詳細</button>' : '') + '</td></tr>';
      }).join('') + '</tbody></table></div>' +
      '<p class="hint">「対象の日」は初めは平日です。土曜の診療日も含めるなど曜日を変えるときは「詳細」から設定します。休日日勤・夜勤の担当者にKPを含めたいときは、「条件」タブの「その日に必要な人」で「部署のKP」を選べます。</p>';
    return html + '</section>';
  }

  // ---------------- 基本設定 ----------------
  function renderSettings() {
    const s = state.settings;
    const hol = H.listHolidays(ui.y);
    let html = '<section class="card"><h2>勤務区分</h2>' +
      TYPES.map((t) => '<label class="check"><input type="checkbox" data-setting="type" data-type="' + t.id + '"' + (s.enabledTypes[t.id] ? ' checked' : '') + '> ' + esc(t.label) + '</label>').join('') +
      '<p class="hint">勤務間隔・連続勤務・回数の上限などは「条件」タブで設定します。</p></section>';

    html += '<section class="card"><h2>勤務の名前と時間</h2>' +
      '<p class="hint">終了が開始より早い時刻なら、翌日にまたがる勤務（夜勤）として扱い、翌日を「明け」にします。時間が重なる勤務には、同じ人を入れません（例: 夜勤明け〜9:30 の日の 8:30〜 の日勤）。</p>' +
      '<table class="shift-defs"><thead><tr><th>区分</th><th>表示名</th><th>開始</th><th>終了</th><th></th></tr></thead><tbody>' +
      '<tr><td>平日の通常勤務</td><td><input type="text" data-def="regularDay" data-k="label" value="' + esc(s.regularDay.label) + '"></td>' +
      '<td><input type="time" data-def="regularDay" data-k="start" value="' + esc(s.regularDay.start) + '"></td><td><input type="time" data-def="regularDay" data-k="end" value="' + esc(s.regularDay.end) + '"></td><td class="hint">全員の平日の勤務</td></tr>' +
      TYPES.map((t) => { const d = s.shiftDefs[t.id]; return '<tr><td>' + (t.kind === 'weekday' ? '平日の枠' : '休日の枠') + '</td>' +
        '<td><input type="text" data-def="' + t.id + '" data-k="label" value="' + esc(d.label) + '"></td>' +
        '<td><input type="time" data-def="' + t.id + '" data-k="start" value="' + esc(d.start) + '"></td><td><input type="time" data-def="' + t.id + '" data-k="end" value="' + esc(d.end) + '"></td>' +
        '<td class="hint">' + (d.end <= d.start ? '翌日にまたがる（翌日が明け）' : '') + '</td></tr>'; }).join('') +
      '</tbody></table>' +
      '<label class="check"><input type="checkbox" data-setting="nightStartDayWork"' + (s.nightStartDayWork ? ' checked' : '') + '> 平日の夜勤入りの日も、日中は通常勤務をする（オフ: 夜勤入りの日は夜勤の開始時刻から出勤）</label></section>';

    html += '<section class="card"><h2>回数の均等化で使う累計</h2>' +
      ['none:今月だけで均等にする', 'fiscalYear:年度（4月〜翌3月）の累計で均等にする', 'calendarYear:暦年（1月〜12月）の累計で均等にする'].map((o) => {
        const [v, l] = o.split(':');
        return '<label class="check"><input type="radio" name="cum" data-setting="cumulativeScope" value="' + v + '"' + (s.cumulativeScope === v ? ' checked' : '') + '> ' + l + '</label>';
      }).join('') +
      '<p class="hint">累計を使うと、前の月に少なかった人へ多めに割り当てます（「条件」タブの「回数の均等化」に反映されます）。年度途中で加わった職員は累計が少ないため、多めに割り当てられる点に注意してください。</p></section>';

    html += '<section class="card"><h2>代休の日の決め方</h2>' +
      '<label class="check-inline"><input type="radio" name="compOffMode" data-setting="compOffMode" value="wish"' + (state.settings.compOffMode !== 'auto' ? ' checked' : '') + '> <b>職員の希望制</b>（職員が「代」で選んだ日だけを代休にする。自動では入れない）</label><br>' +
      '<label class="check-inline"><input type="radio" name="compOffMode" data-setting="compOffMode" value="auto"' + (state.settings.compOffMode === 'auto' ? ' checked' : '') + '> 自動（「代」の希望日を優先し、残りは自動で入れる）</label>' +
      '<p class="hint">希望制では、代休の日がまだ決まっていない分を「チェック結果」に注意として表示します（期限つき）。発生した日数より多く「代」を入れた場合も注意が出ます。連続勤務の上限を超える期間は、その中に代休の希望日を入れると解消します。</p></section>';

    html += '<section class="card"><h2>休日・診療日</h2>' +
      '<p class="hint">土曜を診療日にする、第2・第4土曜だけ休みにする、年末年始などの施設の休日、祝日に診療する日は、「条件」タブの「休日・診療日」で設定します。</p>' +
      '<button type="button" class="btn" data-action="goto-rules">条件タブを開く</button></section>';

    // 祝日（自動計算）に、「休日・診療日」の条件で決めた施設の休日（年末年始など）を合わせて並べる
    const cal = calSettings();
    const items = new Map();
    for (const h of hol) items.set(h.date, { date: h.date, name: h.name, kind: 'national' });
    for (let dt = new Date(Date.UTC(ui.y, 0, 1)); dt.getUTCFullYear() === ui.y; dt.setUTCDate(dt.getUTCDate() + 1)) {
      const date = dt.toISOString().slice(0, 10);
      const c = S.classifyDay(date, cal);
      if (c.custom && !items.has(date)) items.set(date, { date, name: c.custom, kind: 'custom' });
      if (items.has(date) && !c.isHoliday) items.get(date).clinic = c.clinicDay || '診療日';
    }
    const list = [...items.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
    html += '<section class="card"><h2>' + ui.y + '年の祝日・施設の休日</h2>' +
      (hol.length ? '' : '<p class="warn-text">この年は祝日の自動計算の対象外です（対応: ' + H.MIN_YEAR + '〜' + H.MAX_YEAR + '年）。「条件」タブの「休日・診療日」で施設の休日として登録してください。</p>') +
      (list.length ? '<ul class="holiday-list">' + list.map((h) => '<li' + (h.kind === 'custom' ? ' class="custom"' : '') + '><span>' + mdLabel(h.date) + '（' + DOW[new Date(h.date + 'T00:00:00Z').getUTCDay()] + '）</span> ' + esc(h.name) +
        (h.kind === 'custom' ? ' <small class="tag-custom">施設</small>' : '') + (h.clinic ? ' <small class="tag-clinic">' + esc(h.clinic) + '（休日にしない）</small>' : '') + '</li>').join('') + '</ul>' : '') +
      '<p class="hint"><small class="tag-custom">施設</small> は「条件」タブの「休日・診療日」で決めた施設の休日（年末年始など）です。毎週の休み（土日など）はここには載せていません。' +
      '祝日は「国民の祝日に関する法律」に沿って計算しています。春分の日・秋分の日は近似式による計算のため、国立天文台が毎年2月に公表する翌年の暦要項（内閣府の祝日一覧）と照合してください。法改正による変更は自動では反映されません。</p></section>';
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
      '<button type="button" class="btn" data-action="clear-month">' + ui.y + '年' + ui.m + '月の割当・代休・不可日などをすべて消す</button></section>' +
      '<section class="card"><h2>初期化</h2><p class="hint">職員・条件・設定・すべての月のデータを削除します。元に戻せません。</p>' +
      '<button type="button" class="btn danger" data-action="reset-all">すべて初期化</button></section>' +
      '<section class="card"><h2>個人情報について</h2><p class="hint">このアプリに入力するのは職員の氏名と勤務希望のみを想定しています。患者情報は入力しないでください。院内PCで使う場合は、所属施設の情報セキュリティ規程に従ってください。</p></section>';
  }

  // ---------------- ログイン・職員の端末 ----------------
  // サーバーがないため、ログインは「誤操作の防止」のためのもの（なりすましを完全には防げない）。
  // 管理者の端末: 管理者はパスワード、職員はログインID＋4桁のPINでログイン。職員は自分の希望の入力と、勤務表の閲覧だけできる。
  // 職員の端末: 管理者が作った「配布リンク」を開くと職員用の画面になり、希望を入れて「返送コード」を管理者に送る。
  const STAFF_TABS = ['requests', 'roster', 'personal'];
  const STAFF_ACTIONS = new Set(['req-mode', 'print-personal', 'export-personal-csv', 'my-req']);
  const MY_MARKS = ['ng', 'leave', 'leaveAM', 'leavePM', 'trip', 'wish', 'wishNight', 'off'];
  const MY_CYCLE = [''].concat(MY_MARKS);
  const FIELD_OF = { ng: 'unavailable', leave: 'leave', leaveAM: 'leaveAM', leavePM: 'leavePM', trip: 'trip', wish: 'wishes', wishNight: 'wishNight' };

  function readSession() { try { return JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { return null; } }
  let session = readSession();
  function setSession(x) {
    session = x;
    try { if (x) sessionStorage.setItem(SESSION_KEY, JSON.stringify(x)); else sessionStorage.removeItem(SESSION_KEY); } catch (e) { /* 保存できなくても、この画面の間は有効 */ }
  }
  function loginOn() { return !!(state.auth && state.auth.enabled && state.auth.adminHash); }
  function isStaffRole() { return loginOn() && !!session && session.role === 'staff' && !!staffById(session.staffId); }
  function isAdmin() { return !loginOn() || (!!session && session.role === 'admin'); }

  function loadMember() { try { return JSON.parse(localStorage.getItem(MEMBER_KEY) || 'null'); } catch (e) { return null; } }
  let member = loadMember();
  function saveMember() { try { if (member) localStorage.setItem(MEMBER_KEY, JSON.stringify(member)); else localStorage.removeItem(MEMBER_KEY); } catch (e) { storageOk = false; } }
  /** 管理者のデータがない端末で、配布リンクを受け取っていれば職員用の画面にする */
  function memberMode() { return !!(member && member.pkg) && state.staff.length === 0; }
  function memberMe() { return memberMode() && session && session.role === 'member' ? member.pkg.staff.find((x) => x.id === session.staffId) || null : null; }

  // 連続して間違えたら少し待たせる
  function loginLocked() {
    if (ui.lockUntil && Date.now() < ui.lockUntil) { toast('続けて間違えたため、' + Math.ceil((ui.lockUntil - Date.now()) / 1000) + '秒待ってからやり直してください'); return true; }
    return false;
  }
  function loginFailed(msg) {
    ui.fails = (ui.fails || 0) + 1;
    if (ui.fails >= 5) { ui.lockUntil = Date.now() + 30000; ui.fails = 0; }
    toast(msg || 'ログインIDかPIN（パスワード）が違います');
    if (msg && memberMode()) { ui.loginMsg = msg; render(); }
  }
  function pkgTime(pkg) {
    const t = new Date((pkg && pkg.at) || 0);
    return (t.getMonth() + 1) + '/' + t.getDate() + ' ' + t.getHours() + ':' + String(t.getMinutes()).padStart(2, '0');
  }

  function renderSessionBar() {
    const el = document.getElementById('session-bar');
    if (!el) return;
    let html = '';
    const me = memberMe();
    if (me) html = '<span>' + esc(me.name) + ' さん <small>（職員用）</small></span>';
    else if (isStaffRole()) html = '<span>' + esc(staffName(session.staffId)) + ' さん <small>（職員）</small></span>';
    else if (loginOn() && isAdmin()) html = '<span>管理者</span>';
    if (html) html += ' <button type="button" class="btn small ghost" data-action="logout">ログアウト</button>';
    el.innerHTML = html;
  }

  function loginForm(title, note) {
    return '<section class="card login-card"><h2>' + title + '</h2>' + (note || '') +
      '<form data-form="staff-login" autocomplete="off"><label>ログインID<input type="text" name="lid" required autocapitalize="characters" placeholder="例: YT"></label>' +
      '<label>PIN（4桁）<input type="password" name="pin" required inputmode="numeric" autocomplete="off" maxlength="8"></label>' +
      '<button type="submit" class="btn primary">ログイン</button></form>';
  }
  function renderLogin() {
    return loginForm('ログイン', '<p class="hint">職員の方は、管理者から受け取ったログインIDとPINを入れてください。ログインすると、自分の希望の入力と、勤務表の閲覧ができます。</p>') +
      '<details class="admin-login"><summary>管理者としてログイン</summary><form data-form="admin-login" autocomplete="off">' +
      '<label>管理者パスワード<input type="password" name="pw" required></label> <button type="submit" class="btn">ログイン</button></form></details></section>';
  }

  /** 日付の一覧 → カレンダー（日〜土）。getMark(date) が印を返す */
  /** 職員が自分の希望を入れるときの「入力する印」のボタン列 */
  function myPalette() {
    const mode = ui.reqMode && (MY_MARKS.includes(ui.reqMode) || ui.reqMode === 'clear') ? ui.reqMode : 'cycle';
    const palBtn = (k, label) => '<button type="button" class="btn small pal' + (mode === k ? ' active' : '') + '" data-action="req-mode" data-mode="' + k + '" aria-pressed="' + (mode === k) + '">' + label + '</button>';
    return '<section class="toolbar req-palette"><span class="pal-label">入力する印:</span>' + palBtn('cycle', '順に切り替え') +
      MY_MARKS.map((k) => palBtn(k, '<b class="mark-' + k + '">' + MARKS[k].label + '</b> ' + MARKS[k].name)).join('') + palBtn('clear', '消す') + '</section>';
  }
  function wishCalendar(days, getMark, editable, alerts, getDuty) {
    const mode = ui.reqMode && (MY_MARKS.includes(ui.reqMode) || ui.reqMode === 'clear') ? ui.reqMode : 'cycle';
    let html = '';
    if (editable) {
      html += myPalette() +
        '<p class="hint">' + MY_MARKS.map((k) => '<b class="mark-' + k + '">' + MARKS[k].label + '</b> ' + MARKS[k].name + '＝' + MARKS[k].desc).join('／') + '。' +
        (mode === 'cycle' ? '日付を押すたびに ' + MY_CYCLE.slice(1).map((k) => MARKS[k].label).join(' → ') + ' → 空欄 と切り替わります。' : '') + '</p>';
    }
    const cnt = { ng: 0, leave: 0, leaveAM: 0, leavePM: 0, trip: 0, wish: 0, wishNight: 0, off: 0 };
    html += '<div class="wish-cal" role="grid"><div class="wc-head">' + ['日', '月', '火', '水', '木', '金', '土'].map((w, i) => '<span class="' + (i === 0 ? 'is-sun' : i === 6 ? 'is-sat' : '') + '">' + w + '</span>').join('') + '</div><div class="wc-body">';
    html += '<span class="wc-blank"></span>'.repeat(days[0] ? days[0].dow : 0);
    for (const d of days) {
      const v = getMark(d.date);
      if (v) cnt[v === 'autoOff' ? 'off' : v]++;
      const label = v === 'autoOff' || v === 'off' ? '代' : v ? MARKS[v].label : '';
      const cls = (d.hol || d.dow === 0 ? 'is-sun' : d.dow === 6 ? 'is-sat' : '') + ' ' + v;
      const al = alerts && alerts.get(d.date);
      html += '<button type="button" class="wc-day ' + cls + (al ? ' alert' : '') + '"' + (editable ? ' data-action="my-req" data-date="' + d.date + '"' : ' disabled') + (al ? ' title="' + esc('⚠ ' + al.join('／')) + '"' : '') +
        ' aria-label="' + esc(Number(d.date.slice(5, 7)) + '月' + Number(d.date.slice(8)) + '日 ' + (v ? (v === 'autoOff' || v === 'off' ? '代休' : MARKS[v].name) : '') + (al ? ' 注意: ' + al.join('／') : '')) + '">' +
        '<span class="wc-num">' + Number(d.date.slice(8)) + '</span>' + (d.name ? '<span class="wc-hol">' + esc(d.name) + '</span>' : '') + (getDuty ? '<span class="wc-duty">' + dutyBadges(getDuty(d.date)) + '</span>' : '') + '<span class="wc-mark mark-' + v + '">' + label + '</span></button>';
    }
    html += '</div></div><p class="wc-count">' + MY_MARKS.map((k) => MARKS[k].label + ' ' + cnt[k]).join('　') + '</p>';
    return html;
  }
  function nextMyMark(cur) {
    const mode = ui.reqMode && (MY_MARKS.includes(ui.reqMode) || ui.reqMode === 'clear') ? ui.reqMode : 'cycle';
    if (mode === 'cycle') return MY_CYCLE[(MY_CYCLE.indexOf(cur) + 1) % MY_CYCLE.length];
    if (mode === 'clear') return '';
    return cur === mode ? '' : mode;
  }
  function calDays(y, m) {
    return S.buildDays(y, m, calSettings()).map((d) => ({ date: d.date, dow: d.dow, hol: d.isHoliday ? 1 : 0, name: d.national || d.custom || '' }));
  }

  /** 希望制のとき、代休の日がまだ決まっていない分の一覧（チェック結果から） */
  function pendingCompOffs() {
    if (state.settings.compOffMode === 'auto' || !hasCompOffRule()) return {};
    const out = {};
    for (const i of S.validate(buildInput()).issues) {
      if (i.staffId && /代休の日が、まだ決まっていません/.test(i.message)) (out[i.staffId] = out[i.staffId] || []).push(i.message.replace(/^.*?さん /, '').replace('の代休の日が、まだ決まっていません', '').replace(/。職員が.*）$/, '）'));
    }
    return out;
  }
  function compOffBalanceText(sid, list) {
    if (state.settings && state.settings.compOffMode === 'auto') return '';
    const l = list || pendingCompOffs()[sid] || [];
    return l.length ? '<br><b class="bad-text">代休の日が未定の分: ' + l.length + '日</b>（' + l.map(esc).join('／') + '）<br>→ 「入力する印」で <b class="mark-off">代</b> を選び、下のカレンダーか「みんなの希望」の自分の行で、取りたい日を押してください。' : '<br>この月の時点で、日が決まっていない代休はありません。';
  }

  // --- 管理者の端末に職員がログインしたとき ---
  /**
   * 職員が自分の希望を入れたときに知らせること: {日付: [文]}
   *  ・自分の代休の日に、必須の条件（日勤の必要人数・KPなど）の違反がある
   *  ・自分が数えられる「日勤の必要人数」（部署・KPなど）が足りない日
   */
  function staffAlerts(id) {
    const me = staffById(id);
    const out = new Map();
    if (!me) return out;
    const add = (date, msg) => { if (!date || !date.startsWith(ym())) return; if (!out.has(date)) out.set(date, []); if (!out.get(date).includes(msg)) out.get(date).push(msg); };
    for (const i of S.validate(buildInput()).issues) {
      if (i.level !== 'error') continue;
      if (i.staffId === id && i.compOffDate) { add(i.compOffDate, 'あなたの' + i.message); continue; }
      const r = i.ruleId && ruleById(i.ruleId);
      if (r && r.type === 'dayStaffMin' && i.date && R.matchStaff(R.fillParams(R.get('dayStaffMin'), r.params).staff, me)) add(i.date, i.message);
    }
    return out;
  }
  function staffAlertBox(alerts) {
    if (!alerts.size) return '';
    return '<div class="staff-alert"><b>⚠ 日勤の人数が足りなくなる日があります（' + alerts.size + '日）</b>' +
      '<ul>' + [...alerts.entries()].sort().map(([d, msgs]) => '<li>' + msgs.map(esc).join('／') + '</li>').join('') + '</ul>' +
      '<small>代休・年休などの日を見直すか、管理者に相談してください。カレンダーの赤い枠の日です。</small></div>';
  }

  function renderMyRequests() {
    const md = monthData();
    const id = session.staffId;
    const alerts = staffAlerts(id);
    const duty = staffCanSee(ym()) ? dutyOverlay(md) : new Map(); // 職員に公開している月だけ、割り当てた勤務を重ねる
    return '<section class="card wide"><h2>' + esc(staffName(id)) + ' さんの希望（' + ui.y + '年' + ui.m + '月）</h2>' +
      '<p class="hint">月は画面上の ‹ › で切り替えます。入れた印はすぐに保存され、管理者が勤務表を作るときに使われます。<b>代休は「代」で、取りたい日を自分で選びます</b>（休日勤務などで発生した日数まで）。' + compOffBalanceText(session.staffId) + '</p>' +
      staffAlertBox(alerts) +
      (duty.size ? '<p class="hint">当直表で割り当てた勤務を、日付の横に小さく出しています（' + DUTY_LEGEND + '）。</p>' : '') +
      wishCalendar(calDays(ui.y, ui.m), (date) => markOf(md, id, date), true, alerts, (date) => duty.get(id + '|' + date)) + '</section>' +
      '<section class="card wide"><h2>みんなの希望（' + ui.y + '年' + ui.m + '月）</h2>' +
      '<p class="hint">勤務の調整・交渉のための一覧です。<b>あなたの行（色付き）は、上のカレンダーと同じように押して印を入れられます</b>（上の「入力する印」で選んだ印が入ります）。ほかの人の行は閲覧のみです。</p>' +
      allWishesTable(calDays(ui.y, ui.m), state.staff.filter((p) => p.active).map((p) => ({ id: p.id, name: p.name, d: p.dept || '' })), (sid, date) => markOf(md, sid, date), id, state.departments, true, duty) + '</section>';
  }
  /** みんなの希望（閲覧のみ）。people: [{id, name}]、getMark(id, date) */
  function allWishesTable(days, people, getMark, myId, depts, editable, duty) {
    const avail = days.map(() => 0);
    let html = '<div class="table-wrap"><table class="wish-all"><thead><tr><th class="sticky">職員</th>' +
      days.map((d) => '<th class="' + (d.hol || d.dow === 0 ? 'is-sun' : d.dow === 6 ? 'is-sat' : '') + '" title="' + esc(d.name || '') + '">' + Number(d.date.slice(8)) + '<br><small>' + DOW[d.dow] + '</small></th>').join('') +
      MARK_KEYS.map((k) => '<th>' + MARKS[k].label + '</th>').join('') + '</tr></thead><tbody>';
    for (const g of groupByDept(people, (p) => p.id, (p) => p.d, depts || [])) {
    if (g.label) html += '<tr class="group-head"><th class="sticky">' + esc(g.label) + ' <small>' + g.items.length + '名</small></th><td colspan="' + (days.length + MY_MARKS.length) + '"></td></tr>';
    for (const p of g.items) {
      const cnt = { ng: 0, leave: 0, leaveAM: 0, leavePM: 0, trip: 0, wish: 0, wishNight: 0, off: 0 };
      html += '<tr' + (p.id === myId ? ' class="mine"' : '') + '><th class="sticky">' + esc(p.name) + '</th>' + days.map((d, i) => {
        const v = getMark(p.id, d.date);
        if (v === 'autoOff') cnt.off++; else if (cnt[v] !== undefined) cnt[v]++;
        if (v === 'wish' || v === 'wishNight') avail[i]++;
        const label = v === 'autoOff' || v === 'off' ? '代' : v ? MARKS[v].label : '';
        const cls = (d.hol || d.dow === 0 ? 'is-sun' : d.dow === 6 ? 'is-sat' : '') + ' ' + v;
        // 自分の行は、上のカレンダーと同じように押して印を入れられる（上の「入力する印」を使う）
        if (editable && p.id === myId) return '<td class="' + cls + ' editable"><button type="button" class="wa-btn" data-action="my-req" data-date="' + d.date + '" aria-label="' + esc(Number(d.date.slice(5, 7)) + '月' + Number(d.date.slice(8)) + '日 ' + (v ? (label === '代' ? '代休' : MARKS[v].name) : '')) + '"><span class="mark-' + v + '">' + label + '</span></button>' + (duty ? dutyBadges(duty.get(p.id + '|' + d.date)) : '') + '</td>';
        return '<td class="' + cls + '"><span class="mark-' + v + '">' + label + '</span>' + (duty ? dutyBadges(duty.get(p.id + '|' + d.date)) : '') + '</td>';
      }).join('') + MY_MARKS.map((k) => '<td class="num">' + cnt[k] + '</td>').join('') + '</tr>';
    }
    }
    html += '</tbody><tfoot><tr><th class="sticky">○・夜の人数</th>' + avail.map((n) => '<td class="num">' + (n || '') + '</td>').join('') + '<td colspan="' + MY_MARKS.length + '"></td></tr></tfoot></table></div>';
    return html + '<p class="hint">' + MY_MARKS.map((k) => MARKS[k].label + '＝' + MARKS[k].name).join('　') + '　代＝代休</p>';
  }
  function renderRosterView(head, rows, days, myName) {
    // 土曜は青、日曜・祝日・施設の休日は赤の帯。週の始まり（月曜）に区切り線。今日の行は枠で示す
    const today = (() => { const t = new Date(); return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0'); })();
    const akeCol = head.indexOf('夜勤明け'), offCol = head.indexOf('代休');
    let html = '<div class="rv-legend"><span class="lg-sat">土曜</span><span class="lg-hol">日曜・祝日・休日</span>' + (myName ? '<span class="lg-mine">' + esc(myName) + ' さんの勤務</span>' : '') + '</div>' +
      '<div class="table-wrap"><table class="roster-view"><thead><tr>' + head.map((h, i) => '<th' + (i === akeCol || i === offCol ? ' class="sub"' : '') + '>' + esc(i === 0 ? '日' : i === 1 ? '曜' : h) + '</th>').join('') + '</tr></thead><tbody>';
    rows.forEach((cells, r) => {
      const d = days[r] || {};
      const date = String(cells[0]);
      const cls = [d.dow === 0 || (d.hol && d.name) ? 'is-hol' : d.dow === 6 ? 'is-sat' : d.hol ? 'is-hol' : 'is-weekday']; // 祝日・年末年始などの名前のある休日は、土曜でも赤
      if (r > 0 && d.dow === 1) cls.push('week-start');
      if (date === today) cls.push('today');
      html += '<tr class="' + cls.join(' ') + '">' + cells.map((c, i) => {
        const v = i === 0 ? String(Number(date.slice(8))) : i === 2 && c === '平日' ? '' : String(c);
        const mine = i > 2 && myName && v.split('・').includes(myName);
        const cc = [];
        if (i === 0) cc.push('rv-date');
        if (i === 1) cc.push('rv-dow');
        if (i === 2) cc.push('rv-kind');
        if (i > 2 && v === '-') cc.push('dash');
        if (i === akeCol || i === offCol) cc.push('sub');
        if (mine) cc.push('mine');
        const body = i === 2 && v ? '<span class="kind-chip">' + esc(v) + '</span>' : i > 2 && v === '-' ? '—' : esc(v);
        return '<td' + (cc.length ? ' class="' + cc.join(' ') + '"' : '') + '>' + body + '</td>';
      }).join('') + '</tr>';
    });
    return html + '</tbody></table></div>';
  }
  function renderRosterReadOnly() {
    const md = monthData();
    if (!Object.keys(md.assignments).length) return '<section class="card"><p>' + ui.y + '年' + ui.m + '月の勤務表はまだできていません。</p></section>';
    const { head, rows } = rosterRows();
    return '<p class="hint">' + esc(staffName(session.staffId)) + ' さんの勤務に色を付けています（閲覧のみ）。</p>' +
      renderRosterView(head, rows.map((r) => r.cells), calDays(ui.y, ui.m), staffName(session.staffId));
  }

  // --- 職員の端末（配布リンクで受け取ったデータ） ---
  function memberDraft(me, ym) {
    member.drafts = member.drafts || {};
    const mine = member.drafts[me.id] = member.drafts[me.id] || {};
    if (!mine[ym]) {
      const src = ((member.pkg.months[ym] || {}).marks || {})[me.id] || {};
      mine[ym] = { ng: (src.ng || []).slice(), leave: (src.leave || []).slice(), leaveAM: (src.leaveAM || []).slice(), leavePM: (src.leavePM || []).slice(), trip: (src.trip || []).slice(), wish: [...new Set((src.wish || []).concat(src.wishDay || []))].sort((a, b) => a - b), wishNight: (src.wishNight || []).slice(), off: (src.off || []).slice(), changed: false };
    }
    return mine[ym];
  }
  function draftMark(dr, mo, date) {
    const n = Number(date.slice(8));
    for (const k of MY_MARKS) if ((dr[k] || []).includes(n)) return k;
    if ((((mo.marks || {})[session.staffId] || {}).autoOff || []).includes(n)) return 'autoOff';
    return '';
  }
  function renderMember() {
    const pkg = member.pkg;
    const me = memberMe();
    const issued = new Date(pkg.at || 0);
    const info = '<p class="hint">' + issued.getFullYear() + '/' + pkgTime(pkg) + ' に管理者が作ったリンクのデータです。' + (pkg.msg ? '<br><b>管理者から:</b> ' + esc(pkg.msg) : '') + '</p>';
    if (!me) {
      return loginForm('職員用ログイン', info + '<p class="hint">管理者から受け取ったログインIDとPINを入れてください。</p>' + (ui.loginMsg ? '<p class="bad-text">' + esc(ui.loginMsg) + '</p>' : '')) +
        '<details class="admin-login"><summary>ログインできないとき（新しいリンクを読み込む）</summary>' +
        '<p class="hint">リンクを開いても上の日時が変わらないときは、新しいリンク全体をここに貼り付けて「読み込む」を押してください。</p>' +
        '<textarea id="join-paste" class="code-box" rows="3" placeholder="https://…#join=z…"></textarea>' +
        '<div class="btn-row"><button type="button" class="btn small primary" data-action="join-paste">読み込む</button></div></details></section>';
    }
    const yms = Object.keys(pkg.months || {}).sort();
    if (!ui.mym || !pkg.months[ui.mym]) ui.mym = yms[yms.length - 1];
    const ym = ui.mym, mo = pkg.months[ym];
    const [y, m] = ym.split('-').map(Number);
    const tab = ui.mtab || 'wish';
    let html = '<section class="toolbar member-bar">' +
      (yms.length > 1 ? '<select id="member-month" aria-label="対象月">' + yms.map((k) => '<option value="' + k + '"' + (k === ym ? ' selected' : '') + '>' + Number(k.slice(0, 4)) + '年' + Number(k.slice(5)) + '月</option>').join('') + '</select>' : '<b>' + y + '年' + m + '月</b>') +
      '<button type="button" class="btn small' + (tab === 'wish' ? ' active' : '') + '" data-action="member-tab" data-tab2="wish">希望の入力</button>' +
      '<button type="button" class="btn small' + (tab === 'all' ? ' active' : '') + '" data-action="member-tab" data-tab2="all">みんなの希望</button>' +
      '<button type="button" class="btn small' + (tab === 'roster' ? ' active' : '') + '" data-action="member-tab" data-tab2="roster">勤務表</button></section>' + info;
    if (tab === 'all') {
      const dr = memberDraft(me, ym);
      const people = pkg.people || pkg.staff.map((x) => ({ id: x.id, name: x.name }));
      const dn = (date) => Number(date.slice(8));
      const getMark = (sid, date) => {
        if (sid === me.id) return draftMark(dr, mo, date);
        const mk = (mo.marks || {})[sid] || {};
        for (const k of MY_MARKS) if ((mk[k] || []).includes(dn(date))) return k;
        if ((mk.wishDay || []).includes(dn(date))) return 'wish'; // 旧形式
        return (mk.autoOff || []).includes(dn(date)) ? 'autoOff' : '';
      };
      html += '<section class="card wide"><h2>みんなの希望（' + y + '年' + m + '月）</h2>' +
        '<p class="hint">勤務の調整・交渉のための一覧です。ほかの人の分は、リンクを受け取った時点の内容です（新しいリンクを受け取ると更新されます・閲覧のみ）。<b>あなたの行（色付き）は、下の「入力する印」で選んだ印を押して入れられます</b>（「希望の入力」のカレンダーと同じ内容です）。</p>' + myPalette() +
        allWishesTable(mo.days, people, getMark, me.id, pkg.depts, true, dutyOverlayFromRoster(mo.roster, people)) + '</section>';
      return html + memberFooter();
    }
    if (tab === 'roster') {
      html += mo.roster ? '<section class="card wide"><h2>' + y + '年' + m + '月の勤務表</h2><p class="hint">あなたの勤務に色を付けています。配布された時点の内容です（その後の変更は、新しいリンクを受け取ると反映されます）。</p>' + renderRosterView(mo.roster.head, mo.roster.rows, mo.days, me.name) + '</section>'
        : '<section class="card"><p>この月の勤務表は、まだ配布されていません。</p></section>';
      return html + memberFooter();
    }
    const dr = memberDraft(me, ym);
    html += '<section class="card wide"><h2>' + esc(me.name) + ' さんの希望（' + y + '年' + m + '月）</h2>' +
      (mo.compOffMode === 'wish' ? '<p class="hint"><b>代休は「代」で、取りたい日を自分で選びます</b>（休日勤務などで発生した日数まで）。' +
        ((mo.pending || {})[me.id] && mo.pending[me.id].length ? '<br><b class="bad-text">リンクを受け取った時点で、代休の日が未定の分: ' + mo.pending[me.id].length + '日</b>（' + mo.pending[me.id].map(esc).join('／') + '）' : '') + '</p>' : '') +
      (mo.roster ? '<p class="hint">配布された勤務表で割り当てられた勤務を、日付の横に小さく出しています（' + DUTY_LEGEND + '）。</p>' : '') +
      wishCalendar(mo.days, (date) => draftMark(dr, mo, date), true, null, (() => { const ov = dutyOverlayFromRoster(mo.roster, pkg.people || pkg.staff); return (date) => ov.get(me.id + '|' + date); })()) + '</section>' +
      '<section class="card wide send-card"><h2>管理者に送る</h2>' +
      (dr.changed || !dr.code ? '<p class="hint">入力が終わったら「送るコードを作る」を押し、出てきたコードをコピーして、院内メールやチャットなどで管理者に送ってください。送ったあとに直したときは、もう一度作って送ってください（新しいものが使われます）。</p>' +
        '<button type="button" class="btn primary" data-action="member-reply">送るコードを作る</button>'
        : '<p class="hint">このコードを管理者に送ってください。</p>' +
        '<textarea class="code-box" readonly rows="3" id="reply-code">' + esc(dr.code) + '</textarea>' +
        '<div class="btn-row"><button type="button" class="btn primary" data-action="copy-code" data-target="reply-code">コピー</button>' +
        (navigator.share ? '<button type="button" class="btn" data-action="share-code" data-target="reply-code">共有…</button>' : '') + '</div>') +
      '</section>';
    return html + memberFooter();
  }
  function memberFooter() {
    return '<section class="card"><h2>この端末のデータ</h2><p class="hint">希望と勤務表は、この端末のブラウザの中だけに保存されています（サーバーには送りません）。新しいリンクを受け取ったら、同じように開くと更新されます。</p>' +
      '<button type="button" class="btn small danger" data-action="member-clear">この端末の職員用データを消す</button></section>';
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch (e) {
      const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
      ta.remove(); return ok;
    }
  }

  // --- 管理者: ログイン・配布タブ ---
  function dupLoginIds() {
    const seen = new Map(), dup = new Set();
    for (const p of state.staff) { const k = A.normId(p.loginId); if (!k) continue; if (seen.has(k)) dup.add(k); seen.set(k, p.id); }
    return dup;
  }
  function renderAccess() {
    const au = state.auth;
    const dup = dupLoginIds();
    const ready = state.staff.filter((p) => p.active && p.loginId && p.pinHash);
    let html = '<section class="card"><h2>ログイン機能</h2>' +
      '<p class="hint">オンにすると、この端末を開いたときにログイン画面が出ます。<b>管理者</b>（パスワード）はすべての機能を、<b>職員</b>（ログインID＋4桁のPIN）は自分の希望の入力と勤務表の閲覧だけを使えます。</p>' +
      '<p class="hint warn-text">サーバーを使わない仕組みのため、これは<b>誤操作を防ぐためのもの</b>です。データとプログラムはブラウザの中にあり、詳しい人が意図して回避することは防げません。パスワードを忘れると管理者の画面に入れなくなるため、「データ管理」からJSONファイルに保存しておいてください。</p>' +
      '<div class="inline-add"><input type="password" id="admin-pw1" placeholder="管理者パスワード（4文字以上）" autocomplete="new-password"> <input type="password" id="admin-pw2" placeholder="もう一度" autocomplete="new-password"> ' +
      '<button type="button" class="btn small" data-action="set-admin-pw">' + (au.adminHash ? 'パスワードを変更' : 'パスワードを設定') + '</button></div>' +
      '<p><label class="check-inline"><input type="checkbox" data-access="enabled"' + (au.enabled ? ' checked' : '') + (au.adminHash ? '' : ' disabled') + '> ログイン機能を使う</label>' +
      (au.adminHash ? '' : ' <small class="hint">先に管理者パスワードを設定してください</small>') + '</p></section>';

    html += '<section class="card wide"><h2>職員のログインID・PIN</h2>' +
      '<p class="hint">ログインIDはイニシャルなど覚えやすいもの（例: YT）にしてください（大文字・小文字、全角・半角は区別しません）。PINは4桁の数字で、この画面では保存後に見られません（ハッシュにして保存）。忘れたときは「PINを発行し直す」で新しくします。</p>' +
      '<div class="btn-row"><button type="button" class="btn small" data-action="auto-login-ids">未設定の人にログインIDを仮に振る（S01…）</button>' +
      '<button type="button" class="btn small primary" data-action="issue-pins">PINが未設定の人に発行する</button></div>';
    if (ui.issued && ui.issued.length) {
      html += '<div class="issued-box"><b>発行したPIN（この画面を離れると、もう表示されません）</b><table class="depts"><thead><tr><th>名前</th><th>ログインID</th><th>PIN</th></tr></thead><tbody>' +
        ui.issued.map((x) => '<tr><td>' + esc(x.name) + '</td><td>' + esc(x.lid) + '</td><td class="pin">' + esc(x.pin) + '</td></tr>').join('') + '</tbody></table>' +
        '<div class="btn-row"><button type="button" class="btn small" data-action="print-pins">印刷（切り分けて本人に渡す）</button><button type="button" class="btn small ghost" data-action="hide-pins">閉じる</button></div></div>';
    }
    html += '<div class="table-wrap"><table class="depts"><thead><tr><th>名前</th><th>ログインID</th><th>PIN</th><th></th></tr></thead><tbody>' +
      state.staff.map((p) => '<tr' + (p.active ? '' : ' class="inactive"') + '><td>' + esc(p.name) + '</td>' +
        '<td><input type="text" class="id-input' + (dup.has(A.normId(p.loginId)) ? ' bad' : '') + '" value="' + esc(p.loginId || '') + '" data-field="loginId" data-staff="' + esc(p.id) + '" aria-label="ログインID" placeholder="未設定">' + (dup.has(A.normId(p.loginId)) ? ' <small class="bad-text">重複</small>' : '') + '</td>' +
        '<td>' + (p.pinHash ? '設定済み' : '<span class="bad-text">未設定</span>') + '</td>' +
        '<td class="nowrap"><button type="button" class="btn small" data-action="reissue-pin" data-staff="' + esc(p.id) + '">' + (p.pinHash ? 'PINを発行し直す' : 'PINを発行') + '</button>' +
        (p.pinHash ? ' <button type="button" class="btn small ghost" data-action="clear-pin" data-staff="' + esc(p.id) + '">PINを消す</button>' : '') + '</td></tr>').join('') +
      '</tbody></table></div></section>';

    html += '<section class="card wide"><h2>職員への配布リンク（' + ui.y + '年' + ui.m + '月）</h2>' +
      '<p class="hint">職員が<b>自分のスマホやPC</b>で希望を入れるためのリンクです。リンクを開いた端末は職員用の画面になり、ログインID＋PINでログインして希望を入れ、「返送コード」を管理者に送ります。サーバーを使わないため、データはリンクの中に入っています（ログインID・名前・PINのハッシュ・全員の入力済みの希望・勤務表。職員の画面の「みんなの希望」で、全員の希望を閲覧できます）。<b>職場の中だけで共有</b>してください。</p>' +
      '<p class="hint">対象: ログインIDとPINのある在籍職員 ' + ready.length + '名' + (state.staff.filter((p) => p.active).length > ready.length ? '（未設定の人はログインできません）' : '') + '。月は画面上の ‹ › で切り替えます。</p>' +
      '<label class="check-inline"><input type="checkbox" id="pkg-roster"' + (ui.pkgRoster !== false ? ' checked' : '') + '> この月の勤務表も見られるようにする（作成済みで、職員に公開している月のとき）</label>' +
      (staffCanSee(ym()) ? '' : ' <small class="bad-text">この月はまだ職員に公開していないため、勤務表は載りません（「当直表」タブで公開できます）</small>') + '<br>' +
      '<input type="text" id="pkg-msg" class="wide-input" placeholder="職員へのメッセージ（例: 1月分の希望は12/20までに送ってください）" value="' + esc(ui.pkgMsg || '') + '"> ' +
      '<button type="button" class="btn primary small" data-action="make-link"' + (ready.length ? '' : ' disabled') + '>リンクを作る</button>';
    if (ui.link) {
      html += '<textarea class="code-box" readonly rows="3" id="join-link">' + esc(ui.link) + '</textarea>' +
        '<div class="btn-row"><button type="button" class="btn small primary" data-action="copy-code" data-target="join-link">コピー</button><small class="hint">' + ui.link.length + '文字</small></div>';
    }
    html += '</section>';

    html += '<section class="card wide"><h2>職員から届いた希望の取り込み</h2>' +
      '<p class="hint">職員から届いた返送コード（DRW1. で始まる文字列）を貼り付けてください。メールの本文ごと、複数人分をまとめて貼っても読み取れます。その職員のその月の × 年 ○ 夜 日 を、届いた内容で置き換えます（手で入れた代休は、同じ日に印があれば外れます）。</p>' +
      '<textarea id="reply-input" class="code-box" rows="4" placeholder="DRW1.z…"></textarea>' +
      '<div class="btn-row"><button type="button" class="btn primary small" data-action="import-replies">取り込む</button></div>' +
      (ui.importLog ? '<div class="import-log">' + ui.importLog + '</div>' : '') + '</section>';
    return html;
  }

  function buildPackage() {
    const key = ym();
    const days = calDays(ui.y, ui.m);
    const md = peekMonth(key) || {};
    const people = state.staff.filter((p) => p.active && p.loginId && p.pinHash);
    const everyone = state.staff.filter((p) => p.active); // みんなの希望には、ログインできない人の分も載せる
    const dn = (list) => (list || []).map((d) => Number(String(d).slice(8))).filter((n) => n >= 1);
    const marks = {};
    for (const p of everyone) {
      const o = { ng: dn((md.unavailable || {})[p.id]), leave: dn((md.leave || {})[p.id]), leaveAM: dn((md.leaveAM || {})[p.id]), leavePM: dn((md.leavePM || {})[p.id]), trip: dn((md.trip || {})[p.id]), wish: dn((md.wishes || {})[p.id]), wishNight: dn((md.wishNight || {})[p.id]), off: dn(((md.compOff || {})[p.id] || []).filter((c) => !c.auto).map((c) => c.date)), autoOff: dn(((md.compOff || {})[p.id] || []).filter((c) => c.auto).map((c) => c.date)) };
      for (const k of Object.keys(o)) if (!o[k].length) delete o[k];
      if (Object.keys(o).length) marks[p.id] = o;
    }
    let roster = null;
    if (ui.pkgRoster !== false && staffCanSee(key) && md.assignments && Object.keys(md.assignments).length) {
      const r = rosterRows();
      const sd = state.settings.shiftDefs, types = enabledTypes();
      const isNight = (i) => i >= 3 && i < 3 + types.length && !!sd[types[i - 3].id] && sd[types[i - 3].id].end <= sd[types[i - 3].id].start;
      roster = { head: r.head, rows: r.rows.map((x) => x.cells.map(String)), night: r.head.map((h, i) => isNight(i)) };
    }
    return {
      k: 'duty-roster-member', v: 1, at: Date.now(), msg: ui.pkgMsg || '',
      staff: people.map((p) => ({ id: p.id, name: p.name, lid: p.loginId, ph: p.pinHash })),
      people: everyone.map((p) => (p.dept && deptById(p.dept) ? { id: p.id, name: p.name, d: p.dept } : { id: p.id, name: p.name })),
      depts: (state.departments || []).filter((d) => everyone.some((p) => p.dept === d.id)).map((d) => ({ id: d.id, name: d.name })),
      months: { [key]: { days, marks, roster, pending: pendingCompOffs(), compOffMode: state.settings.compOffMode === 'auto' ? 'auto' : 'wish' } },
    };
  }

  async function importReplies(text) {
    const codes = A.findReplies(text);
    if (!codes.length) { toast('返送コード（DRW1.…）が見つかりません'); return; }
    const latest = new Map(), log = [];
    for (const code of codes) {
      let r;
      try { r = await A.readReply(code); } catch (e) { log.push('<li class="bad-text">読み取れないコードがありました（途中で切れている可能性があります）</li>'); continue; }
      const p = staffById(r.sid);
      if (!p) { log.push('<li class="bad-text">この端末の職員一覧にいない人のコードです（ID: ' + esc(r.lid) + '）</li>'); continue; }
      if (!A.verifyReply(r, p.pinHash)) { log.push('<li class="bad-text">' + esc(p.name) + ': 確認できませんでした（PINを発行し直す前のリンクから作られたコードの可能性があります。新しいリンクで送り直してもらってください）</li>'); continue; }
      const k = r.sid + '|' + r.ym;
      if (!latest.has(k) || latest.get(k).at < r.at) latest.set(k, r);
    }
    const apply = [];
    for (const r of latest.values()) {
      const md = state.months[r.ym];
      const prev = md && md.wishImportedAt && md.wishImportedAt[r.sid];
      const label = esc(staffName(r.sid)) + ' ' + Number(r.ym.slice(0, 4)) + '年' + Number(r.ym.slice(5)) + '月';
      if (prev && prev > r.at) { log.push('<li>' + label + ': すでに取り込んだものより古いため、使いませんでした</li>'); continue; }
      apply.push(r);
      log.push('<li>' + label + ': ' + MY_MARKS.map((f) => MARKS[f].label + (r.marks[f] || []).length).join(' ') + '</li>');
    }
    if (apply.length && !confirm(apply.length + '件の希望を取り込みます。その職員のその月の × 年 前 後 張 ○ 夜 代 は、届いた内容で置き換わります。よろしいですか？')) return;
    const keep = { y: ui.y, m: ui.m };
    for (const r of apply) {
      const [y, m] = r.ym.split('-').map(Number);
      ui.y = y; ui.m = m;
      const md = monthData(r.ym);
      const fields = MY_MARKS.filter((f) => FIELD_OF[f]);
      for (const f of fields) md[FIELD_OF[f]][r.sid] = [];
      // 代休希望（手で入れた代休）も届いた内容で置き換える（自動の代休は入れ直す）
      if (md.compOff[r.sid]) md.compOff[r.sid] = md.compOff[r.sid].filter((c) => c.auto && !c.date.startsWith(r.ym));
      for (const f of MY_MARKS.concat('wishDay')) for (const n of r.marks[f] || []) setMark(md, r.sid, r.ym + '-' + String(n).padStart(2, '0'), f); // wishDay は旧形式
      for (const f of fields) if (!md[FIELD_OF[f]][r.sid].length) delete md[FIELD_OF[f]][r.sid];
      if (md.compOff[r.sid] && !md.compOff[r.sid].length) delete md.compOff[r.sid];
      md.wishImportedAt = Object.assign({}, md.wishImportedAt, { [r.sid]: r.at });
      if (hasCompOffRule()) refreshCompOff();
    }
    ui.y = keep.y; ui.m = keep.m;
    save();
    ui.importLog = '<ul>' + log.join('') + '</ul>' + (apply.length ? '<p>' + apply.length + '件を取り込みました。「不可日・年休・希望」タブで確認できます。</p>' : '');
    render();
  }

  async function handleJoin(pasted) {
    let code;
    if (typeof pasted === 'string') {
      const t = pasted.trim();
      const i = t.indexOf(A.JOIN_KEY);
      code = decodeURIComponent((i >= 0 ? t.slice(i + A.JOIN_KEY.length) : t).replace(/\s+/g, ''));
      if (!code) return;
    } else {
      const h = location.hash || '';
      if (!h.startsWith('#' + A.JOIN_KEY)) return;
      code = decodeURIComponent(h.slice(1 + A.JOIN_KEY.length));
      history.replaceState(null, '', location.pathname + location.search);
    }
    ui.loginMsg = '';
    if (state.staff.length) {
      alert('この端末には管理者用のデータ（職員 ' + state.staff.length + '名）があるため、職員用のリンクは読み込みません。\n職員用のリンクは、職員それぞれの端末で開いてください（管理者が試すときは、ブラウザのシークレットウィンドウで開けます）。');
      return;
    }
    let pkg;
    try { pkg = await A.readJoinCode(code); } catch (e) { alert('リンクを読み込めませんでした（途中で切れている可能性があります）: ' + e.message); return; }
    const old = member && member.pkg;
    member = member || {};
    member.pkg = { k: pkg.k, v: pkg.v, at: pkg.at, msg: pkg.msg, staff: pkg.staff, people: pkg.people, depts: pkg.depts, months: Object.assign({}, old && old.months, pkg.months) };
    // 新しく届いた月の希望は、管理者側の内容から入れ直す（まだ送っていない入力は残す）
    for (const [sid, byYm] of Object.entries(member.drafts || {})) for (const k of Object.keys(pkg.months)) if (byYm[k] && !byYm[k].changed) delete byYm[k];
    saveMember();
    if (session && session.role === 'member' && !pkg.staff.some((x) => x.id === session.staffId)) setSession(null);
    ui.mym = Object.keys(pkg.months)[0];
    render();
    toast('管理者からのデータを受け取りました');
  }

  function handleAccessAction(b) {
    const act = b.dataset.action;
    switch (act) {
      case 'logout': setSession(null); ui.tab = 'roster'; ui.issued = null; render(); return true;
      case 'join-paste': { const el = document.getElementById('join-paste'); if (el && el.value.trim()) handleJoin(el.value); return true; }
      case 'my-req': {
        if (memberMode()) {
          const me = memberMe(); if (!me) return true;
          const mo = member.pkg.months[ui.mym];
          const dr = memberDraft(me, ui.mym);
          const date = b.dataset.date, n = Number(date.slice(8));
          const cur = draftMark(dr, mo, date);
          const nx = nextMyMark(cur === 'autoOff' ? '' : cur);
          for (const k of MY_MARKS) dr[k] = (dr[k] || []).filter((x) => x !== n);
          if (nx) dr[nx] = dr[nx].concat(n).sort((a, b2) => a - b2);
          dr.changed = true; dr.code = '';
          saveMember(); render();
          return true;
        }
        if (!isStaffRole()) return true;
        const md = monthData();
        const cur = markOf(md, session.staffId, b.dataset.date);
        setMark(md, session.staffId, b.dataset.date, nextMyMark(cur === 'autoOff' ? '' : cur));
        if (hasCompOffRule()) refreshCompOff();
        save(); render();
        { const al = staffAlerts(session.staffId).get(b.dataset.date); if (al) toast('⚠ ' + al[0]); }
        return true;
      }
      case 'member-tab': ui.mtab = b.dataset.tab2; render(); return true;
      case 'req-mode': ui.reqMode = b.dataset.mode; render(); return true;
      case 'member-reply': {
        const me = memberMe(); if (!me) return true;
        const dr = memberDraft(me, ui.mym);
        A.makeReply(me.id, me.lid, ui.mym, dr, me.ph).then((code) => { dr.code = code; dr.changed = false; saveMember(); render(); });
        return true;
      }
      case 'member-clear':
        if (!confirm('この端末に保存した職員用のデータ（受け取った勤務表と入力中の希望）を消します。よろしいですか？')) return true;
        member = null; saveMember(); setSession(null); render(); return true;
      case 'copy-code': {
        const el = document.getElementById(b.dataset.target);
        if (el) copyText(el.value).then((ok) => toast(ok ? 'コピーしました' : 'コピーできませんでした。文字を長押し（または全選択）してコピーしてください'));
        return true;
      }
      case 'share-code': {
        const el = document.getElementById(b.dataset.target);
        if (el && navigator.share) navigator.share({ text: el.value }).catch(() => {});
        return true;
      }
      default: return false;
    }
  }

  function handleAdminAccessAction(b) {
    switch (b.dataset.action) {
      case 'set-admin-pw': {
        const p1 = document.getElementById('admin-pw1').value, p2 = document.getElementById('admin-pw2').value;
        if (p1.length < 4) { toast('4文字以上にしてください'); return true; }
        if (p1 !== p2) { toast('2回の入力が一致しません'); return true; }
        state.auth.adminSalt = A.randomSalt();
        state.auth.adminHash = A.adminHash(state.auth.adminSalt, p1);
        save(); render(); toast('管理者パスワードを設定しました。「ログイン機能を使う」をオンにすると有効になります');
        return true;
      }
      case 'auto-login-ids': {
        const used = new Set(state.staff.map((p) => A.normId(p.loginId)).filter(Boolean));
        let n = 0, k = 1;
        for (const p of state.staff) {
          if (p.loginId) continue;
          let id; do { id = 'S' + String(k++).padStart(2, '0'); } while (used.has(id));
          used.add(id); p.loginId = id; n++;
        }
        save(); render(); toast(n ? n + '名にログインIDを振りました（イニシャルなどに書き換えられます）' : 'ログインIDが未設定の人はいません');
        return true;
      }
      case 'issue-pins': case 'reissue-pin': {
        const targets = b.dataset.action === 'reissue-pin' ? [staffById(b.dataset.staff)].filter(Boolean) : state.staff.filter((p) => p.active && !p.pinHash);
        if (!targets.length) { toast('PINが未設定の在籍職員はいません'); return true; }
        if (b.dataset.action === 'reissue-pin' && targets[0].pinHash && !confirm(targets[0].name + ' さんのPINを新しくします。前のPINと、前のリンクから作られた返送コードは使えなくなります。よろしいですか？')) return true;
        const out = [];
        for (const p of targets) {
          if (!p.loginId) { toast('ログインIDのない人がいます。先にログインIDを入れてください'); return true; }
          const pin = A.randomPin();
          p.pinHash = A.pinHash(p.id, pin);
          out.push({ name: p.name, lid: p.loginId, pin });
        }
        ui.issued = (ui.issued || []).filter((x) => !out.some((o) => o.lid === x.lid)).concat(out);
        save(); render();
        return true;
      }
      case 'clear-pin': {
        const p = staffById(b.dataset.staff);
        if (p && confirm(p.name + ' さんのPINを消します（ログインできなくなります）。よろしいですか？')) { p.pinHash = ''; save(); render(); }
        return true;
      }
      case 'hide-pins': ui.issued = null; render(); return true;
      case 'print-pins': {
        document.getElementById('print-area').innerHTML = '<h1>当直表アシスト ログイン情報</h1>' + (ui.issued || []).map((x) =>
          '<div class="pin-slip"><b>' + esc(x.name) + ' さん</b><br>ログインID: <b>' + esc(x.lid) + '</b>　PIN: <b>' + esc(x.pin) + '</b><br><small>PINは他の人に教えないでください。</small></div>').join('');
        window.print();
        return true;
      }
      case 'make-link': {
        ui.pkgMsg = document.getElementById('pkg-msg').value.trim();
        ui.pkgRoster = document.getElementById('pkg-roster').checked;
        if (dupLoginIds().size) { toast('ログインIDが重複しています。直してから作ってください'); return true; }
        A.makeJoinCode(buildPackage()).then((code) => {
          ui.link = location.origin + location.pathname + '#' + A.JOIN_KEY + code;
          render(); toast('リンクを作りました');
        }).catch((e) => alert('作れませんでした: ' + e.message));
        return true;
      }
      case 'import-replies': importReplies(document.getElementById('reply-input').value); return true;
      default: return false;
    }
  }

  $view.addEventListener('submit', (e) => {
    const f = e.target.closest('form[data-form]');
    if (!f) return;
    e.preventDefault();
    if (loginLocked()) return;
    const fd = new FormData(f);
    if (f.dataset.form === 'admin-login') {
      if (A.adminHash(state.auth.adminSalt, fd.get('pw') || '') === state.auth.adminHash) { ui.fails = 0; setSession({ role: 'admin' }); ui.tab = 'roster'; render(); }
      else loginFailed();
      return;
    }
    // 全角の数字・空白が入っても通す（スマホの日本語キーボード対策）
    const lid = A.normId(fd.get('lid')), pin = String(fd.get('pin') || '').normalize('NFKC').replace(/\s+/g, '');
    if (memberMode()) {
      const me = member.pkg.staff.find((x) => A.normId(x.lid) === lid && x.ph === A.pinHash(x.id, pin));
      if (me) { ui.fails = 0; setSession({ role: 'member', staffId: me.id }); ui.mtab = 'wish'; render(); return; }
      // この端末に入っているリンクのデータが古い・違うときに分かるように、どちらが合わないかを出す
      const byId = member.pkg.staff.find((x) => A.normId(x.lid) === lid);
      loginFailed(byId
        ? 'PINが違います。管理者がPINを発行し直した場合は、新しいリンクを開き直してください（この端末のデータ: ' + pkgTime(member.pkg) + ' 作成）'
        : 'このログインIDの人は、この端末に入っているリンク（' + pkgTime(member.pkg) + ' 作成）にいません。新しいリンクを開き直してください');
      return;
    }
    const p = state.staff.find((x) => x.active && x.pinHash && A.normId(x.loginId) === lid && x.pinHash === A.pinHash(x.id, pin));
    if (p) { ui.fails = 0; setSession({ role: 'staff', staffId: p.id }); ui.tab = 'requests'; render(); } else loginFailed();
  });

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

  function ruleById(id) { return state.rules.find((r) => r.id === id); }

  // 複数選べるマスタの選択欄: 開いているものを覚え（選んだあとの再描画でも開いたまま）、ほかを押したら閉じる
  $view.addEventListener('toggle', (e) => {
    const d = e.target;
    if (!d.matches || !d.matches('details.mpick')) return;
    if (d.open) { ui.openPick = d.dataset.pick; $view.querySelectorAll('details.mpick[open]').forEach((x) => { if (x !== d) x.open = false; }); }
    else if (ui.openPick === d.dataset.pick) ui.openPick = null;
  }, true);
  document.addEventListener('click', (e) => {
    $view.querySelectorAll('details.mpick[open]').forEach((d) => { if (!d.contains(e.target)) d.open = false; });
  });
  $view.addEventListener('click', (e) => {
    const b = e.target.closest('[data-action]');
    if (!b || b.matches('input[type="checkbox"]')) return;
    if (handleAccessAction(b)) return;
    // 職員の端末・ログイン前・職員のログインでは、許した操作だけ
    if (memberMode() || !isAdmin()) { if (!(isStaffRole() && STAFF_ACTIONS.has(b.dataset.action))) return; }
    if (handleAdminAccessAction(b)) return;
    const md = monthData();
    switch (b.dataset.action) {
      case 'goto-staff': ui.tab = 'staff'; break;
      case 'goto-rules': ui.tab = 'rules'; break;
      case 'goto-wishmiss': { e.preventDefault(); const el = document.getElementById('wish-miss'); if (el) { el.querySelector('details').open = true; el.scrollIntoView({ behavior: 'smooth', block: 'start' }); } return; }
      case 'goto-date': {
        const tr = $view.querySelector('table.roster tr[data-date="' + b.dataset.date + '"]');
        if (tr) { tr.scrollIntoView({ behavior: 'smooth', block: 'center' }); tr.classList.remove('flash'); void tr.offsetWidth; tr.classList.add('flash'); }
        return;
      }
      case 'add-sample': {
        const el = document.getElementById('sample-n');
        const n = Math.max(1, Math.min(100, Math.round(Number(el && el.value)) || 10));
        ui.sampleN = n;
        const chk = document.getElementById('sample-assign');
        ui.sampleAssign = chk ? chk.checked : true;
        const before = state.staff.length;
        addStaff(sampleNames(n));
        if (ui.sampleAssign) { autoAssignSample(state.staff.slice(before)); save(); }
        toast('サンプル職員を' + n + '名追加しました' + (ui.sampleAssign ? '（部署・雇用区分も振り分けました）' : ''));
        break;
      }
      case 'auto-assign': {
        const targets = state.staff.filter((p) => !p.dept || !deptById(p.dept) || !p.empType || !empTypeById(p.empType));
        if (!targets.length) { toast('部署・雇用区分が未設定の職員はいません'); return; }
        if (!confirm('部署または雇用区分が未設定の職員 ' + targets.length + '名に、自動で振り分けます（試用向け）。\n設定済みの項目は変えません。よろしいですか？')) return;
        const n = autoAssignSample(targets);
        save(); toast(n + '名に振り分けました');
        break;
      }
      case 'generate': generateNow(); return;
      case 'clear-unlocked':
        for (const k of Object.keys(md.assignments)) if (!md.locks[k]) delete md.assignments[k];
        md.lastUnfilled = [];
        refreshCompOff();
        save(); toast('ロック以外の割当を消しました');
        break;
      case 'lock-all':
        for (const k of Object.keys(md.assignments)) md.locks[k] = true;
        save(); toast('割当済みの枠をすべてロックしました');
        break;
      case 'unlock-all': md.locks = {}; save(); toast('ロックを解除しました'); break;
      case 'recompute-compoff': refreshCompOff(); save(); toast('代休を入れ直しました'); break;
      case 'toggle-lock': {
        const k = b.dataset.slot;
        if (md.locks[k]) delete md.locks[k]; else md.locks[k] = true;
        save();
        break;
      }
      case 'export-csv': download('当直表_' + ym() + '.csv', rosterCsv(), 'text/csv'); return;
      case 'print': printRoster(); return;
      case 'export-personal-csv': download('個人別勤務表_' + ym() + '.csv', personalCsv(), 'text/csv'); return;
      case 'print-personal': printPersonal(); return;
      case 'toggle-req': toggleRequest(b.dataset.staff, b.dataset.date); return;
      case 'req-mode': ui.reqMode = b.dataset.mode; break;
      case 'add-staff': {
        const n = addStaff(document.getElementById('new-staff').value.split(/\r?\n/));
        toast(n ? n + '名追加しました' : '名前を入力してください');
        break;
      }
      case 'master-add': {
        const name = document.getElementById('new-master-name').value.trim();
        if (!name) { toast('マスタの名前を入れてください'); return; }
        const items = splitLines(document.getElementById('new-master-items').value).map((n) => ({ id: newMid('i'), name: n }));
        state.masters.push({ id: newMid('m'), name, multi: document.getElementById('new-master-multi').checked, items });
        save(); render(); toast('「' + name + '」を作りました。「職員」タブの列で職員ごとに選べます');
        break;
      }
      case 'master-delete': {
        const m = masterById(b.dataset.master);
        if (!m || !confirm('マスタ「' + m.name + '」を削除しますか？\n職員への割り当てと、条件の対象からも外れます。')) return;
        purgeMasterRefs(m.id, null);
        state.masters = state.masters.filter((x) => x !== m);
        afterRulesChanged();
        break;
      }
      case 'master-move': {
        const i = state.masters.findIndex((x) => x.id === b.dataset.master), j = i + Number(b.dataset.dir);
        if (i < 0 || j < 0 || j >= state.masters.length) return;
        [state.masters[i], state.masters[j]] = [state.masters[j], state.masters[i]];
        save(); render();
        break;
      }
      case 'item-add': {
        const m = masterById(b.dataset.master);
        const ta = document.querySelector('[data-item-new="' + CSS.escape(b.dataset.master) + '"]');
        if (!m || !ta) return;
        const have = new Set(m.items.map((x) => x.name));
        const add = splitLines(ta.value).filter((n) => !have.has(n));
        if (!add.length) { toast('追加する項目を入れてください'); return; }
        m.items.push(...add.map((n) => ({ id: newMid('i'), name: n })));
        save(); render();
        break;
      }
      case 'item-delete': {
        const m = masterById(b.dataset.master);
        const it = m && m.items.find((x) => x.id === b.dataset.item);
        if (!it || !confirm('項目「' + it.name + '」を削除しますか？\n職員への割り当てと、条件の対象からも外れます。')) return;
        purgeMasterRefs(m.id, it.id);
        m.items = m.items.filter((x) => x !== it);
        afterRulesChanged();
        break;
      }
      case 'item-move': {
        const m = masterById(b.dataset.master);
        if (!m) return;
        const i = m.items.findIndex((x) => x.id === b.dataset.item), j = i + Number(b.dataset.dir);
        if (i < 0 || j < 0 || j >= m.items.length) return;
        [m.items[i], m.items[j]] = [m.items[j], m.items[i]];
        save(); render();
        break;
      }
      case 'add-emptype': case 'preset-emptype': {
        const names = b.dataset.action === 'preset-emptype' ? EMP_PRESET : [document.getElementById('new-emptype').value];
        const before = state.empTypes.length;
        names.forEach(findOrAddEmpType);
        const n = state.empTypes.length - before;
        save(); toast(n ? n + '区分を追加しました' : '追加する区分がありません（同じ名前は追加しません）');
        break;
      }
      case 'apply-emp-dows': {
        const d = empTypeById(b.dataset.emp);
        if (!d || !Array.isArray(d.workDows) || !d.workDows.length) return;
        const targets = state.staff.filter((p) => p.empType === d.id);
        const label = DOW_ORDER.filter((w) => d.workDows.includes(w)).map(dowLabel).join('・');
        if (!confirm('「' + d.name + '」の職員 ' + targets.length + '名の出勤曜日を「' + label + '」にします。よろしいですか？')) return;
        targets.forEach(applyEmpDows);
        if (hasCompOffRule()) refreshCompOff();
        save(); toast(targets.length + '名の出勤曜日を変更しました');
        break;
      }
      case 'move-emptype': {
        const i = state.empTypes.findIndex((d) => d.id === b.dataset.emp);
        const j = i + Number(b.dataset.dir);
        if (i < 0 || j < 0 || j >= state.empTypes.length) return;
        [state.empTypes[i], state.empTypes[j]] = [state.empTypes[j], state.empTypes[i]];
        save();
        break;
      }
      case 'delete-emptype': {
        const d = empTypeById(b.dataset.emp);
        if (!d) return;
        const n = state.staff.filter((p) => p.empType === d.id).length;
        if (!confirm('雇用区分「' + d.name + '」を削除しますか？' + (n ? '\nこの区分の職員 ' + n + '名は「未設定」になります。' : '') + '\n条件の対象からも外れます。')) return;
        state.empTypes = state.empTypes.filter((x) => x.id !== d.id);
        for (const p of state.staff) if (p.empType === d.id) p.empType = '';
        for (const r of state.rules) {
          for (const v of Object.values(r.params || {})) if (v && typeof v === 'object' && Array.isArray(v.empTypes)) v.empTypes = v.empTypes.filter((x) => x !== d.id);
        }
        afterRulesChanged();
        break;
      }
      case 'add-depts': case 'preset-depts': {
        const names = b.dataset.action === 'preset-depts' ? DEPT_PRESET : document.getElementById('new-depts').value.split(/\r?\n/);
        const before = state.departments.length;
        names.forEach(findOrAddDept);
        const n = state.departments.length - before;
        save(); toast(n ? n + '部署を追加しました' : '追加する部署がありません（同じ名前は追加しません）');
        break;
      }
      case 'move-dept': {
        const i = state.departments.findIndex((d) => d.id === b.dataset.dept);
        const j = i + Number(b.dataset.dir);
        if (i < 0 || j < 0 || j >= state.departments.length) return;
        [state.departments[i], state.departments[j]] = [state.departments[j], state.departments[i]];
        save();
        break;
      }
      case 'delete-dept': {
        const d = deptById(b.dataset.dept);
        if (!d) return;
        const n = state.staff.filter((p) => p.dept === d.id).length;
        if (!confirm('部署「' + d.name + '」を削除しますか？' + (n ? '\n所属している職員 ' + n + '名は「部署未設定」になります。' : '') + '\n条件の「含める部署」からも外れます。')) return;
        state.departments = state.departments.filter((x) => x.id !== d.id);
        for (const p of state.staff) if (p.dept === d.id) p.dept = '';
        for (const r of state.rules) {
          for (const v of Object.values(r.params || {})) if (v && typeof v === 'object' && Array.isArray(v.depts)) v.depts = v.depts.filter((x) => x !== d.id);
        }
        afterRulesChanged();
        break;
      }
      case 'unit-add':
        state.rules.push(newUnitRule([]));
        afterRulesChanged();
        break;
      case 'unit-per-dept': {
        const covered = new Set(unitRules().filter((r) => r.params.staff.depts.length === 1).map((r) => r.params.staff.depts[0]));
        const add = state.departments.filter((d) => !covered.has(d.id) && state.staff.some((p) => p.dept === d.id));
        for (const d of add) state.rules.push(newUnitRule([d.id]));
        afterRulesChanged();
        toast(add.length ? add.length + '部署分を追加しました。最低人数を入力してください' : 'すべての部署に設定があります');
        break;
      }
      case 'unit-delete': {
        const r = ruleById(b.dataset.rule);
        if (!r || !confirm('この設定を削除しますか？')) return;
        state.rules = state.rules.filter((x) => x !== r);
        afterRulesChanged();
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
        const p = staffById(b.dataset.staff);
        if (!p || !confirm(p.name + ' さんを削除しますか？\n（過去の当直表では「削除済み」と表示されます。休止にするだけなら「在籍」のチェックを外してください）')) return;
        state.staff = state.staff.filter((x) => x.id !== p.id);
        save();
        break;
      }
      // --- 条件 ---
      case 'rule-new': openCatalog(); return;
      case 'rule-edit': { const r = ruleById(b.dataset.rule); if (r) openEditor(r, false); return; }
      case 'rule-dup': {
        const r = ruleById(b.dataset.rule);
        if (!r) return;
        const copy = JSON.parse(JSON.stringify(r));
        copy.id = R.createRule(r.type).id;
        copy.label = (r.label || R.ruleName(r)) + '（コピー）';
        state.rules.splice(state.rules.indexOf(r) + 1, 0, copy);
        afterRulesChanged();
        break;
      }
      case 'rule-move': {
        const i = state.rules.findIndex((r) => r.id === b.dataset.rule);
        const j = i + Number(b.dataset.dir);
        if (i < 0 || j < 0 || j >= state.rules.length) return;
        [state.rules[i], state.rules[j]] = [state.rules[j], state.rules[i]];
        save();
        break;
      }
      case 'rule-delete': {
        const r = ruleById(b.dataset.rule);
        if (!r || !confirm('条件「' + R.ruleName(r) + '」を削除しますか？\n（一時的に止めるだけなら、左のスイッチをオフにしてください）')) return;
        state.rules = state.rules.filter((x) => x.id !== r.id);
        afterRulesChanged();
        break;
      }
      case 'rules-export':
        download('当直表_条件セット.json', JSON.stringify({ kind: 'duty-roster-rules', version: 1, rules: state.rules }, null, 2), 'application/json');
        return;
      case 'rules-reset':
        if (!confirm('条件を初期状態（休日・診療日、掛け持ち禁止・勤務間隔1日・夜勤と休日日勤の月の回数の均等化・夜勤は週1回まで・休日日勤は月1回まで・詰めすぎ防止・日勤希望と夜勤希望・連続勤務6日まで・休日勤務の代休）に戻しますか？\n今の条件はすべて置き換わります。')) return;
        state.rules = S.defaultRules({});
        afterRulesChanged();
        break;
      // --- 設定 ---
      // --- データ ---
      case 'export-json': {
        const d = new Date();
        download('当直表データ_' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') + '.json',
          JSON.stringify(state, null, 2), 'application/json');
        return;
      }
      case 'clear-month':
        if (!confirm(ui.y + '年' + ui.m + '月の割当・ロック・代休・不可日・年休・希望をすべて消しますか？')) return;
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
    if (el.id === 'member-month') { ui.mym = el.value; render(); return; }
    if (memberMode() || !isAdmin()) return;
    if (el.dataset.access === 'enabled') {
      if (el.checked && !confirm('ログイン機能をオンにします。この端末を開くと、管理者パスワードかログインID・PINが必要になります。\n管理者パスワードを忘れると管理者の画面に入れなくなります。よろしいですか？')) { el.checked = false; return; }
      state.auth.enabled = el.checked;
      if (el.checked) setSession({ role: 'admin' });
      save(); render(); toast(el.checked ? 'ログイン機能をオンにしました' : 'ログイン機能をオフにしました');
      return;
    }
    if (el.id === 'pkg-roster') { ui.pkgRoster = el.checked; return; }
    if (el.dataset.publish) {
      const md = monthData(el.dataset.publish);
      md.published = el.checked;
      save(); render(); toast(el.checked ? '職員に公開しました' : '公開をやめました（配布済みのリンクの中身は変わりません）');
      return;
    }
    if (el.id === 'pkg-msg') { ui.pkgMsg = el.value.trim(); return; }
    if (el.matches('select[data-slot]')) {
      const md = monthData();
      const k = el.dataset.slot;
      if (el.value) md.assignments[k] = el.value; else delete md.assignments[k];
      md.locks[k] = true; // 手で決めた枠は自動作成で上書きしない
      if (hasCompOffRule()) refreshCompOff();
      save();
      render();
      return;
    }
    if (el.dataset.action === 'rule-toggle') {
      const r = ruleById(el.dataset.rule);
      if (r) { r.enabled = el.checked; afterRulesChanged(); render(); }
      return;
    }
    if (el.dataset.empField) {
      const d = empTypeById(el.dataset.emp);
      if (d && el.dataset.empField === 'type') {
        d.types = Object.assign(defaultEmpTypes(d.name), d.types || {}, { [el.dataset.type]: el.checked });
        afterRulesChanged(); render();
        return;
      }
      if (d && el.dataset.empField === 'dow') {
        const set = new Set(d.workDows || []);
        const w = Number(el.dataset.dow);
        if (el.checked) set.add(w); else set.delete(w);
        d.workDows = set.size ? [...set].sort() : null;
      } else if (d && el.value.trim()) d.name = el.value.trim();
      save(); render();
      return;
    }
    if (el.dataset.masterField) {
      const m = masterById(el.dataset.master);
      if (!m) return;
      const f = el.dataset.masterField;
      if (f === 'name' && el.value.trim()) m.name = el.value.trim();
      if (f === 'multi') {
        m.multi = el.checked;
        // 1つだけに戻すときは、複数持っている職員の最初の1つだけを残す
        if (!m.multi) for (const p of state.staff) if (p.attrs && (p.attrs[m.id] || []).length > 1) p.attrs[m.id] = p.attrs[m.id].slice(0, 1);
      }
      if (f === 'item') { const it = m.items.find((x) => x.id === el.dataset.item); if (it && el.value.trim()) it.name = el.value.trim(); }
      if (f === 'itemType') {
        const it = m.items.find((x) => x.id === el.dataset.item);
        if (it) {
          it.types = Object.assign({}, it.types, { [el.dataset.type]: el.checked });
          if (Object.values(it.types).every(Boolean)) delete it.types;
          afterRulesChanged(); render();
          return;
        }
      }
      save(); render();
      return;
    }
    if (el.dataset.deptField) {
      const d = deptById(el.dataset.dept);
      if (d && el.value.trim()) d.name = el.value.trim();
      save(); render();
      return;
    }
    if (el.dataset.leaderField) {
      const deptId = el.dataset.leaderDept;
      const n = Math.max(0, Math.min(50, Number(el.value) || 0));
      let r = leaderRule(deptId);
      if (!n) { if (r) state.rules = state.rules.filter((x) => x !== r); }
      else {
        if (!r) { r = R.createRule('dayStaffMin', { params: { staff: { mode: 'deptLeaders', depts: [deptId], tags: [], ids: [] }, min: n, dayFilter: { kind: 'weekday', dows: [] } } }); state.rules.push(r); }
        r.enabled = true;
        r.params = Object.assign(R.fillParams(R.get('dayStaffMin'), r.params), { min: n });
      }
      afterRulesChanged(); render();
      return;
    }
    if (el.dataset.unitField) {
      const r = ruleById(el.dataset.unit);
      if (!r) return;
      const f = el.dataset.unitField;
      r.params = R.fillParams(R.get('dayStaffMin'), r.params);
      if (f === 'enabled') r.enabled = el.checked;
      if (f === 'label') r.label = el.value.trim();
      if (f === 'min') r.params.min = Math.max(1, Math.min(50, Math.round(Number(el.value)) || 1));
      if (f === 'level') r.level = el.value === 'soft' ? 'soft' : 'hard';
      if (f === 'dept') {
        const set = new Set(r.params.staff.depts || []);
        if (el.checked) set.add(el.dataset.dept); else set.delete(el.dataset.dept);
        r.params.staff = Object.assign({}, r.params.staff, { mode: 'depts', depts: state.departments.map((d) => d.id).filter((id) => set.has(id)) });
      }
      afterRulesChanged(); render();
      return;
    }
    if (el.dataset.field) {
      const p = staffById(el.dataset.staff);
      if (!p) return;
      if (el.dataset.field === 'name') p.name = el.value.trim() || p.name;
      if (el.dataset.field === 'loginId') p.loginId = el.value.normalize('NFKC').trim();
      if (el.dataset.field === 'type') p.types[el.dataset.type] = el.checked;
      if (el.dataset.field === 'active') p.active = el.checked;
      if (el.dataset.field === 'leader') p.leader = el.checked;
      if (el.dataset.field === 'attr') {
        if (el.closest('.master-assign')) ui.openMaster = el.dataset.master;
        if (el.closest('.mpick')) ui.openPick = el.closest('.mpick').dataset.pick;
        const m = masterById(el.dataset.master);
        if (m) {
          p.attrs = p.attrs || {};
          if (m.multi) {
            const set = new Set(p.attrs[m.id] || []);
            if (el.checked) set.add(el.dataset.item); else set.delete(el.dataset.item);
            p.attrs[m.id] = m.items.map((d) => d.id).filter((id) => set.has(id));
          } else p.attrs[m.id] = el.value ? [el.value] : [];
          if (!p.attrs[m.id].length) delete p.attrs[m.id];
        }
      }
      if (el.dataset.field === 'max') p.maxPerMonth = el.value === '' ? null : Math.max(0, Number(el.value));
      if (el.dataset.field === 'nightMax') p.nightMax = el.value === '' ? null : Math.max(0, Number(el.value));
      if (el.dataset.field === 'dutyPreset') applyDutyPreset(p, el.value);
      if (el.dataset.field === 'dept') p.dept = el.value;
      if (el.dataset.field === 'empType') { p.empType = el.value; applyEmpDows(p); }
      if (el.dataset.field === 'tags') p.tags = [...new Set(el.value.split(/[、,，\s]+/).map((s) => s.trim()).filter(Boolean))];
      if (el.dataset.field === 'dow') {
        const d = Number(el.dataset.dow);
        const set = new Set(p.workDows || DEFAULT_WORK_DOWS);
        if (el.checked) set.add(d); else set.delete(d);
        p.workDows = [...set].sort();
      }
      save();
      render();
      return;
    }
    if (el.dataset.def) {
      const s = state.settings;
      const target = el.dataset.def === 'regularDay' ? s.regularDay : s.shiftDefs[el.dataset.def];
      const v = el.value.trim();
      if (el.dataset.k === 'label') { if (v) target.label = v; }
      else if (/^\d{2}:\d{2}$/.test(v)) target[el.dataset.k] = v;
      applyLabels();
      save();
      render();
      toast('勤務の名前・時間を保存しました');
      return;
    }
    if (el.dataset.setting) {
      const s = state.settings;
      const k = el.dataset.setting;
      if (k === 'type') s.enabledTypes[el.dataset.type] = el.checked;
      else if (k === 'cumulativeScope') s.cumulativeScope = el.value;
      else if (k === 'compOffMode') { s.compOffMode = el.value; if (hasCompOffRule()) refreshCompOff(); }
      else s[k] = el.checked;
      save();
      render();
      toast('設定を保存しました');
      return;
    }
    if (el.id === 'import-json' && el.files && el.files[0]) {
      readJsonFile(el.files[0], (obj) => {
        if (!obj || !Array.isArray(obj.staff)) throw new Error('当直表アシストのデータではありません');
        if (!confirm('現在のデータを、読み込んだファイルの内容で置き換えます。よろしいですか？')) return;
        state = normalize(obj);
        save();
        render();
        toast('読み込みました');
      });
      return;
    }
    if (el.id === 'import-rules' && el.files && el.files[0]) {
      readJsonFile(el.files[0], (obj) => {
        const rules = obj && obj.kind === 'duty-roster-rules' ? obj.rules : Array.isArray(obj && obj.rules) ? obj.rules : null;
        if (!Array.isArray(rules)) throw new Error('条件セットのファイルではありません');
        const known = rules.filter((r) => r && R.get(r.type));
        const replace = confirm('読み込んだ条件 ' + known.length + '件で、今の条件を置き換えますか？\n「キャンセル」を押すと、今の条件の後ろに追加します。');
        const fresh = known.map((r) => Object.assign({}, r, { id: R.createRule(r.type).id }));
        state.rules = replace ? fresh : state.rules.concat(fresh);
        afterRulesChanged();
        render();
        toast('条件を読み込みました' + (known.length < rules.length ? '（この版で使えない条件 ' + (rules.length - known.length) + '件は除外）' : ''));
      });
    }
  });

  if (!storageOk) showStorageWarning();
  document.querySelector('.app-header').addEventListener('click', (e) => {
    const b = e.target.closest('[data-action="logout"]');
    if (b) handleAccessAction(b);
  });
  render();
  handleJoin();
  // すでにアプリを開いているタブで新しいリンクを開くと、ページは読み直されずに # 以降だけが変わる。そのときも読み込む
  window.addEventListener('hashchange', () => handleJoin());
})();
