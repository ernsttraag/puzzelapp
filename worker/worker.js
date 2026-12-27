// Puzzelapp scan-server (Cloudflare Worker).
// Leest foto's van puzzels met Claude, zonder dat de API-sleutel ooit in de browser komt.
//
// Instellingen in Cloudflare (Worker → Settings → Variables and Secrets):
//   ANTHROPIC_API_KEY  (Secret)  je sleutel uit de Anthropic Console
//   ALLOWED_EMAILS     (Text)    wie mag scannen:
//                                  adressen met komma's ertussen = alleen die mensen
//                                  *         = iedereen die is ingelogd (Google of e-mail)
//                                  iedereen  = ook mensen zonder account
//   FIREBASE_PROJECT   (Text)    puzzelapp-601a5
//   ALLOWED_ORIGINS    (Text)    optioneel, standaard https://ernsttraag.github.io
//   DAILY_LIMIT        (Text)    optioneel, aantal leesstappen per persoon per dag (standaard 60, ± 8 puzzels)
//   TOTAL_LIMIT        (Text)    optioneel, aantal leesstappen per dag voor iedereen samen (standaard 120)
//   MODEL              (Text)    optioneel, standaard claude-sonnet-5-5
// Binding (Worker → Settings → Bindings → KV namespace): QUOTA

const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
let jwks = null, jwksAt = 0;

export default {
  async fetch(req, env) {
    const origins = (env.ALLOWED_ORIGINS || 'https://ernsttraag.github.io').split(',').map(s => s.trim()).filter(Boolean);
    const origin = req.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': origins.includes(origin) ? origin : origins[0],
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
    const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!origins.includes(origin)) return json({ error: 'origin' }, 403);

    const url = new URL(req.url);
    let user;
    try { user = await verifyToken((req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, ''), env.FIREBASE_PROJECT); }
    catch (e) { return json({ error: 'auth', detail: String(e.message || e) }, 401); }

    const allowed = (env.ALLOWED_EMAILS || '').toLowerCase().split(/[\s,;]+/).filter(Boolean);
    const email = (user.email || '').toLowerCase();
    const known = !!email && user.email_verified === true;
    const ok = allowed.includes('iedereen') || (known && (allowed.includes('*') || allowed.includes(email)));
    const limit = Math.max(1, parseInt(env.DAILY_LIMIT || '60', 10) || 60);
    const day = new Date().toISOString().slice(0, 10);
    const qkey = 'q:' + user.sub + ':' + day;
    const used = env.QUOTA ? parseInt(await env.QUOTA.get(qkey) || '0', 10) : 0;
    const totalLimit = Math.max(1, parseInt(env.TOTAL_LIMIT || '120', 10) || 120), tkey = 'total:' + day;
    const total = env.QUOTA ? parseInt(await env.QUOTA.get(tkey) || '0', 10) : 0;
    const left = Math.max(0, Math.min(limit - used, totalLimit - total));

    if (url.pathname === '/status') return json({ allowed: ok, email, anonymous: !email, used, limit, left, ready: !!(env.ANTHROPIC_API_KEY && env.QUOTA) });

    if (url.pathname !== '/scan' || req.method !== 'POST') return json({ error: 'not_found' }, 404);
    if (!ok) return json({ error: 'not_allowed', email }, 403);
    if (!env.QUOTA) return json({ error: 'setup', detail: 'KV-binding QUOTA ontbreekt' }, 500);
    if (!env.ANTHROPIC_API_KEY) return json({ error: 'setup', detail: 'ANTHROPIC_API_KEY ontbreekt' }, 500);
    if (left <= 0) return json({ error: 'quota', used, limit, total: used < limit }, 429);

    let body;
    try { body = await req.json(); } catch (e) { return json({ error: 'bad_request' }, 400); }
    const messages = cleanMessages(body.messages);
    if (!messages) return json({ error: 'bad_request' }, 400);
    await env.QUOTA.put(qkey, String(used + 1), { expirationTtl: 2 * 86400 });
    try { await env.QUOTA.put(tkey, String(total + 1), { expirationTtl: 2 * 86400 }); } catch (e) { /* twee scans in dezelfde seconde */ }

    const up = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: env.MODEL || 'claude-sonnet-5-5',
        max_tokens: Math.min(16000, Math.max(256, parseInt(body.max_tokens, 10) || 8000)),
        messages,
        stream: true,
      }),
    });
    if (!up.ok) {
      const t = await up.text();
      return json({ error: 'upstream', status: up.status, detail: t.slice(0, 500) }, up.status === 429 || up.status === 529 ? 429 : 502);
    }
    return new Response(up.body, { headers: { ...cors, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' } });
  },
};

// Alleen tekst en afbeeldingen doorlaten: geen tools, geen andere modellen of instellingen.
function cleanMessages(list) {
  if (!Array.isArray(list) || !list.length || list.length > 6) return null;
  const out = [];
  let images = 0;
  for (const m of list) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) return null;
    const parts = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
    if (!Array.isArray(parts)) return null;
    const content = [];
    for (const p of parts) {
      if (p && p.type === 'text' && typeof p.text === 'string' && p.text.length <= 60000) content.push({ type: 'text', text: p.text });
      else if (p && p.type === 'image' && m.role === 'user' && p.source && p.source.type === 'base64' && /^image\/(jpeg|png|webp)$/.test(p.source.media_type) && typeof p.source.data === 'string' && p.source.data.length < 7_000_000) {
        if (++images > 6) return null;
        content.push({ type: 'image', source: { type: 'base64', media_type: p.source.media_type, data: p.source.data } });
      } else return null;
    }
    if (!content.length) return null;
    out.push({ role: m.role, content });
  }
  return out;
}

// Firebase-inlogbewijs (ID token) controleren met de openbare sleutels van Google.
async function verifyToken(token, project) {
  if (!project) throw new Error('FIREBASE_PROJECT ontbreekt');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('geen token');
  const dec = s => JSON.parse(new TextDecoder().decode(b64u(s)));
  const head = dec(parts[0]), pay = dec(parts[1]);
  if (head.alg !== 'RS256' || !head.kid) throw new Error('alg');
  const now = Math.floor(Date.now() / 1000);
  if (pay.aud !== project || pay.iss !== 'https://securetoken.google.com/' + project) throw new Error('project');
  if (!pay.sub || pay.exp < now || pay.iat > now + 300) throw new Error('verlopen');
  let jwk = (await keys(false)).find(k => k.kid === head.kid);
  if (!jwk) jwk = (await keys(true)).find(k => k.kid === head.kid);
  if (!jwk) throw new Error('sleutel');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const good = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64u(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
  if (!good) throw new Error('handtekening');
  return pay;
}
async function keys(force) {
  if (!force && jwks && Date.now() - jwksAt < 3600e3) return jwks;
  const r = await fetch(JWKS_URL);
  jwks = (await r.json()).keys || []; jwksAt = Date.now();
  return jwks;
}
function b64u(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '=';
  return Uint8Array.from(atob(s), c => c.charCodeAt(0));
}
