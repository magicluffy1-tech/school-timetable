const assert = require('assert');
const Shared = require('../src/shared.js');
const Core = require('../src/core.js');
const Common = require('../src/common.js');
const Hwpx = require('../src/hwpx.js');
const ExcelIO = require('../src/excel_io.js');
const TT17 = require('../src/tt17.js');
const TC = require('../src/tc.js');

async function run() {
  console.log('1. 소규모 중학교 샘플 데이터 정합성 검증...');
  const state = Common.createSampleState('2026-12-08T01:00:00.000Z');
  const baseCheck = Core.verifyBaseTimetable(state.baseTimetable, state.teachers, state.classes);
  assert.strictEqual(baseCheck.ok, true, '샘플 기초 시간표 충돌: ' + JSON.stringify(baseCheck.conflicts));
  // 모든 초기 샘플 변경 건(C1, C2, C3)이 validateChange를 통과해야 함
  state.changes.forEach(ch => {
    const cleanState = Object.assign({}, state, {
      changes: state.changes.filter(c => c.status === 'applied' && c.id !== ch.id)
    });
    const v = Shared.validateChange(cleanState, ch);
    assert.strictEqual(v.ok, true, `샘플 변경 건 ${ch.id} 충돌: ` + v.errors.join(' '));
  });

  // 권한 검증: 일반 교사(role: 'teacher')가 관리자 결재 액션 호출 시 FORBIDDEN 차단
  const forbiddenRes = Shared.mutate(
    state,
    { action: 'approveAndApply', id: 'C2', expectedVersion: 2 },
    { actorEmail: 'math@hanbit.ms.kr', role: 'teacher', teacherId: 'T02', nowIso: '2026-12-08T01:01:00.000Z' }
  );
  assert.strictEqual(forbiddenRes.ok, false);
  assert.strictEqual(forbiddenRes.errorCode, 'FORBIDDEN');

  console.log('2. 4단계 상태 전이 (request -> accept -> approve -> apply) 및 publicView 노출 검증...');
  // 2026-12-10(목) 1-1반 2교시(T01 국어) <-> 5교시(T04 사회) 교체 신청
  const reqRes = Shared.mutate(
    state,
    {
      action: 'request',
      change: {
        type: 'swap',
        reasonType: 'trip',
        reason: '연수 출장',
        requesterId: 'T01',
        partnerId: 'T04',
        items: [
          { date: '2026-12-10', period: 2, classId: '1-1', assignId: 'A104', teacherId: 'T04', subject: '사회' },
          { date: '2026-12-10', period: 5, classId: '1-1', assignId: 'A101', teacherId: 'T01', subject: '국어' }
        ]
      }
    },
    { actorEmail: 'admin@hanbit.ms.kr', nowIso: '2026-12-09T09:00:00.000Z' }
  );
  assert.strictEqual(reqRes.ok, true, reqRes.error);
  const cid = reqRes.change.id;

  // requested 상태에서는 publicView에 반영되지 않아야 함
  let pub = Shared.publicView(reqRes.state);
  assert.strictEqual(pub.changes.some(c => c.id === cid), false);

  const accRes = Shared.mutate(reqRes.state, { action: 'accept', id: cid, expectedVersion: 1 }, { actorEmail: 'soc@hanbit.ms.kr', role: 'teacher', teacherId: 'T04', nowIso: '2026-12-09T09:05:00.000Z' });
  assert.strictEqual(accRes.ok, true);
  assert.strictEqual(accRes.change.status, 'accepted');

  // 낙관적 잠금(version 불일치) 테스트
  const conflictRes = Shared.mutate(accRes.state, { action: 'approve', id: cid, expectedVersion: 1 }, { actorEmail: 'admin@hanbit.ms.kr', role: 'admin', nowIso: '2026-12-09T09:10:00.000Z' });
  assert.strictEqual(conflictRes.ok, false);
  assert.strictEqual(conflictRes.errorCode, 'CONFLICT_ERROR');

  const appRes = Shared.mutate(accRes.state, { action: 'approve', id: cid, expectedVersion: 2 }, { actorEmail: 'admin@hanbit.ms.kr', role: 'admin', nowIso: '2026-12-09T09:10:00.000Z' });
  assert.strictEqual(appRes.ok, true);
  assert.strictEqual(appRes.change.status, 'approved');

  const applyRes = Shared.mutate(appRes.state, { action: 'apply', id: cid, expectedVersion: 3 }, { actorEmail: 'admin@hanbit.ms.kr', role: 'admin', nowIso: '2026-12-09T09:11:00.000Z' });
  assert.strictEqual(applyRes.ok, true);
  assert.strictEqual(applyRes.change.status, 'applied');

  pub = Shared.publicView(applyRes.state);
  assert.strictEqual(pub.changes.some(c => c.id === cid), true);
  const thuCells = Shared.computeDayCells(pub, '2026-12-10');
  assert.strictEqual(thuCells['1-1__2'].teacherId, 'T04');
  assert.strictEqual(thuCells['1-1__5'].teacherId, 'T01');

  console.log('3. 원복 처리 (cancelChange) 검증...');
  const cancelRes = Shared.mutate(applyRes.state, { action: 'cancelChange', id: cid, expectedVersion: 4 }, { actorEmail: 'admin@hanbit.ms.kr', role: 'admin', nowIso: '2026-12-09T09:15:00.000Z' });
  assert.strictEqual(cancelRes.ok, true);
  assert.strictEqual(cancelRes.change.status, 'cancelled');
  const revertedCells = Shared.computeDayCells(Shared.publicView(cancelRes.state), '2026-12-10');
  assert.strictEqual(revertedCells['1-1__2'].teacherId, 'T01');
  assert.strictEqual(revertedCells['1-1__5'].teacherId, 'T04');

  console.log('4. 교사 동시간대 중복 배정 차단 검증...');
  // 목요일 1교시에 2-1반은 T01(국어), 3-1반은 T04(사회) 수업 중. 1-1반 1교시에 T01을 넣으면 중복!
  const dupRes = Shared.mutate(
    cancelRes.state,
    {
      action: 'request',
      change: {
        type: 'sub',
        reasonType: 'leave',
        reason: '중복 테스트',
        requesterId: 'T05',
        partnerId: 'T01',
        items: [
          { date: '2026-12-10', period: 1, classId: '1-1', assignId: 'A101', teacherId: 'T01', subject: '국어' }
        ]
      }
    },
    { actorEmail: 'sci@hanbit.ms.kr', nowIso: '2026-12-09T09:00:00.000Z' }
  );
  assert.strictEqual(dupRes.ok, false);
  assert.strictEqual(dupRes.errorCode, 'VALIDATION_ERROR');

  console.log('5. 수업 시작 20분 전 자동 만료 검증...');
  const expState = Common.createSampleState('2026-12-08T01:00:00.000Z');
  const expiredIds = Shared.expireOverdueChanges(expState, '2099-01-01T00:00:00.000Z');
  assert.ok(expiredIds.includes('C3'), 'C3가 자동 만료되어야 함');
  const c3 = expState.changes.find(c => c.id === 'C3');
  assert.strictEqual(c3.status, 'rejected');

  console.log('6. 관리자 긴급 대리 승인 및 자습 감독 전환 검증...');
  const proxyState = Common.createSampleState('2026-12-08T01:00:00.000Z');
  const proxyRes = Shared.mutate(
    proxyState,
    { action: 'convertToStudy', id: 'C3', supervisorId: 'T06', expectedVersion: 1 },
    { actorEmail: 'admin@hanbit.ms.kr', role: 'admin', nowIso: '2026-12-08T01:01:00.000Z' }
  );
  assert.strictEqual(proxyRes.ok, true, proxyRes.error);
  assert.strictEqual(proxyRes.change.type, 'study');
  assert.strictEqual(proxyRes.change.status, 'applied');

  console.log('7. 담금질 기법(SA) 자동 생성 & 고정 블록/2연강/순회일 제약 검증...');
  const lockedSlots = state.baseTimetable.filter(s => s.locked);
  const saRes = Core.generateTimetableSA({
    teachers: state.teachers,
    classes: state.classes,
    assignments: state.assignments,
    lockedSlots: lockedSlots,
    maxIterations: 4000
  });
  assert.strictEqual(saRes.evaluation.breakdown.teacherConflictCount, 0, 'SA 결과 교사 중복 0건이어야 함');
  assert.strictEqual(saRes.evaluation.breakdown.unavailableCount, 0, 'SA 결과 순회일 위반 0건이어야 함');

  // 고정 블록 유지 확인
  const saLocked = saRes.baseTimetable.filter(s => s.locked);
  assert.strictEqual(saLocked.length, lockedSlots.length, '고정 블록 수 유지 확인');

  console.log('8. 정기고사 감독관 자동 배정 및 시수 계산 검증...');
  const procRes = Core.assignExamProctors(state.exams, state.teachers, state.classes);
  assert.strictEqual(procRes.assignments.length, 4);
  procRes.assignments.forEach(a => assert.ok(a.proctorId, '모든 시험에 감독관이 배정되어야 함'));

  const hours = Core.calculateTeacherHours(state);
  assert.strictEqual(hours.length, state.teachers.length);

  console.log('9. 시간표 기반 교체 가능 슬롯 탐색 & 당일/이일 교체 판별 & HWPX 생성 검증...');
  const week = Common.getWeekDates(new Date('2026-12-08T01:00:00.000Z'));
  const thuDate = week[3].dateStr; // 목요일
  const swappable = Core.findSwappableSlots(state, thuDate, 2, '1-1', week);
  // 목요일 2교시(T01 국어)는 목요일 5교시(T04 사회)와 당일 교체 가능해야 함
  assert.strictEqual(swappable[thuDate + '__5'].swappable, true);
  assert.strictEqual(swappable[thuDate + '__5'].isSameDay, true);
  // 창체 고정 블록(월 7교시)은 교체 불가여야 함
  assert.strictEqual(swappable[week[0].dateStr + '__7'].swappable, false);

  assert.strictEqual(Core.isSameDaySwap({
    type: 'swap',
    items: [{ date: thuDate }, { date: thuDate }],
    orig: [{ date: thuDate }, { date: thuDate }]
  }), true);
  assert.strictEqual(Core.isSameDaySwap({
    type: 'swap',
    items: [{ date: thuDate }, { date: week[4].dateStr }],
    orig: [{ date: thuDate }, { date: week[4].dateStr }]
  }), false);

  const hwpxBytes = Hwpx.buildHwpxBytes({
    title: '테스트 결보강 계획서',
    schoolName: '한빛중학교',
    docDate: '2026-12-08',
    drafter: '김민수',
    approvalLine: ['담당', '교무부장', '교감', '교장'],
    rows: [{
      typeLabel: '수업교체',
      origTime: '2026-12-10 2교시',
      newTime: '2026-12-11 1교시',
      classId: '1-1',
      origInfo: '국어 (김민수)',
      newInfo: '체육 (강하늘)',
      reason: '연수 출장'
    }],
    note: '테스트'
  });
  // ZIP 시그니처 'PK\x03\x04' 및 OWPML 상대경로(header.xml, section0.xml) 확인
  assert.strictEqual(hwpxBytes[0], 0x50);
  assert.strictEqual(hwpxBytes[1], 0x4B);
  assert.strictEqual(hwpxBytes[2], 0x03);
  assert.strictEqual(hwpxBytes[3], 0x04);
  const hwpxEntries = await ExcelIO.unzipEntries(hwpxBytes);
  const contentHpfText = Buffer.from(hwpxEntries['Contents/content.hpf']).toString('utf8');
  assert.ok(contentHpfText.includes('href="Contents/header.xml"'), 'content.hpf는 패키지 루트 기준 Contents/header.xml을 참조해야 함');
  assert.ok(contentHpfText.includes('href="Contents/section0.xml"'), 'content.hpf는 패키지 루트 기준 Contents/section0.xml을 참조해야 함');
  assert.ok(hwpxEntries['version.xml'] && hwpxEntries['settings.xml'], 'version.xml과 settings.xml이 포함되어야 함');
  const headerXmlText = Buffer.from(hwpxEntries['Contents/header.xml']).toString('utf8');
  assert.ok(headerXmlText.includes('lang="LATIN"') && headerXmlText.includes('lang="HANGUL"'), '7개 언어 fontface가 모두 정의되어야 함');
  assert.ok(headerXmlText.indexOf('<hh:tabProperties') < headerXmlText.indexOf('<hh:paraProperties'), 'XSD 순서상 tabProperties는 paraProperties 앞에 위치해야 함');
  assert.ok(headerXmlText.includes('<hh:ratio ') && headerXmlText.includes('<hh:margin>'), 'charPr/paraPr 필수 하위 요소가 포함되어야 함');
  assert.ok(headerXmlText.includes('<hh:numberings ') && headerXmlText.includes('<hh:compatibleDocument '), 'numberings와 compatibleDocument가 포함되어야 함');
  const sectionXmlText = Buffer.from(hwpxEntries['Contents/section0.xml']).toString('utf8');
  assert.ok(sectionXmlText.includes('<hp:inMargin') && sectionXmlText.includes('<hp:pageBorderFill'), '표 inMargin과 pageBorderFill이 포함되어야 함');
  assert.ok(sectionXmlText.includes('<hp:colPr '), '필수 다단 정의 hp:colPr이 포함되어야 함');
  assert.ok(hwpxEntries['Preview/PrvText.txt'] && hwpxEntries['META-INF/container.rdf'], 'PrvText.txt와 container.rdf가 포함되어야 함');

  console.log('10. 학기 전체(95일 기준) 누적 시수 검토 및 부족 과목 해결 방안 제안 검증...');
  const semState = Common.createSampleState('2026-12-08T01:00:00.000Z');
  // 1-1 영어(A103) 목표 시수를 높게 설정해 의도적으로 시수 부족(SHORT) 유도
  const a103 = semState.assignments.find(a => a.id === 'A103');
  a103.targetSemesterHours = 85;
  const auditRes = Core.auditSemesterHours(semState, '2026-12-08');
  assert.ok(auditRes.totalSchoolDays >= 85, '학기 수업일수가 계산되어야 함');
  const engRow = auditRes.rows.find(r => r.assignId === 'A103');
  assert.strictEqual(engRow.status, 'SHORT', '목표 시수 미달 과목은 SHORT 판정이어야 함');

  // 1-1반에 여유 시수(SURPLUS) 과목이 있을 때 해결 방안 제안 확인
  const remedies = Core.suggestHoursRemedies(semState, auditRes, '2026-12-08');
  assert.ok(remedies.length >= 1, '부족 과목 해결 방안이 반환되어야 함');
  assert.ok(remedies[0].suggestions.length >= 1, '구체적인 보강/교체 슬롯이 1개 이상 제안되어야 함');

  console.log('11. 수업 배정별 필수 배제 조건(excludedSlots) 비용 반영 검증...');
  const exclAssign = [{ id: 'A105', excludedSlots: ['월-1'], excludeReason: '실험실 점검' }];
  assert.strictEqual(Core.isAssignmentExcluded(exclAssign[0], '월', 1), true);
  assert.strictEqual(Core.isAssignmentExcluded(exclAssign[0], '화', 1), false);

  console.log('12. 기초자료 엑셀(.xlsx) 양식 생성·파싱 및 병합 반영 검증...');
  const xlsxBytes = ExcelIO.buildTemplateXlsxBytes(state);
  assert.strictEqual(xlsxBytes[0], 0x50);
  assert.strictEqual(xlsxBytes[1], 0x4B);
  const parsedRows = await ExcelIO.parseRowsFromBuffer(xlsxBytes, 'template.xlsx');
  const rowObjs = ExcelIO.rowsToObjects(parsedRows);
  assert.strictEqual(rowObjs.length, state.teachers.length, '모든 교사 행이 엑셀로 생성·파싱되어야 함');
  // 1학년 시수 수정 후 병합 테스트
  rowObjs[0]['1학년_반당시수'] = '6';
  rowObjs[0]['과목배제시간'] = '금-7';
  rowObjs[0]['배제사유'] = '교무회의';
  const merged = ExcelIO.mergeImportedRowsIntoState(state, [rowObjs[0]]);
  const updatedA101 = merged.assignments.find(a => a.teacherId === 'T01' && a.classId === '1-1');
  assert.strictEqual(updatedA101.weeklyHours, 6);
  assert.deepStrictEqual(updatedA101.excludedSlots, ['금-7']);

  console.log('13. 교사별 개별 양식(.xlsx) 일괄 ZIP 및 1명씩 순차 누적 반영 검증...');
  const zipBytes = ExcelIO.buildAllTeachersZipBytes(state);
  const zipFiles = await ExcelIO.unzipEntries(zipBytes);
  const zipKeys = Object.keys(zipFiles);
  assert.strictEqual(zipKeys.length, state.teachers.length, 'ZIP 안에 교사 수만큼 개별 .xlsx 파일이 있어야 함');
  // 첫 번째 교사 파일에는 본인 1행만 들어있어야 함
  const oneRows = ExcelIO.rowsToObjects(await ExcelIO.parseRowsFromBuffer(zipFiles[zipKeys[0]], zipKeys[0]));
  assert.strictEqual(oneRows.length, 1, '개별 교사 파일에는 본인 1행만 포함되어야 함');
  // T01만 수정 업로드 후, T02만 수정 업로드해도 T01 수정값이 유지되는지 확인
  oneRows[0]['1학년_반당시수'] = '5';
  const m1 = ExcelIO.mergeImportedRowsIntoState(state, oneRows);
  const stateAfterT01 = Object.assign({}, state, { teachers: m1.teachers, assignments: m1.assignments });
  const twoRows = ExcelIO.rowsToObjects(await ExcelIO.parseRowsFromBuffer(zipFiles[zipKeys[1]], zipKeys[1]));
  twoRows[0]['2학년_반당시수'] = '5';
  const m2 = ExcelIO.mergeImportedRowsIntoState(stateAfterT01, twoRows);
  assert.strictEqual(m2.assignments.find(a => a.teacherId === 'T01' && a.classId === '1-1').weeklyHours, 5);
  assert.strictEqual(m2.assignments.find(a => a.teacherId === 'T02' && a.classId === '2-1').weeklyHours, 5);

  console.log('14. 학교 규모(대규모 10반/소규모 1반)·창체/스포츠 추가시수 미가산(F3) 검증...');
  // F3: 창체·스포츠 추가시수는 주 33칸 밖으로 별도 가산하지 않음 -> subjectHours만 반영
  const smallLoad = Core.computeTeacherPlannedLoad({
    id: 'T99',
    gradePlan: {
      1: { classCount: 1, hoursPerClass: 3 },
      2: { classCount: 1, hoursPerClass: 4 },
      3: { classCount: 1, hoursPerClass: 4 }
    },
    extraCreativeHours: 2,
    extraSportsHours: 1
  }, [], 95);
  assert.strictEqual(smallLoad.subjectHours, 11);
  assert.strictEqual(smallLoad.extraHours, 0);
  assert.strictEqual(smallLoad.weeklyTotal, 11);
  assert.strictEqual(smallLoad.semesterTotalHours, 209);

  // 대규모 학교(1학년 10반)에서 국어 A교사(1~5반 × 5시수) & 국어 B교사(6~10반 × 5시수) 분담 배정 + 중복 검증
  const largeClasses = Core.buildClassesFromGradeCounts({ 1: 10, 2: 0, 3: 0 });
  assert.strictEqual(largeClasses.length, 10);
  const largeState = Object.assign({}, state, { classes: largeClasses, assignments: [] });
  const largeMerge = ExcelIO.mergeImportedRowsIntoState(largeState, [
    {
      '교사ID': 'T01',
      '교사명': '국어A',
      '담당과목': '국어',
      '1학년_담당반': '1~5',
      '1학년_반당시수': '5',
      '창체_추가시수': '1',
      '스포츠_추가시수': '0'
    },
    {
      '교사ID': 'T09',
      '교사명': '국어B',
      '담당과목': '국어',
      '1학년_담당반': '6,7,8,9,10',
      '1학년_반당시수': '5',
      '창체_추가시수': '0',
      '스포츠_추가시수': '0'
    }
  ]);
  const t01Assigns = largeMerge.assignments.filter(a => a.teacherId === 'T01').map(a => a.classId);
  const t09Assigns = largeMerge.assignments.filter(a => a.teacherId === 'T09').map(a => a.classId);
  assert.deepStrictEqual(t01Assigns, ['1-1', '1-2', '1-3', '1-4', '1-5']);
  assert.deepStrictEqual(t09Assigns, ['1-6', '1-7', '1-8', '1-9', '1-10']);
  assert.strictEqual(largeMerge.teachers.find(t => t.id === 'T01').maxHours, 25, 'F3: 교과 25만 반영(추가시수 미가산)');
  assert.strictEqual(Core.detectAssignmentOverlaps(largeMerge.assignments, largeMerge.teachers).length, 0, '중복 배정 0건이어야 함');

  // 만약 B교사가 5반을 중복 선택하면 detectAssignmentOverlaps가 즉시 잡아내야 함
  const overlapAssigns = largeMerge.assignments.concat([{ classId: '1-5', subject: '국어', teacherId: 'T09' }]);
  assert.strictEqual(Core.detectAssignmentOverlaps(overlapAssigns, largeMerge.teachers).length, 1);

  console.log('15. 규칙 기반 정기고사 감독관 자동 배정 (동일과목/담임/제외교사/2인감독) 검증...');
  const ruleTeachers = state.teachers.map(t => {
    if (t.id === 'T02') return Object.assign({}, t, { homeroomClassId: '1-1' });
    return t;
  });
  const ruleRes = Core.assignExamProctors(state.exams, ruleTeachers, state.classes, {
    excludeSameSubject: true,
    excludeHomeroom: true,
    avoidConsecutivePeriods: true,
    proctorsPerRoom: 2,
    excludedTeacherIds: ['T06']
  });
  ruleRes.assignments.forEach(a => {
    // 감독 제외 교사(T06)는 배정되지 않아야 함
    assert.notStrictEqual(a.proctorId, 'T06');
    assert.notStrictEqual(a.subProctorId, 'T06');
    // 동일 과목 교사 배제 확인
    const mainT = ruleTeachers.find(t => t.id === a.proctorId);
    if (mainT) assert.notStrictEqual(mainT.subject, a.subject, '시험 과목 교사는 감독에서 배제되어야 함');
    // 1-1반에 담임 T02 배제 확인
    if (a.classId === '1-1') {
      assert.notStrictEqual(a.proctorId, 'T02', '담임 반은 감독에서 배제되어야 함');
      assert.notStrictEqual(a.subProctorId, 'T02', '담임 반은 부감독에서도 배제되어야 함');
    }
    // 2인 감독(정+부) 모두 배정 확인
    assert.ok(a.proctorId && a.subProctorId && a.proctorId !== a.subProctorId, '1실 2감독(서로 다른 2명)이 배정되어야 함');
  });

  console.log('16. 시험시간표 엑셀(.xlsx) 생성·파싱 및 자습 교시 시수 부족 교사 우선 배정 검증...');
  const examXlsx = ExcelIO.buildExamTemplateXlsxBytes(state);
  const parsedExamRows = ExcelIO.rowsToObjects(await ExcelIO.parseRowsFromBuffer(examXlsx, 'exam.xlsx'));
  assert.strictEqual(parsedExamRows.length, state.exams.length);
  const studyExams = ExcelIO.parseExamRowsToExams([
    { '시험명': '2학기 기말고사', '시험일자': '2026-12-18', '교시': '3', '학년': '1', '과목': '자습' }
  ]);
  const mockAudit = {
    rows: [
      { classId: '1-1', assignId: 'A103', subject: '영어', teacherId: 'T03', status: 'SHORT', delta: -3 }
    ]
  };
  const studyAssignRes = Core.assignExamProctors(studyExams, state.teachers, state.classes, {
    semesterAudit: mockAudit
  });
  assert.strictEqual(studyAssignRes.assignments[0].proctorId, 'T03', '자습 교시에 시수 부족 교사(T03)가 최우선 배정되어야 함');
  assert.strictEqual(studyAssignRes.assignments[0].isShortageMakeup, true);

  console.log('17. 우리학교 14개 교과/2개 비교과 코드표 & 공용 빈 양식 업로드(랜덤 ID·담임·기준시수 자동등록) 검증...');
  assert.strictEqual(Shared.SCHOOL_SUBJECTS.length, 14, '교과목은 14개여야 함');
  assert.strictEqual(Shared.EXTRA_SUBJECTS.length, 2, '비교과는 창체·스포츠 2개여야 함');
  assert.strictEqual(Shared.resolveSubjectCode('역사'), 'HIS');
  assert.strictEqual(Shared.resolveSubjectCode('정보'), 'INF');
  assert.strictEqual(Shared.resolveSubjectCode('보건'), 'HEA');
  assert.strictEqual(Shared.resolveSubjectCode('창체'), 'CRE');

  const blankBytes = ExcelIO.buildBlankTeacherFormXlsxBytes();
  const blankRows = ExcelIO.rowsToObjects(await ExcelIO.parseRowsFromBuffer(blankBytes, 'blank.xlsx'));
  // 예시 행은 자동 무시되어야 함
  const ignoreDemo = ExcelIO.mergeImportedRowsIntoState(state, blankRows);
  assert.strictEqual(ignoreDemo.summary.addedTeachers, 0, '예시 행은 신규 교사로 추가되지 않아야 함');

  // 교사가 ID 비워두고 직접 작성해 올린 경우: 랜덤 ID(T_HIS_xxxx), 담임반(1-1), 기준시수(교과+창체+스포츠) 자동 반영
  const selfFilled = ExcelIO.mergeImportedRowsIntoState(state, [{
    '교사ID': '',
    '교사명': '신규역사교사',
    '담당과목': '역사',
    '담임반': '1-1',
    '1학년_담당반': '1',
    '1학년_반당시수': '3',
    '2학년_담당반': '1',
    '2학년_반당시수': '3',
    '3학년_담당반': '',
    '3학년_반당시수': '0',
    '창체_추가시수': '2',
    '스포츠_추가시수': '1',
    '2연강여부(Y/N)': 'N',
    '출강불가(요일/교시)': '금'
  }]);
  const addedHis = selfFilled.teachers.find(t => t.name === '신규역사교사');
  assert.ok(addedHis, '신규 교사가 자동 등록되어야 함');
  assert.ok(/^T_HIS_[A-Z0-9]{4}$/.test(addedHis.id), '과목코드 기반 랜덤 ID(T_HIS_xxxx)가 자동 생성되어야 함: ' + addedHis.id);
  assert.strictEqual(addedHis.homeroomClassId, '1-1', '담임반이 자동 반영되어야 함');
  assert.strictEqual(addedHis.maxHours, 6, 'F3: 교과 6h만 기준시수에 반영(추가시수 미가산)');

  console.log('18. 요일별 6교시 제한(주 33시수) 및 동일 이름 교사 2과목 통합(동시간대 중복 차단) 검증...');
  const customDayPeriods = { '월': 7, '화': 6, '수': 7, '목': 7, '금': 6 }; // 합계 33
  const sumCustom = Object.values(customDayPeriods).reduce((a, b) => a + b, 0);
  assert.strictEqual(sumCustom, 33, '주간 운영 교시 합계는 33시수여야 함');
  const sa6Res = Core.generateTimetableSA({
    teachers: state.teachers,
    classes: state.classes,
    assignments: state.assignments,
    lockedSlots: state.baseTimetable.filter(s => s.locked && s.period <= customDayPeriods[s.dayOfWeek]),
    dayPeriods: customDayPeriods,
    maxIterations: 3000
  });
  const badPeriodSlots = sa6Res.baseTimetable.filter(s => s.period > customDayPeriods[s.dayOfWeek]);
  assert.strictEqual(badPeriodSlots.length, 0, '6교시로 지정된 화·금요일에는 7교시가 배정되지 않아야 함');

  // 이름이 같은 교사('최유진')가 기존 '사회' 외에 '역사'를 추가 업로드할 때 동일 teacherId로 통합 & 2과목 모두 유지
  const multiSubMerge = ExcelIO.mergeImportedRowsIntoState(state, [{
    '교사ID': '',
    '교사명': '최유진',
    '담당과목': '역사',
    '1학년_담당반': '1',
    '1학년_반당시수': '2',
    '2학년_담당반': '',
    '2학년_반당시수': '0',
    '3학년_담당반': '',
    '3학년_반당시수': '0'
  }]);
  const choiMatches = multiSubMerge.teachers.filter(t => t.name === '최유진');
  assert.strictEqual(choiMatches.length, 1, '이름이 같으면 같은 교사 1명으로 통합되어야 함');
  assert.ok(choiMatches[0].subject.includes('사회') && choiMatches[0].subject.includes('역사'), '2개 과목(사회/역사)이 모두 기록되어야 함');
  const choi11Assigns = multiSubMerge.assignments.filter(a => a.teacherId === choiMatches[0].id && a.classId === '1-1');
  assert.strictEqual(choi11Assigns.length, 2, '같은 반(1-1)에서 사회와 역사 2과목 배정이 덮어쓰이지 않고 모두 유지되어야 함');

  console.log('19. 동일 교사 다과목(사회+역사) 담당 시 같은 반·같은 날 배정 방지(SA) 검증...');
  // 최유진(T04)이 1-1반에서 사회(3h) + 역사(2h) = 총 5h(월~금 1일 1회씩 분산 가능)
  const saMultiSubRes = Core.generateTimetableSA({
    teachers: multiSubMerge.teachers,
    classes: state.classes,
    assignments: multiSubMerge.assignments,
    lockedSlots: state.baseTimetable.filter(s => s.locked),
    maxIterations: 4000
  });
  assert.strictEqual(
    saMultiSubRes.evaluation.breakdown.sameClassSameDayTeacherCount,
    0,
    '과목이 달라도 같은 반·같은 날 동일 교사가 2번 배정되지 않아야 함'
  );

  console.log('20. 보안·만료·고정블록·dayPeriods 회귀 검증 (자가수락/타인명의/만료승인/privateView/수금7교시차단)...');
  // (a) 본인 요청 자가 수락 차단 & 타인 명의 신청 차단 & 무관한 교사 반려 차단
  const selfAcc = Shared.mutate(state, { action: 'accept', id: 'C3', expectedVersion: 1 }, { actorEmail: 'sci@hanbit.ms.kr', role: 'teacher', teacherId: 'T05', nowIso: '2026-12-08T01:01:00.000Z' });
  assert.strictEqual(selfAcc.ok, false);
  assert.strictEqual(selfAcc.errorCode, 'FORBIDDEN');

  const otherRej = Shared.mutate(state, { action: 'reject', id: 'C3', expectedVersion: 1 }, { actorEmail: 'math@hanbit.ms.kr', role: 'teacher', teacherId: 'T02', nowIso: '2026-12-08T01:01:00.000Z' });
  assert.strictEqual(otherRej.ok, false);
  assert.strictEqual(otherRej.errorCode, 'FORBIDDEN');

  const spoofReq = Shared.mutate(state, {
    action: 'request',
    change: { type: 'sub', reasonType: 'leave', requesterId: 'T01', partnerId: 'T02', items: [{ date: '2026-12-10', period: 2, classId: '1-1', assignId: 'A102', teacherId: 'T02' }] }
  }, { actorEmail: 'pe@hanbit.ms.kr', role: 'teacher', teacherId: 'T06', nowIso: '2026-12-08T01:01:00.000Z' });
  assert.strictEqual(spoofReq.ok, false);
  assert.strictEqual(spoofReq.errorCode, 'FORBIDDEN');

  // (b) 만료된 accepted 건 관리자 승인 차단
  const lateApprove = Shared.mutate(state, { action: 'approveAndApply', id: 'C2', expectedVersion: 2 }, { actorEmail: 'admin@hanbit.ms.kr', role: 'admin', nowIso: '2099-01-01T00:00:00.000Z' });
  assert.strictEqual(lateApprove.ok, false);
  assert.strictEqual(lateApprove.errorCode, 'EXPIRED_PERIOD');

  // (c) privateView 일반 교사에게 타인 이메일 및 감사 로그 비노출
  const teacherPriv = Shared.privateView(state, { email: 'math@hanbit.ms.kr', role: 'teacher', teacherId: 'T02' });
  assert.strictEqual(teacherPriv.users.length, 1);
  assert.strictEqual(teacherPriv.users[0].email, 'math@hanbit.ms.kr');
  assert.strictEqual(teacherPriv.logs.length, 0);

  // (d) 시수 보충 제안이 dayPeriods(수·금 6교시)를 준수하여 7교시 제안 0건
  const remCheck = Core.suggestHoursRemedies(semState, auditRes, '2026-12-08');
  remCheck.forEach(rm => {
    rm.suggestions.forEach(s => {
      if (s.dayOfWeek === '수' || s.dayOfWeek === '금') {
        assert.ok(s.period <= 6, `수/금요일 보충 제안은 6교시 이하여야 함 (실제: ${s.dayOfWeek} ${s.period}교시)`);
      }
    });
  });

  // (e) 공용 빈 양식 전체 교체(replaceAll: true) 시 기존 교사·수업배정 완전 삭제 후 새 양식만 반영
  const replaceRows = [
    {
      '교사ID': '',
      '교사명': '홍길동',
      '담당과목': '국어',
      '담임반': '1-1',
      '1학년_담당반': '1-1',
      '1학년_반당시수': '4',
      '2학년_담당반': '',
      '2학년_반당시수': '0',
      '3학년_담당반': '',
      '3학년_반당시수': '0',
      '창체_추가시수': '1',
      '스포츠_추가시수': '0',
      '출강불가(요일/교시)': '',
      '2연강여부(Y/N)': 'N',
      '과목배제시간': '',
      '배제사유': ''
    }
  ];
  const replaced = ExcelIO.mergeImportedRowsIntoState(state, replaceRows, { replaceAll: true });
  assert.strictEqual(replaced.teachers.length, 1, '전체 교체 시 기존 교사는 모두 삭제되고 업로드된 교사만 남아야 함');
  assert.strictEqual(replaced.teachers[0].name, '홍길동');
  assert.strictEqual(replaced.assignments.length, 1, '전체 교체 시 기존 수업배정도 모두 삭제되고 새 배정만 남아야 함');
  assert.strictEqual(replaced.assignments[0].classId, '1-1');
  assert.strictEqual(replaced.assignments[0].weeklyHours, 4);

  console.log('21. F1 교육과정 편제(curriculum_2027.csv & 복붙) 파싱·검증 (SPEC 완료기준 1·2번)...');
  const fs = require('fs');
  const path = require('path');
  const csvPath = path.join(__dirname, '..', 'curriculum_2027.csv');
  const csvText = fs.readFileSync(csvPath, 'utf8');
  const curItems = ExcelIO.parseCurriculumText(csvText);
  assert.ok(curItems.length >= 80, 'curriculum_2027.csv 전체 편제 행 파싱');
  const valRes = ExcelIO.validateCurriculum(curItems);
  // SPEC 완료 기준 1: 6개 학기 모두 합계 561 / 주 33
  assert.strictEqual(valRes.semesters.length, 6, '6개 학기(1~3학년 1·2학기) 집계');
  assert.strictEqual(valRes.summary.all561Ok, true, '6개 학기 모두 561시간이어야 함');
  valRes.semesters.forEach(s => {
    assert.strictEqual(s.totalSemesterHours, 561, `${s.grade}학년 ${s.semester}학기 합계 561`);
    assert.strictEqual(s.totalWeeklyHours, 33, `${s.grade}학년 ${s.semester}학기 주당 33`);
  });
  // SPEC 완료 기준 2: 경고 대상은 2학년 1학기 8개 항목뿐
  assert.strictEqual(valRes.warnings.length, 8, '17 비배수 경고는 정확히 8건이어야 함');
  const expectedWarnKeys = [
    '국어:64', '역사:48', '도덕:32', '수학:64', '과학:64', '기술·가정:48', '영어:48', '창체:40'
  ].sort();
  const actualWarnKeys = valRes.warnings.map(w => {
    assert.strictEqual(w.grade, 2);
    assert.strictEqual(w.semester, 1);
    return w.subject + ':' + w.semesterHours;
  }).sort();
  assert.deepStrictEqual(actualWarnKeys, expectedWarnKeys, '경고 대상 8개 항목 일치');

  // 탭 구분 복붙 파싱 검증
  const tsvSample = '학년\t학기\t구분\t과목\t학기시수\t주당시수\t담당교과\t비고\n2\t1\t교과\t국어\t64\t3.76\t국어\t감축';
  const tsvParsed = ExcelIO.parseCurriculumText(tsvSample);
  assert.strictEqual(tsvParsed.length, 1);
  assert.strictEqual(tsvParsed[0].subject, '국어');
  assert.strictEqual(tsvParsed[0].semesterHours, 64);
  assert.strictEqual(tsvParsed[0].weeklyHours, 3.76);

  console.log('22. F2 학급수 동기화 · 교과별 수요 계산 · 특별실 경고 검증 (SPEC 완료기준 3번)...');
  const g1Demand = Core.calculateCurriculumDemand(curItems, { 1: 10, 2: 9, 3: 9 }, {
    semester: 2,
    grade: 1,
    defaultTeacherMaxHours: 18
  });
  assert.strictEqual(g1Demand.totalWeeklyHours, 330, '1학년 10반 2학기 총 수요 330');
  const subjMap = {};
  g1Demand.bySubject.forEach(r => { subjMap[r.subject] = r.totalHours; });
  assert.strictEqual(subjMap['국어'], 40);
  assert.strictEqual(subjMap['수학'], 40);
  assert.strictEqual(subjMap['사회'], 30);
  assert.strictEqual(subjMap['과학'], 30);
  assert.strictEqual(subjMap['영어'], 30);
  assert.strictEqual(subjMap['체육'], 30);
  assert.strictEqual(subjMap['창체'], 30);
  assert.strictEqual(subjMap['도덕'], 20);
  assert.strictEqual(subjMap['기술·가정'], 20);
  assert.strictEqual(subjMap['음악'], 20);
  assert.strictEqual(subjMap['인공지능과 문제해결'], 20);
  assert.strictEqual(subjMap['미술'], 10);
  assert.strictEqual(subjMap['보건'], 10);

  // 전체 학년(10/9/9반) 2학기에서 음악(20+9+9=38 > 33) 특별실 초과 경고 확인
  const allDemand = Core.calculateCurriculumDemand(curItems, { 1: 10, 2: 9, 3: 9 }, {
    semester: 2,
    grade: 'all',
    defaultTeacherMaxHours: 18,
    specialRooms: { '체육': 3, '음악': 1, '미술': 1, '과학': 2, '컴퓨터': 1 }
  });
  assert.ok(allDemand.specialRoomWarnings.some(w => w.roomKey === '음악'), '음악실 1실(33칸) 초과 경고 발생해야 함');

  // 학급 수 증감 동기화: 1학년 3반으로 늘렸다가 0반으로 줄일 때 사용 중인 1-1은 비활성 보존, 미사용 1-2/1-3은 삭제
  const expanded = Shared.syncClassesWithCounts(state, { 1: 3, 2: 1, 3: 1 });
  assert.strictEqual(expanded.classes.filter(c => c.grade === 1 && c.isActive !== false).length, 3);
  const shrunkState = Object.assign({}, state, { classes: expanded.classes });
  const shrunk = Shared.syncClassesWithCounts(shrunkState, { 1: 0, 2: 1, 3: 1 });
  assert.strictEqual(shrunk.warnings.length, 1, '사용 중인 1-1 비활성 경고 1건');
  const c11 = shrunk.classes.find(c => c.id === '1-1');
  assert.ok(c11 && c11.isActive === false, '사용 중인 1-1은 삭제되지 않고 비활성 처리되어야 함');
  assert.strictEqual(shrunk.classes.some(c => c.id === '1-2'), false, '미사용 1-2는 삭제되어야 함');

  console.log('23. 추가기능 1단계: 창체 고정 칸(수 6·7) + SA 31칸 생성 + 2-1 경고 검증 (SPEC 2-6 완료기준 1·2·3·5번)...');
  const wed7DayPeriods = { '월': 7, '화': 7, '수': 7, '목': 6, '금': 6 };
  const g1Cls = [{ id: '1-1', grade: 1, classNum: 1, roomName: '1학년 1반', isActive: true }];
  // 1학년 1학기: 교과 25 + 자유학기 6 = 31칸 + 수 6·7 창체 고정 2칸 = 33칸
  const g1s1Assigns = Core.buildCurriculumAssignmentsForGrade(curItems, 1, 1, g1Cls, state.teachers);
  const g1s1Total = g1s1Assigns.reduce((acc, a) => acc + a.weeklyHours, 0);
  assert.strictEqual(g1s1Total, 31, '1학년 1학기 31칸 구성 (교과 25 + 자유학기 6)');
  const sa11 = Core.generateTimetableSA({
    teachers: state.teachers,
    classes: g1Cls,
    assignments: g1s1Assigns,
    fixedSlots: Shared.DEFAULT_FIXED_SLOTS,
    semester: 1,
    dayPeriods: wed7DayPeriods,
    maxIterations: 500
  });
  assert.strictEqual(sa11.baseTimetable.length, 33, '1학년 1학기 전체 33칸 생성');
  const wed6 = sa11.baseTimetable.find(s => s.dayOfWeek === '수' && s.period === 6);
  const wed7 = sa11.baseTimetable.find(s => s.dayOfWeek === '수' && s.period === 7);
  assert.ok(wed6 && wed6.locked && wed6.subject === '창체', '수 6교시 창체 고정 잠금');
  assert.ok(wed7 && wed7.locked && wed7.subject === '창체', '수 7교시 창체 고정 잠금');

  // 1학년 2학기: 교과 30 + 스포츠클럽 1 = 31칸 + 수 6·7 창체 고정 2칸 = 33칸
  const g1s2Assigns = Core.buildCurriculumAssignmentsForGrade(curItems, 1, 2, g1Cls, state.teachers);
  const g1s2Total = g1s2Assigns.reduce((acc, a) => acc + a.weeklyHours, 0);
  assert.strictEqual(g1s2Total, 31, '1학년 2학기 31칸 구성 (교과 30 + 스포츠클럽 1)');
  assert.ok(g1s2Assigns.some(a => a.subject === '스포츠클럽' && a.weeklyHours === 1), '스포츠클럽 주 1칸 포함');

  // SPEC 2-6 완료기준 3: 교체 후보 및 validateChange에서 수 6·7교시 고정 칸 제외/차단
  const wedDate = '2026-12-09'; // 수요일
  const fixedCheckState = Object.assign({}, state, {
    classes: g1Cls,
    assignments: g1s1Assigns,
    baseTimetable: sa11.baseTimetable,
    changes: [],
    settings: Object.assign({}, state.settings, { dayPeriods: wed7DayPeriods })
  });
  const swapResFixed = Core.findSwappableSlots(fixedCheckState, wedDate, 1, '1-1', [
    { dateStr: '2026-12-07' }, { dateStr: '2026-12-08' }, { dateStr: wedDate }, { dateStr: '2026-12-10' }, { dateStr: '2026-12-11' }
  ]);
  assert.strictEqual(swapResFixed[wedDate + '__6'].swappable, false, '수 6교시 창체 고정 칸은 교체 불가');
  assert.strictEqual(swapResFixed[wedDate + '__7'].swappable, false, '수 7교시 창체 고정 칸은 교체 불가');
  const blockedReq = Shared.mutate(fixedCheckState, {
    action: 'request',
    change: {
      type: 'swap',
      reasonType: '연수',
      requesterId: wed6.teacherId !== 'NONE' ? wed6.teacherId : 'T01',
      items: [{ date: wedDate, period: 6, classId: '1-1', assignId: 'LOCKED_CREATIVE', teacherId: wed6.teacherId, subject: '창체' }]
    }
  }, { role: 'admin' });
  assert.strictEqual(blockedReq.ok, false, '고정 칸 교체 요청은 validateChange에서 차단되어야 함');

  // SPEC 2-6 완료기준 5: 2학년 1학기 창체 11시간 남음 경고 + 수6교시일 때 7교시 고정 불가 경고
  const g2s1Bal = Shared.validateCreativeFixedBalance(curItems, Shared.DEFAULT_FIXED_SLOTS, 2, 1);
  assert.ok(g2s1Bal && g2s1Bal.diff === 11 && g2s1Bal.warning.includes('11시간 남음'), '2학년 1학기 11시간 남음 경고');
  const dpWarns = Shared.validateFixedSlotsWithDayPeriods(Shared.DEFAULT_FIXED_SLOTS, { '월': 7, '화': 7, '수': 6, '목': 7, '금': 6 });
  assert.strictEqual(dpWarns.length, 1, '수요일 6교시 설정 시 수 7교시 고정 불가 경고');

  console.log('24. 한글(.hwpx) 편제표(표준표 & 학년·학기 교차표) 파싱 검증...');
  // Hwpx 모듈의 buildHwpxBytes 또는 직접 ZIP으로 section0.xml 생성
  const makeMiniHwpxBytes = (secXml) => {
    const enc = new TextEncoder();
    const nameBytes = enc.encode('Contents/section0.xml');
    const dataBytes = enc.encode(secXml);
    const local = new Uint8Array(30 + nameBytes.length + dataBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    local.set(nameBytes, 30);
    local.set(dataBytes, 30 + nameBytes.length);
    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cd.set(nameBytes, 46);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, 1, true);
    ev.setUint16(10, 1, true);
    ev.setUint32(12, cd.length, true);
    ev.setUint32(16, local.length, true);
    const out = new Uint8Array(local.length + cd.length + eocd.length);
    out.set(local, 0);
    out.set(cd, local.length);
    out.set(eocd, local.length + cd.length);
    return out;
  };
  const matrixXml = '<hs:sec><hp:p><hp:tbl>' +
    '<hp:tr><hp:tc><hp:t>과목</hp:t></hp:tc><hp:tc><hp:t>1학년 1학기</hp:t></hp:tc><hp:tc><hp:t>1학년 2학기</hp:t></hp:tc></hp:tr>' +
    '<hp:tr><hp:tc><hp:t>국어</hp:t></hp:tc><hp:tc><hp:t>51</hp:t></hp:tc><hp:tc><hp:t>68</hp:t></hp:tc></hp:tr>' +
    '<hp:tr><hp:tc><hp:t>수학</hp:t></hp:tc><hp:tc><hp:t>51</hp:t></hp:tc><hp:tc><hp:t>68</hp:t></hp:tc></hp:tr>' +
    '</hp:tbl></hp:p></hs:sec>';
  const hwpxRes = await ExcelIO.parseCurriculumFromHwpxBuffer(makeMiniHwpxBytes(matrixXml));
  assert.strictEqual(hwpxRes.tableCount, 1);
  assert.strictEqual(hwpxRes.items.length, 4, '교차표 2과목 × 2학기 = 4행 추출');
  assert.strictEqual(hwpxRes.items[0].subject, '국어');
  assert.strictEqual(hwpxRes.items[0].semesterHours, 51);
  assert.strictEqual(hwpxRes.items[1].semesterHours, 68);

  // 교차표 텍스트(한글 표 복붙 + 괄호 시수 64(3.76) 포함) 파싱 검증
  const matrixPaste = '교과\t1학년\t\t2학년\t\n과목\t1학기\t2학기\t1학기\t2학기\n국어\t51\t68\t64(3.76)\t68';
  const matrixPasteItems = ExcelIO.parseCurriculumText(matrixPaste);
  assert.strictEqual(matrixPasteItems.length, 4, '교차표 복붙 4개 학기 항목 파싱');
  assert.strictEqual(matrixPasteItems[2].grade, 2);
  assert.strictEqual(matrixPasteItems[2].semester, 1);
  assert.strictEqual(matrixPasteItems[2].semesterHours, 64);

  // rowSpan=2 + colSpan=2 병합된 HWPX 공문 편제표 파싱 검증
  const mergedHwpxXml = '<hs:sec><hp:p><hp:tbl>' +
    '<hp:tr>' +
      '<hp:tc><hp:cellSpan colSpan="1" rowSpan="2"/><hp:t>교과</hp:t></hp:tc>' +
      '<hp:tc><hp:cellSpan colSpan="1" rowSpan="2"/><hp:t>과목</hp:t></hp:tc>' +
      '<hp:tc><hp:cellSpan colSpan="2" rowSpan="1"/><hp:t>1학년</hp:t></hp:tc>' +
    '</hp:tr>' +
    '<hp:tr>' +
      '<hp:tc><hp:t>1학기</hp:t></hp:tc>' +
      '<hp:tc><hp:t>2학기</hp:t></hp:tc>' +
    '</hp:tr>' +
    '<hp:tr>' +
      '<hp:tc><hp:t>국어</hp:t></hp:tc><hp:tc><hp:t>국어</hp:t></hp:tc>' +
      '<hp:tc><hp:t>51</hp:t></hp:tc><hp:tc><hp:t>68</hp:t></hp:tc>' +
    '</hp:tr>' +
    '</hp:tbl></hp:p></hs:sec>';
  const mergedHwpxRes = await ExcelIO.parseCurriculumFromHwpxBuffer(makeMiniHwpxBytes(mergedHwpxXml));
  assert.strictEqual(mergedHwpxRes.items.length, 2, 'rowSpan/colSpan 병합 HWPX 표 파싱 2건');
  assert.strictEqual(mergedHwpxRes.items[0].grade, 1);
  assert.strictEqual(mergedHwpxRes.items[0].semester, 1);
  assert.strictEqual(mergedHwpxRes.items[1].semester, 2);

  // 공문 편제표(기준시수 숫자열 442/3,060 + 기준시수 행 + 창체 세부 4영역) 필터링 검증
  const officialPaste = [
    '구분\t교과\t과목\t기준시수\t1학년\t\t2학년\t',
    '\t\t\t\t1학기\t2학기\t1학기\t2학기',
    '교과\t기준 시수\t\t2022\t527\t510\t521\t510',
    '교과\t국어\t국어\t442\t51\t68\t64\t68',
    '교과\t계\t\t3,060\t493\t510\t521\t510',
    '창체\t자율활동\t\t68\t5\t17\t10\t17',
    '창체\t동아리활동\t\t72\t12\t12\t12\t12',
    '창체\t스포츠클럽\t\t102\t17\t17\t17\t17',
    '창체\t진로활동\t\t16\t0\t5\t1\t5'
  ].join('\n');
  const offItems = ExcelIO.parseCurriculumText(officialPaste);
  assert.strictEqual(offItems.some(i => /^\d+$/.test(i.subject) || i.subject === '기준 시수'), false, '숫자/기준시수 행은 제외');
  const g2s1Creative = offItems.find(i => i.grade === 2 && i.semester === 1 && i.category === '창체');
  const g2s1CreativeSum = offItems
    .filter(i => i.grade === 2 && i.semester === 1 && i.category === '창체')
    .reduce((acc, i) => acc + i.semesterHours, 0);
  assert.ok(g2s1Creative && g2s1CreativeSum === 40, '2학년 1학기 창체 세부(10+12+17+1=40) 합산');

  console.log('25. 편제 붙여넣기 fixture(pyeonje_paste_2027.txt) 검산·병합줄·창체분리·경고8건 검증...');
  const pasteFixturePath = path.join(__dirname, '..', 'tests', 'fixtures', 'pyeonje_paste_2027.txt');
  const pasteFixtureText = fs.readFileSync(pasteFixturePath, 'utf8');
  const pasteItems = ExcelIO.parseCurriculumText(pasteFixtureText);
  const pasteVal = ExcelIO.validateCurriculum(pasteItems);

  // 1) 6개 학기 모두 561 / 33
  assert.strictEqual(pasteVal.semesters.length, 6, '6개 학기 모두 집계');
  assert.strictEqual(pasteVal.summary.all561Ok, true, '6개 학기 모두 561시간');
  pasteVal.semesters.forEach(s => {
    assert.strictEqual(s.totalSemesterHours, 561, `${s.grade}-${s.semester} 합계 561`);
    assert.strictEqual(s.totalWeeklyHours, 33, `${s.grade}-${s.semester} 주당 33`);
  });

  // 2) 검산 일치 (읽기 오류 0건) & 이수과목 수 원문 값(8,8,7,7,8,8) 유지
  assert.strictEqual(pasteVal.auditErrors.length, 0, '교과(A)/창체(B)/자유학기(C)/총계 검산 오류 0건');
  const reportedCounts = pasteVal.semesters.map(s => s.subjectCount);
  assert.deepStrictEqual(reportedCounts, [8, 8, 7, 7, 8, 8], '이수과목 수 원문 값 그대로 표시');

  // 3) 창체 영역별 분리 저장 확인 (자율·자치, 동아리, 스포츠클럽, 진로)
  const g1s2Creatives = pasteItems.filter(i => i.grade === 1 && i.semester === 2 && i.category === '창체').map(i => i.subject);
  assert.ok(
    g1s2Creatives.includes('자율·자치') && g1s2Creatives.includes('동아리') &&
    g1s2Creatives.includes('스포츠클럽') && g1s2Creatives.includes('진로'),
    '창체는 4개 영역별로 따로 저장되어야 함 (진로활동 병합줄 포함)'
  );

  // 4) 경고는 2학년 1학기 8건만 (국64·역48·도32·수64·과64·기48·영48 + 창체 합계 40)
  assert.strictEqual(pasteVal.warnings.length, 8, '경고는 2학년 1학기 8건만 나와야 함');
  const pasteWarnKeys = pasteVal.warnings.map(w => w.subject + ':' + w.semesterHours).sort();
  assert.deepStrictEqual(pasteWarnKeys, [
    '과학:64', '국어:64', '기술·가정:48', '도덕:32', '수학:64', '역사:48', '영어:48', '창체 합계:40'
  ].sort(), '경고 8건 정확히 일치');

  // 5) 표1 기대 결과 표(A/B/C/총계/이수과목/경고) 및 열 매핑 검증
  const expectedTable1 = {
    '1-1': { A: 425, B: 34, C: 102, total: 561, count: 8, warn: 0 },
    '1-2': { A: 510, B: 51, C: 0, total: 561, count: 8, warn: 0 },
    '2-1': { A: 521, B: 40, C: 0, total: 561, count: 7, warn: 8 },
    '2-2': { A: 510, B: 51, C: 0, total: 561, count: 7, warn: 0 },
    '3-1': { A: 510, B: 51, C: 0, total: 561, count: 8, warn: 0 },
    '3-2': { A: 510, B: 51, C: 0, total: 561, count: 8, warn: 0 }
  };
  pasteVal.semesters.forEach(s => {
    const exp = expectedTable1[s.key];
    assert.ok(exp, '기대 학기 존재: ' + s.key);
    assert.strictEqual(s.sumA, exp.A, `${s.key} A 교과`);
    assert.strictEqual(s.sumB, exp.B, `${s.key} B 창체`);
    assert.strictEqual(s.sumC, exp.C, `${s.key} C 자유학기`);
    assert.strictEqual(s.totalSemesterHours, exp.total, `${s.key} 총계`);
    assert.strictEqual(s.subjectCount, exp.count, `${s.key} 이수과목`);
    assert.strictEqual(s.nonDivisibleItems.length, exp.warn, `${s.key} 경고 건수`);
    assert.strictEqual(s.hasAuditError, false, `${s.key} 검산 오류 없음`);
  });

  // 열 매핑 칸 번호 확인 (8=1-1자유학기, 10=1-2, 11=2-1, 12=2-2, 13=3-1, 14=3-2)
  const cmapByCol = {};
  pasteVal.columnMapping.forEach(m => { cmapByCol[m.colIndex] = m.mappedLabel; });
  assert.strictEqual(cmapByCol[8], '1학년 1학기(자유학기)');
  assert.strictEqual(cmapByCol[10], '1학년 2학기');
  assert.strictEqual(cmapByCol[11], '2학년 1학기');
  assert.strictEqual(cmapByCol[12], '2학년 2학기');
  assert.strictEqual(cmapByCol[13], '3학년 1학기');
  assert.strictEqual(cmapByCol[14], '3학년 2학기');

  // 6) 표1 + 표2 함께 붙여넣기 시에도 동일한 표1 결과 유지 확인
  const table1And2 = pasteFixtureText + '\n\n' + '과목\t1학년 1학기\n국어\t51';
  const combinedItems = ExcelIO.parseCurriculumText(table1And2);
  const combinedVal = ExcelIO.validateCurriculum(combinedItems);
  assert.strictEqual(combinedVal.semesters.length, 6);
  assert.strictEqual(combinedVal.auditErrors.length, 0);
  assert.strictEqual(combinedVal.warnings.length, 8);

  console.log('26. 추가기능 2단계: 수업 교체 4주 범위 탐색 (SPEC 1절 완료기준 1~4번)...');
  const wedToday = '2026-12-09'; // 수요일
  const expectedMaxTue = '2027-01-05'; // +27일 (4주 뒤 화요일)
  const holidayDay = '2026-12-25'; // 크리스마스 휴일
  const examDay = '2026-12-18'; // 시험일
  const pendingTargetDate = '2026-12-15'; // 이미 requested 상태인 변경에 걸린 날짜

  const state4W = Object.assign({}, fixedCheckState, {
    settings: Object.assign({}, fixedCheckState.settings, {
      holidays: [holidayDay]
    }),
    exams: [{ id: 'EX_4W', title: '기말', date: examDay, period: 1, grade: 1, subject: '국어', isPublic: true }],
    changes: [
      {
        id: 'C_PEND',
        seq: 99,
        type: 'swap',
        status: 'requested',
        requesterId: 'T02',
        partnerId: 'T03',
        items: [
          { date: pendingTargetDate, period: 2, classId: '1-1', assignId: 'A1', teacherId: 'T02', subject: '수학' }
        ],
        orig: []
      }
    ]
  });

  const res4W = Core.findSwappableSlots4Weeks(state4W, wedToday, 1, '1-1', wedToday);
  assert.strictEqual(res4W.ok, true);
  assert.ok(res4W.candidates.length > 0, '4주 내 교체 후보 존재');

  // 완료기준 1: 오늘(수) ~ 4주 뒤 화요일(2027-01-05)까지 범위 확인
  const minCandDate = res4W.candidates.map(c => c.date).sort()[0];
  const maxCandDate = res4W.candidates.map(c => c.date).sort().slice(-1)[0];
  assert.ok(minCandDate >= wedToday, '후보 시작일이 오늘 이상이어야 함');
  assert.ok(maxCandDate <= expectedMaxTue, '후보 종료일이 4주 뒤 화요일 이하이어야 함');
  assert.ok(res4W.candidates.some(c => c.date === expectedMaxTue), '4주 뒤 화요일(2027-01-05) 후보 포함');

  // 완료기준 2: 수요일 6·7교시 후보에 절대 없음
  assert.strictEqual(
    res4W.candidates.some(c => c.dayOfWeek === '수' && (c.period === 6 || c.period === 7)),
    false,
    '수요일 6·7교시 창체 고정 칸은 후보에 절대 없어야 함'
  );

  // 완료기준 3: 이미 requested 상태인 변경(2026-12-15 2교시)은 후보에 없고, 서버 재검증에서도 차단
  assert.strictEqual(
    res4W.candidates.some(c => c.date === pendingTargetDate && c.period === 2),
    false,
    '이미 requested 상태에 걸린 칸은 후보에서 제외'
  );
  const dupReqCheck = Shared.mutate(state4W, {
    action: 'request',
    change: {
      type: 'swap',
      reasonType: '연수',
      requesterId: 'T01',
      partnerId: 'T02',
      items: [{ date: pendingTargetDate, period: 2, classId: '1-1', assignId: 'A1', teacherId: 'T01', subject: '국어' }]
    }
  }, { role: 'admin' });
  assert.strictEqual(dupReqCheck.ok, false, '서버 mutate(request)에서도 requested 충돌 재차단');

  // 완료기준 4: 휴일(2026-12-25)과 시험일(2026-12-18) 제외
  assert.strictEqual(res4W.candidates.some(c => c.date === holidayDay), false, '휴일 제외');
  assert.strictEqual(res4W.candidates.some(c => c.date === examDay), false, '시험일 제외');

  // 4주 범위 밖 수업 요청 차단 & 대강 4주 후보 확인
  const outOfRangeRes = Core.findSwappableSlots4Weeks(state4W, '2027-01-06', 1, '1-1', wedToday);
  assert.strictEqual(outOfRangeRes.ok, false, '4주(27일) 초과 수업은 요청 불가');
  const subs4W = Core.findSubstituteTeachers4Weeks(state4W, wedToday, 1, '1-1', wedToday, res4W.cache);
  assert.ok(Array.isArray(subs4W) && subs4W.length > 0, '4주 범위 대강 가능 교사 목록 반환');

  console.log('27. F3 편제→기초자료(수업배정) 반영 & 교사명·고려사항 엑셀(.xlsx) 왕복 검증 (SPEC 완료기준 4번)...');
  const f3Classes = Core.buildClassesFromGradeCounts({ 1: 2, 2: 1, 3: 1 });
  const f3Assigns = Core.buildAssignmentsFromCurriculumForSchool(curItems, 2, f3Classes, state.teachers);
  const g1Sem2NonCreative = curItems.filter(c => c.grade === 1 && c.semester === 2 && c.category !== '창체').length;
  const g2Sem2NonCreative = curItems.filter(c => c.grade === 2 && c.semester === 2 && c.category !== '창체').length;
  const g3Sem2NonCreative = curItems.filter(c => c.grade === 3 && c.semester === 2 && c.category !== '창체').length;
  // 각 반마다 비창체 과목 + 스포츠클럽 1 + 창체(고정) 1
  assert.strictEqual(
    f3Assigns.length,
    (g1Sem2NonCreative + 2) * 2 + (g2Sem2NonCreative + 2) * 1 + (g3Sem2NonCreative + 2) * 1,
    '수업배정 행 수는 학급별 (교과 과목 수 + 스포츠클럽 + 창체고정)과 일치해야 함'
  );

  const f3State = Object.assign({}, state, { classes: f3Classes, assignments: f3Assigns });
  const assignXlsxBlob = ExcelIO.buildAssignmentTeacherWorkbookBlob(f3State);
  const assignXlsxBuf = new Uint8Array(await assignXlsxBlob.arrayBuffer());
  const parsedAssignRows = await ExcelIO.parseRowsFromBuffer(assignXlsxBuf, 'assign.xlsx');
  const parsedAssignObjs = ExcelIO.rowsToObjects(parsedAssignRows);
  assert.strictEqual(parsedAssignObjs.length, f3Assigns.length, '엑셀 행 수 = 수업배정 행 수');

  // 교사명과 고려사항만 채워서 업로드 반영
  parsedAssignObjs[0]['교사명'] = '김편제';
  parsedAssignObjs[0]['담임반'] = '1-1';
  parsedAssignObjs[0]['2연강여부(Y/N)'] = 'Y';
  parsedAssignObjs[0]['출강불가(요일/교시)'] = '금-7';
  parsedAssignObjs[0]['과목배제시간'] = '월-1';
  parsedAssignObjs[0]['배제사유'] = '동학년 협의회';

  const appliedF3 = ExcelIO.applyAssignmentTeacherRows(f3State, parsedAssignObjs);
  const newT = appliedF3.teachers.find(t => t.name === '김편제');
  assert.ok(newT, '새 교사(김편제) 자동 등록');
  assert.strictEqual(newT.homeroomClassId, '1-1');
  assert.ok(newT.unavailableSlots.includes('금-7'));
  assert.strictEqual(appliedF3.assignments[0].teacherId, newT.id);
  assert.strictEqual(appliedF3.assignments[0].preferDouble, true);
  assert.deepStrictEqual(appliedF3.assignments[0].excludedSlots, ['월-1']);
  assert.strictEqual(appliedF3.assignments[0].excludeReason, '동학년 협의회');

  console.log('28. 주제선택 5행 분리 · 창체(고정2)+스포츠클럽1 구조 · 1-1/1-2/2-1 33칸 검증...');
  // (a) 주제선택 5행 분리 및 저장 후(JSON clone) 이수과목 수 [8,8,7,7,8,8] 유지 확인
  const topicRows11 = pasteItems.filter(i => i.grade === 1 && i.semester === 1 && i.subject.indexOf('주제선택(') === 0);
  assert.strictEqual(topicRows11.length, 5, '주제선택 활동 85 -> 5행 분리');
  const careerExp11 = pasteItems.find(i => i.grade === 1 && i.semester === 1 && i.subject === '진로탐색활동');
  assert.ok(careerExp11 && careerExp11.department === '진로', '진로탐색활동 담당교과=진로');
  const clonedPasteItems = JSON.parse(JSON.stringify(pasteItems));
  const valAfterClone = ExcelIO.validateCurriculum(clonedPasteItems);
  assert.deepStrictEqual(valAfterClone.semesters.map(s => s.subjectCount), [8, 8, 7, 7, 8, 8], '저장 후에도 원문 이수과목 수 유지');

  // (b) 1-1반 수업배정: 교과 25(12과목) + 주제선택 5행 각 1 + 진로탐색 1 + 창체(고정) 2 = 33 (스포츠클럽 별도 없음)
  const cls11Only = [{ id: '1-1', grade: 1, classNum: 1, roomName: '1학년 1반', isActive: true }];
  const assigns11 = Core.buildAssignmentsFromCurriculumForSchool(pasteItems, 1, cls11Only, state.teachers, {
    existingAssignments: state.assignments
  });
  const total11 = assigns11.reduce((acc, a) => acc + a.weeklyHours, 0);
  assert.strictEqual(total11, 33, '1-1반 1학기 총 시수 = 33');
  assert.strictEqual(assigns11.filter(a => a.category === '교과').length, 12, '1-1반 교과 12과목');
  assert.strictEqual(assigns11.filter(a => a.category === '교과').reduce((s, a) => s + a.weeklyHours, 0), 25, '1-1반 교과 25시간');
  assert.strictEqual(assigns11.filter(a => a.subject.indexOf('주제선택(') === 0).length, 5, '1-1반 주제선택 5행');
  assert.strictEqual(assigns11.some(a => a.subject === '스포츠클럽'), false, '1-1반은 스포츠클럽 별도 행 없음');
  const topicKor = assigns11.find(a => a.subject === '주제선택(국어)');
  assert.strictEqual(topicKor.teacherId, 'T01', '주제선택(국어) 기본 교사 = 같은 반 국어 교사(T01)');

  // (c) 1-2반(2학기): 교과 30 + 스포츠클럽 1 + 창체(고정) 2 = 33
  const assigns12 = Core.buildAssignmentsFromCurriculumForSchool(pasteItems, 2, cls11Only, state.teachers);
  assert.strictEqual(assigns12.reduce((acc, a) => acc + a.weeklyHours, 0), 33, '1-2반 총 시수 = 33');
  assert.strictEqual(assigns12.filter(a => a.subject === '스포츠클럽').length, 1, '1-2반 스포츠클럽 1행');
  assert.strictEqual(assigns12.filter(a => a.subject === '창체(고정)').length, 1, '1-2반 창체(고정) 1행(2시간)');

  // (d) 2-1반(2학년 1학기 기본 시간표): 교과 30 + 스포츠클럽 1 + 창체(고정) 2 = 33 (학교자율 AI 제외)
  const cls21Only = [{ id: '2-1', grade: 2, classNum: 1, roomName: '2학년 1반', isActive: true }];
  const assigns21 = Core.buildAssignmentsFromCurriculumForSchool(pasteItems, 1, cls21Only, state.teachers);
  assert.strictEqual(assigns21.reduce((acc, a) => acc + a.weeklyHours, 0), 33, '2-1반 기본 시간표 총 시수 = 33');
  assert.strictEqual(assigns21.some(a => a.category === '학교자율'), false, '2-1반 기본 배정에서 학교자율 AI 제외');

  // (e) 프로그램명 설정 시 computeDayCells 노출 확인
  topicKor.programName = '독서토론반';
  const progState = Object.assign({}, state, {
    assignments: [topicKor],
    baseTimetable: [{ slotId: 'P1', dayOfWeek: '월', period: 1, classId: '1-1', assignId: topicKor.id, teacherId: 'T01', subject: topicKor.subject }]
  });
  const progCells = Shared.computeDayCells(progState, '2026-12-07');
  assert.strictEqual(progCells['1-1__1'].programName, '독서토론반', 'computeDayCells에 프로그램명 포함');

  console.log('29. 전체흐름 1단계: ①~⑩ 단계 잠금·확정 및 편제 재반영 시 ③~⑨ 백업·초기화 검증 (SPEC 7. 완료기준 4번)...');
  const wfState = Common.createSampleState();
  // 1단계 미확정 상태에서 2단계 확정 시도 시 STEP_LOCKED 차단
  const lockBlocked = Shared.confirmWorkflowStep(wfState, 2);
  assert.strictEqual(lockBlocked.ok, false);
  assert.strictEqual(lockBlocked.errorCode, 'STEP_LOCKED');

  // 1~7단계 순차 확정
  for (let sNo = 1; sNo <= 7; sNo++) {
    const cRes = Shared.confirmWorkflowStep(wfState, sNo);
    assert.strictEqual(cRes.ok, true, sNo + '단계 확정 성공');
  }
  assert.strictEqual(wfState.workflowSteps[6].status, 'confirmed');
  assert.strictEqual(wfState.workflowSteps[7].status, 'in_progress');

  // F2: 이미 확정된 단계가 검증 실패하면 warning(⚠)으로 강등되는지 확인
  Shared.revalidateWorkflowSteps(wfState, {
    6: { ok: false, reason: '학교 총량 불일치(35시간 학급 존재)' }
  });
  assert.strictEqual(wfState.workflowSteps[5].status, 'warning', 'F2: 검증 실패 확정 단계 warning 강등');
  assert.ok(wfState.workflowSteps[5].warningReason.includes('총량'), 'F2: 사유 기록');
  assert.ok(!Shared.confirmWorkflowStep(wfState, 7).ok, 'F2: warning 단계가 있으면 다음 단계 확정 차단');

  // 1단계 편제 재반영 -> ③~⑨ 백업 후 초기화 및 경고 반환
  const prevAssignLen = wfState.assignments.length;
  const rbRes = Shared.rollbackFromStep(wfState, 1, '편제 재반영 테스트');
  assert.strictEqual(rbRes.ok, true);
  assert.strictEqual(rbRes.backedUp, true);
  assert.ok(rbRes.warning && rbRes.warning.includes('백업'), '백업 및 초기화 경고 메시지 반환');
  assert.strictEqual(wfState.backups.length, 1, '백업 스냅샷 1건 저장');
  assert.strictEqual(wfState.backups[0].snapshot.assignments.length, prevAssignLen, '백업에 기존 수업배정 보존');
  assert.strictEqual(wfState.assignments.length, 0, '초기화 후 assignments 비워짐');
  for (let sNo = 3; sNo <= 9; sNo++) {
    assert.strictEqual(wfState.workflowSteps[sNo - 1].status, 'pending', sNo + '단계 pending 초기화');
  }

  console.log('30. 학교 총량 검증 3단계 · 배정 운영형태(분반 설명된 차이) · 실현 가능성 검사 (완료기준 1~4번)...');
  const volClasses = Core.buildClassesFromGradeCounts({ 1: 1, 2: 1, 3: 1 });
  const volAssigns = Core.buildAssignmentsFromCurriculumForSchool(curItems, 2, volClasses, state.teachers);
  // 모든 배정에 교사 채우기 (미배정 0)
  volAssigns.forEach((a, idx) => {
    if (!a.teacherId) a.teacherId = state.teachers[idx % state.teachers.length].id;
  });
  const volState = Object.assign({}, state, {
    classes: volClasses,
    assignments: volAssigns,
    settings: Object.assign({}, state.settings, { activeSemester: 2 })
  });

  // 완료기준 1: 3학급 × 33 = 99시간, 학기 1,683 일치 -> 확정 가능
  const volOk = Core.validateSchoolTotalVolume(volState, { semester: 2 });
  assert.strictEqual(volOk.ok, true, '3학급 총량 99 / 1,683 일치 시 확정 가능');
  assert.strictEqual(volOk.classAssignedWeekly, 99);
  assert.strictEqual(volOk.expectedWeekly, 99);
  assert.strictEqual(volOk.classAssignedSemester, 1683);

  // 완료기준 2: 주 1시간 배정 1행을 비우면 미배정 경고 및 확정 불가
  const unassignState = JSON.parse(JSON.stringify(volState));
  const oneHourRow = unassignState.assignments.find(a => a.weeklyHours === 1);
  oneHourRow.teacherId = '';
  const volUnassign = Core.validateSchoolTotalVolume(unassignState, { semester: 2 });
  assert.strictEqual(volUnassign.ok, false, '미배정 1행 시 확정 불가');
  assert.ok(volUnassign.causeMessages.some(m => m.includes('주당 -1(학기 -17): 미배정 1행')), '미배정 차이 수치 및 원인 표시');

  // 완료기준 3: 2-1 국어(4시간) 중복 배정 -> +4 중복 오류 -> 분반 선언 시 설명된 차이로 허용
  const dupState = JSON.parse(JSON.stringify(volState));
  const kor21 = dupState.assignments.find(a => a.classId === '2-1' && a.subject === '국어');
  const korDup = Object.assign({}, kor21, { id: 'A_DUP_21', teacherId: 'T02' });
  dupState.assignments.push(korDup);
  const volDupErr = Core.validateSchoolTotalVolume(dupState, { semester: 2 });
  assert.strictEqual(volDupErr.ok, false, '선언 없는 중복 배정은 확정 불가');
  assert.ok(volDupErr.causeMessages.some(m => m.includes('주당 +4: 중복 배정')), '+4 중복 배정 오류 표시');

  kor21.operationType = '분반';
  korDup.operationType = '분반';
  const volSplitOk = Core.validateSchoolTotalVolume(dupState, { semester: 2 });
  assert.strictEqual(volSplitOk.ok, true, '분반 선언 시 설명된 차이로 확정 가능');
  assert.strictEqual(volSplitOk.explainedDifferences.length, 1);
  assert.strictEqual(volSplitOk.teacherActualWeekly, 103, '분반 교사 실제 수업 시수는 99+4=103');

  // 완료기준 4: 2학년 1학기(국어 64 등 17 비배수 포함) 학기 시수 기준 총량 검증
  const sem21Assigns = [
    { id: 'S1', grade: 2, semester: 1, classId: '2-1', subject: '국어', teacherId: 'T01', weeklyHours: 4, targetSemesterHours: 64, operationType: '일반' },
    { id: 'S2', grade: 2, semester: 1, classId: '2-1', subject: '나머지', teacherId: 'T02', weeklyHours: 29, targetSemesterHours: 497, operationType: '일반' }
  ];
  const vol21 = Core.validateSchoolTotalVolume({
    classes: [{ id: '2-1', grade: 2, classNum: 1, isActive: true }],
    teachers: state.teachers,
    assignments: sem21Assigns
  }, { semester: 1 });
  assert.strictEqual(vol21.ok, true, '2-1 학기 시수 합 64+497=561 일치');
  assert.strictEqual(vol21.classAssignedSemester, 561);

  console.log('31. 교사별 3시트(.xlsx) 파일 3개 통합 · 미배정/중복 검출 검증 (전체흐름 완료기준 3번)...');
  const wbBlobs = ['T01', 'T02', 'T03'].map(tid => ({
    tid,
    blob: ExcelIO.buildTeacher3SheetXlsxBlob(state, tid, 1)
  }));
  const parsedWbs = [];
  for (const item of wbBlobs) {
    const sheets = await ExcelIO.parseAllSheetsFromXlsxBuffer(new Uint8Array(await item.blob.arrayBuffer()));
    parsedWbs.push({ fileName: item.tid + '.xlsx', sheets });
  }
  // T01과 T02가 같은 배정(A101)에 동시에 O 표시(중복) -> ok=false 및 duplicateConflicts 검출
  const a101RowInT02 = parsedWbs[1].sheets[1].find(r => r[0] === 'A101');
  if (a101RowInT02) a101RowInT02[6] = 'O';
  else parsedWbs[1].sheets[1].push(['A101', 1, '1-1', '국어', 4, '선택', 'O', 'N']);
  const stateNoA103 = JSON.parse(JSON.stringify(state));
  const intRes = ExcelIO.integrateTeacher3SheetWorkbooks(stateNoA103, parsedWbs);
  assert.strictEqual(intRes.ok, false);
  assert.ok(intRes.duplicateConflicts.some(d => d.assignId === 'A101'), 'A101 중복 O 검출');

  console.log('32. 학기 계획 17주 조합(2-1 R=6, Σr=102, 전략A 16+1) & 패턴별 생성 · 주차 연결 (전체흐름 완료기준 1·2번)...');
  const plan21 = Core.generateSemesterPlanCandidates(curItems, 2, 1, state);
  assert.strictEqual(plan21.qr.sumQ, 27, '2-1 기본 q 합 = 27');
  assert.strictEqual(plan21.qr.R, 6, '2-1 유동 칸 R = 6');
  assert.strictEqual(plan21.qr.sumR, 102, '2-1 나머지 Σr = 102');
  assert.strictEqual(plan21.qr.checkValid, true, 'Σr = 17×R 검산 통과');
  const stratA = plan21.candidates.find(c => c.strategy === 'A');
  assert.ok(stratA && stratA.patterns.length === 2, '전략 A는 패턴 2개');
  const sumPat1 = Object.values(stratA.patterns[0].hoursBySubject).reduce((s, v) => s + v, 0);
  const sumPat2 = Object.values(stratA.patterns[1].hoursBySubject).reduce((s, v) => s + v, 0);
  assert.strictEqual(sumPat1, 33, '전략 A 평상 16주 합 = 33');
  assert.strictEqual(sumPat2, 33, '전략 A 특별 1주 합 = 33');
  plan21.qr.items.forEach(it => {
    const calcSum = stratA.patterns[0].hoursBySubject[it.subject] * 16 + stratA.patterns[1].hoursBySubject[it.subject];
    assert.strictEqual(calcSum, it.semesterHours, `${it.subject} 16+1 합이 편제(${it.semesterHours})와 일치`);
  });
  // 2-1 외 5개 학기는 패턴 1개 자동 제안
  [[1, 1], [1, 2], [2, 2], [3, 1], [3, 2]].forEach(([g, sem]) => {
    const pOther = Core.generateSemesterPlanCandidates(curItems, g, sem, state);
    assert.strictEqual(pOther.candidates.length, 1, `${g}-${sem} 단일 후보`);
    assert.strictEqual(pOther.candidates[0].patternCount, 1, `${g}-${sem} 패턴 1개`);
  });
  const linkedWeeks = Core.linkWeeksToCalendar(1, '2027-03-01', [], [], stratA.weeks);
  assert.strictEqual(linkedWeeks.length, 17, '17주 날짜 연결');

  console.log('33. 교사 요구 검사(출강불가/2연강 미반영 이유) & 교사 확인 (교사별검토 완료기준 5·6·7번)...');
  const reqCheckState = Object.assign({}, state, {
    teacherRequests: [
      { id: 'RQ_DBL', teacherId: 'T01', kind: 'prefer_double', detail: { assignId: 'A101', classId: '1-1', subject: '국어' }, priority: 'preferred', note: '1-1 국어 2연강 희망' },
      { id: 'RQ_UNAV', teacherId: 'T01', kind: 'unavailable', detail: { slots: ['월-1'] }, priority: 'required', note: '월-1 출강 불가' }
    ],
    baseTimetable: [
      { slotId: 'S_1', dayOfWeek: '월', period: 1, classId: '1-1', assignId: 'A101', teacherId: 'T01', subject: '국어' },
      { slotId: 'S_2', dayOfWeek: '화', period: 3, classId: '1-1', assignId: 'A101', teacherId: 'T01', subject: '국어' }
    ]
  });
  const evalRes = Core.evaluateTeacherRequests(reqCheckState, reqCheckState.baseTimetable);
  const dblEval = evalRes.find(e => e.requestId === 'RQ_DBL');
  const unavEval = evalRes.find(e => e.requestId === 'RQ_UNAV');
  assert.strictEqual(dblEval.status, 'unreflected');
  assert.ok(dblEval.reason.includes('하루 같은 과목'), '미반영 이유에 하루 같은 과목 규칙 표시');
  assert.strictEqual(unavEval.status, 'unreflected', '필수 출강 불가 위반 검출');

  const demoSrv = Common.createDemoServer();
  const privUnpub = Shared.privateView(reqCheckState, { email: 'kor@hanbit.ms.kr', role: 'teacher', teacherId: 'T01' });
  assert.strictEqual(privUnpub.teacherRequests.length, 0, '검토 공개 전에는 일반 교사 privateView에 요구 목록 비노출');
  const confRes = await demoSrv.submitTeacherConfirmation({ teacherId: 'T02', status: 'confirmed', comment: '이상 없음' });
  assert.strictEqual(confRes.ok, true);
  assert.ok(confRes.data.teacherConfirmations.some(c => c.teacherId === 'T02' && c.status === 'confirmed'));

  console.log('34. 창체 영역·동아리 12/12 충족 & 학생 앱 창체·동아리 표시 (추가기능 완료기준 4번)...');
  const crSchedules = [];
  for (let i = 1; i <= 12; i++) {
    crSchedules.push({ id: 'CR_' + i, date: '2027-03-03', period: i <= 6 ? 6 : 7, grade: 1, classId: '', areaCode: 'CLUB', activityName: '동아리', isVolunteer: false, status: 'applied' });
  }
  const crState = Object.assign({}, state, {
    curriculum: pasteItems,
    creativeSchedules: crSchedules,
    baseTimetable: [{ slotId: 'W6', dayOfWeek: '수', period: 6, classId: '1-1', assignId: 'LOCK_CR', teacherId: 'T01', subject: '창체(고정)', locked: true }]
  });
  const crSum = Core.summarizeCreativeSchedules(crState, 1, 2);
  const clubStat = crSum.find(c => c.code === 'CLUB');
  assert.ok(clubStat && clubStat.label === '12/12 충족', '동아리 12/12 충족 표시');
  const wedCrCells = Shared.computeDayCells(crState, '2027-03-03');
  assert.strictEqual(wedCrCells['1-1__6'].subject, '창체 · 동아리', '학생/교사 앱에 창체 · 동아리 표시');

  console.log('35. 주 33칸 고정 교과 배분 후보(SPEC 3-6 기대값: 2-1 최소 19회, 시수많은순 21회, 1-1 0회) 검증...');
  const dist21 = Core.generateFixed33Distributions(pasteItems, 2, 1, { creativeSlots: 2, sportsSlots: 0 });
  assert.strictEqual(dist21.subjectTargetSlots, 31, '2-1 교과 31칸');
  const min21 = dist21.candidates.find(c => c.tags.includes('교체 최소안'));
  const high21 = dist21.candidates.find(c => c.tags.includes('시수 많은 순 안'));
  assert.ok(min21 && min21.swapCount === 19, '2-1 교체 최소안 = 19회 (실제: ' + (min21 && min21.swapCount) + ')');
  assert.ok(high21 && high21.swapCount <= 21, '2-1 시수 많은 순 안 확인 (실제: ' + (high21 && high21.swapCount) + ')');
  const dist11 = Core.generateFixed33Distributions(pasteItems, 1, 1, { creativeSlots: 2, sportsSlots: 0 });
  assert.strictEqual(dist11.subjectTargetSlots, 31, '1-1 교과 31칸');
  assert.strictEqual(dist11.candidates[0].swapCount, 0, '1-1 교체 0회');

  console.log('36. 기준시수 자동계산 · 다중과목/이름합치기 · 5시트 교사파일(SUMIF/잠금) · 국어 2명 협의 업로드/겹침 검증 (SPEC 7절 1~6번)...');
  const s36Teachers = [
    { id: 'TK1', name: '변국어', subject: '국어', subjects: ['국어'], homeroomClassId: '1-1', unavailableSlots: [], isActive: true },
    { id: 'TK2', name: '이국어', subject: '국어', subjects: ['국어'], unavailableSlots: [], isActive: true },
    { id: 'TS1', name: '박과학', subject: '과학', subjects: ['과학'], homeroomClassId: '', unavailableSlots: [], isActive: true },
    { id: 'TKS1', name: '김사회', subject: '사회', subjects: ['사회'], homeroomClassId: '', unavailableSlots: [], isActive: true },
    { id: 'TKS2', name: '김사회', subject: '역사', subjects: ['역사'], homeroomClassId: '', unavailableSlots: [], isActive: true }
  ];
  const s36Assigns = [
    { id: 'AK1', grade: 1, semester: 1, classId: '1-1', category: '교과', subject: '국어', department: '국어', weeklyHours: 4, teacherId: '' },
    { id: 'AK2', grade: 1, semester: 1, classId: '1-1', category: '자유학기', subject: '주제선택(국어)', department: '국어', weeklyHours: 1, teacherId: '' },
    { id: 'AK3', grade: 1, semester: 1, classId: '2-1', category: '교과', subject: '국어', department: '국어', weeklyHours: 3, teacherId: '' },
    { id: 'AK4', grade: 1, semester: 1, classId: '3-1', category: '교과', subject: '국어', department: '국어', weeklyHours: 3, teacherId: '' },
    { id: 'AS1', grade: 1, semester: 1, classId: '1-1', category: '교과', subject: '과학', department: '과학', weeklyHours: 3, teacherId: 'TS1' },
    { id: 'AS2', grade: 2, semester: 1, classId: '2-1', category: '교과', subject: '과학', department: '과학', weeklyHours: 4, teacherId: 'TS1' },
    { id: 'AS3', grade: 3, semester: 1, classId: '3-1', category: '교과', subject: '과학', department: '과학', weeklyHours: 4, teacherId: 'TS1' },
    { id: 'AC1', grade: 1, semester: 1, classId: '1-1', category: '창체', subject: '창체(고정)', department: '담임', weeklyHours: 2, teacherId: 'TK1' }
  ];
  // 7-5: '김사회' 2줄 합치기
  const mergedDup = Core.mergeDuplicateTeachersByName(s36Teachers, s36Assigns);
  assert.strictEqual(mergedDup.mergedCount, 1, '김사회 2줄 -> 1줄로 합쳐져야 함');
  const ksh = mergedDup.teachers.find(t => t.name === '김사회');
  assert.deepStrictEqual(ksh.subjects, ['사회', '역사'], '합쳐진 교사의 과목은 사회+역사');

  const s36State = {
    settings: {
      schoolYear: 2027,
      activeSemester: 1,
      classCounts: { 1: 1, 2: 1, 3: 1 },
      fixed33_dist_1_1: [{ subject: '국어', weeklyHours: 4 }, { subject: '주제선택(국어)', weeklyHours: 1 }, { subject: '과학', weeklyHours: 3 }],
      fixed33_dist_2_1: [{ subject: '국어', weeklyHours: 3 }, { subject: '과학', weeklyHours: 4 }],
      fixed33_dist_3_1: [{ subject: '국어', weeklyHours: 3 }, { subject: '과학', weeklyHours: 4 }]
    },
    classes: [{ id: '1-1', grade: 1 }, { id: '2-1', grade: 2 }, { id: '3-1', grade: 3 }],
    curriculum: [
      { grade: 1, semester: 1, category: '교과', subject: '국어', department: '국어', semesterHours: 68, weeklyHours: 4 },
      { grade: 1, semester: 1, category: '자유학기', subject: '주제선택(국어)', department: '국어', semesterHours: 17, weeklyHours: 1 },
      { grade: 2, semester: 1, category: '교과', subject: '국어', department: '국어', semesterHours: 51, weeklyHours: 3 },
      { grade: 3, semester: 1, category: '교과', subject: '국어', department: '국어', semesterHours: 51, weeklyHours: 3 },
      { grade: 1, semester: 1, category: '교과', subject: '과학', department: '과학', semesterHours: 51, weeklyHours: 3 },
      { grade: 2, semester: 1, category: '교과', subject: '과학', department: '과학', semesterHours: 68, weeklyHours: 4 },
      { grade: 3, semester: 1, category: '교과', subject: '과학', department: '과학', semesterHours: 68, weeklyHours: 4 }
    ],
    teachers: mergedDup.teachers,
    assignments: s36Assigns
  };
  // 7-1 & 7-2: 과학 총 11(1명→자동 11), 국어 총 11(2명→평균 5.5)
  const avg36 = Core.calculateSubjectDemandAndAverages(s36State, 1);
  const sciAvg = avg36.subjectAverages.find(s => s.subject === '과학');
  const korAvg = avg36.subjectAverages.find(s => s.subject === '국어');
  assert.strictEqual(sciAvg.totalDemand, 11, '과학 총 수요 = 3+4+4 = 11');
  assert.strictEqual(korAvg.totalDemand, 11, '국어 총 수요 = 11');
  assert.strictEqual(korAvg.avgHours, 5.5, '국어 2명 평균 = 5.5');

  // 5시트 교사 파일 생성 & SUMIF/잠금 확인
  const kor1Bytes = ExcelIO.buildTeacher5SheetXlsxBytes(s36State, 'TK1', 1);
  const kor1Entries = await ExcelIO.unzipEntries(kor1Bytes);
  const myHoursXml = new TextDecoder('utf-8').decode(kor1Entries['xl/worksheets/sheet5.xml']);
  assert.ok(myHoursXml.includes('SUMIF('), '내 시수 시트에 SUMIF 수식 포함');
  const classXml = new TextDecoder('utf-8').decode(kor1Entries['xl/worksheets/sheet2.xml']);
  assert.ok(classXml.includes('<sheetProtection'), '담당 수업 시트 보호 포함');

  // 7-3: 국어 2명이 반 나눠 O 업로드 -> 실제 시수 5 / 6 계산, 합=11, 빠짐/겹침 0
  const wbKor1 = {
    fileName: ExcelIO.getTeacherWorkbookFileName(s36State, { name: '변국어' }, 1),
    sheets: [
      [['배정ID', '학년', '학급', '과목', '주당시수', '구분', '담당(O)'], ['AK1', 1, '1-1', '국어', 4, '선택', 'O'], ['AK2', 1, '1-1', '주제선택(국어)', 1, '선택', 'O'], ['AK3', 2, '2-1', '국어', 3, '선택', ''], ['AK4', 3, '3-1', '국어', 3, '선택', '']],
      [['항목', '값'], ['교사ID', 'TK1'], ['교사명', '변국어']]
    ]
  };
  const wbKor2 = {
    fileName: ExcelIO.getTeacherWorkbookFileName(s36State, { name: '이국어' }, 1),
    sheets: [
      [['배정ID', '학년', '학급', '과목', '주당시수', '구분', '담당(O)'], ['AK1', 1, '1-1', '국어', 4, '선택', ''], ['AK2', 1, '1-1', '주제선택(국어)', 1, '선택', ''], ['AK3', 2, '2-1', '국어', 3, '선택', 'O'], ['AK4', 3, '3-1', '국어', 3, '선택', 'O']],
      [['항목', '값'], ['교사ID', 'TK2'], ['교사명', '이국어']]
    ]
  };
  const intOk = ExcelIO.integrateTeacher5SheetWorkbooks(s36State, [wbKor1, wbKor2]);
  assert.strictEqual(intOk.ok, true, '국어 2명 반 나눠 O -> 빠짐/겹침 0');
  assert.strictEqual(intOk.teachers.find(t => t.id === 'TK1').maxHours, 7, '변국어: 교과4+주제1+창체2 = 7');
  assert.strictEqual(intOk.teachers.find(t => t.id === 'TK2').maxHours, 6, '이국어: 3+3 = 6');
  const bdTk1 = Core.computeTeacherActualHoursBreakdown(Object.assign({}, s36State, { assignments: intOk.assignments, teachers: intOk.teachers }), 'TK1', 1);
  assert.ok(bdTk1.breakdownText.includes('국어 4') && bdTk1.breakdownText.includes('창체 2'), '항목 내역 표시 확인');

  // 7-4: 한 반(AK1)에 두 교사가 모두 O -> 겹침 오류, 확정 불가
  const wbKor2Overlap = JSON.parse(JSON.stringify(wbKor2));
  wbKor2Overlap.sheets[0][1][6] = 'O';
  const intOverlap = ExcelIO.integrateTeacher5SheetWorkbooks(s36State, [wbKor1, wbKor2Overlap]);
  assert.strictEqual(intOverlap.ok, false, '동일 반 2명 O -> ok=false');
  assert.strictEqual(intOverlap.duplicateConflicts.length, 1, '겹침 1건 검출');

  console.log('37. 대규모(55명 교사 파일 생성 + 통합) 30초 이내 성능 검증 (SPEC 7절 7번)...');
  const tStart = Date.now();
  const large55Teachers = Array.from({ length: 55 }, (_, i) => ({
    id: 'LT_' + (i + 1),
    name: '교사' + (i + 1),
    subject: '국어',
    subjects: ['국어'],
    homeroomClassId: i < 30 ? ((Math.floor(i / 10) + 1) + '-' + ((i % 10) + 1)) : '',
    unavailableSlots: [],
    isActive: true
  }));
  const large55Assigns = Array.from({ length: 55 }, (_, i) => ({
    id: 'LA_' + (i + 1),
    grade: 1,
    semester: 1,
    classId: '1-1',
    category: '교과',
    subject: '국어',
    department: '국어',
    weeklyHours: 3,
    teacherId: 'LT_' + (i + 1)
  }));
  const large55State = { settings: { schoolYear: 2027, activeSemester: 1 }, classes: [{ id: '1-1', grade: 1 }], curriculum: s36State.curriculum, teachers: large55Teachers, assignments: large55Assigns };
  const large55Wbs = large55Teachers.map((t, i) => ({
    fileName: 'f_' + i + '.xlsx',
    sheets: [
      [['배정ID', '학년', '학급', '과목', '주당시수', '구분', '담당(O)'], ['LA_' + (i + 1), 1, '1-1', '국어', 3, '선택', 'O']],
      [['항목', '값'], ['교사ID', t.id], ['교사명', t.name]]
    ]
  }));
  const large55Res = ExcelIO.integrateTeacher5SheetWorkbooks(large55State, large55Wbs);
  const elapsedMs = Date.now() - tStart;
  assert.strictEqual(large55Res.ok, true);
  assert.ok(elapsedMs < 30000, '55개 파일 통합은 30초 이내여야 함 (실제: ' + elapsedMs + 'ms)');

  console.log('38. 수정→재반영(v1→v2, 수정취소, 뒤단계 ⚠) & 1인 과목 자동O 유지 · 예전양식 경고 · 기술·가정 정규화 · 평균비교 검증...');
  // 1) 수정 -> 취소(v1 원복) -> 수정 -> 재확정(v2) -> 뒤 단계 warning(⚠)
  const edState = Shared.emptyState();
  Shared.ensureWorkflowSteps(edState);
  Shared.confirmWorkflowStep(edState, 1);
  Shared.confirmWorkflowStep(edState, 2);
  Shared.confirmWorkflowStep(edState, 3);
  Shared.confirmWorkflowStep(edState, 4);
  const bRes = Shared.beginEditWorkflowStep(edState, 3);
  assert.strictEqual(bRes.step.status, 'editing');
  assert.strictEqual(bRes.step.editingFromVersion, 1);
  edState.teachers = [{ id: 'X1', name: '임시', subject: '국어', subjects: ['국어'] }];
  Shared.cancelEditWorkflowStep(edState, 3);
  assert.strictEqual(edState.teachers.length, 0, '수정 취소 시 v1 스냅샷으로 원복');
  assert.strictEqual(edState.workflowSteps[2].status, 'confirmed');

  Shared.beginEditWorkflowStep(edState, 3);
  const reRes = Shared.confirmWorkflowStep(edState, 3);
  assert.strictEqual(reRes.step.version, 2, '재반영 시 v2로 저장');
  assert.strictEqual(edState.workflowSteps[3].status, 'warning', '④ 이후 단계 ⚠ 전환');

  // 2) 기술∙가정(U+2219) / 기술가정 정규화 -> 여기가 1명 정상 매칭
  assert.strictEqual(Shared.normalizeSubjectName('기술∙가정'), '기술·가정');
  assert.strictEqual(Shared.normalizeSubjectName('기술가정'), '기술·가정');
  const bugState = {
    settings: { schoolYear: 2027, activeSemester: 1, classCounts: { 1: 1, 2: 0, 3: 0 } },
    classes: [{ id: '1-1', grade: 1 }],
    curriculum: [
      { grade: 1, semester: 1, category: '교과', subject: '기술∙가정', department: '기술∙가정', semesterHours: 51, weeklyHours: 3 },
      { grade: 1, semester: 1, category: '교과', subject: '미술', department: '미술', semesterHours: 34, weeklyHours: 2 }
    ],
    teachers: [
      { id: 'TY1', name: '여기가', subject: '기술가정', subjects: ['기술가정'], isActive: true },
      { id: 'TY2', name: '윤미술', subject: '미술', subjects: ['미술'], isActive: true }
    ],
    assignments: [
      { id: 'AB1', grade: 1, semester: 1, classId: '1-1', category: '교과', subject: '기술∙가정', department: '기술∙가정', weeklyHours: 3, teacherId: '' },
      { id: 'AB2', grade: 1, semester: 1, classId: '1-1', category: '교과', subject: '미술', department: '미술', weeklyHours: 2, teacherId: '' }
    ]
  };
  const sumBug = Core.summarizeTeachersBySubject(bugState.teachers, bugState.curriculum);
  assert.strictEqual(sumBug.find(s => s.subject === '기술·가정').teacherCount, 1, '기술·가정 1명 정상 집계');
  assert.strictEqual(sumBug.filter(s => s.zeroWarning).length, 0, '0명 미배정 없음');

  // 3) 1인 과목 업로드 파일이 빈칸이어도 자동 O 유지 + 예전 양식 경고
  const oldWb = {
    fileName: 'old_art.xlsx',
    sheets: [
      [['배정ID', '학년', '학급', '과목', '주당시수', '담당(O)'], ['AB2', 1, '1-1', '미술', 2, '']],
      [['항목', '값'], ['교사ID', 'TY2'], ['교사명', '윤미술']]
    ]
  };
  const bugInt = ExcelIO.integrateTeacher5SheetWorkbooks(bugState, [oldWb]);
  assert.strictEqual(bugInt.ok, true, '1인 과목 빈칸 업로드에도 자동 O 유지');
  assert.strictEqual(bugInt.teachers.find(t => t.id === 'TY2').maxHours, 2, '윤미술 자동 2시간 유지');
  assert.ok(bugInt.legacyWarnings.some(w => w.includes('예전 양식')), '예전 양식 경고 표시');

  // 4) 평균 비교: 과목 수업 시수 기준 (여기가 2 vs 기대 3 -> -1, '평균과 같음' 아님)
  const diffState = JSON.parse(JSON.stringify(bugState));
  diffState.assignments[0].teacherId = 'TY1';
  diffState.assignments[0].weeklyHours = 2;
  const bdYeo = Core.computeTeacherActualHoursBreakdown(diffState, 'TY1', 1);
  assert.strictEqual(bdYeo.diffFromAvg, -1, '과목 시수 2 vs 예상 3 -> -1');

  console.log('39. ⑤ 안 올리면 기본안 동의 · 1명 수정파일 반영/바뀐칸 강조 · 2인 과목 미입력 차단("협의 결과 필요") 검증...');
  const s39Base = {
    settings: { schoolYear: 2027, activeSemester: 1, classCounts: { 1: 1, 2: 1, 3: 0 } },
    classes: [{ id: '1-1', grade: 1 }, { id: '2-1', grade: 2 }],
    curriculum: [
      { grade: 1, semester: 1, category: '교과', subject: '국어', department: '국어', semesterHours: 68, weeklyHours: 4 },
      { grade: 2, semester: 1, category: '교과', subject: '국어', department: '국어', semesterHours: 51, weeklyHours: 3 },
      { grade: 1, semester: 1, category: '교과', subject: '과학', department: '과학', semesterHours: 51, weeklyHours: 3 }
    ],
    teachers: [
      { id: 'K1', name: '변국어', subject: '국어', subjects: ['국어'], unavailableSlots: [], isActive: true },
      { id: 'K2', name: '이국어', subject: '국어', subjects: ['국어'], unavailableSlots: [], isActive: true },
      { id: 'S1', name: '박과학', subject: '과학', subjects: ['과학'], unavailableSlots: [], isActive: true }
    ],
    assignments: [
      { id: 'A39_K1', grade: 1, semester: 1, classId: '1-1', category: '교과', subject: '국어', department: '국어', weeklyHours: 4, teacherId: '' },
      { id: 'A39_K2', grade: 2, semester: 1, classId: '2-1', category: '교과', subject: '국어', department: '국어', weeklyHours: 3, teacherId: '' },
      { id: 'A39_S1', grade: 1, semester: 1, classId: '1-1', category: '교과', subject: '과학', department: '과학', weeklyHours: 3, teacherId: '' }
    ]
  };
  // Case 3: 2인 과목 비워둠 -> 진행 불가, '협의 결과 필요: 국어 1-1, 2-1'
  const r39Missing = ExcelIO.integrateTeacher5SheetWorkbooks(s39Base, []);
  assert.strictEqual(r39Missing.ok, false, '2인 과목 미배정 시 진행 불가');
  assert.ok(r39Missing.missingNegotiationMessage.includes('협의 결과 필요') && r39Missing.missingNegotiationMessage.includes('1-1') && r39Missing.missingNegotiationMessage.includes('2-1'));

  // Case 1: 아무도 안 올림 + 2인 과목 관리자 입력 완료 -> 기본안대로 진행 가능
  const s39AdminDone = Object.assign({}, s39Base, {
    adminNegotiationSelections: { A39_K1: 'K1', A39_K2: 'K2' }
  });
  const r39DefaultOk = ExcelIO.integrateTeacher5SheetWorkbooks(s39AdminDone, []);
  assert.strictEqual(r39DefaultOk.ok, true, '관리자 협의 입력 완료 시 파일 0개여도 진행 가능');
  assert.strictEqual(r39DefaultOk.teacherSubmissionStatus.S1.status, 'default_agreed', '미제출 교사 기본안 동의');

  // Case 2: 1명(박과학)만 출강 불가 수정 파일 올림 -> 그 교사만 수정 반영, 나머지 기본안 유지
  const wbS1Mod = {
    fileName: '박과학.xlsx',
    sheets: [
      [['항목', '안내']],
      [['배정ID', '학년', '학급', '과목', '주당시수', '구분', '담당(O)'], ['A39_S1', 1, '1-1', '과학', 3, '자동', 'O']],
      [['구분', '대상 반']],
      [['항목', '값'], ['교사ID', 'S1'], ['교사명', '박과학'], ['출강불가(요일/교시)', '화-1']],
      [['항목', '계산 시수']]
    ]
  };
  const r39OneMod = ExcelIO.integrateTeacher5SheetWorkbooks(s39AdminDone, [wbS1Mod]);
  assert.strictEqual(r39OneMod.ok, true);
  assert.strictEqual(r39OneMod.teacherSubmissionStatus.S1.status, 'modified');
  assert.ok(r39OneMod.teacherSubmissionStatus.S1.diffs.some(d => d.includes('화-1')), '바뀐 내용 요약 포함');
  assert.strictEqual(r39OneMod.teacherSubmissionStatus.K1.status, 'default_agreed', '나머지 교사는 기본안 동의 유지');

  console.log('40. 과목명 정규화 멱등성 · 쉼표/줄바꿈만 구분 · [점검] 5회 불변 · [반영] 2회 확정 유지 검증...');
  const variants = ['기술가정', '기술·가정', '기술∙가정', '기술 · 가정', '기술･가정'];
  variants.forEach(v => {
    const n1 = Shared.normalizeSubjectName(v);
    const n2 = Shared.normalizeSubjectName(n1);
    const n3 = Shared.normalizeSubjectName(n2);
    assert.strictEqual(n1, '기술·가정', v + ' -> 기술·가정');
    assert.strictEqual(n2, n1, '멱등 2회');
    assert.strictEqual(n3, n1, '멱등 3회');
  });
  // '사회, 역사' -> 2과목 / '사회·역사' -> 1과목(쪼개지 않음) + 편제에 없으면 경고
  const tComma = Core.getTeacherSubjects({ subject: '사회, 역사' });
  assert.deepStrictEqual(tComma, ['사회', '역사'], '쉼표는 2과목으로 분리');
  const tDot = Core.getTeacherSubjects({ subject: '사회·역사' });
  assert.deepStrictEqual(tDot, ['사회·역사'], '가운뎃점은 절대 쪼개지 않음');
  const sumDot = Core.summarizeTeachersBySubject(
    [{ id: 'TD1', name: '테스트', subject: '사회·역사', isActive: true }],
    [{ grade: 1, semester: 1, category: '교과', subject: '사회', department: '사회', semesterHours: 51 }]
  );
  assert.strictEqual(sumDot.find(s => s.subject === '사회').zeroWarning, true, '사회·역사가 사회로 쪼개지지 않아 사회 0명 경고');

  // [점검] 5회 연속 불변 (상태/시수/과목 요약 동일)
  const chkState = JSON.parse(JSON.stringify(s39Base));
  chkState.teachers.push({ id: 'Y1', name: '여기가', subject: '기술가정', isActive: true });
  chkState.curriculum.push({ grade: 1, semester: 1, category: '교과', subject: '기술∙가정', department: '기술∙가정', semesterHours: 51, weeklyHours: 3 });
  const beforeSnap = JSON.stringify(chkState.teachers);
  let lastSum = '';
  for (let i = 0; i < 5; i++) {
    const sm = Core.summarizeTeachersBySubject(chkState.teachers, chkState.curriculum);
    if (i === 0) lastSum = JSON.stringify(sm);
    assert.strictEqual(JSON.stringify(sm), lastSum, '점검 ' + (i + 1) + '회 요약 동일');
    assert.strictEqual(JSON.stringify(chkState.teachers), beforeSnap, '점검 ' + (i + 1) + '회 state 불변');
  }

  // [반영하고 다음 단계] 2회 연속 -> 확정 상태 유지
  const idemWf = Shared.emptyState();
  Shared.ensureWorkflowSteps(idemWf);
  const c1 = Shared.confirmWorkflowStep(idemWf, 1);
  const c2 = Shared.confirmWorkflowStep(idemWf, 1);
  assert.strictEqual(c1.step.status, 'confirmed');
  assert.strictEqual(c2.step.status, 'confirmed');
  assert.strictEqual(c2.step.version, c1.step.version, '2번 눌러도 확정 상태 및 버전 유지');

  console.log('41. 2단계 5회 재반영 중복0 · 1-1/2-1/3-1 주33시수 · 과학11 · 묶음과목키 제거 · 중복정리 검증...');
  const paste41Text = fs.readFileSync(path.join(__dirname, '..', 'tests', 'fixtures', 'pyeonje_paste_2027.txt'), 'utf8');
  const paste41Items = ExcelIO.parseCurriculumText(paste41Text);
  const classes41 = Core.buildClassesFromGradeCounts({ 1: 1, 2: 1, 3: 1 });
  const teachers41 = [
    { id: 'T_KOR', name: '김국어', subject: '국어', homeroomClassId: '1-1', isActive: true },
    { id: 'T_MATH', name: '이수학', subject: '수학', homeroomClassId: '2-1', isActive: true },
    { id: 'T_ENG', name: '박영어', subject: '영어', homeroomClassId: '3-1', isActive: true },
    { id: 'T_SOC', name: '김사회', subject: '사회, 역사', subjects: ['사회', '역사'], isActive: true },
    { id: 'T_SCI', name: '조과학', subject: '과학', isActive: true },
    { id: 'T_PE', name: '홍체육', subject: '체육', isSportsTeacher: true, isActive: true },
    { id: 'T_CAR', name: '최진로', subject: '진로와직업, 진로', subjects: ['진로와직업', '진로'], isActive: true },
    { id: 'T_INF', name: '정정보', subject: '정보, 인공지능과문제해결', subjects: ['정보', '인공지능과문제해결'], isActive: true }
  ];
  let assigns41 = [];
  let expectedCount41 = null;
  for (let v = 1; v <= 5; v++) {
    assigns41 = Core.buildAssignmentsFromCurriculumForSchool(paste41Items, 1, classes41, teachers41, {
      schoolYear: '2027',
      existingAssignments: assigns41
    });
    if (expectedCount41 === null) expectedCount41 = assigns41.length;
    assert.strictEqual(assigns41.length, expectedCount41, '2단계 ' + v + '회차 재반영 후 행 수 불변');
    assert.strictEqual(Core.findDuplicateAssignments(assigns41, paste41Items).duplicateCount, 0, '2단계 ' + v + '회차 중복 0건');
  }
  assigns41.forEach(a => {
    assert.ok(String(a.id).startsWith('2027-1-' + a.classId + '-'), '고정 배정ID 형식(학년도-학기-학급-과목): ' + a.id);
  });
  ['1-1', '2-1', '3-1'].forEach(cid => {
    const sumH = assigns41.filter(a => a.classId === cid).reduce((s, a) => s + Number(a.weeklyHours || 0), 0);
    assert.strictEqual(sumH, 33, cid + ' 주당 합계 33시수');
  });
  const a11 = assigns41.filter(a => a.classId === '1-1');
  assert.ok(a11.some(a => a.subject === '국어'), '1-1 국어 배정 존재');
  assert.ok(a11.some(a => a.subject === '수학'), '1-1 수학 배정 존재');
  assert.ok(a11.some(a => a.subject === '영어'), '1-1 영어 배정 존재');
  assert.strictEqual(a11.filter(a => a.subject.startsWith('주제선택(')).length, 5, '1-1 주제선택 5행');
  assert.strictEqual(a11.find(a => a.subject === '창체(고정)').weeklyHours, 2, '1-1 창체(고정) 2시간');
  const sciSum41 = assigns41.filter(a => a.department === '과학' || a.subject === '과학').reduce((s, a) => s + Number(a.weeklyHours || 0), 0);
  assert.strictEqual(sciSum41, 11, '과학 총 시수 11시간 (1-1:3 + 주제선택:1 + 2-1:4 + 3-1:3)');
  const subjSum41 = Core.summarizeTeachersBySubject(teachers41, paste41Items);
  assert.ok(!subjSum41.some(s => s.subject.indexOf(',') !== -1), '과목별 요약에 쉼표 묶음 키 없음');

  // 중복 데이터 정리 테스트 (최신 버전만 남김)
  const dupInput = assigns41.concat([
    Object.assign({}, assigns41.find(a => a.classId === '1-1' && a.subject === '과학'), { weeklyHours: 99 })
  ]);
  assert.strictEqual(Core.findDuplicateAssignments(dupInput, paste41Items).duplicateCount, 1, '중복 1건 검출');
  const dedupOut = Core.deduplicateAssignments(dupInput, '2027', paste41Items, true);
  assert.strictEqual(dedupOut.removedCount, 1, '중복 1건 제거');
  assert.strictEqual(dedupOut.cleaned.find(a => a.classId === '1-1' && a.subject === '과학').weeklyHours, 99, '최신 버전 유지');

  console.log('42. ⑧ 시간표 만들기: 교사 주당시수 > 주간 칸 사전 경고 · 창체 고정 칸 이중배치 방지 · 못 넣은 수업 보고 검증...');
  const dp42 = { '월': 7, '화': 7, '수': 6, '목': 7, '금': 6 }; // 33칸
  const cls42 = [{ id: '1-1', grade: 1 }, { id: '2-1', grade: 2 }];
  const t42 = [{ id: 'TA', name: '가교사' }, { id: 'TB', name: '나교사' }, { id: 'TC', name: '다교사', unavailableSlots: ['월', '화'] }];
  const mk42 = (cid, subj, tid, h, extra) => Object.assign({ id: cid + '_' + subj, classId: cid, subject: subj, teacherId: tid, weeklyHours: h, semester: 1 }, extra || {});
  // TA 18+17 = 35시간 > 33칸 → 반드시 겹침, 사전 경고 필요
  const over42 = [mk42('1-1', '국어', 'TA', 18), mk42('1-1', '수학', 'TB', 15), mk42('2-1', '국어', 'TA', 17), mk42('2-1', '수학', 'TB', 16)];
  const cap42 = Core.computeTeacherCapacityIssues(t42, over42, dp42);
  assert.strictEqual(cap42.length, 1, 'TA 1명만 초과');
  assert.strictEqual(cap42[0].hours, 35);
  assert.strictEqual(cap42[0].capacity, 33);
  // 출강 불가(월·화)인 TC는 6+7+6=19칸만 가능
  assert.strictEqual(Core.computeTeacherCapacityIssues(t42, [mk42('1-1', '과학', 'TC', 20)], dp42)[0].capacity, 19, '출강 불가 요일은 칸에서 뺌');
  const vol42 = Core.validateSchoolTotalVolume({ classes: cls42, teachers: t42, assignments: over42, settings: { activeSemester: 1, dayPeriods: dp42 } });
  assert.strictEqual(vol42.ok, false, '교사 초과가 있으면 ⑥·⑦ 검사도 막아야 함');
  assert.ok(vol42.causeMessages.some(m => m.indexOf('가교사 주 35시간 > 수업 가능 33칸') !== -1), '원인 문구: ' + vol42.causeMessages.join(' / '));
  const sa42 = Core.generateTimetableSA({ teachers: t42, classes: cls42, assignments: over42, dayPeriods: dp42, maxIterations: 300 });
  assert.strictEqual(sa42.capacityIssues.length, 1, '생성 결과에도 초과 교사 보고');

  // 창체(고정) 2시간 + 고정 칸(수6·목7) 2칸 → 창체가 두 번 놓이지 않고 33칸에 정확히 들어가야 함
  const fx42 = [{ dayOfWeek: '수', period: 6, grade: 'all', semester: 'all', content: '창체' }, { dayOfWeek: '목', period: 7, grade: 'all', semester: 'all', content: '창체' }];
  const ok42 = [mk42('1-1', '국어', 'TA', 16), mk42('1-1', '수학', 'TB', 15), mk42('1-1', '창체(고정)', 'TA', 2, { category: '창체' }),
    mk42('2-1', '국어', 'TB', 16), mk42('2-1', '수학', 'TA', 15), mk42('2-1', '창체(고정)', 'TB', 2, { category: '창체' })];
  const sa42b = Core.generateTimetableSA({ teachers: t42, classes: cls42, assignments: ok42, fixedSlots: fx42, semester: 1, dayPeriods: dp42, maxIterations: 300 });
  assert.strictEqual(sa42b.unplaced.length, 0, '창체를 고정 칸과 이중으로 놓지 않으면 못 넣은 수업 0: ' + JSON.stringify(sa42b.unplaced));
  ['1-1', '2-1'].forEach(cid => {
    const cells = sa42b.baseTimetable.filter(s => s.classId === cid);
    assert.strictEqual(cells.length, 33, cid + ' 33칸');
    assert.strictEqual(cells.filter(s => String(s.subject).indexOf('창체') !== -1).length, 2, cid + ' 창체 2칸(고정 칸만)');
    assert.strictEqual(cells.filter(s => s.subject === '국어').length + cells.filter(s => s.subject === '수학').length, 31, cid + ' 교과 31칸 모두 배치');
  });
  // 칸보다 수업이 많으면 조용히 버리지 않고 unplaced로 보고
  const sa42c = Core.generateTimetableSA({ teachers: t42, classes: [cls42[0]], assignments: [mk42('1-1', '국어', 'TA', 20), mk42('1-1', '수학', 'TB', 15)], dayPeriods: dp42, maxIterations: 50 });
  assert.strictEqual(sa42c.unplaced.length, 2, '35시간 중 33칸만 들어가고 2시간은 보고');

  // 43. 2단계 '학년별 창체 칸'을 바꾸면 수업배정(교과 칸 수) · 고정 칸 잠금이 함께 바뀌어야 함
  console.log('43. ② 창체 칸 0·1칸 선택 → 교과 배분 33 · ⑧ 고정 칸 잠금 연동 검증...');
  const cur43 = [
    ['국어', 64], ['역사', 48], ['도덕', 32], ['수학', 64], ['과학', 64], ['기술·가정', 48], ['체육', 51],
    ['음악', 17], ['미술', 17], ['영어', 48], ['보건', 17], ['진로와 직업', 17]
  ].map(([subject, h]) => ({ grade: 2, semester: 1, category: '교과', subject, department: subject, semesterHours: h, weeklyHours: Math.round(h / 17 * 100) / 100 }))
    .concat([{ grade: 2, semester: 1, category: '학교자율', subject: '인공지능과 문제해결', department: '정보', semesterHours: 34, weeklyHours: 2 },
      { grade: 2, semester: 1, category: '창체', subject: '창체', department: '담임', semesterHours: 40, weeklyHours: 2.35 }]);
  const cls43 = [{ id: '2-1', grade: 2 }];
  const sum43 = (rows) => rows.reduce((a, r) => a + (Number(r.weeklyHours) || 0), 0);
  [[2, 1], [1, 1], [0, 1]].forEach(([cr, sp]) => {
    const gf = { '2-1': { creativeSlots: cr, sportsSlots: sp } };
    const rows = Core.buildAssignmentsFromCurriculumForSchool(cur43, 1, cls43, [], { gradeFixedSlots: gf, settings: { gradeFixedSlots: gf } });
    assert.strictEqual(sum43(rows), 33, '창체 ' + cr + '칸: 학급 합계 33 (' + rows.map(r => r.subject + r.weeklyHours).join(' ') + ')');
    assert.strictEqual(sum43(rows.filter(r => r.subject === '창체(고정)')), cr, '창체(고정) ' + cr + '시간');
    // 33 배분 후보도 같은 교과 칸 수를 채워야 함(2-1 학교자율은 주간 시간표 밖이므로 제외)
    const d43 = Core.generateFixed33Distributions(cur43, 2, 1, { creativeSlots: cr, sportsSlots: sp, excludeSchoolAutonomy: true });
    assert.strictEqual(d43.candidates[0].distribution.reduce((a, x) => a + x.weeklyHours, 0), 33 - cr - sp, '33 배분안 합 = 교과 칸');
  });
  // 예전 칸 수(창체 2)로 고른 배분안이 남아 있어도, 창체 1칸이면 새 칸 수로 다시 계산
  const stale43 = Core.generateFixed33Distributions(cur43, 2, 1, { creativeSlots: 2, sportsSlots: 1, excludeSchoolAutonomy: true }).candidates[0].distribution;
  // SPEC 방식(학교자율 포함) 배분안을 골라 둔 경우도 수업배정은 33이어야 함 (예전: 학교자율 2칸이 빠져 31/33)
  const spec43 = Core.generateFixed33Distributions(cur43, 2, 1, { creativeSlots: 2, sportsSlots: 1 }).candidates[0].distribution;
  const gf43s = { '2-1': { creativeSlots: 2, sportsSlots: 1 } };
  assert.strictEqual(sum43(Core.buildAssignmentsFromCurriculumForSchool(cur43, 1, cls43, [], { gradeFixedSlots: gf43s, settings: { gradeFixedSlots: gf43s, fixed33_dist_2_1: spec43 } })), 33, '학교자율 포함 배분안을 골라도 33');
  const gf43 = { '2-1': { creativeSlots: 1, sportsSlots: 1 } };
  const rows43 = Core.buildAssignmentsFromCurriculumForSchool(cur43, 1, cls43, [], { gradeFixedSlots: gf43, settings: { gradeFixedSlots: gf43, fixed33_dist_2_1: stale43 } });
  assert.strictEqual(sum43(rows43), 33, '낡은 배분안이 있어도 33');
  // ⑧ 고정 칸: 창체 0칸이면 수6·7을 잠그지 않고, 1칸이면 1칸만 잠근다
  const fx43 = [{ dayOfWeek: '수', period: 6, grade: 'all', semester: 'all', content: '창체' }, { dayOfWeek: '수', period: 7, grade: 'all', semester: 'all', content: '창체' }];
  const cls43b = [{ id: '1-1', grade: 1 }, { id: '2-1', grade: 2 }];
  const lk0 = Core.buildLockedSlotsFromFixed(fx43, cls43b, [], 1, { '2-1': { creativeSlots: 0, sportsSlots: 1 } });
  assert.strictEqual(lk0.filter(l => l.classId === '2-1').length, 0, '2학년 창체 0칸: 잠금 없음');
  assert.strictEqual(lk0.filter(l => l.classId === '1-1').length, 2, '1학년은 기본 2칸 잠금');
  const lk1 = Core.buildLockedSlotsFromFixed(fx43, cls43b, [], 1, { '2-1': { creativeSlots: 1, sportsSlots: 1 } });
  assert.strictEqual(lk1.filter(l => l.classId === '2-1').length, 1, '2학년 창체 1칸: 1칸만 잠금');
  // 창체 0칸으로 만든 배정 + 고정 칸 켜고 생성 → 33칸 모두 교과·스클로 채우고 못 넣은 수업 0
  const gf43z = { '2-1': { creativeSlots: 0, sportsSlots: 1 } };
  const rows43z = Core.buildAssignmentsFromCurriculumForSchool(cur43, 1, cls43, [], { gradeFixedSlots: gf43z, settings: { gradeFixedSlots: gf43z } });
  const tch43 = [];
  rows43z.forEach((r, i) => { r.teacherId = 'X' + i; tch43.push({ id: 'X' + i, name: '교사' + i }); });
  const dp43 = { '월': 7, '화': 7, '수': 7, '목': 6, '금': 6 };
  const sa43 = Core.generateTimetableSA({ teachers: tch43, classes: cls43, assignments: rows43z, fixedSlots: fx43, gradeFixedSlots: gf43z, semester: 1, dayPeriods: dp43, maxIterations: 200 });
  assert.strictEqual(sa43.unplaced.length, 0, '창체 0칸: 못 넣은 수업 0 ' + JSON.stringify(sa43.unplaced));
  assert.strictEqual(sa43.baseTimetable.filter(s => s.classId === '2-1' && String(s.subject).indexOf('창체') !== -1).length, 0, '창체 칸 없음');

  // 44. 2단계 배분 조합: 가능한 조합을 모두 돌려주고, 모든 조합의 합 = 교과 칸 (칸이 모자라는 경우 포함)
  console.log('44. ② 33 배분 가능한 조합 전체 · 칸 모자람(-1) 조합 · 직접 만든 조합 반영 검증...');
  [[0, 1], [2, 1], [3, 2]].forEach(([cr, sp]) => {
    const r44 = Core.generateFixed33Distributions(cur43, 2, 1, { creativeSlots: cr, sportsSlots: sp, excludeSchoolAutonomy: true });
    const T44 = 33 - cr - sp;
    assert.ok(r44.candidates.length >= 1 && r44.totalCombos >= 1, '조합 1개 이상');
    r44.candidates.forEach(c => assert.strictEqual(c.distribution.reduce((a, x) => a + x.weeklyHours, 0), T44, '조합 합 = 교과 ' + T44 + '칸 (' + c.summaryText + ')'));
    for (let i = 1; i < r44.candidates.length; i++) if (!r44.candidates[i].tags.length) assert.ok(r44.candidates[i].swapCount >= r44.candidates[0].swapCount, '교체 수 적은 순');
  });
  const r44a = Core.generateFixed33Distributions(cur43, 2, 1, { creativeSlots: 0, sportsSlots: 1, excludeSchoolAutonomy: true });
  assert.ok(r44a.totalCombos > 20, '20개 넘게 모두 돌려줌 (실제 ' + r44a.totalCombos + ')');
  // 직접 만든 조합(CUSTOM)도 합이 맞으면 수업배정에 그대로 쓰임
  const custom44 = r44a.candidates[5].distribution.map(d => Object.assign({}, d));
  const gf44 = { '2-1': { creativeSlots: 0, sportsSlots: 1 } };
  const rows44 = Core.buildAssignmentsFromCurriculumForSchool(cur43, 1, cls43, [], { gradeFixedSlots: gf44, settings: { gradeFixedSlots: gf44, fixed33_2_1: 'CUSTOM', fixed33_dist_2_1: custom44 } });
  custom44.forEach(d => assert.strictEqual(rows44.find(r => r.subject === d.subject.replace(/\s+/g, '')).weeklyHours, d.weeklyHours, d.subject + ' 직접 정한 주당 시간'));

  // 45. 2단계: 편제 그대로면 주 35시수(2-1) → 33에 맞추는 방법 비교 · 학교자율 매주 운영 선택 연동
  console.log('45. ② 2-1 편제 그대로 35시수 안내 · 창체 칸 × 학교자율 운영 방법 비교 · 선택 반영 검증...');
  const sc45 = Core.analyzeGrade33Scenarios(cur43, 2, 1, {});
  assert.deepStrictEqual([sc45.asIs.subject, sc45.asIs.autonomy, sc45.asIs.creative, sc45.asIs.sports, sc45.asIs.total], [30, 2, 2, 1, 35], '교과30+학교자율2+창체2+스클1=35');
  assert.strictEqual(sc45.over33, 2, '33보다 2시간 많음');
  assert.strictEqual(sc45.scenarios.length, 6, '창체 2·1·0칸 × 학교자율 매주/밖 = 6가지');
  sc45.scenarios.forEach(x => {
    assert.strictEqual(x.subjectTargetSlots + x.creativeSlots + x.sportsSlots, 33, x.title + ' 33칸');
    assert.ok(x.pros.length + x.cons.length > 0, x.title + ' 장단점 설명');
  });
  const rec45 = sc45.scenarios.find(x => x.recommended);
  // 2026-12-11: 추천 = 감축 전 시수(÷17 반올림)로 두면 딱 맞아 나중에 고칠 과목이 없는 방법
  assert.ok(rec45.id === 'S_2_1_out' && rec45.fixSubjects.length === 0, '추천: 창체 2칸 + 학교자율 밖 (고칠 과목 0): ' + rec45.title + ' ' + rec45.fixSubjects);
  assert.strictEqual(sc45.scenarios.find(x => x.id === 'S_0_1_in').fixSubjects.length, 0, '창체 고정 안 함 + 학교자율 매주도 고칠 과목 0');
  assert.strictEqual(rec45.reducedHours, 23, '학교자율 위해 줄인 1주분 = 23h (+ 창체 남는 11h = 34h)');
  const d45 = Core.generateFixed33Distributions(cur43, 2, 1, { creativeSlots: 2, sportsSlots: 1, excludeSchoolAutonomy: true });
  assert.ok(d45.candidates[0].isRoundBase, '첫 조합 = 감축 전 시수 기준안');
  assert.strictEqual(d45.candidates[0].summaryText, '국어4 · 역사3 · 도덕2 · 수학4 · 과학4 · 기술·가정3 · 체육3 · 음악1 · 미술1 · 영어3 · 보건1 · 진로와 직업1', '감축 전 시수 = 반올림');
  assert.strictEqual(sc45.scenarios.find(x => x.id === 'S_1_1_in').moveHours, 19, '창체 1칸 + 학교자율 매주: 옮길 시간 19h');
  assert.strictEqual(sc45.scenarios.find(x => x.isCurrent).id, 'S_2_1_out', '지금(기본) = 창체 2 + 학교자율 밖');
  assert.strictEqual(sc45.scenarios.find(x => x.isCurrent).moveHours, 34, '기본 방법은 옮길 시간 34h');
  // 학교자율 매주 운영을 고르면 수업배정에 인공지능 행이 들어가고 33을 유지
  const gf45 = { '2-1': { creativeSlots: 1, sportsSlots: 1 } };
  const rows45 = Core.buildAssignmentsFromCurriculumForSchool(cur43, 1, cls43, [], { gradeFixedSlots: gf45, settings: { gradeFixedSlots: gf45, autonomyOutside_2_1: false } });
  assert.ok(rows45.some(r => r.category === '학교자율'), '학교자율 행 포함');
  assert.strictEqual(sum43(rows45), 33, '학교자율 매주 운영 + 창체 1칸 = 33');
  assert.strictEqual(Core.isAutonomyOutside({}, 2, 1), true, '기본값: 2-1 학교자율은 밖');
  assert.strictEqual(Core.isAutonomyOutside({}, 1, 2), false, '기본값: 그 외는 매주');

  // 46. 17주 고정 시간표 조합 도우미 엔진 — 개발 지침 13장 수용 테스트
  console.log('46. 17주 조합 도우미 compute·proposals 수용 테스트(편제표 2-1 · 예시 · 불가 · 합계 불일치)...');
  const p46 = () => TT17.defaultState('2학년 1학기', JSON.parse(JSON.stringify(TT17.PRESET_2_1)));
  const r46base = TT17.compute(p46());
  assert.strictEqual(r46base.total, 561, '합계 561');
  assert.strictEqual(TT17.PRESET_2_1.filter(r => r.kind === '교과' && TT17.isOneWeekCut(r.hours)).length, 7, '1주 감축형 7과목');
  assert.strictEqual(r46base.giveTotal, 23, '비켜 주기 총 23');
  const props46 = TT17.proposals(p46());
  const exp46 = {
    common: { rec: true, match: true, hak: 'weeks', swaps: 11, changes: 23, cw: 17, ch: '0~0' },
    week: { rec: false, match: false, hak: 'fixed', swaps: 0, changes: 23, cw: 1, ch: '0~11' },
    month: { rec: false, match: false, hak: 'fixed', swaps: 0, changes: 23, cw: 4, ch: '0~3' },
    own: { rec: false, match: false, hak: 'weeks', swaps: 0, changes: 23, cw: 17, ch: '0~1' }
  };
  assert.deepStrictEqual(props46.map(c => c.id), ['common', 'week', 'month', 'own'], '제안 4개');
  props46.forEach(c => {
    const e = exp46[c.id];
    const r = c.result;
    assert.ok(c.ok, c.id + ' 가능');
    assert.deepStrictEqual([!!c.recommended, c.match, c.cfg.hak.mode, r.swaps, r.changes, r.changedWeeks, r.chMin + '~' + r.chMax],
      [e.rec, e.match, e.hak, e.swaps, e.changes, e.cw, e.ch], c.id + ' 지표');
  });
  const rc46 = props46[0].result;
  assert.strictEqual(rc46.R, 0, 'common R=0');
  assert.deepStrictEqual(rc46.weeks.filter(o => o.swap).map(o => o.w), [1, 3, 4, 6, 7, 9, 11, 12, 14, 15, 17], 'common 교체 주차');
  assert.ok(rc46.weeks.every(o => o.hak === 2), 'common 학자시 주 2');
  assert.strictEqual(rc46.fixed.reduce((a, f) => a + f.slots, 0), 33, 'common 고정 33 (교과30+창체2+스클1)');
  const rw46 = props46[1].result.weeks[16];
  assert.deepStrictEqual([rw46.gives.length, rw46.club, rw46.ch], [23, 12, 11], 'week: 17주 비켜 주기 23·동아리 12·창체 11');
  const rm46 = props46[2].result.weeks.filter(o => o.gives.length);
  assert.deepStrictEqual(rm46.map(o => o.w), [4, 8, 12, 16], 'month: 4·8·12·16주만');
  assert.strictEqual(rm46.reduce((a, o) => a + o.gives.length, 0), 23, 'month 비켜 주기 합 23');
  assert.ok(rm46.every(o => o.club === 3 && o.ch >= 2 && o.ch <= 3), 'month 동아리 3·창체 2~3');
  // 테스트 2 — 예시
  const r46s = TT17.compute(TT17.sampleState());
  assert.deepStrictEqual([r46s.ok, r46s.R, r46s.changes, r46s.changedWeeks, r46s.chMin, r46s.chMax], [true, 3, 7, 6, 0, 3], '예시 결과');
  // 테스트 3 — 불가
  const s46a = TT17.sampleState(); s46a.hak.weeks = [9];
  assert.ok(/^12주, 16주에 칸이 모자랍니다/.test(TT17.compute(s46a).errors[0]), '학자시 9주 몰기 → 12·16주 부족');
  const s46b = TT17.sampleState(); s46b.order = 'changche'; s46b.chFixed = 2;
  assert.ok(!TT17.compute(s46b).ok, '창체 2칸 고정 → 불가');
  const w46 = TT17.proposals(TT17.sampleState()).find(c => c.id === 'week');
  assert.ok(!w46.ok && /17주/.test(w46.result.errors[0]), '예시 한 주 통째로 → 17주 부족');
  const s46c = p46(); s46c.club = { mode: 'block', weeks: [17] };
  assert.ok(TT17.compute(s46c).ok, '편제표 block[17] 가능(같은 과목 한 주 여러 번 비켜 주기)');
  // 테스트 4 — 합계 불일치
  const s46d = p46(); s46d.rows[0].hours += 1;
  const pd46 = TT17.proposals(s46d);
  assert.ok(pd46.every(c => !c.ok) && /562시간/.test(pd46[0].result.errors[0]), '562 → 모두 불가 + 합계 문구');
  // 앱 편제 → 도우미 행 (창체 비고 나누기)
  const rows46 = TT17.rowsFromCurriculum(cur43.map(r => r.category === '창체' ? Object.assign({}, r, { note: '자율10·동아리12·스포츠클럽17·진로1' }) : r), 2, 1);
  assert.strictEqual(rows46.reduce((a, r) => a + r.hours, 0), 561, '편제 행 변환 합 561');
  assert.deepStrictEqual(rows46.filter(r => r.kind !== '교과').map(r => r.kind + r.hours), ['학자시34', '창체10', '동아리12', '고정 활동17', '창체1'], '창체 비고 나누기');

  assert.deepStrictEqual(rows46.filter(r => r.kind !== '교과').map(r => r.kind + r.hours), ['학자시34', '창체10', '동아리12', '고정 활동17', '창체1'], '창체 비고 나누기');

  console.log('47. 15장 교체 가능 시간 찾기 개선 (5단계 분류·연쇄·보강·공휴일·시수대차·트랜잭션·이름오류) 검증...');
  // 작은 가상 데이터 (1-1, 1-2 두 학급, 월 2026-12-21 ~ 금 2026-12-25)
  const s47 = {
    settings: { dayPeriods: { '월': 3, '화': 3, '수': 3, '목': 3, '금': 3 }, holidays: [], activeSemester: 1, maxWeeklySubs: 3, maxMonthlySubs: 10 },
    classes: [{ id: '1-1', grade: 1, classNum: 1 }, { id: '1-2', grade: 1, classNum: 2 }],
    teachers: [
      { id: 'T_A', name: '김국어', subject: '국어', homeroomClassId: '1-1', unavailableSlots: ['화'], isActive: true },
      { id: 'T_B', name: '이수학', subject: '수학', unavailableSlots: [], isActive: true },
      { id: 'T_C', name: '박영어', subject: '영어', unavailableSlots: [], isActive: true },
      { id: 'T_D', name: '최과학', subject: '과학', unavailableSlots: [], isActive: true },
      { id: 'T_A2', name: '한국어', subject: '국어', unavailableSlots: [], isActive: true }
    ],
    assignments: [
      { id: 'A1', grade: 1, semester: 1, classId: '1-1', subject: '국어', teacherId: 'T_A', weeklyHours: 1, targetSemesterHours: 64 },
      { id: 'A2', grade: 1, semester: 1, classId: '1-1', subject: '수학', teacherId: 'T_B', weeklyHours: 1, targetSemesterHours: 64 },
      { id: 'A3', grade: 1, semester: 1, classId: '1-1', subject: '영어', teacherId: 'T_C', weeklyHours: 1, targetSemesterHours: 48 }
    ],
    baseTimetable: [
      // 월요일 1교시: 1-1 국어(A), 1-2 영어(C)
      { dayOfWeek: '월', period: 1, classId: '1-1', assignId: 'A1', subject: '국어', teacherId: 'T_A' },
      { dayOfWeek: '월', period: 1, classId: '1-2', assignId: 'C1', subject: '영어', teacherId: 'T_C' },
      // 월요일 2교시: 1-1 영어(C) -> 맞교환 가능 (A는 월2 비어있음, C는 월1에 1-2? 아니 T_D로 테스트)
      { dayOfWeek: '월', period: 2, classId: '1-1', assignId: 'A3', subject: '영어', teacherId: 'T_D' },
      // 월요일 3교시: 1-1 수학(B) — B는 월1에 1-2 수업 없음(아래서 별도 테스트), A는 월3 비어있음
      { dayOfWeek: '월', period: 3, classId: '1-1', assignId: 'A2', subject: '수학', teacherId: 'T_B' },
      // 화요일 1교시: 1-1 수학(B) -> A가 화요일 출강 불가 -> ⛔ 불가
      { dayOfWeek: '화', period: 1, classId: '1-1', assignId: 'A2', subject: '수학', teacherId: 'T_B' },
      // 수요일 1교시: 1-1 영어(C) — C가 월1 1-2에 배정되어 있어 연쇄 교체 케이스!
      { dayOfWeek: '수', period: 1, classId: '1-1', assignId: 'A3', subject: '영어', teacherId: 'T_C' },
      // 수요일 2교시: 1-2 과학(D) — 1-2의 c' 후보 (D는 월1 비어 있고, C는 수2 비어 있음)
      { dayOfWeek: '수', period: 2, classId: '1-2', assignId: 'C2', subject: '과학', teacherId: 'T_D' },
      // 목요일 1교시: 1-1 수학(B) — A가 목1에 1-2 수업이 있고, B는 월1에 1-2 수업이 있어 양쪽 충돌!
      { dayOfWeek: '목', period: 1, classId: '1-1', assignId: 'A2', subject: '수학', teacherId: 'T_B' },
      { dayOfWeek: '목', period: 1, classId: '1-2', assignId: 'C3', subject: '국어', teacherId: 'T_A' },
      // 금요일(12/25 성탄절) 1교시: 공휴일 -> ⛔ 공휴일
      { dayOfWeek: '금', period: 1, classId: '1-1', assignId: 'A2', subject: '수학', teacherId: 'T_B' }
    ],
    exams: [],
    changes: []
  };
  const cache47 = Core.build4WeekEffectiveGridCache(s47, '2026-12-21');
  const busy47 = Core.buildTeacherBusyIndex(cache47.dayCellsByDate);

  // 1) 맞교환 가능 (월1 A↔월2 D)
  const r47_1 = Core.classifySwapSlot(s47, cache47, busy47, '2026-12-21', 1, '2026-12-21', 2, '1-1', { todayStr: '2026-12-21' });
  assert.strictEqual(r47_1.grade, 'swap', '15-9 #1: 맞교환 가능');

  // 2) 기준일 기배정 → 연쇄 교체 (월1 A ↔ 수1 C, C가 월1 1-2에 배정 → 1-2 월1↔수2 맞교환)
  const r47_2 = Core.classifySwapSlot(s47, cache47, busy47, '2026-12-21', 1, '2026-12-23', 1, '1-1', { todayStr: '2026-12-21', maxDepth: 2 });
  assert.strictEqual(r47_2.grade, 'chain', '15-9 #2: 연쇄 교체 가능');
  assert.strictEqual(r47_2.bestBundle.swapCount, 2, '15-9 #2: 2건 묶음');

  // 3) 양쪽 충돌 (목1에 A가 1-2, 월1에 B가 1-2인 상태로 깊이 2 vs 깊이 3)
  const s47d = JSON.parse(JSON.stringify(s47));
  s47d.baseTimetable.push({ dayOfWeek: '월', period: 1, classId: '1-2', assignId: 'C4', subject: '수학', teacherId: 'T_B' }); // B 중복 대신 수요일로 교체
  s47d.baseTimetable = s47d.baseTimetable.filter(x => !(x.dayOfWeek === '월' && x.period === 1 && x.classId === '1-2'));
  s47d.baseTimetable.push({ dayOfWeek: '월', period: 1, classId: '1-2', assignId: 'C4', subject: '수학', teacherId: 'T_B' });
  s47d.baseTimetable.push({ dayOfWeek: '수', period: 3, classId: '1-2', assignId: 'C5', subject: '과학', teacherId: 'T_D' });
  s47d.baseTimetable.push({ dayOfWeek: '목', period: 2, classId: '1-2', assignId: 'C6', subject: '영어', teacherId: 'T_C' });
  // T_D가 목1에 없는지 확인됨 -> 깊이 2면 conflict(보강 후보 없음으로 만들기 위해 T_A2 제외)
  const s47dNoSub = JSON.parse(JSON.stringify(s47d));
  s47dNoSub.teachers = s47dNoSub.teachers.filter(t => t.id !== 'T_A2');
  const cache47d = Core.build4WeekEffectiveGridCache(s47dNoSub, '2026-12-21');
  const busy47d = Core.buildTeacherBusyIndex(cache47d.dayCellsByDate);
  const r47_3_d2 = Core.classifySwapSlot(s47dNoSub, cache47d, busy47d, '2026-12-21', 1, '2026-12-24', 1, '1-1', { todayStr: '2026-12-21', maxDepth: 2 });
  assert.strictEqual(r47_3_d2.grade, 'conflict', '15-9 #3: 양쪽 충돌 깊이2 -> conflict');
  const r47_3_d3 = Core.classifySwapSlot(s47dNoSub, cache47d, busy47d, '2026-12-21', 1, '2026-12-24', 1, '1-1', { todayStr: '2026-12-21', maxDepth: 3 });
  assert.strictEqual(r47_3_d3.grade, 'chain', '15-9 #3: 양쪽 충돌 깊이3 -> chain');
  assert.strictEqual(r47_3_d3.bestBundle.swapCount, 3, '15-9 #3: 3건 묶음');

  // 4) 보강 (A교사만 목1에 충돌, 같은 교과 T_A2(한국어) 빈 교사 존재 -> 보강 + 장부 차이 0)
  const s47sub = JSON.parse(JSON.stringify(s47));
  s47sub.baseTimetable = s47sub.baseTimetable.filter(x => !(x.dayOfWeek === '수' && x.period === 2 && x.classId === '1-2'));
  s47sub.baseTimetable = s47sub.baseTimetable.filter(x => !(x.dayOfWeek === '월' && x.period === 2));
  const cache47sub = Core.build4WeekEffectiveGridCache(s47sub, '2026-12-21');
  const busy47sub = Core.buildTeacherBusyIndex(cache47sub.dayCellsByDate);
  const r47_4 = Core.classifySwapSlot(s47sub, cache47sub, busy47sub, '2026-12-21', 1, '2026-12-24', 1, '1-1', { todayStr: '2026-12-21', maxDepth: 2 });
  assert.strictEqual(r47_4.grade, 'substitute', '15-9 #4: 보강 가능');
  assert.strictEqual(r47_4.substitute.teacherName, '한국어', '15-9 #4: 대체 교사 이름(같은 교과 우선)');
  assert.strictEqual(r47_4.ledgerDelta, 0, '15-9 #4: 같은 교과 보강 시 장부 차이 0');

  // 5) 공휴일(12/25 성탄절) -> ⛔ 불가 "공휴일"
  const r47_5 = Core.classifySwapSlot(s47, cache47, busy47, '2026-12-21', 1, '2026-12-25', 1, '1-1', { todayStr: '2026-12-21' });
  assert.strictEqual(r47_5.grade, 'blocked', '15-9 #5: 12/25 공휴일 차단');
  assert.ok(r47_5.reason.includes('공휴일'), '15-9 #5: 사유에 공휴일 포함');
  const clsAll47 = Core.classifySwapSlots4Weeks(s47, '2026-12-21', 1, '1-1', '2026-12-21');
  assert.ok(!clsAll47.candidates.some(c => c.date === '2026-12-25'), '15-9 #5: 12/25 후보 미포함');

  // 6) 출강 불가일 (A교사 화요일 불가)
  const r47_6 = Core.classifySwapSlot(s47, cache47, busy47, '2026-12-21', 1, '2026-12-22', 1, '1-1', { todayStr: '2026-12-21' });
  assert.strictEqual(r47_6.grade, 'blocked', '15-9 #6: 출강 불가일 ⛔');

  // 7) 학기 경계 경고
  const led47 = Core.previewSwapLedger(s47, '1-1', { subject: '국어' }, { subject: '수학' }, { sourceSemester: 1, targetSemester: 2 });
  assert.strictEqual(led47.sameSemester, false);
  assert.ok(led47.warnings[0].includes('학기 시수 차이 발생(국어 1학기 −1, 2학기 +1)'), '15-9 #7: 학기 경계 경고');

  // 8) 트랜잭션 롤백 (연쇄 2건 중 두 번째가 충돌 -> 둘 다 적용 안 됨)
  const txBad = Core.validateSwapBundleTransaction(s47, [
    r47_2.bestBundle.changes[0],
    Object.assign({}, r47_2.bestBundle.changes[1], { items: [{ date: '2026-12-21', period: 1, classId: '1-1', teacherId: 'T_C', subject: '영어' }, { date: '2026-12-21', period: 1, classId: '1-2', teacherId: 'T_C', subject: '영어' }] })
  ]);
  assert.strictEqual(txBad.ok, false, '15-9 #8: 2번째 충돌 시 트랜잭션 실패');
  assert.strictEqual(txBad.applied.length, 0, '15-9 #8: 전체 롤백(0건 적용)');

  // 9) 오류 문구에 교사 ID 대신 이름 노출
  const dupVal = Shared.validateChange(s47, {
    type: 'sub', reasonType: 'trip', reason: '중복테스트', requesterId: 'T_A',
    items: [{ date: '2026-12-21', period: 1, classId: '1-1', teacherId: 'T_C', subject: '영어' }]
  });
  assert.strictEqual(dupVal.ok, false);
  assert.ok(dupVal.errors[0].includes('박영어') && !dupVal.errors[0].includes('T_C'), '15-9 #9: 교사 ID 대신 이름 표시: ' + dupVal.errors[0]);

  console.log('48. 교사 제약 등록부(5시트 해제·관리자 최신유지·SA 고정수업/출강불가 회피·교체 차단) 검증...');
  require('./tc.spec.js');
  // 5시트 근무 조건 시트에서 교사가 '목-7'을 지운 파일 생성 -> 올리면 해제, 내보낸 뒤 관리자 추가한 '금-1' 유지
  const s48 = Common.createSampleState('2026-12-14T00:00:00.000Z');
  s48.teachers[0] = TC.setConstraint(s48.teachers[0], '목', 7, 'noAssign', { at: '2026-12-14T01:00:00.000Z', by: '관리자' });
  s48.teachers[0] = TC.setConstraint(s48.teachers[0], '월', 4, 'noMove', { classId: '2-1', subject: '국어', at: '2026-12-14T01:00:00.000Z', by: '관리자' });
  const wbBytes48 = ExcelIO.buildTeacher5SheetXlsxBytes(s48, s48.teachers[0].id, 1);
  const parsed5 = await ExcelIO.parseAllSheetsFromXlsxBuffer(wbBytes48);
  // 내보낸 뒤 관리자가 금-1 추가 (더 늦은 시각)
  const futureAt = new Date(Date.now() + 60000).toISOString();
  s48.teachers[0] = TC.setConstraint(s48.teachers[0], '금', 1, 'noAssign', { at: futureAt, by: '관리자' });
  // 교사가 근무 조건 시트에서 목-7 삭제
  const condRows48 = parsed5.find(sh => Array.isArray(sh) && sh.some(r => r && r[0] === '기준일시'));
  assert.ok(condRows48, '5시트 근무 조건 시트 존재');
  assert.ok(condRows48.some(r => r[0] === '기준일시' && r[1]), '근무 조건 시트 기준일시 행 존재');
  assert.ok(condRows48.some(r => String(r[0]).indexOf('이동금지') !== -1), '근무 조건 시트 이동금지 행 존재');
  condRows48.forEach(r => { if (r[0] === '출강불가(요일/교시)') r[1] = ''; });
  const int48 = ExcelIO.integrateTeacher5SheetWorkbooks(s48, [{ fileName: '김민수.xlsx', sheets: parsed5 }]);
  const mergedT0 = int48.teachers.find(t => t.id === s48.teachers[0].id);
  assert.strictEqual(TC.slotState(mergedT0, '목', 7).state, 'free', '5시트에서 교사가 지운 목-7 해제됨');
  assert.strictEqual(TC.slotState(mergedT0, '금', 1).state, 'noAssign', '내보낸 뒤 관리자가 추가한 금-1 유지됨');

  // SA 생성기: 고정 수업(월 4교시 2-1 국어) 선배치 + 출강 불가(화) 회피 + 교체 화면 ⛔ 불가 사유
  const s48Sa = {
    settings: { dayPeriods: { '월': 5, '화': 5, '수': 5, '목': 5, '금': 5 }, holidays: [], activeSemester: 1 },
    classes: [{ id: '2-1', grade: 2, classNum: 1, isActive: true }],
    teachers: [
      TC.normalizeTeacher({
        id: 'T_K', name: '김국어', subject: '국어', unavailableSlots: ['화'],
        pinnedSlots: [{ day: '월', period: 4, classId: '2-1', subject: '국어' }], isActive: true
      }),
      TC.normalizeTeacher({ id: 'T_M', name: '이수학', subject: '수학', unavailableSlots: [], isActive: true })
    ],
    assignments: [
      { id: 'A_K', grade: 2, semester: 1, classId: '2-1', subject: '국어', teacherId: 'T_K', weeklyHours: 3 },
      { id: 'A_M', grade: 2, semester: 1, classId: '2-1', subject: '수학', teacherId: 'T_M', weeklyHours: 3 }
    ],
    fixedSlots: [],
    lockedSlots: [],
    baseTimetable: [],
    exams: [],
    changes: []
  };
  const sa48 = Core.generateTimetableSA(s48Sa);
  const pinnedSlot48 = sa48.baseTimetable.find(b => b.classId === '2-1' && b.dayOfWeek === '월' && b.period === 4);
  assert.ok(pinnedSlot48 && pinnedSlot48.teacherId === 'T_K' && pinnedSlot48.subject === '국어' && pinnedSlot48.locked, 'SA 고정 수업 월 4교시 2-1 국어 선배치');
  const tueViol48 = sa48.baseTimetable.filter(b => b.teacherId === 'T_K' && b.dayOfWeek === '화');
  assert.strictEqual(tueViol48.length, 0, 'SA 출강 불가(화)에 김국어 수업 0건');

  // 교체 판정: 고정 수업 칸은 ⛔ 불가 + 이름·요일·교시 사유
  s48Sa.baseTimetable = sa48.baseTimetable;
  const cache48 = Core.build4WeekEffectiveGridCache(s48Sa, '2026-12-21');
  const busy48 = Core.buildTeacherBusyIndex(cache48.dayCellsByDate);
  const mathSlot = sa48.baseTimetable.find(b => b.teacherId === 'T_M');
  const mathDate = ['월', '화', '수', '목', '금'].indexOf(mathSlot.dayOfWeek);
  const mathYmd = Core.addDaysYMD('2026-12-21', mathDate);
  const pinBlk = Core.classifySwapSlot(s48Sa, cache48, busy48, mathYmd, mathSlot.period, '2026-12-21', 4, '2-1', { todayStr: '2026-12-21' });
  assert.strictEqual(pinBlk.grade, 'blocked', '고정 수업 칸 교체 ⛔ 불가');
  assert.ok(pinBlk.reason.includes('김국어') && pinBlk.reason.includes('월') && pinBlk.reason.includes('4교시'), '고정 수업 사유에 이름·요일·교시 포함: ' + pinBlk.reason);

  console.log('\n[PASS] 모든 자동화 테스트(48개 시나리오) 통과! (55개 파일 통합: ' + elapsedMs + 'ms)');
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
