window.WLA_API = (() => {
  const SESSION_KEY = 'wla_session_v1';
  const QUEUE_KEY = 'wla_offline_queue_v1';
  const inFlight = new Map();

  function getSession() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (_) { return null; }
  }
  function setSession(sess) {
    if (sess) localStorage.setItem(SESSION_KEY, JSON.stringify(sess));
    else localStorage.removeItem(SESSION_KEY);
  }
  function clearUserCaches() {
    Object.keys(localStorage).forEach((k) => {
      if (k.startsWith('wla_swr_')) localStorage.removeItem(k);
    });
  }

  function uuid() {
    return (crypto.randomUUID ? crypto.randomUUID() : 'k-' + Date.now() + '-' + Math.random().toString(36).slice(2));
  }

  async function call(action, payload = {}, opts = {}) {
    const sess = getSession();
    const res = await fetch(WLA_CONFIG.API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action,
        token: opts.noAuth ? '' : (sess ? sess.token : ''),
        payload,
      }),
    });
    const json = await res.json().catch(() => ({ ok: false, error: 'Respons tidak valid.' }));
    if (res.status === 401 && !opts.noAuth) {
      setSession(null);
      clearUserCaches();
      window.dispatchEvent(new CustomEvent('wla:unauthorized'));
    }
    if (!res.ok || !json.ok) {
      const err = new Error(json.error || 'Permintaan gagal.');
      err.status = res.status;
      throw err;
    }
    return json.data;
  }

  /**
   * Stale-While-Revalidate:
   * Tampilkan data lokal seketika (<20ms), lalu perbarui di latar belakang jika stale.
   */
  async function swr(cacheName, action, payload, { ttlMs = 120000, force = false, onUpdate } = {}) {
    const sess = getSession();
    const userScope = sess ? sess.user.user_id : 'anon';
    const key = `wla_swr_${userScope}_${cacheName}`;

    let cached = null;
    try { cached = JSON.parse(localStorage.getItem(key) || 'null'); } catch (_) {}

    const isFresh = cached && (Date.now() - cached.ts < ttlMs);
    if (cached && onUpdate) {
      onUpdate(cached.data, { fromCache: true, stale: !isFresh });
    }
    if (isFresh && !force) return cached.data;

    if (inFlight.has(key)) return inFlight.get(key);
    const reqPromise = call(action, payload)
      .then((fresh) => {
        try { localStorage.setItem(key, JSON.stringify({ ts: Date.now(), data: fresh })); } catch (_) {}
        if (onUpdate) onUpdate(fresh, { fromCache: false, stale: false });
        return fresh;
      })
      .finally(() => inFlight.delete(key));

    inFlight.set(key, reqPromise);
    return reqPromise;
  }

  function invalidatePrefix(prefix) {
    const sess = getSession();
    const userScope = sess ? sess.user.user_id : 'anon';
    const full = `wla_swr_${userScope}_${prefix}`;
    Object.keys(localStorage).forEach((k) => {
      if (k.startsWith(full)) localStorage.removeItem(k);
    });
  }

  function getQueue() {
    try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); } catch (_) { return []; }
  }
  function pushQueue(payload) {
    const q = getQueue();
    q.push(payload);
    localStorage.setItem(QUEUE_KEY, JSON.stringify(q));
  }
  async function flushQueue() {
    const q = getQueue();
    if (!q.length) return { sent: 0, remaining: 0 };
    const remaining = [];
    let sent = 0;
    for (const item of q) {
      try {
        await call('add_time_log', item);
        sent++;
      } catch (e) {
        if (!e.status || e.status >= 500) remaining.push(item);
      }
    }
    localStorage.setItem(QUEUE_KEY, JSON.stringify(remaining));
    if (sent > 0) invalidatePrefix('dash_');
    if (sent > 0) invalidatePrefix('logs_');
    return { sent, remaining: remaining.length };
  }

  return { getSession, setSession, clearUserCaches, uuid, call, swr, invalidatePrefix, getQueue, pushQueue, flushQueue };
})();
