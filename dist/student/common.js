/**
 * src/common.js
 * 브라우저 공용 (student, staff)
 * - 소규모 중학교 샘플 데이터(5.1절 프리셋 기반)
 * - DemoServer / RealServer 통신 래퍼 (401 GIS 자동 복구 인터셉터 포함)
 * - 토스트·모달 UI, 클립보드 복사, 주간 날짜 및 그리드 유틸
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    var shared = require('./shared.js');
    module.exports = factory(shared, null);
  } else {
    root.TimetableCommon = factory(root.TimetableShared, root.TIMETABLE_CONFIG || {});
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (Shared, Config) {
  'use strict';

  var DEMO_STORAGE_KEY = 'school_timetable_demo_state_v1';
  var DEMO_USER_KEY = 'school_timetable_demo_user_v1';

  /**
   * 5.1절 농어촌 소규모 중학교(3학급, 전교생 ~40명) 샘플 데이터 생성
   * - 순회교사(화/금 출강 불가 등) 포함
   * - 창체/동아리 고정 블록(locked: true) 포함
   * - 2연강(기술가정, 미술) 포함
   * - 결보강 샘플(requested, accepted, applied) 포함
   */
  function createSampleState(baseDate) {
    var today = baseDate ? new Date(baseDate) : new Date();
    var monday = getMondayOfWeek(today);
    var monStr = Shared.formatDateYMD(monday);
    var tueStr = Shared.formatDateYMD(addDays(monday, 1));
    var wedStr = Shared.formatDateYMD(addDays(monday, 2));
    var thuStr = Shared.formatDateYMD(addDays(monday, 3));
    var friStr = Shared.formatDateYMD(addDays(monday, 4));

    // 내일 날짜 기준으로 만료되지 않은 샘플 요청 생성
    var tomorrow = addDays(today, 1);
    if (tomorrow.getDay() === 0) tomorrow = addDays(tomorrow, 1);
    if (tomorrow.getDay() === 6) tomorrow = addDays(tomorrow, 2);
    var tomorrowStr = Shared.formatDateYMD(tomorrow);

    // 1교시 기준 오늘 또는 내일 긴급(20분 임박 시연용) / 일반 요청
    var state = Shared.emptyState();
    state.settings.schoolName = (Config && Config.SCHOOL_NAME) || '한빛중학교';
    state.settings.semester = '2026-2';
    state.settings.semesterStart = '2026-08-24';
    state.settings.semesterEnd = '2026-12-30';
    state.settings.schoolDaysTarget = 95;
    state.settings.holidays = ['2026-09-24', '2026-09-25', '2026-10-09', '2026-12-25'];
    state.settings.periodsPerDay = 7;

    state.teachers = [
      { id: 'T01', name: '김민수', subject: '국어', homeroomClassId: '1-1', maxHours: 16, unavailableSlots: [], isActive: true },
      { id: 'T02', name: '이서연', subject: '수학', homeroomClassId: '2-1', maxHours: 16, unavailableSlots: [], isActive: true },
      { id: 'T03', name: '박지훈', subject: '영어', homeroomClassId: '3-1', maxHours: 16, unavailableSlots: [], isActive: true },
      { id: 'T04', name: '최유진', subject: '사회', homeroomClassId: '', maxHours: 15, unavailableSlots: [], isActive: true },
      { id: 'T05', name: '정태영', subject: '과학', homeroomClassId: '', maxHours: 15, unavailableSlots: [], isActive: true },
      { id: 'T06', name: '강하늘', subject: '체육', homeroomClassId: '', maxHours: 14, unavailableSlots: [], isActive: true },
      { id: 'T07', name: '윤도현', subject: '기술가정', homeroomClassId: '', maxHours: 10, unavailableSlots: ['화', '목'], isActive: true }, // 순회교사
      { id: 'T08', name: '송지아', subject: '미술', homeroomClassId: '', maxHours: 8, unavailableSlots: ['월', '수'], isActive: true }      // 순회교사
    ];

    state.classes = [
      { id: '1-1', grade: 1, classNum: 1, roomName: '1학년 1반' },
      { id: '2-1', grade: 2, classNum: 1, roomName: '2학년 1반' },
      { id: '3-1', grade: 3, classNum: 1, roomName: '3학년 1반' }
    ];

    state.assignments = [
      { id: 'A101', grade: 1, classId: '1-1', subject: '국어', teacherId: 'T01', weeklyHours: 4 },
      { id: 'A102', grade: 1, classId: '1-1', subject: '수학', teacherId: 'T02', weeklyHours: 4 },
      { id: 'A103', grade: 1, classId: '1-1', subject: '영어', teacherId: 'T03', weeklyHours: 4 },
      { id: 'A104', grade: 1, classId: '1-1', subject: '사회', teacherId: 'T04', weeklyHours: 3 },
      { id: 'A105', grade: 1, classId: '1-1', subject: '과학', teacherId: 'T05', weeklyHours: 3 },
      { id: 'A106', grade: 1, classId: '1-1', subject: '체육', teacherId: 'T06', weeklyHours: 3 },
      { id: 'A107', grade: 1, classId: '1-1', subject: '기술가정', teacherId: 'T07', weeklyHours: 2, preferDouble: true },
      { id: 'A108', grade: 1, classId: '1-1', subject: '미술', teacherId: 'T08', weeklyHours: 2, preferDouble: true },

      { id: 'A201', grade: 2, classId: '2-1', subject: '국어', teacherId: 'T01', weeklyHours: 4 },
      { id: 'A202', grade: 2, classId: '2-1', subject: '수학', teacherId: 'T02', weeklyHours: 4 },
      { id: 'A203', grade: 2, classId: '2-1', subject: '영어', teacherId: 'T03', weeklyHours: 4 },
      { id: 'A204', grade: 2, classId: '2-1', subject: '사회', teacherId: 'T04', weeklyHours: 3 },
      { id: 'A205', grade: 2, classId: '2-1', subject: '과학', teacherId: 'T05', weeklyHours: 3 },
      { id: 'A206', grade: 2, classId: '2-1', subject: '체육', teacherId: 'T06', weeklyHours: 3 },
      { id: 'A207', grade: 2, classId: '2-1', subject: '기술가정', teacherId: 'T07', weeklyHours: 2, preferDouble: true },
      { id: 'A208', grade: 2, classId: '2-1', subject: '미술', teacherId: 'T08', weeklyHours: 2, preferDouble: true },

      { id: 'A301', grade: 3, classId: '3-1', subject: '국어', teacherId: 'T01', weeklyHours: 4 },
      { id: 'A302', grade: 3, classId: '3-1', subject: '수학', teacherId: 'T02', weeklyHours: 4 },
      { id: 'A303', grade: 3, classId: '3-1', subject: '영어', teacherId: 'T03', weeklyHours: 4 },
      { id: 'A304', grade: 3, classId: '3-1', subject: '사회', teacherId: 'T04', weeklyHours: 3 },
      { id: 'A305', grade: 3, classId: '3-1', subject: '과학', teacherId: 'T05', weeklyHours: 3 },
      { id: 'A306', grade: 3, classId: '3-1', subject: '체육', teacherId: 'T06', weeklyHours: 3 },
      { id: 'A307', grade: 3, classId: '3-1', subject: '기술가정', teacherId: 'T07', weeklyHours: 2, preferDouble: true },
      { id: 'A308', grade: 3, classId: '3-1', subject: '미술', teacherId: 'T08', weeklyHours: 2, preferDouble: true }
    ];

    // 충돌 없는 초기 기초 시간표 (월~금)
    var base = [
      // 1-1
      { dayOfWeek: '월', period: 1, classId: '1-1', assignId: 'A101', subject: '국어', teacherId: 'T01' },
      { dayOfWeek: '월', period: 2, classId: '1-1', assignId: 'A102', subject: '수학', teacherId: 'T02' },
      { dayOfWeek: '월', period: 3, classId: '1-1', assignId: 'A103', subject: '영어', teacherId: 'T03' },
      { dayOfWeek: '월', period: 4, classId: '1-1', assignId: 'A104', subject: '사회', teacherId: 'T04' },
      { dayOfWeek: '월', period: 5, classId: '1-1', assignId: 'A107', subject: '기술가정', teacherId: 'T07', blockSize: 2 },
      { dayOfWeek: '월', period: 6, classId: '1-1', assignId: 'A107', subject: '기술가정', teacherId: 'T07', blockSize: 2 },
      { dayOfWeek: '월', period: 7, classId: '1-1', assignId: 'LOCKED_C', subject: '창체', teacherId: 'T01', locked: true },

      { dayOfWeek: '화', period: 1, classId: '1-1', assignId: 'A102', subject: '수학', teacherId: 'T02' },
      { dayOfWeek: '화', period: 2, classId: '1-1', assignId: 'A103', subject: '영어', teacherId: 'T03' },
      { dayOfWeek: '화', period: 3, classId: '1-1', assignId: 'A105', subject: '과학', teacherId: 'T05' },
      { dayOfWeek: '화', period: 4, classId: '1-1', assignId: 'A106', subject: '체육', teacherId: 'T06' },
      { dayOfWeek: '화', period: 5, classId: '1-1', assignId: 'A108', subject: '미술', teacherId: 'T08', blockSize: 2 },
      { dayOfWeek: '화', period: 6, classId: '1-1', assignId: 'A108', subject: '미술', teacherId: 'T08', blockSize: 2 },
      { dayOfWeek: '화', period: 7, classId: '1-1', assignId: 'A101', subject: '국어', teacherId: 'T01' },

      { dayOfWeek: '수', period: 1, classId: '1-1', assignId: 'A103', subject: '영어', teacherId: 'T03' },
      { dayOfWeek: '수', period: 2, classId: '1-1', assignId: 'A104', subject: '사회', teacherId: 'T04' },
      { dayOfWeek: '수', period: 3, classId: '1-1', assignId: 'A101', subject: '국어', teacherId: 'T01' },
      { dayOfWeek: '수', period: 4, classId: '1-1', assignId: 'A105', subject: '과학', teacherId: 'T05' },
      { dayOfWeek: '수', period: 5, classId: '1-1', assignId: 'LOCKED_CLUB', subject: '동아리', teacherId: 'T02', locked: true },
      { dayOfWeek: '수', period: 6, classId: '1-1', assignId: 'LOCKED_CLUB', subject: '동아리', teacherId: 'T02', locked: true },

      { dayOfWeek: '목', period: 1, classId: '1-1', assignId: 'A105', subject: '과학', teacherId: 'T05' },
      { dayOfWeek: '목', period: 2, classId: '1-1', assignId: 'A101', subject: '국어', teacherId: 'T01' },
      { dayOfWeek: '목', period: 3, classId: '1-1', assignId: 'A102', subject: '수학', teacherId: 'T02' },
      { dayOfWeek: '목', period: 4, classId: '1-1', assignId: 'A106', subject: '체육', teacherId: 'T06' },
      { dayOfWeek: '목', period: 5, classId: '1-1', assignId: 'A104', subject: '사회', teacherId: 'T04' },
      { dayOfWeek: '목', period: 6, classId: '1-1', assignId: 'A103', subject: '영어', teacherId: 'T03' },

      { dayOfWeek: '금', period: 1, classId: '1-1', assignId: 'A106', subject: '체육', teacherId: 'T06' },
      { dayOfWeek: '금', period: 2, classId: '1-1', assignId: 'A102', subject: '수학', teacherId: 'T02' },
      { dayOfWeek: '금', period: 3, classId: '1-1', assignId: 'LOCKED_SP', subject: '스포츠', teacherId: 'T06', locked: true },
      { dayOfWeek: '금', period: 4, classId: '1-1', assignId: 'LOCKED_SP', subject: '스포츠', teacherId: 'T06', locked: true },

      // 2-1
      { dayOfWeek: '월', period: 1, classId: '2-1', assignId: 'A202', subject: '수학', teacherId: 'T02' },
      { dayOfWeek: '월', period: 2, classId: '2-1', assignId: 'A203', subject: '영어', teacherId: 'T03' },
      { dayOfWeek: '월', period: 3, classId: '2-1', assignId: 'A201', subject: '국어', teacherId: 'T01' },
      { dayOfWeek: '월', period: 4, classId: '2-1', assignId: 'A205', subject: '과학', teacherId: 'T05' },
      { dayOfWeek: '월', period: 5, classId: '2-1', assignId: 'A204', subject: '사회', teacherId: 'T04' },
      { dayOfWeek: '월', period: 6, classId: '2-1', assignId: 'A206', subject: '체육', teacherId: 'T06' },
      { dayOfWeek: '월', period: 7, classId: '2-1', assignId: 'LOCKED_C', subject: '창체', teacherId: 'T02', locked: true },

      { dayOfWeek: '화', period: 1, classId: '2-1', assignId: 'A203', subject: '영어', teacherId: 'T03' },
      { dayOfWeek: '화', period: 2, classId: '2-1', assignId: 'A201', subject: '국어', teacherId: 'T01' },
      { dayOfWeek: '화', period: 3, classId: '2-1', assignId: 'A202', subject: '수학', teacherId: 'T02' },
      { dayOfWeek: '화', period: 4, classId: '2-1', assignId: 'A204', subject: '사회', teacherId: 'T04' },
      { dayOfWeek: '화', period: 5, classId: '2-1', assignId: 'A206', subject: '체육', teacherId: 'T06' },
      { dayOfWeek: '화', period: 6, classId: '2-1', assignId: 'A205', subject: '과학', teacherId: 'T05' },

      { dayOfWeek: '수', period: 1, classId: '2-1', assignId: 'A207', subject: '기술가정', teacherId: 'T07', blockSize: 2 },
      { dayOfWeek: '수', period: 2, classId: '2-1', assignId: 'A207', subject: '기술가정', teacherId: 'T07', blockSize: 2 },
      { dayOfWeek: '수', period: 3, classId: '2-1', assignId: 'A202', subject: '수학', teacherId: 'T02' },
      { dayOfWeek: '수', period: 4, classId: '2-1', assignId: 'A203', subject: '영어', teacherId: 'T03' },
      { dayOfWeek: '수', period: 5, classId: '2-1', assignId: 'LOCKED_CLUB', subject: '동아리', teacherId: 'T04', locked: true },
      { dayOfWeek: '수', period: 6, classId: '2-1', assignId: 'LOCKED_CLUB', subject: '동아리', teacherId: 'T04', locked: true },

      { dayOfWeek: '목', period: 1, classId: '2-1', assignId: 'A201', subject: '국어', teacherId: 'T01' },
      { dayOfWeek: '목', period: 2, classId: '2-1', assignId: 'A208', subject: '미술', teacherId: 'T08', blockSize: 2 },
      { dayOfWeek: '목', period: 3, classId: '2-1', assignId: 'A208', subject: '미술', teacherId: 'T08', blockSize: 2 },
      { dayOfWeek: '목', period: 4, classId: '2-1', assignId: 'A205', subject: '과학', teacherId: 'T05' },
      { dayOfWeek: '목', period: 5, classId: '2-1', assignId: 'A202', subject: '수학', teacherId: 'T02' },

      { dayOfWeek: '금', period: 1, classId: '2-1', assignId: 'A204', subject: '사회', teacherId: 'T04' },
      { dayOfWeek: '금', period: 2, classId: '2-1', assignId: 'A203', subject: '영어', teacherId: 'T03' },
      { dayOfWeek: '금', period: 3, classId: '2-1', assignId: 'LOCKED_SP', subject: '스포츠', teacherId: 'T01', locked: true },
      { dayOfWeek: '금', period: 4, classId: '2-1', assignId: 'LOCKED_SP', subject: '스포츠', teacherId: 'T01', locked: true },

      // 3-1
      { dayOfWeek: '월', period: 1, classId: '3-1', assignId: 'A303', subject: '영어', teacherId: 'T03' },
      { dayOfWeek: '월', period: 2, classId: '3-1', assignId: 'A301', subject: '국어', teacherId: 'T01' },
      { dayOfWeek: '월', period: 3, classId: '3-1', assignId: 'A302', subject: '수학', teacherId: 'T02' },
      { dayOfWeek: '월', period: 4, classId: '3-1', assignId: 'A306', subject: '체육', teacherId: 'T06' },
      { dayOfWeek: '월', period: 5, classId: '3-1', assignId: 'A305', subject: '과학', teacherId: 'T05' },
      { dayOfWeek: '월', period: 6, classId: '3-1', assignId: 'A304', subject: '사회', teacherId: 'T04' },
      { dayOfWeek: '월', period: 7, classId: '3-1', assignId: 'LOCKED_C', subject: '창체', teacherId: 'T03', locked: true },

      { dayOfWeek: '화', period: 1, classId: '3-1', assignId: 'A301', subject: '국어', teacherId: 'T01' },
      { dayOfWeek: '화', period: 2, classId: '3-1', assignId: 'A302', subject: '수학', teacherId: 'T02' },
      { dayOfWeek: '화', period: 3, classId: '3-1', assignId: 'A304', subject: '사회', teacherId: 'T04' },
      { dayOfWeek: '화', period: 4, classId: '3-1', assignId: 'A303', subject: '영어', teacherId: 'T03' },
      { dayOfWeek: '화', period: 5, classId: '3-1', assignId: 'A305', subject: '과학', teacherId: 'T05' },
      { dayOfWeek: '화', period: 6, classId: '3-1', assignId: 'A306', subject: '체육', teacherId: 'T06' },

      { dayOfWeek: '수', period: 1, classId: '3-1', assignId: 'A302', subject: '수학', teacherId: 'T02' },
      { dayOfWeek: '수', period: 2, classId: '3-1', assignId: 'A305', subject: '과학', teacherId: 'T05' },
      { dayOfWeek: '수', period: 3, classId: '3-1', assignId: 'A303', subject: '영어', teacherId: 'T03' },
      { dayOfWeek: '수', period: 4, classId: '3-1', assignId: 'A301', subject: '국어', teacherId: 'T01' },
      { dayOfWeek: '수', period: 5, classId: '3-1', assignId: 'LOCKED_CLUB', subject: '동아리', teacherId: 'T05', locked: true },
      { dayOfWeek: '수', period: 6, classId: '3-1', assignId: 'LOCKED_CLUB', subject: '동아리', teacherId: 'T05', locked: true },

      { dayOfWeek: '목', period: 1, classId: '3-1', assignId: 'A304', subject: '사회', teacherId: 'T04' },
      { dayOfWeek: '목', period: 2, classId: '3-1', assignId: 'A306', subject: '체육', teacherId: 'T06' },
      { dayOfWeek: '목', period: 3, classId: '3-1', assignId: 'A301', subject: '국어', teacherId: 'T01' },
      { dayOfWeek: '목', period: 4, classId: '3-1', assignId: 'A302', subject: '수학', teacherId: 'T02' },
      { dayOfWeek: '목', period: 5, classId: '3-1', assignId: 'A303', subject: '영어', teacherId: 'T03' },

      { dayOfWeek: '금', period: 1, classId: '3-1', assignId: 'A307', subject: '기술가정', teacherId: 'T07', blockSize: 2 },
      { dayOfWeek: '금', period: 2, classId: '3-1', assignId: 'A307', subject: '기술가정', teacherId: 'T07', blockSize: 2 },
      { dayOfWeek: '금', period: 3, classId: '3-1', assignId: 'A308', subject: '미술', teacherId: 'T08', blockSize: 2 },
      { dayOfWeek: '금', period: 4, classId: '3-1', assignId: 'A308', subject: '미술', teacherId: 'T08', blockSize: 2 }
    ];

    state.baseTimetable = base.map(function (b, idx) {
      return Object.assign({ slotId: 'S' + (idx + 1), locked: false, blockSize: 1 }, b);
    });

    state.users = [
      { email: 'admin@hanbit.ms.kr', teacherId: 'T01', role: 'admin', isApproved: true },
      { email: 'math@hanbit.ms.kr', teacherId: 'T02', role: 'teacher', isApproved: true },
      { email: 'eng@hanbit.ms.kr', teacherId: 'T03', role: 'teacher', isApproved: true },
      { email: 'soc@hanbit.ms.kr', teacherId: 'T04', role: 'teacher', isApproved: true },
      { email: 'sci@hanbit.ms.kr', teacherId: 'T05', role: 'teacher', isApproved: true },
      { email: 'pe@hanbit.ms.kr', teacherId: 'T06', role: 'teacher', isApproved: true }
    ];

    state.exams = [
      { id: 'E1', title: '2학기 기말고사', date: friStr, period: 1, grade: 1, subject: '국어', isPublic: true },
      { id: 'E2', title: '2학기 기말고사', date: friStr, period: 2, grade: 1, subject: '수학', isPublic: true },
      { id: 'E3', title: '2학기 기말고사', date: friStr, period: 1, grade: 2, subject: '영어', isPublic: true },
      { id: 'E4', title: '2학기 기말고사', date: friStr, period: 2, grade: 2, subject: '과학', isPublic: true }
    ];

    // 샘플 변경 건: 1) 이미 반영된 건(applied), 2) 수락 대기(requested), 3) 승인 대기(accepted)
    var nowIso = today.toISOString();
    var futureDay = thuStr > monStr ? thuStr : tomorrowStr;
    state.changes = [
      {
        id: 'C1',
        seq: 1,
        type: 'swap',
        status: 'applied',
        reasonType: 'trip',
        reason: '교육청 교원 연수 출장',
        neisChecked: false,
        requesterId: 'T06',
        partnerId: 'T01',
        items: [
          { date: tueStr, period: 4, classId: '1-1', assignId: 'A101', teacherId: 'T01', subject: '국어' },
          { date: tueStr, period: 7, classId: '1-1', assignId: 'A106', teacherId: 'T06', subject: '체육' }
        ],
        orig: [
          { date: tueStr, period: 4, classId: '1-1', assignId: 'A106', teacherId: 'T06', subject: '체육' },
          { date: tueStr, period: 7, classId: '1-1', assignId: 'A101', teacherId: 'T01', subject: '국어' }
        ],
        expiresAt: Shared.computeExpiresAt(tueStr, 4, state.settings),
        version: 4,
        createdAt: nowIso,
        updatedAt: nowIso,
        approvedAt: nowIso,
        appliedAt: nowIso,
        history: [
          { at: nowIso, action: 'request', actor: 'pe@hanbit.ms.kr', detail: '수업 교체 신청' },
          { at: nowIso, action: 'accept', actor: 'admin@hanbit.ms.kr', detail: '상대 교사 수락' },
          { at: nowIso, action: 'approveAndApply', actor: 'admin@hanbit.ms.kr', detail: '승인 및 반영' }
        ]
      },
      {
        id: 'C2',
        seq: 2,
        type: 'sub',
        status: 'accepted',
        reasonType: 'leave',
        reason: '병원 진료 조퇴 (보강 요청)',
        neisChecked: false,
        requesterId: 'T02',
        partnerId: 'T06',
        items: [
          { date: futureDay, period: 5, classId: '2-1', assignId: 'A206', teacherId: 'T06', subject: '체육(보강)' }
        ],
        orig: [
          { date: futureDay, period: 5, classId: '2-1', assignId: 'A202', teacherId: 'T02', subject: '수학' }
        ],
        expiresAt: Shared.computeExpiresAt(futureDay, 5, state.settings),
        version: 2,
        createdAt: nowIso,
        updatedAt: nowIso,
        approvedAt: null,
        appliedAt: null,
        history: [
          { at: nowIso, action: 'request', actor: 'math@hanbit.ms.kr', detail: '보강 신청' },
          { at: nowIso, action: 'accept', actor: 'pe@hanbit.ms.kr', detail: '보강 수락' }
        ]
      },
      {
        id: 'C3',
        seq: 3,
        type: 'swap',
        status: 'requested',
        reasonType: 'swap',
        reason: '교과 진도 조정 협의',
        neisChecked: false,
        requesterId: 'T05',
        partnerId: 'T03',
        items: [
          { date: futureDay, period: 1, classId: '1-1', assignId: 'A103', teacherId: 'T03', subject: '영어' },
          { date: futureDay, period: 6, classId: '1-1', assignId: 'A105', teacherId: 'T05', subject: '과학' }
        ],
        orig: [
          { date: futureDay, period: 1, classId: '1-1', assignId: 'A105', teacherId: 'T05', subject: '과학' },
          { date: futureDay, period: 6, classId: '1-1', assignId: 'A103', teacherId: 'T03', subject: '영어' }
        ],
        // 긴급 배지 시연을 위해 15분 뒤 만료로 설정 가능하거나 정상 만료 시간
        expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
        version: 1,
        createdAt: nowIso,
        updatedAt: nowIso,
        approvedAt: null,
        appliedAt: null,
        history: [
          { at: nowIso, action: 'request', actor: 'sci@hanbit.ms.kr', detail: '수업 교체 신청' }
        ]
      }
    ];

    state.curriculum = [];
    state.classCounts = { 1: 1, 2: 1, 3: 1 };
    state.fixedSlots = Shared.clone(Shared.DEFAULT_FIXED_SLOTS);
    state.workflowSteps = Shared.createDefaultWorkflowSteps();
    state.backups = [];
    state.semesterPlans = [];
    state.weeklyPatterns = [];
    state.weekDates = [];
    state.submissions = [];
    state.teacherRequests = [];
    state.requestEvalResults = [];
    state.teacherConfirmations = [];
    state.creativeAreas = Shared.clone(Shared.DEFAULT_CREATIVE_AREAS);
    state.creativeSchedules = [];
    state.clubs = [];
    state.periodTemplates = [];
    state.settings.volunteerTargetArea = 'CLUB'; // 'CLUB'(기본) | 'AUTO'
    state.settings.reviewPublished = false; // 관리자가 '검토 공개' 후 교사에게 노출
    state.settings.defaultTeacherMaxHours = 18;
    state.settings.specialRooms = Shared.clone(Shared.DEFAULT_SPECIAL_ROOMS);
    state.settings.subjectChoiceMode = 'class_fixed'; // 'class_fixed' | 'grade_sync'

    state.logs = [
      { logId: 'L1', timestamp: nowIso, operatorEmail: 'admin@hanbit.ms.kr', action: 'INIT_SAMPLE', targetId: 'SYSTEM', detail: '소규모 중학교 샘플 데이터 초기화' }
    ];

    return state;
  }

  /**
   * DemoServer (로컬 브라우저 실행 및 테스트용)
   */
  function createDemoServer(initialState) {
    function loadState() {
      if (typeof localStorage !== 'undefined') {
        var raw = localStorage.getItem(DEMO_STORAGE_KEY);
        if (raw) {
          try {
            var parsed = JSON.parse(raw);
            if (!Array.isArray(parsed.curriculum)) parsed.curriculum = [];
            if (!parsed.classCounts) parsed.classCounts = { 1: 1, 2: 1, 3: 1 };
            if (!Array.isArray(parsed.fixedSlots)) parsed.fixedSlots = Shared.clone(Shared.DEFAULT_FIXED_SLOTS);
            if (!Array.isArray(parsed.workflowSteps)) parsed.workflowSteps = Shared.createDefaultWorkflowSteps();
            if (!Array.isArray(parsed.backups)) parsed.backups = [];
            if (!Array.isArray(parsed.semesterPlans)) parsed.semesterPlans = [];
            if (!Array.isArray(parsed.weeklyPatterns)) parsed.weeklyPatterns = [];
            if (!Array.isArray(parsed.weekDates)) parsed.weekDates = [];
            if (!Array.isArray(parsed.submissions)) parsed.submissions = [];
            if (!Array.isArray(parsed.teacherRequests)) parsed.teacherRequests = [];
            if (!Array.isArray(parsed.requestEvalResults)) parsed.requestEvalResults = [];
            if (!Array.isArray(parsed.teacherConfirmations)) parsed.teacherConfirmations = [];
            if (!Array.isArray(parsed.creativeAreas)) parsed.creativeAreas = Shared.clone(Shared.DEFAULT_CREATIVE_AREAS);
            if (!Array.isArray(parsed.creativeSchedules)) parsed.creativeSchedules = [];
            if (!Array.isArray(parsed.clubs)) parsed.clubs = [];
            if (!Array.isArray(parsed.periodTemplates)) parsed.periodTemplates = [];
            if (parsed.settings && !parsed.settings.specialRooms) {
              parsed.settings.specialRooms = Shared.clone(Shared.DEFAULT_SPECIAL_ROOMS);
            }
            if (parsed.settings && !parsed.settings.defaultTeacherMaxHours) {
              parsed.settings.defaultTeacherMaxHours = 18;
            }
            if (parsed.settings && parsed.settings.reviewPublished === undefined) parsed.settings.reviewPublished = false;
            return parsed;
          } catch (e) {}
        }
      }
      var fresh = initialState ? Shared.clone(initialState) : createSampleState();
      saveState(fresh);
      return fresh;
    }

    function saveState(state) {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(state));
      }
    }

    function getCurrentUser() {
      if (typeof localStorage !== 'undefined') {
        var raw = localStorage.getItem(DEMO_USER_KEY);
        if (raw) {
          try { return JSON.parse(raw); } catch (e) {}
        }
      }
      return { email: 'admin@hanbit.ms.kr', teacherId: 'T01', role: 'admin', isApproved: true };
    }

    function setCurrentUser(user) {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(DEMO_USER_KEY, JSON.stringify(user));
      }
    }

    return {
      isDemo: true,
      getCurrentUser: getCurrentUser,
      setCurrentUser: setCurrentUser,
      resetSample: function () {
        var fresh = createSampleState();
        saveState(fresh);
        return fresh;
      },
      // 전체 백업(.json)에서 되살리기: 이 브라우저의 데이터를 통째로 바꾼다
      restoreFullState: async function (fullState) {
        var user = getCurrentUser();
        if (user.role !== 'admin') {
          return { ok: false, errorCode: 'FORBIDDEN', error: '관리자만 백업을 불러올 수 있습니다.' };
        }
        if (!fullState || !Array.isArray(fullState.teachers) || !Array.isArray(fullState.classes) || !fullState.settings) {
          return { ok: false, errorCode: 'BAD_BACKUP', error: '시간표 앱 전체 백업 파일이 아닙니다.' };
        }
        saveState(fullState);
        var st = loadState();
        return { ok: true, data: Shared.privateView(st, user) };
      },
      fetchPublicView: async function () {
        var st = loadState();
        Shared.expireOverdueChanges(st);
        saveState(st);
        return { ok: true, data: Shared.publicView(st) };
      },
      fetchPrivateView: async function () {
        var st = loadState();
        Shared.expireOverdueChanges(st);
        saveState(st);
        var user = getCurrentUser();
        return { ok: true, user: user, data: Shared.privateView(st, user) };
      },
      mutateChange: async function (payload) {
        var st = loadState();
        var user = getCurrentUser();
        var res = Shared.mutate(st, payload, {
          actorEmail: user.email,
          role: user.role,
          teacherId: user.teacherId
        });
        if (res.ok) {
          if (res.change && res.change.status === 'applied') {
            res.state.settings.snapshotVersion = (res.state.settings.snapshotVersion || 1) + 1;
            res.state.settings.updatedAt = new Date().toISOString();
          }
          saveState(res.state);
        }
        return {
          ok: res.ok,
          errorCode: res.errorCode,
          error: res.error,
          change: res.change,
          data: Shared.privateView(res.state, user),
          publicSnapshot: Shared.publicView(res.state)
        };
      },
      saveBaseTimetable: async function (newBaseTimetable) {
        var st = loadState();
        var user = getCurrentUser();
        if (user.role !== 'admin') {
          return { ok: false, errorCode: 'FORBIDDEN', error: '관리자만 기초 시간표를 저장할 수 있습니다.' };
        }
        st.baseTimetable = Shared.clone(newBaseTimetable);
        st.settings.snapshotVersion = (st.settings.snapshotVersion || 1) + 1;
        st.settings.updatedAt = new Date().toISOString();
        st.logs.push({
          logId: 'L' + (st.logs.length + 1),
          timestamp: st.settings.updatedAt,
          operatorEmail: user.email,
          action: 'SAVE_BASE_TIMETABLE',
          targetId: 'BASE',
          detail: '기초 시간표 저장 (' + st.baseTimetable.length + '슬롯)'
        });
        saveState(st);
        return { ok: true, data: Shared.privateView(st, user) };
      },
      saveSemesterConfig: async function (settingsPatch, assignmentTargets) {
        var st = loadState();
        var user = getCurrentUser();
        if (user.role !== 'admin') {
          return { ok: false, errorCode: 'FORBIDDEN', error: '관리자만 학기 및 목표 시수 설정을 변경할 수 있습니다.' };
        }
        st.settings = Object.assign({}, st.settings, settingsPatch || {}, {
          updatedAt: new Date().toISOString()
        });
        if (assignmentTargets && typeof assignmentTargets === 'object') {
          st.assignments = (st.assignments || []).map(function (a) {
            if (assignmentTargets[a.id] !== undefined) {
              return Object.assign({}, a, { targetSemesterHours: Number(assignmentTargets[a.id]) });
            }
            return a;
          });
        }
        st.logs.push({
          logId: 'L' + (st.logs.length + 1),
          timestamp: st.settings.updatedAt,
          operatorEmail: user.email,
          action: 'SAVE_SEMESTER_CONFIG',
          targetId: st.settings.semester || 'SEMESTER',
          detail: '학기 기간 및 과목별 목표 시수 저장'
        });
        saveState(st);
        return { ok: true, data: Shared.privateView(st, user) };
      },
      saveMasterData: async function (masterPayload) {
        var st = loadState();
        var user = getCurrentUser();
        if (user.role !== 'admin') {
          return { ok: false, errorCode: 'FORBIDDEN', error: '관리자만 기초자료를 수정할 수 있습니다.' };
        }
        if (Array.isArray(masterPayload.classes)) {
          st.classes = Shared.clone(masterPayload.classes);
        }
        if (Array.isArray(masterPayload.teachers)) {
          st.teachers = Shared.clone(masterPayload.teachers);
        }
        if (Array.isArray(masterPayload.assignments)) {
          var schoolYr = (st.settings && st.settings.schoolYear) || '2027';
          var CoreRef = (typeof window !== 'undefined' && window.TimetableCore) || (typeof require === 'function' ? require('./core.js') : null);
          if (CoreRef && CoreRef.deduplicateAssignments) {
            st.assignments = CoreRef.deduplicateAssignments(Shared.clone(masterPayload.assignments), schoolYr, st.curriculum || [], false).cleaned;
          } else {
            st.assignments = Shared.clone(masterPayload.assignments);
          }
        }
        if (Array.isArray(masterPayload.baseTimetable)) {
          st.baseTimetable = Shared.clone(masterPayload.baseTimetable);
        } else if (Array.isArray(masterPayload.lockedSlots)) {
          // 기존 비고정 슬롯 유지 + 새로운 고정 블록(locked: true)으로 교체
          var unlocked = (st.baseTimetable || []).filter(function (s) { return !s.locked; });
          var newLocked = masterPayload.lockedSlots.map(function (lk, idx) {
            return Object.assign({}, lk, {
              slotId: lk.slotId || ('LOCK_' + (idx + 1)),
              locked: true,
              blockSize: 1
            });
          });
          st.baseTimetable = newLocked.concat(unlocked);
        }
        st.settings.updatedAt = new Date().toISOString();
        st.logs.push({
          logId: 'L' + (st.logs.length + 1),
          timestamp: st.settings.updatedAt,
          operatorEmail: user.email,
          action: 'SAVE_MASTER_DATA',
          targetId: 'MASTER',
          detail: '교사/수업배정/고정블록 기초자료 저장'
        });
        saveState(st);
        return { ok: true, data: Shared.privateView(st, user) };
      },
      saveUsers: async function (users) {
        var st = loadState();
        var user = getCurrentUser();
        if (user.role !== 'admin') {
          return { ok: false, errorCode: 'FORBIDDEN', error: '관리자만 사용자 계정을 관리할 수 있습니다.' };
        }
        st.users = Shared.clone(users || []);
        st.logs.push({
          logId: 'L' + (st.logs.length + 1),
          timestamp: new Date().toISOString(),
          operatorEmail: user.email,
          action: 'SAVE_USERS',
          targetId: 'USERS',
          detail: 'Google 계정 사용자 권한/승인 저장 (' + st.users.length + '명)'
        });
        saveState(st);
        return { ok: true, data: Shared.privateView(st, user) };
      },
      saveExams: async function (exams) {
        var st = loadState();
        var user = getCurrentUser();
        if (user.role !== 'admin') {
          return { ok: false, errorCode: 'FORBIDDEN', error: '관리자만 시험 시간표를 저장할 수 있습니다.' };
        }
        st.exams = Shared.clone(exams || []);
        saveState(st);
        return { ok: true, data: Shared.privateView(st, user) };
      },
      saveCurriculum: async function (curriculum) {
        var st = loadState();
        var user = getCurrentUser();
        if (user.role !== 'admin') {
          return { ok: false, errorCode: 'FORBIDDEN', error: '관리자만 교육과정 편제를 저장할 수 있습니다.' };
        }
        st.curriculum = Shared.clone(curriculum || []);
        st.settings.updatedAt = new Date().toISOString();
        st.logs.push({
          logId: 'L' + (st.logs.length + 1),
          timestamp: st.settings.updatedAt,
          operatorEmail: user.email,
          action: 'SAVE_CURRICULUM',
          targetId: 'CURRICULUM',
          detail: '교육과정 편제 저장 (' + st.curriculum.length + '개 항목)'
        });
        saveState(st);
        return { ok: true, data: Shared.privateView(st, user) };
      },
      saveClassCounts: async function (payload) {
        var st = loadState();
        var user = getCurrentUser();
        if (user.role !== 'admin') {
          return { ok: false, errorCode: 'FORBIDDEN', error: '관리자만 학급 수 및 특별실 설정을 변경할 수 있습니다.' };
        }
        var p = payload || {};
        var syncRes = Shared.syncClassesWithCounts(st, p.classCounts || st.classCounts);
        st.classes = syncRes.classes;
        st.classCounts = syncRes.classCounts;
        if (p.specialRooms) {
          st.settings.specialRooms = Object.assign({}, Shared.DEFAULT_SPECIAL_ROOMS, p.specialRooms);
        }
        if (p.defaultTeacherMaxHours != null) {
          st.settings.defaultTeacherMaxHours = Math.max(1, Number(p.defaultTeacherMaxHours) || 18);
        }
        if (p.subjectChoiceMode) {
          st.settings.subjectChoiceMode = p.subjectChoiceMode;
        }
        st.settings.updatedAt = new Date().toISOString();
        st.logs.push({
          logId: 'L' + (st.logs.length + 1),
          timestamp: st.settings.updatedAt,
          operatorEmail: user.email,
          action: 'SAVE_CLASS_COUNTS',
          targetId: 'CLASS_COUNTS',
          detail: '학급수 저장 (1학년 ' + st.classCounts[1] + ' / 2학년 ' + st.classCounts[2] + ' / 3학년 ' + st.classCounts[3] + ')'
        });
        saveState(st);
        return { ok: true, data: Shared.privateView(st, user), warnings: syncRes.warnings };
      },
      saveFixedSlots: async function (fixedSlots, dayPeriods) {
        var st = loadState();
        var user = getCurrentUser();
        if (user.role !== 'admin') {
          return { ok: false, errorCode: 'FORBIDDEN', error: '관리자만 고정 칸을 저장할 수 있습니다.' };
        }
        st.fixedSlots = Shared.clone(fixedSlots || []);
        if (dayPeriods) {
          st.settings.dayPeriods = Shared.clone(dayPeriods);
        }
        var warnings = Shared.validateFixedSlotsWithDayPeriods(st.fixedSlots, st.settings.dayPeriods);
        st.settings.updatedAt = new Date().toISOString();
        st.logs.push({
          logId: 'L' + (st.logs.length + 1),
          timestamp: st.settings.updatedAt,
          operatorEmail: user.email,
          action: 'SAVE_FIXED_SLOTS',
          targetId: 'FIXED_SLOTS',
          detail: '고정 칸 저장 (' + st.fixedSlots.length + '개)'
        });
        saveState(st);
        return { ok: true, data: Shared.privateView(st, user), warnings: warnings };
      },
      confirmWorkflowStep: async function (stepNo) {
        var st = loadState();
        var user = getCurrentUser();
        if (user.role !== 'admin') {
          return { ok: false, errorCode: 'FORBIDDEN', error: '관리자만 단계를 확정할 수 있습니다.' };
        }
        var res = Shared.confirmWorkflowStep(st, stepNo, new Date().toISOString());
        if (!res.ok) return res;
        st.logs.push({
          logId: 'L' + (st.logs.length + 1),
          timestamp: new Date().toISOString(),
          operatorEmail: user.email,
          action: 'CONFIRM_STEP',
          targetId: 'STEP_' + stepNo,
          detail: stepNo + '단계(' + res.step.stepName + ') 확정 v' + res.step.version
        });
        saveState(st);
        return { ok: true, data: Shared.privateView(st, user), step: res.step };
      },
      beginEditWorkflowStep: async function (stepNo) {
        var st = loadState();
        var user = getCurrentUser();
        if (user.role !== 'admin') return { ok: false, errorCode: 'FORBIDDEN', error: '관리자 전용입니다.' };
        var res = Shared.beginEditWorkflowStep(st, stepNo, new Date().toISOString());
        if (!res.ok) return res;
        saveState(st);
        return { ok: true, data: Shared.privateView(st, user), step: res.step };
      },
      cancelEditWorkflowStep: async function (stepNo) {
        var st = loadState();
        var user = getCurrentUser();
        if (user.role !== 'admin') return { ok: false, errorCode: 'FORBIDDEN', error: '관리자 전용입니다.' };
        var res = Shared.cancelEditWorkflowStep(st, stepNo);
        if (!res.ok) return res;
        saveState(st);
        return { ok: true, data: Shared.privateView(st, user) };
      },
      rollbackFromStep: async function (fromStepNo, reason) {
        var st = loadState();
        var user = getCurrentUser();
        if (user.role !== 'admin') {
          return { ok: false, errorCode: 'FORBIDDEN', error: '관리자만 단계를 초기화할 수 있습니다.' };
        }
        var res = Shared.rollbackFromStep(st, fromStepNo, reason, new Date().toISOString());
        if (res.warning) {
          st.logs.push({
            logId: 'L' + (st.logs.length + 1),
            timestamp: new Date().toISOString(),
            operatorEmail: user.email,
            action: 'ROLLBACK_STEP',
            targetId: 'STEP_' + fromStepNo,
            detail: res.warning
          });
        }
        saveState(st);
        return { ok: true, data: Shared.privateView(st, user), warning: res.warning, backedUp: res.backedUp };
      },
      saveCollection: async function (key, value) {
        var st = loadState();
        var user = getCurrentUser();
        if (user.role !== 'admin') {
          return { ok: false, errorCode: 'FORBIDDEN', error: '관리자만 데이터를 저장할 수 있습니다.' };
        }
        st[key] = Shared.clone(value);
        st.settings.updatedAt = new Date().toISOString();
        saveState(st);
        return { ok: true, data: Shared.privateView(st, user) };
      },
      submitTeacherConfirmation: async function (payload) {
        var st = loadState();
        var user = getCurrentUser();
        var p = payload || {};
        var tid = p.teacherId || user.teacherId;
        if (user.role !== 'admin' && user.teacherId && tid !== user.teacherId) {
          return { ok: false, errorCode: 'FORBIDDEN', error: '본인 확인만 제출할 수 있습니다.' };
        }
        if (!Array.isArray(st.teacherConfirmations)) st.teacherConfirmations = [];
        var idx = st.teacherConfirmations.findIndex(function (c) { return c.teacherId === tid; });
        var rec = {
          teacherId: tid,
          timetableVersion: p.timetableVersion || 'v1',
          status: p.status || 'confirmed',
          comment: p.comment || '',
          updatedAt: new Date().toISOString()
        };
        if (idx !== -1) st.teacherConfirmations[idx] = rec;
        else st.teacherConfirmations.push(rec);
        saveState(st);
        return { ok: true, data: Shared.privateView(st, user), confirmation: rec };
      }
    };
  }

  /**
   * RealServer (Google Apps Script + GIS OAuth + 401 자동 복구 인터셉터)
   */
  function createRealServer(options) {
    options = options || {};
    var apiUrl = options.apiUrl || Config.API_URL;
    var snapshotUrl = options.snapshotUrl || Config.SNAPSHOT_URL;
    var idToken = null;

    function setToken(token) {
      idToken = token;
    }

    function refreshTokenViaGIS() {
      return new Promise(function (resolve, reject) {
        if (typeof google === 'undefined' || !google.accounts || !google.accounts.id) {
          reject(new Error('GIS 라이브러리가 로드되지 않았습니다.'));
          return;
        }
        // 기존 만료 토큰을 비워야 새 토큰 수신을 정확히 대기함
        idToken = null;
        try {
          google.accounts.id.prompt(function (notification) {
            if (notification.isNotDisplayed && notification.isNotDisplayed()) {
              reject(new Error('GIS 자동 프롬프트가 차단되었습니다.'));
            }
          });
          // 콜백에서 setToken이 호출되기를 짧게 대기
          var waited = 0;
          var timer = setInterval(function () {
            waited += 100;
            if (idToken) {
              clearInterval(timer);
              resolve(idToken);
            } else if (waited >= 3000) {
              clearInterval(timer);
              reject(new Error('GIS 토큰 갱신 시간 초과'));
            }
          }, 100);
        } catch (err) {
          reject(err);
        }
      });
    }

    async function postGas(bodyObj, retryCount) {
      retryCount = retryCount || 0;
      var payload = Object.assign({}, bodyObj, { idToken: idToken });
      var resp = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload)
      });

      if (resp.status === 401 && retryCount === 0) {
        await refreshTokenViaGIS();
        return postGas(bodyObj, 1);
      }

      var json = await resp.json();
      if (json && json.errorCode === 'UNAUTHORIZED' && retryCount === 0) {
        await refreshTokenViaGIS();
        return postGas(bodyObj, 1);
      }
      return json;
    }

    return {
      isDemo: false,
      setToken: setToken,
      fetchPublicView: async function () {
        // 5.4절 정적 스냅샷 우선 조회 후 실패 시 Apps Script 폴백
        if (snapshotUrl) {
          try {
            var snapResp = await fetch(snapshotUrl + '?t=' + Date.now());
            if (snapResp.ok) {
              var snapData = await snapResp.json();
              return { ok: true, data: snapData, fromSnapshot: true };
            }
          } catch (e) {}
        }
        var res = await fetch(apiUrl + '?action=publicView');
        return res.json();
      },
      fetchPrivateView: async function () {
        return postGas({ action: 'privateView' });
      },
      mutateChange: async function (payload) {
        return postGas({ action: 'mutate', payload: payload });
      },
      saveBaseTimetable: async function (newBaseTimetable) {
        return postGas({ action: 'saveBaseTimetable', baseTimetable: newBaseTimetable });
      },
      saveSemesterConfig: async function (settingsPatch, assignmentTargets) {
        return postGas({
          action: 'saveSemesterConfig',
          settingsPatch: settingsPatch,
          assignmentTargets: assignmentTargets
        });
      },
      saveMasterData: async function (masterPayload) {
        return postGas({
          action: 'saveMasterData',
          masterPayload: masterPayload
        });
      },
      saveUsers: async function (users) {
        return postGas({
          action: 'saveUsers',
          users: users
        });
      },
      saveExams: async function (exams) {
        return postGas({
          action: 'saveExams',
          exams: exams
        });
      },
      saveCurriculum: async function (curriculum) {
        return postGas({
          action: 'saveCurriculum',
          curriculum: curriculum
        });
      },
      saveClassCounts: async function (payload) {
        return postGas({
          action: 'saveClassCounts',
          payload: payload
        });
      },
      saveFixedSlots: async function (fixedSlots, dayPeriods) {
        return postGas({
          action: 'saveFixedSlots',
          fixedSlots: fixedSlots,
          dayPeriods: dayPeriods
        });
      },
      confirmWorkflowStep: async function (stepNo) {
        return postGas({
          action: 'confirmWorkflowStep',
          stepNo: stepNo
        });
      },
      beginEditWorkflowStep: async function (stepNo) {
        return postGas({ action: 'beginEditWorkflowStep', stepNo: stepNo });
      },
      cancelEditWorkflowStep: async function (stepNo) {
        return postGas({ action: 'cancelEditWorkflowStep', stepNo: stepNo });
      },
      rollbackFromStep: async function (fromStepNo, reason) {
        return postGas({
          action: 'rollbackFromStep',
          fromStepNo: fromStepNo,
          reason: reason
        });
      },
      saveCollection: async function (key, value) {
        return postGas({
          action: 'saveCollection',
          key: key,
          value: value
        });
      },
      submitTeacherConfirmation: async function (payload) {
        return postGas({
          action: 'submitTeacherConfirmation',
          payload: payload
        });
      }
    };
  }

  function getServer() {
    if (Config && Config.MODE === 'real') {
      if (!Config.API_URL || Config.API_URL.indexOf('YOUR_DEPLOYMENT_ID') !== -1) {
        var msg = 'MODE가 real이지만 config.js의 API_URL이 설정되지 않아 Demo 모드로 동작합니다.';
        if (typeof console !== 'undefined') console.warn(msg);
        return createDemoServer();
      }
      return createRealServer();
    }
    return createDemoServer();
  }

  // 날짜 유틸
  function addDays(dateObj, days) {
    var d = new Date(dateObj.getTime());
    d.setDate(d.getDate() + days);
    return d;
  }

  function getMondayOfWeek(dateObj) {
    var d = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate());
    var day = d.getDay();
    var diff = day === 0 ? -6 : 1 - day;
    d.setDate(d.getDate() + diff);
    return d;
  }

  // 과목 이름 → 고유 색. 이름에 들어 있는 낱말로 찾고, 없으면 이름으로 정해진 색을 고른다
  var SUBJECT_COLORS = [
    ['창체', '#8B8D98'], ['동아리', '#8B8D98'], ['자율', '#8B8D98'], ['스포츠', '#8B8D98'], ['자습', '#8B8D98'],
    ['국어', '#D6409F'], ['수학', '#3E63DD'], ['영어', '#8E4EC6'], ['과학', '#12A594'],
    ['역사', '#AD7F58'], ['사회', '#C27C0E'], ['도덕', '#5B6B8C'], ['체육', '#E5484D'],
    ['음악', '#F76808'], ['미술', '#46A758'], ['기술', '#978365'], ['가정', '#978365'],
    ['정보', '#0090FF'], ['한문', '#7C6F64'], ['진로', '#00A2C7'], ['일본어', '#CA244D'], ['중국어', '#CA244D']
  ];
  var FALLBACK_COLORS = ['#3E63DD', '#12A594', '#8E4EC6', '#C27C0E', '#D6409F', '#46A758', '#0090FF', '#AD7F58'];
  function subjectColor(name) {
    var n = String(name || '');
    if (!n || n === '-') return '';
    for (var i = 0; i < SUBJECT_COLORS.length; i++) {
      if (n.indexOf(SUBJECT_COLORS[i][0]) !== -1) return SUBJECT_COLORS[i][1];
    }
    var h = 0;
    for (var j = 0; j < n.length; j++) h = (h * 31 + n.charCodeAt(j)) >>> 0;
    return FALLBACK_COLORS[h % FALLBACK_COLORS.length];
  }
  // 학년 색 (교사 '내 시간표'용): '2-3' → 2학년 색
  var GRADE_COLORS = { '1': '#2F9E6B', '2': '#3E63DD', '3': '#8E4EC6' };
  function gradeColor(classId) {
    var g = String(classId || '').split('-')[0];
    return GRADE_COLORS[g] || '#8B8D98';
  }

  // 교시 종료 시각 = 시작 + 수업 시간(분). 설정에 수업 시간이 없어 45분으로 가정 [확인 필요]
  var PERIOD_MINUTES = 45;
  function addMinutesHM(hm, min) {
    var t = String(hm).split(':').map(Number);
    var total = t[0] * 60 + t[1] + min;
    return ('0' + Math.floor(total / 60)).slice(-2) + ':' + ('0' + (total % 60)).slice(-2);
  }
  function periodEndTime(settings, period) {
    return addMinutesHM(Shared.getPeriodStartTime(settings, period), PERIOD_MINUTES);
  }
  function periodRangeLabel(settings, period) {
    return Shared.getPeriodStartTime(settings, period) + ' ~ ' + periodEndTime(settings, period);
  }
  function minutesLeft(settings, period, now) {
    var e = periodEndTime(settings, period).split(':').map(Number);
    return Math.max(0, e[0] * 60 + e[1] - (now.getHours() * 60 + now.getMinutes()));
  }

  function subjectStyleAttr(name) {
    var c = subjectColor(name);
    return c ? ' style="--sc:' + c + '"' : '';
  }

  // 주 범위 글자: '12/14(월) ~ 12/18(금) · 이번 주'
  function weekRangeLabel(week, today) {
    if (!week || !week.length) return '';
    var todayStr = Shared.formatDateYMD(today || new Date());
    var thisWeekStr = Shared.formatDateYMD(getSchoolWeekBase(today || new Date()));
    var first = week[0], last = week[week.length - 1];
    var tag = '';
    if (week.some(function (w) { return w.dateStr === todayStr; })) tag = ' · 이번 주';
    else if (week.some(function (w) { return w.dateStr === thisWeekStr; })) tag = ' · 다가오는 주';
    return first.shortDate + '(' + first.dayOfWeek + ') ~ ' + last.shortDate + '(' + last.dayOfWeek + ')' + tag;
  }

  // 표 머리에 오늘·쉬는 날 표시, 오늘 열 칸에 is-today 클래스
  function decorateWeekTable(headRow, tbody, week, settings, today) {
    if (!headRow || !week) return;
    var todayStr = Shared.formatDateYMD(today || new Date());
    var ths = headRow.querySelectorAll('th');
    week.forEach(function (w, i) {
      var th = ths[i + 1];
      if (!th) return;
      var hol = Shared.getHolidayName ? Shared.getHolidayName(w.dateStr, settings) : '';
      if (w.dateStr === todayStr) {
        th.classList.add('is-today');
        th.insertAdjacentHTML('beforeend', '<br><span class="today-pill">오늘</span>');
      }
      if (hol) {
        th.classList.add('is-holiday');
        th.insertAdjacentHTML('beforeend', '<br><span class="holiday-pill">' + escapeHtml(hol) + '</span>');
      }
      if (tbody) {
        Array.prototype.forEach.call(tbody.rows, function (tr) {
          var td = tr.cells[i + 1];
          if (!td) return;
          if (w.dateStr === todayStr) td.classList.add('is-today');
          if (hol) td.classList.add('is-holiday');
        });
      }
    });
  }

  // 토·일에는 다음 주를 '이번 주'로 본다 (주말에 앱을 열면 다가오는 한 주가 필요)
  function getSchoolWeekBase(dateObj) {
    var d = new Date((dateObj || new Date()).getTime());
    var day = d.getDay();
    if (day === 6) d.setDate(d.getDate() + 2);
    else if (day === 0) d.setDate(d.getDate() + 1);
    return d;
  }

  function getWeekDates(baseDate) {
    var monday = getMondayOfWeek(baseDate || new Date());
    var labels = ['월', '화', '수', '목', '금'];
    return labels.map(function (lbl, idx) {
      var d = addDays(monday, idx);
      return {
        dayOfWeek: lbl,
        dateStr: Shared.formatDateYMD(d),
        shortDate: (d.getMonth() + 1) + '/' + d.getDate()
      };
    });
  }

  // UI 유틸: 토스트 및 클립보드 복사
  function showToast(message, type) {
    if (typeof document === 'undefined') return;
    var container = document.getElementById('toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toast-container';
      document.body.appendChild(container);
    }
    var existingToasts = container.querySelectorAll('.toast');
    for (var ti = 0; ti < existingToasts.length; ti++) {
      if (existingToasts[ti].textContent === message) return;
    }
    var toast = document.createElement('div');
    toast.className = 'toast toast-' + (type || 'info');
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(function () {
      toast.classList.add('fade-out');
      setTimeout(function () {
        if (toast.parentNode) toast.parentNode.removeChild(toast);
      }, 300);
    }, 3200);
  }

  async function copyText(text) {
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    if (typeof document !== 'undefined') {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      return true;
    }
    return false;
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  return {
    createSampleState: createSampleState,
    createDemoServer: createDemoServer,
    createRealServer: createRealServer,
    getServer: getServer,
    addDays: addDays,
    getMondayOfWeek: getMondayOfWeek,
    getWeekDates: getWeekDates,
    showToast: showToast,
    copyText: copyText,
    getSchoolWeekBase: getSchoolWeekBase,
    subjectColor: subjectColor,
    gradeColor: gradeColor,
    subjectStyleAttr: subjectStyleAttr,
    periodEndTime: periodEndTime,
    periodRangeLabel: periodRangeLabel,
    minutesLeft: minutesLeft,
    PERIOD_MINUTES: PERIOD_MINUTES,
    weekRangeLabel: weekRangeLabel,
    decorateWeekTable: decorateWeekTable,
    escapeHtml: escapeHtml
  };
}));
