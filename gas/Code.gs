/**
 * WLA Finance Hybrid Backend - Google Apps Script (Asia/Jakarta)
 * Jalankan setupDatabase() sekali dari editor Apps Script.
 */

const TZ = 'Asia/Jakarta';
const SHEETS = {
  USERS: 'USERS',
  LOGS: 'RAW_TIME_LOGS',
  AW: 'RAW_AW_SUMMARY',
  CACHE: 'DASH_CACHE',
  AUDIT: 'AUDIT_LOG',
  SETTINGS: 'SETTINGS',
};

const ALLOWED_CATEGORIES = [
  'Collplan & Rekonsiliasi',
  'Laporan Harian & Closing',
  'Open Blokir & Interupsi',
  'Invoice & Tagihan',
  'Koordinasi, Coaching & Backup',
];
const ALLOWED_TRIGGERS = ['Rutin', 'Interupsi', 'Ad-hoc', 'Rework'];
const ALLOWED_LOCATIONS = ['Jam Kantor', 'Luar Jam (Rumah)'];
const ALLOWED_APP_CATS = ['Spreadsheet', 'ERP/Finance', 'Komunikasi', 'Browser-Umum', 'Lainnya'];

function setupDatabase() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const defs = {
    [SHEETS.USERS]: ['user_id', 'nama', 'pin_hash', 'role', 'cabang', 'aktif', 'consent_at', 'consent_version'],
    [SHEETS.LOGS]: ['idempotency_key', 'created_at', 'tanggal', 'periode', 'user_id', 'nama', 'cabang', 'kategori', 'aktivitas', 'pemicu', 'volume', 'durasi_menit', 'lokasi', 'kendala'],
    [SHEETS.AW]: ['idempotency_key', 'created_at', 'tanggal', 'periode', 'user_id', 'nama', 'cabang', 'kategori_app', 'durasi_aktif_menit', 'durasi_idle_menit', 'sumber'],
    [SHEETS.CACHE]: ['cache_key', 'updated_at', 'payload_json'],
    [SHEETS.AUDIT]: ['timestamp', 'actor_user_id', 'actor_role', 'action', 'target_ref', 'meta_json'],
    [SHEETS.SETTINGS]: ['key', 'value', 'keterangan'],
  };

  Object.keys(defs).forEach((name) => {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    if (sh.getLastRow() === 0) {
      sh.getRange(1, 1, 1, defs[name].length).setValues([defs[name]]);
      sh.setFrozenRows(1);
    }
  });

  const setSh = ss.getSheetByName(SHEETS.SETTINGS);
  if (setSh.getLastRow() === 1) {
    setSh.getRange(2, 1, 6, 3).setValues([
      ['scheme_label', '6 hari (7+5 jam)', 'Skema jam kerja mingguan'],
      ['gross_hours_week', '40', 'Jam kerja bruto per minggu'],
      ['allowance_pct', '15', 'Faktor kelonggaran/allowance (%)'],
      ['retention_days', '30', 'Batas simpan log mentah AW (hari)'],
      ['aw_pilot_active', 'TRUE', 'Aktifkan unggahan ringkasan ActivityWatch'],
      ['consent_version', 'v1.0-2026', 'Versi pemberitahuan UU PDP'],
    ]);
  }
  Logger.log('Setup selesai. Set Script Properties: APP_API_SECRET dan PIN_SALT.');
}

/** Utility untuk membuat hash PIN sebelum ditempel ke kolom pin_hash tab USERS */
function hashPinForSetup(rawPin) {
  const salt = PropertiesService.getScriptProperties().getProperty('PIN_SALT');
  if (!salt) throw new Error('Isi Script Property PIN_SALT terlebih dahulu.');
  const digest = hashSha256_(salt + ':' + String(rawPin).trim());
  Logger.log('PIN HASH: ' + digest);
  return digest;
}

function doPost(e) {
  try {
    const props = PropertiesService.getScriptProperties();
    const expectedSecret = props.getProperty('APP_API_SECRET');
    if (!expectedSecret) {
      return jsonOut_({ ok: false, status: 500, error: 'Server belum dikonfigurasi (APP_API_SECRET kosong).' });
    }

    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (!timingSafeEqual_(body.apiSecret, expectedSecret)) {
      return jsonOut_({ ok: false, status: 403, error: 'Akses ditolak.' });
    }

    const action = String(body.action || '');
    const payload = body.payload || {};

    if (action === 'get_login_users') return jsonOut_(getLoginUsers_());
    if (action === 'login') return jsonOut_(login_(payload));

    const sess = requireSession_(body.token);
    if (!sess) return jsonOut_({ ok: false, status: 401, error: 'Sesi habis. Silakan masuk kembali.' });

    switch (action) {
      case 'logout':
        CacheService.getScriptCache().remove('sess_' + body.token);
        return jsonOut_({ ok: true, status: 200, data: { loggedOut: true } });
      case 'record_consent':
        return jsonOut_(recordConsent_(sess, payload));
      case 'get_dashboard':
        return jsonOut_(getDashboard_(sess, payload));
      case 'get_my_logs':
        return jsonOut_(getMyLogs_(sess, payload));
      case 'add_time_log':
        return jsonOut_(addTimeLog_(sess, payload));
      case 'upload_aw_summary':
        return jsonOut_(uploadAwSummary_(sess, payload));
      default:
        return jsonOut_({ ok: false, status: 400, error: 'Action tidak dikenali.' });
    }
  } catch (err) {
    return jsonOut_({ ok: false, status: 500, error: 'Terjadi kesalahan server: ' + err.message });
  }
}

/* ---------- AUTH & CONSENT ---------- */

function getLoginUsers_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get('login_users_v1');
  if (cached) return { ok: true, status: 200, data: JSON.parse(cached) };

  const rows = readRows_(SHEETS.USERS);
  const users = rows
    .filter((r) => String(r[5]).toUpperCase() === 'TRUE' || r[5] === true)
    .map((r) => ({
      user_id: String(r[0]),
      nama: String(r[1]),
      cabang: String(r[4]),
    }))
    .sort((a, b) => a.nama.localeCompare(b.nama, 'id'));

  cachePutSafe_(cache, 'login_users_v1', users, 300);
  return { ok: true, status: 200, data: users };
}

function login_(payload) {
  const userId = String(payload.user_id || '').trim();
  const pin = String(payload.pin || '').trim();
  if (!userId || !/^\d{4,8}$/.test(pin)) {
    return { ok: false, status: 400, error: 'Pilih nama dan masukkan PIN 4–8 digit.' };
  }

  const cache = CacheService.getScriptCache();
  const failKey = 'fail_' + userId;
  const fails = Number(cache.get(failKey) || 0);
  if (fails >= 5) {
    return { ok: false, status: 429, error: 'Terlalu banyak percobaan salah. Coba lagi 10 menit.' };
  }

  const salt = PropertiesService.getScriptProperties().getProperty('PIN_SALT') || '';
  const candidateHash = hashSha256_(salt + ':' + pin);
  const rows = readRows_(SHEETS.USERS);
  const user = rows.find((r) => String(r[0]) === userId && (String(r[5]).toUpperCase() === 'TRUE' || r[5] === true));

  if (!user || !timingSafeEqual_(candidateHash, String(user[2] || '').trim())) {
    cache.put(failKey, String(fails + 1), 600);
    appendAudit_(userId, 'unknown', 'LOGIN_FAIL', userId, { fails: fails + 1 });
    return { ok: false, status: 401, error: 'Nama atau PIN tidak cocok.' };
  }

  cache.remove(failKey);
  const settings = getSettingsMap_();
  const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  const sessionObj = {
    user_id: String(user[0]),
    nama: String(user[1]),
    role: String(user[3]).toLowerCase(),
    cabang: String(user[4]),
    consent_at: user[6] ? toIsoTimestamp_(user[6]) : '',
    consent_version: String(user[7] || ''),
  };

  cachePutSafe_(cache, 'sess_' + token, sessionObj, 21600);
  return {
    ok: true,
    status: 200,
    data: { token, user: sessionObj, settings },
  };
}

function recordConsent_(sess, payload) {
  if (payload.agreed !== true) {
    return { ok: false, status: 400, error: 'Persetujuan harus dicentang.' };
  }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { ok: false, status: 503, error: 'Server sibuk, coba ulang.' };
  try {
    const settings = getSettingsMap_();
    const version = String(settings.consent_version || 'v1.0-2026');
    const now = nowIso_();
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.USERS);
    const lastRow = sh.getLastRow();
    if (lastRow < 2) return { ok: false, status: 404, error: 'User tidak ditemukan.' };

    const ids = sh.getRange(2, 1, lastRow - 1, 1).getValues();
    const idx = ids.findIndex((r) => String(r[0]) === sess.user_id);
    if (idx === -1) return { ok: false, status: 404, error: 'User tidak ditemukan.' };

    sh.getRange(idx + 2, 7, 1, 2).setValues([[now, version]]);
    sess.consent_at = now;
    sess.consent_version = version;
    appendAudit_(sess.user_id, sess.role, 'CONSENT_ACCEPTED', sess.user_id, { version });
    return { ok: true, status: 200, data: { consent_at: now, consent_version: version } };
  } finally {
    lock.releaseLock();
  }
}

/* ---------- WRITE TIME LOG & ACTIVITYWATCH SUMMARY ---------- */

function addTimeLog_(sess, p) {
  const tanggal = String(p.tanggal || '').trim();
  const kategori = String(p.kategori || '').trim();
  const aktivitas = String(p.aktivitas || '').trim().slice(0, 160);
  const pemicu = String(p.pemicu || '').trim();
  const lokasi = String(p.lokasi || '').trim();
  const kendala = String(p.kendala || '').trim().slice(0, 250);
  const volume = Math.max(0, Math.min(10000, Number(p.volume) || 0));
  const durasi = Math.round(Number(p.durasi_menit) || 0);
  const idemKey = String(p.idempotency_key || '').trim();

  if (!/^\d{4}-\d{2}-\d{2}$/.test(tanggal)) return { ok: false, status: 400, error: 'Format tanggal tidak valid.' };
  if (!ALLOWED_CATEGORIES.includes(kategori)) return { ok: false, status: 400, error: 'Kategori tidak valid.' };
  if (!aktivitas) return { ok: false, status: 400, error: 'Deskripsi aktivitas wajib diisi.' };
  if (!ALLOWED_TRIGGERS.includes(pemicu)) return { ok: false, status: 400, error: 'Jenis pemicu tidak valid.' };
  if (!ALLOWED_LOCATIONS.includes(lokasi)) return { ok: false, status: 400, error: 'Lokasi pengerjaan tidak valid.' };
  if (durasi < 1 || durasi > 720) return { ok: false, status: 400, error: 'Durasi harus 1–720 menit.' };
  if (idemKey.length < 8 || idemKey.length > 80) return { ok: false, status: 400, error: 'Idempotency key tidak valid.' };

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { ok: false, status: 503, error: 'Server sibuk, coba ulang.' };
  try {
    const cache = CacheService.getScriptCache();
    if (cache.get('idem_' + idemKey) || keyExists_(SHEETS.LOGS, idemKey)) {
      return { ok: true, status: 200, data: { duplicate: true, idempotency_key: idemKey } };
    }

    const periode = tanggal.slice(0, 7);
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.LOGS);
    const row = [
      idemKey, nowIso_(), tanggal, periode,
      sess.user_id, sanitizeCell_(sess.nama), sanitizeCell_(sess.cabang),
      kategori, sanitizeCell_(aktivitas), pemicu, volume, durasi, lokasi, sanitizeCell_(kendala),
    ];
    sh.getRange(sh.getLastRow() + 1, 1, 1, row.length).setValues([row]);

    cache.put('idem_' + idemKey, '1', 600);
    invalidatePeriodCache_(periode, sess.user_id);
    return { ok: true, status: 200, data: { saved: true, periode, idempotency_key: idemKey } };
  } finally {
    lock.releaseLock();
  }
}

function uploadAwSummary_(sess, p) {
  const settings = getSettingsMap_();
  if (String(settings.aw_pilot_active).toUpperCase() !== 'TRUE') {
    return { ok: false, status: 403, error: 'Periode pilot ActivityWatch sedang tidak aktif.' };
  }
  const userRow = readRows_(SHEETS.USERS).find((r) => String(r[0]) === sess.user_id);
  if (!userRow || !userRow[6]) {
    return { ok: false, status: 403, error: 'Setujui pemberitahuan UU PDP terlebih dahulu.' };
  }

  const idemKey = String(p.idempotency_key || '').trim();
  const items = Array.isArray(p.items) ? p.items : [];
  if (idemKey.length < 8 || items.length === 0 || items.length > 150) {
    return { ok: false, status: 400, error: 'Payload ringkasan tidak valid (1–150 baris).' };
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { ok: false, status: 503, error: 'Server sibuk, coba ulang.' };
  try {
    const cache = CacheService.getScriptCache();
    if (cache.get('idem_' + idemKey) || keyExists_(SHEETS.AW, idemKey)) {
      return { ok: true, status: 200, data: { duplicate: true, count: 0 } };
    }

    const now = nowIso_();
    const touchedPeriods = {};
    const rows = [];
    // Allowlist ketat: title/URL/keystrokes otomatis diabaikan jika sempat terkirim.
    items.forEach((it, idx) => {
      const tgl = String(it.tanggal || '').trim();
      const cat = String(it.kategori_app || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(tgl) || !ALLOWED_APP_CATS.includes(cat)) return;
      const aktif = Math.max(0, Math.min(1440, Math.round((Number(it.durasi_aktif_menit) || 0) * 10) / 10));
      const idle = Math.max(0, Math.min(1440, Math.round((Number(it.durasi_idle_menit) || 0) * 10) / 10));
      if (aktif === 0 && idle === 0) return;

      const periode = tgl.slice(0, 7);
      touchedPeriods[periode] = true;
      rows.push([
        idx === 0 ? idemKey : idemKey + '_' + idx,
        now, tgl, periode,
        sess.user_id, sanitizeCell_(sess.nama), sanitizeCell_(sess.cabang),
        cat, aktif, idle, 'ActivityWatch-Lokal',
      ]);
    });

    if (rows.length === 0) {
      return { ok: false, status: 400, error: 'Tidak ada baris valid untuk disimpan.' };
    }

    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.AW);
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);

    cache.put('idem_' + idemKey, '1', 600);
    Object.keys(touchedPeriods).forEach((per) => invalidatePeriodCache_(per, sess.user_id));
    appendAudit_(sess.user_id, sess.role, 'AW_SUMMARY_UPLOAD', idemKey, { rows: rows.length, periods: Object.keys(touchedPeriods) });
    return { ok: true, status: 200, data: { saved: true, count: rows.length } };
  } finally {
    lock.releaseLock();
  }
}

/* ---------- FAST READ (CACHE SERVICE -> DASH_CACHE -> AGGREGATE) ---------- */

function getDashboard_(sess, p) {
  const periode = /^\d{4}-\d{2}$/.test(String(p.periode || ''))
    ? String(p.periode)
    : Utilities.formatDate(new Date(), TZ, 'yyyy-MM');

  let scopeCabang = 'ALL';
  let scopeUser = '';
  if (sess.role === 'staff') {
    scopeUser = sess.user_id;
    scopeCabang = sess.cabang;
  } else if (sess.role === 'manager') {
    scopeCabang = sess.cabang === 'ALL' ? sanitizeCabang_(p.cabang) : sess.cabang;
  } else {
    scopeCabang = sanitizeCabang_(p.cabang);
  }

  const cacheKey = scopeUser
    ? `dash_${periode}_u_${scopeUser}`
    : `dash_${periode}_c_${scopeCabang}`;

  const cache = CacheService.getScriptCache();
  const hit = cache.get(cacheKey);
  if (hit && p.force !== true) {
    return { ok: true, status: 200, data: JSON.parse(hit) };
  }

  if (!scopeUser && p.force !== true && !cache.get('dirty_' + periode)) {
    const sheetCached = readDashCacheSheet_(cacheKey);
    if (sheetCached) {
      cachePutSafe_(cache, cacheKey, sheetCached, 180);
      return { ok: true, status: 200, data: sheetCached };
    }
  }

  const built = buildDashboardObject_(periode, scopeCabang, scopeUser);
  cachePutSafe_(cache, cacheKey, built, 180);
  if (!scopeUser) {
    upsertDashCacheSheet_(cacheKey, built);
    cache.remove('dirty_' + periode);
  }
  return { ok: true, status: 200, data: built };
}

function getMyLogs_(sess, p) {
  const periode = /^\d{4}-\d{2}$/.test(String(p.periode || ''))
    ? String(p.periode)
    : Utilities.formatDate(new Date(), TZ, 'yyyy-MM');

  const isElevated = sess.role === 'admin_hr' || sess.role === 'manager';
  const targetUser = isElevated && p.user_id ? String(p.user_id) : (isElevated && p.all === true ? '' : sess.user_id);
  const cacheKey = `logs_${periode}_${sess.role}_${sess.cabang}_${targetUser || 'ALL'}`;
  const cache = CacheService.getScriptCache();
  const hit = cache.get(cacheKey);
  if (hit && p.force !== true) return { ok: true, status: 200, data: JSON.parse(hit) };

  const rows = readRows_(SHEETS.LOGS).filter((r) => {
    if (String(r[3]) !== periode) return false;
    if (sess.role === 'manager' && sess.cabang !== 'ALL' && String(r[6]) !== sess.cabang) return false;
    if (targetUser && String(r[4]) !== targetUser) return false;
    return true;
  });

  const mapped = rows.slice(-200).reverse().map((r) => ({
    tanggal: toIsoDate_(r[2]),
    nama: String(r[5]),
    cabang: String(r[6]),
    kategori: String(r[7]),
    aktivitas: String(r[8]),
    pemicu: String(r[9]),
    volume: Number(r[10]) || 0,
    durasi_menit: Number(r[11]) || 0,
    lokasi: String(r[12]),
    kendala: String(r[13] || ''),
  }));

  cachePutSafe_(cache, cacheKey, mapped, 60);
  return { ok: true, status: 200, data: mapped };
}

function buildDashboardObject_(periode, scopeCabang, scopeUser) {
  const settings = getSettingsMap_();
  const grossWeek = Number(settings.gross_hours_week) || 40;
  const allowancePct = Number(settings.allowance_pct) || 15;
  const effWeek = Math.round(grossWeek * (1 - allowancePct / 100) * 10) / 10;
  const effMonth = Math.round(173 * (1 - allowancePct / 100) * 10) / 10;

  const activeUsers = readRows_(SHEETS.USERS).filter((r) => {
    if (!(String(r[5]).toUpperCase() === 'TRUE' || r[5] === true)) return false;
    if (scopeUser) return String(r[0]) === scopeUser;
    return scopeCabang === 'ALL' || String(r[4]) === scopeCabang;
  });

  const logs = readRows_(SHEETS.LOGS).filter((r) => {
    if (String(r[3]) !== periode) return false;
    if (scopeUser) return String(r[4]) === scopeUser;
    return scopeCabang === 'ALL' || String(r[6]) === scopeCabang;
  });

  const awRows = readRows_(SHEETS.AW).filter((r) => {
    if (String(r[3]) !== periode) return false;
    if (scopeUser) return String(r[4]) === scopeUser;
    return scopeCabang === 'ALL' || String(r[6]) === scopeCabang;
  });

  const perCat = {};
  ALLOWED_CATEGORIES.forEach((c) => { perCat[c] = 0; });
  const perPemicu = { Rutin: 0, Interupsi: 0, 'Ad-hoc': 0, Rework: 0 };
  const perLokasi = { 'Jam Kantor': 0, 'Luar Jam (Rumah)': 0 };
  const staffMap = {};
  activeUsers.forEach((u) => {
    staffMap[String(u[0])] = {
      user_id: String(u[0]),
      nama: String(u[1]),
      cabang: String(u[4]),
      total_menit: 0,
      rumah_menit: 0,
      interupsi_menit: 0,
      rework_menit: 0,
      aw_aktif_menit: 0,
      aw_idle_menit: 0,
    };
  });

  let totalMenit = 0;
  const distinctDays = {};
  logs.forEach((r) => {
    const m = Number(r[11]) || 0;
    const uid = String(r[4]);
    totalMenit += m;
    distinctDays[toIsoDate_(r[2])] = true;
    perCat[r[7]] = (perCat[r[7]] || 0) + m;
    perPemicu[r[9]] = (perPemicu[r[9]] || 0) + m;
    perLokasi[r[12]] = (perLokasi[r[12]] || 0) + m;
    if (!staffMap[uid]) {
      staffMap[uid] = { user_id: uid, nama: String(r[5]), cabang: String(r[6]), total_menit: 0, rumah_menit: 0, interupsi_menit: 0, rework_menit: 0, aw_aktif_menit: 0, aw_idle_menit: 0 };
    }
    staffMap[uid].total_menit += m;
    if (r[12] === 'Luar Jam (Rumah)') staffMap[uid].rumah_menit += m;
    if (r[9] === 'Interupsi') staffMap[uid].interupsi_menit += m;
    if (r[9] === 'Rework') staffMap[uid].rework_menit += m;
  });

  const awCat = {};
  ALLOWED_APP_CATS.forEach((c) => { awCat[c] = 0; });
  let awTotalAktif = 0;
  let awTotalIdle = 0;
  awRows.forEach((r) => {
    const a = Number(r[8]) || 0;
    const idl = Number(r[9]) || 0;
    const uid = String(r[4]);
    awTotalAktif += a;
    awTotalIdle += idl;
    awCat[r[7]] = (awCat[r[7]] || 0) + a;
    if (staffMap[uid]) {
      staffMap[uid].aw_aktif_menit += a;
      staffMap[uid].aw_idle_menit += idl;
    }
  });

  const staffList = Object.keys(staffMap).map((uid) => {
    const s = staffMap[uid];
    const hours = Math.round((s.total_menit / 60) * 10) / 10;
    const util = effMonth > 0 ? Math.round((hours / effMonth) * 1000) / 10 : 0;
    return {
      user_id: s.user_id,
      nama: s.nama,
      cabang: s.cabang,
      total_jam: hours,
      rumah_jam: Math.round((s.rumah_menit / 60) * 10) / 10,
      interupsi_jam: Math.round((s.interupsi_menit / 60) * 10) / 10,
      rework_jam: Math.round((s.rework_menit / 60) * 10) / 10,
      aw_aktif_jam: Math.round((s.aw_aktif_menit / 60) * 10) / 10,
      aw_idle_jam: Math.round((s.aw_idle_menit / 60) * 10) / 10,
      utilisasi_pct: util,
      status_kapasitas: capacityLabel_(util),
    };
  });

  const totalJam = Math.round((totalMenit / 60) * 10) / 10;
  const staffCount = staffList.length || 1;
  const teamCap = Math.round(staffCount * effMonth * 10) / 10;
  const reqFte = Math.round((totalJam / effMonth) * 100) / 100;
  const teamUtil = teamCap > 0 ? Math.round((totalJam / teamCap) * 1000) / 10 : 0;

  return {
    periode,
    cabang: scopeCabang,
    generated_at: nowIso_(),
    settings: {
      scheme_label: settings.scheme_label || '6 hari (7+5 jam)',
      gross_hours_week: grossWeek,
      allowance_pct: allowancePct,
      effective_hours_week: effWeek,
      effective_hours_month: effMonth,
      aw_pilot_active: String(settings.aw_pilot_active).toUpperCase() === 'TRUE',
      consent_version: settings.consent_version || 'v1.0-2026',
    },
    kpi: {
      total_logs: logs.length,
      total_days: Object.keys(distinctDays).length,
      staff_count: staffList.length,
      total_jam: totalJam,
      kapasitas_efektif_jam: teamCap,
      kebutuhan_fte: reqFte,
      utilisasi_pct: teamUtil,
      status_kapasitas: capacityLabel_(teamUtil),
      rumah_jam: Math.round(((perLokasi['Luar Jam (Rumah)'] || 0) / 60) * 10) / 10,
    },
    per_staff: staffList,
    per_category: Object.keys(perCat).map((k) => ({ label: k, jam: Math.round((perCat[k] / 60) * 10) / 10 })),
    split_pemicu: Object.keys(perPemicu).map((k) => ({ label: k, jam: Math.round((perPemicu[k] / 60) * 10) / 10 })),
    split_lokasi: Object.keys(perLokasi).map((k) => ({ label: k, jam: Math.round((perLokasi[k] / 60) * 10) / 10 })),
    aw_summary: {
      total_records: awRows.length,
      aktif_jam: Math.round((awTotalAktif / 60) * 10) / 10,
      idle_jam: Math.round((awTotalIdle / 60) * 10) / 10,
      per_app: Object.keys(awCat).map((k) => ({ label: k, jam: Math.round((awCat[k] / 60) * 10) / 10 })),
    },
  };
}

/* ---------- TRIGGERS (PASANG DARI MENU TRIGGERS APPS SCRIPT) ---------- */

/** Trigger tiap 15 menit: refresh ringkasan DASH_CACHE bila ada write baru */
function rebuildAllDashCaches() {
  const periode = Utilities.formatDate(new Date(), TZ, 'yyyy-MM');
  const cache = CacheService.getScriptCache();
  if (!cache.get('dirty_' + periode)) return;

  ['ALL', 'Cirebon', 'Malang'].forEach((cab) => {
    const key = `dash_${periode}_c_${cab}`;
    const built = buildDashboardObject_(periode, cab, '');
    upsertDashCacheSheet_(key, built);
    cachePutSafe_(cache, key, built, 180);
  });
  cache.remove('dirty_' + periode);
}

/** Trigger harian jam 02:00 WIB: hapus log mentah AW melewati retention_days (UU PDP) */
function purgeExpiredRawLogs() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    const settings = getSettingsMap_();
    const days = Math.max(7, Number(settings.retention_days) || 30);
    const cutoffMs = Date.now() - days * 86400000;
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.AW);
    const lastRow = sh.getLastRow();
    if (lastRow < 2) return;

    const lastCol = sh.getLastColumn();
    const all = sh.getRange(2, 1, lastRow - 1, lastCol).getValues();
    const kept = all.filter((r) => {
      const d = r[2] instanceof Date ? r[2].getTime() : new Date(String(r[2]) + 'T00:00:00+07:00').getTime();
      return isNaN(d) || d >= cutoffMs;
    });

    const removed = all.length - kept.length;
    if (removed > 0) {
      sh.getRange(2, 1, lastRow - 1, lastCol).clearContent();
      if (kept.length > 0) sh.getRange(2, 1, kept.length, lastCol).setValues(kept);
      appendAudit_('SYSTEM_TRIGGER', 'system', 'AUTO_PURGE_AW', SHEETS.AW, { removed, retention_days: days });
    }
  } finally {
    lock.releaseLock();
  }
}

/* ---------- HELPERS ---------- */

function requireSession_(token) {
  if (!token) return null;
  const raw = CacheService.getScriptCache().get('sess_' + String(token));
  return raw ? JSON.parse(raw) : null;
}

function getSettingsMap_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('settings_map_v1');
  if (hit) return JSON.parse(hit);
  const out = {};
  readRows_(SHEETS.SETTINGS).forEach((r) => { if (r[0]) out[String(r[0])] = String(r[1]); });
  cachePutSafe_(cache, 'settings_map_v1', out, 300);
  return out;
}

function readRows_(sheetName) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).getValues();
}

function keyExists_(sheetName, key) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
  if (!sh || sh.getLastRow() < 2) return false;
  const vals = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
  for (let i = vals.length - 1; i >= 0; i--) {
    if (String(vals[i][0]) === key) return true;
  }
  return false;
}

function readDashCacheSheet_(cacheKey) {
  const rows = readRows_(SHEETS.CACHE);
  const row = rows.find((r) => String(r[0]) === cacheKey);
  if (!row || !row[2]) return null;
  try { return JSON.parse(String(row[2])); } catch (_) { return null; }
}

function upsertDashCacheSheet_(cacheKey, obj) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.CACHE);
    const json = JSON.stringify(obj);
    if (json.length > 48000) return; // aman di bawah batas 50.000 karakter sel Sheets
    const lastRow = sh.getLastRow();
    if (lastRow >= 2) {
      const keys = sh.getRange(2, 1, lastRow - 1, 1).getValues();
      const idx = keys.findIndex((r) => String(r[0]) === cacheKey);
      if (idx !== -1) {
        sh.getRange(idx + 2, 1, 1, 3).setValues([[cacheKey, nowIso_(), json]]);
        return;
      }
    }
    sh.getRange(lastRow + 1, 1, 1, 3).setValues([[cacheKey, nowIso_(), json]]);
  } finally {
    lock.releaseLock();
  }
}

function invalidatePeriodCache_(periode, userId) {
  const cache = CacheService.getScriptCache();
  cache.put('dirty_' + periode, '1', 3600);
  cache.removeAll([
    `dash_${periode}_c_ALL`,
    `dash_${periode}_c_Cirebon`,
    `dash_${periode}_c_Malang`,
    `dash_${periode}_u_${userId}`,
    `logs_${periode}_staff_Cirebon_${userId}`,
    `logs_${periode}_staff_Malang_${userId}`,
    `logs_${periode}_admin_hr_ALL_ALL`,
    `logs_${periode}_manager_Cirebon_ALL`,
    `logs_${periode}_manager_Malang_ALL`,
  ]);
}

function appendAudit_(actorId, role, action, target, meta) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEETS.AUDIT);
  sh.getRange(sh.getLastRow() + 1, 1, 1, 6).setValues([[
    nowIso_(), sanitizeCell_(actorId), sanitizeCell_(role), action, sanitizeCell_(target), JSON.stringify(meta || {}),
  ]]);
}

function cachePutSafe_(cache, key, obj, ttl) {
  try {
    const str = JSON.stringify(obj);
    if (str.length < 95000) cache.put(key, str, ttl);
  } catch (_) {}
}

function capacityLabel_(pct) {
  if (pct < 75) return 'Underload';
  if (pct <= 90) return 'Ideal / Sehat';
  if (pct <= 105) return 'Ketat / Rawan';
  return 'Overload Struktural';
}

function sanitizeCabang_(val) {
  const s = String(val || 'ALL');
  return ['ALL', 'Cirebon', 'Malang'].includes(s) ? s : 'ALL';
}

function sanitizeCell_(val) {
  const s = String(val == null ? '' : val);
  return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
}

function hashSha256_(input) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, input, Utilities.Charset.UTF_8);
  return bytes.map((b) => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
}

function timingSafeEqual_(a, b) {
  const s1 = String(a || '');
  const s2 = String(b || '');
  if (!s1 || !s2) return false;
  let diff = s1.length ^ s2.length;
  const max = Math.max(s1.length, s2.length);
  for (let i = 0; i < max; i++) {
    diff |= (s1.charCodeAt(i) || 0) ^ (s2.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function toIsoDate_(val) {
  if (val instanceof Date) return Utilities.formatDate(val, TZ, 'yyyy-MM-dd');
  return String(val || '').trim().slice(0, 10);
}

function toIsoTimestamp_(val) {
  if (val instanceof Date) return Utilities.formatDate(val, TZ, "yyyy-MM-dd'T'HH:mm:ss+07:00");
  return String(val || '');
}

function nowIso_() {
  return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd'T'HH:mm:ss+07:00");
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
