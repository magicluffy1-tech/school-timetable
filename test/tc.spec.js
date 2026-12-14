const assert = require('assert');
const TC = require('../src/tc.js');

console.log('TC 엔진 단위 테스트 시작...');

// 1. 예전 데이터 normalizeTeacher 호환
const oldT = TC.normalizeTeacher({ id: 'T01', name: '변국어', subject: '국어', unavailableSlots: ['화', '목-7'] });
assert.deepStrictEqual(oldT.pinnedSlots, [], '1. 구 데이터 pinnedSlots 기본값');
assert.strictEqual(TC.slotState(oldT, '화', 3).state, 'noAssign', '1. 종일 배정금지 판정');
assert.strictEqual(TC.slotState(oldT, '목', 7).state, 'noAssign', '1. 교시 배정금지 판정');
assert.strictEqual(TC.slotState(oldT, '월', 1).state, 'free', '1. 빈 칸 판정');

// 2. setConstraint 3상태 및 배정금지 우선
let t1 = TC.setConstraint(oldT, '월', 4, 'noMove', { classId: '2-1', subject: '국어', at: '2026-12-14T01:00:00.000Z', by: '관리자' });
assert.strictEqual(TC.slotState(t1, '월', 4).state, 'noMove', '2. 이동금지 판정');
assert.strictEqual(TC.canAssign(t1, '월', 4), true, '2. 이동금지는 배정 가능');
assert.strictEqual(TC.canMove(t1, '월', 4), false, '2. 이동금지는 이동 불가');
assert.strictEqual(TC.blockReason(t1, '월', 4), '변국어 선생님 이동금지 수업(월 4교시 2-1 국어)', '2. 이동금지 사유 문구');

// 3. 같은 칸 배정금지+이동금지 동시 존재 시 배정금지 우선
const tBoth = Object.assign({}, t1, { unavailableSlots: t1.unavailableSlots.concat(['월-4']) });
assert.strictEqual(TC.slotState(tBoth, '월', 4).state, 'noAssign', '3. 동시 존재 시 배정금지 우선');

// 4. toggleLine: 이동금지 칸 보호
const tLine = TC.toggleLine(t1, '월', true, { by: '관리자' });
assert.strictEqual(TC.slotState(tLine, '월', 4).state, 'noMove', '4. 요일 토글 시 이동금지 칸 유지');
assert.strictEqual(TC.slotState(tLine, '월', 1).state, 'noAssign', '4. 빈 칸은 배정금지로 토글');

// 5. pins, availability, validate
assert.strictEqual(TC.pins([t1]).length, 1, '5. pins 1건');
const av = TC.availability(t1, [{ teacherId: 'T01', weeklyHours: 16 }]);
assert.strictEqual(av.blockedSlots, 8, '5. 화(7)+목7(1)=8칸 차단');
assert.strictEqual(av.availableSlots, 25, '5. 33-8=25 가용');
const tTooFew = TC.normalizeTeacher({ id: 'T02', name: '부족교사', unavailableSlots: ['월', '화', '수', '목'] });
const warns = TC.validate([tTooFew], [{ teacherId: 'T02', weeklyHours: 10 }]);
assert.strictEqual(warns.length, 1, '5. 가용 칸 < 담당 시수 경고');

// 6. JSON 내보내기·파싱 왕복
const fileObj = TC.toFile([t1], '2026-12-14T02:00:00.000Z');
const parsedJson = TC.parseJson(JSON.stringify(fileObj));
assert.strictEqual(parsedJson.ok, true, '6. JSON 파싱 성공');
assert.strictEqual(parsedJson.teachers[0].slots['월-4'].t, 'noMove', '6. JSON 슬롯 보존');

// 7. CSV 내보내기·파싱 및 오류 행 거부
const csv = TC.toCsv([t1]);
assert.ok(csv.startsWith('\uFEFF교사ID,교사,'), '7. CSV BOM 및 헤더');
const parsedCsv = TC.parseCsv(csv, { at: '2026-12-14T03:00:00.000Z', by: '변국어.csv' });
assert.strictEqual(parsedCsv.ok, true, '7. CSV 파싱 성공');
const badCsv = TC.parseCsv('\uFEFF교사ID,교사,과목,요일,교시,구분,학급,고정과목,메모\nT01,변국어,국어,토,1,배정금지,,,');
assert.strictEqual(badCsv.ok, false, '7. 잘못된 요일 CSV 거부');
assert.ok(badCsv.errors[0].includes('2행:'), '7. 오류 행 번호 안내');

// 8. 병합: 최신 수정 우선 / 제한 우선 / 관리자 우선 + 재업로드 0건
const mLatest = TC.mergeConstraints([t1], parsedCsv.teachers, { mode: 'latest' });
assert.ok(mLatest.changes.length === 0 || mLatest.changes.every(c => c.key !== '월-4'), '8. 같은 값 재병합 변경 없음');

// 9. 교사가 뺀 칸은 free로 해제(snapshotToIncoming)
const snap = TC.snapshotToIncoming(t1, {
  unavail: ['화'], // 목-7을 뺌!
  pins: [{ day: '월', period: 4, classId: '2-1', subject: '국어' }],
  at: '2026-12-14T05:00:00.000Z',
  by: '변국어.xlsx'
});
const mCleared = TC.mergeConstraints([t1], [snap], { mode: 'latest' });
assert.strictEqual(TC.slotState(mCleared.teachers[0], '목', 7).state, 'free', '9. 교사가 뺀 목-7 해제됨');
assert.strictEqual(mCleared.conflicts.length, 1, '9. 해제 충돌 기록');

// 10. 내보낸 뒤 관리자가 넣은 칸은(at이 더 늦으므로) 유지
const tAdminNewer = TC.setConstraint(t1, '금', 1, 'noAssign', { at: '2026-12-14T06:00:00.000Z', by: '관리자' });
const mKeepAdmin = TC.mergeConstraints([tAdminNewer], [snap], { mode: 'latest' });
assert.strictEqual(TC.slotState(mKeepAdmin.teachers[0], '금', 1).state, 'noAssign', '10. 관리자 최신 입력 유지');

// 11. 제한 우선 모드
const mRestrict = TC.mergeConstraints([t1], [snap], { mode: 'restrict' });
assert.strictEqual(TC.slotState(mRestrict.teachers[0], '목', 7).state, 'noAssign', '11. 제한 우선 모드는 금지 유지');

// 12. 관리자 입력 우선 모드
const mAdmin = TC.mergeConstraints([t1], parsedCsv.teachers, { mode: 'admin' });
assert.strictEqual(mAdmin.changes.length, 0, '12. 관리자 우선 모드 변경 0');

// 13. 동일 파일 2회 업로드 시 2회차 변경 0건
const mAgain = TC.mergeConstraints(mCleared.teachers, [snap], { mode: 'latest' });
assert.strictEqual(mAgain.changes.length, 0, '13. 2회차 재업로드 변경 0건');

// 14. adoptIncoming (미매칭 교사 신규 추가)
const adopted = TC.adoptIncoming({ id: 'T_NEW', name: '신규', subject: '음악' }, snap);
assert.strictEqual(TC.slotState(adopted, '화', 2).state, 'noAssign', '14. adoptIncoming 제약 반영');

console.log('[PASS] TC 엔진 단위 테스트 14개 전부 통과!');
