// Blakfire: a market for inbound channels on the Bitcoin Lightning network. Sellers publish ads,
// buyers pay a hold invoice of our node, and the payment is released to the seller when the chain
// shows the channel (or given back if it does not come in time). No commission.
// API: ln-directory's /blakfire/v1 (the public one is /api/blakfire/v1, see its docs); this page
// uses the same-origin mount with the directory's login session. Everything users write is shown
// as text, never as HTML.

const API = '/api/ln-directory/blakfire/v1';

export function initBlakfire(h) {
  const { t, esc, nf, cap, dateStr, ago, nodeLink, copyBtn, setNav, setTitle, loadGraph, go, app, sortable, L2 } = h;
  const msDate = (ms) => (ms ? dateStr(ms / 1000, true) : '–');
  const msAgo = (ms) => (ms ? ago(ms / 1000) : '–');
  const sats = (n) => `${nf(n)} sats`;
  const price = (size, ppm) => Math.max(1, Math.ceil((size * ppm) / 1e6)); // same rule as the server (exact for these sizes)
  let me = null; let cfg = null; let refresh = null;

  async function req(method, path, body) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET' && me?.csrf) headers['X-LnDir-CSRF'] = me.csrf;
    const r = await fetch(API + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
    let j = {};
    try { j = await r.json(); } catch { /* empty */ }
    if (!r.ok || j.ok === false) { const e = new Error(j.message || `HTTP ${r.status}`); e.code = j.error; e.data = j; throw e; }
    return j;
  }
  const errText = (e) => { const k = `bf.err.${e.code}`; const v = t(k); return v !== k ? v + (e.data?.reason ? ` (${e.data.reason})` : '') : e.message; };
  const msgBox = (id) => `<div id="${id}" class="l2l-msg" role="status"></div>`;
  function say(id, text, ok = false) { const el = document.getElementById(id); if (el) { el.className = `l2l-msg ${ok ? 'ok' : 'err'}`; el.textContent = text; } }
  async function loadMe(force) { me = await L2.loadMe(force); return me; }
  async function loadCfg() { if (!cfg) { try { cfg = await req('GET', '/'); } catch { cfg = { limits: {}, defaults: {}, orders_enabled: false }; } } return cfg; }
  const stateBadge = (s) => `<span class="badge bf-st st-${esc(s)}">${esc(t(`bf.st.${s}`))}</span>`;
  const scoreBadge = (n) => (n == null ? '<span class="dim">–</span>' : `<span class="l2l-sc ${n >= 70 ? 'hi' : n >= 40 ? 'mid' : 'lo'}" title="${esc(t('l2l.score'))}">${nf(n)}</span>`);
  const upText = (u) => (u == null ? '–' : `${nf(u * 100, u >= 0.995 || u === 0 ? 0 : 1)} %`);
  const dot = (on) => `<span class="bf-dot ${on === true ? 'on' : on === false ? 'off' : ''}" title="${esc(t(on === true ? 'up.online' : on === false ? 'up.offline' : 'bf.unknown'))}"></span>`;
  const banner = () => `<section class="bf-hero"><img class="bf-banner" src="/img/blakfire-1280.webp" srcset="/img/blakfire-720.webp 720w, /img/blakfire-1280.webp 1280w" sizes="(max-width: 860px) 100vw, 820px" width="1280" height="471" alt="Blakfire"><p>${t('bf.sub')}</p></section>`;
  const tabs = (on) => `<div class="tabs section">${[['market', '/blakfire'], ['mine', '/blakfire/mine']].filter(([k]) => k === 'market' || me?.logged_in).map(([k, href]) => `<a class="tab ${k === on ? 'on' : ''}" href="${href}" data-link>${t(`bf.tab.${k}`)}</a>`).join('')}</div>`;
  function stopRefresh() { if (refresh) { clearInterval(refresh); refresh = null; } }
  // Feedback after an ad change: a toast, and the ad highlighted where it is shown next.
  let notice = null; // {kind: created|updated|paused|resumed|deleted, ad}
  function toast(text) {
    let el = document.getElementById('bf-toast');
    if (!el) { el = document.createElement('div'); el.id = 'bf-toast'; el.className = 'bf-toast'; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite'); document.body.appendChild(el); }
    el.textContent = text; el.classList.add('on');
    clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('on'), 5000);
  }
  function flash(el) {
    if (!el) return;
    el.classList.add('bf-flash');
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => el.classList.remove('bf-flash'), 4000);
  }
  const payoutText = (v) => (v.startsWith('lno1') ? `BOLT12 ${v.slice(0, 12)}…${v.slice(-6)}` : v);

  // ---------- market ----------
  const SIZE_KEY = 'nodex.bf.size';
  const storeGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const storeSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

  async function pageMarket() {
    stopRefresh();
    setNav('blakfire'); setTitle('Blakfire');
    await Promise.all([loadGraph(), loadMe(true), loadCfg()]);
    const ho = new URLSearchParams(location.search).get('handoff');
    if (ho) history.replaceState(null, '', location.pathname);
    const focusAd = new URLSearchParams(location.search).get('ad');
    let size0 = Number(storeGet(SIZE_KEY)) || 1_000_000;
    app.innerHTML = `${banner()}
      ${ho ? `<p class="l2l-msg ${ho === 'ok' ? 'ok' : 'err'}">${esc(t(`l2l.handoff.${ho === 'ok' ? 'ok' : ho === 'none' ? 'none' : 'failed'}`))}</p>` : ''}
      <div class="grid cols2">
        <div class="card"><h2>${t('bf.how')}</h2><ol class="l2l-steps"><li>${t('bf.how1')}</li><li>${t('bf.how2')}</li><li>${t('bf.how3')}</li><li>${t('bf.how4')}</li></ol>
          <p class="small dim">${t('bf.api', { url: '<a href="/api/blakfire/v1" rel="noopener">/api/blakfire/v1</a>' })}</p></div>
        <div class="card" id="l2l-me"></div>
      </div>
      ${tabs('market')}
      ${cfg.orders_enabled ? '' : `<p class="note">${t('bf.closed')}</p>`}
      <form class="bf-filters" id="bf-filters" autocomplete="off">
        <label><span>${t('bf.f.size')}</span><input type="number" name="size" min="${cfg.limits?.minSize || 20000}" step="1" value="${size0}"></label>
        <label><span>${t('bf.f.uptime')}</span><input type="number" name="uptime" min="0" max="100" step="1" placeholder="0"></label>
        <label><span>${t('bf.f.score')}</span><input type="number" name="score" min="0" max="100" step="1" placeholder="0"></label>
        <label><span>${t('bf.f.q')}</span><input type="text" name="q" maxlength="66"></label>
        <label class="bf-check"><input type="checkbox" name="fits" checked> <span>${t('bf.f.fits')}</span></label>
      </form>
      <div id="bf-table" class="loading">${t('loading')}</div>${msgBox('bf-msg')}`;
    L2.renderMe(document.getElementById('l2l-me'), '/blakfire');
    let ads = [];
    try { ads = (await req('GET', '/ads')).ads; } catch (e) { document.getElementById('bf-table').textContent = errText(e); return; }
    const fa = focusAd && ads.find((a) => a.id === focusAd);
    if (fa && !(size0 >= fa.min_size && size0 <= fa.max_size)) { size0 = fa.min_size; document.querySelector('#bf-filters [name=size]').value = String(size0); }
    const el = document.getElementById('bf-table'); el.className = '';
    const form = document.getElementById('bf-filters');
    const size = () => Math.max(0, Number(form.size.value) || 0);
    const fits = (a) => size() >= a.min_size && size() <= a.max_size;
    const cols = [
      { k: 'node', label: t('col.node'), v: (a) => a.node.alias || a.seller, asc: true, h: (a) => `<span class="peer" data-adrow="${esc(a.id)}">${dot(a.node.online)}${nodeLink(a.seller, a.node.alias || undefined)}</span>${a.note ? `<div class="small dim bf-note">${esc(a.note)}</div>` : ''}` },
      { k: 'cap', label: t('col.capacity'), v: (a) => a.node.capacity, r: true, cls: 'hide-m', h: (a) => `<span class="num">${cap(a.node.capacity)}</span>` },
      { k: 'ch', label: t('col.channels'), v: (a) => a.node.channels, r: true, cls: 'hide-m', h: (a) => `<span class="num">${nf(a.node.channels)}</span>` },
      { k: 'up', label: t('bf.col.uptime'), v: (a) => a.node.uptime30, r: true, cls: 'hide-m', h: (a) => `<span class="num">${upText(a.node.uptime30)}</span>` },
      { k: 'fee', label: t('bf.col.fee'), title: t('bf.col.fee.t'), v: (a) => a.node.fee_avg_ppm, r: true, asc: true, cls: 'hide-m', h: (a) => `<span class="num">${nf(a.node.fee_avg_ppm)}</span>` },
      { k: 'score', label: t('bf.col.score'), title: t('l2l.score'), v: (a) => a.node.score, r: true, h: (a) => scoreBadge(a.node.score) },
      { k: 'range', label: t('bf.col.range'), v: (a) => a.max_size, r: true, cls: 'hide-m', h: (a) => `<span class="num small">${cap(a.min_size)} – ${cap(a.max_size)}</span>` },
      { k: 'ppm', label: t('bf.col.ppm'), title: t('bf.col.ppm.t'), v: (a) => a.price_ppm, r: true, asc: true, h: (a) => `<span class="num">${nf(a.price_ppm)}</span>` },
      { k: 'cost', label: t('bf.col.cost'), v: (a) => (fits(a) ? price(size(), a.price_ppm) : null), r: true, asc: true, h: (a) => (fits(a) ? `<b class="num bf-cost nowrap">${sats(price(size(), a.price_ppm))}</b>` : '<span class="dim">–</span>') },
      { k: 'dl', label: t('bf.col.deadline'), title: t('bf.col.deadline.t'), v: (a) => a.deadline_hours, r: true, asc: true, cls: 'hide-m', h: (a) => `<span class="num">${nf(a.deadline_hours)} h</span><div class="small dim">${esc(t('l2l.commit.short', { n: a.commit_days }))}</div>` },
      { k: 'buy', label: '', h: (a) => (fits(a) && cfg.orders_enabled && a.seller !== me?.pubkey ? `<button class="btn sm" type="button" data-buy="${esc(a.id)}">${t('bf.buy')}</button>` : '') },
    ];
    const filtered = () => {
      const minUp = Number(form.uptime.value) / 100 || 0; const minSc = Number(form.score.value) || 0;
      const q = form.q.value.trim().toLowerCase();
      return ads.filter((a) => (!form.fits.checked || fits(a)) && (!minUp || (a.node.uptime30 ?? 0) >= minUp) && (!minSc || (a.node.score ?? 0) >= minSc)
        && (!q || (a.node.alias || '').toLowerCase().includes(q) || a.seller.startsWith(q)));
    };
    const tbl = sortable(el, cols, filtered(), { key: 'cost', asc: true });
    if (!ads.length) el.insertAdjacentHTML('beforeend', `<p class="mute small">${t('bf.none')}</p>`);
    form.addEventListener('input', () => { storeSet(SIZE_KEY, String(size())); tbl.set(filtered()); });
    if (fa) { history.replaceState(null, '', '/blakfire'); flash(el.querySelector(`[data-adrow="${CSS.escape(fa.id)}"]`)?.closest('tr')); }
    form.addEventListener('submit', (e) => e.preventDefault());
    el.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-buy]');
      if (!b) return;
      const a = ads.find((x) => x.id === b.dataset.buy);
      if (!me?.logged_in) { say('bf-msg', t('bf.login.first')); document.getElementById('l2l-me')?.scrollIntoView({ behavior: 'smooth' }); return; }
      const n = size();
      if (!confirm(t('bf.buy.q', { size: sats(n), alias: a.node.alias || a.seller.slice(0, 12), price: sats(price(n, a.price_ppm)), h: a.deadline_hours, d: a.commit_days }))) return;
      b.disabled = true;
      try { const r = await req('POST', '/orders', { ad: a.id, size: n }); go(`/blakfire/order/${r.order.id}`); } catch (err) { b.disabled = false; say('bf-msg', errText(err)); }
    });
  }

  // ---------- your ads and orders ----------
  function adForm(a) {
    // The escrow node selling its own channels is paid by the settlement itself: no payout field.
    const internal = !!cfg.escrow_node && me?.pubkey === cfg.escrow_node;
    const L = cfg.limits || {}; const D = cfg.defaults || {};
    const v = (k, d = '') => esc(a?.[k] ?? d);
    const field = (key, control, wide = false) => `<label class="${wide ? 'wide' : ''}" data-field="${key}"><span>${t(`bf.f.${key}`)}</span>${control}<small class="l2l-hint">${t(`bf.f.${key}.h`)}</small></label>`;
    return `<form id="bf-adform" class="l2l-form" autocomplete="off" data-id="${esc(a?.id || '')}">
      ${field('min_size', `<input type="number" name="min_size" min="${L.minSize || 20000}" max="${L.maxSize || 5e9}" step="1" required value="${v('min_size')}" placeholder="500000">`)}
      ${field('max_size', `<input type="number" name="max_size" min="${L.minSize || 20000}" max="${L.maxSize || 5e9}" step="1" required value="${v('max_size')}" placeholder="5000000">`)}
      ${field('price_ppm', `<input type="number" name="price_ppm" min="0" max="${L.maxPricePpm || 500000}" step="1" required value="${v('price_ppm')}" placeholder="2500">`)}
      ${field('deadline_hours', `<input type="number" name="deadline_hours" min="${L.minDeadlineHours || 1}" max="${L.maxDeadlineHours || 20}" step="1" required value="${v('deadline_hours', D.deadline_hours || 12)}">`)}
      ${field('commit_days', `<input type="number" name="commit_days" min="${L.minCommitDays || 7}" max="${L.maxCommitDays || 365}" step="1" required value="${v('commit_days', D.commit_days || 30)}">`)}
      ${internal ? `<p class="wide small ok bf-internal">${t('bf.internal')}</p>` : field('payout_address', `<input type="text" name="payout_address" maxlength="2000" spellcheck="false" autocapitalize="off" value="${v('payout_address')}" placeholder="name@domain / lno1…">`, true)}
      ${field('note', `<textarea name="note" rows="2" maxlength="${L.note || 280}">${v('note')}</textarea>`, true)}
      <div class="wide l2l-row"><button class="btn" type="submit">${t(a ? 'bf.ad.save' : 'bf.ad.create')}</button>${a ? `<a class="small" href="/blakfire/mine" data-link>${t('bf.ad.cancel')}</a>` : ''}</div>
    </form>${msgBox('bf-admsg')}`;
  }
  function orderRows(list) {
    if (!list.length) return `<p class="mute small">${t('bf.orders.none')}</p>`;
    return `<div class="tablewrap"><table><thead><tr><th>${t('bf.col.order')}</th><th>${t('bf.col.role')}</th><th>${t('l2l.col.state')}</th><th>${t('bf.col.peer')}</th><th class="r">${t('bf.col.size')}</th><th class="r">${t('bf.col.price')}</th><th class="r hide-m">${t('bf.col.when')}</th></tr></thead><tbody>
      ${list.map((o) => { const other = o.role === 'buyer' ? o.seller : o.buyer; return `<tr><td><a class="mono" href="/blakfire/order/${esc(o.id)}" data-link>${esc(o.id)}</a></td><td class="small">${esc(t(`bf.role.${o.role}`))}</td><td>${stateBadge(o.state)}</td>
        <td class="small">${nodeLink(other, o.nodes?.[other]?.alias || undefined)}</td><td class="r num">${cap(o.size)}</td><td class="r num">${sats(o.price)}</td><td class="r small nowrap hide-m" title="${esc(msDate(o.created_at))}">${esc(msAgo(o.created_at))}</td></tr>`; }).join('')}</tbody></table></div>`;
  }

  async function pageMine() {
    stopRefresh();
    setNav('blakfire'); setTitle(t('bf.tab.mine'));
    await Promise.all([loadGraph(), loadMe(true), loadCfg()]);
    if (!me.logged_in) { go('/blakfire', true); return; }
    const edit = new URLSearchParams(location.search).get('edit');
    const [ads, orders] = await Promise.all([req('GET', '/me/ads'), req('GET', '/me/orders')]);
    const editing = edit ? ads.ads.find((a) => a.id === edit) : null;
    app.innerHTML = `${banner()}${tabs('mine')}
      <section class="section card"><h2>${t('bf.myads')}</h2>
        ${ads.ads.length ? `<ul class="feed">${ads.ads.map((a) => `<li class="bf-ad" data-adid="${esc(a.id)}"><span>${a.state === 'active' ? stateBadge('active') : `<span class="badge off" title="${esc(t(`bf.paused.${a.paused_by}`))}">${esc(t(`bf.paused.${a.paused_by}`))}</span>`}
          <b class="num">${cap(a.min_size)} – ${cap(a.max_size)}</b> · ${nf(a.price_ppm)} <span class="small dim">sats/M</span> · ${nf(a.deadline_hours)} h · ${esc(t('l2l.commit.short', { n: a.commit_days }))}
          ${a.payout_internal ? `<span class="small ok">· ${t('bf.internal.short')}</span>` : a.payout_address ? `<span class="small dim bf-outpoint" title="${esc(a.payout_address)}">· ${esc(payoutText(a.payout_address))}</span>` : `<span class="small err">· ${t('bf.nopayout')}</span>`}
          <span class="small dim">· ${t('bf.stats', { c: a.stats.completed, w: a.stats.waiting_channel, f: a.stats.failed })}</span></span>
          <span class="l2l-row">${a.state === 'active' ? `<button class="btn ghost sm" type="button" data-ad="${esc(a.id)}" data-do="pause">${t('bf.pause')}</button>` : `<button class="btn ghost sm" type="button" data-ad="${esc(a.id)}" data-do="resume">${t('bf.resume')}</button>`}
          <a class="btn ghost sm" href="/blakfire/mine?edit=${esc(a.id)}" data-link>${t('bf.edit')}</a>
          <button class="btn ghost sm" type="button" data-ad="${esc(a.id)}" data-do="delete">${t('bf.delete')}</button></span></li>`).join('')}</ul>` : `<p class="mute small">${t('bf.myads.none')}</p>`}
        ${notice && notice.kind !== 'deleted' && notice.kind !== 'paused' ? `<p class="l2l-msg ok" id="bf-done">${esc(t(`bf.done.${notice.kind}`))} · <a href="/blakfire?ad=${esc(notice.ad)}" data-link>${t('bf.done.see')}</a></p>` : notice ? `<p class="l2l-msg ok" id="bf-done">${esc(t(`bf.done.${notice.kind}`))}</p>` : ''}
        ${msgBox('bf-adsmsg')}</section>
      <section class="section card"><h2>${t(editing ? 'bf.ad.edit' : 'bf.ad.new')}</h2><p class="small mute">${t('bf.ad.s')}</p>${adForm(editing)}</section>
      <section class="section card"><h2>${t('bf.myorders')}</h2>${orderRows(orders.orders)}</section>`;
    if (notice) {
      const n = notice; notice = null;
      toast(t(`bf.done.${n.kind}`));
      flash(app.querySelector(`[data-adid="${CSS.escape(n.ad)}"]`) || document.getElementById('bf-done'));
    }
    app.querySelector('.feed')?.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-do]');
      if (!b) return;
      if (b.dataset.do === 'delete' && !confirm(t('bf.delete.q'))) return;
      const row = b.closest('li');
      row.querySelectorAll('button').forEach((x) => { x.disabled = true; });
      const label = b.textContent; b.textContent = '…';
      try {
        if (b.dataset.do === 'delete') await req('DELETE', `/ads/${b.dataset.ad}`);
        else await req('POST', `/ads/${b.dataset.ad}/${b.dataset.do}`, {});
        notice = { kind: { delete: 'deleted', pause: 'paused', resume: 'resumed' }[b.dataset.do], ad: b.dataset.ad };
        pageMine();
      } catch (err) { row.querySelectorAll('button').forEach((x) => { x.disabled = false; }); b.textContent = label; say('bf-adsmsg', errText(err)); }
    });
    const form = document.getElementById('bf-adform');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      form.querySelectorAll('.bad').forEach((x) => x.classList.remove('bad'));
      const f = new FormData(form); const ad = {};
      for (const [k, v] of f.entries()) { const s = String(v).trim(); if (s === '') continue; ad[k] = ['note', 'payout_address'].includes(k) ? s : Number(s); }
      const sb = form.querySelector('button[type=submit]');
      const label = sb.textContent;
      sb.disabled = true; sb.textContent = t(form.dataset.id ? 'bf.ad.saving' : 'bf.ad.publishing');
      try {
        const r = form.dataset.id ? await req('PUT', `/ads/${form.dataset.id}`, { ad }) : await req('POST', '/ads', { ad });
        notice = { kind: form.dataset.id ? 'updated' : 'created', ad: r.ad.id };
        if (location.search) go('/blakfire/mine', true); else pageMine();
      } catch (err) {
        sb.disabled = false; sb.textContent = label;
        const lab = err.data?.field && form.querySelector(`[data-field="${CSS.escape(err.data.field)}"]`);
        if (lab) { lab.classList.add('bad'); lab.querySelector('input,textarea')?.focus(); }
        say('bf-admsg', errText(err));
      }
    });
  }

  // ---------- one order ----------
  const ACTIVE = ['awaiting_payment', 'paid', 'channel_seen', 'settled', 'awaiting_invoice', 'paying'];
  async function pageOrder(id) {
    stopRefresh();
    setNav('blakfire');
    const [, , r] = await Promise.all([loadGraph(), loadMe(true), req('GET', `/orders/${encodeURIComponent(id)}`), loadCfg()]);
    const o = r.order; const role = o.role;
    setTitle(`Blakfire ${o.id}`);
    const nodes = o.nodes || {};
    const who = (pk) => `${nodeLink(pk, nodes[pk]?.alias || undefined)} ${scoreBadge(nodes[pk]?.score)}`;
    const deadline = o.state === 'awaiting_payment' ? [t('bf.payby'), o.pay_by] : o.state === 'paid' ? [t('bf.openby'), o.open_deadline] : [t('bf.created'), o.created_at];
    const c = o.channel;
    app.innerHTML = `<p class="small"><a href="/blakfire" data-link>← Blakfire</a>${me?.logged_in ? ` · <a href="/blakfire/mine" data-link>${t('bf.tab.mine')}</a>` : ''}</p>
      <h1>${t('bf.order')} <span class="mono">${esc(o.id)}</span> ${stateBadge(o.state)}</h1>
      <div class="grid stats">
        <div class="stat"><div class="k">${t('bf.col.size')}</div><div class="v">${cap(o.size)}</div><div class="s">${who(o.seller)} → ${who(o.buyer)}</div></div>
        <div class="stat"><div class="k">${t('bf.col.price')}</div><div class="v">${sats(o.price)}</div><div class="s">${nf(o.price_ppm)} sats/M · ${t('bf.feecap', { v: sats(o.fee_cap) })}</div></div>
        <div class="stat"><div class="k">${esc(deadline[0])}</div><div class="v small">${esc(msDate(deadline[1]))}</div><div class="s">${esc(msAgo(deadline[1]))}${o.state === 'paid' ? ` · ${esc(t('bf.grace', { when: msDate(o.grace_until) }))}` : ''}</div></div>
        <div class="stat"><div class="k">${t('l2l.commit')}</div><div class="v">${nf(o.commit_days)} <small class="dim">${t('l2l.days')}</small></div><div class="s">${t('l2l.commit.s')}</div></div>
      </div>
      <div class="grid cols2 section">
        <div class="card"><h2>${t(role ? `bf.you.${role}` : 'bf.status')}</h2><div id="bf-box"></div>${msgBox('bf-omsg')}</div>
        <div class="card"><h2>${t('bf.channel')}</h2>${c ? `<p>${c.id ? `<a class="mono" href="/channel/${esc(c.id)}" data-link>${esc(c.short_id || c.id)}</a>` : `<span class="mono small bf-outpoint">${esc(c.outpoint || '')}</span>`} · ${cap(c.capacity)} <span class="small dim">· ${esc(t(`bf.proof.${c.proof}`))}</span>
          ${c.closed_at ? ` <span class="ktag ${c.penalty ? 'k-off' : 'k-chg'}">${esc(t(c.early ? 'l2l.closed.early' : 'l2l.closed'))}${c.close_type === 'force' ? ` · ${esc(t('l2l.closed.force'))}` : c.close_type === 'mutual' ? ` · ${esc(t('l2l.closed.coop'))}` : ''}</span>` : ''}
          ${c.penalty ? ` <span class="ktag ${c.penalty === 'confirmed' ? 'k-off' : 'k-down'}">${esc(t(`l2l.pen.${c.penalty}`))}</span>` : ''}</p>` : `<p class="mute small">${t(o.channel_status === 'missed' ? 'bf.ch.missed' : 'bf.ch.none')}</p>`}
          ${o.channel_status === 'late' ? `<p class="small">${t('bf.ch.late')}</p>` : ''}
          ${o.payout?.internal ? `<p class="small">${t('bf.paid.internal', { a: sats(o.payout.amount) })}</p>` : o.payout ? `<p class="small">${t('bf.paidout', { a: sats(o.payout.amount), f: sats(o.payout.fee) })}${o.payout.unused ? ` <span class="dim">${t('bf.unused', { v: sats(o.payout.unused) })}</span>` : ''}</p>` : ''}
          ${o.refunded ? `<p class="small ok">${t('bf.refunded')}</p>` : ''}
          <p class="small dim">${t('bf.ch.rules')}</p></div>
      </div>
      <section class="section card"><h2>${t('l2l.events')}</h2><ul class="feed">${[...o.events].reverse().map((e) => `<li><time title="${esc(msDate(e.t))}">${esc(msAgo(e.t))}</time><span>${esc(t(`bf.ev.${e.kind}`))}${e.amount != null ? ` · ${sats(e.amount)} (${esc(t('bf.fee'))} ${sats(e.fee)})` : ''}${e.proof ? ` · ${esc(t(`bf.proof.${e.proof}`))}` : ''}</span></li>`).join('')}</ul></section>`;
    const box = document.getElementById('bf-box');
    box.innerHTML = orderBox(o);
    box.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-do]');
      if (!b) return;
      const q = { cancel: 'bf.cancel.q', decline: 'bf.decline.q', confirm: 'bf.confirm.q', apply: 'l2l.pen.apply.q', forgive: 'l2l.pen.forgive.q' }[b.dataset.do];
      if (q && !confirm(t(q))) return;
      b.disabled = true;
      try {
        const d = b.dataset.do;
        if (d === 'funding') await req('POST', `/orders/${o.id}/funding`, { outpoint: box.querySelector('[name=outpoint]').value.trim() });
        else if (d === 'invoice') await req('POST', `/orders/${o.id}/payout-invoice`, { bolt11: box.querySelector('[name=bolt11]').value.trim() });
        else if (d === 'apply' || d === 'forgive') await req('POST', `/orders/${o.id}/penalty`, { accept: d === 'apply' });
        else await req('POST', `/orders/${o.id}/${d}`, {});
        pageOrder(o.id);
      } catch (err) { b.disabled = false; say('bf-omsg', errText(err)); }
    });
    if (ACTIVE.includes(o.state)) {
      const at = location.pathname;
      refresh = setInterval(async () => {
        if (location.pathname !== at) { stopRefresh(); return; }
        if (document.activeElement && box.contains(document.activeElement) && /INPUT|TEXTAREA/.test(document.activeElement.tagName)) return;
        try { const x = (await req('GET', `/orders/${o.id}`)).order; if (x.state !== o.state || JSON.stringify(x.funding) !== JSON.stringify(o.funding)) pageOrder(o.id); } catch { /* keep */ }
      }, 10000);
    }
  }

  function orderBox(o) {
    const btn = (d, label, cls = 'btn sm') => `<button class="${cls}" type="button" data-do="${d}">${esc(label)}</button>`;
    const fundingInfo = (f) => (f ? `<p class="small">${t('bf.funding.given')} <span class="mono small bf-outpoint">${esc(f.outpoint)}</span> ${f.check ? (f.check.ok ? `<span class="ktag k-down">${t('bf.funding.ok')}</span>` : `<span class="ktag k-chg">${esc(t(`bf.why.${f.check.reason}`))}</span>`) : `<span class="dim">${t('bf.funding.checking')}</span>`}</p>` : '');
    if (!o.role) return `<p class="small">${esc(t(`bf.st.${o.state}.s`))}</p>`;
    if (o.role === 'buyer') {
      if (o.state === 'awaiting_payment') {
        return `<p><b>${t('bf.pay', { v: sats(o.price) })}</b></p><div class="l2l-code"><code>${esc(o.invoice)}</code>${copyBtn(o.invoice)}</div>
          <p class="small mute">${t('bf.pay.s', { when: msDate(o.pay_by) })}</p>${btn('cancel', t('bf.cancel'), 'btn ghost sm')}`;
      }
      if (o.state === 'paid') {
        return `<p>${t('bf.wait', { a: nodeLink(o.seller, o.nodes[o.seller]?.alias || undefined), size: esc(cap(o.size)), when: esc(msDate(o.open_deadline)) })}</p>${fundingInfo(o.funding)}
          ${o.can_confirm ? `<p class="small">${t('bf.confirm.s')}</p>${btn('confirm', t('bf.confirm'))}` : `<p class="small mute">${t('bf.wait.s')}</p>`}`;
      }
      if (o.penalty) return `<div class="note l2l-pen"><p class="small">${t('bf.pen.ask', { when: esc(msDate(o.penalty.until)) })}</p><div class="l2l-row">${btn('apply', t('l2l.pen.apply'))}${btn('forgive', t('l2l.pen.forgive'), 'btn ghost sm')}</div></div>`;
      return `<p class="small">${esc(t(`bf.st.${o.state}.s`))}</p>`;
    }
    // seller
    if (o.state === 'awaiting_payment') return `<p class="small">${t('bf.st.awaiting_payment.s')}</p>`;
    if (o.state === 'paid') {
      const c1 = `lncli connect ${o.open_to}`;
      const c2 = `lncli openchannel --node_key ${o.buyer} --local_amt ${o.size}`;
      return `<div class="l2l-turn"><p><b>${t('bf.turn', { size: esc(cap(o.size)), a: nodeLink(o.buyer, o.nodes[o.buyer]?.alias || undefined) })}</b></p>
        <div class="l2l-code"><code>${esc(o.open_to)}</code>${copyBtn(o.open_to, t('node.copyuri'))}</div>
        <div class="l2l-code"><code>${esc(c1)}</code>${copyBtn(c1)}</div><div class="l2l-code"><code>${esc(c2)}</code>${copyBtn(c2)}</div>
        <p class="small mute">${t('bf.turn.s', { when: esc(msDate(o.open_deadline)), price: esc(sats(o.price)), cap: esc(sats(o.fee_cap)) })}</p></div>
        ${fundingInfo(o.funding)}
        <label class="bf-inline"><span class="small">${t('bf.funding')}</span><input type="text" name="outpoint" class="mono" maxlength="75" spellcheck="false" placeholder="txid:0"></label>${btn('funding', t('bf.funding.go'), 'btn ghost sm')}
        <p class="small mute">${t('bf.funding.s')}</p>
        <p class="small">${btn('decline', t('bf.decline'), 'btn ghost sm')}</p>
        <p class="small mute">${t('bf.decline.rule')}</p>`;
    }
    if (['awaiting_invoice', 'payout_failed'].includes(o.state) || (o.state === 'paying' && o.payout_attempts?.some((a) => a.status === 'failed'))) {
      const rg = o.payout_invoice_range;
      return `<p>${t(o.state === 'awaiting_invoice' ? 'bf.inv.need' : 'bf.inv.retry')}</p><p class="small">${t('bf.inv.range', { min: sats(rg.min), max: sats(rg.max) })}</p>
        <textarea name="bolt11" rows="3" spellcheck="false" autocomplete="off" maxlength="2000" class="mono"></textarea>${btn('invoice', t('bf.inv.go'))}
        ${o.payout_attempts?.length ? `<p class="small dim">${o.payout_attempts.map((a) => `${esc(t(`bf.at.${a.status}`))} ${sats(a.amount)}${a.reason ? ` (${esc(a.reason)})` : ''}`).join(' · ')}</p>` : ''}`;
    }
    return `<p class="small">${esc(t(`bf.st.${o.state}.s`))}</p>`;
  }

  return { pageMarket, pageMine, pageOrder };
}
