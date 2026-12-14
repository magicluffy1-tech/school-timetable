/**
 * test/swap_candidate.spec.js
 * 브라우저 시연 회귀 테스트: 교사가 다음 주 자기 수업 칸을 누르고 [4주 범위 교체 가능 후보] 버튼으로 신청
 * → 상대 교사 수락 → 관리자 승인·반영까지. (예전에는 후보 버튼이 없는 함수 server.mutate 를 불러 신청이 안 됐음)
 * 실행: python build.py && node test/swap_candidate.spec.js   (2026-12-10 Claude 추가)
 */
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const DIST = path.resolve(__dirname, '../dist');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const u = (req.url || '/').split('?')[0];
      let f = path.join(DIST, u);
      if (u.endsWith('/')) f = path.join(f, 'index.html');
      if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
      fs.createReadStream(f).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: 'http://127.0.0.1:' + server.address().port }));
  });
}

(async () => {
  const { server, base } = await serve();
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    const state = () => page.evaluate(() => {
      const k = Object.keys(localStorage).find((x) => /state/i.test(x));
      return JSON.parse(localStorage.getItem(k));
    });
    const asUser = async (email) => { await page.selectOption('#demo-user-select', email); await page.waitForTimeout(500); };

    await page.goto(base + '/staff/', { waitUntil: 'networkidle' });
    await asUser('math@hanbit.ms.kr');
    assert.strictEqual(await page.$eval('#req-requester', (s) => s.disabled), true, '일반 교사는 신청 교사 선택이 잠겨야 함');

    await page.click('[data-week-jump="1"]');
    await page.waitForTimeout(400);
    const cell = await page.$('#staff-timetable-body .cell-box.cell-clickable:not(.cell-disabled)');
    assert.ok(cell, '다음 주에 클릭 가능한 내 수업 칸이 있어야 함');
    await cell.click();
    await page.waitForSelector('#swap-4week-groups button[data-4w-date]');
    const before = (await state()).changes.length;
    await page.click('#swap-4week-groups button[data-4w-date] >> nth=0');
    await page.waitForTimeout(800);

    const st1 = await state();
    assert.strictEqual(st1.changes.length, before + 1, '후보 버튼으로 교체 신청이 1건 생겨야 함');
    const ch = st1.changes[st1.changes.length - 1];
    assert.strictEqual(ch.status, 'requested');
    assert.strictEqual(ch.reasonType, 'swap');
    const partnerEmail = st1.users.find((u) => u.teacherId === ch.partnerId).email;

    await page.click('.tab-btn[data-tab="dashboard"]');
    await asUser(partnerEmail);
    await page.click(`#changes-list button[data-act="accept"][data-id="${ch.id}"]`);
    await page.waitForTimeout(500);
    await asUser('admin@hanbit.ms.kr');
    await page.click(`#changes-list button[data-act="approveAndApply"][data-id="${ch.id}"]`);
    await page.waitForTimeout(500);
    const done = (await state()).changes.find((c) => c.id === ch.id);
    assert.strictEqual(done.status, 'applied', '수락·승인 후 applied 여야 함');

    assert.deepStrictEqual(errors, [], '콘솔/페이지 오류가 없어야 함');
    console.log('[PASS] 교체 후보 버튼 신청 → 수락 → 승인·반영 흐름 (' + ch.id + ')');
  } catch (e) {
    console.error('[FAIL]', e.message, errors);
    process.exitCode = 1;
  } finally {
    await browser.close();
    server.close();
  }
})();
