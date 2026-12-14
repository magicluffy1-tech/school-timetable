const assert = require('assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const DIST_DIR = path.resolve(__dirname, '../dist');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const cleanUrl = (req.url || '/').split('?')[0];
      let filePath = path.join(DIST_DIR, cleanUrl);
      if (cleanUrl.endsWith('/')) {
        filePath = path.join(filePath, 'index.html');
      }
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      const ext = path.extname(filePath);
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function runE2E() {
  const { server, baseUrl } = await startStaticServer();
  const browser = await chromium.launch({ headless: true });

  const staffErrors = [];
  const studentErrors = [];

  try {
    const context = await browser.newContext();
    const page = await context.newPage();

    // 1. 교사·관리자용 앱 (staff) 검증
    console.log('1. 교사·관리자용 앱(staff) 접속 및 초기 렌더링 검증...');
    page.on('pageerror', (err) => staffErrors.push('pageerror: ' + err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') staffErrors.push('console.error: ' + msg.text());
    });

    await page.goto(`${baseUrl}/staff/`, { waitUntil: 'networkidle' });
    // 기본 시작 화면이 주간 시간표 탭인지 확인
    await page.waitForSelector('#panel-timetable:not(.hidden)');
    await page.waitForSelector('#staff-timetable-body tr');

    // 일반 교사 계정(math@hanbit.ms.kr)으로 전환 시 관리자 전용 2개 탭(시간표 생성, ⚙ 관리)이 숨겨지는지 검증
    await page.selectOption('#demo-user-select', 'math@hanbit.ms.kr');
    await page.waitForFunction(() => {
      const adminBtns = document.querySelectorAll('[data-admin-only="true"]');
      return adminBtns.length === 2 && Array.from(adminBtns).every(b => b.classList.contains('hidden'));
    });
    // F10: 교사 기본 화면이 '내 시간표'인지 확인
    await page.waitForFunction(() => {
      const t = document.getElementById('staff-timetable-title');
      return t && t.innerText.includes('내 시간표');
    });
    // 다시 관리자 계정(admin@hanbit.ms.kr)으로 전환 시 5개 탭 모두 표시 확인
    await page.selectOption('#demo-user-select', 'admin@hanbit.ms.kr');
    await page.waitForFunction(() => {
      const adminBtns = document.querySelectorAll('[data-admin-only="true"]');
      return adminBtns.length === 2 && Array.from(adminBtns).every(b => !b.classList.contains('hidden'));
    });

    // 결보강·교체 관리 탭으로 이동해 샘플 및 상태 전이 확인
    await page.click('button[data-tab="dashboard"]');
    await page.waitForSelector('#changes-list .change-item');

    const initialItems = await page.locator('#changes-list .change-item').count();
    assert.ok(initialItems >= 3, `초기 샘플 결보강 건이 3건 이상이어야 함 (실제: ${initialItems})`);

    const urgentBadgeCount = await page.locator('#changes-list .change-item.urgent').count();
    assert.ok(urgentBadgeCount >= 1, '만료 임박 긴급 하이라이트(.urgent) 배지가 표시되어야 함');

    // 2. 결보강 신청 폼 제출 -> C4 생성 -> 수락 -> 승인 및 즉시 반영
    console.log('2. 신규 수업 교체 신청 및 4단계 상태 전이 UI 검증...');
    // 요일에 무관하게 항상 '다가오는 수요일'을 대상 날짜로 지정 (수요일 4교시 T06 공강)
    const targetWed = (() => {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      while (d.getDay() !== 3) d.setDate(d.getDate() + 1);
      const pad = n => (n < 10 ? '0' + n : '' + n);
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    })();
    await page.selectOption('#req-type', 'sub');
    await page.selectOption('#req-requester', 'T03');
    await page.selectOption('#req-partner', 'T06');
    await page.selectOption('#req-class', '2-1');
    await page.fill('#req-date', targetWed);
    await page.selectOption('#req-period', '4');
    await page.fill('#req-reason', 'Playwright E2E 보강 테스트');
    await page.click('#change-request-form button[type="submit"]');

    await page.waitForFunction(() => {
      return document.body.innerText.includes('Playwright E2E 보강 테스트');
    });

    const acceptBtn = page.locator('#changes-list .change-item', { hasText: 'Playwright E2E 보강 테스트' }).locator('button[data-act="accept"]');
    await acceptBtn.click();

    const approveBtn = page.locator('#changes-list .change-item', { hasText: 'Playwright E2E 보강 테스트' }).locator('button[data-act="approveAndApply"]');
    await approveBtn.waitFor({ state: 'visible' });
    await approveBtn.click();

    await page.waitForFunction(() => {
      const items = Array.from(document.querySelectorAll('#changes-list .change-item'));
      const target = items.find(el => el.innerText.includes('Playwright E2E 보강 테스트'));
      return target && target.innerText.includes('반영 완료');
    });

    // 3. 주간 시간표 탭 확인 & 셀 클릭 직관적 교체 + 4주 범위 후보 패널 검증
    console.log('3. 주간 시간표 탭 렌더링 · 셀 클릭 교체 가능 슬롯 · 4주 후보 패널 검증...');
    await page.click('button[data-tab="timetable"]');
    await page.click('#btn-view-class-timetable');
    await page.waitForSelector('#staff-timetable-body tr');
    const staffRows = await page.locator('#staff-timetable-body tr').count();
    assert.strictEqual(staffRows, 7, '주간 시간표는 7교시 행이 렌더링되어야 함');

    // 다음 주('2주' 버튼)로 이동 후 월요일(1번째 데이터 열) 1교시 셀 클릭 -> 1주 하이라이트 + 4주 후보 패널 확인
    await page.click('button[data-week-jump="1"]');
    await page.locator('#staff-timetable-body tr').nth(0).locator('.cell-clickable').nth(0).click();
    await page.waitForSelector('.cell-selected');
    const swappableCount = await page.locator('.cell-swappable, .cell-swappable-diff').count();
    assert.ok(swappableCount >= 1, '선택한 수업과 교체 가능한 슬롯이 하이라이트되어야 함');
    await page.waitForSelector('#swap-4week-panel:not(.hidden)');
    const fourWeekText = await page.locator('#swap-4week-groups').innerText();
    assert.ok(fourWeekText.includes('다음 주') && fourWeekText.includes('2주 뒤'), '4주 후보 패널에 주별 묶음이 표시되어야 함');
    if (process.env.STEP2_SCREENSHOT_PATH) {
      await page.screenshot({ path: process.env.STEP2_SCREENSHOT_PATH, fullPage: true });
    }

    // 당일 교체만 보기 필터 토글 확인 및 이번 주로 복귀
    await page.click('#btn-filter-sameday');
    const sameDayBadgeText = await page.locator('#btn-filter-sameday').innerText();
    assert.ok(sameDayBadgeText.includes('ON'), '당일 교체만 보기 토글이 ON이어야 함');
    await page.click('#btn-clear-swap-pick');
    await page.click('button[data-week-jump="0"]');

    // 3-2. 한글문서(.hwpx) 편집 모달 & 다운로드 버튼 확인
    await page.click('button[data-tab="dashboard"]');
    await page.locator('button[data-hwpx-doc]').first().click();
    await page.waitForSelector('#hwpx-modal:not(.hidden)');
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.click('#btn-download-hwpx-confirm')
    ]);
    assert.ok(download.suggestedFilename().endsWith('.hwpx'), '한글(.hwpx) 파일이 다운로드되어야 함');

    // 3-2-5. 시간표 생성 탭(10단계 단일 행 탭 + 하단 고정 네비) 1~6단계 검증 및 스크린샷
    console.log('3-2-5. 시간표 생성 1단계 F1 curriculum_2027.csv 업로드 및 검증 확인...');
    await page.click('button[data-tab="wizard"]');
    await page.waitForSelector('#panel-wizard:not(.hidden)');
    await page.waitForSelector('#wizard-step-tabs .wizard-step-tab');
    const shotDir = process.env.WIZARD_SCREENSHOT_DIR || '';
    const saveStepShot = async (stepNo) => {
      if (!shotDir) return;
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(shotDir, `wizard_step_${stepNo}.png`), fullPage: false });
    };

    const csvPath = path.join(__dirname, '..', 'curriculum_2027.csv');
    await page.setInputFiles('#input-upload-curriculum', csvPath);
    await page.waitForFunction(() => document.querySelectorAll('#curriculum-summary-tbody tr').length === 6);
    const summaryRows = await page.locator('#curriculum-summary-tbody tr').count();
    assert.strictEqual(summaryRows, 6, '6개 학기 검증 요약 행이 렌더링되어야 함');
    const warnCount = await page.locator('#curriculum-warnings-list li').count();
    assert.strictEqual(warnCount, 8, '2학년 1학기 17 비배수 경고 8건이 표시되어야 함');
    await page.click('#btn-save-curriculum');
    await page.waitForFunction(() => {
      const b = document.getElementById('curriculum-status-badge');
      return b && b.innerText.includes('저장된 편제:');
    });
    await saveStepShot(1);

    // 하단 [반영하고 다음 단계 ▶]로 2단계 이동
    await page.click('#btn-wizard-next');
    await page.waitForFunction(() => {
      const t = document.getElementById('wizard-stage-title');
      return t && t.innerText.includes('2단계:');
    });

    // 2단계: 학급 수 1학년 10반 · 2학기 · 1학년만 조회 시 총 수요 330시간 검증 (SPEC 완료 기준 3번)
    console.log('3-2-6. 2단계 F2 학급 수 및 교과별 수요 계산(1학년 10반 2학기 = 330시간) 검증...');
    await page.fill('#f2-cls-1', '10');
    await page.selectOption('#f2-demand-semester', '2');
    await page.selectOption('#f2-demand-grade', '1');
    await page.waitForFunction(() => {
      const badge = document.getElementById('f2-demand-total-badge');
      return badge && badge.innerText.includes('총 수요: 330시간');
    });
    await page.fill('#f2-cls-1', '1');
    await page.click('#btn-save-class-counts');
    await page.waitForFunction(() => document.body.innerText.includes('학급 수(1학년 1'));
    await saveStepShot(2);

    // 3단계로 이동 (③ 교사 명단·과목별 교사 수) + [점검] 3회 연속 불변 확인 & 스크린샷
    await page.click('#btn-wizard-next');
    await page.waitForSelector('#master-teachers-body tr');
    const masterTeacherRows = await page.locator('#master-teachers-body tr').count();
    assert.strictEqual(masterTeacherRows, 8, '교사 기초자료 8행이 렌더링되어야 함');
    await page.fill('#add-t-name', '여기가');
    await page.fill('#add-t-subject', '기술가정');
    await page.click('#btn-add-teacher');
    for (let c = 0; c < 3; c++) {
      await page.click('#btn-wizard-check');
    }
    const yeoVal = await page.locator('#master-teachers-body tr').last().locator('[data-t-field="subjects"]').inputValue();
    assert.strictEqual(yeoVal, '기술·가정', '[점검] 3회 후에도 기술·가정 1과목 유지 (쪼개짐 없음)');
    if (shotDir) {
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(shotDir, 'step3_after_3checks.png'), fullPage: false });
    }
    await saveStepShot(3);
    // 테스트용 추가 행 제거 후 원래 8명 복원
    await page.evaluate(() => {
      const trs = document.querySelectorAll('#master-teachers-body tr');
      if (trs.length > 8) trs[trs.length - 1].querySelector('[data-del-teacher]')?.click();
    });
    const confCancel = page.locator('#btn-confirm-action-ok');
    if (await confCancel.isVisible()) await confCancel.click();

    // 교사 제약 카드 + 3상태 매트릭스 모달 + JSON 왕복 병합 미리보기 + 390px 모바일 폭 검증
    await page.waitForSelector('#teacher-constraints-card');
    await page.waitForSelector('#tc-summary-body tr');
    await page.locator('[data-tc-edit="0"]').click();
    await page.waitForSelector('#unavail-matrix-modal:not(.hidden)');
    const cellM1 = page.locator('td[data-unavail-cell="월-1"]');
    await cellM1.click();
    assert.strictEqual((await cellM1.innerText()).trim(), 'X', '1회 클릭: X(배정금지)');
    await cellM1.click();
    assert.ok((await cellM1.getAttribute('class')).includes('is-pinned'), '2회 클릭: 고정(이동금지)');
    if (shotDir) {
      await page.waitForTimeout(120);
      await page.screenshot({ path: path.join(shotDir, 'tc_modal_3state.png'), fullPage: false });
    }
    await cellM1.click();
    assert.strictEqual((await cellM1.innerText()).trim(), '', '3회 클릭: 빈칸 복귀');
    await cellM1.click();
    await cellM1.click(); // 고정으로 남기고 적용
    await page.click('#btn-save-unavail-matrix');

    const [tcJsonDl] = await Promise.all([
      page.waitForEvent('download'),
      page.click('#btn-tc-dl-json')
    ]);
    assert.ok(tcJsonDl.suggestedFilename().endsWith('.json'), '제약 JSON 다운로드 확인');
    const tcJsonPath = await tcJsonDl.path();
    await page.setInputFiles('#input-tc-upload', tcJsonPath);
    await page.waitForSelector('#tc-merge-modal:not(.hidden)');
    if (shotDir) {
      await page.waitForTimeout(120);
      await page.screenshot({ path: path.join(shotDir, 'tc_merge_modal.png'), fullPage: false });
    }
    await page.click('#btn-cancel-tc-merge');

    // 390px 모바일 폭 가로 넘침 없음 확인
    await page.setViewportSize({ width: 390, height: 844 });
    const mobOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
    assert.strictEqual(mobOverflow, false, '390px 모바일에서 가로 넘침 없음');
    await page.setViewportSize({ width: 1280, height: 860 });

    const [oneDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('button[data-dl-one-teacher]').first().click()
    ]);
    assert.ok(oneDownload.suggestedFilename().endsWith('.xlsx'), '개별 교사 .xlsx가 다운로드되어야 함');
    const onePath = await oneDownload.path();

    // 4단계로 이동 (④ 평균 확인·파일 보내기)
    await page.click('#btn-wizard-next');
    await page.waitForSelector('#step4-subject-avg-body tr');
    const [zipDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.click('#btn-step4-zip')
    ]);
    assert.ok(zipDownload.suggestedFilename().endsWith('.zip'), '교사별 5시트 양식 .zip이 다운로드되어야 함');
    await saveStepShot(4);

    // 5단계로 이동 (⑤ 받아서 올리기·통합: 기본안 동의 / 수정 제출 / 협의 결과)
    await page.click('#btn-wizard-next');
    await page.waitForSelector('#step5-status-body tr');
    await page.setInputFiles('#input-step5-upload-files', onePath);
    await page.waitForFunction(() => {
      return document.body.innerText.includes('파일 통합 완료!');
    });
    if (shotDir) {
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(shotDir, 'step5_after.png'), fullPage: false });
    }
    await saveStepShot(5);

    // 6단계로 이동 (⑥ 검토·수정)
    await page.click('#btn-wizard-next');
    await page.waitForSelector('#step6-review-card .s6-check');
    await page.click('#step6-advanced > summary'); // 세부 편집(접힘)을 펼쳐 기존 표 검증
    await page.waitForSelector('#master-assignments-body tr');
    const masterAssignRows = await page.locator('#master-assignments-body tr').count();
    assert.strictEqual(masterAssignRows, 47, '편제 기반 수업배정 기초자료 47행(1-1:19 + 2-1:14 + 3-1:14)이 렌더링되어야 함');

    await page.waitForSelector('#master-teacher-grade-body tr');
    const tgRows = await page.locator('#master-teacher-grade-body tr').count();
    assert.strictEqual(tgRows, 8, '교사별·학년별 시수 매트릭스 8행이 렌더링되어야 함');
    // (2026-12-10 Claude 수정) ⑥ 점검 카드: undefined/NaN 없음, 담당 반 체크 해제/재체크는 줄 수·학급 합계를 바꾸지 않음
    const tgText = await page.locator('#master-teacher-grade-body').innerText();
    assert.ok(!/undefined|NaN/.test(tgText), '교사별 시수 표에 undefined/NaN이 없어야 함');
    const t01cb = page.locator('#master-teacher-grade-body input[data-tg-cls="T01"]:checked').first();
    const t01cls = await t01cb.getAttribute('value');
    await t01cb.uncheck();
    await page.click('#btn-apply-teacher-grade-hours');
    await page.waitForFunction(() => document.getElementById('step6-review-card').innerText.includes('담당 없음'));
    assert.strictEqual(await page.locator('#master-assignments-body tr').count(), 47, '체크 해제는 줄을 지우지 않고 미배정으로만 바꿔야 함');
    await page.locator(`#master-teacher-grade-body input[data-tg-cls="T01"][value="${t01cls}"]`).check();
    await page.click('#btn-apply-teacher-grade-hours');
    assert.strictEqual(await page.locator('#master-assignments-body tr').count(), 47, '다시 체크해도 줄이 늘지 않아야 함');
    // 빠짐이 남은 채로는 ⑥을 넘어갈 수 없고, 점검 카드의 선택 상자로 채우면 통과
    await page.click('#btn-wizard-next');
    await page.waitForFunction(() => document.body.innerText.includes('아직 고칠 것이 있습니다'));
    for (let guard = 0; guard < 80; guard++) {
      const sel = page.locator('#step6-review-card select[data-s6-assign]').first();
      if (!(await sel.count())) break;
      // 이 과목 교사 중에서 돌아가며 고른다 (한 교사에게 몰면 주 33칸을 넘어 ③에서 막히는 것이 정상)
      const v = await sel.evaluate((e, g) => {
        const subj = Array.from(e.querySelectorAll('optgroup[label="이 과목 교사"] option'));
        const all = Array.from(e.querySelectorAll('option')).filter(o => o.value);
        const pool = subj.length ? subj : all;
        return pool[g % pool.length].value;
      }, guard);
      await sel.selectOption(v);
    }
    await page.waitForFunction(() => document.getElementById('step6-review-card').innerText.includes('모두 통과'));

    await page.locator('#master-assignments-body tr').first().locator('[data-a-field="excludedSlots"]').fill('월-1');
    await page.locator('#master-assignments-body tr').first().locator('[data-a-field="excludeReason"]').fill('업무 회의');
    await page.click('#btn-save-assigns');
    await page.waitForFunction(() => {
      const firstRow = document.querySelector('#master-assignments-body tr');
      return firstRow && firstRow.querySelector('[data-a-field="excludeReason"]').value === '업무 회의';
    });
    await saveStepShot(6);

    // 7단계(⑦ 기초자료 확정)는 총량 검증 확인
    await page.click('#btn-wizard-next');
    await page.waitForFunction(() => document.getElementById('wizard-stage-title').innerText.includes('7단계'));
    await page.waitForSelector('#total-volume-card');
    assert.ok((await page.locator('#total-volume-badge').innerText()).includes('총량 일치'), '⑥에서 모두 고치면 ⑦ 총량 검증이 통과해야 함');
    await saveStepShot(7);

    // ⚙ 관리 -> 설정 -> 더보기 안 공용 빈 양식(.xlsx) & 14개 교과목 확인
    await page.click('button[data-tab="admin"]');
    await page.click('#admin-subnav [data-admin-sec="settings"]');
    await page.waitForSelector('#school-subjects-legend');
    const legendText = await page.locator('#school-subjects-legend').innerText();
    assert.ok(legendText.includes('역사') && legendText.includes('정보') && legendText.includes('보건') && !legendText.includes('비교과 추가시수'), '14개 교과목 표시 및 비교과 추가시수 제거 확인');
    await page.click('#btn-master-more');
    const [blankDl] = await Promise.all([
      page.waitForEvent('download'),
      page.click('#btn-download-blank-form')
    ]);
    assert.ok(blankDl.suggestedFilename().endsWith('.xlsx'), '공용 빈 양식 .xlsx가 다운로드되어야 함');

    // Google 계정 권한 관리 표 추가 및 저장 검증 (⚙ 관리 -> 사용자)
    await page.click('button[data-tab="admin"]');
    await page.click('#admin-subnav [data-admin-sec="users"]');
    await page.waitForSelector('#master-users-body tr');
    await page.fill('#add-u-email', 'newteacher@hanbit.ms.kr');
    await page.click('#btn-add-user');
    await page.click('#btn-save-users');
    await page.waitForFunction(() => {
      return document.getElementById('master-users-body').innerText.includes('newteacher@hanbit.ms.kr');
    });

    // 4. ②단계 33고정 배분 후보 · ⑧단계 시간표 만들기 · 창체 고정 칸(수 6·7) · 정기고사 감독 배정 UI 검증
    console.log('4. ② 33고정 배분 후보 · ⑧ 시간표 만들기 · 창체 고정 칸(수 6·7) · 정기고사 감독 배정 UI 검증...');
    await page.evaluate(() => {
      const raw = localStorage.getItem('school_timetable_demo_state_v1');
      if (raw) {
        const st = JSON.parse(raw);
        if (Array.isArray(st.workflowSteps)) {
          st.workflowSteps.forEach(s => { s.status = s.stepNo <= 1 ? 'confirmed' : 'in_progress'; });
          localStorage.setItem('school_timetable_demo_state_v1', JSON.stringify(st));
        }
      }
    });
    await page.reload({ waitUntil: 'networkidle' });
    await page.click('button[data-tab="wizard"]');
    await page.click('[data-wizard-tab="2"]');
    await page.waitForSelector('#semester-plan-card:not(.hidden)');
    await page.click('#btn-gen-fixed33');
    await page.waitForFunction(() => {
      const box = document.getElementById('fixed33-candidates-box');
      return box && box.innerText.includes('가능한 조합') && box.innerText.includes('교체');
    });
    // 다른 방식 보기(16+1)
    await page.click('#btn-toggle-multi-pattern');
    await page.click('#btn-gen-semester-plan');
    await page.waitForFunction(() => {
      const el = document.getElementById('plan-qr-summary');
      return el && el.innerText.includes('유동 칸 R = 6') && el.innerText.includes('102');
    });
    await saveStepShot(2);

    await page.click('[data-wizard-tab="8"]');
    await page.waitForSelector('#sa-generator-card');
    await page.click('#btn-preset-wed7');
    await page.click('#btn-save-fixed-slots');
    await page.waitForFunction(() => {
      const w = document.getElementById('fixed-slots-warnings');
      return w && !w.classList.contains('hidden') && w.innerText.includes('11시간 남음');
    });
    await page.click('#btn-run-sa');
    await page.waitForFunction(() => {
      return document.getElementById('sa-result-box').innerText.includes('같은 시간에 두 반에 들어가는 교사');
    });
    await page.waitForSelector('#sa-preview-wrap:not(.hidden)');
    const saPreviewRows = await page.locator('#sa-preview-body tr').count();
    assert.strictEqual(saPreviewRows, 7, '자동 생성 미리보기 시간표 7교시 행이 렌더링되어야 함');
    const wed6Text = await page.locator('#sa-preview-body tr').nth(5).locator('td').nth(3).innerText();
    const wed7Text = await page.locator('#sa-preview-body tr').nth(6).locator('td').nth(3).innerText();
    assert.ok(wed6Text.includes('창체') && wed7Text.includes('창체'), '미리보기 수요일 6·7교시가 창체로 잠겨야 함');
    await saveStepShot(8);
    const saText = await page.locator('#sa-result-box').innerText();
    console.log('   시간표 만들기 결과:', saText.replace(/\n/g, ' | '));

    await page.click('[data-wizard-tab="9"]');
    await page.waitForSelector('#btn-step9-open-review');
    await saveStepShot(9);
    await page.click('[data-wizard-tab="10"]');
    await page.waitForSelector('#btn-step10-snapshot');
    await saveStepShot(10);

    await page.click('[data-wizard-tab="8"]');
    await page.click('#btn-run-sa');
    await page.waitForSelector('#sa-preview-wrap:not(.hidden)');

    // 기초 시간표에 반영 클릭 시 주간 시간표 탭으로 자동 이동 및 반영 확인
    const beforeApplyGrid = await page.locator('#staff-timetable-body').innerText();
    await page.click('#btn-apply-sa');
    await page.waitForSelector('#panel-timetable:not(.hidden)');
    const afterApplyGrid = await page.locator('#staff-timetable-body').innerText();
    assert.notStrictEqual(afterApplyGrid, beforeApplyGrid, '기초 시간표 반영 후 주간 시간표가 갱신되어야 함');

    // ⚙ 관리 -> 시험·감독 탭으로 이동
    await page.click('button[data-tab="admin"]');
    await page.click('#admin-subnav [data-admin-sec="exams"]');

    // 시험 시간표 엑셀 양식(.xlsx) 다운로드 및 업로드 반영 확인
    const [examDl] = await Promise.all([
      page.waitForEvent('download'),
      page.click('#btn-download-exam-excel')
    ]);
    assert.ok(examDl.suggestedFilename().endsWith('.xlsx'), '시험시간표 .xlsx 양식이 다운로드되어야 함');
    await page.setInputFiles('#input-upload-exam-excel', await examDl.path());
    await page.waitForFunction(() => {
      return document.body.innerText.includes('업로드 반영했습니다');
    });

    // 시험 시간표 칩 확인 및 규칙 기반 감독 배정 실행 (일자별 격자 표 확인)
    await page.waitForSelector('#exam-schedule-chips .badge');
    await page.click('#btn-assign-proctors');
    await page.waitForSelector('#proctor-grid-controls:not(.hidden)');
    await page.waitForSelector('#proctor-result-body tr');
    const proctorRows = await page.locator('#proctor-result-body tr').count();
    assert.ok(proctorRows >= 4, '일자별 감독시간표 격자 행이 렌더링되어야 함');
    const proctorSummary = await page.locator('#proctor-summary-box').innerText();
    assert.ok(proctorSummary.includes('교사별 감독 횟수'), '교사별 감독 횟수 요약이 표시되어야 함');
    // 1-1반 행에서 국어 시험에 김민수(국어/1-1담임)가 배제되었는지 확인
    const row11Text = await page.locator('#proctor-result-body tr').first().innerText();
    assert.ok(!row11Text.includes('김민수'), '1-1반 1교시 국어 시험에 국어/담임 김민수는 배제되어야 함');
    // 감독시간표 .hwpx 및 .xlsx 다운로드 확인
    const [pHwpxDl] = await Promise.all([
      page.waitForEvent('download'),
      page.click('#btn-download-proctor-hwpx')
    ]);
    assert.ok(pHwpxDl.suggestedFilename().endsWith('.hwpx'));
    const [pXlsxDl] = await Promise.all([
      page.waitForEvent('download'),
      page.click('#btn-download-proctor-xlsx')
    ]);
    assert.ok(pXlsxDl.suggestedFilename().endsWith('.xlsx'));

    await page.click('button[data-tab="review"]');
    await page.waitForSelector('#review-summary-tbody tr');
    await page.click('#btn-rev-confirm');
    await page.waitForFunction(() => {
      const b = document.getElementById('review-confirm-status-badge');
      return b && b.innerText.includes('확인 1');
    });
    if (process.env.FINAL_REVIEW_SCREENSHOT) {
      await page.screenshot({ path: process.env.FINAL_REVIEW_SCREENSHOT, fullPage: true });
    }

    // 5. ⚙ 관리 -> 시수 현황 & 학기 이수 검토 & 감사로그 확인
    console.log('5. 시수 현황 & 학기 이수 검토 & 부족 해결방안 제안 검증...');
    await page.click('button[data-tab="admin"]');
    await page.click('#admin-subnav [data-admin-sec="hours"]');
    await page.waitForSelector('#semester-audit-body tr');
    const semAuditRows = await page.locator('#semester-audit-body tr').count();
    assert.strictEqual(semAuditRows, 47, '전체 47개 편제 기반 교과 배정 시수 검토 행이 렌더링되어야 함');

    // 첫 번째 과목 목표 시수를 90으로 올려 부족(SHORT) 유도 후 시수 검토 실행 -> 해결 방안 제안 표시 확인
    await page.locator('#semester-audit-body input[data-target-assign]').first().fill('90');
    await page.click('#btn-run-semester-audit');
    await page.waitForSelector('#semester-remedies-box .change-item');
    const remedyText = await page.locator('#semester-remedies-box').innerText();
    assert.ok(remedyText.includes('부족') && remedyText.includes('보강'), '부족 과목 해결 방안이 제안되어야 함');

    const teacherHoursRows = await page.locator('#teacher-hours-body tr').count();
    assert.strictEqual(teacherHoursRows, 8, '교사 8명의 시수 행이 렌더링되어야 함');
    const auditLogRows = await page.locator('#audit-logs-body tr').count();
    assert.ok(auditLogRows >= 3, '감사 로그가 렌더링되어야 함');

    assert.strictEqual(staffErrors.length, 0, 'staff 페이지 콘솔/런타임 에러 발생: ' + staffErrors.join('; '));

    // 6. 학생용 앱 (student) 검증 (동일 context의 localStorage 공유로 방금 반영된 변경도 확인 가능)
    console.log('6. 학생용 앱(student) 접속 및 학급 전환/시간표/시험 일정 검증...');
    const studentPage = await context.newPage();
    studentPage.on('pageerror', (err) => studentErrors.push('pageerror: ' + err.message));
    studentPage.on('console', (msg) => {
      if (msg.type() === 'error') studentErrors.push('console.error: ' + msg.text());
    });

    await studentPage.goto(`${baseUrl}/student/`, { waitUntil: 'networkidle' });
    await studentPage.waitForSelector('#student-timetable-body tr');
    const studentRows = await studentPage.locator('#student-timetable-body tr').count();
    assert.strictEqual(studentRows, 7, '학생용 시간표 7교시 행이 렌더링되어야 함');

    // 2-1 반으로 전환해 방금 applied 된 보강이 반영되어 있는지 확인 (targetWed가 다음 주이면 다음 주 이동)
    await studentPage.selectOption('#student-class-select', '2-1');
    let studentText = await studentPage.locator('#student-timetable-body').innerText();
    if (!studentText.includes('[보강반영]') && !studentText.includes('체육(보강)')) {
      await studentPage.click('#btn-next-week');
      studentText = await studentPage.locator('#student-timetable-body').innerText();
    }
    assert.ok(studentText.includes('[보강반영]') || studentText.includes('체육(보강)'), '학생용 2-1 시간표에 applied 보강이 반영되어야 함');

    const examCount = await studentPage.locator('#student-exam-list .change-item').count();
    assert.ok(examCount >= 2, '학생용 정기고사 일정이 렌더링되어야 함');

    assert.strictEqual(studentErrors.length, 0, 'student 페이지 콘솔/런타임 에러 발생: ' + studentErrors.join('; '));

    console.log('\n[PASS] Playwright 실제 브라우저 E2E 검증 완료 (staff + student 콘솔 에러 0건)!');
  } finally {
    await browser.close();
    server.close();
  }
}

runE2E().catch((err) => {
  console.error('[FAIL] E2E 검증 실패:', err);
  process.exit(1);
});
