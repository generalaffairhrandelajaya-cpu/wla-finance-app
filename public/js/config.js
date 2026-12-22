window.WLA_CONFIG = {
  API_URL: '/api/gas',
  CATEGORIES: [
    'Collplan & Rekonsiliasi',
    'Laporan Harian & Closing',
    'Open Blokir & Interupsi',
    'Invoice & Tagihan',
    'Koordinasi, Coaching & Backup',
  ],
  TRIGGERS: ['Rutin', 'Interupsi', 'Ad-hoc', 'Rework'],
  LOCATIONS: ['Jam Kantor', 'Luar Jam (Rumah)'],
  TTL_DASH_MS: 120000,   // 2 menit SWR cache dashboard
  TTL_LOGS_MS: 60000,    // 1 menit SWR cache log
};
