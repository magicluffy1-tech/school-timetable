/**
 * test/gas_roundtrip.spec.js
 * 실서버(Apps Script) 경로 검증: dist/gas/Code.gs 를 가짜 구글 시트(test/gas_mock.js)에서 그대로 실행해
 * "저장 → 다음 요청에서 시트로부터 다시 읽기"가 같은 값을 돌려주는지 확인한다.
 * 가짜 시트는 실제처럼 setValues 크기 불일치 오류, 셀 5만 자 제한, 텍스트 서식이 아니면 '1-1'·날짜·숫자 자동 변환을 흉내 낸다.
 * 실행: python build.py && node test/gas_roundtrip.spec.js   (2026-12-10 Claude 추가)
 */
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { createGas } = require('./gas_mock.js');
const Common = require(path.join(ROOT, 'src/common.js'));
const Shared = require(path.join(ROOT, 'src/shared.js'));

const ADMIN = 'admin@hanbit.ms.kr';
const g = createGas(path.join(ROOT, 'dist/gas/Code.gs'), { CLIENT_ID: 'cid', ADMIN_EMAILS: ADMIN });
const sample = Common.createSampleState(new Date().toISOString());
let fails = 0;
const check = (label, cond, extra) => {
  console.log((cond ? 'OK  ' : 'FAIL') + ' ' + label + (cond || !extra ? '' : ' :: ' + extra));
  if (!cond) fails++;
};
const run = (label, email, body) => {
  let r;
  try { r = g.call(email, body); } catch (e) { check(label, false, 'EXCEPTION ' + e.message); return null; }
  check(label, r.ok, r.ok ? '' : (r.errorCode + ' ' + r.error));
  return r;
};
const view = (email) => g.call(email || ADMIN, { action: 'privateView' }).data;
const userOf = (prefix) => sample.users.find(u => u.email.startsWith(prefix));

// 1. 기초자료
run('기초자료 저장', ADMIN, { action: 'saveMasterData', masterPayload: { classes: sample.classes, teachers: sample.teachers, assignments: sample.assignments, baseTimetable: sample.baseTimetable } });
run('사용자 저장', ADMIN, { action: 'saveUsers', users: sample.users.map(u => Object.assign({}, u, { isApproved: true })) });
run('시험 저장', ADMIN, { action: 'saveExams', exams: sample.exams });
let v = view();
check('학급 ID 문자열 유지', v.classes.map(c => c.id).join() === sample.classes.map(c => c.id).join());
check('기초시간표 칸 수 유지', v.baseTimetable.length === sample.baseTimetable.length);
check('수업배정 수 유지', v.assignments.length === sample.assignments.length);
check('시험 날짜 문자열 유지', v.exams.every(e => /^\d{4}-\d\d-\d\d$/.test(e.date)));

// 2. 결재 흐름
const math = userOf('math'), soc = userOf('soc'), eng = userOf('eng');
const mails = [];
g.ctx.MailApp = { getRemainingDailyQuota: () => 100, sendEmail: (to, subject, body) => { mails.push({ to, subject, body }); } };
if (!g.ctx.Utilities) g.ctx.Utilities = {};
g.ctx.Utilities.formatDate = (d) => 'KST:' + d.toISOString();
const req = run('교사 교체 신청', math.email, { action: 'mutate', payload: { action: 'request', change: { type: 'swap', reasonType: 'swap', reason: '검증', requesterId: math.teacherId, partnerId: soc.teacherId, items: [
  { date: '2026-12-21', period: 1, classId: '2-1', teacherId: soc.teacherId, subject: '사회' },
  { date: '2026-12-21', period: 5, classId: '2-1', teacherId: math.teacherId, subject: '수학' }] } } });
const cid = req && req.change.id;
const acc = run('상대 교사 수락', soc.email, { action: 'mutate', payload: { action: 'accept', id: cid, expectedVersion: req && req.change.version } });
run('관리자 승인·반영', ADMIN, { action: 'mutate', payload: { action: 'approveAndApply', id: cid, expectedVersion: acc && acc.change.version } });
check('변경건 applied 저장', (view().changes.find(c => c.id === cid) || {}).status === 'applied');
check('신청 메일: 상대 교사에게 먼저 도착', mails[0] && mails[0].to === soc.email && /신청이 도착/.test(mails[0].subject), JSON.stringify(mails.map(m => m.to + m.subject)));
check('수락 메일: 관리자에게', mails.some(m => m.to === ADMIN && /승인할 신청/.test(m.subject)));
check('반영 메일: 신청자에게', mails.some(m => m.to === math.email && /반영되었습니다/.test(m.subject)));
check('메일에 응답 기한·교사 이름 포함, 학생 정보 없음', /응답 기한/.test(mails[0].body) && /신청자:/.test(mails[0].body) && !/학생/.test(mails[0].body.replace('시간표 앱', '')));
g.ctx.MailApp.sendEmail = () => { throw new Error('quota exceeded'); };
const req2 = run('메일이 실패해도 교체 신청은 저장됨', math.email, { action: 'mutate', payload: { action: 'request', change: { type: 'swap', reasonType: 'swap', reason: '메일 실패 검증', requesterId: math.teacherId, partnerId: eng.teacherId, items: [
  { date: '2026-12-22', period: 1, classId: '2-1', teacherId: eng.teacherId, subject: '영어' },
  { date: '2026-12-22', period: 5, classId: '2-1', teacherId: math.teacherId, subject: '수학' }] } } });
check('실패 신청도 시트에 남음', !!(req2 && view().changes.find(c => c.id === req2.change.id)));
check('학생용 공개 조회(doGet)', g.get().ok);

// 3. 학기 설정·목표 시수 (예전: 수업배정 10칸만 써서 크기 오류)
run('학기 설정·목표시수 저장', ADMIN, { action: 'saveSemesterConfig', settingsPatch: { schoolDaysTarget: 95, reviewPublished: false }, assignmentTargets: { [sample.assignments[0].id]: 70 } });
v = view();
check('목표시수 저장', (v.assignments.find(a => a.id === sample.assignments[0].id) || {}).targetSemesterHours === 70);
check('reviewPublished=false 유지(문자열 "false" 아님)', v.settings.reviewPublished === false);
check('학기 시작일 문자열 유지', v.settings.semesterStart === sample.settings.semesterStart);
const dp = { '월': 7, '화': 7, '수': 6, '목': 7, '금': 5 };
run('고정칸+요일별 교시 저장', ADMIN, { action: 'saveFixedSlots', fixedSlots: sample.fixedSlots || [], dayPeriods: dp });
check('요일별 교시 수 저장', JSON.stringify(view().settings.dayPeriods) === JSON.stringify(dp));

// 4. 컬렉션(학기 계획 등) 왕복
const coll = {
  semesterPlans: [{ id: 'SP1', grade: 2, weekNo: 1, subject: '국어', hours: 4 }],
  weeklyPatterns: [{ patternId: 'P1', slots: [{ dayOfWeek: '월', period: 1, classId: '2-1' }] }],
  weekDates: [{ weekNo: 1, startDate: '2027-03-02' }],
  submissions: [{ teacherId: 'T01' }],
  teacherRequests: [{ id: 'R1', teacherId: 'T01', kind: 'unavailable' }],
  creativeSchedules: [{ id: 'CS1', date: '2026-12-21', period: 6, classId: '2-1' }]
};
Object.keys(coll).forEach(k => run('컬렉션 저장 ' + k, ADMIN, { action: 'saveCollection', key: k, value: coll[k] }));
v = view();
Object.keys(coll).forEach(k => check('컬렉션 다시 읽기 ' + k, JSON.stringify(v[k]) === JSON.stringify(coll[k]), JSON.stringify(v[k])));
check('saveCollection으로 users 덮어쓰기 거부', !g.call(ADMIN, { action: 'saveCollection', key: 'users', value: [] }).ok);

// 5. 교사 확인 2명 누적
run('교사 확인(수학)', math.email, { action: 'submitTeacherConfirmation', payload: { status: 'confirmed' } });
run('교사 확인(영어)', eng.email, { action: 'submitTeacherConfirmation', payload: { status: 'commented', comment: '조정 희망' } });
check('교사 확인 2건 모두 유지', (view().teacherConfirmations || []).length === 2);

// 6. 단계 확정·수정·취소·초기화
[1, 2, 3, 4].forEach(n => run(n + '단계 확정', ADMIN, { action: 'confirmWorkflowStep', stepNo: n }));
run('1단계 수정 시작', ADMIN, { action: 'beginEditWorkflowStep', stepNo: 1 });
check('편집 상태·초안 저장', view().workflowSteps[0].status === 'editing' && Boolean(view().editDraft));
run('1단계 수정 취소', ADMIN, { action: 'cancelEditWorkflowStep', stepNo: 1 });
check('취소 후 확정 상태 복귀·초안 삭제', view().workflowSteps[0].status === 'confirmed' && !view().editDraft);
run('1단계 수정 시작(2)', ADMIN, { action: 'beginEditWorkflowStep', stepNo: 1 });
run('1단계 재확정', ADMIN, { action: 'confirmWorkflowStep', stepNo: 1 });
const s2 = view().workflowSteps[1];
check('뒤 단계 경고 사유 유지', s2.status === 'warning' && s2.warningReason.length > 0, JSON.stringify(s2));
run('학기계획 다시 저장', ADMIN, { action: 'saveCollection', key: 'semesterPlans', value: coll.semesterPlans });
const rb = run('3단계부터 초기화', ADMIN, { action: 'rollbackFromStep', fromStepNo: 3, reason: '검증' });
v = view();
if (rb) {
  check('초기화 결과 수업배정 시트 반영', v.assignments.length === rb.data.assignments.length);
  check('초기화 결과 학기계획 시트 반영', JSON.stringify(v.semesterPlans || []) === JSON.stringify(rb.data.semesterPlans || []));
  check('초기화 백업 시트 보존', (v.backups || []).length === (rb.data.backups || []).length && (v.backups || []).length > 0);
}

// 7. 큰 스냅샷(12만 자)도 셀 제한에 걸리지 않고 나눠 저장
const realPublicView = g.ctx.TimetableShared.publicView;
const big = { blob: 'x'.repeat(120000) };
g.ctx.TimetableShared.publicView = () => big;
let snapOk = true;
try { g.ctx.updateSnapshotSheet_(g.ss, {}); } catch (e) { snapOk = false; console.log('   ', e.message); }
g.ctx.TimetableShared.publicView = realPublicView;
const snapJson = g.ss.getSheetByName('스냅샷').getDataRange().getValues().slice(1).map(r => r[1]).join('');
check('12만 자 스냅샷 분할 저장·복원', snapOk && snapJson === JSON.stringify(big));

// 8. 신규 SPEC 교사 다중 과목(subjects)·스클담당(isSportsTeacher) 및 ⑤ 컬렉션 키 4종 왕복
const multiT = {
  id: 'T_MULTI', name: '김사회', subject: '사회, 역사', subjects: ['사회', '역사'], isSportsTeacher: true, maxHours: 14, unavailableSlots: ['금'],
  pinnedSlots: [{ day: '월', period: 4, classId: '2-1', subject: '사회' }],
  constraintMeta: { '월-4': { t: 'noMove', at: '2026-12-14T02:00:00.000Z', by: '관리자' } },
  constraintMemo: '화요일 오전 불가', constraintMemoAt: '2026-12-14T02:00:00.000Z'
};
run('다중과목·스클담당 교사 저장', ADMIN, {
  action: 'saveMasterData',
  masterPayload: {
    teachers: sample.teachers.concat([multiT]),
    assignments: sample.assignments
  }
});
run('신규 컬렉션 키 저장(teacherSubmissionStatus)', ADMIN, {
  action: 'saveCollection',
  key: 'teacherSubmissionStatus',
  value: { T01: { status: 'modified', diffs: ['출강 불가 화-1 추가'] } }
});
run('신규 컬렉션 키 저장(adminNegotiationSelections)', ADMIN, {
  action: 'saveCollection',
  key: 'adminNegotiationSelections',
  value: { A101: 'T01' }
});
v = view();
const savedMulti = (v.teachers || []).find(t => t.id === 'T_MULTI');
check('다중과목 배열(subjects) 시트 왕복', Boolean(savedMulti && Array.isArray(savedMulti.subjects) && savedMulti.subjects.length === 2 && savedMulti.subjects[1] === '역사'));
check('스클담당(isSportsTeacher) 시트 왕복', Boolean(savedMulti && savedMulti.isSportsTeacher === true));
check('고정수업(pinnedSlots) 시트 왕복', Boolean(savedMulti && Array.isArray(savedMulti.pinnedSlots) && savedMulti.pinnedSlots.length === 1 && savedMulti.pinnedSlots[0].classId === '2-1'));
check('제약메타(constraintMeta) 시트 왕복', Boolean(savedMulti && savedMulti.constraintMeta && savedMulti.constraintMeta['월-4'] && savedMulti.constraintMeta['월-4'].t === 'noMove'));
check('제약메모(constraintMemo) 시트 왕복', Boolean(savedMulti && savedMulti.constraintMemo === '화요일 오전 불가' && savedMulti.constraintMemoAt));

// 구 12열 교사 시트(새 열 4개 없음) 읽기 호환성 확인
const tSheetOld = g.ss.getSheetByName('교사');
tSheetOld.clearContents();
tSheetOld.getRange(1, 1, 2, 12).setValues([
  ['id', 'name', 'subject', 'maxHours', 'unavailableSlots', 'isActive', 'homeroomClassId', 'extraCreativeHours', 'extraSportsHours', 'gradePlanJson', 'subjectsJson', 'isSportsTeacher'],
  ['T_OLD', '구교사', '국어', 16, '["화"]', true, '', 0, 0, '', '["국어"]', false]
]);
const vOld = view();
const savedOld = (vOld.teachers || []).find(t => t.id === 'T_OLD');
check('구 12열 교사 시트 읽기 호환(pinnedSlots/constraintMeta 기본값)', Boolean(savedOld && Array.isArray(savedOld.pinnedSlots) && savedOld.pinnedSlots.length === 0 && typeof savedOld.constraintMeta === 'object'));

check('신규 컬렉션 teacherSubmissionStatus 왕복', Boolean(v.teacherSubmissionStatus && v.teacherSubmissionStatus.T01 && v.teacherSubmissionStatus.T01.status === 'modified'));
check('신규 컬렉션 adminNegotiationSelections 왕복', Boolean(v.adminNegotiationSelections && v.adminNegotiationSelections.A101 === 'T01'));

console.log(fails === 0 ? '\n[PASS] 실서버(Apps Script) 저장·복원 왕복 검증 통과' : '\n[FAIL] ' + fails + '건 실패');
process.exit(fails === 0 ? 0 : 1);
