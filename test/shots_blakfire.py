# Playwright checks + screenshots of the Blakfire tab, against a STAGING site whose ln-directory runs
# Blakfire on the fake Lightning node (BLAKFIRE_LND=fake) with its simulation listener.
# Usage: shots_blakfire.py <base> <out_dir> [sim_url]   (sim_url default http://127.0.0.1:3224)
# It seeds simulated sellers and ads (fake node keys, "sim-…" aliases), logs the browser in as a
# simulated buyer (session cookie from the simulation listener), buys a channel through the page,
# lets the simulation pay and open it, and looks at every step. Never touches a real node.
import json, sys, urllib.request
from playwright.sync_api import sync_playwright

BASE = sys.argv[1].rstrip('/')
OUT = sys.argv[2]
SIM = (sys.argv[3] if len(sys.argv) > 3 else 'http://127.0.0.1:3224').rstrip('/')
HOST = BASE.split('://')[1].split(':')[0]
errors, fails = [], []


def check(cond, msg):
    print(('OK   ' if cond else 'FAIL ') + msg)
    if not cond:
        fails.append(msg)


def sim(path, body=None):
    r = urllib.request.urlopen(urllib.request.Request(f'{SIM}/sim/{path}', data=json.dumps(body or {}).encode(), headers={'Content-Type': 'application/json'}, method='POST'))
    return json.load(r)


def api(method, path, body=None, token=None):
    h = {'Content-Type': 'application/json'}
    if token:
        h['Authorization'] = 'Bearer ' + token
    req = urllib.request.Request(f'{BASE}/api/blakfire/v1{path}', data=json.dumps(body).encode() if body is not None else None, headers=h, method=method)
    try:
        return json.load(urllib.request.urlopen(req))
    except urllib.error.HTTPError as e:
        return json.load(e)


sim('clock', {'offset_ms': 0})
SELLERS = [('02' + '5e' * 32, 'sim-Ember', {'min_size': 500_000, 'max_size': 10_000_000, 'price_ppm': 1800, 'deadline_hours': 6, 'commit_days': 60, 'payout_address': 'ember@sim.invalid', 'note': 'Clearnet + Tor. Opens within the hour.'}),
           ('03' + '6f' * 32, 'sim-Magma', {'min_size': 1_000_000, 'max_size': 50_000_000, 'price_ppm': 2500, 'deadline_hours': 12, 'commit_days': 90}),
           ('02' + '7a' * 32, 'sim-Cinder', {'min_size': 100_000, 'max_size': 2_000_000, 'price_ppm': 900, 'deadline_hours': 20, 'commit_days': 30, 'payout_address': 'cinder@sim.invalid'})]
tokens = {}
for pk, alias, ad in SELLERS:
    tokens[pk] = sim('login', {'pubkey': pk, 'alias': alias})['token']
    mine = api('GET', '/me/ads', token=tokens[pk])['ads']
    if not mine:
        r = api('POST', '/ads', {'ad': ad}, tokens[pk])
        check(r.get('ok'), f'seed ad {alias}: {r.get("message", "")}')
    elif mine[0]['state'] != 'active':
        api('POST', f'/ads/{mine[0]["id"]}/resume', {}, tokens[pk])
EMBER = SELLERS[0][0]
BUYER = '03' + 'b7' * 32
buyer = sim('login', {'pubkey': BUYER, 'alias': 'sim-Buyer'})

with sync_playwright() as p:
    b = p.chromium.launch()
    for mode, vp in [('desktop', {'width': 1366, 'height': 900}), ('mobile', {'width': 390, 'height': 844})]:
        ctx = b.new_context(viewport=vp, device_scale_factor=1, is_mobile=(mode == 'mobile'))
        ctx.add_init_script("if (!localStorage.getItem('nodex.lang')) localStorage.setItem('nodex.lang', 'es')")
        pg = ctx.new_page()
        pg.on('console', lambda m: m.type == 'error' and 'status of 4' not in m.text and errors.append(m.text))
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.on('request', lambda r: (not r.url.startswith(BASE)) and errors.append('EXTERNAL REQUEST ' + r.url))
        pg.on('dialog', lambda d: d.accept())
        noscroll = lambda name: check(pg.evaluate('document.documentElement.scrollWidth') <= vp['width'] + 1, f'{mode} {name}: no horizontal scroll')

        # --- market, logged out (ES) ---
        pg.goto(BASE + '/blakfire'); pg.wait_for_selector('#bf-table table'); pg.wait_for_timeout(800)
        txt = pg.inner_text('main')
        check(pg.locator('nav a.on[data-nav=blakfire]').count() == 1, f'{mode} nav item on')
        img = pg.locator('img.bf-banner')
        check(img.get_attribute('alt') == 'Blakfire' and pg.evaluate("document.querySelector('img.bf-banner').naturalWidth") > 0, f'{mode} banner loaded with alt text')
        check(pg.evaluate("document.querySelector('img.bf-banner').getBoundingClientRect().width") <= vp['width'], f'{mode} banner fits the width')
        check('cómo funciona' in txt.lower() and 'factura retenida' in txt and 'Sin comisión' in txt, f'{mode} explanation (ES)')
        check('XBT' not in txt and 'BTCB2' not in txt and 'fork' not in txt.lower(), f'{mode} wording: BTC, no XBT')
        rows = pg.locator('#bf-table tbody tr').count()
        check(rows >= 3, f'{mode} ads table rows={rows}')
        check(all(a in txt for a in ('sim-Ember', 'sim-Magma', 'sim-Cinder')), f'{mode} seeded sellers listed')
        noscroll('/blakfire'); pg.screenshot(path=f'{OUT}/{mode}-blakfire-es.png', full_page=True)
        # Cost for the typed size: 1,000,000 sats at 1,800 sats/M = 1,800 sats.
        pg.fill('#bf-filters [name=size]', '1000000'); pg.wait_for_timeout(300)
        row = pg.locator('#bf-table tbody tr', has_text='sim-Ember').first.inner_text()
        check('1800 sats' in row, f'{mode} cost computed for the size ({row.split(chr(10))[-2:]})')
        pg.fill('#bf-filters [name=size]', '20000000'); pg.wait_for_timeout(300)
        t2 = pg.inner_text('#bf-table')
        check('sim-Magma' in t2 and 'sim-Cinder' not in t2, f'{mode} size filter keeps only ads selling that size')
        pg.fill('#bf-filters [name=size]', '1000000'); pg.wait_for_timeout(300)
        if mode == 'desktop':
            pg.click('#bf-table th[data-k=ppm]'); pg.wait_for_timeout(200)
            first = pg.locator('#bf-table tbody tr').first.inner_text()
            check('sim-Cinder' in first, f'{mode} sort by price: cheapest first')
        pg.locator('#bf-table [data-buy]').first.click(); pg.wait_for_timeout(400)
        check('Entra con tu nodo para comprar' in pg.inner_text('#bf-msg'), f'{mode} buying needs a login')

        # --- log in as the simulated buyer ---
        ctx.add_cookies([{'name': 'lndir_session', 'value': buyer['token'], 'domain': HOST, 'path': '/api/ln-directory', 'httpOnly': True, 'sameSite': 'Strict'}])
        pg.goto(BASE + '/blakfire'); pg.wait_for_selector('#l2l-logout'); pg.wait_for_selector('#bf-table table'); pg.wait_for_timeout(500)
        check(BUYER[:20] in pg.inner_text('#l2l-me'), f'{mode} logged in as the simulated buyer')
        check(pg.locator('a.tab[href="/blakfire/mine"]').count() == 1, f'{mode} "your ads and orders" tab')
        pg.locator('#bf-table tbody tr', has_text='sim-Ember').locator('[data-buy]').click()
        pg.wait_for_url('**/blakfire/order/*'); pg.wait_for_selector('#bf-box'); pg.wait_for_timeout(500)
        oid = pg.url.rstrip('/').split('/')[-1]
        txt = pg.inner_text('main')
        check('esperando pago' in txt.lower() and 'Paga esta factura de 1800 sats' in txt, f'{mode} order page: invoice to pay')
        check(pg.locator('#bf-box .l2l-code code').inner_text().startswith('lnfake1'), f'{mode} hold invoice shown (fake node)')
        noscroll('order'); pg.screenshot(path=f'{OUT}/{mode}-blakfire-order-pay-es.png', full_page=True)

        # --- the simulation pays; the seller opens an unannounced channel and gives the outpoint ---
        sim('pay', {'order': oid})
        pg.goto(BASE + f'/blakfire/order/{oid}'); pg.wait_for_selector('#bf-box'); pg.wait_for_timeout(500)
        check('esperando canal' in pg.inner_text('main').lower() and 'Pago retenido' in pg.inner_text('#bf-box'), f'{mode} paid: waiting for the channel')
        ch = sim('channel', {'order': oid, 'announce': False})
        api('POST', f'/orders/{oid}/funding', {'outpoint': ch['outpoint']}, tokens[EMBER])
        pg.goto(BASE + f'/blakfire/order/{oid}'); pg.wait_for_selector('[data-do=confirm]'); pg.wait_for_timeout(300)
        check('comprobada' in pg.inner_text('#bf-box').lower(), f'{mode} funding output checked')
        pg.screenshot(path=f'{OUT}/{mode}-blakfire-order-confirm-es.png', full_page=True)
        pg.click('[data-do=confirm]'); pg.wait_for_timeout(1500)
        sim('verify')
        pg.goto(BASE + f'/blakfire/order/{oid}'); pg.wait_for_selector('#bf-box'); pg.wait_for_timeout(500)
        txt = pg.inner_text('main')
        check('completado' in txt.lower() and 'Pagado al vendedor' in txt and 'confirmado por el comprador' in txt, f'{mode} order complete, seller paid')
        noscroll('order done'); pg.screenshot(path=f'{OUT}/{mode}-blakfire-order-done-es.png', full_page=True)

        # --- EN, and the seller's side ---
        pg.click('#lang'); pg.wait_for_timeout(800)
        check('Order fulfilled' in pg.inner_text('main') or 'complete' in pg.inner_text('main'), f'{mode} order page EN')
        o2 = api('POST', '/orders', {'ad': api('GET', '/me/ads', token=tokens[EMBER])['ads'][0]['id'], 'size': 600_000}, buyer['token'])['order']['id']
        sim('pay', {'order': o2})
        sctx = b.new_context(viewport=vp, is_mobile=(mode == 'mobile'))
        sctx.add_init_script("localStorage.setItem('nodex.lang', 'en')")
        sctx.add_cookies([{'name': 'lndir_session', 'value': sim('login', {'pubkey': EMBER})['token'], 'domain': HOST, 'path': '/api/ln-directory', 'httpOnly': True, 'sameSite': 'Strict'}])
        sp = sctx.new_page()
        sp.on('pageerror', lambda e: errors.append(str(e)))
        sp.on('dialog', lambda d: d.accept())
        sp.goto(BASE + f'/blakfire/order/{o2}'); sp.wait_for_selector('#bf-box .l2l-turn'); sp.wait_for_timeout(400)
        stxt = sp.inner_text('#bf-box')
        check('Your turn: open a' in stxt and f'lncli openchannel --node_key {BUYER} --local_amt 600000' in stxt, f'{mode} seller: open command')
        check(sp.locator('[data-do=decline]').count() == 1 and 'decline it: the buyer gets the payment back at once and you lose 5 points; letting it expire costs 25' in stxt, f'{mode} seller: decline button and the rule in one sentence')
        sp.screenshot(path=f'{OUT}/{mode}-blakfire-seller-turn-en.png', full_page=True)
        sp.goto(BASE + '/blakfire/mine'); sp.wait_for_selector('#bf-adform'); sp.wait_for_timeout(400)
        mtxt = sp.inner_text('main')
        check('covers the hours you are away or asleep' in mtxt and 'decline it (−5) rather than letting it expire (−25)' in mtxt, f'{mode} seller: deadline and decline advice')
        check('your ads' in mtxt.lower() and 'ember@sim.invalid' in mtxt and 'waiting for a channel' in mtxt, f'{mode} seller: your ads')
        check(sp.evaluate('document.documentElement.scrollWidth') <= vp['width'] + 1, f'{mode} /blakfire/mine: no horizontal scroll')
        sp.screenshot(path=f'{OUT}/{mode}-blakfire-mine-en.png', full_page=True)
        # Ad form: a bad deadline is refused next to its field.
        sp.fill('#bf-adform [name=deadline_hours]', '30')
        sp.evaluate("document.querySelector('#bf-adform [name=deadline_hours]').removeAttribute('max')")
        sp.fill('#bf-adform [name=min_size]', '100000'); sp.fill('#bf-adform [name=max_size]', '200000'); sp.fill('#bf-adform [name=price_ppm]', '1000')
        sp.click('#bf-adform button[type=submit]'); sp.wait_for_timeout(600)
        check(sp.locator('#bf-adform [data-field=deadline_hours].bad').count() == 1, f'{mode} ad form: bad field marked')
        api('POST', f'/orders/{o2}/decline', {}, tokens[EMBER])

        # --- ad form feedback: publish, see it in the market, pause/resume, edit with a BOLT12 offer, delete ---
        FORGE = '03' + '4f' * 32
        ftok = sim('login', {'pubkey': FORGE, 'alias': 'sim-Forge'})['token']
        for ad in api('GET', '/me/ads', token=ftok)['ads']:
            api('DELETE', f'/ads/{ad["id"]}', token=ftok)
        sctx.add_cookies([{'name': 'lndir_session', 'value': ftok, 'domain': HOST, 'path': '/api/ln-directory', 'httpOnly': True, 'sameSite': 'Strict'}])
        sp.goto(BASE + '/blakfire/mine'); sp.wait_for_selector('#bf-adform'); sp.wait_for_timeout(300)
        sp.fill('#bf-adform [name=min_size]', '300000'); sp.fill('#bf-adform [name=max_size]', '3000000'); sp.fill('#bf-adform [name=price_ppm]', '1500')
        sp.fill('#bf-adform [name=deadline_hours]', '8'); sp.fill('#bf-adform [name=payout_address]', 'forge@sim.invalid')
        # Slow the request down a little to see the button while it is busy.
        sp.evaluate("(() => { const f = window.fetch; window.fetch = (u, o) => (o && o.method === 'POST' && String(u).endsWith('/ads') ? new Promise((r) => setTimeout(r, 1200)).then(() => f(u, o)) : f(u, o)); })()")
        sp.click('#bf-adform button[type=submit]'); sp.wait_for_timeout(300)
        check(sp.locator('#bf-adform button[type=submit]').is_disabled() and 'publishing' in sp.inner_text('#bf-adform button[type=submit]').lower(), f'{mode} ad form: button disabled while publishing')
        def toast_is(word):  # (no wait_for_function: the page's CSP forbids eval)
            for _ in range(100):
                if sp.evaluate("(() => { const e = document.querySelector('#bf-toast.on'); return e ? e.textContent : ''; })()") == word:
                    return
                sp.wait_for_timeout(100)
        toast_is('Ad published'); sp.wait_for_timeout(300)
        check(sp.inner_text('#bf-toast') == 'Ad published', f'{mode} ad form: "Ad published" toast')
        check(sp.locator('li.bf-ad.bf-flash').count() == 1 and 'Ad published' in sp.inner_text('#bf-done'), f'{mode} ad form: new ad highlighted in your ads')
        sp.screenshot(path=f'{OUT}/{mode}-blakfire-published-en.png', full_page=False)
        sp.click('#bf-done a'); sp.wait_for_selector('#bf-table tr.bf-flash'); sp.wait_for_timeout(300)
        check('sim-Forge' in sp.inner_text('#bf-table tr.bf-flash'), f'{mode} market: the new ad highlighted')
        sp.screenshot(path=f'{OUT}/{mode}-blakfire-market-flash-en.png', full_page=False)
        sp.goto(BASE + '/blakfire/mine'); sp.wait_for_selector('#bf-adform')
        for act, word in (('pause', 'Ad paused'), ('resume', 'Ad resumed')):
            sp.click(f'li.bf-ad [data-do={act}]'); toast_is(word)
            check(sp.inner_text('#bf-toast') == word, f'{mode} {act}: "{word}"')
        offer = sim('offer', {'pubkey': FORGE})['offer']
        sp.click('li.bf-ad a[href*="edit="]'); sp.wait_for_selector('#bf-adform[data-id]:not([data-id=""])'); sp.wait_for_timeout(200)
        check('Lightning Address (name@domain) or a BOLT12 offer (lno1…). Leave it empty to paste an invoice for each order' in sp.inner_text('#bf-adform'), f'{mode} payout field help (EN)')
        sp.fill('#bf-adform [name=payout_address]', sim('offer', {'pubkey': FORGE, 'chain': 'other'})['offer']); sp.click('#bf-adform button[type=submit]'); sp.wait_for_timeout(800)
        check(sp.locator('#bf-adform [data-field=payout_address].bad').count() == 1 and 'another network' in sp.inner_text('#bf-admsg'), f'{mode} offer for another network refused')
        sp.fill('#bf-adform [name=payout_address]', offer); sp.click('#bf-adform button[type=submit]'); toast_is('Ad saved'); sp.wait_for_timeout(300)
        check(sp.inner_text('#bf-toast') == 'Ad saved' and 'BOLT12 lno1' in sp.inner_text('li.bf-ad'), f'{mode} edit: BOLT12 offer saved')
        sp.screenshot(path=f'{OUT}/{mode}-blakfire-bolt12-en.png', full_page=True)
        sp.click('li.bf-ad [data-do=delete]'); toast_is('Ad deleted'); sp.wait_for_timeout(300)
        check(sp.inner_text('#bf-toast') == 'Ad deleted' and sp.locator('li.bf-ad').count() == 0, f'{mode} delete: "Ad deleted"')
        sctx.close()

        # --- the escrow node itself as seller: no payout field ---
        ectx = b.new_context(viewport=vp, is_mobile=(mode == 'mobile'))
        ectx.add_init_script("localStorage.setItem('nodex.lang', 'en')")
        ectx.add_cookies([{'name': 'lndir_session', 'value': sim('login', {'pubkey': '03' + 'fa' * 32, 'alias': 'sim-escrow'})['token'], 'domain': HOST, 'path': '/api/ln-directory', 'httpOnly': True, 'sameSite': 'Strict'}])
        ep = ectx.new_page(); ep.on('pageerror', lambda e: errors.append(str(e)))
        ep.goto(BASE + '/blakfire/mine'); ep.wait_for_selector('#bf-adform'); ep.wait_for_timeout(300)
        check(ep.locator('#bf-adform [name=payout_address]').count() == 0 and 'You get paid directly on this node' in ep.inner_text('#bf-adform'), f'{mode} escrow node: no payout field, plain note')
        ep.screenshot(path=f'{OUT}/{mode}-blakfire-escrow-form-en.png', full_page=False)
        ectx.close()

        # --- late channel: the order expired, the channel came afterwards: no payout, -25 forgiven ---
        o3 = api('POST', '/orders', {'ad': api('GET', '/me/ads', token=tokens[EMBER])['ads'][0]['id'], 'size': 800_000}, buyer['token'])['order']['id']
        sim('pay', {'order': o3}); sim('clock', {'offset_ms': (6 + 2) * 3600_000 + 60_000}); sim('verify')
        sim('channel', {'order': o3}); sim('clock', {'offset_ms': 0})
        pg.goto(BASE + f'/blakfire/order/{o3}'); pg.wait_for_selector('#bf-box'); pg.wait_for_timeout(400)
        check('the −25 is forgiven' in pg.inner_text('main') and 'expired' in pg.inner_text('main').lower(), f'{mode} late channel: expired, no payout, penalty forgiven')
        pg.screenshot(path=f'{OUT}/{mode}-blakfire-order-late-en.png', full_page=True)

        # --- reputation card on the node page lists the order ---
        # (the simulated sellers are not in the mempool backend, so their node page has no data; ask the API)
        rep = pg.evaluate(f"fetch('/api/ln-directory/l2l/nodes/{EMBER}').then(r => r.json())")
        check(any(r.get('kind') == 'blakfire' and r['id'] == oid for r in rep['rings']) and rep['counts']['opened'] >= 1, f'{mode} reputation: Blakfire order in the seller history')

        # --- EN market ---
        pg.goto(BASE + '/blakfire'); pg.wait_for_selector('#bf-table table'); pg.wait_for_timeout(500)
        txt = pg.inner_text('main')
        check('how it works' in txt.lower() and 'hold invoice' in txt and 'XBT' not in txt, f'{mode} market EN')
        noscroll('/blakfire EN'); pg.screenshot(path=f'{OUT}/{mode}-blakfire-en.png', full_page=True)
        ctx.close()
    b.close()

d = api('GET', '/')
check(d.get('api_version') == '1' and d.get('commission') == 0, 'public API description')
print('console/page errors:', json.dumps(errors[:20], indent=1))
print('FAILS:', fails)
sys.exit(1 if fails or errors else 0)
