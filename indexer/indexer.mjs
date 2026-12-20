// Nodex indexer: walks the Lightning graph of the BLAKE2b chain through the read-only mempool API,
// computes rankings / centrality / fee stats, and records channel policy changes over time
// (the mempool backend only keeps the CURRENT policy of each channel, not its history).
//
// Output (in DATA_DIR, served read-only by nginx under /data/):
//   graph.json          full snapshot: nodes, channels with both directions' policies, network stats
//   history.json        latest policy changes (newest first), built from history.jsonl
//   history.jsonl       append-only log of every policy change seen since the indexer started
//   policies.json       last known policy per channel direction (internal state)
//   status.json         when the last run started/finished and how it went
//   closed.json         closed channels seen so far and what spent their funding output
//   openers.json        who paid for each channel opening (movers.mjs), null when it can't be told
//   closers.json        who broadcast each force close (movers.mjs)
//   scores.json         daily Nodex score snapshots for 90 days (score.mjs)
//                       (internal cache: a closed channel never changes, so it is looked up once)
//
// Splices: the mempool backend reports a spliced channel as a closed one plus a new one. When
// the transaction that spends a closed channel's funding output is itself the funding of
// another channel between the same two nodes, it was a splice: graph.json links the two
// (`splices` on the surviving channel, `splice_next` for the old ids, `splice_log`).
// Until the new channel is announced (LND waits 36 confirmations, then ~6 more), a spend that
// looks like a splice (splice.mjs) is listed in `splice_pending`, not in `closed_log`, for up
// to SPLICE_WINDOW blocks.

import fs from 'node:fs';
import path from 'node:path';
import { classifySpend, pendingState, SPLICE_WINDOW } from './splice.mjs';
import { traceBack, forceCloser } from './movers.mjs';
import { computeScores, recordDay, trail } from './score.mjs';

const API = (process.env.API_BASE || 'http://mempool-api:8999/api/v1/lightning').replace(/\/+$/, '');
const DATA_DIR = process.env.DATA_DIR || '/data';
const INTERVAL = Number(process.env.INTERVAL_SECONDS || 600) * 1000;
const CONCURRENCY = Number(process.env.CONCURRENCY || 3);
// The transaction endpoints live next to the lightning ones (…/api/v1/tx/…).
const TX_API = API.replace(/\/lightning$/, '');
const HISTORY_KEEP = Number(process.env.HISTORY_KEEP || 5000);

const log = (...a) => console.log(new Date().toISOString(), ...a);

async function get(p, tries = 3, base = API) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(base + p, { signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`HTTP ${r.status} ${p}`);
      return { json: await r.json(), headers: r.headers };
    } catch (e) {
      if (i >= tries) throw e;
      await new Promise((res) => setTimeout(res, 1000 * i));
    }
  }
}

async function pool(items, fn, n = CONCURRENCY) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      try { out[i] = await fn(items[i]); } catch (e) { out[i] = null; log('warn', e.message); }
    }
  }));
  return out;
}

function writeAtomic(name, obj) {
  const f = path.join(DATA_DIR, name);
  const tmp = f + '.tmp';
  fs.writeFileSync(tmp, typeof obj === 'string' ? obj : JSON.stringify(obj));
  fs.renameSync(tmp, f);
}

function readJson(name, dflt) {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8')); } catch { return dflt; }
}

const ts = (v) => (v == null ? null : typeof v === 'number' ? v : Math.floor(Date.parse(v) / 1000) || null);

function policyOf(side) {
  if (!side || side.fee_rate == null && side.base_fee_mtokens == null) return null;
  return {
    base: Number(side.base_fee_mtokens ?? 0),       // msat
    ppm: Number(side.fee_rate ?? 0),
    cltv: Number(side.cltv_delta ?? 0),
    min: Number(side.min_htlc_mtokens ?? 0),        // msat
    max: Number(side.max_htlc_mtokens ?? 0),        // msat
    disabled: !!Number(side.is_disabled ?? 0),
    updated: ts(side.updated_at),
  };
}

function quantiles(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const q = (p) => {
    const i = (s.length - 1) * p; const lo = Math.floor(i); const hi = Math.ceil(i);
    return s[lo] + (s[hi] - s[lo]) * (i - lo);
  };
  return { n: s.length, min: s[0], p25: q(0.25), median: q(0.5), p75: q(0.75), max: s[s.length - 1], avg: s.reduce((a, b) => a + b, 0) / s.length };
}

// Brandes betweenness + closeness on the undirected, unweighted peer graph.
function centrality(pks, adj) {
  const bc = Object.fromEntries(pks.map((p) => [p, 0]));
  const close = {};
  for (const s of pks) {
    const S = []; const P = {}; const sigma = {}; const d = {};
    for (const v of pks) { P[v] = []; sigma[v] = 0; d[v] = -1; }
    sigma[s] = 1; d[s] = 0;
    const Q = [s];
    while (Q.length) {
      const v = Q.shift(); S.push(v);
      for (const w of adj[v] || []) {
        if (d[w] < 0) { Q.push(w); d[w] = d[v] + 1; }
        if (d[w] === d[v] + 1) { sigma[w] += sigma[v]; P[w].push(v); }
      }
    }
    const reach = pks.filter((v) => v !== s && d[v] > 0);
    const sum = reach.reduce((a, v) => a + d[v], 0);
    // Wasserman-Faust closeness: works for disconnected graphs
    close[s] = sum > 0 ? (reach.length / (pks.length - 1)) * (reach.length / sum) : 0;
    const delta = Object.fromEntries(pks.map((v) => [v, 0]));
    while (S.length) {
      const w = S.pop();
      for (const v of P[w]) delta[v] += (sigma[v] / sigma[w]) * (1 + delta[w]);
      if (w !== s) bc[w] += delta[w];
    }
  }
  const n = pks.length;
  const norm = n > 2 ? (n - 1) * (n - 2) : 1; // undirected: each pair counted twice above
  for (const p of pks) bc[p] = bc[p] / norm;
  return { bc, close };
}

async function run() {
  const started = new Date().toISOString();
  writeAtomic('status.json', { ...readJson('status.json', {}), running: true, started });

  // 1. Seed node list from the rankings, then BFS through channel peers.
  const seeds = new Set();
  for (const p of ['/nodes/rankings/connectivity', '/nodes/rankings/liquidity', '/nodes/rankings/age']) {
    const { json } = await get(p);
    for (const n of json) seeds.add(n.publicKey);
  }
  const known = new Set(seeds);
  const queue = [...seeds];
  const channelIds = new Set();
  const nodeChannelCount = {};
  while (queue.length) {
    const batch = queue.splice(0, queue.length);
    await pool(batch, async (pk) => {
      let index = 0; let total = Infinity;
      while (index < total) {
        const { json, headers } = await get(`/channels?public_key=${pk}&status=open&index=${index}`);
        total = Number(headers.get('x-total-count') || 0);
        if (!json.length) break;
        for (const c of json) {
          channelIds.add(String(c.id));
          const peer = c.node?.public_key;
          if (peer && !known.has(peer)) { known.add(peer); queue.push(peer); }
        }
        index += json.length;
      }
      nodeChannelCount[pk] = total === Infinity ? 0 : total;
    });
  }

  // 2. Channel details (both directions' policies).
  const chRaw = await pool([...channelIds], (id) => get(`/channels/${id}`).then((r) => r.json));
  const channels = [];
  for (const c of chRaw) {
    if (!c || !c.node_left || !c.node_right) continue;
    channels.push({
      id: String(c.id), short_id: c.short_id, capacity: Number(c.capacity),
      txid: c.transaction_id, vout: c.transaction_vout, status: c.status,
      created: ts(c.created), updated: ts(c.updated_at),
      n1: c.node_left.public_key, n2: c.node_right.public_key,
      p1: policyOf(c.node_left), p2: policyOf(c.node_right), // p1 = what n1 charges to forward n1 -> n2
    });
  }

  // 3. Node details.
  const pks = [...known];
  const nodeRaw = await pool(pks, (pk) => get(`/nodes/${pk}`).then((r) => r.json));
  const nodes = {};
  pks.forEach((pk, i) => {
    const n = nodeRaw[i];
    if (!n) return;
    const sockets = String(n.sockets || '').split(',').map((s) => s.trim()).filter(Boolean);
    nodes[pk] = {
      pk, alias: n.alias || pk.slice(0, 20), color: n.color || null,
      first_seen: ts(n.first_seen), updated: ts(n.updated_at),
      sockets, tor: sockets.some((s) => s.includes('.onion')), clearnet: sockets.some((s) => !s.includes('.onion')),
      country: n.country?.en || null, country_es: n.country?.es || null, iso: n.iso_code || null,
      city: n.city?.en || null, as_org: n.as_organization || null, as_number: n.as_number || null,
      features: (n.features || []).filter((f) => f.is_known).map((f) => f.name),
      capacity: 0, channels: 0, peers: 0,
    };
  });

  // 4. Aggregates per node.
  const adjSet = Object.fromEntries(Object.keys(nodes).map((p) => [p, new Set()]));
  const outFees = {}; const inFees = {}; const outBase = {}; const inBase = {};
  for (const c of channels) {
    for (const [me, other, mine, theirs] of [[c.n1, c.n2, c.p1, c.p2], [c.n2, c.n1, c.p2, c.p1]]) {
      const n = nodes[me];
      if (!n) continue;
      n.capacity += c.capacity; n.channels += 1;
      if (nodes[other]) adjSet[me].add(other);
      if (mine && !mine.disabled) { (outFees[me] ||= []).push(mine.ppm); (outBase[me] ||= []).push(mine.base); }
      if (theirs && !theirs.disabled) { (inFees[me] ||= []).push(theirs.ppm); (inBase[me] ||= []).push(theirs.base); }
      n.newest_channel = Math.max(n.newest_channel || 0, c.created || 0);
    }
  }
  const adj = Object.fromEntries(Object.entries(adjSet).map(([k, v]) => [k, [...v]]));
  const { bc, close } = centrality(Object.keys(nodes), adj);
  for (const n of Object.values(nodes)) {
    n.peers = adj[n.pk].length;
    n.betweenness = bc[n.pk];
    n.closeness = close[n.pk];
    n.fee_out = quantiles(outFees[n.pk] || []);
    n.fee_in = quantiles(inFees[n.pk] || []);
    n.base_out = quantiles(outBase[n.pk] || []);
    n.base_in = quantiles(inBase[n.pk] || []);
  }
  const rank = (key) => Object.values(nodes).sort((a, b) => (b[key] || 0) - (a[key] || 0)).forEach((n, i) => { n[`rank_${key}`] = i + 1; });
  ['capacity', 'channels', 'betweenness', 'peers'].forEach(rank);

  // 4b. Splices. Closed channels of every known node, each looked up once and cached with
  // the transaction that spent its funding output.
  const closedCache = readJson('closed.json', {});
  const closedIds = new Set();
  await pool(Object.keys(nodes), async (pk) => {
    let index = 0; let total = Infinity;
    while (index < total) {
      const { json, headers } = await get(`/channels?public_key=${pk}&status=closed&index=${index}`);
      total = Number(headers.get('x-total-count') || 0);
      if (!json.length) break;
      for (const c of json) closedIds.add(String(c.id));
      index += json.length;
    }
  });
  await pool([...closedIds].filter((id) => !closedCache[id]?.spent_by || !closedCache[id]?.closed_at), async (id) => {
    const d = (await get(`/channels/${id}`)).json;
    const e = {
      id, short_id: d.short_id, capacity: Number(d.capacity), txid: d.transaction_id, vout: d.transaction_vout,
      created: ts(d.created), n1: d.node_left?.public_key, n2: d.node_right?.public_key, spent_by: null,
    };
    try {
      const o = (await get(`/tx/${e.txid}/outspend/${e.vout}`, 3, TX_API)).json;
      if (o?.spent && o.txid) { e.spent_by = o.txid; e.closed_at = o.status?.block_time || null; }
    } catch { /* retried next run */ }
    closedCache[id] = e;
  });
  writeAtomic('closed.json', closedCache);
  const pair = (a, b) => [a, b].sort().join(':');
  const byFunding = new Map();
  for (const c of [...Object.values(closedCache), ...channels]) byFunding.set(c.txid, c);
  const prevOf = {}; const splice_next = {};
  for (const c of Object.values(closedCache)) {
    const nxt = c.spent_by && byFunding.get(c.spent_by);
    if (!nxt || nxt.id === c.id || pair(nxt.n1, nxt.n2) !== pair(c.n1, c.n2)) continue;
    prevOf[nxt.id] = c; splice_next[c.id] = { id: nxt.id, short_id: nxt.short_id, old_short_id: c.short_id };
  }
  // Spent by something that looks like a splice but no new channel between the same nodes
  // is in the graph yet: a splice waiting for its announcement, not a close (splice.mjs).
  let tip = null;
  try { tip = Number((await get('/blocks/tip/height', 3, TX_API)).json) || null; } catch { /* retried next run */ }
  await pool(Object.values(closedCache).filter((c) => c.spent_by && !splice_next[c.id] && (!c.spend || !c.spend.height)), async (c) => {
    const tx = (await get(`/tx/${c.spent_by}`, 3, TX_API)).json;
    c.spend = { ...classifySpend(tx, c.txid, c.vout), height: tx.status?.block_height || null };
  });
  writeAtomic('closed.json', closedCache);
  const splice_pending = [];
  for (const c of Object.values(closedCache)) {
    if (!c.spent_by || splice_next[c.id] || !c.spend?.splice) continue;
    const st = tip ? pendingState(c.spend.height, tip) : { pending: true, confs: null };
    if (!st.pending) continue;
    splice_pending.push({
      id: c.id, short_id: c.short_id, capacity: c.capacity, n1: c.n1, n2: c.n2, created: c.created,
      t: c.closed_at || null, spent_by: c.spent_by, height: c.spend.height, confs: st.confs, window: SPLICE_WINDOW,
      new_capacity: c.spend.out, delta: c.spend.out != null ? c.spend.out - c.capacity : null,
    });
  }
  splice_pending.sort((a, b) => (b.t || 9e9) - (a.t || 9e9));   // unconfirmed first
  const pendingIds = new Set(splice_pending.map((x) => x.id));
  const splice_log = [];
  const link = (c) => ({ id: c.id, short_id: c.short_id, capacity: c.capacity, created: c.created });
  for (const c of channels) {
    const chain = [];
    for (let p = prevOf[c.id]; p && chain.length < 100; p = prevOf[p.id]) chain.unshift(link(p));
    if (!chain.length) continue;
    c.splices = chain;                      // oldest first: how the channel looked before each splice
    c.first_open = chain[0].created;        // the channel has been open since then, not since its last splice
    [...chain, link(c)].forEach((cur, i, all) => {
      if (i) splice_log.push({ t: cur.created, n1: c.n1, n2: c.n2, from: all[i - 1], to: cur, delta: cur.capacity - all[i - 1].capacity, live: c.id });
    });
  }
  // Who put the money in. A splice-in spends the old funding output plus coins from one
  // node's wallet. Walking those coins back (first input, a few hops) usually reaches an
  // earlier channel funding or splice paid from the same wallet: if that channel has exactly
  // one of the two nodes, that node funded this splice. No guess is shown when it is unclear.
  const funderCache = readJson('funders.json', {});
  const pairOf = new Map();
  for (const c of [...Object.values(closedCache), ...channels]) {
    if (!pairOf.has(c.txid)) pairOf.set(c.txid, []);
    pairOf.get(c.txid).push([c.n1, c.n2]);
  }
  const txCache = new Map();
  const getTx = async (id) => {
    if (!txCache.has(id)) txCache.set(id, (await get(`/tx/${id}`, 3, TX_API)).json);
    return txCache.get(id);
  };
  await pool(splice_log.filter((x) => x.delta > 0 && !funderCache[x.to.id]), async (x) => {
    const live = channels.find((c) => c.id === x.to.id) || closedCache[x.to.id];
    const oldTxid = (closedCache[x.from.id] || {}).txid;
    const tx = await getTx(live.txid);
    for (const vin of tx.vin) {
      if (vin.txid === oldTxid) continue;
      let t = vin.txid;
      for (let hop = 0; hop < 6 && t; hop++) {
        const hits = (pairOf.get(t) || []).map(([a, b]) => [a, b].filter((pk) => pk === x.n1 || pk === x.n2));
        const one = hits.find((h) => h.length === 1);
        if (one) { funderCache[x.to.id] = { pk: one[0], hops: hop }; return; }
        if (hits.length) return;            // a channel between the same two nodes: can't tell
        const pt = await getTx(t);
        t = pt?.vin?.[0] && !pt.vin[0].is_coinbase ? pt.vin[0].txid : null;
      }
    }
  });
  writeAtomic('funders.json', funderCache);
  for (const x of splice_log) if (funderCache[x.to.id]) x.funder = funderCache[x.to.id].pk;
  const funderOf = Object.fromEntries(splice_log.filter((x) => x.funder).map((x) => [x.to.id, x.funder]));
  for (const c of channels) {
    if (funderOf[c.id]) c.splice_funder = funderOf[c.id];
    for (const p of c.splices || []) if (funderOf[p.id]) p.funder = funderOf[p.id];
  }
  splice_log.sort((a, b) => (b.t || 0) - (a.t || 0));
  for (const c of channels) if (c.splices) for (const pk of [c.n1, c.n2]) if (nodes[pk]) nodes[pk].splices = (nodes[pk].splices || 0) + c.splices.length;

  // 4c. Who opened each channel and who forced each force close (movers.mjs). Results are
  // cached; a channel the walk could not tell is tried again once a day, a force close whose
  // outputs are still locked every 6 hours for 60 days.
  const openers = readJson('openers.json', {});
  const closers = readJson('closers.json', {});
  const txNodes = new Map();
  const addTx = (txid, c) => { if (!txid) return; if (!txNodes.has(txid)) txNodes.set(txid, []); txNodes.get(txid).push([c.n1, c.n2]); };
  for (const c of [...Object.values(closedCache), ...channels]) { addTx(c.txid, c); addTx(c.spent_by, c); }
  const openerByTx = new Map();
  const nowS = Math.floor(Date.now() / 1000);
  const roots = [...Object.values(closedCache), ...channels].filter((c) => !prevOf[c.id]).sort((a, b) => (a.created || 0) - (b.created || 0));
  for (const c of roots) if (openers[c.id]?.pk) openerByTx.set(c.txid, openers[c.id].pk);
  for (const c of roots) {
    const o = openers[c.id];
    if (o?.pk || (o && nowS - o.at < 86400)) continue;
    try {
      const pk = await traceBack(await getTx(c.txid), [c.n1, c.n2], txNodes, getTx, { openerOf: (t) => openerByTx.get(t) });
      openers[c.id] = { pk: pk || null, at: nowS };
      if (pk) openerByTx.set(c.txid, pk);
    } catch (e) { log('warn opener', c.id, e.message); }
  }
  writeAtomic('openers.json', openers);
  const outspends = async (t) => (await get(`/tx/${t}/outspends`, 3, TX_API)).json;
  for (const c of Object.values(closedCache)) {
    if (c.spend?.why !== 'commitment' || !c.spent_by) continue;
    const k = closers[c.id];
    if (k?.pk || (k && (nowS - k.at < 6 * 3600 || nowS - (c.closed_at || nowS) > 60 * 86400))) continue;
    try {
      const r = await forceCloser(await getTx(c.spent_by), [c.n1, c.n2], txNodes, getTx, outspends);
      closers[c.id] = { ...r, at: nowS };
    } catch (e) { log('warn closer', c.id, e.message); }
  }
  writeAtomic('closers.json', closers);
  const rootOf = (c) => { let r = c; for (let p = prevOf[r.id], n = 0; p && n < 100; p = prevOf[p.id], n++) r = p; return r; };
  for (const c of channels) { const pk = openers[rootOf(c).id]?.pk; if (pk) c.opener = pk; }

  // 4d. Nodex score (score.mjs), with a daily snapshot to show who moves up or down.
  const { scores, median: scoreMedian } = computeScores(nodes, channels, readJson('uptime.json', { nodes: {} }));
  const scoreHist = readJson('scores.json', { days: {} });
  const { moves } = recordDay(scoreHist, scores);
  writeAtomic('scores.json', scoreHist);
  const rankedList = Object.entries(scores).filter(([, x]) => x.ranked).sort((a, b) => b[1].score - a[1].score);
  const rankOf = Object.fromEntries(rankedList.map(([pk], i) => [pk, i + 1]));
  for (const n of Object.values(nodes)) {
    const x = scores[n.pk];
    if (!x) continue;
    n.score = x.score; n.uptime30 = x.uptime; n.stable = x.stable;
    n.score_parts = { good: x.good, position: x.position, good_peers: x.good_peers, g: x.g };
    n.ranked = x.ranked; n.unranked_why = x.why || undefined; n.score_need = x.need || undefined;
    n.rank_score = rankOf[n.pk] || undefined; n.score_move = moves[n.pk] ?? undefined;
    n.score_trail = trail(scoreHist, n.pk);
  }

  // 5. Network stats.
  const allPpm = []; const allBase = [];
  for (const c of channels) for (const p of [c.p1, c.p2]) if (p && !p.disabled) { allPpm.push(p.ppm); allBase.push(p.base); }
  let latest = null;
  try { latest = (await get('/statistics/latest')).json.latest; } catch { /* optional */ }
  const caps = channels.map((c) => c.capacity);
  const network = {
    nodes: Object.keys(nodes).length,
    nodes_with_channels: Object.values(nodes).filter((n) => n.channels > 0).length,
    channels: channels.length,
    capacity: caps.reduce((a, b) => a + b, 0),
    channel_size: quantiles(caps),
    fee_ppm: quantiles(allPpm),
    base_msat: quantiles(allBase),
    tor_only: Object.values(nodes).filter((n) => n.tor && !n.clearnet).length,
    clearnet_only: Object.values(nodes).filter((n) => n.clearnet && !n.tor).length,
    hybrid: Object.values(nodes).filter((n) => n.clearnet && n.tor).length,
    no_address: Object.values(nodes).filter((n) => !n.sockets.length).length,
    splices: splice_log.length,
    splices_pending: splice_pending.length,
    ranked: rankedList.length,
    score_channel_median: scoreMedian,
    backend: latest,
  };

  // 6. Policy history (diff against last run).
  const prev = readJson('policies.json', null);
  const cur = {};
  const changes = [];
  const now = Math.floor(Date.now() / 1000);
  const FIELDS = ['base', 'ppm', 'cltv', 'min', 'max', 'disabled'];
  for (const c of channels) {
    for (const [dir, from, to, p] of [['1', c.n1, c.n2, c.p1], ['2', c.n2, c.n1, c.p2]]) {
      if (!p) continue;
      const key = `${c.id}:${dir}`;
      cur[key] = { from, to, ...Object.fromEntries(FIELDS.map((f) => [f, p[f]])), updated: p.updated };
      const old = prev?.[key];
      if (prev && !old) {
        changes.push({ t: p.updated || now, seen: now, ch: c.id, short_id: c.short_id, from, to, kind: 'new', new: cur[key] });
      } else if (old) {
        const diff = FIELDS.filter((f) => old[f] !== p[f]);
        if (diff.length) changes.push({ t: p.updated || now, seen: now, ch: c.id, short_id: c.short_id, from, to, kind: 'update', fields: diff, old: Object.fromEntries(FIELDS.map((f) => [f, old[f]])), new: cur[key] });
      }
    }
  }
  if (prev) {
    for (const [key, old] of Object.entries(prev)) {
      if (!cur[key]) changes.push({ t: now, seen: now, ch: key.split(':')[0], from: old.from, to: old.to, kind: 'gone', old });
    }
  }
  if (changes.length) fs.appendFileSync(path.join(DATA_DIR, 'history.jsonl'), changes.map((c) => JSON.stringify(c)).join('\n') + '\n');
  // Keep the log bounded: past 50 MB, only the newest 200,000 changes stay (about a year at
  // today's pace; each change is ~600 bytes).
  try {
    const hp = path.join(DATA_DIR, 'history.jsonl');
    if (fs.statSync(hp).size > 50 * 1024 * 1024) {
      const keep = fs.readFileSync(hp, 'utf8').trim().split('\n').slice(-200000).join('\n') + '\n';
      fs.writeFileSync(hp + '.tmp', keep); fs.renameSync(hp + '.tmp', hp);
    }
  } catch { /* nothing to trim */ }
  writeAtomic('policies.json', cur);
  let tracking = readJson('status.json', {}).history_since || null;
  if (!tracking) tracking = now;
  let hist = [];
  try {
    hist = fs.readFileSync(path.join(DATA_DIR, 'history.jsonl'), 'utf8').trim().split('\n').filter(Boolean).slice(-HISTORY_KEEP).map((l) => JSON.parse(l)).reverse();
  } catch { /* none yet */ }
  writeAtomic('history.json', { since: tracking, generated: now, changes: hist });

  // Channels that really closed (a splice is not a close), newest first.
  const closed_log = Object.values(closedCache).filter((c) => !splice_next[c.id] && !pendingIds.has(c.id) && c.closed_at)
    .sort((a, b) => b.closed_at - a.closed_at).slice(0, 100)
    .map((c) => ({
      id: c.id, short_id: c.short_id, capacity: c.capacity, n1: c.n1, n2: c.n2, created: c.created, closed_at: c.closed_at,
      type: c.spend?.why === 'commitment' ? 'force' : c.spend ? 'mutual' : undefined,
      closer: closers[c.id]?.pk || undefined, closer_how: closers[c.id]?.pk ? closers[c.id].how : undefined,
      opener: openers[rootOf(c).id]?.pk || undefined,
    }));
  writeAtomic('graph.json', { generated: now, network, nodes: Object.values(nodes), channels, splice_next, splice_log, splice_pending, closed_log });
  writeAtomic('status.json', { running: false, started, finished: new Date().toISOString(), ok: true, history_since: tracking, nodes: network.nodes, channels: network.channels, changes: changes.length });
  log(`ok: ${network.nodes} nodes, ${network.channels} channels, ${splice_log.length} splices (${splice_pending.length} pending), ${changes.length} policy changes`);
}

fs.mkdirSync(DATA_DIR, { recursive: true });
for (;;) {
  try { await run(); } catch (e) {
    log('run failed:', e.message);
    writeAtomic('status.json', { ...readJson('status.json', {}), running: false, ok: false, error: e.message, failed: new Date().toISOString() });
  }
  await new Promise((r) => setTimeout(r, INTERVAL));
}
