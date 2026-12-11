"""Run with Playwright + Chromium: python tests/card_display_browser.py."""
from pathlib import Path
import os
from playwright.sync_api import sync_playwright, expect

SOURCE = Path(__file__).resolve().parents[1] / 'custom_components/uninus_nutrient_tank/dashboard.js'
with sync_playwright() as pw:
    chromium = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE'))
    page = chromium.new_page(viewport={'width': 1120, 'height': 950})
    errors, requests = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    def deny(route):
        requests.append(route.request.url)
        route.abort()
    page.route('**/*', deny)
    page.set_content('<div id="fixture" style="width:360px"></div>')
    page.add_script_tag(path=SOURCE)
    page.evaluate('''() => {
      const tank={name:'養液桶（1-1）',subtitle:'A 區 · 萵苣循環養液',level_sensor:'sensor.level',refill_switch:'switch.refill',scale_max:1.2,refill_low:.30,refill_high:.85,level_alarm_low:.20,level_alarm_high:1.05};
      window.scenes={normal:[.64,6.02,1.48,7.72,22.1,'off'],rising:[.49,6.16,1.83,6.24,22.7,'off'],refill:[.39,6.20,1.96,5.22,23,'on'],alarm:[.15,6.24,2.24,4.45,23.4,'off'],missing:[null,6.17,null,5.53,23.2,'off']};
      ['ph','ec','do','temp'].forEach((k,i)=>{const [low,high]=[[5.5,6.5],[1.2,2],[5,9],[18,25]][i];Object.assign(tank,{[k+'_sensor']:'sensor.'+k,[k+'_low']:low,[k+'_high']:high,[k+'_enabled']:true});});
      window.wire=[]; window.changes=[];
      window.setBound = keys => { for(const k of ['ph','ec','do','temp']) tank[k+'_sensor']=keys.includes(k)?'sensor.'+k:null; };
      const makeHass=() => ({themes:{darkMode:false},states:{},connection:{async sendMessagePromise(msg){wire.push(msg);if(msg.type.endsWith('/entries_get'))return{entries:[{entry_id:'tank',name:tank.name,loaded:true}]};if(msg.type.endsWith('/config_get'))return{tank:{...tank},revision:'1',fields:['name'],field_types:{name:'text'}};throw Error('Unexpected WS call');}},callService(...args){wire.push(args);}});
      window.hass=makeHass(); window.cardConfig={type:'custom:nutrient-tank-card',entry:'tank',test_property:'keep'};
      window.createCard=(cfg)=>{ const card=document.createElement('nutrient-tank-card');document.querySelector('#fixture').append(card);card.setConfig(cfg);card.hass=hass;return card;};
      window.card=createCard(cardConfig);window.ref=createCard(cardConfig);window.setScene=(key)=>{const row=scenes[key];hass.states=Object.fromEntries(['level','ph','ec','do','temp'].map((k,i)=>['sensor.'+k,{state:row[i]===null?'unavailable':String(row[i]),attributes:{unit_of_measurement:['m','','mS/cm','mg/L','°C'][i]}}]));hass.states['switch.refill']={state:row[5]};[card,ref].forEach(c=>c.hass=hass);};setScene('normal');
      window.editor=card.constructor.getConfigElement();document.body.append(editor);editor.setConfig(cardConfig);editor.hass=hass;
      document.addEventListener('config-changed', e=>{changes.push(e.detail.config);cardConfig=e.detail.config;card.setConfig(cardConfig);editor.setConfig(cardConfig)});
    }''')
    card, ref = page.locator('nutrient-tank-card').all()
    expect(card.locator('[data-val=level]')).to_have_text('0.64')
    selector = page.get_by_label('顯示模式', exact=True)
    expect(selector).to_be_visible(timeout=1500)
    expect(selector).to_have_value('standard')
    page.evaluate('wire.length=0')
    selector.focus()
    selector.select_option('compact_tide')
    expect(card.locator('.shell')).to_have_attribute('data-display-mode','compact_tide')
    expect(selector).to_be_focused()
    assert page.evaluate('changes') == [{'type':'custom:nutrient-tank-card','entry':'tank','test_property':'keep','display_mode':'compact_tide'}]
    assert page.evaluate('wire') == [], 'display setting must not call WS or operate the switch'
    # ---- refill switch position: bottom (default) vs top-right header chip ----
    sw_selector = page.get_by_label('補水開關位置', exact=True)
    expect(sw_selector).to_be_visible(timeout=1500)
    expect(sw_selector).to_have_value('bottom')
    selector.select_option('standard')
    page.evaluate('() => { changes.length = 0; wire.length = 0; }')
    sw_selector.select_option('top')
    assert page.evaluate('changes') == [
        {'type': 'custom:nutrient-tank-card', 'entry': 'tank', 'test_property': 'keep',
         'display_mode': 'standard', 'switch_position': 'top'}
    ], page.evaluate('changes')
    assert page.evaluate('wire') == [], 'switch position must not call WS'
    expect(card.locator('.shell')).to_have_attribute('data-switch-position', 'top')
    chip = card.locator('.head-switch [data-act="refill"]')
    expect(chip).to_be_visible()
    expect(chip).to_have_attribute('aria-checked', 'false')
    assert card.locator('footer.t3').count() == 0, 'top position must drop the footer strip'
    page.evaluate("setScene('normal')")
    chip.click()
    assert page.evaluate('wire') == [['switch', 'turn_on', {'entity_id': 'switch.refill'}]], page.evaluate('wire')
    page.evaluate("setScene('refill')")
    expect(chip).to_have_attribute('aria-checked', 'true')
    page.evaluate("setScene('normal')")
    expect(chip).to_have_attribute('aria-checked', 'false')
    # tile position: the switch joins the metric grid as a panel of its own
    sw_selector.select_option('tile')
    expect(card.locator('.shell')).to_have_attribute('data-switch-position', 'tile')
    tile_panel = card.locator('.mgrid .mpanel[data-m="refill"]')
    expect(tile_panel).to_be_visible()
    expect(tile_panel.locator('.rt-state')).to_have_text('關閉')
    expect(tile_panel.locator('[data-act="refill"]')).to_have_attribute('aria-checked', 'false')
    expect(card.locator('.mgrid > .mpanel')).to_have_count(5)  # 4 bound sensors + switch tile
    assert card.locator('footer.t3').count() == 0, 'tile position must drop the footer strip'
    expect(card.locator('.head-switch')).to_have_count(0)
    page.evaluate('() => { wire.length = 0; }')
    page.evaluate("setScene('normal')")
    tile_panel.locator('[data-act="refill"]').click()
    assert page.evaluate('wire') == [['switch', 'turn_on', {'entity_id': 'switch.refill'}]], page.evaluate('wire')
    page.evaluate("setScene('refill')")
    expect(tile_panel.locator('[data-act="refill"]')).to_have_attribute('aria-checked', 'true')
    expect(tile_panel.locator('.rt-state')).to_have_text('運轉中')
    page.evaluate("setScene('normal')")
    expect(tile_panel.locator('.rt-state')).to_have_text('關閉')
    sw_selector.select_option('top')  # the compact loops below assume the top placement
    # compact+top: switchbox in the header (historical compact look)
    for mode in ('compact', 'compact_tide', 'compact_echo'):
        selector.select_option(mode)
        expect(card.locator('.shell')).to_have_attribute('data-display-mode', mode)
        expect(card.locator('.head-switch')).to_have_count(0)
        expect(card.locator('header .t3 [data-act="refill"]')).to_have_count(1)
        expect(card.locator('.layout .t3')).to_have_count(0)
    # compact+bottom: the switch moves to a slim strip inside the layout
    sw_selector.select_option('bottom')
    for mode in ('compact', 'compact_tide', 'compact_echo'):
        selector.select_option(mode)
        expect(card.locator('.shell')).to_have_attribute('data-display-mode', mode)
        expect(card.locator('header .t3')).to_have_count(0)
        expect(card.locator('.head-switch')).to_have_count(0)
        expect(card.locator('.layout .t3 [data-act="refill"]')).to_be_visible()
    page.evaluate('() => { wire.length = 0; }')
    page.evaluate("setScene('normal')")
    card.locator('.layout .t3 [data-act="refill"]').click()
    assert page.evaluate('wire') == [['switch', 'turn_on', {'entity_id': 'switch.refill'}]], page.evaluate('wire')
    # compact+tile: the switch tile also joins the compact metric grid
    sw_selector.select_option('tile')
    for mode in ('compact', 'compact_tide', 'compact_echo'):
        selector.select_option(mode)
        expect(card.locator('.shell')).to_have_attribute('data-display-mode', mode)
        expect(card.locator('.mgrid .mpanel[data-m="refill"]')).to_be_visible()
        expect(card.locator('header .t3')).to_have_count(0)
        expect(card.locator('.head-switch')).to_have_count(0)
    # back to standard+bottom: footer strip returns, chip/tile disappear
    sw_selector.select_option('bottom')
    selector.select_option('standard')
    expect(card.locator('.shell')).to_have_attribute('data-switch-position', 'bottom')
    assert card.locator('.head-switch').count() == 0
    assert card.locator('.mpanel[data-m="refill"]').count() == 0
    expect(card.locator('footer.t3 [data-act="refill"]')).to_be_visible()
    # hand the rest of the flow back the historical compact look (compact_tide + top)
    selector.select_option('compact_tide')
    sw_selector.select_option('top')
    page.evaluate('() => { changes.length = 0; wire.length = 0; }')
    page.locator('#fixture').evaluate('(e)=>e.style.width="520px"')
    for css, size in (('.th-name','15px'),('.mp-name','16px'),('[data-val=ec]','25px'),('[data-val=temp]','27px'),('.mp-unit','13px')):
        expect(card.locator(css).first).to_have_css('font-size',size)
    vessels=card.locator('.vessel'); current=vessels.element_handle()
    page.evaluate("setScene('rising')")
    expect(card.locator('[data-m=ec]')).to_have_attribute('data-dir','up')
    expect(card.locator('[data-val=ec]')).to_have_text('1.83')
    # event pulse: looping flash + sticky two-zone direction indicator (語意綠/琥珀)
    expect(card.locator('[data-m=ec] .rbar-flash')).to_have_class('rbar-flash run-inc')
    expect(card.locator('[data-m=ec] .rbar-flash')).to_have_css('animation-iteration-count', 'infinite')
    expect(card.locator('[data-m=ec] .valdir')).to_have_class('valdir show-up')
    expect(card.locator('[data-m=ec] .valdir')).to_be_visible()
    expect(card.locator('[data-m=ec] .valdir i.up')).to_have_css('animation-iteration-count', 'infinite')
    # hero level fell in this scene (0.64 → 0.49): ▼ in the lower zone
    expect(card.locator('.valdir[data-vk=level]')).to_have_class('valdir show-down')
    # a config TTL reload must NOT rebuild the DOM and kill the looping flash
    page.evaluate("document.querySelector('nutrient-tank-card')._loadConfig(true)")
    page.wait_for_timeout(400)
    expect(card.locator('[data-m=ec] .rbar-flash')).to_have_class('rbar-flash run-inc')
    page.evaluate('() => { wire.length = 0; }')  # the probe's own WS calls must not pollute later wire asserts
    assert current.evaluate('e=>e.isConnected')
    page.evaluate("setScene('refill')")
    expect(card.locator('.vessel.running .stream')).to_have_css('opacity','0.95')
    sw=card.get_by_role('switch',name='補水開關');expect(sw).to_have_attribute('aria-checked','true');sw.click()
    assert page.evaluate('wire') == [['switch','turn_off',{'entity_id':'switch.refill'}]]
    measurements=[]
    for mode in ('compact','compact_tide','compact_echo'):
        selector.select_option(mode)
        expect(card.locator('.shell')).to_have_attribute('data-display-mode',mode)
        for width in (280,320,349,350,360,520,749,750,760,960):
            page.locator('#fixture').evaluate('(e,w)=>e.style.width=w+"px"',width)
            for scene in ('normal','alarm','missing'):
                page.evaluate('s=>setScene(s)',scene)
                if scene=='alarm':
                    expect(card.locator('[data-m=ec] .mp-state')).to_have_text('過高')
                    expect(card.locator('[data-m=do] .mp-state')).to_have_text('過低')
                if scene=='missing':
                    expect(card.locator('[data-m=ec] .rbar-mark')).to_be_hidden()
                    expect(card.locator('.anom-area')).to_contain_text('無讀值')
                    # looping flash must stop when the reading goes missing
                    assert 'run-' not in (card.locator('[data-m=ec] .rbar-flash').get_attribute('class') or '')
                    # direction zone blanks while missing (sticky memory kept)
                    assert card.locator('[data-m=ec] .valdir').get_attribute('class') == 'valdir'
                    # …and collapses entirely: no reserved blank gap before the value
                    assert card.locator('[data-m=ec] .valdir').evaluate('e=>getComputedStyle(e).display') == 'none'
                dim=page.evaluate('''()=>[...document.querySelectorAll('nutrient-tank-card')].map(c=>{const r=c.getBoundingClientRect();return [r.width,r.height]})''')
                assert dim[0][0]==dim[1][0]==width,(mode,scene,dim)
                assert 0<dim[0][1]<=dim[1][1]/2,(mode,scene,dim)
                measurements.append(dim[0][1]/dim[1][1])
    for keys in (['ec'],['ph','ec'],['ph','ec','temp']):
        page.evaluate('keys=>setBound(keys)',keys)
        for mode in ('compact','compact_tide','compact_echo'):
            probe=page.evaluate_handle('mode=>createCard({...cardConfig,display_mode:mode,switch_position:"top"})',mode)
            page.evaluate("setScene('alarm')")
            tile = page.locator('nutrient-tank-card').last
            expect(tile.locator('.mpanel')).to_have_count(len(keys))
            for w in (280,320,350,360,749,750):
                page.locator('#fixture').evaluate('(e,w)=>e.style.width=w+"px"',w)
                problems=tile.evaluate('''c=>[...c.shadowRoot.querySelectorAll('.mpanel')].flatMap(e=>{const rr=s=>e.querySelector(s).getBoundingClientRect(), r=rr('.mp-valrow'), b=rr('.mp-state'), u=rr('.mp-unit');return (r.width&&r.height&&u.width&&u.right>b.left+1&&u.top<b.bottom-1&&u.bottom>b.top+1&&u.left<b.right-1)?[e.dataset.m]:[]})''')
                assert not problems,(keys,mode,w,problems)
                sparse_ref=page.evaluate_handle('()=>createCard({...cardConfig,display_mode:"standard",switch_position:"bottom"})')
                expect(page.locator('nutrient-tank-card').last.locator('.mpanel')).to_have_count(len(keys))
                h=probe.evaluate('e=>e.getBoundingClientRect().height')
                baseline=sparse_ref.evaluate('e=>e.getBoundingClientRect().height')
                assert 0<h<=baseline/2,(keys,mode,w,h,baseline)
                measurements.append(h/baseline)
                sparse_ref.evaluate('e=>e.remove()')
            probe.evaluate('e=>e.remove()')
    page.evaluate("setBound([])")
    solo_tile = page.evaluate_handle('()=>createCard({...cardConfig,display_mode:"standard",switch_position:"tile"})')
    solo_tile_loc = page.locator('nutrient-tank-card').last
    expect(solo_tile_loc.locator('.mgrid > .mpanel')).to_have_count(1)
    solo_tile.evaluate('e=>e.remove()')
    page.evaluate("setBound(['ph','ec','temp']); setScene('normal')")
    page.locator('#fixture').evaluate('(e)=>e.style.width="450px"')
    spacing=page.evaluate_handle('()=>createCard({...cardConfig,display_mode:"compact_tide"})')
    spaced_card=page.locator('nutrient-tank-card').last
    expect(spaced_card.locator('.mpanel')).to_have_count(3)
    expect(spaced_card.locator('.mpanel').first).to_have_css('row-gap','5px',timeout=1500)
    spaced_height = spaced_card.bounding_box()['height']
    if spacing_preview := os.getenv('SPACING_PREVIEW'):
        spaced_card.screenshot(path=spacing_preview)
    for w, gap in ((399,'1px'),(400,'5px'),(600,'5px'),(601,'1px')):
        page.locator('#fixture').evaluate('(e,w)=>e.style.width=w+"px"',w)
        expect(spaced_card.locator('.mpanel').first).to_have_css('row-gap',gap)
    unchanged_height = spaced_card.bounding_box()['height']
    assert 20 <= spaced_height - unchanged_height <= 32, (spaced_height, unchanged_height)
    print(f'Spacing fixture: {unchanged_height:.1f} → {spaced_height:.1f} CSS px')
    spacing.evaluate('e=>e.remove()')
    sw_selector.select_option('bottom')
    selector.select_option('standard')
    expect(card.locator('.shell')).not_to_have_attribute('data-display-mode','compact_echo')
    assert abs(card.bounding_box()['height']-ref.bounding_box()['height'])<1
    preview = os.getenv('COMPACT_PREVIEW')
    if preview:
        page.evaluate('''()=>{document.querySelector('#fixture').style.width='520px';card.setConfig({...cardConfig,display_mode:'compact_tide'});setScene('normal')}''')
        expect(card.locator('[data-val=ec]')).to_have_text('1.48')
        card.screenshot(path=preview)
    assert not errors and not requests,(errors,requests)
    print(f'PASS: editor persistence, switch position, native refill handler, live animation, missing data, {len(measurements)} height comparisons; maximum {max(measurements):.2%}.')
    chromium.close()
