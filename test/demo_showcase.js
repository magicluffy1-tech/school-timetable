const { chromium } = require('playwright');

async function runShowcase() {
  const browser = await chromium.launch({
    headless: false,
    slowMo: 450,
    args: ['--start-maximized']
  });

  const context = await browser.newContext({ viewport: null });
  const staffPage = await context.newPage();

  console.log('1. 교사·관리자용 앱 열기...');
  await staffPage.goto('http://localhost:8080/staff/', { waitUntil: 'networkidle' });
  await staffPage.waitForTimeout(1200);

  console.log('2. 신규 보강 신청 작성 및 등록...');
  await staffPage.selectOption('#req-type', 'sub');
  await staffPage.selectOption('#req-requester', 'T03');
  await staffPage.selectOption('#req-partner', 'T06');
  await staffPage.selectOption('#req-class', '2-1');
  await staffPage.selectOption('#req-period', '4');
  await staffPage.fill('#req-reason', '실시간 시연: 영어→체육 보강');
  await staffPage.click('#change-request-form button[type="submit"]');
  await staffPage.waitForTimeout(1000);

  console.log('3. 상대 교사 수락 -> 관리자 승인 및 즉시 반영...');
  const row = staffPage.locator('#changes-list .change-item', { hasText: '실시간 시연: 영어→체육 보강' });
  await row.locator('button[data-act="accept"]').click();
  await staffPage.waitForTimeout(800);
  await row.locator('button[data-act="approveAndApply"]').click();
  await staffPage.waitForTimeout(1200);

  console.log('4. 주간 시간표 탭 확인...');
  await staffPage.click('button[data-tab="timetable"]');
  await staffPage.selectOption('#staff-class-select', '2-1');
  await staffPage.waitForTimeout(1500);

  console.log('5. 담금질 자동생성 & 정기고사 감독 배정 시연...');
  await staffPage.click('button[data-tab="generator"]');
  await staffPage.click('#btn-run-sa');
  await staffPage.waitForTimeout(1200);
  await staffPage.click('#btn-assign-proctors');
  await staffPage.waitForTimeout(1500);

  console.log('6. 학생용 앱 새 탭으로 열어 반영 결과 확인...');
  const studentPage = await context.newPage();
  await studentPage.goto('http://localhost:8080/student/', { waitUntil: 'networkidle' });
  await studentPage.selectOption('#student-class-select', '2-1');
  await studentPage.waitForTimeout(10000);

  await browser.close();
}

runShowcase().catch((err) => {
  console.error(err);
  process.exit(1);
});
