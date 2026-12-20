// Nodex score: how much a node helps payments get through, 0–100.
//
//   good peers  up to 60  channels to stable nodes (30-day uptime >= 90 % and known for >= 30
//                         days). Each stable peer counts up to 1, by the capacity shared with it
//                         against the network's median channel size; G = sum of those, and the
//                         points grow with diminishing returns: 60 * (1 - e^(-G/8)).
//   position    up to 40  where the node sits on the paths payments could take (betweenness
//                         centrality, relative to the most central node, square root so the middle
//                         of the network is not flattened). Nobody sees real payments, so this
//                         scores where a node sits, not what it forwards.
//   uptime      multiplier the share of Nodex's probes the node answered over 30 days.
//
// Ranked: 30-day uptime >= 80 % (softer than a strict 90 %: Tor-only nodes miss probes that a
// clearnet node would not) and at least 3 good peers (stable peer with at least half a median
// channel). "Close to ranked": the uptime is there but 1 or 2 good peers are missing.

export const W = { peers: 60, position: 40, minUptime: 0.8, stableUptime: 0.9, stableAgeDays: 30, minGood: 3, curve: 8 };

// Share of answered probes over the last 30 days from a uptime.json entry; null when unmeasured.
export function uptime30(entry, nowMs = Date.now()) {
  if (!entry?.days) return null;
  const from = new Date(nowMs - 30 * 86400000).toISOString().slice(0, 10);
  let a = 0, b = 0;
  for (const [d, v] of Object.entries(entry.days)) if (d >= from && Array.isArray(v)) { a += v[0]; b += v[1]; }
  return b ? a / b : null;
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

// nodes: {pk: {first_seen, betweenness}}, channels: [{n1, n2, capacity}], up: uptime.json
// Returns {pk: {score, good, position, uptime, good_peers, g, ranked, need, why}}.
export function computeScores(nodes, channels, up, nowMs = Date.now()) {
  const nowS = nowMs / 1000;
  const u = {};
  for (const pk of Object.keys(nodes)) u[pk] = uptime30(up?.nodes?.[pk], nowMs);
  const stable = (pk) => u[pk] != null && u[pk] >= W.stableUptime && nodes[pk]?.first_seen && nowS - nodes[pk].first_seen >= W.stableAgeDays * 86400;
  const med = median(channels.map((c) => c.capacity)) || 1;
  const shared = {};   // pk -> peer -> capacity
  for (const c of channels) {
    if (!nodes[c.n1] || !nodes[c.n2] || c.n1 === c.n2) continue;
    ((shared[c.n1] ||= {})[c.n2] = (shared[c.n1][c.n2] || 0) + c.capacity);
    ((shared[c.n2] ||= {})[c.n1] = (shared[c.n2][c.n1] || 0) + c.capacity);
  }
  const maxBc = Math.max(1e-12, ...Object.values(nodes).map((n) => n.betweenness || 0));
  const out = {};
  for (const [pk, n] of Object.entries(nodes)) {
    let g = 0, goodPeers = 0;
    for (const [peer, capWith] of Object.entries(shared[pk] || {})) {
      if (!stable(peer)) continue;
      const w = Math.min(1, capWith / med);
      g += w;
      if (w >= 0.5) goodPeers++;
    }
    const good = W.peers * (1 - Math.exp(-g / W.curve));
    const position = W.position * Math.sqrt(Math.max(0, n.betweenness || 0) / maxBc);
    const upt = u[pk];
    const score = upt == null ? 0 : (good + position) * upt;
    let why = null;
    if (upt == null) why = 'unmeasured';
    else if (upt < W.minUptime) why = 'uptime';
    else if (goodPeers < W.minGood) why = 'peers';
    out[pk] = {
      score: Math.round(score * 10) / 10, good: Math.round(good * 10) / 10, position: Math.round(position * 10) / 10,
      uptime: upt == null ? null : Math.round(upt * 1000) / 1000, good_peers: goodPeers, g: Math.round(g * 100) / 100,
      ranked: !why, need: why === 'peers' ? W.minGood - goodPeers : 0, why, stable: !!stable(pk),
    };
  }
  return { scores: out, median: med };
}

// Daily snapshots {date: {pk: [score, rank]}} kept for 90 days; today's is overwritten each run.
// Returns the moves: pk -> places gained over ~7 days (null when there is no earlier snapshot).
export function recordDay(history, scores, nowMs = Date.now()) {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const ranked = Object.entries(scores).filter(([, s]) => s.ranked).sort((a, b) => b[1].score - a[1].score);
  const snap = {};
  ranked.forEach(([pk, s], i) => { snap[pk] = [s.score, i + 1]; });
  for (const [pk, s] of Object.entries(scores)) if (!s.ranked) snap[pk] = [s.score, null];
  history.days ||= {};
  history.days[day] = snap;
  const oldest = new Date(nowMs - 90 * 86400000).toISOString().slice(0, 10);
  for (const d of Object.keys(history.days)) if (d < oldest) delete history.days[d];
  const target = new Date(nowMs - 7 * 86400000).toISOString().slice(0, 10);
  const earlier = Object.keys(history.days).filter((d) => d < day).sort();
  const ref = earlier.filter((d) => d >= target)[0] || earlier[earlier.length - 1];
  const moves = {};
  for (const [pk, [, rank]] of Object.entries(snap)) {
    const before = ref ? history.days[ref][pk]?.[1] : undefined;
    moves[pk] = ref == null ? null : rank && before ? before - rank : rank && !before ? 'new' : null;
  }
  return { day, ref, moves };
}

// Last 30 daily scores of a node, oldest first: [[date, score], ...]
export function trail(history, pk, days = 30) {
  return Object.keys(history.days || {}).sort().slice(-days).map((d) => [d, history.days[d][pk]?.[0] ?? null]).filter(([, s]) => s != null);
}
