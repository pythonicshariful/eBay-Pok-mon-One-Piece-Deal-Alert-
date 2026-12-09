// Real-browser simulation: loads sim.html (fixture eBay data) in
// headless Chromium, clicks Start, waits for baseline + deal alert,
// screenshots the panel. Proves script logic + UI; NOT live eBay.
const { chromium } = require('playwright-core');
const path = require('path');
const os = require('os');

(async () => {
  const exe = path.join(os.homedir(), '.cache/ms-playwright/chromium-1248/chrome-linux64/chrome');
  const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', (e) => console.log('PAGE ERROR:', e.message));
  await page.goto('file://' + path.join(__dirname, 'sim.html'));
  await page.waitForSelector('#sim-result', { timeout: 15000 });
  const result = JSON.parse(await page.textContent('#sim-result'));
  console.log(JSON.stringify(result, null, 2));
  await page.screenshot({ path: path.join(__dirname, 'panel-sim.png') });
  await browser.close();
  const ok = result.pill === 'MONITORING' && result.panelVisible &&
    /DEAL/.test(result.log) && !!result.notified;
  console.log(ok ? 'SIM PASS' : 'SIM FAIL');
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
