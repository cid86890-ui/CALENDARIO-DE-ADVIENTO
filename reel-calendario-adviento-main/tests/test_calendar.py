"""Pruebas de navegador opcionales: python3 -m pip install playwright && python3 -m playwright install chromium webkit.
Con el servidor en 127.0.0.1:2026: python3 tests/test_calendar.py
No modifica los regalos ni el progreso del navegador personal.
"""
from datetime import datetime, timezone
from pathlib import Path
import json
import unittest
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
URL = 'http://127.0.0.1:2026'
REAL = 'miranda-advent-2026-real-v1'
DEV = 'miranda-advent-2026-development-v1'

class CalendarTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(headless=True)
        cls.artifacts = ROOT / 'test-results'
        cls.artifacts.mkdir(exist_ok=True)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.context = self.browser.new_context(reduced_motion='reduce', timezone_id='Asia/Tokyo')
        self.page = self.context.new_page()
        self.errors = []
        self.page.on('pageerror', lambda error: self.errors.append(str(error)))
        self.page.on('console', lambda message: self.errors.append(message.text) if message.type == 'error' else None)

    def tearDown(self):
        self.context.close()

    def load(self, day=1, source=None):
        if source:
            self.page.route('**/gifts.js', lambda route: route.fulfill(body=source,content_type='application/javascript'))
        self.page.clock.set_fixed_time(datetime(2026,12,day,15,0,tzinfo=timezone.utc))
        self.page.goto(URL)
        self.page.evaluate('document.fonts.ready')

    def enter(self):
        self.page.locator('#enter-button').click()
        expect(self.page.locator('#calendar-page')).to_be_visible()

    def click_day(self, day):
        self.page.locator(f'[data-day="{day}"].compartment').evaluate('(button) => button.click()')

    def test_01_all_dates_and_santiago_midnight(self):
        self.load()
        self.assertEqual(self.page.locator('.compartment').count(),24)
        results = self.page.evaluate('''() => {
          const cases=[];
          for(let day=1;day<=24;day++) cases.push([day,AdventTime.unlocked(new Date(`2026-12-${String(day).padStart(2,'0')}T15:00:00Z`))]);
          return {cases, before:AdventTime.unlocked(new Date('2026-12-01T02:59:59Z')),
            first:AdventTime.unlocked(new Date('2026-12-01T03:00:00Z')),
            secondBefore:AdventTime.unlocked(new Date('2026-12-02T02:59:59Z')),
            second:AdventTime.unlocked(new Date('2026-12-02T03:00:00Z')),
            after:AdventTime.unlocked(new Date('2027-07-01T00:00:00Z')),
            old:AdventTime.unlocked(new Date('2025-12-24T15:00:00Z')),
            next:new Date(AdventTime.next(new Date('2026-11-30T15:00:00Z'))).toISOString()};
        }''')
        self.assertTrue(all(day == unlocked for day,unlocked in results['cases']))
        self.assertEqual([results[k] for k in ['before','first','secondBefore','second','after','old']],[0,1,1,2,24,0])
        self.assertEqual(results['next'],'2026-12-01T03:00:00.000Z')
        for day in range(1,25):
            self.page.clock.set_fixed_time(datetime(2026,12,day,15,0,tzinfo=timezone.utc))
            self.page.reload()
            self.assertEqual(self.page.locator('[data-state="locked"]').count(),24-day)
            self.assertEqual(self.page.locator('[data-state="preparing"]').count(),max(0,day-2))
        self.page.clock.set_fixed_time(datetime(2026,11,30,15,0,tzinfo=timezone.utc));self.page.reload()
        self.assertEqual(self.page.locator('[data-state="locked"]').count(),24)
        self.page.clock.set_fixed_time(datetime(2027,1,2,15,0,tzinfo=timezone.utc));self.page.reload()
        self.assertEqual(self.page.locator('[data-state="locked"]').count(),0)
        self.assertFalse(self.errors,self.errors)

    def test_02_locked_no_spoilers_and_persistence(self):
        self.load();self.enter()
        self.assertNotIn('Miniso',self.page.locator('body').inner_text())
        self.click_day(2)
        expect(self.page.locator('#toast')).to_contain_text('Todavía no')
        self.assertFalse(self.page.locator('#gift-dialog').is_visible())
        self.click_day(1)
        expect(self.page.locator('#gift-title')).to_contain_text('Starbucks')
        expect(self.page.locator('#gift-visual img')).to_be_visible()
        self.assertTrue(self.page.locator('#gift-visual').evaluate('(visual) => visual.querySelector("img").getBoundingClientRect().height <= visual.getBoundingClientRect().height'))
        self.assertEqual(self.page.evaluate(f'JSON.parse(localStorage.getItem("{REAL}"))'),[1])
        self.page.keyboard.press('Escape')
        expect(self.page.locator('#gift-dialog')).not_to_be_visible()
        expect(self.page.locator('.compartment[data-day="1"]')).to_be_focused()
        self.page.reload();self.enter()
        expect(self.page.locator('#progress-text')).to_have_text('1 de 24 sorpresas abiertas')
        self.click_day(1)
        expect(self.page.locator('#gift-dialog')).to_be_visible()
        expect(self.page.locator('.compartment.opening')).to_have_count(0)
        self.assertFalse(self.errors,self.errors)

    def test_03_second_gift_and_unconfigured(self):
        self.load(3);self.enter();self.click_day(2)
        expect(self.page.locator('#gift-title')).to_contain_text('Ositos Cariñositos')
        expect(self.page.locator('#gift-visual img')).to_be_visible()
        self.page.locator('#close-gift').click();self.click_day(3)
        expect(self.page.locator('#gift-title')).to_have_text('Esta sorpresa todavía se está preparando')
        expect(self.page.locator('#gift-visual svg')).to_be_visible()
        expect(self.page.locator('#progress-text')).to_have_text('1 de 24 sorpresas abiertas')
        self.assertEqual(self.page.evaluate(f'JSON.parse(localStorage.getItem("{REAL}"))'),[2])
        self.assertFalse(self.errors,self.errors)

    def test_04_dev_storage_and_public_host_guard(self):
        source=(ROOT/'gifts.js').read_text().replace('enabled: false, simulatedDay: 1','enabled: true, simulatedDay: 24')
        self.load(1,source);self.enter()
        self.assertEqual(self.page.locator('[data-state="locked"]').count(),0)
        self.click_day(1);expect(self.page.locator('#gift-dialog')).to_be_visible()
        self.assertEqual(self.page.evaluate(f'JSON.parse(localStorage.getItem("{DEV}"))'),[1])
        self.assertIsNone(self.page.evaluate(f'localStorage.getItem("{REAL}")'))
        self.page.route('http://calendar.test/**', lambda route: route.fulfill(
          body=source if route.request.url.endswith('/gifts.js') else self.context.request.get(URL+'/'+route.request.url.split('calendar.test/',1)[1]).body(),
          content_type='application/javascript' if route.request.url.endswith('.js') else 'text/css' if route.request.url.endswith('.css') else 'text/html' if route.request.url.endswith('/') else 'image/svg+xml'))
        self.page.goto('http://calendar.test/')
        self.assertEqual(self.page.locator('[data-state="locked"]').count(),23)

    def test_05_final_letter_with_test_fixtures(self):
        source=(ROOT/'gifts.js').read_text().replace('enabled: false, simulatedDay: 1','enabled: true, simulatedDay: 24')
        source+='\nfor(let i=3;i<=24;i++) Object.assign(GIFTS[i],{configured:true,title:"Prueba",message:"Solo prueba"});'
        self.page.add_init_script(f'localStorage.setItem("{DEV}",JSON.stringify(Array.from({{length:23}},(_,i)=>i+1)))')
        self.load(1,source);self.enter();self.click_day(24)
        expect(self.page.locator('#gift-dialog')).to_be_visible();self.page.locator('#close-gift').click()
        expect(self.page.locator('#final-dialog')).to_be_visible()
        expect(self.page.locator('#final-title')).to_have_text('Feliz Navidad, Miranda')
        expect(self.page.locator('#progress-text')).to_have_text('12 de 12 sorpresas abiertas')
        self.page.screenshot(path=str(self.artifacts/'final-letter.png'),full_page=True)
        self.page.keyboard.press('Escape');self.page.locator('#final-button').click()
        expect(self.page.locator('#final-dialog')).to_be_visible()
        self.assertFalse(self.errors,self.errors)

    def test_06_missing_image_and_blocked_storage(self):
        source=(ROOT/'gifts.js').read_text().replace("image: 'assets/images/day-01.webp'","image: ''")
        self.page.add_init_script('Object.defineProperty(window,"localStorage",{get(){throw new Error("Storage blocked")}})')
        self.load(1,source);self.enter();self.click_day(1)
        expect(self.page.locator('#gift-visual svg')).to_be_visible()
        expect(self.page.locator('#progress-text')).to_have_text('1 de 12 sorpresas abiertas')
        expect(self.page.locator('#toast')).to_contain_text('no permite guardar')
        self.assertFalse(self.errors,self.errors)
        self.context.close();self.context=self.browser.new_context(reduced_motion='reduce');self.page=self.context.new_page()
        self.page.route('**/assets/images/day-01.webp',lambda route:route.abort())
        self.load();self.enter();self.click_day(1)
        expect(self.page.locator('#gift-visual svg')).to_be_visible()
        self.assertEqual(self.page.locator('#gift-visual img').count(),0)

    def test_07_responsive_layout_and_keyboard(self):
        self.load()
        for width,height in [(320,740),(375,812),(390,844),(768,1024),(1024,768),(1440,1000)]:
            self.page.set_viewport_size({'width':width,'height':height})
            self.page.reload()
            self.assertLessEqual(self.page.evaluate('document.documentElement.scrollWidth'),width)
            self.page.screenshot(path=str(self.artifacts/f'welcome-{width}.png'),full_page=True)
            self.page.locator('#enter-button').focus();self.page.keyboard.press('Enter')
            expect(self.page.locator('#calendar-page')).to_be_visible()
            self.assertLessEqual(self.page.evaluate('document.documentElement.scrollWidth'),width)
            rects=self.page.locator('.compartment').evaluate_all('(els)=>els.map(e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})')
            self.assertTrue(all(r['w'] >= 44 and r['h'] >= 44 for r in rects))
            for i,a in enumerate(rects):
                for b in rects[i+1:]:
                    overlap=min(a['x']+a['w'],b['x']+b['w'])-max(a['x'],b['x'])>1 and min(a['y']+a['h'],b['y']+b['h'])-max(a['y'],b['y'])>1
                    self.assertFalse(overlap)
            self.page.screenshot(path=str(self.artifacts/f'calendar-{width}.png'),full_page=True)
        self.page.locator('[data-day="1"].compartment').focus();self.page.keyboard.press('Enter')
        expect(self.page.locator('#gift-dialog')).to_be_visible()
        for _ in range(8):
            self.page.keyboard.press('Tab')
            self.assertTrue(self.page.evaluate('document.querySelector("#gift-dialog").contains(document.activeElement)'))
        self.page.keyboard.press('Escape')
        self.assertFalse(self.errors,self.errors)

    def test_08_webkit_touch_and_subdirectory(self):
        # Rutas reales de subcarpeta sin cambiar archivos: el servidor de QA conserva la respuesta.
        self.page.route('**/navidad-2026/**',lambda route:route.fulfill(response=self.context.request.get(URL+'/'+route.request.url.split('/navidad-2026/',1)[1])))
        self.page.goto(URL+'/navidad-2026/');self.enter()
        self.assertEqual(self.page.locator('.compartment').count(),24)
        self.assertFalse(self.errors,self.errors)
        webkit=self.pw.webkit.launch(headless=True)
        try:
            context=webkit.new_context(**self.pw.devices['iPhone 13'],reduced_motion='reduce')
            page=context.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
            page.clock.set_fixed_time(datetime(2026,12,2,15,0,tzinfo=timezone.utc))
            page.goto(URL);page.locator('#door').tap()
            expect(page.locator('#calendar-page')).to_be_visible()
            self.assertLessEqual(page.evaluate('document.documentElement.scrollWidth'),390)
            page.locator('[data-day="2"].compartment').tap()
            expect(page.locator('#gift-title')).to_contain_text('Ositos')
            expect(page.locator('#gift-visual img')).to_be_visible()
            expect(page.locator('#gift-dialog .close-dialog')).to_be_in_viewport()
            expect(page.locator('#gift-day')).to_be_in_viewport()
            self.assertEqual(page.locator('#gift-dialog').evaluate('(dialog)=>dialog.scrollTop'),0)
            page.screenshot(path=str(self.artifacts/'iphone-postcard.png'))
            page.locator('#close-gift').tap();self.assertFalse(errors,errors)
            context.close()
        finally: webkit.close()
        android=self.browser.new_context(**self.pw.devices['Pixel 7'],reduced_motion='reduce')
        try:
            page=android.new_page();page.clock.set_fixed_time(datetime(2026,12,2,15,0,tzinfo=timezone.utc))
            page.goto(URL);page.locator('#door').tap()
            expect(page.locator('#calendar-page')).to_be_visible()
            page.locator('.compartment[data-day="2"]').tap()
            expect(page.locator('#gift-title')).to_contain_text('Ositos')
            expect(page.locator('#gift-dialog .close-dialog')).to_be_in_viewport()
            expect(page.locator('#gift-day')).to_be_in_viewport()
            page.screenshot(path=str(self.artifacts/'android-postcard.png'))
            page.locator('#close-gift').tap()
            expect(page.locator('#progress-text')).to_have_text('1 de 24 sorpresas abiertas')
        finally: android.close()

    def test_09_animations_sound_and_live_midnight(self):
        self.context.close()
        self.context=self.browser.new_context(viewport={'width':1440,'height':1000},reduced_motion='no-preference')
        self.page=self.context.new_page()
        self.page.on('pageerror',lambda error:self.errors.append(str(error)))
        self.page.on('console',lambda message:self.errors.append(message.text) if message.type=='error' else None)
        self.load()
        expect(self.page.locator('#sound-toggle')).to_have_attribute('aria-pressed','false')
        self.page.locator('#sound-toggle').click()
        expect(self.page.locator('#sound-toggle')).to_have_attribute('aria-pressed','true')
        self.page.locator('#door').click()
        expect(self.page.locator('#door-frame')).to_have_class('door-frame entering')
        expect(self.page.locator('#calendar-page')).to_be_visible()
        self.click_day(1)
        expect(self.page.locator('.compartment.opening')).to_have_count(1)
        expect(self.page.locator('#gift-dialog')).to_be_visible()
        expect(self.page.locator('#gift-visual img')).to_be_visible()
        self.page.screenshot(path=str(self.artifacts/'day-01-postcard.png'),full_page=True)
        self.page.locator('#close-gift').click()
        self.page.clock.set_fixed_time(datetime(2026,12,2,3,0,tzinfo=timezone.utc))
        expect(self.page.locator('.compartment[data-day="2"]')).to_have_attribute('data-state','available')
        self.page.locator('#sound-toggle').click()
        expect(self.page.locator('#sound-toggle')).to_have_attribute('aria-pressed','false')
        self.assertFalse(self.errors,self.errors)

if __name__ == '__main__':
    unittest.main(verbosity=2)
