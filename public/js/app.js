(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));

  let state = { tab: 'dashboard', periode: currentMonthWib(), cabang: 'ALL', awItems: [] };

  function currentMonthWib() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date()).slice(0, 7);
  }
  function todayWib() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
  }
  function toast(msg, ms = 3200) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add('hidden'), ms);
  }
  function pillClass(status) {
    if (status === 'Ideal / Sehat') return 'pill pill-ok';
    if (status === 'Overload Struktural') return 'pill pill-over';
    return 'pill pill-warn';
  }

  function initSelects() {
    $('logKategori').innerHTML = WLA_CONFIG.CATEGORIES.map((c) => `<option>${esc(c)}</option>`).join('');
    $('logPemicu').innerHTML = WLA_CONFIG.TRIGGERS.map((c) => `<option>${esc(c)}</option>`).join('');
    $('logLokasi').innerHTML = WLA_CONFIG.LOCATIONS.map((c) => `<option>${esc(c)}</option>`).join('');
    $('logTanggal').value = todayWib();
    $('filterPeriode').value = state.periode;
  }

  async function loadLoginUsers() {
    try {
      const users = await WLA_API.call('get_login_users', {}, { noAuth: true });
      $('loginUser').innerHTML = '<option value="">Pilih nama kamu...</option>' +
        users.map((u) => `<option value="${esc(u.user_id)}">${esc(u.nama)} (${esc(u.cabang)})</option>`).join('');
    } catch (err) {
      $('loginUser').innerHTML = `<option value="">Gagal memuat: ${esc(err.message)}</option>`;
    }
  }

  function showApp() {
    const sess = WLA_API.getSession();
    if (!sess) {
      $('loginView').classList.remove('hidden');
      $('appView').classList.add('hidden');
      loadLoginUsers();
      return;
    }
    $('loginView').classList.add('hidden');
    $('appView').classList.remove('hidden');
    $('userMeta').textContent = `${sess.user.nama} • ${sess.user.role.toUpperCase()} • ${sess.user.cabang}`;

    const canPickBranch = sess.user.role === 'admin_hr' || (sess.user.role === 'manager' && sess.user.cabang === 'ALL');
    $('filterCabang').classList.toggle('hidden', !canPickBranch);
    state.cabang = canPickBranch ? $('filterCabang').value : sess.user.cabang;

    updateQueueBadge();
    loadActiveTab(false);
  }

  function updateQueueBadge() {
    const n = WLA_API.getQueue().length;
    const btn = $('btnFlushQueue');
    btn.classList.toggle('hidden', n === 0);
    btn.textContent = `Sinkron Antrean (${n})`;
  }

  function loadActiveTab(force = false) {
    if (state.tab === 'dashboard') loadDashboard(force);
    else loadLogs(force);
  }

  function loadDashboard(force) {
    const key = `dash_${state.periode}_${state.cabang}`;
    $('cacheBadge').textContent = 'Memuat ringkasan...';
    WLA_API.swr(key, 'get_dashboard', { periode: state.periode, cabang: state.cabang, force }, {
      ttlMs: WLA_CONFIG.TTL_DASH_MS,
      force,
      onUpdate(data, meta) {
        renderDashboard(data);
        $('cacheBadge').textContent = meta.fromCache
          ? (meta.stale ? 'Tampil dari cache lokal — memperbarui di latar belakang...' : 'Tampil cepat dari cache lokal.')
          : `Data mutakhir (${data.settings.scheme_label}, efektif ${data.settings.effective_hours_month} jam/bln/org).`;
      },
    }).catch((err) => {
      $('cacheBadge').textContent = 'Gagal memperbarui: ' + err.message;
    });
  }

  function loadLogs(force) {
    const sess = WLA_API.getSession();
    const isElevated = sess && (sess.user.role === 'admin_hr' || sess.user.role === 'manager');
    const key = `logs_${state.periode}_${isElevated ? 'all' : 'self'}`;
    WLA_API.swr(key, 'get_my_logs', { periode: state.periode, all: isElevated, force }, {
      ttlMs: WLA_CONFIG.TTL_LOGS_MS,
      force,
      onUpdate(rows) { renderLogs(rows); },
    }).catch((err) => toast('Gagal memuat log: ' + err.message));
  }

  function renderBars(elId, items, unit = 'jam') {
    const max = Math.max(1, ...items.map((i) => i.jam || 0));
    const hasData = items.some((i) => (i.jam || 0) > 0);
    if (!hasData) {
      $(elId).innerHTML = '<div class="empty">Belum ada data tercatat pada periode ini.</div>';
      return;
    }
    $(elId).innerHTML = items.map((i) => {
      const pct = Math.min(100, Math.round(((i.jam || 0) / max) * 100));
      return `<div class="bar-row">
        <div class="bar-meta"><span>${esc(i.label)}</span><strong>${i.jam} ${unit}</strong></div>
        <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
      </div>`;
    }).join('');
  }

  function renderDashboard(d) {
    const k = d.kpi;
    $('kpiGrid').innerHTML = [
      ['Total Beban Tercatat', `${k.total_jam} jam`, `${k.total_logs} entri • ${k.total_days} hari aktif`],
      ['Kapasitas Efektif', `${k.kapasitas_efektif_jam} jam`, `${k.staff_count} staf × ${d.settings.effective_hours_month} jam`],
      ['Kebutuhan FTE', `${k.kebutuhan_fte} FTE`, `Skema ${d.settings.scheme_label}`],
      ['Utilisasi Periode', `${k.utilisasi_pct}%`, k.status_kapasitas],
      ['Kerja di Luar Jam', `${k.rumah_jam} jam`, 'Indikator beban terbawa pulang'],
    ].map(([l, v, s]) => `<div class="kpi"><div class="kpi-label">${esc(l)}</div><div class="kpi-val">${esc(v)}</div><div class="kpi-sub">${esc(s)}</div></div>`).join('');

    renderBars('chartCategory', d.per_category);
    renderBars('chartPemicu', d.split_pemicu);
    renderBars('chartLokasi', d.split_lokasi);
    renderBars('chartAw', d.aw_summary.per_app);

    $('awStatusBadge').textContent = `AW Aktif: ${d.aw_summary.aktif_jam} jam • Idle: ${d.aw_summary.idle_jam} jam (${d.aw_summary.total_records} baris)`;
    $('staffTableBody').innerHTML = d.per_staff.length === 0
      ? '<tr><td colspan="10" class="empty">Belum ada staf aktif atau log pada filter ini.</td></tr>'
      : d.per_staff.map((s) => `<tr>
          <td><strong>${esc(s.nama)}</strong></td>
          <td>${esc(s.cabang)}</td>
          <td>${s.total_jam}</td>
          <td>${s.rumah_jam}</td>
          <td>${s.interupsi_jam}</td>
          <td>${s.rework_jam}</td>
          <td>${s.aw_aktif_jam}</td>
          <td>${s.aw_idle_jam}</td>
          <td>${s.utilisasi_pct}%</td>
          <td><span class="${pillClass(s.status_kapasitas)}">${esc(s.status_kapasitas)}</span></td>
        </tr>`).join('');
  }

  function renderLogs(rows) {
    $('logsCount').textContent = `${rows.length} baris terbaru`;
    $('logsTableBody').innerHTML = rows.length === 0
      ? '<tr><td colspan="9" class="empty">Belum ada Time Log untuk periode ini.</td></tr>'
      : rows.map((r) => `<tr>
          <td>${esc(r.tanggal)}</td>
          <td>${esc(r.nama)}</td>
          <td>${esc(r.kategori)}</td>
          <td>${esc(r.aktivitas)}</td>
          <td>${esc(r.pemicu)}</td>
          <td>${r.volume}</td>
          <td><strong>${r.durasi_menit}</strong></td>
          <td>${esc(r.lokasi)}</td>
          <td>${esc(r.kendala)}</td>
        </tr>`).join('');
  }

  function syncAwModalConsent() {
    const sess = WLA_API.getSession();
    const hasConsent = sess && Boolean(sess.user.consent_at);
    $('consentBox').classList.toggle('hidden', hasConsent);
    $('awUploadArea').classList.toggle('hidden', !hasConsent);
  }

  function showAwPreview(items) {
    state.awItems = items;
    const box = $('awPreview');
    if (!items.length) {
      box.classList.remove('hidden');
      box.textContent = 'Tidak ada baris aplikasi valid dalam rentang tanggal tersebut.';
      $('btnSendAw').disabled = true;
      return;
    }
    box.classList.remove('hidden');
    box.innerHTML = `<strong>${items.length} baris ringkasan siap dikirim (tanpa judul/URL):</strong><br>` +
      items.slice(0, 12).map((i) => `${esc(i.tanggal)} • ${esc(i.kategori_app)} • aktif ${i.durasi_aktif_menit} mnt • idle ${i.durasi_idle_menit} mnt`).join('<br>') +
      (items.length > 12 ? `<br>... dan ${items.length - 12} baris lainnya.` : '');
    $('btnSendAw').disabled = false;
  }

  /* ---------- EVENTS ---------- */

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('btnLogin');
    btn.disabled = true;
    try {
      const res = await WLA_API.call('login', {
        user_id: $('loginUser').value,
        pin: $('loginPin').value,
      }, { noAuth: true });
      WLA_API.setSession(res);
      $('loginPin').value = '';
      showApp();
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  $('btnLogout').addEventListener('click', async () => {
    try { await WLA_API.call('logout'); } catch (_) {}
    WLA_API.setSession(null);
    WLA_API.clearUserCaches();
    showApp();
  });

  window.addEventListener('wla:unauthorized', () => {
    toast('Sesi berakhir, silakan masuk kembali.');
    showApp();
  });

  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
      btn.classList.add('active');
      state.tab = btn.dataset.tab;
      $('tabDashboard').classList.toggle('hidden', state.tab !== 'dashboard');
      $('tabLogs').classList.toggle('hidden', state.tab !== 'logs');
      loadActiveTab(false);
    });
  });

  $('filterPeriode').addEventListener('change', (e) => {
    state.periode = e.target.value || currentMonthWib();
    loadActiveTab(false);
  });
  $('filterCabang').addEventListener('change', (e) => {
    state.cabang = e.target.value;
    loadActiveTab(false);
  });
  $('btnRefresh').addEventListener('click', () => loadActiveTab(true));

  $('btnOpenLog').addEventListener('click', () => $('modalLog').classList.remove('hidden'));
  $('btnOpenAw').addEventListener('click', () => {
    syncAwModalConsent();
    $('modalAw').classList.remove('hidden');
  });
  document.querySelectorAll('[data-close]').forEach((b) => {
    b.addEventListener('click', () => $(b.dataset.close).classList.add('hidden'));
  });

  $('logForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      idempotency_key: WLA_API.uuid(),
      tanggal: $('logTanggal').value,
      kategori: $('logKategori').value,
      aktivitas: $('logAktivitas').value.trim(),
      pemicu: $('logPemicu').value,
      volume: Number($('logVolume').value) || 0,
      durasi_menit: Number($('logDurasi').value) || 0,
      lokasi: $('logLokasi').value,
      kendala: $('logKendala').value.trim(),
    };
    const btn = $('btnSaveLog');
    btn.disabled = true;
    try {
      await WLA_API.call('add_time_log', payload);
      WLA_API.invalidatePrefix('dash_');
      WLA_API.invalidatePrefix('logs_');
      $('logAktivitas').value = '';
      $('logDurasi').value = '';
      $('logKendala').value = '';
      $('modalLog').classList.add('hidden');
      toast('Time Log tersimpan.');
      loadActiveTab(true);
    } catch (err) {
      if (!err.status || err.status >= 500) {
        WLA_API.pushQueue(payload);
        updateQueueBadge();
        $('modalLog').classList.add('hidden');
        toast('Koneksi terganggu — log disimpan ke antrean offline.');
      } else {
        toast(err.message);
      }
    } finally {
      btn.disabled = false;
    }
  });

  $('btnFlushQueue').addEventListener('click', async () => {
    const res = await WLA_API.flushQueue();
    updateQueueBadge();
    toast(`Terkirim ${res.sent} antrean. Sisa: ${res.remaining}.`);
    if (res.sent > 0) loadActiveTab(true);
  });

  $('btnSubmitConsent').addEventListener('click', async () => {
    if (!$('chkConsent').checked) return toast('Centang kotak persetujuan terlebih dahulu.');
    try {
      const res = await WLA_API.call('record_consent', { agreed: true });
      const sess = WLA_API.getSession();
      sess.user.consent_at = res.consent_at;
      sess.user.consent_version = res.consent_version;
      WLA_API.setSession(sess);
      syncAwModalConsent();
      toast('Persetujuan UU PDP tercatat.');
    } catch (err) {
      toast(err.message);
    }
  });

  $('awFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const raw = JSON.parse(await file.text());
      const items = WLA_AW.aggregateExport(raw, $('awStart').value, $('awEnd').value);
      showAwPreview(items);
    } catch (_) {
      toast('File JSON ActivityWatch tidak valid.');
    }
  });

  $('btnTryLocalAw').addEventListener('click', async () => {
    try {
      const items = await WLA_AW.tryFetchLocalhost(7);
      showAwPreview(items);
    } catch (err) {
      toast(err.message, 5000);
    }
  });

  $('btnSendAw').addEventListener('click', async () => {
    if (!state.awItems.length) return;
    $('btnSendAw').disabled = true;
    try {
      const res = await WLA_API.call('upload_aw_summary', {
        idempotency_key: WLA_API.uuid(),
        items: state.awItems,
      });
      WLA_API.invalidatePrefix('dash_');
      state.awItems = [];
      $('awFile').value = '';
      $('awPreview').classList.add('hidden');
      $('modalAw').classList.add('hidden');
      toast(`Ringkasan tersimpan (${res.count} baris).`);
      loadActiveTab(true);
    } catch (err) {
      toast(err.message);
    } finally {
      $('btnSendAw').disabled = false;
    }
  });

  initSelects();
  showApp();
})();
