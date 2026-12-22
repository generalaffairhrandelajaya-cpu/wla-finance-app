const ALLOWED_ACTIONS = new Set([
  'get_login_users',
  'login',
  'logout',
  'record_consent',
  'get_dashboard',
  'get_my_logs',
  'add_time_log',
  'upload_aw_summary',
]);

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const allowedOrigins = (process.env.ALLOWED_ORIGIN || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const origin = req.headers.origin;
  if (origin && allowedOrigins.length > 0 && !allowedOrigins.includes(origin)) {
    return res.status(403).json({ ok: false, error: 'Origin tidak diizinkan.' });
  }

  if (req.method === 'OPTIONS') {
    if (origin && (allowedOrigins.length === 0 || allowedOrigins.includes(origin))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    }
    return res.status(204).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Gunakan metode POST.' });
  }

  const gasUrl = process.env.GAS_WEBAPP_URL;
  const apiSecret = process.env.GAS_API_SECRET;
  if (!gasUrl || !apiSecret) {
    return res.status(500).json({ ok: false, error: 'Environment variable Vercel belum lengkap.' });
  }

  const body = typeof req.body === 'string' ? safeJson(req.body) : req.body || {};
  if (Buffer.byteLength(JSON.stringify(body), 'utf8') > 150000) {
    return res.status(413).json({ ok: false, error: 'Payload terlalu besar (maks 150 KB).' });
  }

  if (!ALLOWED_ACTIONS.has(body.action)) {
    return res.status(400).json({ ok: false, error: 'Action tidak diizinkan.' });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);

  try {
    const upstream = await fetch(gasUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      redirect: 'follow',
      signal: controller.signal,
      body: JSON.stringify({
        apiSecret,
        action: body.action,
        token: body.token || '',
        payload: body.payload || {},
      }),
    });

    const text = await upstream.text();
    const json = safeJson(text);
    if (!json) {
      return res.status(502).json({ ok: false, error: 'Respons Apps Script bukan JSON valid.' });
    }
    return res.status(json.status || 200).json(json);
  } catch (err) {
    const isTimeout = err.name === 'AbortError';
    return res.status(isTimeout ? 504 : 502).json({
      ok: false,
      error: isTimeout ? 'Koneksi ke Google Sheets melebihi batas waktu.' : 'Gagal menghubungi backend.',
    });
  } finally {
    clearTimeout(timeout);
  }
}

function safeJson(str) {
  try { return JSON.parse(str); } catch (_) { return null; }
}
