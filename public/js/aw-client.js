window.WLA_AW = (() => {
  const wibFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' });

  function classifyApp(appName) {
    const a = String(appName || '').toLowerCase();
    if (/excel|sheets|calc|libreoffice|wps/.test(a)) return 'Spreadsheet';
    if (/accurate|jurnal|zahir|sap|odoo|erp|bca|bni|mandiri|finance|bank/.test(a)) return 'ERP/Finance';
    if (/whatsapp|telegram|slack|teams|zoom|meet|outlook|thunderbird|gmail|mail/.test(a)) return 'Komunikasi';
    if (/chrome|edge|firefox|brave|opera|safari/.test(a)) return 'Browser-Umum';
    return 'Lainnya';
  }

  function toWibDate(ts) {
    const d = new Date(ts);
    return isNaN(d.getTime()) ? '' : wibFmt.format(d);
  }

  /**
   * Menerima file ekspor JSON ActivityWatch.
   * title, url, dan payload sensitif LANGSUNG DIBUANG di RAM browser.
   */
  function aggregateExport(rawJson, startDate, endDate) {
    const buckets = rawJson && rawJson.buckets ? rawJson.buckets : { single: rawJson };
    const map = {};
    const idlePerDay = {};

    Object.values(buckets).forEach((bucket) => {
      if (!bucket) return;
      const bType = String(bucket.type || '').toLowerCase();
      const events = Array.isArray(bucket.events) ? bucket.events : (Array.isArray(bucket) ? bucket : []);

      events.forEach((ev) => {
        const tgl = toWibDate(ev.timestamp);
        if (!tgl) return;
        if (startDate && tgl < startDate) return;
        if (endDate && tgl > endDate) return;
        const durSec = Math.max(0, Number(ev.duration) || 0);
        if (durSec <= 0) return;

        const data = ev.data || {};
        // AFK watcher
        if (bType.includes('afk') || data.status === 'afk' || data.status === 'not-afk') {
          if (data.status === 'afk') {
            idlePerDay[tgl] = (idlePerDay[tgl] || 0) + durSec / 60;
          }
          return;
        }
        // Window watcher: hanya baca data.app; JANGAN sentuh data.title / data.url
        if (data.app) {
          const cat = classifyApp(data.app);
          const key = `${tgl}|${cat}`;
          if (!map[key]) map[key] = { tanggal: tgl, kategori_app: cat, durasi_aktif_menit: 0, durasi_idle_menit: 0 };
          map[key].durasi_aktif_menit += durSec / 60;
        }
      });
    });

    // Tempel total idle harian sekali di baris pertama tanggal terkait agar tidak hitung ganda
    const attachedDay = {};
    const items = Object.values(map)
      .sort((a, b) => a.tanggal.localeCompare(b.tanggal) || b.durasi_aktif_menit - a.durasi_aktif_menit)
      .map((row) => {
        const idle = !attachedDay[row.tanggal] ? Math.round((idlePerDay[row.tanggal] || 0) * 10) / 10 : 0;
        attachedDay[row.tanggal] = true;
        return {
          tanggal: row.tanggal,
          kategori_app: row.kategori_app,
          durasi_aktif_menit: Math.min(1440, Math.round(row.durasi_aktif_menit * 10) / 10),
          durasi_idle_menit: Math.min(1440, idle),
        };
      });

    return items.slice(0, 150);
  }

  /**
   * Opsional: tarik langsung dari localhost:5600 (hanya bekerja jika CORS ActivityWatch aktif
   * dan browser mengizinkan akses HTTPS ke localhost). Gunakan unggah JSON jika terblokir.
   */
  async function tryFetchLocalhost(daysBack = 7) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    try {
      const res = await fetch('http://localhost:5600/api/0/buckets/', { signal: ctrl.signal });
      if (!res.ok) throw new Error('ActivityWatch lokal tidak merespons.');
      const meta = await res.json();
      const end = new Date();
      const start = new Date(Date.now() - daysBack * 86400000);
      const qs = `start=${encodeURIComponent(start.toISOString())}&end=${encodeURIComponent(end.toISOString())}`;

      const buckets = {};
      for (const id of Object.keys(meta)) {
        if (id.includes('aw-watcher-window') || id.includes('aw-watcher-afk')) {
          const evRes = await fetch(`http://localhost:5600/api/0/buckets/${encodeURIComponent(id)}/events?${qs}`, { signal: ctrl.signal });
          if (evRes.ok) {
            buckets[id] = { type: meta[id].type, events: await evRes.json() };
          }
        }
      }
      return aggregateExport({ buckets }, toWibDate(start), toWibDate(end));
    } catch (_) {
      throw new Error('Tidak dapat membaca localhost:5600 langsung (CORS/HTTPS). Silakan ekspor file JSON dari ActivityWatch lalu unggah di form ini.');
    } finally {
      clearTimeout(timer);
    }
  }

  return { aggregateExport, tryFetchLocalhost };
})();
