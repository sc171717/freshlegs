// Fresh Legs notifications. Every hour this looks at who wants a ping now and sends an empty one.
// Kept per phone: its push address, time zone, chosen hour, which reminders are on, and the date of the last check-in.
// Never steps, soreness or names. The words of a notification are written on the phone itself.
const ORIGINS = ['https://sc171717.github.io'], MAX = 40;
const HOSTS = [/^fcm\.googleapis\.com$/, /^(.+\.)?push\.apple\.com$/, /^(.+\.)?push\.services\.mozilla\.com$/, /^(.+\.)?notify\.windows\.com$/];
const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''), txt = s => new TextEncoder().encode(s);
const id = async e => 's:' + b64(await crypto.subtle.digest('SHA-256', txt(e)));

// the key pair that proves a ping comes from this server. Made once, on first use.
async function keys(env) {
  let k = await env.KV.get('vapid', 'json');
  if (!k) { const p = await crypto.subtle.generateKey({name: 'ECDSA', namedCurve: 'P-256'}, true, ['sign', 'verify']); k = {pub: b64(await crypto.subtle.exportKey('raw', p.publicKey)), jwk: await crypto.subtle.exportKey('jwk', p.privateKey)}; await env.KV.put('vapid', JSON.stringify(k)); }
  return k;
}
async function sender(env) {
  const k = await keys(env), key = await crypto.subtle.importKey('jwk', k.jwk, {name: 'ECDSA', namedCurve: 'P-256'}, false, ['sign']), made = {};
  return async (endpoint, ttl) => {
    const aud = new URL(endpoint).origin; if (!made[aud]) { const h = b64(txt('{"typ":"JWT","alg":"ES256"}')) + '.' + b64(txt(JSON.stringify({aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: ORIGINS[0] + '/freshlegs/'}))); made[aud] = h + '.' + b64(await crypto.subtle.sign({name: 'ECDSA', hash: 'SHA-256'}, key, txt(h))); }
    const r = await fetch(endpoint, {method: 'POST', headers: {TTL: String(ttl), Urgency: 'normal', Authorization: 'vapid t=' + made[aud] + ', k=' + k.pub}}); return r.status;
  };
}
// what the clock says where the phone is
export function local(tz, now) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', weekday: 'short'}).formatToParts(now).map(x => [x.type, x.value]));
  return {date: p.year + '-' + p.month + '-' + p.day, hour: +p.hour, day: +p.day, sun: p.weekday === 'Sun'};
}
const gap = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
// should this phone get a ping now? One a day at most, except the 1st and the 15th at 10 in the morning.
export function due(s, now) {
  const L = local(s.tz, now), idle = gap(s.last || s.since, L.date);
  if (L.hour === 10 && ((L.day === 1 && s.on.m) || (L.day === 15 && s.on.b)) && idle < 45) return L.date + 'm';
  if (L.hour === s.h) { if (L.sun && s.on.w && idle < 30) return L.date + 'e'; if (s.on.d && s.last !== L.date && idle < 7) return L.date + 'e'; }
  return null;
}
export default {
  async fetch(req, env) {
    const o = req.headers.get('Origin'), allow = [...ORIGINS, ...(env.DEV_ORIGIN ? [env.DEV_ORIGIN] : [])], head = {'Access-Control-Allow-Origin': allow.includes(o) ? o : ORIGINS[0], 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Max-Age': '86400', Vary: 'Origin', 'content-type': 'application/json'}, out = (b, status = 200) => new Response(JSON.stringify(b), {status, headers: head}), path = new URL(req.url).pathname;
    if (req.method === 'OPTIONS') return new Response(null, {headers: head});
    if (req.method === 'GET') return path === '/key' ? out({key: (await keys(env)).pub}) : path === '/' ? out({ok: true, app: 'Fresh Legs notifications'}) : out({error: 'not found'}, 404);
    if (req.method !== 'POST' || !allow.includes(o)) return out({error: 'no'}, 403);
    let b; try { const t = await req.text(); if (t.length > 3000) throw 0; b = JSON.parse(t); } catch (e) { return out({error: 'bad'}, 400); }
    let u; try { u = new URL(b.endpoint); } catch (e) { return out({error: 'bad'}, 400); } if (!(env.DEV_HOST && u.host === env.DEV_HOST) && (u.protocol !== 'https:' || !HOSTS.some(h => h.test(u.hostname)))) return out({error: 'bad'}, 400);
    const k = await id(b.endpoint), was = await env.KV.get(k, 'json'), now = new Date();
    if (path === '/off') { await env.KV.delete(k); return out({ok: true}); }
    if (path === '/test') { if (!was) return out({error: 'unknown'}, 404); if (was.t && Date.now() - was.t < 20000) return out({error: 'wait'}, 429); await env.KV.put(k, JSON.stringify({...was, t: Date.now()})); return out({status: await (await sender(env))(b.endpoint, 60)}); }
    if (path === '/sub') {
      try { local(b.tz, now); } catch (e) { return out({error: 'bad'}, 400); } const day = x => typeof x === 'string' && /^\d{4}-\d\d-\d\d$/.test(x) ? x : null, on = b.on || {};
      if (!was) { const n = (await env.KV.list({prefix: 's:', limit: MAX + 1})).keys.length; if (n >= MAX) return out({error: 'full'}, 507); }
      if (b.old && b.old !== b.endpoint) await env.KV.delete(await id(String(b.old)));
      const s = {e: b.endpoint, tz: b.tz, h: Math.min(23, Math.max(17, Math.round(+b.h) || 21)), on: {d: !!on.d, w: !!on.w, m: !!on.m, b: !!on.b}, last: day(b.last), since: was ? was.since : local(b.tz, now).date, s: was ? was.s : null}; await env.KV.put(k, JSON.stringify(s)); return out({ok: true, key: (await keys(env)).pub});
    }
    return out({error: 'not found'}, 404);
  },
  async scheduled(ev, env) {
    const now = new Date(ev.scheduledTime || Date.now()), L = (await env.KV.list({prefix: 's:', limit: MAX})).keys; let send = null;
    for (const {name} of L) {
      const s = await env.KV.get(name, 'json'); if (!s) continue; let d = null; try { d = due(s, now); } catch (e) {} if (!d || s.s === d) continue; send = send || await sender(env);
      let st = 0; try { st = await send(s.e, 3 * 3600); } catch (e) {} if (st === 404 || st === 410) await env.KV.delete(name); else if (st >= 200 && st < 300) await env.KV.put(name, JSON.stringify({...s, s: d}));
    }
  }
};
