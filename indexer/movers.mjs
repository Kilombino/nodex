// Who moved: which node paid for a channel opening, and which node forced a close.
//
// Openings. The funding transaction is paid from the opener's wallet. Walking its inputs back
// (first input of each transaction, a few hops) usually reaches an earlier channel funding or
// close that has exactly one of the two nodes: that node's wallet paid. The same walk already
// names the funder of a splice-in.
//
// Force closes. The node that broadcasts its commitment gets its own balance in the to_local
// output, locked for to_self_delay blocks (BOLT 3):
//   OP_IF <revocationpubkey> OP_ELSE <to_self_delay> OP_CSV OP_DROP <local_delayedpubkey> OP_ENDIF OP_CHECKSIG
// while the other node's balance goes to to_remote: P2WPKH in old channels, or with anchors
//   <remotepubkey> OP_CHECKSIGVERIFY 1 OP_CSV
// None of those keys are node keys, so the outputs say nothing until they are spent. Once one is,
// its witness shows which kind it was, and following the swept coins forward a few hops usually
// reaches a channel funding that has exactly one of the two nodes. A to_local sweep then names
// the node that forced the close; a to_remote sweep names the other one. A to_local spent by the
// revocation branch is a penalty: the sweeper was cheated, so the other node broadcast.
// When nothing can be told (outputs still locked, coins that never reach a known channel), no
// name is given.

// Kind of a commitment output, from the witness that spends it.
// Returns 'to_local' | 'penalty' | 'to_remote' | null (HTLC, anchor or unknown).
export function spentOutputKind(witness, outputType) {
  if (!Array.isArray(witness) || !witness.length) return null;
  if (outputType === 'v0_p2wpkh' && witness.length === 2) return 'to_remote';
  const script = String(witness[witness.length - 1] || '').toLowerCase();
  // to_local: 63 21<33> 67 <push delay> b2 75 21<33> 68 ac
  if (/^6321[0-9a-f]{66}67(0[1-3][0-9a-f]{2,6}|5[1-9a-f]|60)b27521[0-9a-f]{66}68ac$/.test(script)) {
    // witness: <sig> <selector> <script>; selector 01 = revocation branch, empty = delayed branch
    const sel = witness.length >= 3 ? String(witness[witness.length - 2] || '') : '';
    return sel === '01' ? 'penalty' : 'to_local';
  }
  // anchor-style to_remote: 21<33> ad 51 b2
  if (/^21[0-9a-f]{66}ad51b2$/.test(script)) return 'to_remote';
  return null;
}

// Walk coins forward from tx `start` (its outputs, then the first output of each next spend)
// until a transaction is the funding or close of a channel with exactly one of `pair`.
// txNodes: Map txid -> [[n1, n2], ...]; outspends(txid) -> [{spent, txid}] ; returns pk | null.
export async function traceForward(start, pair, txNodes, outspends, hops = 6) {
  let frontier = [start];
  for (let hop = 0; hop < hops && frontier.length; hop++) {
    const next = [];
    for (const t of frontier) {
      let os;
      try { os = await outspends(t); } catch { continue; }
      for (const o of (os || []).slice(0, 4)) {
        if (!o?.spent || !o.txid) continue;
        const hits = (txNodes.get(o.txid) || []).map(([a, b]) => [a, b].filter((pk) => pair.includes(pk)));
        const one = hits.find((h) => h.length === 1);
        if (one) return one[0];
        if (hits.some((h) => h.length === 2)) return null;   // back into a channel between the same two
        if (!hits.length) next.push(o.txid);
      }
    }
    frontier = [...new Set(next)].slice(0, 4);
  }
  return null;
}

// Who forced a close. commit = the commitment transaction (mempool API shape).
// getTx(txid), outspends(txid). Returns { pk, how } or { pk: null, how }.
export async function forceCloser(commit, pair, txNodes, getTx, outspends) {
  const os = await outspends(commit.txid);
  let anySpent = false;
  for (let i = 0; i < (commit.vout || []).length; i++) {
    const o = os?.[i];
    const out = commit.vout[i];
    if (!o?.spent || !o.txid || out.value <= 330) continue;   // unspent, or an anchor
    anySpent = true;
    const sweep = await getTx(o.txid);
    const vin = sweep?.vin?.[o.vin ?? sweep.vin.findIndex((v) => v.txid === commit.txid && v.vout === i)];
    const kind = spentOutputKind(vin?.witness, out.scriptpubkey_type);
    if (!kind) continue;
    const owner = await traceForward(o.txid, pair, txNodes, outspends);
    if (!owner) continue;
    const other = pair.find((pk) => pk !== owner);
    if (kind === 'to_local') return { pk: owner, how: 'to_local' };
    return { pk: other, how: kind };   // to_remote or penalty: the sweeper did not broadcast
  }
  return { pk: null, how: anySpent ? 'untraced' : 'locked' };
}

// Who paid for a channel opening (or the extra coins of a splice-in). Each input is walked back
// (first input of each earlier transaction, up to `hops`) until it reaches the funding or close
// of a known channel:
//   - a funding: the coin is the change of that channel's opener. If that opener is known
//     (openerOf), the coin was theirs; if not, it counts for the pair member in that channel
//     when exactly one of the two is in it.
//   - a close with exactly one of the two: that node's share of the close.
// Every input that answers must agree; any disagreement, or nothing found, gives null.
// skip: txids that are not wallet coins (the old funding of a splice).
export async function traceBack(fundingTx, pair, txNodes, getTx, { hops = 6, skip = [], openerOf = () => null } = {}) {
  const votes = new Set();
  for (const vin of (fundingTx?.vin || []).slice(0, 12)) {
    if (vin.is_coinbase || skip.includes(vin.txid)) continue;
    let t = vin.txid;
    for (let hop = 0; hop < hops && t; hop++) {
      const known = openerOf(t);
      if (known) { if (pair.includes(known)) votes.add(known); else votes.add('?'); break; }
      const hits = (txNodes.get(t) || []).map(([a, b]) => [a, b].filter((pk) => pair.includes(pk)));
      if (hits.length) {
        const one = hits.find((h) => h.length === 1);
        votes.add(one && !hits.some((h) => h.length === 2) ? one[0] : '?');
        break;
      }
      const pt = await getTx(t);
      t = pt?.vin?.[0] && !pt.vin[0].is_coinbase ? pt.vin[0].txid : null;
    }
  }
  votes.delete('?');
  return votes.size === 1 ? [...votes][0] : null;
}
