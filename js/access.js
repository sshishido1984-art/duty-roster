/*
 * 当直表アシスト — ログインと、職員の端末とのやりとり（配布リンク・希望の返送コード）
 *
 * サーバーを使わないため、ここでのログインは「誤操作の防止」のためのものです。
 * PIN・パスワードはハッシュ（SHA-256）にして保存しますが、データとプログラムがすべて
 * ブラウザ内にあるので、詳しい人が意図して回避することは防げません。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DutyAccess = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- SHA-256（同期。file:// でも動くよう自前で持つ） ----------
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  function utf8(str) { return new TextEncoder().encode(String(str)); }
  function sha256Hex(str) {
    const msg = utf8(str);
    const len = msg.length;
    const total = ((len + 9 + 63) >> 6) << 6;
    const buf = new Uint8Array(total);
    buf.set(msg);
    buf[len] = 0x80;
    const bits = len * 8;
    const dv = new DataView(buf.buffer);
    dv.setUint32(total - 4, bits >>> 0);
    dv.setUint32(total - 8, Math.floor(bits / 0x100000000));
    const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    const W = new Uint32Array(64);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let off = 0; off < total; off += 64) {
      for (let i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4);
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
        const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const mj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + mj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
    }
    return Array.from(H, (x) => x.toString(16).padStart(8, '0')).join('');
  }

  /** 職員のPINのハッシュ（職員IDを混ぜる。16桁） */
  function pinHash(staffId, pin) { return sha256Hex('duty-roster-pin:' + staffId + ':' + String(pin)).slice(0, 16); }
  /** 管理者パスワードのハッシュ */
  function adminHash(salt, pw) { return sha256Hex('duty-roster-admin:' + salt + ':' + String(pw)); }
  function randomSalt() { return Math.random().toString(36).slice(2, 10) + Date.now().toString(36); }
  function randomPin() { return String(Math.floor(Math.random() * 10000)).padStart(4, '0'); }
  /** ログインIDの比較用（大文字小文字・全角半角・空白を無視） */
  function normId(s) { return String(s || '').normalize('NFKC').replace(/\s+/g, '').toUpperCase(); }

  // ---------- 文字列 ⇔ 圧縮した短い文字列 ----------
  function b64url(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function unb64url(str) {
    const s = atob(str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4));
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  async function pipe(bytes, stream) {
    const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
    return new Uint8Array(await out.arrayBuffer());
  }
  const canZip = typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';
  /** オブジェクト → "z" + 圧縮したbase64url（圧縮が使えないブラウザでは "j" + base64url） */
  async function pack(obj) {
    const bytes = utf8(JSON.stringify(obj));
    if (canZip) return 'z' + b64url(await pipe(bytes, new CompressionStream('deflate-raw')));
    return 'j' + b64url(bytes);
  }
  async function unpack(str) {
    const s = String(str || '').trim();
    const kind = s[0], body = s.slice(1);
    let bytes;
    if (kind === 'z') {
      if (!canZip) throw new Error('このブラウザでは読み込めません（新しいブラウザで開いてください）');
      bytes = await pipe(unb64url(body), new DecompressionStream('deflate-raw'));
    } else if (kind === 'j') bytes = unb64url(body);
    else throw new Error('形式が違います');
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  // ---------- 職員からの希望の返送コード ----------
  const REPLY_PREFIX = 'DRW1.';
  const MARK_FIELDS = ['ng', 'leave', 'leaveAM', 'leavePM', 'trip', 'wish', 'wishNight', 'off'];
  function replySig(core, ph) { return sha256Hex(JSON.stringify(core) + ':' + ph).slice(0, 16); }
  /** marks: {ng:[日], leave:[日], wish:[日]（○＝日勤希望）, wishNight:[日], off:[日]}（日 = 1〜31） */
  async function makeReply(sid, lid, ym, marks, ph, at) {
    const m = {};
    for (const f of MARK_FIELDS) m[f] = (marks[f] || []).map(Number).filter((d) => d >= 1 && d <= 31).sort((a, b) => a - b);
    const core = [sid, lid, ym, at || Date.now(), m];
    return REPLY_PREFIX + (await pack({ c: core, h: replySig(core, ph) }));
  }
  /** 文章の中から返送コードを全部取り出す */
  function findReplies(text) { return String(text || '').match(/DRW1\.[zj][A-Za-z0-9_-]+/g) || []; }
  async function readReply(code) {
    const o = await unpack(String(code).slice(REPLY_PREFIX.length));
    if (!o || !Array.isArray(o.c) || o.c.length !== 5) throw new Error('希望のコードではありません');
    const [sid, lid, ym, at, m] = o.c;
    return { sid, lid, ym, at, marks: m, sig: o.h, core: o.c };
  }
  function verifyReply(r, ph) { return !!ph && replySig(r.core, ph) === r.sig; }

  // ---------- 職員への配布リンク ----------
  const JOIN_KEY = 'join=';
  async function makeJoinCode(pkg) { return pack(pkg); }
  async function readJoinCode(code) {
    const o = await unpack(code);
    if (!o || o.k !== 'duty-roster-member' || !Array.isArray(o.staff)) throw new Error('職員用のリンクではありません');
    return o;
  }

  return { sha256Hex, pinHash, adminHash, randomSalt, randomPin, normId, pack, unpack, makeReply, findReplies, readReply, verifyReply, makeJoinCode, readJoinCode, JOIN_KEY, REPLY_PREFIX, MARK_FIELDS };
});
