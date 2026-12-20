import { DICT } from './i18n.js';
import { initL2L } from './l2l.js';
import { initBlakfire } from './blakfire.js';

const MEMPOOL = 'https://mempool.kilombino.com';
const $app = document.getElementById('app');

// ---------- i18n ----------
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};
let lang = new URLSearchParams(location.search).get('lang') || store.get('nodex.lang') || 'en';
if (!DICT[lang]) lang = 'en';
const t = (k, vars = {}) => (DICT[lang][k] ?? DICT.es[k] ?? k).replace(/\{(\w+)\}/g, (_, v) => vars[v] ?? '');
const loc = () => (lang === 'es' ? 'es-ES' : 'en-GB');

function applyStatic() {
  document.documentElement.lang = lang;
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  document.querySelectorAll('[data-i18n-ph]').forEach((el) => { el.placeholder = t(el.dataset.i18nPh); });
  document.getElementById('lang').textContent = lang === 'es' ? 'EN' : 'ES';
}

// ---------- formatting ----------
const hexColor = (c) => (/^#[0-9a-f]{6}$/i.test(c || '') ? c : '#556');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = (n, d = 0) => (n == null || Number.isNaN(n) ? '–' : Number(n).toLocaleString(loc(), { maximumFractionDigits: d, minimumFractionDigits: 0 }));
const sats = (n) => `${nf(n)} sats`;
function cap(n) {
  if (n == null) return '–';
  if (n >= 1e6) return `${nf(n / 1e8, n >= 1e9 ? 2 : 3)} BTC`;
  return sats(n);
}
const capTitle = (n) => `title="${esc(sats(n))}"`;
const msat = (m) => {
  if (m == null) return '–';
  if (m % 1000 === 0) return `${nf(m / 1000)} sat`;
  return `${nf(m)} msat`;
};
const pct = (x) => (x == null ? '–' : `${nf(x * 100, x < 0.01 ? 2 : 1)} %`);
function dateStr(ts, withTime = false) {
  if (!ts) return '–';
  return new Date(ts * 1000).toLocaleString(loc(), withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' });
}
function ago(ts) {
  if (!ts) return '–';
  const s = Math.round(ts - Date.now() / 1000);
  const rtf = new Intl.RelativeTimeFormat(loc(), { numeric: 'auto' });
  const a = Math.abs(s);
  if (a < 60) return rtf.format(s, 'second');
  if (a < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (a < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  if (a < 86400 * 60) return rtf.format(Math.round(s / 86400), 'day');
  return rtf.format(Math.round(s / (86400 * 30)), 'month');
}
function age(ts) {
  if (!ts) return '–';
  const d = (Date.now() / 1000 - ts) / 86400;
  if (d < 1) return `${Math.max(1, Math.round(d * 24))} h`;
  if (d < 60) return `${Math.round(d)} d`;
  return `${nf(d / 30, 1)} ${lang === 'es' ? 'meses' : 'mo'}`;
}
function span(secs) {
  const d = secs / 86400;
  if (d < 1) return `${Math.max(1, Math.round(d * 24))} h`;
  if (d < 60) return `${Math.round(d)} d`;
  return `${nf(d / 30, 1)} ${lang === 'es' ? 'meses' : 'mo'}`;
}
const short = (pk) => `${pk.slice(0, 10)}…${pk.slice(-6)}`;
const blockOf = (sid) => (sid ? Number(String(sid).split('x')[0]) : null);
// Splices: a spliced channel gets a new funding output and short id, and the graph shows it as
// one channel closing and another opening. The indexer links them; these read that link.
const lastSplice = (c) => c?.splices?.[c.splices.length - 1];
const opened = (c) => c?.first_open || c?.created;
const signedCap = (d) => `${d >= 0 ? '+' : '−'}${cap(Math.abs(d))}`;
// Who put the funds in, when the indexer could trace it from the splice's inputs.
const funderTitle = (pk) => (pk ? ` ${t('sp.funder.title', { a: alias(pk) })}` : '');
function splicePair(n1, n2, funder) {
  if (!funder) return `${nodeLink(n1)} ⇄ ${nodeLink(n2)}`;
  return `<span title="${esc(funderTitle(funder).trim())}">${nodeLink(funder)} → ${nodeLink(funder === n1 ? n2 : n1)}</span>`;
}
// Who moved, from the indexer's coin tracing: opener of a channel, who forced a close.
function openPair(n1, n2, opener) {
  if (!opener) return `${nodeLink(n1)} ⇄ ${nodeLink(n2)}`;
  return `<span title="${esc(t('mv.opened.title', { a: alias(opener) }))}">${nodeLink(opener)} → ${nodeLink(opener === n1 ? n2 : n1)}</span>`;
}
function closeTag(c) {
  if (c.type === 'force') {
    const who = c.closer ? t(c.closer_how === 'penalty' ? 'mv.force.cheat' : 'mv.force.by', { a: alias(c.closer) }) : t('mv.force.unknown');
    return `<span class="ktag k-up" title="${esc(t('mv.force.title'))}">${esc(t('mv.force'))}</span> <span class="small">${esc(who)}</span>`;
  }
  if (c.type === 'mutual') return `<span class="ktag k-off" title="${esc(t('mv.mutual.title'))}">${esc(t('mv.mutual'))}</span>`;
  return '';
}
// A splice waiting for its announcement: the old channel looks closed, the new one isn't in the graph yet.
const txLink = (id) => `<a class="mono" href="${MEMPOOL}/tx/${esc(id)}" rel="noopener">${esc(String(id).slice(0, 8))}…</a>`;
const pendingTx = (x) => t(x.confs ? 'sp.pending.tx' : 'sp.pending.unconf', { tx: txLink(x.spent_by), n: nf(x.confs || 0) });
function pendingRow(x) {
  return `<li><time title="${esc(dateStr(x.t, true))}">${esc(x.t ? ago(x.t) : '–')}</time><span>${splicePair(x.n1, x.n2)} <span class="ktag k-splice k-pending" title="${esc(t('sp.pending.title', { w: x.window }))}">${esc(t('sp.pending'))}${x.delta != null ? ` ${esc(signedCap(x.delta))}` : ''}</span></span><span class="small"><a class="mono" href="/channel/${esc(x.id)}" data-link>${esc(x.short_id)}</a> · ${cap(x.capacity)}${x.new_capacity != null ? ` → <span ${capTitle(x.new_capacity)}>${cap(x.new_capacity)}</span>` : ''} · ${pendingTx(x)}</span></li>`;
}
function spliceTag(c) {
  const p = lastSplice(c);
  if (!p) return '';
  const d = c.capacity - p.capacity;
  return `<span class="ktag k-splice" title="${esc(t('sp.tag.title', { n: c.splices.length, a: cap(p.capacity), b: cap(c.capacity) }) + funderTitle(c.splice_funder))}">${esc(t(d >= 0 ? 'sp.in' : 'sp.out'))} ${esc(signedCap(d))}</span>`;
}

// ---------- data ----------
let graph = null; let graphAt = 0; let dir = null; let hist = null;
const idx = { node: new Map(), ch: new Map(), chBySid: new Map(), chOf: new Map(), spliceNext: {}, splicePending: {} };

async function getJSON(url) {
  const r = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}

async function loadGraph(force = false) {
  if (graph && !force && Date.now() - graphAt < 120000) return graph;
  const g = await getJSON('/data/graph.json');
  graph = g; graphAt = Date.now();
  idx.node.clear(); idx.ch.clear(); idx.chBySid.clear(); idx.chOf.clear();
  for (const n of g.nodes) { idx.node.set(n.pk, n); idx.chOf.set(n.pk, []); }
  for (const c of g.channels) {
    idx.ch.set(c.id, c); idx.chBySid.set(c.short_id, c);
    idx.chOf.get(c.n1)?.push(c); idx.chOf.get(c.n2)?.push(c);
  }
  idx.spliceNext = g.splice_next || {};
  idx.splicePending = Object.fromEntries((g.splice_pending || []).map((x) => [String(x.id), x]));
  footStatus();
  return g;
}
let dirBust = ''; let dirTowers = [];
async function loadDir() {
  if (dir) return dir;
  try {
    const j = await getJSON(`/resources/lightning-directory.json${dirBust}`);
    dir = j.nodes || {};
    dirTowers = Array.isArray(j.watchtowers) ? j.watchtowers : [];
  } catch { dir = {}; dirTowers = []; }
  return dir;
}
// After editing a card here: read the file again, past any cache.
function resetDir() { dir = null; dirBust = `?v=${Date.now()}`; }
async function loadHist() {
  if (hist && Date.now() - hist._at < 120000) return hist;
  try { hist = await getJSON('/data/history.json'); } catch { hist = { since: null, changes: [] }; }
  hist._at = Date.now();
  return hist;
}
let uptime = null;
async function loadUptime() {
  if (uptime && Date.now() - uptime._at < 120000) return uptime;
  try { uptime = await getJSON('/data/uptime.json'); } catch { uptime = { nodes: {} }; }
  uptime._at = Date.now();
  return uptime;
}
const api = (p) => getJSON(`/api/v1/lightning${p}`);

// ---------- watchtowers ----------
// Public altruist towers: the hand-kept `watchtowers` list of the directory file, then the
// `watchtower` field of operator cards. ln-directory validates what operators send; this checks
// again (pubkey@v3-onion|name|IPv4|[IPv6]:port) and drops anything else, and everything is escaped.
const TOWER_RE = /^(0[23][0-9a-f]{64})@([a-z2-7]{56}\.onion|[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?|\[[0-9a-f:.]{2,45}\]):([1-9][0-9]{0,4})$/;
function towerList() {
  const out = []; const seen = new Set();
  const add = (uri, operator, node, impl) => {
    const u = typeof uri === 'string' ? uri.trim().toLowerCase() : '';
    const m = u.length <= 200 && TOWER_RE.exec(u);
    if (!m || Number(m[3]) > 65535 || seen.has(u)) return;
    seen.add(u);
    // 'cln' (Core Lightning's The Eye of Satoshi, port 9814) or 'lnd': said in the list, or by the port.
    const im = impl === 'cln' || impl === 'lnd' ? impl : (m[3] === '9814' ? 'cln' : 'lnd');
    out.push({ uri: u, pk: m[1], host: m[2], operator: typeof operator === 'string' ? operator.slice(0, 40) : '', node: /^0[23][0-9a-f]{64}$/.test(node || '') ? node : null, impl: im });
  };
  for (const w of dirTowers) if (w && typeof w === 'object') add(w.uri, w.operator, w.node, w.impl);
  for (const [pk, e] of Object.entries(dir || {})) if (e?.watchtower) add(e.watchtower, e.name || idx.node.get(pk)?.alias, pk, e.watchtower_impl);
  return out;
}
let towerSt = null;
async function loadTowerStatus() {
  if (towerSt && Date.now() - towerSt._at < 120000) return towerSt;
  try { towerSt = await getJSON('/data/watchtowers.json'); } catch { towerSt = { towers: {} }; }
  towerSt._at = Date.now();
  return towerSt;
}
// [css class, label, title] for a tower's last probe.
function towerState(x, impl) {
  if (!x || x.ok == null) return ['none', t('wt.st.none'), t('wt.st.none.t')];
  if (x.ok && impl === 'cln') return ['ok', t('wt.st.hs'), t('wt.st.cln.t')];
  if (x.ok && x.hs) return ['ok', t('wt.st.hs'), t('wt.st.hs.t')];
  if (x.ok) return ['warn', t('wt.st.tcp'), t('wt.st.tcp.t')];
  return ['bad', t('wt.st.down'), reasonText(x.reason)];
}

// Uptime card: share of probes (every 10 min) in which the node accepted a connection.
function uptimeCard(u, n) {
  const e = u.nodes?.[n.pk];
  if (!n.sockets?.length) return `<p class="mute">${t('up.noaddr')}</p>`;
  if (!e) return `<p class="mute">${t('up.none')}</p>`;
  const days = Object.keys(e.days).sort();
  const share = (list) => { let a = 0, b = 0; for (const [x, y] of list) { a += x; b += y; } return b ? a / b : null; };
  const lastN = (k) => days.slice(-k).map((d) => e.days[d]);
  const r24 = e.recent ? [...e.recent].filter((c) => c === '1').length / e.recent.length : null;
  const fmt = (v) => (v == null ? '–' : `${nf(v * 100, v === 1 || v === 0 ? 0 : 1)} %`);
  const col = (v) => (v == null ? 'var(--line)' : v >= 0.99 ? 'var(--acc)' : v >= 0.9 ? 'var(--acc2)' : 'var(--bad)');
  const strip = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    const v = e.days[d] ? e.days[d][0] / e.days[d][1] : null;
    strip.push(`<i style="background:${col(v)}" title="${esc(d)}: ${esc(fmt(v))}"></i>`);
  }
  // "Not answering" only after three missed rounds in a row (30 min): one or two misses are
  // mostly Tor circuits failing, not the node.
  const nowUp = !!e.recent && e.recent.includes('1') && !/000$/.test(e.recent);
  return `<div class="uprow">
      <span class="badge ${nowUp ? 'ok' : 'off'}">${nowUp ? t('up.online') : t('up.offline')}</span>
      <span><b>${fmt(r24)}</b> <span class="dim">24 h</span></span>
      <span><b>${fmt(share(lastN(7)))}</b> <span class="dim">7 ${t('up.days')}${days.length < 7 ? ` (${t('up.measured', { n: days.length })})` : ''}</span></span>
      <span><b>${fmt(share(lastN(30)))}</b> <span class="dim">30 ${t('up.days')}${days.length < 30 ? ` (${t('up.measured', { n: days.length })})` : ''}</span></span>
    </div>
    <div class="upstrip">${strip.join('')}</div>
    <p class="note">${t('up.note', { since: dateStr(u.since, true), last: e.last_up ? ago(e.last_up) : '–' })}</p>`;
}

function footStatus() {
  const el = document.getElementById('foot-status');
  if (!graph) return;
  const stale = Date.now() / 1000 - graph.generated > 3600;
  el.textContent = t(stale ? 'foot.stale' : 'foot.updated', { ago: ago(graph.generated) });
  el.className = stale ? 'err' : '';
}

// ---------- small components ----------
const alias = (pk) => idx.node.get(pk)?.alias || short(pk);
const color = (pk) => hexColor(idx.node.get(pk)?.color);
const nodeLink = (pk, label) => `<a href="/node/${esc(pk)}" data-link>${esc(label ?? alias(pk))}</a>`;
const peerCell = (pk) => `<span class="peer"><span class="dot" style="background:${color(pk)}"></span>${nodeLink(pk)}</span>`;
const opName = (pk) => dir?.[pk]?.name;

function feeCell(p) {
  if (!p) return '<span class="dim">–</span>';
  const off = p.disabled ? ` <span class="off">${t('disabled')}</span>` : '';
  return `<span class="fee" title="CLTV ${p.cltv} · min ${esc(msat(p.min))} · max ${esc(msat(p.max))}"><b>${nf(p.ppm)}</b> <span class="u">ppm</span> + ${esc(msat(p.base))}${off}</span>`;
}

function copyBtn(text, label = t('node.copy')) {
  return `<button class="copy" type="button" data-copy="${esc(text)}" data-label="${esc(label)}" title="${esc(text)}">${esc(label)}</button>`;
}
// One announced address as a full connection string, pubkey@host:port, ready to paste into
// `lncli connect` / `openchannel`. The pubkey part is shortened on screen, copied whole.
// "Ping" checks every announced address of the node (ln-directory /ping/<pk>); the result of each
// address goes in its .pingres, the verdict for opening a channel in #reach.
function addrRow(pk, s) {
  const kind = s.includes('.onion') ? 'Tor' : s.startsWith('[') ? 'IPv6' : 'IPv4';
  return `<div class="addr"><span class="badge ${kind === 'Tor' ? 'tor' : 'net'}">${kind}</span><code title="${esc(`${pk}@${s}`)}"><span class="dim">${esc(pk.slice(0, 8))}…@</span>${esc(s)}</code>${copyBtn(`${pk}@${s}`, t('node.copyuri'))}<button class="copy ping" type="button" data-ping="${esc(pk)}" title="${esc(t('ping.title'))}">${t('ping.btn')}</button><span class="pingres" data-sock="${esc(s)}"></span></div>`;
}
const NETNAME = { tor: 'Tor', ipv4: 'IPv4', ipv6: 'IPv6', dns: 'DNS' };
function reasonText(r) {
  const x = String(r || '');
  if (x.startsWith('unavailable')) return t('ping.r.unavailable');
  if (x.startsWith('handshake')) return t('ping.r.handshake');
  if (/^tor_error/.test(x)) return t('ping.r.tor');
  const k = `ping.r.${x}`;
  return DICT[lang][k] ? t(k) : x;
}
// One address: ✅ handshake / ⚠️ port only / ❌ down / — not tested
function addrResult(r) {
  const via = r.via === 'tor' ? ` · ${t('ping.viator')}` : '';
  const ms = r.ms != null ? `${t('ping.ms', { ms: r.ms })} · ` : '';
  if (r.ok === true && r.handshake === true) return `<span class="pr ok">✅ ${ms}${t('ping.hs')}${via}</span>`;
  if (r.ok === true) return `<span class="pr warn">⚠️ ${ms}${t('ping.tcponly')}${via}</span>`;
  if (r.ok === false) return `<span class="pr bad">❌ ${t('ping.down')}: ${esc(reasonText(r.reason))}${via}</span>`;
  return `<span class="pr dim">— ${t('ping.untested')}: ${esc(reasonText(r.reason))}</span>`;
}
// Verdict for someone about to open a channel, plus "Reachable: Tor ✓ · IPv4 ✗ · IPv6 —".
function reachHtml(results, when) {
  const tested = results.filter((r) => r.ok !== null);
  const hsNets = [...new Set(tested.filter((r) => r.handshake === true).map((r) => NETNAME[r.network] || r.network))];
  const down = tested.filter((r) => r.handshake !== true);
  let line;
  if (!tested.length) line = `<span class="dim">${t('reach.untestable')}</span>`;
  else if (hsNets.length && !down.length) line = `<b class="good">${t('reach.ready', { nets: esc(hsNets.join(' · ')), n: tested.length })}</b>`;
  else if (hsNets.length) line = `<b class="warn">${t('reach.partial', { nets: esc(hsNets.join(' · ')), k: down.length, n: tested.length, down: down.map((r) => `${NETNAME[r.network] || r.network} <code>${esc(r.address)}</code>`).join(', ') })}</b>`;
  else if (tested.some((r) => r.ok)) line = `<b class="warn">${t('reach.tcponly')}</b>`;
  else line = `<b class="bad">${t('reach.downall')}</b>`;
  const per = {};
  for (const r of results) {
    if (!['tor', 'ipv4', 'ipv6'].includes(r.network)) continue;
    const v = r.ok === true && r.handshake === true ? 2 : r.ok === true ? 1 : r.ok === false ? 0 : -1;
    per[r.network] = Math.max(per[r.network] ?? -1, v);
  }
  const sym = (v) => (v === 2 ? '<span class="good">✓</span>' : v === 1 ? '<span class="warn">?</span>' : v === 0 ? '<span class="bad">✗</span>' : '<span class="dim">—</span>');
  const nets = ['tor', 'ipv4', 'ipv6'].map((k) => `${NETNAME[k]} ${k in per ? sym(per[k]) : '<span class="dim">—</span>'}`).join(' · ');
  return `<div class="reachline">${line}</div><div class="small"><span class="dim">${t('reach.label')}:</span> ${nets} <span class="dim">· ${esc(when)}</span></div>`;
}
function showReach(results, when) {
  const box = document.getElementById('reach');
  if (!box) return;
  box.innerHTML = reachHtml(results, when) + `<p class="small dim">${t('reach.note')}</p>`;
  for (const el of document.querySelectorAll('.pingres')) {
    const r = results.find((x) => x.address === el.dataset.sock);
    el.innerHTML = r ? addrResult(r) : '';
  }
}
// Without pressing anything: the prober's last round (data/uptime.json, per address).
function reachFromUptime(u, n) {
  const e = u.nodes?.[n.pk];
  if (!e?.addrs || !n.sockets?.length) return;
  const results = n.sockets.filter((s) => e.addrs[s]).map((s) => { const x = e.addrs[s]; return { address: s, network: x.net, ok: x.ok, handshake: x.hs, reason: x.reason, via: x.via }; });
  if (results.length) showReach(results, t('reach.last', { ago: ago(e.last || u.generated) }));
}
let pinging = false;
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-ping]');
  if (!b || pinging) return;
  pinging = true;
  const btns = [...document.querySelectorAll('[data-ping]')];
  for (const x of btns) { x.disabled = true; x.textContent = t('ping.running'); }
  try {
    const r = await fetch(`/api/ln-directory/ping/${encodeURIComponent(b.dataset.ping)}`, { headers: { Accept: 'application/json' } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.message || `HTTP ${r.status}`);
    showReach(j.results, j.cached ? t('reach.cached', { ago: ago(j.checked_at) }) : t('reach.now'));
  } catch (err) {
    const box = document.getElementById('reach');
    if (box) box.insertAdjacentHTML('afterbegin', `<div class="bad small">${esc(t('reach.err', { msg: err.message }))}</div>`);
  } finally {
    pinging = false;
    for (const x of btns) { x.disabled = false; x.textContent = t('ping.btn'); }
  }
});
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-copy]');
  if (!b) return;
  const v = b.dataset.copy;
  try { await navigator.clipboard.writeText(v); } catch {
    const ta = document.createElement('textarea'); ta.value = v; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove();
  }
  b.textContent = t('node.copied'); b.classList.add('ok');
  setTimeout(() => { b.textContent = b.dataset.label || t('node.copy'); b.classList.remove('ok'); }, 1400);
});

function initials(a) {
  const w = String(a || '?').replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/);
  return esc(((w[0]?.[0] || '?') + (w[1]?.[0] || '')).toUpperCase());
}

// Sortable table. cols: [{k, label, v(row) -> sort value, h(row) -> html, r: right-aligned, cls}]
function sortable(el, cols, rows, { key, asc = false, onRow } = {}) {
  let sk = key ?? cols[0].k; let sa = asc;
  const draw = () => {
    const c = cols.find((x) => x.k === sk);
    const sorted = [...rows].sort((a, b) => {
      const x = c.v(a); const y = c.v(b);
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      const r = typeof x === 'string' ? x.localeCompare(y, loc(), { sensitivity: 'base' }) : x - y;
      return sa ? r : -r;
    });
    el.innerHTML = `<div class="tablewrap"><table><thead><tr>${cols.map((x) => `<th class="${x.v ? 'sort' : ''} ${x.r ? 'r' : ''} ${x.cls || ''} ${x.k === sk ? 'on' : ''} ${x.k === sk && sa ? 'asc' : ''}" data-k="${x.k}" ${x.title ? `title="${esc(x.title)}"` : ''}>${x.label}</th>`).join('')}</tr></thead>
      <tbody>${sorted.map((row, i) => `<tr>${cols.map((x) => `<td class="${x.r ? 'r' : ''} ${x.cls || ''}">${x.h(row, i)}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${cols.length}" class="mute">${t('sr.none')}</td></tr>`}</tbody></table></div>`;
    el.querySelectorAll('th.sort').forEach((th) => th.addEventListener('click', () => {
      const k = th.dataset.k;
      if (k === sk) sa = !sa; else { sk = k; sa = !!cols.find((x) => x.k === k).asc; }
      draw();
      onRow?.(sk, sa);
    }));
  };
  draw();
  return { set(r) { rows = r; draw(); } };
}

// Tiny two-series line chart (SVG, no libs). pts: [{x, a, b}]
function lineChart(pts, la, lb, fa = (v) => v, fb = (v) => v) {
  if (!pts || pts.length < 2) return `<p class="mute small">–</p>`;
  const W = 600; const H = 160; const P = 6;
  const xs = pts.map((p) => p.x); const x0 = Math.min(...xs); const x1 = Math.max(...xs);
  const path = (key) => {
    const vs = pts.map((p) => p[key]); const lo = Math.min(...vs) * 0.97; const hi = Math.max(...vs) * 1.01 || 1;
    return pts.map((p, i) => `${i ? 'L' : 'M'}${(P + ((p.x - x0) / (x1 - x0 || 1)) * (W - 2 * P)).toFixed(1)},${(H - 18 - ((p[key] - lo) / (hi - lo || 1)) * (H - 30)).toFixed(1)}`).join('');
  };
  const last = pts[pts.length - 1];
  return `<div class="chart"><div class="legend"><span><i style="background:var(--acc)"></i>${la}: <b>${fa(last.a)}</b></span><span><i style="background:var(--acc2)"></i>${lb}: <b>${fb(last.b)}</b></span></div>
  <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(la)} / ${esc(lb)}">
    <path d="${path('a')}" fill="none" stroke="var(--acc)" stroke-width="2" vector-effect="non-scaling-stroke"/>
    <path d="${path('b')}" fill="none" stroke="var(--acc2)" stroke-width="1.6" stroke-dasharray="4 3" vector-effect="non-scaling-stroke"/>
  </svg><div class="legend" style="justify-content:space-between"><span>${dateStr(x0)}</span><span>${dateStr(x1)}</span></div></div>`;
}

function quant(q, unit = 'ppm') {
  if (!q) return `<p class="mute">–</p>`;
  const max = Math.max(q.max, 1);
  const pos = (v) => `${Math.min(100, (Math.log1p(v) / Math.log1p(max)) * 100).toFixed(1)}%`;
  return `<div class="quant">
    <div><div class="k">${t('q.min')}</div><div class="v">${nf(q.min)}</div></div>
    <div><div class="k">${t('q.median')}</div><div class="v">${nf(q.median, 1)}</div></div>
    <div><div class="k">${t('q.avg')}</div><div class="v">${nf(q.avg, 1)}</div></div>
    <div><div class="k">${t('q.max')}</div><div class="v">${nf(q.max)}</div></div>
  </div><div class="feebar" title="p25–p75 · ${unit}"><span style="left:${pos(q.p25)};right:calc(100% - ${pos(q.p75)})"></span><i style="left:${pos(q.median)}"></i></div>
  <div class="small dim">${unit} · n=${q.n}</div>`;
}

// ---------- pages ----------
function setNav(name) {
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('on', a.dataset.nav === name));
}
const setTitle = (s) => { document.title = s ? `${s} · Nodex` : 'Nodex · Lightning BTC'; };

function topList(nodes, val) {
  return `<ol class="toplist">${nodes.map((n) => `<li><span class="dot" style="background:${hexColor(n.color)}"></span><span class="who">${nodeLink(n.pk)}${opName(n.pk) && opName(n.pk) !== n.alias ? ` <span class="dim small">· ${esc(opName(n.pk))}</span>` : ''}</span><span class="val">${val(n)}</span></li>`).join('')}</ol>`;
}

// The policy of a channel that was spliced moves to the new short id: the feed would read it as
// the old channel closing and a new one opening.
const splicedAway = (c) => c.kind === 'gone' && idx.spliceNext[c.ch];
const splicedIn = (c) => c.kind === 'new' && (idx.ch.get(String(c.ch))?.splices || []).length > 0;
function changeText(c) {
  const nx = splicedAway(c);
  if (nx) return `<span class="mute">${t('sp.moved')}</span> <a class="mono small" href="/channel/${esc(nx.id)}" data-link>${esc(nx.short_id)}</a>`;
  if (splicedIn(c)) return `<span class="mute">${t('sp.after')}</span> ${feeCell(c.new)}`;
  if (c.kind === 'new') return `<span class="mute">${t('act.new')}</span> ${feeCell(c.new)}`;
  if (c.kind === 'gone') return `<span class="mute">${t('act.gone')}</span>`;
  const parts = [];
  for (const f of c.fields || []) {
    const o = c.old[f]; const n = c.new[f];
    if (f === 'disabled') { parts.push(n ? `<span class="off">${t('act.disabled')}</span>` : `<span class="down">${t('act.enabled')}</span>`); continue; }
    const fmtv = f === 'ppm' ? (v) => `${nf(v)} ppm` : f === 'cltv' ? (v) => `CLTV ${v}` : (v) => (f === 'base' ? `base ${msat(v)}` : `${f} ${msat(v)}`);
    const cls = typeof o === 'number' && typeof n === 'number' && f !== 'max' ? (n > o ? 'up' : 'down') : '';
    parts.push(`<span class="chg ${cls}">${esc(fmtv(o))} → ${esc(fmtv(n))}</span>`);
  }
  return parts.join(' · ');
}
// A channel side switched off or on and nothing else: what a node does when its peer goes
// offline and comes back. Real, but noise next to fee changes, so the network-wide feeds skip it.
const feeChange = (c) => !(c.kind === 'update' && (c.fields || []).every((f) => f === 'disabled'));
// Only real fee changes for the network-wide feeds: not the first policy of a new channel, not
// a channel closing (its policy just disappears), not switching off and on, and not a splice
// that keeps the fees it had. A splice that comes with different fees does count.
const FEE_FIELDS = ['base', 'ppm', 'cltv', 'min', 'max'];
function realFeeChanges(changes) {
  const before = new Map();   // policy of the old channel, by direction, for splices
  for (const c of changes) if (splicedAway(c)) before.set(`${idx.spliceNext[c.ch].id}:${c.from}`, c.old);
  return changes.flatMap((c) => {
    if (c.kind === 'update') return feeChange(c) ? [c] : [];
    if (!splicedIn(c)) return [];
    const o = before.get(`${c.ch}:${c.from}`);
    const fields = o ? FEE_FIELDS.filter((f) => o[f] !== c.new[f]) : [];
    // Shown as an ordinary change, old fees → new fees.
    return fields.length ? [{ ...c, kind: 'update', fields, old: o }] : [];
  });
}
// What kind of change it is, for the tag at the start of the line.
function changeKind(c) {
  if (splicedAway(c) || splicedIn(c)) return ['splice', t('sp.kind')];
  if (c.kind === 'new') return ['set', t('act.set')];
  if (c.kind === 'gone') return ['off', t('act.off')];
  const f = c.fields || [];
  if (f.includes('ppm') && typeof c.old.ppm === 'number' && typeof c.new.ppm === 'number' && c.old.ppm !== c.new.ppm)
    return c.new.ppm > c.old.ppm ? ['up', t('act.up')] : ['down', t('act.down')];
  if (f.includes('base') && typeof c.old.base === 'number' && typeof c.new.base === 'number' && c.old.base !== c.new.base)
    return c.new.base > c.old.base ? ['up', t('act.up')] : ['down', t('act.down')];
  if (f.length === 1 && f[0] === 'disabled') return c.new.disabled ? ['off', t('act.off')] : ['on', t('act.on')];
  return ['chg', t('act.chg')];
}
// Each line says who: the node that sets the fee (the one it charges for forwarding out of
// that channel), towards which peer, then what changed.
function feedList(changes) {
  if (!changes.length) return `<p class="mute">${t('node.history.none')}</p>`;
  return `<ul class="feed feed-fee">${changes.map((c) => {
    const [k, label] = changeKind(c);
    const who = t(splicedAway(c) || splicedIn(c) ? 'sp.who' : c.kind === 'new' ? 'act.who.new' : c.kind === 'gone' ? 'act.who.gone' : 'act.who',
      { a: `<b class="setter">${nodeLink(c.from)}</b>`, b: nodeLink(c.to) });
    return `<li><div class="fl1"><span class="ktag k-${k}">${esc(label)}</span><span class="who">${who}</span><time title="${esc(dateStr(c.t, true))}">${esc(ago(c.t))}</time></div>
    <div class="fl2"><span>${changeText(c)}</span><a href="/channel/${esc(c.ch)}" data-link class="mono small">${esc(c.short_id || idx.spliceNext[c.ch]?.old_short_id || c.ch)}</a></div></li>`;
  }).join('')}</ul>`;
}

async function pageHome() {
  setNav('home'); setTitle('');
  const [g] = await Promise.all([loadGraph(), loadDir()]);
  const N = g.network; const nodes = g.nodes.filter((n) => n.channels > 0);
  const top = (k, n = 8) => [...nodes].sort((a, b) => (b[k] || 0) - (a[k] || 0)).slice(0, n);
  const newest = [...g.nodes].sort((a, b) => (b.first_seen || 0) - (a.first_seen || 0)).slice(0, 8);
  const ops = g.nodes.filter((n) => dir[n.pk]).sort((a, b) => b.capacity - a.capacity).slice(0, 8);
  const newCh = [...g.channels].sort((a, b) => (b.created || 0) - (a.created || 0)).slice(0, 8);
  // By the median fee a node charges to route out (ppm), among nodes that route at all.
  const withFee = nodes.filter((n) => Number.isFinite(n.fee_out?.median));
  const byFee = (asc) => [...withFee].sort((a, b) => (asc ? 1 : -1) * (a.fee_out.median - b.fee_out.median) || (b.capacity || 0) - (a.capacity || 0)).slice(0, 8);
  const feeVal = (n) => `${nf(n.fee_out.median, 1)} ppm`;
  $app.innerHTML = `
  <section class="hero">
    <h1>${t('hero.title')}</h1>
    <p>${t('hero.sub')}</p>
  </section>
  <div class="grid stats">
    <div class="stat"><div class="k">${t('st.nodes')}</div><div class="v">${nf(N.nodes)}</div><div class="s">${t('st.nodes.s', { n: N.no_address })}</div></div>
    <div class="stat"><div class="k">${t('st.channels')}</div><div class="v">${nf(N.channels)}</div><div class="s">${t('st.avgch', { v: nf(N.channels * 2 / Math.max(1, N.nodes_with_channels), 1) })} ${lang === 'es' ? 'por nodo' : 'per node'}</div></div>
    <div class="stat"><div class="k">${t('st.capacity')}</div><div class="v" ${capTitle(N.capacity)}>${cap(N.capacity)}</div><div class="s">${t('st.avgch', { v: cap(N.channel_size?.avg) })}</div></div>
    <div class="stat"><div class="k">${t('st.chsize')}</div><div class="v">${cap(N.channel_size?.median)}</div><div class="s">p25 ${cap(N.channel_size?.p25)} · p75 ${cap(N.channel_size?.p75)}</div></div>
    <div class="stat"><div class="k">${t('st.avgfee')}</div><div class="v">${nf(N.fee_ppm?.avg, 1)} <small class="dim">ppm</small></div><div class="s">${t('st.fee.s', { n: nf(N.fee_ppm?.n) })}</div></div>
    <div class="stat"><div class="k">${t('st.medfee')}</div><div class="v">${nf(N.fee_ppm?.median, 1)} <small class="dim">ppm</small></div><div class="s">${t('st.medbase')}: ${msat(N.base_msat?.median)}</div></div>
    <div class="stat"><div class="k">${t('st.tor')}</div><div class="v">${nf(N.tor_only)}</div><div class="s">${pct(N.tor_only / Math.max(1, N.nodes))}</div></div>
    <div class="stat"><div class="k">${t('st.clear')}</div><div class="v">${nf(N.clearnet_only + N.hybrid)}</div><div class="s">${t('st.clear.s', { c: N.clearnet_only, h: N.hybrid })}</div></div>
  </div>
  <div class="grid cols2">
    <div class="card"><h2>${t('rk.score')} <a href="/rankings/score" data-link>${t('top.all')} →</a></h2>${topList(nodes.filter((n) => n.ranked).sort((a, b) => a.rank_score - b.rank_score).slice(0, 8), (n) => `${moveTag(n)} <b>${nf(n.score, 1)}</b>`)}</div>
    <div class="card"><h2>${t('top.capacity')} <a href="/rankings/capacity" data-link>${t('top.all')} →</a></h2>${topList(top('capacity'), (n) => `<span ${capTitle(n.capacity)}>${cap(n.capacity)}</span>`)}</div>
    <div class="card"><h2>${t('top.channels')} <a href="/rankings/channels" data-link>${t('top.all')} →</a></h2>${topList(top('channels'), (n) => `${nf(n.channels)} ${t('u.ch')} · ${nf(n.peers)} ${t('col.peers').toLowerCase()}`)}</div>
    <div class="card"><h2><span title="${esc(t('top.central.help'))}">${t('top.central')} <span class="help">?</span></span> <a href="/rankings/central" data-link>${t('top.all')} →</a></h2>${topList(top('betweenness'), (n) => pct(n.betweenness))}</div>
    <div class="card"><h2>${t('top.newest')} <a href="/rankings/age" data-link>${t('top.all')} →</a></h2>${topList(newest, (n) => `<span title="${esc(dateStr(n.first_seen, true))}">${esc(ago(n.first_seen))}</span>`)}</div>
    <div class="card"><h2>${t('top.expensive')} <a href="/rankings/expensive" data-link>${t('top.all')} →</a></h2>${topList(byFee(false), feeVal)}</div>
    <div class="card"><h2>${t('top.cheap')} <a href="/rankings/cheap" data-link>${t('top.all')} →</a></h2>${topList(byFee(true), feeVal)}</div>
  </div>
  <div class="grid cols2 section">
    <div class="card"><h2>${t('chart.title')}</h2><div id="netchart" class="loading">${t('loading')}</div></div>
    <div class="card"><h2>${t('top.directory')} <a href="${MEMPOOL}/${lang === 'es' ? 'es/' : ''}lightning/directory" rel="noopener">${lang === 'es' ? 'directorio' : 'directory'} →</a></h2>${ops.length ? topList(ops, (n) => cap(n.capacity)) : `<p class="mute">–</p>`}</div>
  </div>
  <div class="grid cols2 section">
    <div class="card"><h2>${t('top.newch')} <a href="/activity" data-link>${t('nav.activity')} →</a></h2>
      <ul class="feed">${newCh.map((c) => `<li><time title="${esc(dateStr(c.created, true))}">${esc(ago(c.created))}</time><span>${nodeLink(c.n1)} ⇄ ${nodeLink(c.n2)} ${spliceTag(c)}</span><span class="val small" ${capTitle(c.capacity)}>${cap(c.capacity)}</span></li>`).join('')}</ul></div>
    <div class="card"><h2>${t('top.changes')} <a href="/activity" data-link>${t('nav.activity')} →</a></h2><div id="homefeed" class="loading">${t('loading')}</div></div>
  </div>`;
  api('/statistics/all').then((s) => {
    const pts = s.map((r) => ({ x: r.added, a: r.total_capacity, b: r.channel_count })).sort((a, b) => a.x - b.x);
    const el = document.getElementById('netchart');
    if (el) { el.className = ''; el.innerHTML = lineChart(pts, t('chart.cap'), t('chart.ch'), cap, nf); }
  }).catch(() => { const el = document.getElementById('netchart'); if (el) el.textContent = '–'; });
  loadHist().then((h) => {
    const el = document.getElementById('homefeed');
    if (!el) return;
    el.className = '';
    el.innerHTML = feedList(h.changes.filter((c) => c.kind === 'update' && feeChange(c)).slice(0, 8)) + (h.since ? `<p class="small dim">${t('node.history.note', { since: dateStr(h.since) })}</p>` : '');
  });
}

// The operator's directory card (the same JSON mempool.kilombino.com shows): body only, so the
// node page and the L2L "your node" panel render it the same way.
function opCardBody(e) {
  const C = e.contacts || {};
  const link = (href, label) => `<a href="${esc(href)}" rel="noopener noreferrer nofollow" target="_blank">${esc(label)}</a>`;
  const rows = [];
  if (C.website && /^https:\/\//.test(C.website)) rows.push(['Web', link(C.website, C.website.replace(/^https:\/\//, ''))]);
  if (C.nostr) rows.push(['Nostr', link(`https://njump.me/${C.nostr}`, `${C.nostr.slice(0, 14)}…${C.nostr.slice(-6)}`) + ' ' + copyBtn(C.nostr)]);
  if (C.lightning_address) rows.push(['Lightning', link(`lightning:${C.lightning_address}`, C.lightning_address)]);
  if (C.telegram) rows.push(['Telegram', link(`https://t.me/${C.telegram.replace(/^@/, '')}`, C.telegram)]);
  if (C.x) rows.push(['X', link(`https://x.com/${C.x.replace(/^@/, '')}`, C.x)]);
  if (C.email) rows.push(['Email', link(`mailto:${C.email}`, C.email)]);
  if (C.discord) rows.push(['Discord', /^https:\/\//.test(C.discord) ? link(C.discord, C.discord) : `<span>${esc(C.discord)}</span> ${copyBtn(C.discord)}`]);
  if (C.simplex) rows.push(['SimpleX', /^https:\/\//.test(C.simplex) ? link(C.simplex, 'SimpleX') : `${copyBtn(C.simplex)}`]);
  if (typeof e.watchtower === 'string' && TOWER_RE.test(e.watchtower)) rows.push([t('node.op.tower'), `<a href="/watchtowers" data-link class="mono small" title="${esc(e.watchtower)}">${esc(e.watchtower.slice(0, 8))}…@${esc(e.watchtower.split('@')[1].slice(0, 12))}…</a> ${copyBtn(e.watchtower, t('wt.copy'))}`]);
  return `${e.name ? `<div class="name">${esc(e.name)}</div>` : ''}
    ${e.description ? `<p class="l2l-text" style="margin:6px 0">${esc(e.description)}</p>` : ''}
    ${e.tags?.length ? `<div class="tags">${e.tags.map((x) => `<span class="tag">${esc(x)}</span>`).join('')}</div>` : ''}
    ${rows.length ? `<div class="contacts">${rows.map(([k, v]) => `<div><span class="ck">${k}</span>${v}</div>`).join('')}</div>` : ''}
    <dl class="kv" style="margin-top:10px">
      ${e.min_channel_size ? `<dt>${t('node.op.min')}</dt><dd>${cap(e.min_channel_size)}</dd>` : ''}
      ${e.since ? `<dt>${t('node.op.since')}</dt><dd>${esc(e.since)}</dd>` : ''}
    </dl>`;
}
// The edit / add link is filled in afterwards, only for the node's own operator (see L2.fillOwnerLinks).
function opCard(pk) {
  const e = dir?.[pk];
  const own = `<span class="op-own" data-pk="${esc(pk)}" data-has="${e ? 1 : 0}"></span>`;
  if (!e) return `<div class="card opcard op-none"><h2>${t('node.op')} ${own}</h2><p class="mute small">${t('node.op.nocard')}</p></div>`;
  return `<div class="card opcard"><h2>${t('node.op')} ${own}</h2>${opCardBody(e)}</div>`;
}

async function pageNode(pk) {
  setNav('');
  pk = String(pk).toLowerCase();
  const [g] = await Promise.all([loadGraph(), loadDir()]);
  let n = idx.node.get(pk);
  if (!n) {
    try {
      const r = await api(`/nodes/${pk}`);
      n = { pk, alias: r.alias, color: r.color, first_seen: r.first_seen, updated: r.updated_at, sockets: String(r.sockets || '').split(',').filter(Boolean), capacity: 0, channels: 0, peers: 0, features: [], missing: true };
    } catch {
      $app.innerHTML = `<p class="err">${t('node.notfound')}</p><p class="mono small">${esc(pk)}</p>`;
      return;
    }
  }
  setTitle(n.alias);
  const chans = (idx.chOf.get(pk) || []).map((c) => {
    const mine = c.n1 === pk;
    return { c, peer: mine ? c.n2 : c.n1, out: mine ? c.p1 : c.p2, inn: mine ? c.p2 : c.p1 };
  });
  const sock = n.sockets || [];
  const rankB = (k, label) => (n[`rank_${k}`] && n[`rank_${k}`] <= 10 ? `<span class="badge rank">${t('node.rank', { n: n[`rank_${k}`], what: label })}</span>` : '');
  $app.innerHTML = `
  <section class="nodehead">
    <div class="avatar" style="background:${hexColor(n.color)}">${initials(n.alias)}</div>
    <div class="t">
      <h1>${esc(n.alias)}</h1>
      <div class="pk"><code>${esc(pk)}</code>${copyBtn(pk)}</div>
      <div class="badges">
        ${n.tor ? `<span class="badge tor">${t('tor')}</span>` : ''}${n.clearnet ? `<span class="badge net">${t('clearnet')}</span>` : ''}
        ${dir[pk] ? `<span class="badge ok">✓ ${t('node.op')}</span>` : ''}
        ${n.splices ? `<span class="badge splice" title="${esc(t('sp.node.title'))}">${esc(t('sp.node', { n: n.splices }))}</span>` : ''}
        ${rankB('capacity', t('rk.capacity').toLowerCase())}${rankB('channels', t('rk.channels').toLowerCase())}${rankB('betweenness', t('rk.central').toLowerCase())}
      </div>
    </div>
    <a class="btn ghost sm" href="${MEMPOOL}/lightning/node/${esc(pk)}" rel="noopener">${t('node.onmempool')} ↗</a>
  </section>
  ${n.missing ? `<p class="note">${t('node.notingraph')}</p>` : ''}
  <div class="grid stats">
    <div class="stat"><div class="k">${t('node.capacity')}</div><div class="v" ${capTitle(n.capacity)}>${cap(n.capacity)}</div><div class="s">${n.rank_capacity ? `#${n.rank_capacity} / ${g.network.nodes}` : ''}</div></div>
    <div class="stat"><div class="k">${t('node.channels')}</div><div class="v">${nf(n.channels)}</div><div class="s">${n.rank_channels ? `#${n.rank_channels} / ${g.network.nodes}` : ''}</div></div>
    <div class="stat"><div class="k">${t('node.peers')}</div><div class="v">${nf(n.peers)}</div><div class="s">${n.channels ? `${t('st.avgch', { v: cap(n.capacity / n.channels) })}` : ''}</div></div>
    <div class="stat"><div class="k" title="${esc(t('top.central.help'))}">${t('node.central')} <span class="help">?</span></div><div class="v">${pct(n.betweenness)}</div><div class="s">${n.rank_betweenness ? `#${n.rank_betweenness} / ${g.network.nodes}` : ''}</div></div>
  </div>
  <section class="section card"><h2>${t('up.title')}</h2><div id="nodeup" class="loading">${t('loading')}</div></section>
  ${scoreCard(n)}
  <div class="grid cols2">
    <div class="card">
      <dl class="kv">
        <dt>${t('node.addresses')}</dt><dd>${sock.length ? sock.map((s) => addrRow(pk, s)).join('') + '<div id="reach" class="reach"></div>' : `<span class="mute">${t('node.noaddr')}</span>`}</dd>
        <dt>${t('node.firstseen')}</dt><dd>${dateStr(n.first_seen, true)} <span class="dim">(${esc(ago(n.first_seen))})</span></dd>
        <dt>${t('node.updated')}</dt><dd>${dateStr(n.updated, true)} <span class="dim">(${esc(ago(n.updated))})</span></dd>
        ${n.city || n.country ? `<dt>${t('node.location')}</dt><dd>${esc([n.city, lang === 'es' ? (n.country_es || n.country) : n.country].filter(Boolean).join(', '))}</dd>` : ''}
        ${n.as_org ? `<dt>${t('node.isp')}</dt><dd>${esc(n.as_org)} <span class="dim">AS${esc(n.as_number)}</span></dd>` : ''}
        ${n.features?.length ? `<dt>${t('node.features')}</dt><dd class="small mute">${n.features.map(esc).join(', ')}</dd>` : ''}
      </dl>
    </div>
    ${opCard(pk)}
  </div>
  ${L2.nodeCardShell()}
  <div class="grid cols3 section">
    <div class="card"><h2>${t('node.feesout')}</h2><div class="small mute">${t('node.feesout.s')}</div>${quant(n.fee_out)}</div>
    <div class="card"><h2>${t('node.feesin')}</h2><div class="small mute">${t('node.feesin.s')}</div>${quant(n.fee_in)}</div>
    <div class="card"><h2>${t('node.growth')}</h2><div id="nodechart" class="loading">${t('loading')}</div></div>
  </div>
  <section class="section"><h2>${t('node.chlist', { n: chans.length })}</h2><div id="chtable"></div></section>
  <section class="section card"><h2>${t('node.history')}</h2><div id="nodehist" class="loading">${t('loading')}</div></section>`;

  sortable(document.getElementById('chtable'), [
    { k: 'peer', label: t('col.peer'), v: (r) => alias(r.peer), h: (r) => peerCell(r.peer) + (opName(r.peer) && opName(r.peer) !== alias(r.peer) ? `<div class="small dim">${esc(opName(r.peer))}</div>` : ''), asc: true },
    { k: 'cap', label: t('col.capacity'), v: (r) => r.c.capacity, h: (r) => `<span class="num" ${capTitle(r.c.capacity)}>${cap(r.c.capacity)}</span>${r.c.splices ? `<div>${spliceTag(r.c)}</div>` : ''}`, r: true },
    { k: 'age', label: t('col.age'), v: (r) => -(blockOf(r.c.splices?.[0]?.short_id || r.c.short_id) || 0), h: (r) => `<span title="${esc(dateStr(opened(r.c), true))}">${age(opened(r.c))}</span>`, r: true },
    { k: 'out', label: t('col.out'), title: t('node.feesout.s'), v: (r) => r.out?.ppm, h: (r) => feeCell(r.out), r: true },
    { k: 'in', label: t('col.in'), title: t('node.feesin.s'), v: (r) => r.inn?.ppm, h: (r) => feeCell(r.inn), r: true },
    { k: 'cltv', label: t('col.cltv'), v: (r) => r.out?.cltv, h: (r) => `<span class="num">${r.out?.cltv ?? '–'} / ${r.inn?.cltv ?? '–'}</span>`, r: true, cls: 'hide-m' },
    { k: 'fund', label: t('col.funding'), v: (r) => blockOf(r.c.short_id), h: (r) => `<a class="mono small" href="/channel/${esc(r.c.id)}" data-link>${esc(r.c.short_id)}</a> <a class="small" href="${MEMPOOL}/tx/${esc(r.c.txid)}:${esc(r.c.vout)}" rel="noopener" title="${esc(t('ch.funding'))}">tx ↗</a>`, cls: 'hide-m nowrap' },
  ], chans, { key: 'cap' });

  L2.fillNodeCard(pk);
  L2.fillOwnerLinks();
  L2.loadMe().then((me) => { const el = document.getElementById('suggest'); if (el && me?.logged_in && me.pubkey === pk) el.innerHTML = suggestions(pk, g); });

  loadUptime().then((u) => {
    const el = document.getElementById('nodeup');
    if (!el) return;
    el.className = '';
    el.innerHTML = uptimeCard(u, n);
    if (!document.querySelector('#reach .reachline')) reachFromUptime(u, n);
  });

  api(`/nodes/${pk}/statistics`).then((s) => {
    const el = document.getElementById('nodechart');
    if (!el) return;
    el.className = '';
    el.innerHTML = lineChart(s.map((r) => ({ x: r.added, a: r.capacity, b: r.channels })).sort((a, b) => a.x - b.x), t('chart.cap'), t('chart.ch'), cap, nf);
  }).catch(() => { const el = document.getElementById('nodechart'); if (el) el.textContent = '–'; });

  loadHist().then((h) => {
    const el = document.getElementById('nodehist');
    if (!el) return;
    el.className = '';
    const mine = h.changes.filter((c) => c.from === pk || c.to === pk).slice(0, 100);
    const lastUpd = chans.map((r) => r.out?.updated).filter(Boolean).sort((a, b) => b - a)[0];
    el.innerHTML = `<p class="note">${t('node.history.note', { since: h.since ? dateStr(h.since, true) : '–' })}${lastUpd ? ` · ${t('ch.updated')}: ${esc(dateStr(lastUpd, true))}` : ''}</p>${feedList(mine)}`;
  });
}

// Opened by / closed how, from graph.json (live channels carry `opener`, closed ones are in closed_log).
function moverLine(c) {
  const cl = (graph.closed_log || []).find((x) => x.id === String(c.id));
  const opener = c.opener || cl?.opener;
  const parts = [];
  if (opener) parts.push(t('mv.opened.title', { a: nodeLink(opener) }));
  if (cl?.type) parts.push(closeTag(cl));
  return parts.length ? `<p class="small">${parts.join(' · ')}</p>` : '';
}
async function pageChannel(id) {
  setNav('');
  await Promise.all([loadGraph(), loadDir()]);
  let c = idx.ch.get(String(id)) || idx.chBySid.get(String(id));
  let raw = null;
  if (!c) {
    try {
      raw = await api(`/channels/${encodeURIComponent(id)}`);
      c = { id: raw.id, short_id: raw.short_id, capacity: raw.capacity, txid: raw.transaction_id, vout: raw.transaction_vout, created: Date.parse(raw.created) / 1000, status: raw.status, n1: raw.node_left?.public_key, n2: raw.node_right?.public_key, closed: raw.closing_date || raw.status === 2 };
    } catch { $app.innerHTML = `<p class="err">${t('ch.notfound')}</p>`; return; }
  }
  setTitle(c.short_id);
  const pol = (p, a, b) => `<div class="card"><h2>${t('ch.policy', { a: esc(alias(a)) })}</h2><div class="small mute">${t('ch.policy.s', { a: esc(alias(a)), b: esc(alias(b)) })}</div>
    ${p ? `<dl class="kv" style="margin-top:10px">
      <dt>${t('ch.ppm')}</dt><dd><b>${nf(p.ppm)}</b> ppm ${p.disabled ? `<span class="off">${t('ch.disabled')}</span>` : ''}</dd>
      <dt>${t('ch.base')}</dt><dd>${esc(msat(p.base))}</dd><dt>${t('ch.cltv')}</dt><dd>${p.cltv}</dd>
      <dt>${t('ch.minhtlc')}</dt><dd>${esc(msat(p.min))}</dd><dt>${t('ch.maxhtlc')}</dt><dd>${esc(msat(p.max))}</dd>
      <dt>${t('ch.updated')}</dt><dd>${dateStr(p.updated, true)} <span class="dim">(${esc(ago(p.updated))})</span></dd></dl>` : '<p class="mute">–</p>'}</div>`;
  $app.innerHTML = `<h1>${t('ch.title', { id: `<span class="mono">${esc(c.short_id)}</span>` })}</h1>
    <p>${peerCell(c.n1)} ⇄ ${peerCell(c.n2)}</p>
    ${moverLine(c)}
    ${idx.spliceNext[c.id] ? `<p class="note">${t('sp.closed', { link: `<a class="mono" href="/channel/${esc(idx.spliceNext[c.id].id)}" data-link>${esc(idx.spliceNext[c.id].short_id)}</a>` })}</p>` : idx.splicePending[c.id] ? `<p class="note">${t('sp.pending.note', { tx: txLink(idx.splicePending[c.id].spent_by), n: nf(idx.splicePending[c.id].confs || 0) })}</p>` : c.closed ? `<p class="note">${t('act.gone')}</p>` : ''}
    <div class="grid stats">
      <div class="stat"><div class="k">${t('ch.capacity')}</div><div class="v" ${capTitle(c.capacity)}>${cap(c.capacity)}</div><div class="s">${esc(sats(c.capacity))}</div></div>
      <div class="stat"><div class="k">${t('ch.block')}</div><div class="v"><a href="${MEMPOOL}/block/${blockOf(c.short_id)}" rel="noopener">${nf(blockOf(c.short_id))}</a></div><div class="s">${t(c.splices ? 'sp.last' : 'ch.opened')} ${esc(ago(c.created))}</div></div>
      ${c.splices ? `<div class="stat"><div class="k">${t('sp.since')}</div><div class="v small">${esc(dateStr(opened(c)))}</div><div class="s">${esc(age(opened(c)))} · ${esc(t('sp.count', { n: c.splices.length }))}</div></div>` : ''}
    </div>
    ${c.splices ? `<section class="section card"><h2>${t('sp.history')}</h2><div class="small mute">${t('sp.history.s')}</div>
      <ul class="feed">${[...c.splices, c].map((x, i, all) => `<li><time title="${esc(dateStr(x.created, true))}">${esc(dateStr(x.created))}</time><span>${i ? `<span class="ktag k-splice">${esc(t(x.capacity >= all[i - 1].capacity ? 'sp.in' : 'sp.out'))} ${esc(signedCap(x.capacity - all[i - 1].capacity))}</span>` : `<span class="ktag k-set">${esc(t('sp.open'))}</span>`} <a class="mono small" href="/channel/${esc(x.id)}" data-link>${esc(x.short_id)}</a>${(x === c ? c.splice_funder : x.funder) ? ` <span class="small mute">${t('sp.by', { a: nodeLink(x === c ? c.splice_funder : x.funder) })}</span>` : ''}</span><span class="val small" ${capTitle(x.capacity)}>${cap(x.capacity)}</span></li>`).reverse().join('')}</ul></section>` : ''}
    <p>${t('ch.funding')}: <a class="mono small" style="word-break:break-all" href="${MEMPOOL}/tx/${esc(c.txid)}:${esc(c.vout)}" rel="noopener">${esc(c.txid)}:${esc(c.vout)}</a></p>
    <div class="grid cols2">${pol(c.p1, c.n1, c.n2)}${pol(c.p2, c.n2, c.n1)}</div>
    <section class="section card"><h2>${t('node.history')}</h2><div id="chhist"></div></section>`;
  const h = await loadHist();
  const el = document.getElementById('chhist');
  const ids = new Set([String(c.id), ...(c.splices || []).map((x) => String(x.id))]);
  if (el) el.innerHTML = feedList(h.changes.filter((x) => ids.has(String(x.ch))));
}

// ---------- Nodex score (indexer/score.mjs) ----------
function moveTag(n) {
  const m = n.score_move;
  if (m === 'new') return `<span class="mv mv-new" title="${esc(t('sc.move.title'))}">${t('sc.new')}</span>`;
  if (typeof m !== 'number') return '';
  if (!m) return `<span class="mv dim" title="${esc(t('sc.move.title'))}">=</span>`;
  return `<span class="mv ${m > 0 ? 'mv-up' : 'mv-down'}" title="${esc(t('sc.move.title'))}">${m > 0 ? '▲' : '▼'}${Math.abs(m)}</span>`;
}
const upPct = (v) => (v == null ? '–' : `${nf(v * 100, v === 1 ? 0 : 1)} %`);
function spark(tr) {
  if (!tr || tr.length < 2) return '';
  const w = 160; const h = 34; const ys = tr.map((x) => x[1]);
  const mn = Math.min(...ys); const mx = Math.max(...ys);
  const y = (v) => (mx === mn ? h / 2 : h - 3 - ((v - mn) / (mx - mn)) * (h - 6));
  const pts = tr.map((x, i) => `${((i / (tr.length - 1)) * w).toFixed(1)},${y(x[1]).toFixed(1)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(t('sc.trail'))}"><title>${esc(tr.map((x) => `${x[0]}: ${x[1]}`).join('\n'))}</title><polyline fill="none" stroke="currentColor" stroke-width="1.6" points="${pts}"/></svg>`;
}
const rkTabs = (on) => ['score', ...Object.keys(METRICS)].map((m) => `<a class="tab ${m === on ? 'on' : ''}" href="/rankings/${m}" data-link>${t(`rk.${m}`)}</a>`).join('');
const whyText = (n) => (n.unranked_why === 'peers' ? t('sc.why.peers', { n: n.score_need }) : n.unranked_why ? t(`sc.why.${n.unranked_why}`) : '');

async function pageScore() {
  setNav('rankings'); setTitle(t('rk.score'));
  const g = await loadGraph(); await loadDir();
  const ranked = g.nodes.filter((n) => n.ranked).sort((a, b) => a.rank_score - b.rank_score);
  const close = g.nodes.filter((n) => n.unranked_why === 'peers' && n.score_need <= 2).sort((a, b) => a.score_need - b.score_need || b.score - a.score);
  const lowUp = g.nodes.filter((n) => n.unranked_why === 'uptime' && n.channels > 0).sort((a, b) => (b.uptime30 || 0) - (a.uptime30 || 0));
  $app.innerHTML = `<h1>${t('rk.title')}</h1><p class="mute">${t('sc.sub')}</p>
    <div class="tabs">${rkTabs('score')}</div>
    <p class="note">${t('sc.how')}</p>
    <div id="sctable"></div>
    <div class="grid cols2 section">
      <div class="card"><h2>${t('sc.close')}</h2><p class="small mute">${t('sc.close.s')}</p>${close.length ? topList(close, (n) => esc(t('sc.need', { n: n.score_need }))) : '<p class="mute">–</p>'}</div>
      <div class="card"><h2>${t('sc.lowup')}</h2><p class="small mute">${t('sc.lowup.s')}</p>${lowUp.length ? topList(lowUp, (n) => upPct(n.uptime30)) : '<p class="mute">–</p>'}</div>
    </div>
    <p class="small mute section">${t('sc.login')}</p>`;
  const cols = [
    { k: 'pos', label: '#', v: (r) => r.rank_score, h: (r) => `<span class="dim num">${r.rank_score}</span> ${moveTag(r)}`, asc: true },
    { k: 'name', label: t('col.node'), v: (r) => r.alias, h: (r) => `<span class="peer"><span class="dot" style="background:${hexColor(r.color)}"></span>${nodeLink(r.pk)}</span>`, asc: true },
    { k: 'score', label: t('sc.col.score'), v: (r) => r.score, h: (r) => `<b class="num">${nf(r.score, 1)}</b>`, r: true },
    { k: 'good', label: t('sc.col.good'), v: (r) => r.score_parts.good, h: (r) => `<span class="num" title="${esc(t('sc.goodpeers', { n: r.score_parts.good_peers }))}">${nf(r.score_parts.good, 1)} <span class="dim small">/ 60</span></span>`, r: true, cls: 'hide-m' },
    { k: 'posn', label: t('sc.col.pos'), v: (r) => r.score_parts.position, h: (r) => `<span class="num">${nf(r.score_parts.position, 1)} <span class="dim small">/ 40</span></span>`, r: true, cls: 'hide-m' },
    { k: 'up', label: t('sc.col.up'), v: (r) => r.uptime30, h: (r) => `<span class="num">${upPct(r.uptime30)}</span>`, r: true },
  ];
  sortable(document.getElementById('sctable'), cols, ranked, { key: 'pos', asc: true });
}

// Score card on a node page.
function scoreCard(n) {
  if (n.score == null) return '';
  const head = n.ranked
    ? `<div class="scbig"><b>${nf(n.score, 1)}</b><span class="dim"> / 100</span></div><div>${t('sc.rank', { r: n.rank_score, of: graph.network.ranked })} ${moveTag(n)}</div>`
    : `<div class="scbig"><b>${nf(n.score, 1)}</b><span class="dim"> / 100</span></div><div class="mute">${t('sc.unranked')}: ${esc(whyText(n))}</div>`;
  return `<section class="section card"><h2>${t('rk.score')} <a href="/rankings/score" data-link>${t('top.all')} →</a></h2>
    <div class="scrow"><div>${head}</div>
      <dl class="kv"><dt>${t('sc.col.good')}</dt><dd>${nf(n.score_parts.good, 1)} / 60 <span class="dim small">(${esc(t('sc.goodpeers', { n: n.score_parts.good_peers }))})</span></dd>
        <dt>${t('sc.col.pos')}</dt><dd>${nf(n.score_parts.position, 1)} / 40</dd>
        <dt>${t('sc.col.up')}</dt><dd>× ${upPct(n.uptime30)}</dd></dl>
      <div class="sctrail">${spark(n.score_trail)}${n.score_trail?.length > 1 ? `<div class="small dim">${t('sc.trail')}</div>` : ''}</div></div>
    <div id="suggest"></div></section>`;
}

// Channels worth opening, for the node's own operator (logged in with that node).
function suggestions(pk, g) {
  const adj = new Map();
  const link = (a, b) => { if (!adj.has(a)) adj.set(a, new Set()); adj.get(a).add(b); };
  for (const c of g.channels) { link(c.n1, c.n2); link(c.n2, c.n1); }
  const dist = new Map([[pk, 0]]); const q = [pk];
  while (q.length) { const x = q.shift(); for (const y of adj.get(x) || []) if (!dist.has(y)) { dist.set(y, dist.get(x) + 1); q.push(y); } }
  const me = idx.node.get(pk);
  const G = me?.score_parts?.g || 0;
  const gain = 60 * (1 - Math.exp(-(G + 1) / 8)) - 60 * (1 - Math.exp(-G / 8));
  const mine = adj.get(pk) || new Set();
  const cands = g.nodes.filter((n) => n.pk !== pk && n.stable && n.sockets?.length && !mine.has(n.pk))
    .map((n) => ({ n, d: dist.get(n.pk) ?? 99 }))
    .sort((a, b) => Math.min(b.d, 4) - Math.min(a.d, 4) || b.n.score - a.n.score).slice(0, 5);
  const help = g.nodes.filter((n) => n.unranked_why === 'peers' && n.score_need <= 2 && n.pk !== pk && !mine.has(n.pk) && n.sockets?.length)
    .sort((a, b) => a.score_need - b.score_need || b.score - a.score).slice(0, 5);
  const sock = (n) => n.sockets.find((x) => !x.includes('.onion')) || n.sockets[0];
  const row = (n, extra) => `<li><span class="dot" style="background:${hexColor(n.color)}"></span><span class="who">${nodeLink(n.pk)} <span class="small dim">· ${extra}</span></span><span class="val">${copyBtn(`${n.pk}@${sock(n)}`, t('sc.copy'))}</span></li>`;
  return `<div class="section"><h3>${t('sc.sug')}</h3><p class="small mute">${t('sc.sug.s', { p: nf(gain * (me?.uptime30 ?? 1), 1), m: cap(g.network.score_channel_median) })}</p>
    ${cands.length ? `<ol class="toplist">${cands.map(({ n, d }) => row(n, `${d >= 99 ? t('sc.noroute') : t('sc.hops', { n: d })} · ${t('sc.col.up').toLowerCase()} ${upPct(n.uptime30)}`)).join('')}</ol>` : '<p class="mute">–</p>'}
    ${help.length ? `<h3>${t('sc.help')}</h3><p class="small mute">${t('sc.help.s')}</p><ol class="toplist">${help.map((n) => row(n, t('sc.need', { n: n.score_need }))).join('')}</ol>` : ''}</div>`;
}

const METRICS = {
  capacity: 'cap', channels: 'ch', central: 'bc', peers: 'peers', cheap: 'out', expensive: 'out', age: 'first',
};
// The fee tabs sort by the median outbound fee; only nodes that charge one are listed there.
const FEE_TABS = { cheap: true, expensive: false };
async function pageRankings(metric) {
  setNav('rankings'); setTitle(t('rk.title'));
  const g = await loadGraph(); await loadDir();
  if (metric === 'score' || !metric) return pageScore();
  if (!METRICS[metric]) metric = 'capacity';
  let all = g.nodes.filter((n) => n.channels > 0);
  if (metric in FEE_TABS) all = all.filter((n) => Number.isFinite(n.fee_out?.median));
  $app.innerHTML = `<h1>${t('rk.title')}</h1><p class="mute">${t('rk.sub')}</p>
    <div class="tabs">${rkTabs(metric)}</div>
    <input type="text" id="rkfilter" placeholder="${esc(t('rk.filter'))}" style="max-width:320px;width:100%;margin-bottom:10px">
    <div id="rktable"></div>`;
  const cols = [
    { k: 'pos', label: '#', h: (r, i) => `<span class="dim num">${i + 1}</span>` },
    { k: 'name', label: t('col.node'), v: (r) => r.alias, h: (r) => `<span class="peer"><span class="dot" style="background:${hexColor(r.color)}"></span>${nodeLink(r.pk)}</span>${opName(r.pk) && opName(r.pk) !== r.alias ? `<div class="small dim">${esc(opName(r.pk))}</div>` : ''}`, asc: true },
    { k: 'cap', label: t('col.capacity'), v: (r) => r.capacity, h: (r) => `<span class="num" ${capTitle(r.capacity)}>${cap(r.capacity)}</span>`, r: true },
    { k: 'ch', label: t('col.channels'), v: (r) => r.channels, h: (r) => `<span class="num">${nf(r.channels)}</span>`, r: true },
    { k: 'peers', label: t('col.peers'), v: (r) => r.peers, h: (r) => `<span class="num">${nf(r.peers)}</span>`, r: true, cls: 'hide-m' },
    { k: 'bc', label: t('col.central'), title: t('top.central.help'), v: (r) => r.betweenness, h: (r) => `<span class="num">${pct(r.betweenness)}</span>`, r: true },
    { k: 'out', label: t('col.outmed'), v: (r) => r.fee_out?.median, h: (r) => `<span class="num">${nf(r.fee_out?.median, 1)}</span>`, r: true, asc: true },
    { k: 'in', label: t('col.inmed'), v: (r) => r.fee_in?.median, h: (r) => `<span class="num">${nf(r.fee_in?.median, 1)}</span>`, r: true, asc: true, cls: 'hide-m' },
    { k: 'net', label: t('col.net'), h: (r) => `${r.tor ? '<span class="badge tor">Tor</span> ' : ''}${r.clearnet ? '<span class="badge net">IP</span>' : ''}`, cls: 'hide-m nowrap' },
    { k: 'first', label: t('col.first'), v: (r) => r.first_seen, h: (r) => `<span class="small" title="${esc(dateStr(r.first_seen, true))}">${dateStr(r.first_seen)}</span>`, r: true, asc: true, cls: 'hide-m' },
  ];
  const key = METRICS[metric];
  const asc = metric in FEE_TABS ? FEE_TABS[metric] : !!cols.find((c) => c.k === key).asc;
  const tbl = sortable(document.getElementById('rktable'), cols, all, { key, asc });
  document.getElementById('rkfilter').addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    tbl.set(q ? all.filter((n) => n.alias.toLowerCase().includes(q) || n.pk.startsWith(q) || (opName(n.pk) || '').toLowerCase().includes(q)) : all);
  });
}

async function pageActivity() {
  setNav('activity'); setTitle(t('act.title'));
  const [g, h] = await Promise.all([loadGraph(), loadHist(), loadDir()]);
  const newCh = g.channels.filter((c) => !c.splices).sort((a, b) => (b.created || 0) - (a.created || 0)).slice(0, 40);
  $app.innerHTML = `<h1>${t('act.title')}</h1><p class="mute">${t('act.sub')}</p>
    <p class="note">${t('node.history.note', { since: h.since ? dateStr(h.since, true) : '–' })}</p>
    <p class="note">${t('mv.note')}</p>
    <div class="grid act4">
      <div class="card"><h2>${t('top.newch')}</h2><ul class="feed">${newCh.map((c) => `<li><time title="${esc(dateStr(c.created, true))}">${esc(ago(c.created))}</time><span>${openPair(c.n1, c.n2, c.opener)}</span><span class="small"><a class="mono" href="/channel/${esc(c.id)}" data-link>${esc(c.short_id)}</a> · <span ${capTitle(c.capacity)}>${cap(c.capacity)}</span></span></li>`).join('')}</ul></div>
      <div class="card"><h2>${t('cl.recent')}</h2>${g.closed_log?.length ? `<ul class="feed">${g.closed_log.slice(0, 40).map((c) => `<li><time title="${esc(dateStr(c.closed_at, true))}">${esc(ago(c.closed_at))}</time><span>${nodeLink(c.n1)} ⇄ ${nodeLink(c.n2)} ${closeTag(c)}</span><span class="small"><a class="mono" href="/channel/${esc(c.id)}" data-link>${esc(c.short_id)}</a> · <span ${capTitle(c.capacity)}>${cap(c.capacity)}</span> · ${esc(t('cl.lived', { d: span(c.closed_at - c.created) }))}</span></li>`).join('')}</ul>` : `<p class="mute">–</p>`}</div>
      <div class="card"><h2>${t('sp.recent')}</h2>${g.splice_log?.length || g.splice_pending?.length ? `<ul class="feed">${(g.splice_pending || []).map(pendingRow).join('')}${(g.splice_log || []).slice(0, 40).map((x) => `<li><time title="${esc(dateStr(x.t, true))}">${esc(ago(x.t))}</time><span>${splicePair(x.n1, x.n2, x.funder)} <span class="ktag k-splice">${esc(t(x.delta >= 0 ? 'sp.in' : 'sp.out'))} ${esc(signedCap(x.delta))}</span></span><span class="small"><a class="mono" href="/channel/${esc(x.live)}" data-link>${esc(x.to.short_id)}</a> · ${cap(x.from.capacity)} → <span ${capTitle(x.to.capacity)}>${cap(x.to.capacity)}</span></span></li>`).join('')}</ul><p class="small dim">${t('sp.funder.note')}</p>` : `<p class="mute">–</p>`}</div>
      <div class="card"><h2>${t('top.changes')}</h2>${feedList(realFeeChanges(h.changes).slice(0, 150))}</div>
    </div>`;
}

async function pageTowers() {
  setNav('watchtowers'); setTitle(t('wt.title'));
  await Promise.all([loadGraph(), loadDir()]);
  const st = await loadTowerStatus();
  const rank = { ok: 0, warn: 1, none: 2, bad: 3 };
  const list = towerList().map((w) => ({ ...w, st: st.towers?.[w.uri] }))
    .sort((a, b) => rank[towerState(a.st, a.impl)[0]] - rank[towerState(b.st, b.impl)[0]] || a.operator.localeCompare(b.operator, loc(), { sensitivity: 'base' }));
  const row = (w) => {
    const [cls, label, title] = towerState(w.st, w.impl);
    const r = w.st?.recent;
    const share = r ? [...r].filter((c) => c === '1').length / r.length : null;
    const when = w.st?.last_try ? ` · ${t('wt.checked', { ago: ago(w.st.last_try) })}` : '';
    return `<div class="card wt">
      <div class="wt-h"><span class="name">${esc(w.operator || alias(w.node || w.pk))}</span>
        <span class="badge ${w.impl === 'cln' ? 'cln' : 'lnd'}" title="${esc(t(w.impl === 'cln' ? 'wt.impl.cln' : 'wt.impl.lnd'))}">${w.impl === 'cln' ? 'CLN' : 'LND'}</span>
        <span class="wt-st ${cls}" title="${esc(title)}"><span class="wdot"></span>${esc(label)}</span></div>
      <div class="small"><span class="dim">${t('wt.node')}:</span> ${w.node ? `<span class="peer"><span class="dot" style="background:${color(w.node)}"></span>${nodeLink(w.node)}</span>` : `<span class="dim">${t('wt.nonode')}</span>`}</div>
      <div class="addr"><span class="badge ${w.host.endsWith('.onion') ? 'tor' : 'net'}">${w.host.endsWith('.onion') ? 'Tor' : w.host.startsWith('[') ? 'IPv6' : /^[0-9.]+$/.test(w.host) ? 'IPv4' : 'DNS'}</span><code class="wturi">${esc(w.uri)}</code>${copyBtn(w.uri, t('wt.copy'))}</div>
      <div class="small dim">${share != null ? esc(t('wt.24h', { v: pct(share) })) : ''}${esc(when)}</div>
    </div>`;
  };
  $app.innerHTML = `<h1>${t('wt.title')}</h1><p class="mute">${t('wt.sub')}</p>
    ${list.length ? `<div class="grid cols2">${list.map(row).join('')}</div>` : `<p class="mute">${t('wt.none')}</p>`}
    <section class="section card wt-how">
      <p>${t('wt.howto', { cmd: `<code>lncli wtclient add &lt;${esc(t('wt.uri'))}&gt;</code>`, conf: '<code>wtclient.active=true</code>' })}</p>
      <p>${t('wt.howto.cln', { cmd: `<code>lightning-cli registertower &lt;${esc(t('wt.uri'))}&gt;</code>` })}</p>
      <p class="small dim">${t('wt.note')}</p>
      <p class="small">${t('wt.add')} <a href="/card" data-link>${t('wt.add.go')}</a></p>
    </section>`;
}

async function pageSearch(q) {
  setNav(''); setTitle(q);
  q = String(q || '').trim();
  const [g] = await Promise.all([loadGraph(), loadDir()]);
  const ql = q.toLowerCase();
  if (/^[0-9a-f]{66}$/.test(ql)) return go(`/node/${ql}`, true);
  if (/^\d+x\d+x\d+$/.test(ql) && idx.chBySid.has(ql)) return go(`/channel/${idx.chBySid.get(ql).id}`, true);
  if (/^\d{15,20}$/.test(ql) && idx.ch.has(ql)) return go(`/channel/${ql}`, true);
  const nodes = ql ? g.nodes.filter((n) => n.alias.toLowerCase().includes(ql) || n.pk.startsWith(ql) || (opName(n.pk) || '').toLowerCase().includes(ql) || (n.sockets || []).some((s) => s.toLowerCase().includes(ql))) : [];
  const chans = ql.length >= 3 ? g.channels.filter((c) => c.short_id.startsWith(ql) || c.id.startsWith(ql) || c.txid.startsWith(ql)).slice(0, 30) : [];
  if (ql.length >= 2) {
    try {
      const r = await api(`/search?searchText=${encodeURIComponent(q)}`);
      for (const n of r.nodes || []) if (!nodes.some((x) => x.pk === n.public_key)) nodes.push({ pk: n.public_key, alias: n.alias, capacity: n.capacity, channels: n.channels });
      for (const c of r.channels || []) if (!chans.some((x) => String(x.id) === String(c.id))) chans.push(idx.ch.get(String(c.id)) || { id: c.id, short_id: c.short_id, capacity: c.capacity });
    } catch { /* local results only */ }
  }
  if (nodes.length === 1 && !chans.length) return go(`/node/${nodes[0].pk}`, true);
  if (chans.length === 1 && !nodes.length) return go(`/channel/${chans[0].id}`, true);
  $app.innerHTML = `<h1>${t('sr.title', { q: esc(q) })}</h1>
    ${!nodes.length && !chans.length ? `<p class="mute">${t('sr.none')}</p>` : ''}
    ${nodes.length ? `<div class="card section"><h2>${t('sr.nodes')} (${nodes.length})</h2>${topList(nodes.sort((a, b) => (b.capacity || 0) - (a.capacity || 0)), (n) => `${cap(n.capacity)} · ${nf(n.channels)} ${t('u.ch')}`)}</div>` : ''}
    ${chans.length ? `<div class="card section"><h2>${t('sr.channels')} (${chans.length})</h2><ul class="feed">${chans.map((c) => `<li><a class="mono" href="/channel/${esc(c.id)}" data-link>${esc(c.short_id)}</a>${c.n1 ? `<span>${nodeLink(c.n1)} ⇄ ${nodeLink(c.n2)}</span>` : ''}<span class="val small">${cap(c.capacity)}</span></li>`).join('')}</ul></div>` : ''}`;
}

// ---------- suggestions as you type ----------
function suggestNodes(q) {
  q = q.trim().toLowerCase();
  if (!q || !graph) return [];
  const out = [];
  for (const n of graph.nodes) {
    const alias = (n.alias || '').toLowerCase(); const op = (opName(n.pk) || '').toLowerCase();
    let score = -1;
    if (alias.startsWith(q) || op.startsWith(q)) score = 3;
    else if (alias.split(/[\s_.-]+/).some((w) => w.startsWith(q))) score = 2;
    else if (alias.includes(q) || op.includes(q)) score = 1;
    else if (n.pk.startsWith(q)) score = 1;
    // One letter: only names starting with it (or a word in them); from two on, anywhere.
    if (score >= 0 && (q.length > 1 || score >= 2)) out.push([score, n]);
  }
  return out.sort((a, b) => b[0] - a[0] || (b[1].capacity || 0) - (a[1].capacity || 0)).slice(0, 8).map((x) => x[1]);
}
function attachSuggest(form) {
  const input = form?.querySelector('input'); if (!input) return;
  form.style.position = 'relative';
  const box = document.createElement('ul'); box.className = 'suggest'; box.hidden = true; form.appendChild(box);
  let items = []; let sel = -1;
  const close = () => { box.hidden = true; sel = -1; };
  const draw = () => {
    box.innerHTML = items.map((n, i) => `<li class="${i === sel ? 'on' : ''}" data-pk="${esc(n.pk)}"><span class="dot" style="background:${hexColor(n.color)}"></span><span class="sa">${esc(n.alias || n.pk.slice(0, 16))}${opName(n.pk) && opName(n.pk) !== n.alias ? ` <span class="dim">· ${esc(opName(n.pk))}</span>` : ''}</span><span class="sv dim small">${cap(n.capacity)}</span></li>`).join('');
    box.hidden = !items.length;
  };
  input.addEventListener('input', async () => {
    if (!graph) { try { await loadGraph(); } catch { return; } }
    items = suggestNodes(input.value); sel = -1; draw();
  });
  input.addEventListener('keydown', (e) => {
    if (box.hidden) return;
    if (e.key === 'ArrowDown') { sel = Math.min(items.length - 1, sel + 1); draw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { sel = Math.max(-1, sel - 1); draw(); e.preventDefault(); }
    else if (e.key === 'Enter' && sel >= 0) { e.preventDefault(); const pk = items[sel].pk; close(); input.value = ''; input.blur(); go(`/node/${pk}`); }
    else if (e.key === 'Escape') close();
  });
  box.addEventListener('mousedown', (e) => {
    const li = e.target.closest('li'); if (!li) return;
    e.preventDefault(); close(); input.value = ''; input.blur(); go(`/node/${li.dataset.pk}`);
  });
  input.addEventListener('blur', () => setTimeout(close, 150));
}

// ---------- Lightning2Lightning ----------
const L2 = initL2L({ t, esc, nf, cap, dateStr, ago, nodeLink, copyBtn, setNav, setTitle, loadGraph, go, resetDir, loadDir, opCardBody, dirEntry: (pk) => dir?.[pk], app: $app, lang: () => lang });

// ---------- Blakfire ----------
const BF = initBlakfire({ t, esc, nf, cap, dateStr, ago, nodeLink, copyBtn, setNav, setTitle, loadGraph, go, app: $app, sortable, L2, lang: () => lang });

// ---------- router ----------
function bindSearch(form) {
  attachSuggest(form);
  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = new FormData(form).get('q')?.toString().trim();
    if (q) { form.querySelector('input').blur(); go(`/search?q=${encodeURIComponent(q)}`); }
  });
}

async function route() {
  const p = location.pathname.replace(/\/+$/, '') || '/';
  const qs = new URLSearchParams(location.search);
  window.scrollTo(0, 0);
  $app.innerHTML = `<p class="loading">${t('loading')}</p>`;
  try {
    let m;
    if (p === '/') await pageHome();
    else if ((m = p.match(/^\/node\/([0-9a-fA-F]{66})$/))) await pageNode(m[1]);
    else if ((m = p.match(/^\/channel\/([0-9x]+)$/))) await pageChannel(m[1]);
    else if ((m = p.match(/^\/rankings(?:\/(\w+))?$/))) await pageRankings(m[1]);
    else if (p === '/activity') await pageActivity();
    else if ((m = p.match(/^\/l2l(?:\/(active|done|mine))?$/))) await L2.pageL2L(m[1]);
    else if ((m = p.match(/^\/l2l\/ring\/([0-9a-f]{10})$/))) await L2.pageRing(m[1]);
    else if (p === '/card') await L2.pageCard();
    else if (p === '/blakfire') await BF.pageMarket();
    else if (p === '/blakfire/mine') await BF.pageMine();
    else if ((m = p.match(/^\/blakfire\/order\/([0-9a-f]{12})$/))) await BF.pageOrder(m[1]);
    else if (p === '/watchtowers') await pageTowers();
    else if (p === '/search') await pageSearch(qs.get('q'));
    else { $app.innerHTML = '<h1>404</h1>'; }
  } catch (e) {
    $app.innerHTML = `<p class="err">${esc(t('error', { e: e.message }))}</p>`;
  }
}
function go(url, replace = false) {
  if (replace) history.replaceState(null, '', url); else history.pushState(null, '', url);
  route();
}
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-link]');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  go(a.getAttribute('href'));
});
window.addEventListener('popstate', route);
L2.setRoute(route);
document.getElementById('lang').addEventListener('click', () => {
  lang = lang === 'es' ? 'en' : 'es';
  store.set('nodex.lang', lang);
  const u = new URL(location.href); u.searchParams.delete('lang'); history.replaceState(null, '', u.pathname + u.search);
  applyStatic(); footStatus(); route();
});
bindSearch(document.getElementById('topsearch'));
setInterval(() => { loadGraph(true).catch(() => {}); }, 5 * 60 * 1000);
applyStatic();
route();
