/**
 * src/core.js
 * 브라우저 전용 (staff) - 시간표 자동 생성(Simulated Annealing), 충돌 검증, 시수 계산, 정기고사 감독 배정
 * 지침서 1.3, 5.1, 5.2절 구현
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    var shared = require('./shared.js');
    module.exports = factory(shared);
  } else {
    root.TimetableCore = factory(root.TimetableShared);
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (Shared) {
  'use strict';

  var DAYS = ['월', '화', '수', '목', '금'];

  /**
   * 요일별 기본 교시 수 (소규모 중학교 기본: 월~목 7교시, 금 6교시 또는 전일 7교시 지원)
   */
  var DEFAULT_DAY_PERIODS = {
    '월': 7,
    '화': 7,
    '수': 6,
    '목': 7,
    '금': 6
  };

  /**
   * 5.1 소규모 학교 프리셋 생성기 (3~6학급 농어촌 중학교)
   */
  function getSmallSchoolPreset(classCount) {
    var count = Math.max(3, Math.min(6, Number(classCount) || 3));
    return {
      name: '농어촌 소규모 중학교 (' + count + '학급)',
      classCount: count,
      dayPeriods: Shared.clone(DEFAULT_DAY_PERIODS),
      weights: {
        w1_teacherConflict: 1000,
        w2_unavailableViolation: 500,
        w3_consecutiveOver3: 120,
        w4_dailyVariance: 15
      },
      lockedSubjects: ['창체', '동아리', '스포츠'],
      doubleBlockSubjects: ['기술가정', '미술', '체육']
    };
  }

  /**
   * 교사의 출강 불가 요일/슬롯 파싱
   * unavailableSlots 예: ["화", "목-7", "금"]
   */
  function isTeacherUnavailable(teacher, day, period) {
    if (!teacher || !teacher.unavailableSlots) return false;
    var slots = Array.isArray(teacher.unavailableSlots)
      ? teacher.unavailableSlots
      : String(teacher.unavailableSlots).split(',').map(function (s) { return s.trim(); }).filter(Boolean);

    for (var i = 0; i < slots.length; i++) {
      var token = slots[i];
      if (token === day) return true;
      if (token === day + '-' + period) return true;
    }
    return false;
  }

  function isTeacherPinned(teacher, dayOfWeek, period) {
    if (!teacher || !Array.isArray(teacher.pinnedSlots)) return false;
    var d = String(dayOfWeek || '').trim();
    var p = Number(period);
    for (var i = 0; i < teacher.pinnedSlots.length; i++) {
      var pin = teacher.pinnedSlots[i];
      if (pin && pin.day === d && Number(pin.period) === p) return pin;
    }
    return false;
  }

  function pinnedBlockReason(teacher, dayOfWeek, period) {
    var pin = isTeacherPinned(teacher, dayOfWeek, period);
    if (!pin) return '';
    var name = (teacher && teacher.name) ? teacher.name : '해당 교사';
    var clsTxt = pin.classId ? (' ' + pin.classId) : '';
    var subTxt = pin.subject ? (' ' + pin.subject) : '';
    return name + ' 선생님 이동금지 수업(' + dayOfWeek + ' ' + period + '교시' + clsTxt + subTxt + ')';
  }

  /**
   * 기초 시간표 충돌 및 제약 검증
   */
  function verifyBaseTimetable(baseTimetable, teachers, classes, dayPeriods) {
    dayPeriods = dayPeriods || DEFAULT_DAY_PERIODS;
    var teacherMap = {};
    (teachers || []).forEach(function (t) { teacherMap[t.id] = t; });

    var conflicts = [];
    var teacherSlotMap = {};
    var classTeacherDayPeriods = {};

    for (var i = 0; i < baseTimetable.length; i++) {
      var s = baseTimetable[i];
      var key = s.dayOfWeek + '__' + s.period + '__' + s.teacherId;
      if (s.teacherId && s.teacherId !== 'NONE') {
        if (teacherSlotMap[key]) {
          conflicts.push({
            type: 'TEACHER_CONFLICT',
            dayOfWeek: s.dayOfWeek,
            period: s.period,
            teacherId: s.teacherId,
            detail: s.dayOfWeek + ' ' + s.period + '교시 교사(' + s.teacherId + ') 중복 (' + teacherSlotMap[key] + ', ' + s.classId + ')'
          });
        } else {
          teacherSlotMap[key] = s.classId;
        }

        var t = teacherMap[s.teacherId];
        if (isTeacherUnavailable(t, s.dayOfWeek, s.period)) {
          conflicts.push({
            type: 'UNAVAILABLE_VIOLATION',
            dayOfWeek: s.dayOfWeek,
            period: s.period,
            teacherId: s.teacherId,
            detail: s.dayOfWeek + ' ' + s.period + '교시 순회/출강 불가일 위반 (' + (t ? t.name : s.teacherId) + ')'
          });
        }

        var ctdKey = s.dayOfWeek + '__' + s.teacherId;
        if (!classTeacherDayPeriods[ctdKey]) classTeacherDayPeriods[ctdKey] = [];
        classTeacherDayPeriods[ctdKey].push(Number(s.period));
      }
    }

    // 교사별 같은 요일 3연강 초과(4연강 이상) 체크 (evaluateCost와 동일 기준)
    Object.keys(classTeacherDayPeriods).forEach(function (k) {
      var arr = classTeacherDayPeriods[k].slice().sort(function (a, b) { return a - b; });
      var streak = 1;
      for (var idx = 1; idx < arr.length; idx++) {
        if (arr[idx] === arr[idx - 1] + 1) {
          streak++;
          if (streak >= 4) {
            conflicts.push({
              type: 'CONSECUTIVE_OVER_3',
              detail: k.replace(/__/g, ' ') + ' 3연강 초과 발생'
            });
          }
        } else {
          streak = 1;
        }
      }
    });

    return {
      ok: conflicts.length === 0,
      conflicts: conflicts
    };
  }

  /**
   * 교사 주당 수업 시수가 '수업 가능한 칸 수'(요일별 교시 합 - 출강 불가 칸)를 넘는지 검사.
   * 넘으면 어떤 생성 방법으로도 교사 중복을 없앨 수 없으므로 시간표 만들기 전에 알려야 한다.
   */
  function computeTeacherCapacityIssues(teachers, assignments, dayPeriods) {
    dayPeriods = dayPeriods || DEFAULT_DAY_PERIODS;
    var hours = {};
    (assignments || []).forEach(function (a) {
      if (!a.teacherId || a.teacherId === 'NONE') return;
      hours[a.teacherId] = (hours[a.teacherId] || 0) + (Number(a.weeklyHours) || 0);
    });
    var issues = [];
    (teachers || []).forEach(function (t) {
      var h = hours[t.id] || 0;
      if (!h) return;
      var cap = 0;
      DAYS.forEach(function (d) {
        var maxP = dayPeriods[d] || 7;
        for (var p = 1; p <= maxP; p++) {
          if (!isTeacherUnavailable(t, d, p)) cap += 1;
        }
      });
      if (h > cap) {
        issues.push({
          teacherId: t.id,
          name: t.name || t.id,
          hours: h,
          capacity: cap,
          detail: (t.name || t.id) + ' 주 ' + h + '시간 > 수업 가능 ' + cap + '칸: 시간이 겹칠 수밖에 없습니다. ' + (h - cap) + '시간 이상을 다른 교사에게 옮기세요'
        });
      }
    });
    return issues;
  }

  function isAssignmentExcluded(assignObj, day, period) {
    if (!assignObj || !assignObj.excludedSlots) return false;
    var slots = Array.isArray(assignObj.excludedSlots)
      ? assignObj.excludedSlots
      : String(assignObj.excludedSlots).split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    for (var i = 0; i < slots.length; i++) {
      if (slots[i] === day || slots[i] === day + '-' + period) return true;
    }
    return false;
  }

  /**
   * 5.2 담금질 기법 비용 함수 계산
   * Cost = w1 * 교사 중복 + w2 * 순회일/배제조건 위반 + w3 * 3연강 초과 + w4 * 일일 시수 편차
   */
  function evaluateCost(grid, teachers, classes, dayPeriods, weights, assignments) {
    weights = weights || getSmallSchoolPreset(classes.length).weights;
    var teacherMap = {};
    teachers.forEach(function (t) { teacherMap[t.id] = t; });
    var assignMap = {};
    (assignments || []).forEach(function (a) { assignMap[a.id] = a; });

    var teacherConflictCount = 0;
    var unavailableCount = 0;
    var consecutiveOver3Count = 0;
    var sameClassSameDayTeacherCount = 0;
    var dailyVarianceScore = 0;

    // 1) 교사 중복 및 순회일/배제조건 위반
    for (var dIdx = 0; dIdx < DAYS.length; dIdx++) {
      var day = DAYS[dIdx];
      var maxP = dayPeriods[day] || 7;
      for (var p = 1; p <= maxP; p++) {
        var seenTeachers = {};
        for (var cIdx = 0; cIdx < classes.length; cIdx++) {
          var cid = classes[cIdx].id;
          var cell = grid[cid][day][p];
          if (!cell || !cell.teacherId || cell.teacherId === 'NONE') continue;
          if (seenTeachers[cell.teacherId]) {
            teacherConflictCount += 1;
          } else {
            seenTeachers[cell.teacherId] = true;
          }
          if (!cell.locked && isAssignmentExcluded(assignMap[cell.assignId], day, p)) {
            unavailableCount += 1;
          }
          if (isTeacherUnavailable(teacherMap[cell.teacherId], day, p)) {
            unavailableCount += 1;
          }
        }
      }
    }

    // 2) 교사별 3연강 초과 및 일일 시수 편차
    var teacherDailyCounts = {};
    teachers.forEach(function (t) {
      teacherDailyCounts[t.id] = { '월': 0, '화': 0, '수': 0, '목': 0, '금': 0 };
    });

    for (var dIdx2 = 0; dIdx2 < DAYS.length; dIdx2++) {
      var d2 = DAYS[dIdx2];
      var maxP2 = dayPeriods[d2] || 7;
      var teacherPeriodsToday = {};

      for (var p2 = 1; p2 <= maxP2; p2++) {
        for (var cIdx2 = 0; cIdx2 < classes.length; cIdx2++) {
          var cell2 = grid[classes[cIdx2].id][d2][p2];
          if (!cell2 || !cell2.teacherId || cell2.teacherId === 'NONE') continue;
          if (!teacherPeriodsToday[cell2.teacherId]) teacherPeriodsToday[cell2.teacherId] = [];
          teacherPeriodsToday[cell2.teacherId].push(p2);
          if (teacherDailyCounts[cell2.teacherId]) {
            teacherDailyCounts[cell2.teacherId][d2] += 1;
          }
        }
      }

      // 같은 학급 + 같은 날에 동일 교사가 과목이 달라도 2회 이상 배정되는지 검사 (2연강 블록 1쌍은 1회로 인정)
      for (var cIdx3 = 0; cIdx3 < classes.length; cIdx3++) {
        var cid3 = classes[cIdx3].id;
        var seenTeacherInClassDay = {};
        for (var p3 = 1; p3 <= maxP2; p3++) {
          var cell3 = grid[cid3][d2][p3];
          if (!cell3 || cell3.locked || !cell3.teacherId || cell3.teacherId === 'NONE') continue;
          var token = cell3.blockGroupId ? ('BLOCK_' + cell3.blockGroupId) : ('SINGLE_' + p3);
          if (!seenTeacherInClassDay[cell3.teacherId]) {
            seenTeacherInClassDay[cell3.teacherId] = token;
          } else if (seenTeacherInClassDay[cell3.teacherId] !== token) {
            sameClassSameDayTeacherCount += 1;
          }
        }
      }

      Object.keys(teacherPeriodsToday).forEach(function (tid) {
        var arr = teacherPeriodsToday[tid].sort(function (a, b) { return a - b; });
        var streak = 1;
        for (var i = 1; i < arr.length; i++) {
          if (arr[i] === arr[i - 1] + 1) {
            streak += 1;
            if (streak >= 4) consecutiveOver3Count += 1;
          } else {
            streak = 1;
          }
        }
      });
    }

    // 일일 시수 편차 (각 교사의 요일별 수업 수 분산)
    Object.keys(teacherDailyCounts).forEach(function (tid) {
      var tObj = teacherMap[tid];
      var activeDays = DAYS.filter(function (d) { return !isTeacherUnavailable(tObj, d, 1); });
      if (activeDays.length <= 1) return;
      var sum = 0;
      activeDays.forEach(function (d) { sum += teacherDailyCounts[tid][d]; });
      var mean = sum / activeDays.length;
      activeDays.forEach(function (d) {
        var diff = teacherDailyCounts[tid][d] - mean;
        dailyVarianceScore += diff * diff;
      });
    });

    var w5 = weights.w5_sameClassDayTeacher || 300;
    var totalCost =
      weights.w1_teacherConflict * teacherConflictCount +
      weights.w2_unavailableViolation * unavailableCount +
      weights.w3_consecutiveOver3 * consecutiveOver3Count +
      w5 * sameClassSameDayTeacherCount +
      weights.w4_dailyVariance * dailyVarianceScore;

    return {
      cost: Math.round(totalCost * 100) / 100,
      breakdown: {
        teacherConflictCount: teacherConflictCount,
        unavailableCount: unavailableCount,
        consecutiveOver3Count: consecutiveOver3Count,
        sameClassSameDayTeacherCount: sameClassSameDayTeacherCount,
        dailyVarianceScore: Math.round(dailyVarianceScore * 100) / 100
      }
    };
  }

  function buildLockedSlotsFromFixed(fixedSlots, classes, teachers, semester, gradeFixedSlots) {
    var sem = Number(semester) || 1;
    var homeroomTeacherByClass = {};
    var homeroomCountByTeacher = {};
    (teachers || []).forEach(function (t) {
      if (t.homeroomClassId) {
        homeroomCountByTeacher[t.id] = (homeroomCountByTeacher[t.id] || 0) + 1;
        homeroomTeacherByClass[t.homeroomClassId] = t.id;
      }
    });

    var locked = [];
    (classes || []).forEach(function (cls) {
      if (cls.isActive === false) return;
      // 2단계에서 그 학년 창체를 N칸으로 정했으면 창체 고정 칸은 앞에서부터 N개만 잠근다 (0칸 = 잠그지 않고 교과로 씀)
      var creativeLimit = gradeFixedSlots ? getGradeFixedSlotCounts(gradeFixedSlots, cls.grade, sem).creativeSlots : Infinity;
      var creativeUsed = 0;
      (fixedSlots || []).forEach(function (fs) {
        var gradeOk = fs.grade === 'all' || Number(fs.grade) === Number(cls.grade);
        var semOk = fs.semester === 'all' || Number(fs.semester) === sem;
        if (!gradeOk || !semOk) return;
        if (String(fs.content || '창체').indexOf('창체') !== -1) {
          if (creativeUsed >= creativeLimit) return;
          creativeUsed += 1;
        }
        var hrTid = homeroomTeacherByClass[cls.id];
        var tid = (hrTid && homeroomCountByTeacher[hrTid] === 1 && String(fs.content || '').indexOf('창체') !== -1)
          ? hrTid
          : 'NONE';
        locked.push({
          slotId: 'LOCK_FIX_' + cls.id + '_' + fs.dayOfWeek + '_' + fs.period,
          dayOfWeek: fs.dayOfWeek,
          period: Number(fs.period),
          classId: cls.id,
          assignId: 'LOCKED_CREATIVE',
          subject: fs.content || '창체',
          teacherId: tid,
          locked: true
        });
      });
    });
    return locked;
  }

  /**
   * 5.2 담금질 기법(Simulated Annealing) 기반 시간표 자동 생성
   * - 고정 블록(locked: true) 및 fixedSlots 마스킹
   * - 2연강 블록(blockSize === 2)은 동일 크기 2연강 블록 또는 인접 1+1 슬롯과만 교환
   */
  function generateTimetableSA(params) {
    var teachers = params.teachers || [];
    var classes = (params.classes || []).filter(function (c) { return c.isActive !== false; });
    var assignments = params.assignments || [];
    var fixedLocked = Array.isArray(params.fixedSlots)
      ? buildLockedSlotsFromFixed(params.fixedSlots, classes, teachers, params.semester || 1, params.gradeFixedSlots)
      : [];
    var lockedSlots = (params.lockedSlots || []).concat(fixedLocked); // [{ dayOfWeek, period, classId, subject, teacherId, assignId }]
    var dayPeriods = params.dayPeriods || DEFAULT_DAY_PERIODS;
    var preset = getSmallSchoolPreset(classes.length);
    var weights = params.weights || preset.weights;
    var maxIterations = params.maxIterations || 4000;

    // 1) 빈 그리드 초기화 및 고정 블록 마스킹
    var grid = {};
    classes.forEach(function (c) {
      grid[c.id] = {};
      DAYS.forEach(function (d) {
        grid[c.id][d] = {};
        var maxP = dayPeriods[d] || 7;
        for (var p = 1; p <= maxP; p++) {
          grid[c.id][d][p] = null;
        }
      });
    });

    lockedSlots.forEach(function (lk) {
      if (grid[lk.classId] && grid[lk.classId][lk.dayOfWeek] && lk.period <= (dayPeriods[lk.dayOfWeek] || 7)) {
        grid[lk.classId][lk.dayOfWeek][lk.period] = {
          assignId: lk.assignId || 'LOCKED',
          subject: lk.subject || '창체',
          teacherId: lk.teacherId || 'NONE',
          locked: true,
          blockSize: 1,
          blockGroupId: null
        };
      }
    });

    // 1-2) 교사 이동금지(고정 수업 pinnedSlots) 선배치 및 잠금
    var teacherMapSA = {};
    teachers.forEach(function (t) { if (t && t.id) teacherMapSA[t.id] = t; });
    var pinTeacherSlot = {};
    var pinErrors = [];
    var pinnedUsedByAssign = {};
    teachers.forEach(function (t) {
      if (!t || t.isActive === false || !Array.isArray(t.pinnedSlots)) return;
      t.pinnedSlots.forEach(function (pin) {
        if (!pin || !pin.day || !pin.period || !pin.classId) return;
        if (isTeacherUnavailable(t, pin.day, pin.period)) return; // 배정금지 우선
        var tpKey = t.id + '__' + pin.day + '__' + Number(pin.period);
        if (pinTeacherSlot[tpKey]) {
          pinErrors.push(t.name + ' 선생님 고정 수업이 ' + pin.day + ' ' + pin.period + '교시에 중복 지정되었습니다.');
          return;
        }
        pinTeacherSlot[tpKey] = true;
        if (grid[pin.classId] && grid[pin.classId][pin.day] && Number(pin.period) <= (dayPeriods[pin.day] || 7)) {
          var matchAssign = assignments.find(function (a) {
            return a.classId === pin.classId && a.teacherId === t.id && (!pin.subject || a.subject === pin.subject);
          });
          var aid = matchAssign ? matchAssign.id : ('PIN_' + t.id + '_' + pin.day + '_' + pin.period);
          grid[pin.classId][pin.day][Number(pin.period)] = {
            assignId: aid,
            subject: pin.subject || (matchAssign ? matchAssign.subject : '고정'),
            teacherId: t.id,
            locked: true,
            pinned: true,
            blockSize: 1,
            blockGroupId: null
          };
          if (matchAssign) pinnedUsedByAssign[matchAssign.id] = (pinnedUsedByAssign[matchAssign.id] || 0) + 1;
        }
      });
    });

    // 2) 수업 배정 목록을 단일(1) 및 2연강 블록(2) 노드로 분해하여 초기 배치
    var blockCounter = 1;
    var unplaced = [];
    classes.forEach(function (cls) {
      var classAssigns = assignments.filter(function (a) { return a.classId === cls.id; });
      var singles = [];
      var doubles = [];

      // 고정 칸으로 이미 잠근 창체 시간만큼 창체 배정 행에서 빼서 두 번 놓이지 않게 한다
      var lockedCreative = 0;
      DAYS.forEach(function (d) {
        var maxP = dayPeriods[d] || 7;
        for (var p = 1; p <= maxP; p++) {
          var lc = grid[cls.id][d][p];
          if (lc && lc.locked && !lc.pinned && String(lc.subject || '').indexOf('창체') !== -1) lockedCreative += 1;
        }
      });

      classAssigns.forEach(function (a) {
        var remaining = Number(a.weeklyHours) || 0;
        if (pinnedUsedByAssign[a.id]) {
          remaining = Math.max(0, remaining - pinnedUsedByAssign[a.id]);
        }
        if (lockedCreative > 0 && (a.category === '창체' || String(a.subject || '').indexOf('창체') !== -1)) {
          var used = Math.min(lockedCreative, remaining);
          remaining -= used;
          lockedCreative -= used;
        }
        var isDoublePreferred = a.preferDouble || preset.doubleBlockSubjects.indexOf(a.subject) !== -1;
        while (remaining >= 2 && isDoublePreferred) {
          doubles.push({
            assignId: a.id,
            subject: a.subject,
            teacherId: a.teacherId,
            blockSize: 2,
            blockGroupId: 'B' + (blockCounter++)
          });
          remaining -= 2;
        }
        for (var r = 0; r < remaining; r++) {
          singles.push({
            assignId: a.id,
            subject: a.subject,
            teacherId: a.teacherId,
            blockSize: 1,
            blockGroupId: null
          });
        }
      });

      // 2연강 블록 먼저 인접 빈 슬롯에 배치 (초기 배치에서도 출강 불가 회피)
      doubles.forEach(function (dbl) {
        var placed = false;
        var tObjD = teacherMapSA[dbl.teacherId];
        for (var pass = 0; pass < 2 && !placed; pass++) {
          for (var dIdx = 0; dIdx < DAYS.length && !placed; dIdx++) {
            var d = DAYS[dIdx];
            var maxP = dayPeriods[d] || 7;
            for (var p = 1; p < maxP && !placed; p++) {
              if (!grid[cls.id][d][p] && !grid[cls.id][d][p + 1]) {
                if (pass === 0 && (isTeacherUnavailable(tObjD, d, p) || isTeacherUnavailable(tObjD, d, p + 1))) continue;
                grid[cls.id][d][p] = Object.assign({}, dbl, { blockPart: 1, locked: false });
                grid[cls.id][d][p + 1] = Object.assign({}, dbl, { blockPart: 2, locked: false });
                placed = true;
              }
            }
          }
        }
        if (!placed) {
          // 인접 2칸이 없으면 단일로 폴백
          singles.push(Object.assign({}, dbl, { blockSize: 1, blockGroupId: null }));
          singles.push(Object.assign({}, dbl, { blockSize: 1, blockGroupId: null }));
        }
      });

      // 단일 교시 빈 슬롯에 배치 (출강 불가 아닌 칸 우선, 불가피할 때만 폴백)
      var remainingSingles = [];
      singles.forEach(function (sg) {
        var tObjS = teacherMapSA[sg.teacherId];
        var placedS = false;
        for (var passS = 0; passS < 2 && !placedS; passS++) {
          for (var dIdx2 = 0; dIdx2 < DAYS.length && !placedS; dIdx2++) {
            var d2 = DAYS[dIdx2];
            var maxP2 = dayPeriods[d2] || 7;
            for (var p2 = 1; p2 <= maxP2 && !placedS; p2++) {
              if (!grid[cls.id][d2][p2]) {
                if (passS === 0 && isTeacherUnavailable(tObjS, d2, p2)) continue;
                grid[cls.id][d2][p2] = Object.assign({}, sg, { locked: false });
                placedS = true;
              }
            }
          }
        }
        if (!placedS) remainingSingles.push(sg);
      });
      // 칸이 모자라 못 놓은 수업은 조용히 버리지 않고 알린다
      remainingSingles.forEach(function (sg) {
        unplaced.push({ classId: cls.id, subject: sg.subject, teacherId: sg.teacherId });
      });
    });

    // 3) 담금질(SA) 루프
    var currentEval = evaluateCost(grid, teachers, classes, dayPeriods, weights, assignments);
    var bestGrid = Shared.clone(grid);
    var bestEval = Shared.clone(currentEval);

    var temp = 120.0;
    var coolingRate = 0.9985;

    for (var iter = 0; iter < maxIterations; iter++) {
      if (bestEval.cost === 0) break;

      var clsObj = classes[Math.floor(Math.random() * classes.length)];
      var cid = clsObj.id;
      var dA = DAYS[Math.floor(Math.random() * DAYS.length)];
      var dB = DAYS[Math.floor(Math.random() * DAYS.length)];
      var maxPA = dayPeriods[dA] || 7;
      var maxPB = dayPeriods[dB] || 7;
      var pA = 1 + Math.floor(Math.random() * maxPA);
      var pB = 1 + Math.floor(Math.random() * maxPB);

      if (dA === dB && pA === pB) continue;

      var cellA = grid[cid][dA][pA];
      var cellB = grid[cid][dB][pB];

      // 고정 블록 마스킹 제외
      if ((cellA && cellA.locked) || (cellB && cellB.locked)) continue;

      var moveType = 'single';
      // 2연강 블록 연산자 처리
      if ((cellA && cellA.blockSize === 2) || (cellB && cellB.blockSize === 2)) {
        // 2연강은 시작 교시(blockPart === 1) 기준으로만 교환 시도
        var startPA = cellA && cellA.blockSize === 2 ? (cellA.blockPart === 2 ? pA - 1 : pA) : pA;
        var startPB = cellB && cellB.blockSize === 2 ? (cellB.blockPart === 2 ? pB - 1 : pB) : pB;
        if (startPA < 1 || startPA >= maxPA || startPB < 1 || startPB >= maxPB) continue;
        if (dA === dB && Math.abs(startPA - startPB) < 2) continue;

        var a1 = grid[cid][dA][startPA];
        var a2 = grid[cid][dA][startPA + 1];
        var b1 = grid[cid][dB][startPB];
        var b2 = grid[cid][dB][startPB + 1];
        if ((a1 && a1.locked) || (a2 && a2.locked) || (b1 && b1.locked) || (b2 && b2.locked)) continue;
        // 2연강이 아닌 다른 2연강의 중간을 자르지 않도록 검증
        if ((a1 && a1.blockSize === 2 && a1.blockPart !== 1) || (a2 && a2.blockSize === 2 && a2.blockPart !== 2)) continue;
        if ((b1 && b1.blockSize === 2 && b1.blockPart !== 1) || (b2 && b2.blockSize === 2 && b2.blockPart !== 2)) continue;

        // 2x2 블록 치환
        grid[cid][dA][startPA] = b1;
        grid[cid][dA][startPA + 1] = b2;
        grid[cid][dB][startPB] = a1;
        grid[cid][dB][startPB + 1] = a2;
        moveType = 'double';
        pA = startPA;
        pB = startPB;
      } else {
        // 단일 교시 치환
        grid[cid][dA][pA] = cellB;
        grid[cid][dB][pB] = cellA;
      }

      var nextEval = evaluateCost(grid, teachers, classes, dayPeriods, weights, assignments);
      var delta = nextEval.cost - currentEval.cost;

      if (delta <= 0 || Math.random() < Math.exp(-delta / Math.max(temp, 0.01))) {
        currentEval = nextEval;
        if (nextEval.cost < bestEval.cost) {
          bestEval = Shared.clone(nextEval);
          bestGrid = Shared.clone(grid);
        }
      } else {
        // 원복
        if (moveType === 'double') {
          var t1 = grid[cid][dA][pA];
          var t2 = grid[cid][dA][pA + 1];
          grid[cid][dA][pA] = grid[cid][dB][pB];
          grid[cid][dA][pA + 1] = grid[cid][dB][pB + 1];
          grid[cid][dB][pB] = t1;
          grid[cid][dB][pB + 1] = t2;
        } else {
          grid[cid][dA][pA] = cellA;
          grid[cid][dB][pB] = cellB;
        }
      }

      temp *= coolingRate;
    }

    // 4) flat baseTimetable 배열로 변환
    var resultSlots = [];
    var slotCounter = 1;
    classes.forEach(function (c) {
      DAYS.forEach(function (d) {
        var maxP = dayPeriods[d] || 7;
        for (var p = 1; p <= maxP; p++) {
          var cell = bestGrid[c.id][d][p];
          if (!cell) continue;
          resultSlots.push({
            slotId: 'S' + (slotCounter++),
            dayOfWeek: d,
            period: p,
            classId: c.id,
            assignId: cell.assignId,
            subject: cell.subject,
            teacherId: cell.teacherId,
            locked: Boolean(cell.locked),
            blockSize: cell.blockSize || 1
          });
        }
      });
    });

    return {
      baseTimetable: resultSlots,
      evaluation: bestEval,
      iterations: maxIterations,
      unplaced: unplaced,
      capacityIssues: computeTeacherCapacityIssues(teachers, assignments.filter(function (a) {
        return classes.some(function (c) { return c.id === a.classId; });
      }), dayPeriods)
    };
  }

  /**
   * 교사별 주간 시수 및 변경(보강/결강) 반영 시수 계산
   */
  function calculateTeacherHours(state) {
    var base = state.baseTimetable || [];
    var teachers = state.teachers || [];
    var map = {};

    teachers.forEach(function (t) {
      map[t.id] = {
        teacherId: t.id,
        name: t.name,
        subject: t.subject,
        maxHours: Number(t.maxHours) || 18,
        baseHours: 0,
        appliedDelta: 0
      };
    });

    base.forEach(function (s) {
      if (map[s.teacherId]) {
        map[s.teacherId].baseHours += 1;
      }
    });

    (state.changes || []).forEach(function (c) {
      if (c.status !== 'applied') return;
      (c.items || []).forEach(function (it) {
        if (map[it.teacherId]) map[it.teacherId].appliedDelta += 1;
      });
      (c.orig || []).forEach(function (o) {
        if (map[o.teacherId]) map[o.teacherId].appliedDelta -= 1;
      });
    });

    return Object.keys(map).map(function (k) { return map[k]; });
  }

  /**
   * 규칙 기반 정기고사 감독관 자동 배정
   * rules:
   *  - excludeSameSubject (boolean, 기본 true): 시험 과목 담당 교사 배제
   *  - excludeHomeroom (boolean, 기본 true): 자기 담임 반 배제
   *  - avoidConsecutivePeriods (boolean, 기본 true): 같은 날 연속 교시 감독 회피
   *  - proctorsPerRoom (1 | 2, 기본 1): 고사실당 감독 수 (정감독 / 정+부감독)
   *  - excludedTeacherIds (string[]): 감독 제외 교사 목록
   */
  function assignExamProctors(exams, teachers, classes, rules) {
    rules = Object.assign({
      excludeSameSubject: true,
      excludeHomeroom: true,
      avoidConsecutivePeriods: true,
      proctorsPerRoom: 1,
      excludedTeacherIds: []
    }, rules || {});

    var excludedSet = {};
    (rules.excludedTeacherIds || []).forEach(function (id) { excludedSet[id] = true; });

    var activeTeachers = (teachers || []).filter(function (t) {
      return t.isActive !== false && !excludedSet[t.id];
    });
    var proctorCounts = {};
    (teachers || []).forEach(function (t) { proctorCounts[t.id] = 0; });

    var busyAtSlot = {}; // `${date}__${period}__${teacherId}` -> true
    var assignments = [];

    var sortedExams = (exams || []).slice().sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return Number(a.period) - Number(b.period);
    });

    function teachesSubject(teacher, subject, assignmentsList) {
      if (teacher.subject === subject) return true;
      if (Array.isArray(teacher.subjects) && teacher.subjects.indexOf(subject) !== -1) return true;
      if (teacher.subject && String(teacher.subject).split(/[/,]/).map(function (s) { return s.trim(); }).indexOf(subject) !== -1) return true;
      if (!Array.isArray(assignmentsList)) return false;
      return assignmentsList.some(function (a) {
        return a.teacherId === teacher.id && a.subject === subject;
      });
    }

    // 학급별 시수 부족(SHORT) 교사 맵 구성 (자습 시간 우선 배정용)
    var shortageByClass = {};
    if (rules.semesterAudit && Array.isArray(rules.semesterAudit.rows)) {
      rules.semesterAudit.rows.forEach(function (r) {
        if (r.status === 'SHORT') {
          if (!shortageByClass[r.classId]) shortageByClass[r.classId] = [];
          shortageByClass[r.classId].push(r);
        }
      });
    }

    function pickProctor(exam, cls, dow) {
      var pNum = Number(exam.period);
      var isSelfStudy = String(exam.subject || '').trim() === '자습';
      var classShorts = shortageByClass[cls.id] || [];
      var shortTeacherMap = {};
      classShorts.forEach(function (sr) {
        if (!shortTeacherMap[sr.teacherId] || Math.abs(sr.delta) > Math.abs(shortTeacherMap[sr.teacherId].delta)) {
          shortTeacherMap[sr.teacherId] = sr;
        }
      });

      var candidates = activeTeachers.filter(function (t) {
        if (isTeacherUnavailable(t, dow, pNum)) return false;
        if (busyAtSlot[exam.date + '__' + pNum + '__' + t.id]) return false;
        if (!isSelfStudy) {
          if (rules.excludeSameSubject && teachesSubject(t, exam.subject, rules.assignments)) return false;
          if (rules.excludeHomeroom && t.homeroomClassId && t.homeroomClassId === cls.id) return false;
        }
        return true;
      });

      candidates.sort(function (a, b) {
        if (isSelfStudy) {
          var aShort = shortTeacherMap[a.id] ? Math.abs(shortTeacherMap[a.id].delta) : 0;
          var bShort = shortTeacherMap[b.id] ? Math.abs(shortTeacherMap[b.id].delta) : 0;
          if (aShort !== bShort) return bShort - aShort; // 시수 부족이 큰 교사 최우선
        }
        var aConsec = (rules.avoidConsecutivePeriods && busyAtSlot[exam.date + '__' + (pNum - 1) + '__' + a.id]) ? 1 : 0;
        var bConsec = (rules.avoidConsecutivePeriods && busyAtSlot[exam.date + '__' + (pNum - 1) + '__' + b.id]) ? 1 : 0;
        if (aConsec !== bConsec) return aConsec - bConsec;
        return (proctorCounts[a.id] || 0) - (proctorCounts[b.id] || 0);
      });

      var chosen = candidates[0] || null;
      if (chosen) {
        busyAtSlot[exam.date + '__' + pNum + '__' + chosen.id] = true;
        proctorCounts[chosen.id] = (proctorCounts[chosen.id] || 0) + 1;
      }
      return {
        teacher: chosen,
        shortageInfo: (isSelfStudy && chosen && shortTeacherMap[chosen.id]) ? shortTeacherMap[chosen.id] : null
      };
    }

    sortedExams.forEach(function (exam) {
      var dow = Shared.getDayOfWeekKorean(exam.date);
      var targetClasses = exam.classId
        ? classes.filter(function (c) { return c.id === exam.classId; })
        : classes.filter(function (c) { return String(c.grade) === String(exam.grade); });

      if (targetClasses.length === 0) targetClasses = [{ id: exam.grade + '학년' }];

      targetClasses.forEach(function (cls) {
        var mainRes = pickProctor(exam, cls, dow);
        var mainP = mainRes.teacher;
        var subRes = Number(rules.proctorsPerRoom) === 2 ? pickProctor(exam, cls, dow) : null;
        var subP = subRes ? subRes.teacher : null;

        assignments.push({
          examId: exam.id,
          title: exam.title,
          date: exam.date,
          dayOfWeek: dow,
          period: exam.period,
          grade: exam.grade,
          classId: cls.id,
          subject: exam.subject,
          proctorId: mainP ? mainP.id : null,
          proctorName: mainP ? mainP.name : '미배정',
          subProctorId: subP ? subP.id : null,
          subProctorName: subP ? subP.name : null,
          isShortageMakeup: Boolean(mainRes.shortageInfo),
          makeupSubject: mainRes.shortageInfo ? mainRes.shortageInfo.subject : null
        });
      });
    });

    return {
      assignments: assignments,
      proctorCounts: proctorCounts,
      rulesApplied: rules
    };
  }

  /**
   * 당일 교체 여부 판별
   * - 같은 날짜 내 수업 교체(swap)는 결보강 문서 불필요
   * - 다른 날로 교체하거나 보강/자습/당김은 결보강 문서 필수
   */
  function isSameDaySwap(change) {
    if (!change || change.type !== 'swap') return false;
    var dates = {};
    (change.items || []).forEach(function (it) { if (it.date) dates[it.date] = true; });
    (change.orig || []).forEach(function (o) { if (o.date) dates[o.date] = true; });
    return Object.keys(dates).length === 1;
  }

  /**
   * 시간표 기반 교체 가능 슬롯 전체 탐색
   * 기준 수업(sourceDate, sourcePeriod, classId)과 맞교환 가능한 주간(또는 당일) 슬롯 목록 계산
   */
  function findSwappableSlots(state, sourceDate, sourcePeriod, classId, weekDates) {
    var result = {};
    var periodsPerDay = (state.settings && state.settings.periodsPerDay) || 7;
    var teacherMap = {};
    (state.teachers || []).forEach(function (t) { teacherMap[t.id] = t; });

    var dayCellsByDate = {};
    weekDates.forEach(function (w) {
      dayCellsByDate[w.dateStr] = Shared.computeDayCells(state, w.dateStr);
    });
    if (!dayCellsByDate[sourceDate]) {
      dayCellsByDate[sourceDate] = Shared.computeDayCells(state, sourceDate);
    }

    var sourceCell = dayCellsByDate[sourceDate][classId + '__' + sourcePeriod];
    if (!sourceCell || sourceCell.locked) {
      return result;
    }
    var sourceDow = Shared.getDayOfWeekKorean(sourceDate);

    weekDates.forEach(function (w) {
      var targetDate = w.dateStr;
      var targetDow = w.dayOfWeek || Shared.getDayOfWeekKorean(targetDate);
      for (var p = 1; p <= periodsPerDay; p++) {
        var key = targetDate + '__' + p;
        if (targetDate === sourceDate && Number(p) === Number(sourcePeriod)) {
          result[key] = { swappable: false, isSelf: true, reason: '기준 수업' };
          continue;
        }
        var targetCell = dayCellsByDate[targetDate][classId + '__' + p];
        if (!targetCell) {
          result[key] = { swappable: false, reason: '수업 없음' };
          continue;
        }
        if (targetCell.locked) {
          result[key] = { swappable: false, reason: '고정 블록(교체 불가)' };
          continue;
        }
        if (targetCell.teacherId === sourceCell.teacherId) {
          result[key] = { swappable: false, reason: '동일 교사 수업' };
          continue;
        }
        if (isTeacherUnavailable(teacherMap[sourceCell.teacherId], targetDow, p)) {
          result[key] = { swappable: false, reason: (sourceCell.teacherName || sourceCell.teacherId) + ' 출강 불가일' };
          continue;
        }
        if (isTeacherUnavailable(teacherMap[targetCell.teacherId], sourceDow, sourcePeriod)) {
          result[key] = { swappable: false, reason: (targetCell.teacherName || targetCell.teacherId) + ' 출강 불가일' };
          continue;
        }
        if (isTeacherPinned(teacherMap[targetCell.teacherId], targetDow, p)) {
          result[key] = { swappable: false, reason: pinnedBlockReason(teacherMap[targetCell.teacherId], targetDow, p) };
          continue;
        }
        // 다른 날 교체 시 같은 반·같은 날에 동일 교사(과목 무관)가 이미 수업 중이면 배제
        if (targetDate !== sourceDate) {
          var sameDayDupReason = null;
          for (var chkP = 1; chkP <= periodsPerDay; chkP++) {
            if (chkP !== p) {
              var cTarget = dayCellsByDate[targetDate][classId + '__' + chkP];
              if (cTarget && !cTarget.locked && cTarget.teacherId === sourceCell.teacherId) {
                sameDayDupReason = (sourceCell.teacherName || sourceCell.teacherId) + ' 교사 해당일 기배정';
                break;
              }
            }
            if (chkP !== Number(sourcePeriod)) {
              var cSource = dayCellsByDate[sourceDate][classId + '__' + chkP];
              if (cSource && !cSource.locked && cSource.teacherId === targetCell.teacherId) {
                sameDayDupReason = (targetCell.teacherName || targetCell.teacherId) + ' 교사 기준일 기배정';
                break;
              }
            }
          }
          if (sameDayDupReason) {
            result[key] = { swappable: false, reason: sameDayDupReason };
            continue;
          }
        }

        var candidate = {
          type: 'swap',
          reasonType: 'swap',
          requesterId: sourceCell.teacherId,
          partnerId: targetCell.teacherId,
          items: [
            {
              date: sourceDate,
              period: Number(sourcePeriod),
              classId: classId,
              assignId: targetCell.assignId,
              teacherId: targetCell.teacherId,
              subject: targetCell.subject
            },
            {
              date: targetDate,
              period: Number(p),
              classId: classId,
              assignId: sourceCell.assignId,
              teacherId: sourceCell.teacherId,
              subject: sourceCell.subject
            }
          ]
        };

        var valRes = Shared.validateChange(state, candidate);
        if (!valRes.ok) {
          result[key] = { swappable: false, reason: valRes.errors[0] || '시간표 충돌' };
        } else {
          var sameDay = targetDate === sourceDate;
          result[key] = {
            swappable: true,
            isSameDay: sameDay,
            reason: sameDay ? '당일 교체 가능' : '다른 날 교체 가능(문서 필요)',
            targetCell: targetCell
          };
        }
      }
    });

    return result;
  }

  function addDaysYMD(dateStr, days) {
    var parts = String(dateStr || '').split('-').map(Number);
    var dt = new Date(Date.UTC(parts[0], (parts[1] || 1) - 1, (parts[2] || 1) + Number(days || 0)));
    return dt.toISOString().slice(0, 10);
  }

  function build4WeekDateList(state, todayStr) {
    var holidays = (state.settings && state.settings.holidays) || [];
    var holidaySet = {};
    holidays.forEach(function (h) { holidaySet[String(h)] = true; });
    var examDateSet = {};
    (state.exams || []).forEach(function (ex) {
      if (ex && ex.date) examDateSet[String(ex.date)] = true;
    });

    var dates = [];
    for (var offset = 0; offset <= 27; offset++) {
      var dStr = addDaysYMD(todayStr, offset);
      var dow = Shared.getDayOfWeekKorean(dStr);
      if (dow === '토' || dow === '일') continue;
      if (holidaySet[dStr] || examDateSet[dStr] || (Shared.isPublicHoliday && Shared.isPublicHoliday(dStr, state.settings))) continue;
      var weekOffset = Math.floor(offset / 7);
      dates.push({
        dateStr: dStr,
        dayOfWeek: dow,
        offsetDays: offset,
        weekOffset: weekOffset,
        weekLabel: weekOffset === 0 ? '이번 주' : (weekOffset === 1 ? '다음 주' : weekOffset + '주 뒤')
      });
    }
    return dates;
  }

  function isSlotFixedByPolicy(state, dateStr, period, classId) {
    var dow = Shared.getDayOfWeekKorean(dateStr);
    var sem = Number((state.settings && state.settings.activeSemester) || 1);
    var gradeNum = Number(String(classId || '').split('-')[0]) || 0;
    return (state.fixedSlots || []).some(function (fs) {
      var dayOk = fs.dayOfWeek === dow && Number(fs.period) === Number(period);
      var gradeOk = fs.grade === 'all' || Number(fs.grade) === gradeNum;
      var semOk = fs.semester === 'all' || Number(fs.semester) === sem;
      return dayOk && gradeOk && semOk;
    });
  }

  function build4WeekEffectiveGridCache(state, todayStr) {
    var dateList = build4WeekDateList(state, todayStr);
    var dayCellsByDate = {};
    dateList.forEach(function (d) {
      dayCellsByDate[d.dateStr] = Shared.computeDayCells(state, d.dateStr);
    });
    var pendingOccupied = {};
    (state.changes || []).forEach(function (ch) {
      if (ch.status === 'requested' || ch.status === 'accepted' || ch.status === 'approved' || ch.status === 'applied') {
        (ch.items || []).forEach(function (it) {
          pendingOccupied[it.date + '__' + it.classId + '__' + it.period] = ch.id;
        });
      }
    });
    return {
      todayStr: todayStr,
      maxDateStr: addDaysYMD(todayStr, 27),
      dateList: dateList,
      dayCellsByDate: dayCellsByDate,
      pendingOccupied: pendingOccupied
    };
  }

  function computeSwapWarnings(state, dayCellsByDate, sourceDate, sourcePeriod, targetDate, targetPeriod, classId, sourceCell, targetCell) {
    var warnings = [];
    var dayPeriods = (state.settings && state.settings.dayPeriods) || DEFAULT_DAY_PERIODS;
    var dailyMax = Number((state.settings && state.settings.dailyMaxTeacherHours) || 5);
    var tMaxP = Number(dayPeriods[Shared.getDayOfWeekKorean(targetDate)]) || 7;
    var sMaxP = Number(dayPeriods[Shared.getDayOfWeekKorean(sourceDate)]) || 7;

    if (targetDate !== sourceDate) {
      var targetDayCells = dayCellsByDate[targetDate] || {};
      var sourceDayCells = dayCellsByDate[sourceDate] || {};
      var sameSubjTarget = false;
      for (var p = 1; p <= tMaxP; p++) {
        if (p === Number(targetPeriod)) continue;
        var c = targetDayCells[classId + '__' + p];
        if (c && c.subject === sourceCell.subject) { sameSubjTarget = true; break; }
      }
      if (sameSubjTarget) warnings.push('그날 같은 과목 2시간 (' + sourceCell.subject + ')');

      var sameSubjSource = false;
      for (var p2 = 1; p2 <= sMaxP; p2++) {
        if (p2 === Number(sourcePeriod)) continue;
        var c2 = sourceDayCells[classId + '__' + p2];
        if (c2 && c2.subject === targetCell.subject) { sameSubjSource = true; break; }
      }
      if (sameSubjSource) warnings.push('기준일 같은 과목 2시간 (' + targetCell.subject + ')');
    }

    function checkTeacherDayLoad(tid, tName, dateStr, addP, removeP) {
      if (!tid || tid === 'NONE') return;
      var cells = dayCellsByDate[dateStr] || {};
      var periods = [];
      Object.keys(cells).forEach(function (k) {
        var cell = cells[k];
        if (!cell) return;
        if (cell.teacherId === tid) {
          if (removeP && Number(cell.period) === Number(removeP) && cell.classId === classId) return;
          periods.push(Number(cell.period));
        }
      });
      if (addP) periods.push(Number(addP));
      periods.sort(function (a, b) { return a - b; });
      if (periods.length > dailyMax) {
        warnings.push((tName || tid) + ' 하루 최대 시수(' + dailyMax + 'h) 초과');
      }
      var streak = 1;
      for (var i = 1; i < periods.length; i++) {
        if (periods[i] === periods[i - 1] + 1) {
          streak++;
          if (streak >= 3) {
            warnings.push((tName || tid) + ' 3연강 발생');
            break;
          }
        } else if (periods[i] !== periods[i - 1]) {
          streak = 1;
        }
      }
    }

    checkTeacherDayLoad(sourceCell.teacherId, sourceCell.teacherName, targetDate, targetPeriod, targetDate === sourceDate ? sourcePeriod : null);
    checkTeacherDayLoad(targetCell.teacherId, targetCell.teacherName, sourceDate, sourcePeriod, targetDate === sourceDate ? targetPeriod : null);
    return warnings;
  }

  /**
   * 4주(오늘 ~ 오늘+27일) 범위 전체 교체 가능 후보 탐색
   */
  function findSwappableSlots4Weeks(state, sourceDate, sourcePeriod, classId, todayStr, cacheArg, options) {
    var opts = options || {};
    var maxDateStr = addDaysYMD(todayStr, 27);
    if (!sourceDate || sourceDate < todayStr || sourceDate > maxDateStr) {
      return { ok: false, error: '오늘부터 4주 이내(' + todayStr + ' ~ ' + maxDateStr + ') 수업만 교체 요청할 수 있습니다.', candidates: [] };
    }
    var cache = cacheArg || build4WeekEffectiveGridCache(state, todayStr);
    if (!cache.dayCellsByDate[sourceDate]) {
      return { ok: false, error: '휴일 또는 시험일 수업은 교체할 수 없습니다.', candidates: [] };
    }
    var sourceCell = cache.dayCellsByDate[sourceDate][classId + '__' + sourcePeriod];
    if (!sourceCell || sourceCell.locked || isSlotFixedByPolicy(state, sourceDate, sourcePeriod, classId)) {
      return { ok: false, error: '고정 블록(창체) 또는 빈 교시는 교체할 수 없습니다.', candidates: [] };
    }

    var dayPeriods = (state.settings && state.settings.dayPeriods) || DEFAULT_DAY_PERIODS;
    var teacherMap = {};
    (state.teachers || []).forEach(function (t) { teacherMap[t.id] = t; });
    var sourceDow = Shared.getDayOfWeekKorean(sourceDate);
    var candidates = [];

    cache.dateList.forEach(function (dInfo) {
      var targetDate = dInfo.dateStr;
      var targetDow = dInfo.dayOfWeek;
      var maxP = Number(dayPeriods[targetDow]) || 7;
      for (var p = 1; p <= maxP; p++) {
        if (targetDate === sourceDate && Number(p) === Number(sourcePeriod)) continue;
        if (opts.nowIso && Shared.computeExpiresAt && opts.nowIso > Shared.computeExpiresAt(targetDate, p, state && state.settings)) continue;
        if (isSlotFixedByPolicy(state, targetDate, p, classId)) continue;
        if (cache.pendingOccupied[targetDate + '__' + classId + '__' + p]) continue;

        var targetCell = cache.dayCellsByDate[targetDate][classId + '__' + p];
        if (!targetCell || targetCell.locked) continue;
        if (targetCell.teacherId === sourceCell.teacherId) continue;
        if (isTeacherUnavailable(teacherMap[sourceCell.teacherId], targetDow, p)) continue;
        if (isTeacherUnavailable(teacherMap[targetCell.teacherId], sourceDow, sourcePeriod)) continue;
        if (isTeacherPinned(teacherMap[targetCell.teacherId], targetDow, p)) continue;

        var candidate = {
          type: 'swap',
          reasonType: 'swap',
          requesterId: sourceCell.teacherId,
          partnerId: targetCell.teacherId,
          items: [
            {
              date: sourceDate,
              period: Number(sourcePeriod),
              classId: classId,
              assignId: targetCell.assignId,
              teacherId: targetCell.teacherId,
              subject: targetCell.subject
            },
            {
              date: targetDate,
              period: Number(p),
              classId: classId,
              assignId: sourceCell.assignId,
              teacherId: sourceCell.teacherId,
              subject: sourceCell.subject
            }
          ]
        };
        var valRes = Shared.validateChange(state, candidate);
        if (!valRes.ok) continue;

        var warnings = computeSwapWarnings(
          state, cache.dayCellsByDate,
          sourceDate, sourcePeriod, targetDate, p, classId,
          sourceCell, targetCell
        );
        candidates.push({
          date: targetDate,
          dayOfWeek: targetDow,
          period: p,
          weekOffset: dInfo.weekOffset,
          weekLabel: dInfo.weekLabel,
          isSameDay: targetDate === sourceDate,
          subject: targetCell.subject,
          teacherId: targetCell.teacherId,
          teacherName: targetCell.teacherName || targetCell.teacherId,
          assignId: targetCell.assignId,
          warnings: warnings,
          warningCount: warnings.length
        });
      }
    });

    return { ok: true, candidates: candidates, cache: cache };
  }

  /**
   * 4주 범위 내 특정 교시 대강 가능 교사 목록 계산
   */
  function findSubstituteTeachers4Weeks(state, sourceDate, sourcePeriod, classId, todayStr, cacheArg) {
    var maxDateStr = addDaysYMD(todayStr, 27);
    if (!sourceDate || sourceDate < todayStr || sourceDate > maxDateStr) return [];
    var cache = cacheArg || build4WeekEffectiveGridCache(state, todayStr);
    var dayCells = cache.dayCellsByDate[sourceDate];
    if (!dayCells) return [];
    var dow = Shared.getDayOfWeekKorean(sourceDate);
    var busyTeachers = {};
    Object.keys(dayCells).forEach(function (k) {
      var c = dayCells[k];
      if (c && Number(c.period) === Number(sourcePeriod) && c.teacherId && c.teacherId !== 'NONE') {
        busyTeachers[c.teacherId] = true;
      }
    });
    return (state.teachers || []).filter(function (t) {
      if (t.isActive === false) return false;
      if (busyTeachers[t.id]) return false;
      if (isTeacherUnavailable(t, dow, sourcePeriod)) return false;
      return true;
    }).map(function (t) {
      return { teacherId: t.id, teacherName: t.name, subject: t.subject };
    });
  }

  function parseYMD(str) {
    var p = String(str).split('-').map(Number);
    return new Date(p[0], p[1] - 1, p[2]);
  }

  function getSchoolDaysBetween(startStr, endStr, holidays) {
    var holidaySet = {};
    var hList = Array.isArray(holidays)
      ? holidays
      : String(holidays || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    hList.forEach(function (h) { holidaySet[h] = true; });

    var cur = parseYMD(startStr);
    var end = parseYMD(endStr);
    var list = [];
    while (cur <= end) {
      var dowNum = cur.getDay();
      if (dowNum >= 1 && dowNum <= 5) {
        var ymd = Shared.formatDateYMD(cur);
        if (!holidaySet[ymd]) {
          list.push(ymd);
        }
      }
      cur.setDate(cur.getDate() + 1);
    }
    return list;
  }

  /**
   * 학기 전체(시작일~종료일) 교과별·학급별 누적 시수 및 기준일 검토
   * - 기초 시간표 + 누적된 applied 변경(교체·보강·자습·당김) 모두 반영
   */
  function auditSemesterHours(state, asOfDateStr) {
    var settings = state.settings || {};
    var startStr = settings.semesterStart || '2026-08-24';
    var endStr = settings.semesterEnd || '2026-12-30';
    var asOf = asOfDateStr || Shared.formatDateYMD(new Date());
    var schoolDaysTarget = Number(settings.schoolDaysTarget) || 95;
    var weeksFactor = schoolDaysTarget / 5;

    var schoolDays = getSchoolDaysBetween(startStr, endStr, settings.holidays);
    var elapsedSchoolDays = 0;

    var teacherMap = {};
    (state.teachers || []).forEach(function (t) { teacherMap[t.id] = t; });

    var rowMap = {};
    var rows = (state.assignments || []).map(function (a) {
      var t = teacherMap[a.teacherId] || {};
      var target = Number(a.targetSemesterHours) || Math.round(Number(a.weeklyHours) * weeksFactor);
      var r = {
        assignId: a.id,
        grade: a.grade,
        classId: a.classId,
        subject: a.subject,
        teacherId: a.teacherId,
        teacherName: t.name || a.teacherId,
        weeklyHours: Number(a.weeklyHours) || 0,
        targetHours: target,
        completedHours: 0,
        remainingHours: 0,
        projectedHours: 0,
        delta: 0,
        status: 'OK'
      };
      rowMap[a.id] = r;
      return r;
    });

    schoolDays.forEach(function (dStr) {
      var isElapsed = dStr <= asOf;
      if (isElapsed) elapsedSchoolDays += 1;
      var dayCells = Shared.computeDayCells(state, dStr);
      Object.keys(dayCells).forEach(function (k) {
        var cell = dayCells[k];
        if (!cell || !cell.assignId) return;
        var row = rowMap[cell.assignId];
        if (!row) return;
        if (isElapsed) row.completedHours += 1;
        else row.remainingHours += 1;
      });
    });

    var shortCount = 0;
    rows.forEach(function (r) {
      r.projectedHours = r.completedHours + r.remainingHours;
      r.delta = r.projectedHours - r.targetHours;
      if (r.delta < 0) {
        r.status = 'SHORT';
        shortCount += 1;
      } else if (r.delta > 0) {
        r.status = 'SURPLUS';
      } else {
        r.status = 'OK';
      }
    });

    return {
      semesterStart: startStr,
      semesterEnd: endStr,
      asOfDate: asOf,
      schoolDaysTarget: schoolDaysTarget,
      totalSchoolDays: schoolDays.length,
      elapsedSchoolDays: elapsedSchoolDays,
      shortCount: shortCount,
      rows: rows
    };
  }

  /**
   * 시수 미달(SHORT) 과목에 대한 잔여 학기 보충·교체 해결 방안 제안
   */
  function suggestHoursRemedies(state, auditResult, asOfDateStr) {
    var settings = state.settings || {};
    var asOf = asOfDateStr || (auditResult && auditResult.asOfDate) || Shared.formatDateYMD(new Date());
    var endStr = (auditResult && auditResult.semesterEnd) || settings.semesterEnd || '2026-12-30';
    var periodsPerDay = Number(settings.periodsPerDay) || 7;

    var teacherMap = {};
    (state.teachers || []).forEach(function (t) { teacherMap[t.id] = t; });

    var rows = (auditResult && auditResult.rows) || [];
    var shortRows = rows.filter(function (r) { return r.status === 'SHORT'; });
    if (!shortRows.length) return [];

    // 학급별 여유 시수(SURPLUS) 과목 맵
    var surplusByClass = {};
    rows.forEach(function (r) {
      if (r.status === 'SURPLUS') {
        if (!surplusByClass[r.classId]) surplusByClass[r.classId] = {};
        surplusByClass[r.classId][r.assignId] = r;
      }
    });

    // asOf 다음 날 ~ endStr 사이의 잔여 수업일
    var nextDay = parseYMD(asOf);
    nextDay.setDate(nextDay.getDate() + 1);
    var futureDays = getSchoolDaysBetween(Shared.formatDateYMD(nextDay), endStr, settings.holidays);

    // 날짜별 셀 캐시
    var dayCellsCache = {};
    futureDays.forEach(function (dStr) {
      dayCellsCache[dStr] = Shared.computeDayCells(state, dStr);
    });

    function isTeacherBusy(dayCells, period, teacherId) {
      var keys = Object.keys(dayCells);
      for (var i = 0; i < keys.length; i++) {
        var c = dayCells[keys[i]];
        if (c && Number(c.period) === Number(period) && c.teacherId === teacherId) return true;
      }
      return false;
    }

    return shortRows.map(function (shortRow) {
      var needed = Math.abs(shortRow.delta);
      var teacherObj = teacherMap[shortRow.teacherId];
      var classSurplus = surplusByClass[shortRow.classId] || {};
      var suggestions = [];
      var maxSuggestions = Math.max(needed * 2, 5);

      for (var dIdx = 0; dIdx < futureDays.length && suggestions.length < maxSuggestions; dIdx++) {
        var dStr = futureDays[dIdx];
        var dow = Shared.getDayOfWeekKorean(dStr);
        if (isTeacherUnavailable(teacherObj, dow, 1)) continue;

        var dayMaxP = (settings.dayPeriods && Number(settings.dayPeriods[dow])) || periodsPerDay;
        var dayCells = dayCellsCache[dStr];
        for (var p = 1; p <= dayMaxP && suggestions.length < maxSuggestions; p++) {
          if (isTeacherBusy(dayCells, p, shortRow.teacherId)) continue;
          var cell = dayCells[shortRow.classId + '__' + p];

          if (cell && cell.assignId === 'STUDY') {
            suggestions.push({
              kind: 'fill_study',
              kindLabel: '자습 시간 보강',
              date: dStr,
              dayOfWeek: dow,
              period: p,
              classId: shortRow.classId,
              assignId: shortRow.assignId,
              subject: shortRow.subject,
              teacherId: shortRow.teacherId,
              teacherName: shortRow.teacherName,
              currentSubject: '자습',
              currentTeacherName: cell.teacherName || '-',
              description: dStr + '(' + dow + ') ' + p + '교시 자습 시간에 ' + shortRow.subject + '(' + shortRow.teacherName + ') 보강 편성'
            });
          } else if (cell && classSurplus[cell.assignId] && !cell.locked) {
            suggestions.push({
              kind: 'replace_surplus',
              kindLabel: '여유 과목 대체 보강',
              date: dStr,
              dayOfWeek: dow,
              period: p,
              classId: shortRow.classId,
              assignId: shortRow.assignId,
              subject: shortRow.subject,
              teacherId: shortRow.teacherId,
              teacherName: shortRow.teacherName,
              currentSubject: cell.subject,
              currentTeacherName: cell.teacherName,
              description: dStr + '(' + dow + ') ' + p + '교시 여유 과목[' + cell.subject + ' +' + classSurplus[cell.assignId].delta + 'h]을 ' + shortRow.subject + ' 보강으로 대체'
            });
          } else if (!cell) {
            suggestions.push({
              kind: 'fill_free',
              kindLabel: '공강 교시 보강 편성',
              date: dStr,
              dayOfWeek: dow,
              period: p,
              classId: shortRow.classId,
              assignId: shortRow.assignId,
              subject: shortRow.subject,
              teacherId: shortRow.teacherId,
              teacherName: shortRow.teacherName,
              currentSubject: '공강',
              currentTeacherName: '-',
              description: dStr + '(' + dow + ') ' + p + '교시 빈 교시에 ' + shortRow.subject + '(' + shortRow.teacherName + ') 보강 추가 편성'
            });
          }
        }
      }

      return {
        assignId: shortRow.assignId,
        classId: shortRow.classId,
        subject: shortRow.subject,
        teacherId: shortRow.teacherId,
        teacherName: shortRow.teacherName,
        targetHours: shortRow.targetHours,
        projectedHours: shortRow.projectedHours,
        neededHours: needed,
        suggestions: suggestions
      };
    });
  }

  /**
   * 교사별 교과 기준시수(담당 학년별 반수 × 반당 주당시수) + 창체/스포츠 추가시수 및 1학기 총 시수 계산
   */
  function computeTeacherPlannedLoad(teacher, assignments, schoolDaysTarget) {
    var daysTarget = Number(schoolDaysTarget) || 95;
    var weeksFactor = daysTarget / 5;
    var subjectHours = 0;

    var assignHours = 0;
    (assignments || []).forEach(function (a) {
      if (a.teacherId === teacher.id) {
        assignHours += Number(a.weeklyHours) || 0;
      }
    });
    if (assignHours > 0) {
      subjectHours = assignHours;
    } else if (teacher.gradePlan && typeof teacher.gradePlan === 'object') {
      Object.keys(teacher.gradePlan).forEach(function (g) {
        var plan = teacher.gradePlan[g];
        if (plan) {
          var cnt = Array.isArray(plan.classIds) ? plan.classIds.length : (Number(plan.classCount) || 0);
          subjectHours += cnt * (Number(plan.hoursPerClass) || 0);
        }
      });
    }

    // F3: 창체·스포츠 추가시수는 주 33칸 밖으로 별도 가산하지 않음 (항상 0)
    var weeklyTotal = subjectHours;

    return {
      subjectHours: subjectHours,
      extraCreativeHours: 0,
      extraSportsHours: 0,
      extraHours: 0,
      weeklyTotal: weeklyTotal,
      semesterSubjectHours: Math.round(subjectHours * weeksFactor),
      semesterExtraHours: 0,
      semesterTotalHours: Math.round(weeklyTotal * weeksFactor)
    };
  }

  /**
   * 학년별 학급 수로 학급 목록(1-1 ~ N-M) 자동 생성
   */
  function buildClassesFromGradeCounts(gradeCounts) {
    var result = [];
    [1, 2, 3].forEach(function (grade) {
      var cnt = Math.max(0, Math.min(20, Number((gradeCounts && gradeCounts[grade]) || 0)));
      for (var c = 1; c <= cnt; c++) {
        result.push({
          id: grade + '-' + c,
          grade: grade,
          classNum: c,
          roomName: grade + '학년 ' + c + '반'
        });
      }
    });
    return result;
  }

  /**
   * 반 번호/범위 문자열 파싱 ("1~5", "1,2,3", "6~10", "1-1,1-2", "전체") -> classId 배열
   */
  function parseClassSelection(rawStr, grade, gradeClasses) {
    var text = String(rawStr == null ? '' : rawStr).trim();
    if (!text) return [];
    var validMap = {};
    (gradeClasses || []).forEach(function (c) { validMap[c.id] = true; });

    if (/^(전체|all|\*)$/i.test(text)) {
      return (gradeClasses || []).map(function (c) { return c.id; });
    }

    var selected = [];
    text.split(',').map(function (s) { return s.trim(); }).filter(Boolean).forEach(function (part) {
      // 1) "1-5"가 해당 학년의 유효한 학급 ID이면 단일 학급으로 우선 해석
      if (validMap[part]) {
        if (selected.indexOf(part) === -1) selected.push(part);
        return;
      }
      // 2) 범위: "1~5" 또는 "6~10" (하이픈은 유효한 학급 ID가 아닐 때만 범위로 해석)
      var rangeMatch = /^(\d+)\s*[-~]\s*(\d+)$/.exec(part);
      if (rangeMatch) {
        var start = Number(rangeMatch[1]);
        var end = Number(rangeMatch[2]);
        for (var n = Math.min(start, end); n <= Math.max(start, end); n++) {
          var cid = grade + '-' + n;
          if (validMap[cid] && selected.indexOf(cid) === -1) selected.push(cid);
        }
        return;
      }
      // 3) 단순 반 번호 "3" -> "1-3"
      var candidateId = grade + '-' + part;
      if (validMap[candidateId] && selected.indexOf(candidateId) === -1) {
        selected.push(candidateId);
      }
    });
    return selected;
  }

  /**
   * 동일 학급 + 동일 과목에 여러 교사가 중복 배정되었는지 검사
   */
  function detectAssignmentOverlaps(assignments, teachers) {
    var teacherMap = {};
    (teachers || []).forEach(function (t) { teacherMap[t.id] = t.name; });

    var map = {};
    (assignments || []).forEach(function (a) {
      var key = a.classId + '__' + a.subject;
      if (!map[key]) map[key] = [];
      map[key].push(teacherMap[a.teacherId] || a.teacherId);
    });

    var overlaps = [];
    Object.keys(map).forEach(function (k) {
      if (map[k].length > 1) {
        var parts = k.split('__');
        overlaps.push({
          classId: parts[0],
          subject: parts[1],
          teachers: map[k],
          detail: parts[0] + '반 ' + parts[1] + ' 과목에 교사 중복 배정 (' + map[k].join(', ') + ')'
        });
      }
    });
    return overlaps;
  }

  /**
   * F2: 편제 + 학년별 학급 수 기반 교과/과목별 주당 총 시수(수요), 필요 교사 수, 특별실 수용 초과 경고 계산
   * @param {Array} curriculum
   * @param {Object} classCounts { 1: number, 2: number, 3: number }
   * @param {Object} [options] { semester: 1|2, grade: 'all'|1|2|3, defaultTeacherMaxHours: 18, weeklySlotsPerClass: 33, specialRooms: {...} }
   */
  function calculateCurriculumDemand(curriculum, classCounts, options) {
    var opts = options || {};
    var semester = Number(opts.semester) || 1;
    var gradeFilter = (opts.grade && opts.grade !== 'all') ? Number(opts.grade) : 'all';
    var maxHoursPerTeacher = Math.max(1, Number(opts.defaultTeacherMaxHours) || 18);
    var weeklySlotsPerClass = Math.max(1, Number(opts.weeklySlotsPerClass) || 33);
    var specialRooms = Object.assign({
      '체육': 3,
      '음악': 1,
      '미술': 1,
      '과학': 2,
      '컴퓨터': 1
    }, opts.specialRooms || {});

    var counts = {
      1: Math.max(0, Number(classCounts && classCounts[1]) || 0),
      2: Math.max(0, Number(classCounts && classCounts[2]) || 0),
      3: Math.max(0, Number(classCounts && classCounts[3]) || 0)
    };

    var bySubjectMap = {};
    var byDeptMap = {};
    var specialUsage = { '체육': 0, '음악': 0, '미술': 0, '과학': 0, '컴퓨터': 0 };
    var totalWeeklyHours = 0;

    function resolveSpecialRoomKey(subject, department) {
      var s = String(subject || '');
      var d = String(department || '');
      if (s.indexOf('체육') !== -1 || d === '체육') return '체육';
      if (s.indexOf('음악') !== -1 || d === '음악') return '음악';
      if (s.indexOf('미술') !== -1 || d === '미술') return '미술';
      if (s.indexOf('과학') !== -1 || d === '과학') return '과학';
      if (s === '정보' || s.indexOf('인공지능') !== -1 || s.indexOf('AI') !== -1 || d === '정보') return '컴퓨터';
      return null;
    }

    (curriculum || []).forEach(function (item) {
      var g = Number(item.grade);
      var sem = Number(item.semester);
      if (sem !== semester) return;
      if (gradeFilter !== 'all' && g !== gradeFilter) return;
      var clsCount = counts[g] || 0;
      if (clsCount <= 0) return;

      var wk = Number(item.weeklyHours);
      if (!isFinite(wk)) {
        wk = Math.round(((Number(item.semesterHours) || 0) / 17) * 100) / 100;
      }
      var demand = Math.round(wk * clsCount * 100) / 100;
      totalWeeklyHours = Math.round((totalWeeklyHours + demand) * 100) / 100;

      var subj = String(item.subject || '');
      var dept = String(item.department || subj);
      if (!bySubjectMap[subj]) {
        bySubjectMap[subj] = {
          subject: subj,
          department: dept,
          category: item.category || '교과',
          totalHours: 0,
          neededTeachers: 0,
          gradeBreakdown: {}
        };
      }
      bySubjectMap[subj].totalHours = Math.round((bySubjectMap[subj].totalHours + demand) * 100) / 100;
      bySubjectMap[subj].gradeBreakdown[g] = Math.round(((bySubjectMap[subj].gradeBreakdown[g] || 0) + demand) * 100) / 100;

      if (!byDeptMap[dept]) {
        byDeptMap[dept] = {
          department: dept,
          totalHours: 0,
          neededTeachers: 0
        };
      }
      byDeptMap[dept].totalHours = Math.round((byDeptMap[dept].totalHours + demand) * 100) / 100;

      var srKey = resolveSpecialRoomKey(subj, dept);
      if (srKey) {
        specialUsage[srKey] = Math.round((specialUsage[srKey] + demand) * 100) / 100;
      }
    });

    var bySubject = Object.keys(bySubjectMap).map(function (k) {
      var row = bySubjectMap[k];
      row.neededTeachers = Math.round((row.totalHours / maxHoursPerTeacher) * 100) / 100;
      return row;
    });
    var byDepartment = Object.keys(byDeptMap).map(function (k) {
      var row = byDeptMap[k];
      row.neededTeachers = Math.round((row.totalHours / maxHoursPerTeacher) * 100) / 100;
      return row;
    });

    var specialRoomWarnings = [];
    Object.keys(specialUsage).forEach(function (roomKey) {
      var roomCnt = Math.max(0, Number(specialRooms[roomKey]) || 0);
      var capacity = roomCnt * weeklySlotsPerClass;
      var used = specialUsage[roomKey];
      if (used > capacity) {
        specialRoomWarnings.push({
          roomKey: roomKey,
          demandHours: used,
          roomCount: roomCnt,
          capacityHours: capacity,
          detail: roomKey + ' 특별실 수요(' + used + '시간)가 주당 최대 수용량(' + roomCnt + '실 × ' + weeklySlotsPerClass + '칸 = ' + capacity + '시간)을 초과합니다.'
        });
      }
    });

    return {
      semester: semester,
      grade: gradeFilter,
      classCounts: counts,
      bySubject: bySubject,
      byDepartment: byDepartment,
      totalWeeklyHours: totalWeeklyHours,
      totalNeededTeachers: Math.round((totalWeeklyHours / maxHoursPerTeacher) * 100) / 100,
      specialUsage: specialUsage,
      specialRoomWarnings: specialRoomWarnings
    };
  }

  /**
   * SPEC 2-1: 편제(curriculum)에서 고정 칸(수 6·7 창체 = 34시간)을 제외한
   * 나머지 31칸 수업배정 생성 (1-1: 교과 25 + 자유학기 6, 기타 학기: 교과 30 + 스포츠클럽 1)
   */
  function buildCurriculumAssignmentsForGrade(curriculum, grade, semester, classes, teachers, options) {
    var opts = options || {};
    var g = Number(grade);
    var sem = Number(semester);
    var targetClasses = (classes || []).filter(function (c) { return Number(c.grade) === g && c.isActive !== false; });
    var rows = (curriculum || []).filter(function (c) { return Number(c.grade) === g && Number(c.semester) === sem; });

    var peTeachers = (teachers || []).filter(function (t) { return String(t.subject || '').indexOf('체육') !== -1; });
    var sportsTeacherId = opts.sportsTeacherId || (peTeachers[0] ? peTeachers[0].id : 'T_SPORTS');

    var teacherByDept = {};
    (teachers || []).forEach(function (t) {
      var dept = String(t.subject || '');
      if (!teacherByDept[dept]) teacherByDept[dept] = [];
      teacherByDept[dept].push(t);
    });

    var assignments = [];
    targetClasses.forEach(function (cls, clsIdx) {
      rows.forEach(function (row) {
        if (row.category === '창체') {
          if (g === 1 && sem === 1) return;
          var spMatch = /스포츠클럽\s*(\d+)/.exec(String(row.note || ''));
          var spHours = spMatch ? Math.round(Number(spMatch[1]) / 17) : 1;
          if (spHours > 0) {
            assignments.push({
              id: 'A_' + cls.id + '_SPORTS',
              grade: g,
              classId: cls.id,
              subject: '스포츠클럽',
              category: '창체',
              teacherId: sportsTeacherId,
              weeklyHours: spHours,
              preferDouble: false,
              excludedSlots: []
            });
          }
          return;
        }
        var wk = Math.round(Number(row.weeklyHours) || 0);
        if (wk <= 0) return;
        var deptPool = teacherByDept[row.department] || teacherByDept[row.subject] || [];
        var assignedTeacher = deptPool.length ? deptPool[clsIdx % deptPool.length].id : ('T_' + (row.department || row.subject));
        assignments.push({
          id: 'A_' + cls.id + '_' + row.subject,
          grade: g,
          classId: cls.id,
          subject: row.subject,
          category: row.category,
          teacherId: assignedTeacher,
          weeklyHours: wk,
          preferDouble: false,
          excludedSlots: []
        });
      });
    });

    return assignments;
  }

  /**
   * F3: 전체 학년(1·2·3학년) 편제 × 활성 학급으로 수업배정 목록 일괄 생성
   * - 창체 세부(자율·동아리·진로) 주당 행은 만들지 않고, 반마다 '창체(고정) 2시간(담임, 수 6·7)' + '스포츠클럽 1시간(체육, 1-1 제외)' 생성
   * - 주제선택(국어/사회/수학/과학/영어)은 반마다 5행 생성, 기본 교사는 같은 반 해당 교과 담당 교사
   * - 2학년 1학기 학교자율시간(AI)은 기간별 시간표로 운영하므로 기본 시간표(33칸) 배정에서는 제외
   */
  function makeAssignmentId(schoolYear, semester, classId, subject, curriculum) {
    var yr = String(schoolYear || '2027').trim();
    var sem = Number(semester) || 1;
    var cls = String(classId || '').trim();
    var subj = normSubj(subject, curriculum) || String(subject || '').trim();
    return yr + '-' + sem + '-' + cls + '-' + subj;
  }

  function findDuplicateAssignments(assignments, curriculum) {
    var list = assignments || [];
    var groupsByKey = {};
    var idCounts = {};
    list.forEach(function (a, idx) {
      if (!a) return;
      var sem = Number(a.semester || 1);
      var sKey = Shared.subjectMatchKey ? Shared.subjectMatchKey(a.subject || '') : normSubj(a.subject, curriculum);
      var key = sem + '||' + String(a.classId || '').trim() + '||' + sKey;
      if (!groupsByKey[key]) groupsByKey[key] = [];
      groupsByKey[key].push({ idx: idx, assign: a });
      if (a.id) idCounts[a.id] = (idCounts[a.id] || 0) + 1;
    });
    var groups = [];
    var duplicateCount = 0;
    Object.keys(groupsByKey).forEach(function (k) {
      var arr = groupsByKey[k];
      if (arr.length > 1) {
        duplicateCount += arr.length - 1;
        var sample = arr[arr.length - 1].assign;
        groups.push({
          key: k,
          classId: sample.classId,
          subject: sample.subject,
          count: arr.length,
          detail: sample.classId + ' ' + sample.subject + ' (' + arr.length + '건)'
        });
      }
    });
    return { duplicateCount: duplicateCount, groups: groups };
  }

  function deduplicateAssignments(assignments, schoolYear, curriculum, normalizeIds) {
    var list = assignments || [];
    var latestByKey = {};
    var keyOrder = [];
    list.forEach(function (a) {
      if (!a) return;
      var sem = Number(a.semester || 1);
      var sKey = Shared.subjectMatchKey ? Shared.subjectMatchKey(a.subject || '') : normSubj(a.subject, curriculum);
      var key = sem + '||' + String(a.classId || '').trim() + '||' + sKey;
      if (!latestByKey[key]) keyOrder.push(key);
      latestByKey[key] = Shared.clone(a);
    });
    var cleaned = [];
    var usedIds = {};
    keyOrder.forEach(function (key) {
      var item = latestByKey[key];
      if (normalizeIds) {
        item.id = makeAssignmentId(schoolYear, item.semester || 1, item.classId, item.subject, curriculum);
      }
      if (item.id && usedIds[item.id]) {
        item.id = makeAssignmentId(schoolYear, item.semester || 1, item.classId, item.subject, curriculum) + '_' + cleaned.length;
      }
      if (item.id) usedIds[item.id] = true;
      cleaned.push(item);
    });
    var removedCount = Math.max(0, list.length - cleaned.length);
    return { cleaned: cleaned, removedCount: removedCount };
  }

  function buildAssignmentsFromCurriculumForSchool(curriculum, semester, classes, teachers, options) {
    var opts = options || {};
    var sem = Number(semester) || 1;
    var schoolYear = String(opts.schoolYear || (opts.settings && opts.settings.schoolYear) || '2027').trim();
    var activeClasses = (classes || []).filter(function (c) { return c.isActive !== false; });
    var homeroomTeacherByClass = {};
    var peTeachers = [];
    var teacherBySubject = {};
    (teachers || []).forEach(function (t) {
      if (t && t.isActive === false) return;
      if (t.homeroomClassId) homeroomTeacherByClass[t.homeroomClassId] = t.id;
      var tSubjs = getTeacherSubjects(t, curriculum);
      if (tSubjs.some(function (s) { return s.indexOf('체육') !== -1; }) || t.isSportsTeacher) peTeachers.push(t);
      tSubjs.forEach(function (s) {
        if (!teacherBySubject[s]) teacherBySubject[s] = [];
        if (teacherBySubject[s].indexOf(t) === -1) teacherBySubject[s].push(t);
      });
    });
    var defaultSportsTeacherId = opts.sportsTeacherId || (peTeachers[0] ? peTeachers[0].id : '');

    var existingAssigns = opts.existingAssignments || [];
    var assignments = [];

    activeClasses.forEach(function (cls) {
      var g = Number(cls.grade);
      var rows = (curriculum || []).filter(function (c) {
        return Number(c.grade) === g && Number(c.semester) === sem;
      });

      var classDeptTeacher = {};
      var classSubjExisting = {};
      existingAssigns.forEach(function (ea) {
        if (ea.classId === cls.id) {
          var eaSubj = normSubj(ea.subject, curriculum);
          if (eaSubj) classSubjExisting[eaSubj] = ea;
          if (ea.teacherId) {
            var eaDept = normSubj(ea.department || ea.subject, curriculum);
            if (eaDept) classDeptTeacher[eaDept] = ea.teacherId;
          }
        }
      });

      var hasCreativeInCur = rows.some(function (r) { return r.category === '창체'; });

      var fixedDistMap = {};
      var f33List = (opts.fixed33DistByGrade && opts.fixed33DistByGrade[g + '-' + sem]) ||
        (opts.settings && opts.settings['fixed33_dist_' + g + '_' + sem]) || null;
      // 2단계에서 고른 창체·스클 칸 수에 맞는 교과 칸(33 - 창체 - 스클)을 채우는 배분안을 쓴다.
      // 고른 안이 없거나, 칸 수를 바꾼 뒤라 합이 맞지 않으면 교체 최소안으로 다시 계산한다.
      // (2026-12-10 Claude: 예전에는 창체 칸을 줄여도 교과가 늘지 않아 학급 합계가 32/33으로 어긋났음)
      if (hasCreativeInCur) {
        var gfMapD = (options && options.gradeFixedSlots) || (opts.settings && opts.settings.gradeFixedSlots) || {};
        var fs33 = getGradeFixedSlotCounts(gfMapD, g, sem);
        var need33 = 33 - fs33.creativeSlots - fs33.sportsSlots;
        // 2-1 학교자율은 주간 시간표 밖(기간별)이라 아래 1)에서 만들지 않으므로 합에서도 뺀다
        var skipAuto = !opts.includeSchoolAutonomy && isAutonomyOutside(opts.settings, g, sem);
        var autoSubj = {};
        rows.forEach(function (r) { if (r.category === '학교자율') autoSubj[normSubj(r.subject, curriculum)] = true; });
        var have33 = Array.isArray(f33List)
          ? f33List.reduce(function (acc, fd) {
            if (!fd || (skipAuto && autoSubj[normSubj(fd.subject, curriculum)])) return acc;
            return acc + (Number(fd.weeklyHours) || 0);
          }, 0)
          : -1;
        if (have33 !== need33) {
          var reDist = generateFixed33Distributions(curriculum, g, sem, {
            creativeSlots: fs33.creativeSlots,
            sportsSlots: fs33.sportsSlots,
            excludeSchoolAutonomy: skipAuto
          });
          f33List = reDist.candidates[0] ? reDist.candidates[0].distribution : f33List;
        }
      }
      if (Array.isArray(f33List)) {
        f33List.forEach(function (fd) {
          if (fd && fd.subject) fixedDistMap[normSubj(fd.subject, curriculum)] = Number(fd.weeklyHours);
        });
      }

      // 1) 일반 교과 + 학교자율(2-1 제외) 먼저 생성
      rows.forEach(function (row) {
        if (row.category === '창체' || row.category === '자유학기') return;
        if (row.category === '학교자율' && !opts.includeSchoolAutonomy && isAutonomyOutside(opts.settings, g, sem)) return;

        var subjName = normSubj(row.subject, curriculum);
        var semH = Number(row.semesterHours) || 0;
        var wk = (fixedDistMap[subjName] !== undefined)
          ? fixedDistMap[subjName]
          : Math.round(Number(row.weeklyHours) || (semH / 17));
        if (wk <= 0) return;

        var deptKey = normSubj(row.department || row.subject, curriculum);
        var prev = classSubjExisting[subjName];
        var matchedTid = (prev && prev.teacherId) || classDeptTeacher[deptKey] ||
          (teacherBySubject[deptKey] && teacherBySubject[deptKey].length === 1 ? teacherBySubject[deptKey][0].id : '');
        assignments.push({
          id: makeAssignmentId(schoolYear, sem, cls.id, subjName, curriculum),
          grade: g,
          semester: sem,
          classId: cls.id,
          category: row.category || '교과',
          subject: subjName,
          programName: (prev && prev.programName) || '',
          department: deptKey,
          curriculumId: row.id || '',
          teacherId: matchedTid,
          weeklyHours: wk,
          targetSemesterHours: semH,
          preferDouble: Boolean(prev && prev.preferDouble),
          excludedSlots: (prev && Array.isArray(prev.excludedSlots)) ? prev.excludedSlots.slice() : [],
          excludeReason: (prev && prev.excludeReason) || '',
          operationType: (prev && prev.operationType) || '일반',
          bundleId: (prev && prev.bundleId) || '',
          curriculumRef: g + '학년 ' + sem + '학기 ' + subjName + ' ' + semH + '시간'
        });
      });

      // 2) 자유학기(진로탐색 + 주제선택 5행) 생성: 주제선택 기본 교사 = 같은 반 해당 교과 담당 교사
      rows.forEach(function (row) {
        if (row.category !== '자유학기') return;
        var semH = Number(row.semesterHours) || 0;
        var wk = Math.round(Number(row.weeklyHours) || (semH / 17));
        if (wk <= 0) return;

        var isTopicChoice = String(row.subject || '').indexOf('주제선택') !== -1;
        // F5: 미분리 '주제선택 활동'(85시간/5시수)이 들어오면 국어·사회·수학·과학·영어 5행으로 강제 분리
        if (isTopicChoice && String(row.subject || '').indexOf('(') === -1 && semH === 85) {
          ['국어', '사회', '수학', '과학', '영어'].forEach(function (tDept) {
            var tcSubj = '주제선택(' + tDept + ')';
            var prevTc = classSubjExisting[tcSubj];
            var defaultTid5 = (prevTc && prevTc.teacherId) || classDeptTeacher[tDept] ||
              (teacherBySubject[tDept] && teacherBySubject[tDept][0] ? teacherBySubject[tDept][0].id : '');
            assignments.push({
              id: makeAssignmentId(schoolYear, sem, cls.id, tcSubj, curriculum),
              grade: g,
              semester: sem,
              classId: cls.id,
              category: '자유학기',
              subject: tcSubj,
              programName: (prevTc && prevTc.programName) || '',
              department: tDept,
              curriculumId: row.id || '',
              teacherId: defaultTid5,
              weeklyHours: 1,
              targetSemesterHours: 17,
              preferDouble: Boolean(prevTc && prevTc.preferDouble),
              excludedSlots: (prevTc && Array.isArray(prevTc.excludedSlots)) ? prevTc.excludedSlots.slice() : [],
              excludeReason: (prevTc && prevTc.excludeReason) || '',
              operationType: (prevTc && prevTc.operationType) || '일반',
              bundleId: (prevTc && prevTc.bundleId) || '',
              curriculumRef: g + '학년 자유학기 주제선택(' + tDept + ') 17시간'
            });
          });
          return;
        }

        var subjName2 = normSubj(row.subject, curriculum);
        if (fixedDistMap[subjName2] !== undefined) wk = fixedDistMap[subjName2]; // 2단계에서 직접 정한 주당 시간
        if (wk <= 0) return;
        var deptKey = normSubj(row.department || row.subject, curriculum);
        var prev2 = classSubjExisting[subjName2];
        var defaultTid = (prev2 && prev2.teacherId) || '';
        if (!defaultTid && isTopicChoice) {
          defaultTid = classDeptTeacher[deptKey] ||
            (teacherBySubject[deptKey] && teacherBySubject[deptKey][0] ? teacherBySubject[deptKey][0].id : '');
        } else if (!defaultTid && teacherBySubject[deptKey] && teacherBySubject[deptKey].length === 1) {
          defaultTid = teacherBySubject[deptKey][0].id;
        }
        assignments.push({
          id: makeAssignmentId(schoolYear, sem, cls.id, subjName2, curriculum),
          grade: g,
          semester: sem,
          classId: cls.id,
          category: '자유학기',
          subject: subjName2,
          programName: (prev2 && prev2.programName) || '',
          department: deptKey,
          curriculumId: row.id || '',
          teacherId: defaultTid,
          weeklyHours: wk,
          targetSemesterHours: semH,
          preferDouble: Boolean(prev2 && prev2.preferDouble),
          excludedSlots: (prev2 && Array.isArray(prev2.excludedSlots)) ? prev2.excludedSlots.slice() : [],
          excludeReason: (prev2 && prev2.excludeReason) || '',
          operationType: (prev2 && prev2.operationType) || '일반',
          bundleId: (prev2 && prev2.bundleId) || '',
          curriculumRef: g + '학년 자유학기 ' + subjName2 + ' ' + semH + '시간'
        });
      });

      // 3) 창체 구조 (F4): 학년별 고정 칸 설정 반영 (기본: 1-1 창체 2 + 스클 0, 기타 창체 2 + 스클 1)
      if (hasCreativeInCur) {
        var gfMap = (options && options.gradeFixedSlots) || (opts.settings && opts.settings.gradeFixedSlots) || {};
        var fsCnt = getGradeFixedSlotCounts(gfMap, g, sem);
        var creativeSlotsCount = fsCnt.creativeSlots;
        var sportsSlotsCount = fsCnt.sportsSlots;

        if (sportsSlotsCount > 0) {
          var prevSp = classSubjExisting['스포츠클럽'];
          assignments.push({
            id: makeAssignmentId(schoolYear, sem, cls.id, '스포츠클럽', curriculum),
            grade: g,
            semester: sem,
            classId: cls.id,
            category: '창체',
            subject: '스포츠클럽',
            programName: (prevSp && prevSp.programName) || '',
            department: '체육',
            curriculumId: '',
            teacherId: (prevSp && prevSp.teacherId) || defaultSportsTeacherId,
            weeklyHours: sportsSlotsCount,
            targetSemesterHours: sportsSlotsCount * 17,
            preferDouble: false,
            excludedSlots: (prevSp && Array.isArray(prevSp.excludedSlots)) ? prevSp.excludedSlots.slice() : [],
            excludeReason: (prevSp && prevSp.excludeReason) || '',
            operationType: '일반',
            bundleId: '',
            curriculumRef: g + '학년 ' + sem + '학기 창체 중 스포츠클럽 ' + (sportsSlotsCount * 17) + '시간'
          });
        }
        if (creativeSlotsCount > 0) {
          var prevCr = classSubjExisting['창체(고정)'];
          assignments.push({
            id: makeAssignmentId(schoolYear, sem, cls.id, '창체(고정)', curriculum),
            grade: g,
            semester: sem,
            classId: cls.id,
            category: '창체',
            subject: '창체(고정)',
            programName: '',
            department: '담임',
            curriculumId: '',
            teacherId: homeroomTeacherByClass[cls.id] || (prevCr && prevCr.teacherId) || '',
            weeklyHours: creativeSlotsCount,
            targetSemesterHours: creativeSlotsCount * 17,
            preferDouble: creativeSlotsCount >= 2,
            fixedSlotLabel: '수 6·7',
            locked: true,
            excludedSlots: [],
            excludeReason: '수 6·7 고정',
            operationType: '담임',
            bundleId: '',
            curriculumRef: '수 6·7 고정, 담임'
          });
        }
      }
    });

    return deduplicateAssignments(assignments, schoolYear, curriculum, true).cleaned;
  }

  /**
   * SPEC 1: 학교 총량 검증 3단계 (학급 기준 33/561 -> 배정 완결성(미배정/중복) -> 총량 등식 & 설명된 차이)
   */
  function validateSchoolTotalVolume(state, options) {
    var opts = options || {};
    var sem = Number(opts.semester || (state && state.settings && state.settings.activeSemester) || 1);
    var activeClasses = ((state && state.classes) || []).filter(function (c) { return c.isActive !== false; });
    var teachers = (state && state.teachers) || [];
    var teacherMap = {};
    teachers.forEach(function (t) { teacherMap[t.id] = t; });

    var assigns = ((state && state.assignments) || []).filter(function (a) {
      return !a.semester || Number(a.semester) === sem;
    });

    // 1단계: 학급 기준 (학급별 주 33 / 학기 561)
    var classIssues = [];
    var classSlotMap = {}; // classId -> { weekly, semester }
    var classSubjectGroups = {}; // "classId__subject" -> [assign]

    activeClasses.forEach(function (c) {
      classSlotMap[c.id] = { weekly: 0, semester: 0 };
    });

    assigns.forEach(function (a) {
      var key = a.classId + '__' + a.subject;
      if (!classSubjectGroups[key]) classSubjectGroups[key] = [];
      classSubjectGroups[key].push(a);
    });

    var unassignedRows = [];
    var duplicateRows = [];
    var explainedDifferences = [];
    var unassignedWeeklyDiff = 0;
    var unassignedSemDiff = 0;
    var duplicateWeeklyDiff = 0;
    var duplicateSemDiff = 0;

    Object.keys(classSubjectGroups).forEach(function (key) {
      var grp = classSubjectGroups[key];
      var rep = grp[0];
      var wk = Number(rep.weeklyHours) || 0;
      var semH = Number(rep.targetSemesterHours) || (wk * 17);

      if (classSlotMap[rep.classId]) {
        // 분반/코티칭으로 같은 반·과목에 여러 행이 있어도 학급 칸은 1번만 합산
        classSlotMap[rep.classId].weekly += wk;
        classSlotMap[rep.classId].semester += semH;
      }

      grp.forEach(function (a) {
        if (!a.teacherId) {
          var aWk = Number(a.weeklyHours) || 0;
          var aSem = Number(a.targetSemesterHours) || (aWk * 17);
          unassignedWeeklyDiff += aWk;
          unassignedSemDiff += aSem;
          unassignedRows.push({
            id: a.id,
            classId: a.classId,
            subject: a.subject,
            weeklyHours: aWk,
            semesterHours: aSem
          });
        }
      });

      var assignedInGrp = grp.filter(function (a) { return Boolean(a.teacherId); });
      if (assignedInGrp.length > 1) {
        var allDeclaredSpecial = assignedInGrp.every(function (a) {
          var op = a.operationType || '일반';
          return op === '분반' || op === '코티칭' || op === '합반' || op === '이동수업';
        });
        var tNames = assignedInGrp.map(function (a) {
          return (teacherMap[a.teacherId] && teacherMap[a.teacherId].name) || a.teacherId;
        });
        var extraWk = assignedInGrp.slice(1).reduce(function (s, a) { return s + (Number(a.weeklyHours) || 0); }, 0);
        var extraSem = assignedInGrp.slice(1).reduce(function (s, a) { return s + (Number(a.targetSemesterHours) || ((Number(a.weeklyHours) || 0) * 17)); }, 0);

        if (allDeclaredSpecial) {
          explainedDifferences.push({
            type: assignedInGrp[0].operationType,
            classId: rep.classId,
            subject: rep.subject,
            weeklyDiff: extraWk,
            semesterDiff: extraSem,
            detail: rep.classId + ' ' + rep.subject + ' (' + assignedInGrp[0].operationType + ': ' + tNames.join('·') + ', 교사 시수 +' + extraWk + ')'
          });
        } else {
          duplicateWeeklyDiff += extraWk;
          duplicateSemDiff += extraSem;
          duplicateRows.push({
            classId: rep.classId,
            subject: rep.subject,
            teachers: tNames,
            weeklyDiff: extraWk,
            semesterDiff: extraSem,
            detail: '주당 +' + extraWk + ': 중복 배정 (' + rep.classId + ' ' + rep.subject + ': ' + tNames.join('·') + ')'
          });
        }
      }
    });

    activeClasses.forEach(function (c) {
      var stC = classSlotMap[c.id];
      if (stC.weekly !== 33) {
        classIssues.push(c.id + '반 배정 시수 ' + stC.weekly + '시간 (기준 33시간)');
      }
    });

    // 3단계: 총량 등식 (배정 시수 학급 기준 vs 실제 수업 시수 교사 기준)
    var expectedWeekly = 33 * activeClasses.length;
    var expectedSemester = 561 * activeClasses.length;
    var classAssignedWeekly = 0;
    var classAssignedSemester = 0;
    activeClasses.forEach(function (c) {
      classAssignedWeekly += classSlotMap[c.id].weekly;
      classAssignedSemester += classSlotMap[c.id].semester;
    });

    var teacherActualWeekly = 0;
    var teacherActualSemester = 0;
    var seenCombinedBundles = {};
    assigns.forEach(function (a) {
      if (!a.teacherId) return;
      var op = a.operationType || '일반';
      var wk = Number(a.weeklyHours) || 0;
      var semH = Number(a.targetSemesterHours) || (wk * 17);
      if (op === '합반' && a.bundleId) {
        var bKey = a.teacherId + '__' + a.bundleId;
        if (seenCombinedBundles[bKey]) {
          explainedDifferences.push({
            type: '합반',
            classId: a.classId,
            subject: a.subject,
            weeklyDiff: -wk,
            semesterDiff: -semH,
            detail: a.classId + ' ' + a.subject + ' (합반 묶음 ' + a.bundleId + ': 교사 시수 1회만 인정)'
          });
          return;
        }
        seenCombinedBundles[bKey] = true;
      }
      teacherActualWeekly += wk;
      teacherActualSemester += semH;
    });

    // 2학년 1학기(17 비배수 포함) 여부 확인 -> 학기 시수 검증 기준
    var hasNonDivisibleSem = assigns.some(function (a) {
      return a.targetSemesterHours && Number(a.targetSemesterHours) % 17 !== 0;
    });

    // 학기 시수 검증(17 비배수 학기): 학급마다 561인지 보고, 다르면 편제와 비교해 원인을 적는다.
    // 편제에는 있지만 주간 시간표 밖에서 운영하는 학교자율(기간별) 과목, 주 단위 칸으로 계산되는 창체·스클 고정 칸의
    // 차이는 '설명된 차이'로 허용한다. (2026-12-10 Claude: 예전에는 원인 문구 없이 확정이 영원히 막혔음)
    var semIssues = [];
    if (hasNonDivisibleSem) {
      var curSemRows = ((state && state.curriculum) || []).filter(function (r) { return Number(r.semester) === sem; });
      var isFixedRow = function (a) {
        return a.category === '창체' || a.subject === '창체(고정)' || a.subject === '스포츠클럽' || a.locked === true;
      };
      activeClasses.forEach(function (c) {
        var got = classSlotMap[c.id].semester;
        var diff = got - 561;
        if (diff === 0) return;
        var reps = Object.keys(classSubjectGroups).map(function (k) { return classSubjectGroups[k][0]; })
          .filter(function (a) { return a.classId === c.id; });
        var have = {};
        reps.forEach(function (a) { have[normSubj(a.subject, curSemRows)] = true; });
        var gRows = curSemRows.filter(function (r) { return Number(r.grade) === Number(c.grade); });
        var explained = [];
        var explainedSum = 0;
        var missing = [];
        gRows.forEach(function (r) {
          if (r.category === '창체') return;
          var hrs = Number(r.semesterHours) || 0;
          if (have[normSubj(r.subject, curSemRows)]) return;
          if (r.category === '학교자율' || /기간/.test(String(r.note || ''))) {
            explained.push('주간 시간표 밖 운영 ' + r.subject + ' ' + hrs + 'h');
            explainedSum -= hrs;
          } else {
            missing.push(r.subject + ' ' + hrs + 'h');
          }
        });
        var crCur = gRows.filter(function (r) { return r.category === '창체'; })
          .reduce(function (acc, r) { return acc + (Number(r.semesterHours) || 0); }, 0);
        var crGot = reps.filter(isFixedRow)
          .reduce(function (acc, a) { return acc + (Number(a.targetSemesterHours) || ((Number(a.weeklyHours) || 0) * 17)); }, 0);
        if (crCur > 0 && crGot !== crCur) {
          explained.push('창체·스클 고정 칸 주 단위 ' + crGot + 'h / 편제 ' + crCur + 'h');
          explainedSum += crGot - crCur;
        }
        if (gRows.length > 0 && diff === explainedSum) {
          explainedDifferences.push({
            type: '학기 시수',
            classId: c.id,
            subject: '',
            weeklyDiff: 0,
            semesterDiff: diff,
            detail: c.id + ' 학기 ' + got + '시간(기준 561): ' + explained.join(', ')
          });
        } else {
          semIssues.push(c.id + '반 학기 시수 ' + got + '시간 (기준 561, ' + (diff > 0 ? '+' : '') + diff + ')' +
            (missing.length ? ': 편제에 있는데 배정에 없음 ' + missing.join(', ') : '') +
            (explained.length ? ' / 참고 ' + explained.join(', ') : ''));
        }
      });
    }

    var step1Ok = activeClasses.length > 0 && classIssues.length === 0;
    var step2Ok = unassignedRows.length === 0 && duplicateRows.length === 0;
    var step3Ok = (classAssignedWeekly === expectedWeekly) &&
      semIssues.length === 0 &&
      duplicateRows.length === 0;

    var causeMessages = [];
    if (unassignedRows.length > 0) {
      causeMessages.push(
        '주당 -' + unassignedWeeklyDiff + '(학기 -' + unassignedSemDiff + '): 미배정 ' + unassignedRows.length + '행 (' +
        unassignedRows.slice(0, 5).map(function (u) { return u.classId + ' ' + u.subject; }).join(', ') +
        (unassignedRows.length > 5 ? ' 외 ' + (unassignedRows.length - 5) + '건' : '') + ')'
      );
    }
    duplicateRows.forEach(function (d) { causeMessages.push(d.detail); });
    classIssues.forEach(function (ci) { causeMessages.push(ci); });
    semIssues.forEach(function (si) { causeMessages.push(si); });

    // 교사 한 명의 주당 시수가 주간 칸 수보다 많으면 ⑧에서 교사 중복이 반드시 생긴다
    var capacityIssues = computeTeacherCapacityIssues(teachers, assigns,
      (state && state.settings && state.settings.dayPeriods) || DEFAULT_DAY_PERIODS);
    capacityIssues.forEach(function (ci) { causeMessages.push(ci.detail); });

    return {
      ok: step1Ok && step2Ok && step3Ok && capacityIssues.length === 0,
      capacityIssues: capacityIssues,
      semester: sem,
      classCount: activeClasses.length,
      expectedWeekly: expectedWeekly,
      expectedSemester: expectedSemester,
      classAssignedWeekly: classAssignedWeekly,
      classAssignedSemester: classAssignedSemester,
      teacherActualWeekly: teacherActualWeekly,
      teacherActualSemester: teacherActualSemester,
      step1Ok: step1Ok,
      step2Ok: step2Ok,
      step3Ok: step3Ok,
      classIssues: classIssues,
      unassignedRows: unassignedRows,
      duplicateRows: duplicateRows,
      explainedDifferences: explainedDifferences,
      causeMessages: causeMessages
    };
  }

  /**
   * SPEC 1-4: 시간표 생성 전 교사별/특별실 실현 가능성 사전 검사
   */
  function checkGenerationFeasibility(state, options) {
    var opts = options || {};
    var sem = Number(opts.semester || (state && state.settings && state.settings.activeSemester) || 1);
    var teachers = (state && state.teachers) || [];
    var assigns = ((state && state.assignments) || []).filter(function (a) {
      return !a.semester || Number(a.semester) === sem;
    });
    var dailyMax = Number((state && state.settings && state.settings.dailyMaxTeacherHours) || 5);
    var issues = [];

    teachers.forEach(function (t) {
      if (t.isActive === false) return;
      var myAssigns = assigns.filter(function (a) { return a.teacherId === t.id; });
      var myWeekly = myAssigns.reduce(function (s, a) { return s + (Number(a.weeklyHours) || 0); }, 0);
      if (myWeekly <= 0) return;

      if (myWeekly > 33) {
        issues.push({ teacherId: t.id, teacherName: t.name, reason: '담당 시수(' + myWeekly + '시간)가 주 33시간을 초과하여 편성 불가능합니다.' });
        return;
      }

      var unavailCount = 0;
      var unavailDays = {};
      DAYS.forEach(function (d) {
        var dayBlocked = 0;
        for (var p = 1; p <= 7; p++) {
          if (isTeacherUnavailable(t, d, p)) dayBlocked++;
        }
        if (dayBlocked >= 6) unavailDays[d] = true;
        unavailCount += dayBlocked;
      });
      var availSlots = Math.max(0, 33 - unavailCount);
      if (myWeekly > availSlots) {
        issues.push({ teacherId: t.id, teacherName: t.name, reason: '출강 가능 칸(' + availSlots + '칸)이 담당 시수(' + myWeekly + '시간)보다 적어 불가능합니다.' });
      }
      var workDays = 5 - Object.keys(unavailDays).length;
      if (myWeekly > dailyMax * workDays) {
        issues.push({ teacherId: t.id, teacherName: t.name, reason: '출근 가능 ' + workDays + '일 × 하루 최대 ' + dailyMax + '시간 = ' + (dailyMax * workDays) + '시간 < 담당 ' + myWeekly + '시간' });
      }
    });

    return {
      feasible: issues.length === 0,
      issues: issues
    };
  }

  /**
   * SPEC 3-2: 학기 계획 17주 조합 기초 계산 (q=몫, r=나머지, R=33-Σq, Σr=17×R 검산)
   */
  function computeCurriculumQR(curriculum, grade, semester) {
    var g = Number(grade);
    var sem = Number(semester);
    var raw = (curriculum || []).filter(function (c) {
      return Number(c.grade) === g && Number(c.semester) === sem;
    });

    // 창체는 한 학기 창체 합계 단위로 묶어 q·r 계산 (SPEC 3-2: 창체 40 -> q=2, r=6)
    var bySubject = {};
    var order = [];
    raw.forEach(function (it) {
      var key = it.category === '창체' ? '창체' : it.subject;
      if (!bySubject[key]) {
        bySubject[key] = {
          subject: key,
          category: it.category || '교과',
          department: it.category === '창체' ? '담임' : (it.department || it.subject),
          semesterHours: 0
        };
        order.push(key);
      }
      bySubject[key].semesterHours += Number(it.semesterHours) || 0;
    });

    var items = order.map(function (k) {
      var obj = bySubject[k];
      var H = obj.semesterHours;
      var q = Math.floor(H / 17);
      var r = H % 17;
      return {
        subject: obj.subject,
        category: obj.category,
        department: obj.department,
        semesterHours: H,
        q: q,
        r: r
      };
    });

    var sumH = items.reduce(function (s, i) { return s + i.semesterHours; }, 0);
    var sumQ = items.reduce(function (s, i) { return s + i.q; }, 0);
    var sumR = items.reduce(function (s, i) { return s + i.r; }, 0);
    var R = 33 - sumQ;
    var hasNonDivisible = items.some(function (i) { return i.r > 0; });

    return {
      grade: g,
      semester: sem,
      items: items,
      sumH: sumH,
      sumQ: sumQ,
      sumR: sumR,
      R: R,
      checkValid: sumH === 561 && sumR === 17 * R,
      hasNonDivisible: hasNonDivisible
    };
  }

  /**
   * SPEC 3-3 & 3-4: 17주 학기 계획 후보(단일/전략 A 16+1/전략 B 유동칸 순환) 생성 및 비교표
   */
  function generateSemesterPlanCandidates(curriculum, grade, semester, state) {
    var qr = computeCurriculumQR(curriculum, grade, semester);
    if (!qr.items.length) {
      return { qr: qr, candidates: [] };
    }

    // 17의 배수가 아닌 과목이 없으면 패턴 1개 × 17주 자동 확정 제안
    if (!qr.hasNonDivisible) {
      var pat1 = {};
      qr.items.forEach(function (it) { pat1[it.subject] = it.q; });
      var weeksSingle = [];
      for (var w = 1; w <= 17; w++) {
        weeksSingle.push({ weekNo: w, patternId: 'PAT_1', hoursBySubject: Object.assign({}, pat1) });
      }
      return {
        qr: qr,
        candidates: [{
          strategy: 'SINGLE',
          name: '고정 1패턴 (17주 동일)',
          autoRecommended: true,
          patternCount: 1,
          changingSlotsPerWeek: 0,
          maxSubjectGapWeeks: 0,
          feasible: true,
          feasibilityReason: '모든 과목이 17의 배수 — 단일 시간표 17주 반복',
          patterns: [{ patternId: 'PAT_1', label: '기본 주간(17주)', weekCount: 17, hoursBySubject: pat1 }],
          weeks: weeksSingle
        }]
      };
    }

    // 전략 A: 2패턴(16+1) — 16주 평상 + 1주 특별 주간
    var patA1 = {}; // 16주
    var patA2 = {}; // 1주
    var sumA1 = 0;
    var sumA2 = 0;
    var maxGapA = 0;
    qr.items.forEach(function (it) {
      var H = it.semesterHours;
      if (it.r === 0) {
        patA1[it.subject] = it.q;
        patA2[it.subject] = it.q;
      } else if (it.r >= 9) {
        // 예: 국어64(16주×4 + 1주×0), 역사48(16주×3 + 1주×0), 도덕32(16주×2 + 1주×0)
        var w16 = Math.ceil(H / 16);
        var w1 = H - w16 * 16;
        if (w1 < 0) { w16 = Math.floor(H / 16); w1 = H - w16 * 16; }
        patA1[it.subject] = w16;
        patA2[it.subject] = w1;
        if (w1 === 0) maxGapA = Math.max(maxGapA, 1);
      } else {
        // 예: 창체40(16주×2 + 1주×8)
        patA1[it.subject] = it.q;
        patA2[it.subject] = H - it.q * 16;
      }
      sumA1 += patA1[it.subject];
      sumA2 += patA2[it.subject];
    });
    // 특별 주간 잔여(예: AI34가 16주×1 + 1주×18이 되어야 평상 16주가 33, 특별 1주가 33 맞춤)
    if (sumA1 > 33) {
      var diffA = sumA1 - 33;
      var aiItem = qr.items.find(function (i) { return i.category === '학교자율' || i.subject.indexOf('인공지능') !== -1; });
      if (aiItem && patA1[aiItem.subject] >= diffA) {
        patA1[aiItem.subject] -= diffA;
        patA2[aiItem.subject] += diffA * 16;
        sumA1 -= diffA;
        sumA2 += diffA * 16;
      }
    }

    var changingA = 0;
    qr.items.forEach(function (it) {
      changingA += Math.abs((patA1[it.subject] || 0) - (patA2[it.subject] || 0));
    });
    var classCntG = Number((state && state.classCounts && state.classCounts[grade]) || 1);
    var feasibleA = sumA1 === 33 && sumA2 === 33;
    var reasonA = '정상';
    if (!feasibleA) {
      reasonA = '패턴 합계 불일치 (' + sumA1 + ' / ' + sumA2 + ')';
    } else {
      // 특별 주간에 단일 과목 시수가 너무 크면(예: AI 18 × 반 수 > 33) 교사 시수 초과 경고
      var overloaded = qr.items.filter(function (it) {
        return (patA2[it.subject] || 0) * classCntG > 33;
      });
      if (overloaded.length > 0) {
        feasibleA = false;
        reasonA = overloaded[0].subject + ' 특별주 ' + patA2[overloaded[0].subject] + '시간 × ' + classCntG + '반 = ' + (patA2[overloaded[0].subject] * classCntG) + '시간 (교사 1인 주 33시간 초과)';
      }
    }
    var weeksA = [];
    for (var wA = 1; wA <= 17; wA++) {
      weeksA.push({
        weekNo: wA,
        patternId: wA === 17 ? 'PAT_A2' : 'PAT_A1',
        hoursBySubject: Object.assign({}, wA === 17 ? patA2 : patA1)
      });
    }

    // 전략 B: 유동 칸 순환 (기본 q 고정 + 매주 R칸 순환 배분)
    var weeksB = [];
    for (var wB = 1; wB <= 17; wB++) {
      var rowB = {};
      qr.items.forEach(function (it) { rowB[it.subject] = it.q; });
      weeksB.push({ weekNo: wB, patternId: 'PAT_B_W' + wB, hoursBySubject: rowB });
    }
    var rPool = [];
    qr.items.forEach(function (it) {
      for (var k = 0; k < it.r; k++) rPool.push(it.subject);
    });
    for (var idx = 0; idx < rPool.length; idx++) {
      var wIdx = idx % 17;
      var sName = rPool[idx];
      weeksB[wIdx].hoursBySubject[sName] = (weeksB[wIdx].hoursBySubject[sName] || 0) + 1;
    }
    // 동일 시수 구성을 가진 주차는 같은 patternId로 묶기
    var sigToPatId = {};
    var patternsB = [];
    weeksB.forEach(function (wb) {
      var sig = qr.items.map(function (it) { return wb.hoursBySubject[it.subject] || 0; }).join(',');
      if (!sigToPatId[sig]) {
        var pid = 'PAT_B' + (patternsB.length + 1);
        sigToPatId[sig] = pid;
        patternsB.push({ patternId: pid, label: '순환 패턴 ' + (patternsB.length + 1), weekCount: 0, hoursBySubject: Object.assign({}, wb.hoursBySubject) });
      }
      wb.patternId = sigToPatId[sig];
      patternsB.find(function (p) { return p.patternId === wb.patternId; }).weekCount += 1;
    });

    return {
      qr: qr,
      candidates: [
        {
          strategy: 'A',
          name: '전략 A: 2패턴 (16주 평상 + 1주 특별)',
          autoRecommended: false,
          patternCount: 2,
          changingSlotsPerWeek: Math.round(changingA / 2),
          maxSubjectGapWeeks: maxGapA,
          feasible: feasibleA,
          feasibilityReason: reasonA,
          patterns: [
            { patternId: 'PAT_A1', label: '평상 16주', weekCount: 16, hoursBySubject: patA1 },
            { patternId: 'PAT_A2', label: '특별 1주', weekCount: 1, hoursBySubject: patA2 }
          ],
          weeks: weeksA
        },
        {
          strategy: 'B',
          name: '전략 B: 유동 칸 순환 (기본 ' + qr.sumQ + '칸 고정 + 유동 ' + qr.R + '칸)',
          autoRecommended: !feasibleA,
          patternCount: patternsB.length,
          changingSlotsPerWeek: qr.R,
          maxSubjectGapWeeks: 0,
          feasible: true,
          feasibilityReason: '가능 (매주 ' + qr.R + '칸만 순환)',
          patterns: patternsB,
          weeks: weeksB
        }
      ]
    };
  }

  /**
   * SPEC 3-5: 패턴별 시간표 생성 (기준 패턴 생성 후 다른 패턴은 최대한 같은 자리 유지)
   */
  function generatePatternTimetables(state, planCandidate, grade, semester) {
    var g = Number(grade);
    var sem = Number(semester);
    var classes = (state.classes || []).filter(function (c) { return c.isActive !== false && Number(c.grade) === g; });
    var teachers = state.teachers || [];
    var dayPeriods = (state.settings && state.settings.dayPeriods) || DEFAULT_DAY_PERIODS;
    var fixedSlots = state.fixedSlots || Shared.DEFAULT_FIXED_SLOTS;
    var patterns = (planCandidate && planCandidate.patterns) || [];
    if (!patterns.length || !classes.length) return { ok: false, patterns: [] };

    var baseRef = null;
    var generated = [];

    patterns.forEach(function (pat, pIdx) {
      var patAssigns = [];
      classes.forEach(function (cls) {
        Object.keys(pat.hoursBySubject || {}).forEach(function (subj) {
          var h = Number(pat.hoursBySubject[subj]) || 0;
          if (h <= 0 || subj === '창체') return;
          var existing = (state.assignments || []).find(function (a) {
            return a.classId === cls.id && a.subject === subj;
          });
          patAssigns.push({
            id: (existing && existing.id) || ('PA_' + pat.patternId + '_' + cls.id + '_' + subj),
            grade: g,
            classId: cls.id,
            subject: subj,
            teacherId: (existing && existing.teacherId) || ('T_' + subj),
            weeklyHours: h,
            preferDouble: existing ? existing.preferDouble : false,
            excludedSlots: existing ? existing.excludedSlots : []
          });
        });
      });

      var locked = buildLockedSlotsFromFixed(fixedSlots, classes, teachers, sem);
      var saRes = generateTimetableSA({
        teachers: teachers,
        classes: classes,
        assignments: patAssigns,
        lockedSlots: locked,
        dayPeriods: dayPeriods,
        maxIterations: pIdx === 0 ? 1500 : 800
      });
      if (pIdx === 0) baseRef = saRes.baseTimetable;
      generated.push({
        patternId: pat.patternId,
        label: pat.label,
        baseTimetable: saRes.baseTimetable.map(function (s) {
          return Object.assign({}, s, { patternId: pat.patternId, grade: g, semester: sem });
        }),
        evaluation: saRes.evaluation
      });
    });

    return { ok: true, patterns: generated, primaryTimetable: baseRef || [] };
  }

  /**
   * SPEC 3-6: 17주 주차 ↔ 실제 날짜(휴일·시험일 제외 수업일 수) 연결
   */
  function linkWeeksToCalendar(semester, startDateStr, holidays, exams, weekPlans) {
    var holidaySet = {};
    (holidays || []).forEach(function (h) { holidaySet[String(h)] = true; });
    var examDateSet = {};
    (exams || []).forEach(function (e) { if (e && e.date) examDateSet[String(e.date)] = true; });

    var result = [];
    for (var w = 1; w <= 17; w++) {
      var sDate = addDaysYMD(startDateStr, (w - 1) * 7);
      var eDate = addDaysYMD(sDate, 4);
      var schoolDays = 0;
      for (var d = 0; d < 5; d++) {
        var cur = addDaysYMD(sDate, d);
        if (!holidaySet[cur] && !examDateSet[cur]) schoolDays++;
      }
      var wp = (weekPlans || []).find(function (x) { return Number(x.weekNo) === w; });
      result.push({
        weekNo: w,
        semester: Number(semester) || 1,
        startDate: sDate,
        endDate: eDate,
        schoolDays: schoolDays,
        patternId: wp ? wp.patternId : 'PAT_1'
      });
    }
    return result;
  }

  /**
   * SPEC 교사별 검토 2-2 ④: 요구사항 반영 결과 검사 & 미반영 시 깨지는 규칙 이유 자동 계산
   */
  function evaluateTeacherRequests(state, baseTimetableArg, genVersion) {
    var base = baseTimetableArg || (state && state.baseTimetable) || [];
    var requests = (state && state.teacherRequests) || [];
    var assigns = (state && state.assignments) || [];
    var fixedSlots = (state && state.fixedSlots) || Shared.DEFAULT_FIXED_SLOTS || [];
    var results = [];

    requests.forEach(function (req) {
      var tid = req.teacherId;
      var mySlots = base.filter(function (s) { return s.teacherId === tid; });
      var status = 'reflected';
      var reason = '요구사항이 정상 반영되었습니다.';

      if (req.kind === 'unavailable') {
        var badSlots = mySlots.filter(function (s) {
          return isTeacherUnavailable({ unavailableSlots: (req.detail && req.detail.slots) || [] }, s.dayOfWeek, s.period);
        });
        if (badSlots.length > 0) {
          status = 'unreflected';
          reason = '필수 출강 불가 위반: ' + badSlots.map(function (b) { return b.dayOfWeek + '-' + b.period + '(' + b.classId + ')'; }).join(', ');
        } else {
          reason = '해당 불가 시간에 수업 없음';
        }
      } else if (req.kind === 'prefer_double') {
        var aid = req.detail && req.detail.assignId;
        var aSlots = mySlots.filter(function (s) { return s.assignId === aid; });
        var hasConsec = false;
        DAYS.forEach(function (d) {
          var ps = aSlots.filter(function (s) { return s.dayOfWeek === d; }).map(function (s) { return Number(s.period); }).sort(function (a, b) { return a - b; });
          for (var i = 1; i < ps.length; i++) {
            if (ps[i] === ps[i - 1] + 1) hasConsec = true;
          }
        });
        if (hasConsec) {
          status = 'reflected';
          reason = '2연강 블록으로 배치됨';
        } else {
          status = 'unreflected';
          var aObj = assigns.find(function (a) { return a.id === aid; });
          var wk = aObj ? Number(aObj.weeklyHours) : aSlots.length;
          reason = (req.detail && req.detail.classId ? req.detail.classId + '반 ' : '') +
            "'하루 같은 과목 1회' 규칙(주 " + wk + "시간 ÷ 5일)과 충돌. 2연강하면 그날 같은 과목 2시간 발생";
        }
      } else if (req.kind === 'daily_max') {
        var maxH = (req.detail && Number(req.detail.maxHours)) || 5;
        var overDays = [];
        DAYS.forEach(function (d) {
          var cnt = mySlots.filter(function (s) { return s.dayOfWeek === d; }).length;
          if (cnt > maxH) overDays.push(d + '(' + cnt + '시간)');
        });
        if (overDays.length > 0) {
          status = 'partial';
          reason = overDays.join(', ') + ' 초과: 가용 요일·동시간 충돌 제약으로 분산 불가';
        } else {
          reason = '모든 요일 ' + maxH + '시간 이하 준수';
        }
      } else if (req.kind === 'note') {
        status = req.manualStatus || 'partial';
        reason = req.manualReason || '자유 서술 요구 — 관리자 검토/수동 확인';
      }

      results.push({
        teacherId: tid,
        requestId: req.id,
        note: req.note,
        priority: req.priority,
        status: status,
        reason: reason,
        genVersion: genVersion || 'v1'
      });
    });

    return results;
  }

  /**
   * SPEC 추가기능 2-4: 창체 운영 일정 영역별 학기 누계 검증 (봉사 태그 집계 설정 반영)
   */
  function summarizeCreativeSchedules(state, grade, semester) {
    var g = Number(grade);
    var sem = Number(semester);
    var volTarget = (state && state.settings && state.settings.volunteerTargetArea) || 'CLUB'; // 'CLUB' | 'AUTO'
    var areas = (state && state.creativeAreas) || Shared.DEFAULT_CREATIVE_AREAS || [];
    var schedules = (state && state.creativeSchedules) || [];

    // 편제에서 해당 학기 창체 목표 시수 읽기
    var targets = { AUTO: 0, CLUB: 0, SPORTS: 0, CAREER: 0 };
    (state && state.curriculum || []).forEach(function (c) {
      if (Number(c.grade) !== g || Number(c.semester) !== sem || c.category !== '창체') return;
      var sName = String(c.subject || '');
      var hrs = Number(c.semesterHours) || 0;
      if (sName.indexOf('자율') !== -1) targets.AUTO += hrs;
      else if (sName.indexOf('동아리') !== -1) targets.CLUB += hrs;
      else if (sName.indexOf('스포츠') !== -1) targets.SPORTS += hrs;
      else if (sName.indexOf('진로') !== -1) targets.CAREER += hrs;
      else {
        // 단일 '창체' 행의 note 파싱
        var note = String(c.note || '');
        var mA = /자율\D*(\d+)/.exec(note); if (mA) targets.AUTO += Number(mA[1]);
        var mC = /동아리\D*(\d+)/.exec(note); if (mC) targets.CLUB += Number(mC[1]);
        var mS = /스포츠\D*(\d+)/.exec(note); if (mS) targets.SPORTS += Number(mS[1]);
        var mK = /진로\D*(\d+)/.exec(note); if (mK) targets.CAREER += Number(mK[1]);
      }
    });

    var actual = { AUTO: 0, CLUB: 0, SPORTS: 0, CAREER: 0 };
    schedules.forEach(function (sc) {
      if (Number(sc.grade) !== g) return;
      var code = sc.areaCode || 'AUTO';
      if (sc.isVolunteer) {
        code = volTarget;
      }
      if (actual[code] != null) actual[code] += 1;
    });

    return areas.map(function (ar) {
      var act = actual[ar.code] || 0;
      var tgt = targets[ar.code] || 0;
      return {
        code: ar.code,
        name: ar.name,
        actual: act,
        target: tgt,
        fulfilled: tgt > 0 ? act === tgt : true,
        label: act + '/' + tgt + (tgt > 0 && act === tgt ? ' 충족' : (act < tgt ? ' 부족' : (act > tgt ? ' 초과' : '')))
      };
    });
  }

  /**
   * 2단계 '학년별 창체·스클 고정 칸' 설정에서 한 학년·학기의 칸 수를 읽는다 (없으면 기본값).
   * 창체 0칸 = 창체를 고정 칸으로 잡지 않음.
   */
  function getGradeFixedSlotCounts(gfMap, grade, semester) {
    var g = Number(grade);
    var sem = Number(semester);
    var cfg = (gfMap || {})[g + '-' + sem] || (gfMap || {})[String(g)] || null;
    var cr = cfg && cfg.creativeSlots !== undefined && cfg.creativeSlots !== '' ? Number(cfg.creativeSlots) : 2;
    var sp = cfg && cfg.sportsSlots !== undefined && cfg.sportsSlots !== '' ? Number(cfg.sportsSlots) : ((g === 1 && sem === 1) ? 0 : 1);
    return { creativeSlots: isNaN(cr) ? 2 : cr, sportsSlots: isNaN(sp) ? 0 : sp };
  }

  /**
   * 학교자율(예: 인공지능과 문제해결)을 주간 시간표 밖(기간별)에서 운영하는지.
   * 2단계에서 고른 값(settings.autonomyOutside_<학년>_<학기>)을 따르고, 없으면 예전 규칙(2학년 1학기만 밖)을 쓴다.
   */
  function isAutonomyOutside(settings, grade, semester) {
    var v = settings && settings['autonomyOutside_' + Number(grade) + '_' + Number(semester)];
    if (v === true || v === 'true') return true;
    if (v === false || v === 'false') return false;
    return Number(grade) === 2 && Number(semester) === 1;
  }

  /**
   * 2단계: '편제를 그대로 넣으면 주 몇 시수인지'와 '33에 맞추는 방법들'을 비교한다. (2026-12-10 Claude)
   * 방법 = 창체 고정 칸 수(0~2, 지금 값 포함) × 학교자율을 매주 운영/주간 시간표 밖 운영.
   * 방법마다 가장 교체가 적은 교과 조합으로 '학기 중 옮겨야 할 시간'(넘치는 시간 = 모자라는 시간)을 계산해 비교한다.
   */
  function analyzeGrade33Scenarios(curriculumRows, grade, semester, options) {
    options = options || {};
    var g = Number(grade);
    var sem = Number(semester);
    var rows = (curriculumRows || []).filter(function (r) { return Number(r.grade) === g && Number(r.semester) === sem; });
    var isCreative = function (r) { return r.category === '창체' || /스포츠|창체/.test(String(r.subject || '')); };
    var autoRows = rows.filter(function (r) { return r.category === '학교자율'; });
    var subjRows = rows.filter(function (r) { return !isCreative(r) && r.category !== '학교자율'; });
    var autoH = autoRows.reduce(function (a, r) { return a + (Number(r.semesterHours) || 0); }, 0);
    var autoW = autoRows.reduce(function (a, r) { return a + Math.round((Number(r.semesterHours) || 0) / 17); }, 0);
    var autoNames = autoRows.map(function (r) { return r.subject; }).join('·');
    var subjW = subjRows.reduce(function (a, r) { return a + Math.round((Number(r.semesterHours) || 0) / 17); }, 0);
    var creativeCur = rows.filter(function (r) { return r.category === '창체'; }).reduce(function (a, r) { return a + (Number(r.semesterHours) || 0); }, 0);
    var nowCnt = getGradeFixedSlotCounts(options.gradeFixedSlots || {}, g, sem);
    var sp = options.sportsSlots !== undefined ? Number(options.sportsSlots) : nowCnt.sportsSlots;
    var asIs = { subject: subjW, autonomy: autoW, creative: nowCnt.creativeSlots, sports: sp };
    asIs.total = asIs.subject + asIs.autonomy + asIs.creative + asIs.sports;
    var nowAutoOut = isAutonomyOutside(options.settings, g, sem);

    var crList = [2, 1, 0];
    if (crList.indexOf(nowCnt.creativeSlots) === -1) crList.unshift(nowCnt.creativeSlots);
    var autoList = autoRows.length ? [false, true] : [false];
    var scenarios = [];
    crList.forEach(function (cr) {
      autoList.forEach(function (autoOut) {
        var d = generateFixed33Distributions(curriculumRows, g, sem, { creativeSlots: cr, sportsSlots: sp, excludeSchoolAutonomy: autoOut });
        var best = d.candidates[0];
        if (!best) return;
        var over = [];
        var under = [];
        var pos = 0;
        var neg = 0;
        best.distribution.forEach(function (x) {
          if (x.diffHours > 0) { pos += x.diffHours; over.push(x.subject + ' +' + x.diffHours + 'h'); }
          if (x.diffHours < 0) { neg -= x.diffHours; under.push(x.subject + ' ' + x.diffHours + 'h'); }
        });
        var crFixedH = (cr + sp) * 17;
        var crDiff = creativeCur > 0 ? crFixedH - creativeCur : 0;
        if (crDiff > 0) pos += crDiff; else neg -= crDiff;
        if (autoOut) neg += autoH;
        var nonDiv = (d.items || []).filter(function (it) { return it.r > 0; }).length;
        // 감축 전 시수 기준: 편제에서 학교자율을 위해 줄인 1주분(17×반올림 − 학기 시수) 합
        var reducedH = (d.items || []).reduce(function (a, it) { return a + Math.max(0, 17 * it.roundW - it.semesterHours); }, 0);
        var fixSubjects = best.isRoundBase ? (best.adjustedSubjects || []) : [];
        var pros = [];
        var cons = [];
        if (best.isRoundBase && fixSubjects.length === 0) pros.push('모든 교과를 감축 전 시수(학기 시수÷17 반올림)로 두면 교과 ' + d.subjectTargetSlots + '칸에 딱 맞습니다 → 나중에 따로 고칠 과목이 없습니다.');
        if (best.isRoundBase && fixSubjects.length > 0) cons.push('감축 전 시수로 두면 교과 칸과 ' + fixSubjects.length + '칸 차이가 나서 ' + fixSubjects.join('·') + '만 ±1 합니다 → 나중에 이 ' + fixSubjects.length + '과목만 고치면 됩니다.');
        if (autoOut && reducedH > 0) pros.push('편제에서 학교자율을 위해 줄인 1주분(교과 ' + reducedH + 'h' + (crDiff > 0 ? ' + 창체 고정 남는 ' + crDiff + 'h' : '') + ')을 학교자율(' + autoNames + ' ' + autoH + 'h) 운영 시간으로 씁니다.');
        if (cr >= 2) pros.push('창체 ' + cr + '칸을 매주 같은 시간(수 6·7 등)에 전교 동시 운영 → 동아리·자율·진로 활동과 학년 행사를 잡기 쉽습니다.');
        if (cr === 1) pros.push('창체 1칸은 매주 같은 시간에 운영하고, 1칸은 교과로 씁니다.');
        if (cr === 0) {
          pros.push('창체 칸을 모두 교과로 써서 교과 칸이 ' + d.subjectTargetSlots + '칸으로 늘어납니다.');
          cons.push('창체를 고정하지 않으므로 동아리·자율활동은 행사일이나 특정 주에 교과 시간과 바꿔 운영해야 합니다 (전교 동시 창체가 어렵습니다).');
        }
        if (creativeCur > 0 && crDiff > 0) cons.push('창체 고정 ' + crFixedH + 'h(스클 포함)가 편제 창체 ' + creativeCur + 'h보다 ' + crDiff + 'h 많습니다 → 그만큼 창체 칸을 교과 수업으로 돌려 써야 합니다(교체).');
        if (creativeCur > 0 && crDiff < 0) cons.push('편제 창체 ' + creativeCur + 'h 중 ' + (-crDiff) + 'h는 고정 칸 밖(행사일·교체)에서 운영해야 합니다.');
        if (creativeCur > 0 && crDiff === 0) pros.push('창체 고정 칸 시간이 편제 창체 ' + creativeCur + 'h와 딱 맞습니다.');
        if (autoRows.length && autoOut) cons.push('학교자율(' + autoNames + ') ' + autoH + 'h를 주간 시간표 밖(기간별 집중·특정 주 교체)에서 운영해야 합니다.');
        if (autoRows.length && !autoOut) pros.push('학교자율(' + autoNames + ')을 매주 ' + autoW + '시간 정규 시간표로 운영합니다.');
        if (d.R > nonDiv && d.R > 0) cons.push('남는 칸이 나머지 있는 과목 수보다 많아, 17로 나누어떨어지는 과목에도 +1을 줘야 합니다(그 과목은 17h 넘침).');
        if (pos === 0) pros.push('학기 중 시간 교체 없이 17주 고정 시간표로 딱 맞습니다.');
        scenarios.push({
          id: 'S_' + cr + '_' + sp + '_' + (autoOut ? 'out' : 'in'),
          creativeSlots: cr,
          sportsSlots: sp,
          autonomyOutside: autoOut,
          subjectTargetSlots: d.subjectTargetSlots,
          R: d.R,
          totalCombos: d.totalCombos,
          bestSwap: best.swapCount,
          fixSubjects: fixSubjects,
          reducedHours: reducedH,
          moveHours: Math.max(pos, neg),
          over: over,
          under: under,
          creativeFixedHours: crFixedH,
          creativeDiff: crDiff,
          pros: pros,
          cons: cons,
          isCurrent: cr === nowCnt.creativeSlots && autoOut === nowAutoOut,
          title: '창체 ' + (cr === 0 ? '고정 안 함' : cr + '칸 고정') + ' + 스클 ' + sp + '칸' +
            (autoRows.length ? ' · 학교자율 ' + (autoOut ? '시간표 밖 운영' : '매주 운영') : '')
        });
      });
    });
    // 추천: 나중에 고칠 과목 수가 가장 적은 방법 → 같으면 창체를 더 많이 고정 → 옮길 시간이 적은 순 (2026-12-11 사용자 제안)
    scenarios.sort(function (a, b) {
      return a.fixSubjects.length - b.fixSubjects.length || b.creativeSlots - a.creativeSlots || a.moveHours - b.moveHours;
    });
    if (scenarios[0]) scenarios[0].recommended = true;
    return {
      grade: g,
      semester: sem,
      asIs: asIs,
      over33: asIs.total - 33,
      creativeCurriculumHours: creativeCur,
      autonomyHours: autoH,
      autonomyNames: autoNames,
      scenarios: scenarios
    };
  }

  /**
   * 3-2. 주 33칸 고정 시간표 교과 배분 후보 생성
   */
  function generateFixed33Distributions(curriculumRows, grade, semester, options) {
    options = options || {};
    var g = Number(grade) || 1;
    var sem = Number(semester) || 2;
    var creativeSlots = options.creativeSlots !== undefined ? Number(options.creativeSlots) : 2;
    var sportsSlots = options.sportsSlots !== undefined ? Number(options.sportsSlots) : ((g === 1 && sem === 1) ? 0 : 1);
    var targetSlots = 33 - creativeSlots - sportsSlots;
    var prioritySubjects = Array.isArray(options.prioritySubjects) ? options.prioritySubjects : [];

    var filtered = (curriculumRows || []).filter(function (row) {
      return Number(row.grade) === g && Number(row.semester) === sem &&
        row.category !== '창체' &&
        !(row.category === '학교자율' && options.excludeSchoolAutonomy) &&
        String(row.subject || '').indexOf('스포츠') === -1 &&
        String(row.subject || '').indexOf('창체') === -1;
    });

    var bySubj = {};
    var order = [];
    filtered.forEach(function (row) {
      var k = String(row.subject || '').trim();
      if (!k) return;
      if (!bySubj[k]) {
        bySubj[k] = { subject: k, category: row.category || '교과', semesterHours: 0, note: '' };
        order.push(k);
      }
      bySubj[k].semesterHours += Number(row.semesterHours) || 0;
      if (row.note) bySubj[k].note = String(row.note);
    });

    var items = order.map(function (k) {
      var H = bySubj[k].semesterHours;
      return {
        subject: k,
        category: bySubj[k].category,
        semesterHours: H,
        q: Math.floor(H / 17),
        r: H % 17,
        // 감축 전 시수 기준 주당 시간: 학기 시수 ÷ 17 반올림 (예: 2-1 국어 64h = 68h − 1주분 4h → 주 4)
        roundW: Math.round(H / 17),
        reduced: /감축/.test(bySubj[k].note || '')
      };
    });

    var sumQ = items.reduce(function (s, it) { return s + it.q; }, 0);
    var R = targetSlots - sumQ;
    var nonDivIdx = [];
    items.forEach(function (it, idx) {
      if (it.r > 0) nonDivIdx.push(idx);
    });

    // plusIndices: 한 칸 더(+1) 줄 과목 번호. sign = -1 이면 한 칸 뺄 과목 번호 (교과 칸이 기본 합보다 적을 때)
    function buildCandidate(plusIndices, tags, sign) {
      var sg = sign === -1 ? -1 : 1;
      var plusSet = {};
      plusIndices.forEach(function (idx) { plusSet[idx] = (plusSet[idx] || 0) + 1; });
      var dist = items.map(function (it, idx) {
        var h = it.q + (plusSet[idx] || 0) * sg;
        var d = 17 * h - it.semesterHours;
        return {
          subject: it.subject,
          semesterHours: it.semesterHours,
          q: it.q,
          r: it.r,
          weeklyHours: h,
          diffHours: d
        };
      });
      var posSum = 0;
      var negSum = 0;
      dist.forEach(function (x) {
        if (x.diffHours > 0) posSum += x.diffHours;
        else if (x.diffHours < 0) negSum += Math.abs(x.diffHours);
      });
      var swapCount = Math.max(posSum, negSum);
      return {
        id: 'F33_' + (sg < 0 ? 'M' : '') + plusIndices.slice().sort(function (a, b) { return a - b; }).join('_'),
        grade: g,
        semester: sem,
        creativeSlots: creativeSlots,
        sportsSlots: sportsSlots,
        subjectTargetSlots: targetSlots,
        R: R,
        swapCount: swapCount,
        posSum: posSum,
        negSum: negSum,
        tags: tags || [],
        distribution: dist,
        summaryText: dist.map(function (x) { return x.subject + x.weeklyHours; }).join(' · ')
      };
    }

    // 가능한 조합을 모두 만든다 (2026-12-10 Claude: 예전에는 나머지 있는 과목끼리만, 최대 20개만 보여 줌).
    // 남는 칸(R>0)은 어느 과목이든 +1, 모자라는 칸(R<0)은 주당 1시간 이상인 과목에서 -1.
    var allCombos = [];
    var comboSign = R >= 0 ? 1 : -1;
    var need = Math.abs(R);
    var nCk = function (n, k) {
      if (k < 0 || k > n) return 0;
      var v = 1;
      for (var t = 1; t <= k; t++) v = v * (n - k + t) / t;
      return Math.round(v);
    };
    var pool = items.map(function (_, i) { return i; }).filter(function (i) { return comboSign > 0 || items[i].q >= 1; });
    if (nCk(pool.length, need) > 20000 && comboSign > 0 && need <= nonDivIdx.length) pool = nonDivIdx.slice(); // 너무 많으면 나머지 있는 과목만
    if (R === 0) {
      allCombos.push(buildCandidate([], ['완전일치안']));
    } else if (need <= pool.length) {
      var curPick = [];
      (function dfs(start) {
        if (curPick.length === need) {
          allCombos.push(buildCandidate(curPick.slice(), [], comboSign));
          return;
        }
        for (var i = start; i < pool.length; i++) {
          curPick.push(pool[i]);
          dfs(i + 1);
          curPick.pop();
        }
      })(0);
    } else {
      // 과목 수보다 남는 칸이 많으면 나머지 큰 과목부터 돌아가며 한 칸씩 더 준다
      var sortedByR = pool.slice().sort(function (a, b) { return items[b].r - items[a].r; });
      var picks = [];
      for (var pi = 0; pi < need && sortedByR.length; pi++) picks.push(sortedByR[pi % sortedByR.length]);
      allCombos.push(buildCandidate(picks, ['교체 최소안'], comboSign));
    }

    allCombos.sort(function (a, b) { return a.swapCount - b.swapCount; });

    if (allCombos[0] && allCombos[0].tags.indexOf('교체 최소안') === -1) {
      allCombos[0].tags.push('교체 최소안');
    }

    var highHoursIdx = nonDivIdx.slice().sort(function (a, b) {
      if (items[b].semesterHours !== items[a].semesterHours) return items[b].semesterHours - items[a].semesterHours;
      return items[b].r - items[a].r;
    }).slice(0, Math.max(0, Math.min(R, nonDivIdx.length)));
    var highHoursId = 'F33_' + highHoursIdx.slice().sort(function (a, b) { return a - b; }).join('_');
    var highMatch = allCombos.find(function (c) { return c.id === highHoursId; });
    if (highMatch) {
      if (highMatch.tags.indexOf('시수 많은 순 안') === -1) highMatch.tags.push('시수 많은 순 안');
    } else if (R > 0 && R <= nonDivIdx.length) { // 남는 칸이 나머지 있는 과목 수보다 많으면 이 안은 합이 모자라므로 만들지 않음
      allCombos.push(buildCandidate(highHoursIdx, ['시수 많은 순 안']));
    }

    var prioMatch = null;
    if (prioritySubjects.length > 0 && R > 0 && R <= nonDivIdx.length) {
      var prioIdx = nonDivIdx.slice().sort(function (a, b) {
        var pa = prioritySubjects.indexOf(items[a].subject) !== -1 ? 1 : 0;
        var pb = prioritySubjects.indexOf(items[b].subject) !== -1 ? 1 : 0;
        if (pb !== pa) return pb - pa;
        return items[b].r - items[a].r;
      }).slice(0, Math.min(R, nonDivIdx.length));
      var prioId = 'F33_' + prioIdx.slice().sort(function (a, b) { return a - b; }).join('_');
      prioMatch = allCombos.find(function (c) { return c.id === prioId; });
      if (prioMatch) {
        if (prioMatch.tags.indexOf('지정 과목 우선 안') === -1) prioMatch.tags.push('지정 과목 우선 안');
      } else {
        prioMatch = buildCandidate(prioIdx, ['지정 과목 우선 안']);
        allCombos.push(prioMatch);
      }
    }

    // '가장 단순한 안'(2026-12-11 사용자 제안): 모든 과목을 감축 전 시수(÷17 반올림)로 되돌려 17주에 딱 맞추고,
    // 교과 칸과 합이 다를 때만 반올림 오차가 가장 작은 과목 몇 개만 ±1 한다 → 나중에 고칠 과목 수가 가장 적다.
    var roundW = items.map(function (it) { return it.roundW; });
    var delta = targetSlots - roundW.reduce(function (a, v) { return a + v; }, 0);
    var adjusted = [];
    var guard = 0;
    while (delta !== 0 && guard++ < 200) {
      var bestI = -1;
      var bestScore = -Infinity;
      items.forEach(function (it, i) {
        if (delta < 0 && roundW[i] <= 0) return;
        var exact = it.semesterHours / 17;
        var score = delta > 0 ? exact - roundW[i] : roundW[i] - exact; // 반올림으로 가장 손해/이득 본 과목부터
        if (adjusted.indexOf(i) !== -1) score -= 1; // 같은 과목을 두 번 바꾸는 것은 뒤로
        if (score > bestScore) { bestScore = score; bestI = i; }
      });
      if (bestI < 0) break;
      roundW[bestI] += delta > 0 ? 1 : -1;
      adjusted.push(bestI);
      delta += delta > 0 ? -1 : 1;
    }
    var roundDist = items.map(function (it, i) {
      return { subject: it.subject, semesterHours: it.semesterHours, q: it.q, r: it.r, weeklyHours: roundW[i], diffHours: 17 * roundW[i] - it.semesterHours };
    });
    var rPos = 0;
    var rNeg = 0;
    roundDist.forEach(function (x) { if (x.diffHours > 0) rPos += x.diffHours; else rNeg -= x.diffHours; });
    var roundKey = roundDist.map(function (x) { return x.weeklyHours; }).join(',');
    var roundCand = allCombos.find(function (c) { return c.distribution.map(function (x) { return x.weeklyHours; }).join(',') === roundKey; });
    if (!roundCand) {
      roundCand = {
        id: 'F33_ROUND_' + roundKey.replace(/,/g, '_'),
        grade: g, semester: sem, creativeSlots: creativeSlots, sportsSlots: sportsSlots, subjectTargetSlots: targetSlots, R: R,
        swapCount: Math.max(rPos, rNeg), posSum: rPos, negSum: rNeg, tags: [], distribution: roundDist,
        summaryText: roundDist.map(function (x) { return x.subject + x.weeklyHours; }).join(' · ')
      };
      allCombos.push(roundCand);
    }
    roundCand.tags.unshift('가장 단순: 감축 전 시수 기준');
    roundCand.isRoundBase = true;
    roundCand.adjustedSubjects = adjusted.map(function (i) { return items[i].subject; })
      .filter(function (v, i2, arr) { return arr.indexOf(v) === i2; });
    allCombos = [roundCand].concat(allCombos.filter(function (c) { return c !== roundCand; }));

    var top20 = allCombos.slice(0, 5000); // 화면에서 20개씩 더 보기로 모두 볼 수 있게 전부 돌려준다
    [highMatch, prioMatch].forEach(function (extra) {
      if (extra && !top20.some(function (x) { return x.id === extra.id; })) {
        top20.push(extra);
      }
    });

    return {
      ok: true,
      grade: g,
      semester: sem,
      creativeSlots: creativeSlots,
      sportsSlots: sportsSlots,
      subjectTargetSlots: targetSlots,
      R: R,
      sumQ: sumQ,
      roundSum: items.reduce(function (a, it) { return a + it.roundW; }, 0),
      roundAdjusted: roundCand.adjustedSubjects,
      totalCombos: allCombos.length,
      items: items,
      candidates: top20
    };
  }

  function normSubj(s, curRows) {
    return (Shared && Shared.normalizeSubjectName)
      ? Shared.normalizeSubjectName(s, curRows)
      : String(s || '').trim().replace(/[\u00B7\u2219\uFF65\u2022\u2027\u318D]/g, '·').replace(/\s+/g, '');
  }

  /**
   * 교사 담당 과목 배열 정규화 (다중 과목 구분자: 쉼표·줄바꿈만 허용, 가운뎃점·공백 쪼개지 않음)
   */
  function getTeacherSubjects(teacher, curRows) {
    if (!teacher) return [];
    var rawList = Array.isArray(teacher.subjects) && teacher.subjects.length
      ? teacher.subjects
      : [String(teacher.subject || '')];
    var out = [];
    rawList.forEach(function (item) {
      String(item || '').split(/[,\n\r/]+/).forEach(function (s) {
        var clean = normSubj(s, curRows);
        if (clean && out.indexOf(clean) === -1) out.push(clean);
      });
    });
    return out;
  }

  /**
   * 같은 이름 교사 합치기 (과목·담임·스클·불가시간 병합 + 배정 ID 이관)
   */
  function mergeDuplicateTeachersByName(teachers, assignments, targetName) {
    var list = (teachers || []).map(function (t) { return Shared.clone(t); });
    var assigns = (assignments || []).map(function (a) { return Shared.clone(a); });
    var byName = {};
    var kept = [];
    var idRedirect = {};
    var mergedCount = 0;

    list.forEach(function (t) {
      var nameKey = String(t.name || '').trim();
      if (!nameKey || (targetName && nameKey !== String(targetName).trim())) {
        kept.push(t);
        return;
      }
      if (!byName[nameKey]) {
        t.subjects = getTeacherSubjects(t);
        t.subject = t.subjects.join('/');
        byName[nameKey] = t;
        kept.push(t);
      } else {
        var primary = byName[nameKey];
        var extraSubjs = getTeacherSubjects(t);
        var pSubjs = getTeacherSubjects(primary);
        extraSubjs.forEach(function (s) {
          if (pSubjs.indexOf(s) === -1) pSubjs.push(s);
        });
        primary.subjects = pSubjs;
        primary.subject = pSubjs.join('/');
        if (!primary.homeroomClassId && t.homeroomClassId) primary.homeroomClassId = t.homeroomClassId;
        if (t.isSportsTeacher) primary.isSportsTeacher = true;
        var u1 = Array.isArray(primary.unavailableSlots) ? primary.unavailableSlots.slice() : [];
        var u2 = Array.isArray(t.unavailableSlots) ? t.unavailableSlots : [];
        u2.forEach(function (u) { if (u && u1.indexOf(u) === -1) u1.push(u); });
        primary.unavailableSlots = u1;
        idRedirect[t.id] = primary.id;
        mergedCount += 1;
      }
    });

    if (mergedCount > 0) {
      assigns.forEach(function (a) {
        if (a.teacherId && idRedirect[a.teacherId]) a.teacherId = idRedirect[a.teacherId];
      });
    }
    return {
      teachers: kept,
      assignments: assigns,
      mergedCount: mergedCount,
      idRedirect: idRedirect
    };
  }

  /**
   * ③ 과목별 교사 수 집계 (교사 0명 과목 경고 포함)
   */
  function summarizeTeachersBySubject(teachers, curriculumRows) {
    var subjSet = {};
    var order = [];
    function ensureSubj(s) {
      var k = normSubj(s);
      if (!k || k === '창체' || k === '담임' || k.indexOf('스포츠') !== -1 || k.indexOf('창체') !== -1) return;
      if (!subjSet[k]) {
        subjSet[k] = { subject: k, teacherCount: 0, teacherIds: [], teacherNames: [] };
        order.push(k);
      }
    }
    (curriculumRows || []).forEach(function (r) {
      if (r.category === '창체') return;
      ensureSubj(r.department || r.subject);
    });
    (teachers || []).forEach(function (t) {
      if (t && t.isActive === false) return;
      getTeacherSubjects(t).forEach(function (s) {
        var nk = normSubj(s);
        ensureSubj(nk);
        var entry = subjSet[nk];
        if (entry && entry.teacherIds.indexOf(t.id) === -1) {
          entry.teacherIds.push(t.id);
          entry.teacherNames.push(t.name);
          entry.teacherCount += 1;
        }
      });
    });
    return order.map(function (k) {
      var row = subjSet[k];
      row.zeroWarning = row.teacherCount === 0;
      return row;
    });
  }

  /**
   * ④ 과목별 총 수요(② 배분안 정수 기준), 평균 시수(소수 1자리), 교사별 예상 기준시수 계산
   */
  function calculateSubjectDemandAndAverages(state, semester) {
    var sem = Number(semester || (state && state.settings && state.settings.activeSemester) || 1);
    var curRows = (state && state.curriculum) || [];
    var teachers = ((state && state.teachers) || []).filter(function (t) { return t && t.isActive !== false; });
    var classes = (state && state.classes) || [];
    var classCounts = { 1: 0, 2: 0, 3: 0 };
    classes.forEach(function (c) {
      var g = Number(c.grade);
      if (g >= 1 && g <= 3) classCounts[g] = (classCounts[g] || 0) + 1;
    });
    if (!classes.length && state && state.settings && state.settings.classCounts) {
      classCounts = state.settings.classCounts;
    }

    var gfMap = (state && state.settings && state.settings.gradeFixedSlots) || {};
    var demandByDept = {};
    var deptOrder = [];

    [1, 2, 3].forEach(function (g) {
      var clsCnt = Number(classCounts[g]) || 0;
      if (clsCnt <= 0) return;
      var distArr = state && state.settings && state.settings['fixed33_dist_' + g + '_' + sem];
      var distLookup = {};
      if (Array.isArray(distArr)) {
        distArr.forEach(function (d) { if (d && d.subject) distLookup[normSubj(d.subject)] = Number(d.weeklyHours); });
      }
      curRows.filter(function (r) {
        return Number(r.grade) === g && Number(r.semester) === sem &&
          r.category !== '창체' &&
          String(r.subject || '').indexOf('스포츠') === -1 &&
          String(r.subject || '').indexOf('창체') === -1;
      }).forEach(function (r) {
        var subjName = normSubj(r.subject);
        var dept = normSubj(r.department || subjName);
        if (!dept || dept === '담임' || dept === '창체') return;
        var w = distLookup[subjName] !== undefined
          ? distLookup[subjName]
          : Math.round(Number(r.weeklyHours) || (Number(r.semesterHours || 0) / 17));
        if (w <= 0) return;
        if (!demandByDept[dept]) {
          demandByDept[dept] = { subject: dept, totalDemand: 0, byGrade: { 1: 0, 2: 0, 3: 0 }, classesPerGrade: classCounts };
          deptOrder.push(dept);
        }
        var add = w * clsCnt;
        demandByDept[dept].totalDemand += add;
        demandByDept[dept].byGrade[g] += add;
      });
    });

    var summaryList = summarizeTeachersBySubject(teachers, curRows);
    var summaryMap = {};
    summaryList.forEach(function (s) { summaryMap[s.subject] = s; });

    var subjectAverages = deptOrder.map(function (dept) {
      var dObj = demandByDept[dept];
      var tInfo = summaryMap[dept] || { teacherCount: 0, teacherIds: [], teacherNames: [] };
      var cnt = tInfo.teacherCount;
      var avg = cnt > 0 ? Math.round((dObj.totalDemand / cnt) * 10) / 10 : 0;
      return {
        subject: dept,
        totalDemand: dObj.totalDemand,
        byGrade: dObj.byGrade,
        teacherCount: cnt,
        teacherIds: tInfo.teacherIds,
        teacherNames: tInfo.teacherNames,
        avgHours: avg,
        isSingleTeacher: cnt === 1,
        zeroWarning: cnt === 0
      };
    });

    var avgMap = {};
    subjectAverages.forEach(function (sa) { avgMap[sa.subject] = sa; });

    // 스클 담당 교사별 스클 반 수 계산
    var totalSportsHours = 0;
    [1, 2, 3].forEach(function (g) {
      var clsCnt = Number(classCounts[g]) || 0;
      var gf = gfMap[g + '-' + sem] || { creativeSlots: 2, sportsSlots: (g === 1 && sem === 1 ? 0 : 1) };
      totalSportsHours += clsCnt * (Number(gf.sportsSlots) || 0);
    });
    var sportsTeachers = teachers.filter(function (t) { return t.isSportsTeacher; });

    var teacherExpected = teachers.map(function (t) {
      var subjs = getTeacherSubjects(t);
      var subjAvgSum = 0;
      var parts = [];
      subjs.forEach(function (s) {
        var sa = avgMap[s];
        var val = sa ? sa.avgHours : 0;
        subjAvgSum += val;
        parts.push(s + ' ' + val);
      });
      var creativeH = 0;
      if (t.homeroomClassId) {
        var hrG = Number(String(t.homeroomClassId).split('-')[0]) || 1;
        var gf = gfMap[hrG + '-' + sem] || { creativeSlots: 2 };
        creativeH = Number(gf.creativeSlots) || 2;
        parts.push('창체 ' + creativeH);
      }
      var sportsH = 0;
      if (t.isSportsTeacher && sportsTeachers.length > 0) {
        sportsH = Math.round((totalSportsHours / sportsTeachers.length) * 10) / 10;
        if (sportsH > 0) parts.push('스클 ' + sportsH);
      }
      var expectedTotal = Math.round((subjAvgSum + creativeH + sportsH) * 10) / 10;
      return {
        teacherId: t.id,
        name: t.name,
        subjects: subjs,
        expectedSubjectHours: Math.round(subjAvgSum * 10) / 10,
        creativeHours: creativeH,
        sportsHours: sportsH,
        expectedTotal: expectedTotal,
        breakdownText: parts.join(' + ') + ' = ' + expectedTotal
      };
    });

    return {
      semester: sem,
      subjectAverages: subjectAverages,
      teacherExpected: teacherExpected
    };
  }

  /**
   * ⑥ 교사별 실제 기준시수 + 항목 내역 + 평균 대비 차이 계산 (읽기 전용 · 과목 수업 시수 기준)
   */
  function computeTeacherActualHoursBreakdown(state, teacherId, semester) {
    var sem = Number(semester || (state && state.settings && state.settings.activeSemester) || 1);
    var teachers = (state && state.teachers) || [];
    var subjSum = summarizeTeachersBySubject(teachers, (state && state.curriculum) || []);
    var soleSubjMap = {};
    subjSum.forEach(function (s) {
      if (s.teacherCount === 1 && s.teacherIds[0]) {
        soleSubjMap[s.subject] = s.teacherIds[0];
      }
    });

    var assigns = ((state && state.assignments) || []).filter(function (a) {
      if (a.semester && Number(a.semester) !== sem) return false;
      if (a.teacherId === teacherId) return true;
      // 1인 과목은 미배정/공란 상태여도 해당 교사 자동 O로 집계
      var dept = normSubj(a.department || a.subject);
      return Boolean(dept && soleSubjMap[dept] === teacherId && !a.teacherId);
    });

    var subjByDept = {};
    var topicHours = 0;
    var schoolAutoHours = 0;
    var creativeHours = 0;
    var sportsHours = 0;
    var total = 0;

    assigns.forEach(function (a) {
      var w = Number(a.weeklyHours) || 0;
      total += w;
      if (a.subject === '창체(고정)' || (a.category === '창체' && String(a.subject).indexOf('창체') !== -1)) {
        creativeHours += w;
      } else if (a.subject === '스포츠클럽' || String(a.subject).indexOf('스포츠') !== -1) {
        sportsHours += w;
      } else if (a.category === '자유학기' || String(a.subject).indexOf('주제선택') !== -1) {
        topicHours += w;
      } else if (a.category === '학교자율') {
        schoolAutoHours += w;
      } else {
        var sKey = normSubj(a.subject) || '교과';
        subjByDept[sKey] = (subjByDept[sKey] || 0) + w;
      }
    });

    var subjectOnlyHours = Object.keys(subjByDept).reduce(function (s, k) { return s + subjByDept[k]; }, 0);
    var actualSubjectTotal = subjectOnlyHours + topicHours + schoolAutoHours;

    var parts = [];
    Object.keys(subjByDept).forEach(function (k) { parts.push(k + ' ' + subjByDept[k]); });
    if (topicHours > 0) parts.push('주제선택 ' + topicHours);
    if (schoolAutoHours > 0) parts.push('학교자율 ' + schoolAutoHours);
    if (creativeHours > 0) parts.push('창체 ' + creativeHours);
    if (sportsHours > 0) parts.push('스클 ' + sportsHours);

    // 평균 비교는 과목 수업 시수 기준 (예상 과목 시수 vs 실제 과목 시수)
    var avgInfo = calculateSubjectDemandAndAverages(state, sem);
    var expObj = avgInfo.teacherExpected.find(function (e) { return e.teacherId === teacherId; });
    var expectedSubject = expObj ? expObj.expectedSubjectHours : null;
    var expectedTotal = expObj ? expObj.expectedTotal : total;
    var diffFromAvg = expectedSubject !== null
      ? Math.round((actualSubjectTotal - expectedSubject) * 10) / 10
      : 0;
    var diffLabel = '';
    if (expectedSubject !== null) {
      diffLabel = diffFromAvg === 0 ? '평균과 같음' : ((diffFromAvg > 0 ? '+' : '') + diffFromAvg);
    }

    return {
      teacherId: teacherId,
      semester: sem,
      total: total,
      actualSubjectTotal: actualSubjectTotal,
      expectedSubjectHours: expectedSubject !== null ? expectedSubject : actualSubjectTotal,
      expectedTotal: expectedTotal,
      diffFromAvg: diffFromAvg,
      diffLabel: diffLabel,
      breakdownText: parts.length ? (parts.join(' + ') + ' = ' + total) : '0',
      items: {
        subjectHours: subjectOnlyHours,
        topicChoiceHours: topicHours,
        schoolAutoHours: schoolAutoHours,
        creativeHours: creativeHours,
        sportsHours: sportsHours
      }
    };
  }

  // ===== 15장: 5단계 교체 분류 · 연쇄 교체 · 보강 제안 · 시수 대차 · 트랜잭션 검증 =====

  function buildTeacherBusyIndex(dayCellsByDate) {
    var idx = {};
    Object.keys(dayCellsByDate || {}).forEach(function (dStr) {
      var dayMap = dayCellsByDate[dStr] || {};
      Object.keys(dayMap).forEach(function (k) {
        var c = dayMap[k];
        if (!c || !c.teacherId || c.teacherId === 'NONE') return;
        if (!idx[c.teacherId]) idx[c.teacherId] = {};
        if (!idx[c.teacherId][dStr]) idx[c.teacherId][dStr] = {};
        var p = Number(c.period);
        if (!idx[c.teacherId][dStr][p]) idx[c.teacherId][dStr][p] = [];
        idx[c.teacherId][dStr][p].push(c);
      });
    });
    return idx;
  }

  function getTeacherDisplayName(state, teacherId) {
    var list = (state && state.teachers) || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === teacherId) return list[i].name || teacherId;
    }
    return teacherId || '미정';
  }

  function countTeacherSubstitutes(state, teacherId, refDateStr) {
    var weekCount = 0;
    var monthCount = 0;
    var monthPrefix = String(refDateStr || '').slice(0, 7);
    var refDt = refDateStr ? new Date(refDateStr + 'T00:00:00Z').getTime() : 0;
    ((state && state.changes) || []).forEach(function (ch) {
      if (ch.status === 'cancelled' || ch.status === 'rejected' || ch.status === 'expired') return;
      if (ch.type !== 'substitute') return;
      (ch.items || []).forEach(function (it) {
        if (it.teacherId !== teacherId) return;
        if (monthPrefix && String(it.date || '').slice(0, 7) === monthPrefix) monthCount++;
        if (refDt && it.date) {
          var diffDays = Math.abs((new Date(it.date + 'T00:00:00Z').getTime() - refDt) / 86400000);
          if (diffDays <= 6) weekCount++;
        }
      });
    });
    return { weekCount: weekCount, monthCount: monthCount };
  }

  function findSubstituteForSlot(state, dateStr, period, classId, missingSubject, busyIdx, excludeTeacherIds) {
    var dow = Shared.getDayOfWeekKorean(dateStr);
    var excl = {};
    (excludeTeacherIds || []).forEach(function (id) { if (id) excl[id] = true; });
    var settings = (state && state.settings) || {};
    var maxWk = Number(settings.maxWeeklySubs) || 3;
    var maxMo = Number(settings.maxMonthlySubs) || 10;
    var missNorm = normSubj(missingSubject, state && state.curriculum);
    var gradeStr = String(classId || '').split('-')[0];

    var cands = [];
    ((state && state.teachers) || []).forEach(function (t) {
      if (!t || t.isActive === false || excl[t.id]) return;
      if (isTeacherUnavailable(t, dow, period)) return;
      var busyList = busyIdx && busyIdx[t.id] && busyIdx[t.id][dateStr] && busyIdx[t.id][dateStr][Number(period)];
      if (busyList && busyList.length > 0) return;

      var subCnt = countTeacherSubstitutes(state, t.id, dateStr);
      if (subCnt.weekCount >= maxWk || subCnt.monthCount >= maxMo) return;

      var tSubjs = getTeacherSubjects(t, state && state.curriculum);
      var sameSubject = Boolean(missNorm && tSubjs.some(function (s) { return s === missNorm; }));
      var sameGradeHomeroom = Boolean(t.homeroomClassId && String(t.homeroomClassId).split('-')[0] === gradeStr);
      var prio = sameSubject ? 0 : (sameGradeHomeroom ? 1 : 2);
      cands.push({
        teacherId: t.id,
        teacherName: t.name || t.id,
        subject: t.subject || '',
        sameSubject: sameSubject,
        priority: prio,
        priorityLabel: sameSubject ? '같은 교과' : (sameGradeHomeroom ? '같은 학년 담임' : '빈 교사'),
        weekSubCount: subCnt.weekCount,
        ledgerDelta: sameSubject ? 0 : -1
      });
    });

    cands.sort(function (a, b) {
      if (a.priority !== b.priority) return a.priority - b.priority;
      if (a.weekSubCount !== b.weekSubCount) return a.weekSubCount - b.weekSubCount;
      return String(a.teacherName).localeCompare(String(b.teacherName));
    });
    return cands;
  }

  function makeSwapChangeObj(srcCell, srcDate, srcPeriod, tgtCell, tgtDate, tgtPeriod, classId, reason) {
    return {
      type: 'swap',
      reasonType: 'swap',
      reason: reason || (srcDate === tgtDate ? '당일 맞교환' : '다른 날 맞교환'),
      requesterId: srcCell.teacherId,
      partnerId: tgtCell.teacherId,
      items: [
        { date: srcDate, period: Number(srcPeriod), classId: classId, assignId: tgtCell.assignId, teacherId: tgtCell.teacherId, subject: tgtCell.subject },
        { date: tgtDate, period: Number(tgtPeriod), classId: classId, assignId: srcCell.assignId, teacherId: srcCell.teacherId, subject: srcCell.subject }
      ]
    };
  }

  function findSimplePartnerSwapsInClass(state, cache, busyIdx, conflictCell, conflictDate, conflictPeriod, forbiddenSlotKeys, forbiddenTeachersAtSlot, dayPeriods, teacherMap) {
    var cClass = conflictCell.classId;
    var cDow = Shared.getDayOfWeekKorean(conflictDate);
    var out = [];
    for (var di = 0; di < cache.dateList.length; di++) {
      var dInfo = cache.dateList[di];
      var d2 = dInfo.dateStr;
      var dow2 = dInfo.dayOfWeek;
      var maxP = Number(dayPeriods[dow2]) || 7;
      for (var p2 = 1; p2 <= maxP; p2++) {
        if (d2 === conflictDate && p2 === Number(conflictPeriod)) continue;
        var sk2 = d2 + '__' + cClass + '__' + p2;
        if (forbiddenSlotKeys[sk2]) continue;
        if (isSlotFixedByPolicy(state, d2, p2, cClass)) continue;
        var cell2 = cache.dayCellsByDate[d2] && cache.dayCellsByDate[d2][cClass + '__' + p2];
        if (!cell2 || cell2.locked || cell2.teacherId === conflictCell.teacherId) continue;
        if (isTeacherUnavailable(teacherMap[conflictCell.teacherId], dow2, p2)) continue;
        if (isTeacherUnavailable(teacherMap[cell2.teacherId], cDow, conflictPeriod)) continue;

        // cell2 교사가 (conflictDate, conflictPeriod)에 다른 반 수업이 없어야 함
        var c2Busy = busyIdx[cell2.teacherId] && busyIdx[cell2.teacherId][conflictDate] && busyIdx[cell2.teacherId][conflictDate][Number(conflictPeriod)];
        if (c2Busy && c2Busy.length > 0) continue;
        // conflictCell 교사가 (d2, p2)에 다른 반 수업이 없어야 함
        var c1Busy = busyIdx[conflictCell.teacherId] && busyIdx[conflictCell.teacherId][d2] && busyIdx[conflictCell.teacherId][d2][p2];
        if (c1Busy && c1Busy.length > 0) continue;
        // 금지 교사-시간 조합 회피 (A↔B와 재충돌 방지)
        if (forbiddenTeachersAtSlot && forbiddenTeachersAtSlot[conflictCell.teacherId + '__' + d2 + '__' + p2]) continue;
        if (forbiddenTeachersAtSlot && forbiddenTeachersAtSlot[cell2.teacherId + '__' + conflictDate + '__' + Number(conflictPeriod)]) continue;

        out.push({
          date1: conflictDate, period1: Number(conflictPeriod), cell1: conflictCell,
          date2: d2, period2: p2, cell2: cell2, classId: cClass,
          isSameDay: d2 === conflictDate
        });
        if (out.length >= 6) return out;
      }
    }
    return out;
  }

  function findChainSwapsForPair(state, cache, busyIdx, sourceDate, sourcePeriod, targetDate, targetPeriod, classId, sourceCell, targetCell, options) {
    var opts = options || {};
    var maxDepth = Math.min(3, Math.max(2, Number(opts.maxDepth) || 2));
    var dayPeriods = (state.settings && state.settings.dayPeriods) || DEFAULT_DAY_PERIODS;
    var teacherMap = {};
    ((state && state.teachers) || []).forEach(function (t) { teacherMap[t.id] = t; });

    var bBusyAtA = ((busyIdx[targetCell.teacherId] && busyIdx[targetCell.teacherId][sourceDate] && busyIdx[targetCell.teacherId][sourceDate][Number(sourcePeriod)]) || [])
      .filter(function (x) { return x.classId !== classId; });
    var aBusyAtB = ((busyIdx[sourceCell.teacherId] && busyIdx[sourceCell.teacherId][targetDate] && busyIdx[sourceCell.teacherId][targetDate][Number(targetPeriod)]) || [])
      .filter(function (x) { return x.classId !== classId; });

    var forbiddenSlots = {};
    forbiddenSlots[sourceDate + '__' + classId + '__' + Number(sourcePeriod)] = true;
    forbiddenSlots[targetDate + '__' + classId + '__' + Number(targetPeriod)] = true;

    // A↔B 교체 후 A교사는 (targetDate,targetPeriod), B교사는 (sourceDate,sourcePeriod)에 배치됨
    var forbidTS = {};
    forbidTS[sourceCell.teacherId + '__' + targetDate + '__' + Number(targetPeriod)] = true;
    forbidTS[targetCell.teacherId + '__' + sourceDate + '__' + Number(sourcePeriod)] = true;

    var bundles = [];
    function buildBundle(extraSwaps) {
      var swaps = [{
        date1: sourceDate, period1: Number(sourcePeriod), cell1: sourceCell,
        date2: targetDate, period2: Number(targetPeriod), cell2: targetCell, classId: classId,
        isSameDay: sourceDate === targetDate
      }].concat(extraSwaps);

      var sameDayCnt = swaps.filter(function (s) { return s.isSameDay; }).length;
      var docCnt = swaps.length - sameDayCnt;
      var tSet = {};
      var descParts = [];
      var changes = [];
      swaps.forEach(function (s) {
        tSet[s.cell1.teacherId] = true;
        tSet[s.cell2.teacherId] = true;
        var n1 = getTeacherDisplayName(state, s.cell1.teacherId);
        var n2 = getTeacherDisplayName(state, s.cell2.teacherId);
        descParts.push(s.classId + ' ' + s.date1 + '(' + s.period1 + '교시 ' + n1 + '·' + s.cell1.subject + ') ↔ ' + s.date2 + '(' + s.period2 + '교시 ' + n2 + '·' + s.cell2.subject + ')');
        changes.push(makeSwapChangeObj(s.cell1, s.date1, s.period1, s.cell2, s.date2, s.period2, s.classId, '연쇄 교체(' + swaps.length + '건)'));
      });
      return {
        swapCount: swaps.length,
        sameDayCount: sameDayCnt,
        docCount: docCnt,
        teacherCount: Object.keys(tSet).length,
        closestDate: targetDate,
        summaryText: descParts.join(' + '),
        swaps: swaps,
        changes: changes
      };
    }

    // 경우 1: B교사가 A시간에 다른 반 수업 c를 하고 있고, A교사는 B시간에 비어 있음
    if (bBusyAtA.length === 1 && aBusyAtB.length === 0) {
      var cMoves = findSimplePartnerSwapsInClass(state, cache, busyIdx, bBusyAtA[0], sourceDate, sourcePeriod, forbiddenSlots, forbidTS, dayPeriods, teacherMap);
      cMoves.forEach(function (mv) { bundles.push(buildBundle([mv])); });
    }
    // 경우 2: A교사가 B시간에 다른 반 수업 d를 하고 있고, B교사는 A시간에 비어 있음
    if (aBusyAtB.length === 1 && bBusyAtA.length === 0) {
      var dMoves = findSimplePartnerSwapsInClass(state, cache, busyIdx, aBusyAtB[0], targetDate, targetPeriod, forbiddenSlots, forbidTS, dayPeriods, teacherMap);
      dMoves.forEach(function (mv) { bundles.push(buildBundle([mv])); });
    }
    // 경우 3: 양쪽 다 충돌 (깊이 3 이상일 때만)
    if (maxDepth >= 3 && bBusyAtA.length === 1 && aBusyAtB.length === 1) {
      var cList = findSimplePartnerSwapsInClass(state, cache, busyIdx, bBusyAtA[0], sourceDate, sourcePeriod, forbiddenSlots, forbidTS, dayPeriods, teacherMap);
      for (var ci = 0; ci < cList.length; ci++) {
        var cm = cList[ci];
        var forbid2 = Object.assign({}, forbiddenSlots);
        forbid2[cm.date1 + '__' + cm.classId + '__' + cm.period1] = true;
        forbid2[cm.date2 + '__' + cm.classId + '__' + cm.period2] = true;
        var forbidTS2 = Object.assign({}, forbidTS);
        forbidTS2[cm.cell1.teacherId + '__' + cm.date2 + '__' + cm.period2] = true;
        forbidTS2[cm.cell2.teacherId + '__' + cm.date1 + '__' + cm.period1] = true;
        var dList = findSimplePartnerSwapsInClass(state, cache, busyIdx, aBusyAtB[0], targetDate, targetPeriod, forbid2, forbidTS2, dayPeriods, teacherMap);
        for (var di2 = 0; di2 < dList.length; di2++) {
          bundles.push(buildBundle([cm, dList[di2]]));
          if (bundles.length >= 12) break;
        }
        if (bundles.length >= 12) break;
      }
    }

    bundles.sort(function (a, b) {
      if (a.swapCount !== b.swapCount) return a.swapCount - b.swapCount;
      if (a.sameDayCount !== b.sameDayCount) return b.sameDayCount - a.sameDayCount;
      if (a.teacherCount !== b.teacherCount) return a.teacherCount - b.teacherCount;
      return a.closestDate < b.closestDate ? -1 : (a.closestDate > b.closestDate ? 1 : 0);
    });
    return {
      best: bundles[0] || null,
      alternatives: bundles.slice(1, 4),
      bundles: bundles
    };
  }

  /**
   * 15-3: 단일 칸 5단계 분류 (불가 -> 맞교환 -> 연쇄 -> 보강 -> 충돌)
   */
  function classifySwapSlot(state, cache, busyIdx, sourceDate, sourcePeriod, targetDate, targetPeriod, classId, options) {
    var opts = options || {};
    var reasons = [];
    var holidayName = Shared.getHolidayName ? Shared.getHolidayName(targetDate, state && state.settings) : '';
    if (holidayName) {
      return { grade: 'blocked', badge: '⛔ 불가', reason: '공휴일(' + holidayName + ')', reasons: ['공휴일(' + holidayName + ')'] };
    }
    var exam = ((state && state.exams) || []).find(function (ex) { return ex && ex.date === targetDate; });
    if (exam) {
      return { grade: 'blocked', badge: '⛔ 불가', reason: '시험일(' + (exam.subject || '정기고사') + ')', reasons: ['시험일'] };
    }
    if (opts.todayStr && targetDate < opts.todayStr) {
      return { grade: 'blocked', badge: '⛔ 불가', reason: '과거 날짜', reasons: ['과거 날짜'] };
    }
    if (opts.nowIso && Shared.computeExpiresAt && opts.nowIso > Shared.computeExpiresAt(targetDate, targetPeriod, state && state.settings)) {
      return { grade: 'blocked', badge: '⛔ 불가', reason: '시작 20분 전 경과', reasons: ['시작 20분 전 경과'] };
    }
    var dayPeriods = (state.settings && state.settings.dayPeriods) || DEFAULT_DAY_PERIODS;
    var targetDow = Shared.getDayOfWeekKorean(targetDate);
    var sourceDow = Shared.getDayOfWeekKorean(sourceDate);
    if (Number(targetPeriod) > (Number(dayPeriods[targetDow]) || 7)) {
      return { grade: 'blocked', badge: '⛔ 불가', reason: '운영 안 함(' + dayPeriods[targetDow] + '교시 운영)', reasons: ['단축 운영일'] };
    }
    if (targetDate === sourceDate && Number(targetPeriod) === Number(sourcePeriod)) {
      return { grade: 'blocked', badge: '⛔ 불가', reason: '기준 수업과 동일', reasons: ['기준 수업'] };
    }

    var sourceCell = cache.dayCellsByDate[sourceDate] && cache.dayCellsByDate[sourceDate][classId + '__' + Number(sourcePeriod)];
    var targetCell = cache.dayCellsByDate[targetDate] && cache.dayCellsByDate[targetDate][classId + '__' + Number(targetPeriod)];
    if (!sourceCell || !targetCell) {
      return { grade: 'blocked', badge: '⛔ 불가', reason: '수업 없음', reasons: ['수업 없음'] };
    }
    var teacherMap = {};
    ((state && state.teachers) || []).forEach(function (t) { teacherMap[t.id] = t; });
    if (isTeacherPinned(teacherMap[sourceCell.teacherId], sourceDow, sourcePeriod)) {
      var pReasonA = pinnedBlockReason(teacherMap[sourceCell.teacherId], sourceDow, sourcePeriod);
      return { grade: 'blocked', badge: '⛔ 불가', reason: pReasonA, reasons: [pReasonA] };
    }
    if (isTeacherPinned(teacherMap[targetCell.teacherId], targetDow, targetPeriod)) {
      var pReasonB = pinnedBlockReason(teacherMap[targetCell.teacherId], targetDow, targetPeriod);
      return { grade: 'blocked', badge: '⛔ 불가', reason: pReasonB, reasons: [pReasonB] };
    }
    if (targetCell.locked || isSlotFixedByPolicy(state, targetDate, targetPeriod, classId)) {
      return { grade: 'blocked', badge: '⛔ 불가', reason: '고정 블록(교체 불가)', reasons: ['고정 블록'] };
    }
    if (targetCell.teacherId === sourceCell.teacherId) {
      return { grade: 'blocked', badge: '⛔ 불가', reason: '동일 교사 수업', reasons: ['동일 교사'] };
    }

    var aName = getTeacherDisplayName(state, sourceCell.teacherId);
    var bName = getTeacherDisplayName(state, targetCell.teacherId);
    if (isTeacherUnavailable(teacherMap[sourceCell.teacherId], targetDow, targetPeriod)) {
      return { grade: 'blocked', badge: '⛔ 불가', reason: aName + ' 출강 불가일', reasons: [aName + ' 출강 불가일'] };
    }
    if (isTeacherUnavailable(teacherMap[targetCell.teacherId], sourceDow, sourcePeriod)) {
      return { grade: 'blocked', badge: '⛔ 불가', reason: bName + ' 출강 불가일', reasons: [bName + ' 출강 불가일'] };
    }

    // 데이터 오류(기존 중복 배정) 체크
    var bDupAtA = ((busyIdx[targetCell.teacherId] && busyIdx[targetCell.teacherId][sourceDate] && busyIdx[targetCell.teacherId][sourceDate][Number(sourcePeriod)]) || []);
    if (bDupAtA.length > 1) {
      var msgDup = sourceDate.slice(5).replace('-', '/') + ' ' + sourcePeriod + '교시: ' + bName + ' 선생님이 ' + bDupAtA.map(function (x) { return x.classId; }).join('과 ') + '에 동시에 배정되어 있습니다. 시간표를 먼저 고쳐 주세요.';
      return { grade: 'blocked', badge: '⛔ 데이터 오류', reason: msgDup, reasons: [msgDup], isDataError: true };
    }

    // 2) 맞교환 가능 검사
    var directCand = makeSwapChangeObj(sourceCell, sourceDate, sourcePeriod, targetCell, targetDate, targetPeriod, classId);
    var valRes = Shared.validateChange(state, directCand);
    if (valRes.ok) {
      var isSame = targetDate === sourceDate;
      return {
        grade: 'swap',
        badge: isSame ? '✅ 당일 맞교환' : '✅ 다른 날 맞교환',
        isSameDay: isSame,
        reason: isSame ? '당일 교체 가능' : '다른 날 교체 가능(문서 필요)',
        reasons: [],
        change: directCand,
        targetCell: targetCell,
        docCount: isSame ? 0 : 1
      };
    }
    reasons = valRes.errors.slice();

    // 3) 연쇄 교체 가능 검사
    var chainRes = findChainSwapsForPair(state, cache, busyIdx, sourceDate, sourcePeriod, targetDate, targetPeriod, classId, sourceCell, targetCell, opts);
    if (chainRes.best) {
      return {
        grade: 'chain',
        badge: '🔗 연쇄 ' + chainRes.best.swapCount + '건',
        reason: '연쇄 교체(' + chainRes.best.swapCount + '건)로 가능',
        reasons: reasons,
        bestBundle: chainRes.best,
        alternatives: chainRes.alternatives,
        targetCell: targetCell,
        docCount: chainRes.best.docCount
      };
    }

    // 4) 보강으로 가능 검사 (한쪽 교사만 충돌하는 경우)
    var bBusy = bDupAtA.filter(function (x) { return x.classId !== classId; });
    var aBusy = ((busyIdx[sourceCell.teacherId] && busyIdx[sourceCell.teacherId][targetDate] && busyIdx[sourceCell.teacherId][targetDate][Number(targetPeriod)]) || [])
      .filter(function (x) { return x.classId !== classId; });
    if ((aBusy.length > 0) !== (bBusy.length > 0)) {
      var subDate = aBusy.length > 0 ? targetDate : sourceDate;
      var subPeriod = aBusy.length > 0 ? Number(targetPeriod) : Number(sourcePeriod);
      var subSubj = aBusy.length > 0 ? sourceCell.subject : targetCell.subject;
      var subs = findSubstituteForSlot(state, subDate, subPeriod, classId, subSubj, busyIdx, [sourceCell.teacherId, targetCell.teacherId]);
      if (subs.length > 0) {
        return {
          grade: 'substitute',
          badge: '🧑‍🏫 보강 필요',
          reason: '대체 교사 ' + subs[0].teacherName + '(' + subs[0].priorityLabel + ') 보강으로 가능',
          reasons: reasons,
          substitute: subs[0],
          substitutes: subs.slice(0, 5),
          subDate: subDate,
          subPeriod: subPeriod,
          subSubject: subSubj,
          ledgerDelta: subs[0].ledgerDelta,
          targetCell: targetCell,
          docCount: 1
        };
      }
    }

    // 5) 교사 일정 충돌
    return {
      grade: 'conflict',
      badge: '⚠️ 충돌',
      reason: reasons[0] || (aName + '/' + bName + ' 교사 일정 충돌'),
      reasons: reasons,
      targetCell: targetCell
    };
  }

  function classifySwapSlots4Weeks(state, sourceDate, sourcePeriod, classId, todayStr, options) {
    var opts = Object.assign({ todayStr: todayStr, maxDepth: 2 }, options || {});
    var cache = opts.cache || build4WeekEffectiveGridCache(state, todayStr);
    if (!cache.dayCellsByDate[sourceDate]) {
      return { ok: false, error: '휴일 또는 시험일 수업은 교체할 수 없습니다.', slotMap: {}, candidates: [] };
    }
    var sourceCell = cache.dayCellsByDate[sourceDate][classId + '__' + Number(sourcePeriod)];
    if (!sourceCell || sourceCell.locked || isSlotFixedByPolicy(state, sourceDate, sourcePeriod, classId)) {
      return { ok: false, error: '고정 블록(창체) 또는 빈 교시는 교체할 수 없습니다.', slotMap: {}, candidates: [] };
    }
    var busyIdx = buildTeacherBusyIndex(cache.dayCellsByDate);
    var dayPeriods = (state.settings && state.settings.dayPeriods) || DEFAULT_DAY_PERIODS;
    var slotMap = {};
    var candidates = [];
    var counts = { swap: 0, chain: 0, substitute: 0, blocked: 0, conflict: 0 };

    cache.dateList.forEach(function (dInfo) {
      var dStr = dInfo.dateStr;
      var maxP = Number(dayPeriods[dInfo.dayOfWeek]) || 7;
      for (var p = 1; p <= maxP; p++) {
        var key = dStr + '__' + p;
        var clsRes = classifySwapSlot(state, cache, busyIdx, sourceDate, sourcePeriod, dStr, p, classId, opts);
        slotMap[key] = clsRes;
        counts[clsRes.grade] = (counts[clsRes.grade] || 0) + 1;
        if (clsRes.grade === 'swap' || clsRes.grade === 'chain' || clsRes.grade === 'substitute') {
          var tc = clsRes.targetCell;
          candidates.push(Object.assign({}, clsRes, {
            date: dStr,
            dayOfWeek: dInfo.dayOfWeek,
            period: p,
            weekOffset: dInfo.weekOffset,
            weekLabel: dInfo.weekLabel,
            subject: tc ? tc.subject : '',
            teacherId: tc ? tc.teacherId : '',
            teacherName: tc ? (tc.teacherName || getTeacherDisplayName(state, tc.teacherId)) : ''
          }));
        }
      }
    });
    return { ok: true, sourceCell: sourceCell, slotMap: slotMap, candidates: candidates, counts: counts, cache: cache, busyIdx: busyIdx };
  }

  /**
   * 15-6: 학급×과목 시수 대차 장부 및 교체 미리보기
   */
  function computeClassSubjectLedger(state, classId, options) {
    var opts = options || {};
    var sem = Number(opts.semester || (state && state.settings && state.settings.activeSemester) || 1);
    var ledger = {};
    ((state && state.assignments) || []).forEach(function (a) {
      if (a.classId !== classId) return;
      if (a.semester && Number(a.semester) !== sem) return;
      var s = normSubj(a.subject, state && state.curriculum);
      var target = Number(a.targetSemesterHours) || (Number(a.weeklyHours) || 0) * 17;
      if (!ledger[s]) ledger[s] = { subject: s, curriculumHours: 0, plannedHours: 0, diff: 0 };
      ledger[s].curriculumHours += target;
      ledger[s].plannedHours += target;
    });
    ((state && state.changes) || []).forEach(function (ch) {
      if (ch.status !== 'applied') return;
      if (ch.type === 'substitute') {
        (ch.items || []).forEach(function (it) {
          if (it.classId !== classId) return;
          var s = normSubj(it.subject, state && state.curriculum);
          if (ledger[s]) {
            var delta = Number(it.ledgerDelta !== undefined ? it.ledgerDelta : -1);
            ledger[s].plannedHours += delta;
          }
        });
      }
    });
    return Object.keys(ledger).map(function (k) {
      var r = ledger[k];
      r.diff = r.plannedHours - r.curriculumHours;
      return r;
    });
  }

  function previewSwapLedger(state, classId, sourceCell, targetCell, meta) {
    var m = meta || {};
    var ledger = computeClassSubjectLedger(state, classId, { semester: m.sourceSemester });
    var map = {};
    ledger.forEach(function (r) { map[r.subject] = Object.assign({}, r); });
    var sName = normSubj(sourceCell && sourceCell.subject, state && state.curriculum);
    var tName = normSubj(targetCell && targetCell.subject, state && state.curriculum);
    var warnings = [];
    var sameSemester = !(m.sourceSemester && m.targetSemester && Number(m.sourceSemester) !== Number(m.targetSemester));

    if (!sameSemester) {
      warnings.push('학기 시수 차이 발생(' + sName + ' ' + m.sourceSemester + '학기 −1, ' + m.targetSemester + '학기 +1)');
      if (map[sName]) { map[sName].plannedHours -= 1; map[sName].diff -= 1; }
      if (map[tName]) { map[tName].plannedHours += 1; map[tName].diff += 1; }
    } else if (m.grade === 'substitute' && m.ledgerDelta) {
      if (map[m.subSubject || sName]) {
        map[m.subSubject || sName].plannedHours += m.ledgerDelta;
        map[m.subSubject || sName].diff += m.ledgerDelta;
      }
    }
    var summary = [sName, tName].filter(function (v, i, arr) { return v && arr.indexOf(v) === i; }).map(function (n) {
      var orig = ledger.find(function (r) { return r.subject === n; });
      var next = map[n];
      var b = orig ? orig.plannedHours : 0;
      var a = next ? next.plannedHours : 0;
      return n + ' ' + b + '→' + a;
    }).join(', ');
    return {
      rows: Object.keys(map).map(function (k) { return map[k]; }),
      warnings: warnings,
      sameSemester: sameSemester,
      summaryText: summary + (warnings.length ? '' : ' (변동 없음)')
    };
  }

  /**
   * 15-8: 연쇄 교체 묶음 원자적 트랜잭션 검증 (하나라도 충돌 시 전체 취소)
   */
  function validateSwapBundleTransaction(state, bundleChanges) {
    if (!Array.isArray(bundleChanges) || !bundleChanges.length) {
      return { ok: false, failedIndex: -1, error: '적용할 교체가 없습니다.', applied: [] };
    }
    var working = Shared.clone(state);
    var applied = [];
    for (var i = 0; i < bundleChanges.length; i++) {
      var ch = bundleChanges[i];
      var vr = Shared.validateChange(working, ch);
      if (!vr.ok) {
        return {
          ok: false,
          failedIndex: i,
          error: (i + 1) + '번째 교체 충돌로 전체 취소: ' + (vr.errors[0] || '시간표 충돌'),
          applied: []
        };
      }
      var tempApplied = Object.assign({}, ch, { id: 'TX_TMP_' + (i + 1), status: 'applied' });
      working.changes = (working.changes || []).concat([tempApplied]);
      applied.push(ch);
    }
    return { ok: true, failedIndex: -1, error: '', applied: applied };
  }

  return {
    DAYS: DAYS,
    DEFAULT_DAY_PERIODS: DEFAULT_DAY_PERIODS,
    getSmallSchoolPreset: getSmallSchoolPreset,
    isTeacherUnavailable: isTeacherUnavailable,
    isTeacherPinned: isTeacherPinned,
    pinnedBlockReason: pinnedBlockReason,
    isAssignmentExcluded: isAssignmentExcluded,
    verifyBaseTimetable: verifyBaseTimetable,
    evaluateCost: evaluateCost,
    buildLockedSlotsFromFixed: buildLockedSlotsFromFixed,
    buildCurriculumAssignmentsForGrade: buildCurriculumAssignmentsForGrade,
    buildAssignmentsFromCurriculumForSchool: buildAssignmentsFromCurriculumForSchool,
    makeAssignmentId: makeAssignmentId,
    findDuplicateAssignments: findDuplicateAssignments,
    deduplicateAssignments: deduplicateAssignments,
    validateSchoolTotalVolume: validateSchoolTotalVolume,
    checkGenerationFeasibility: checkGenerationFeasibility,
    computeCurriculumQR: computeCurriculumQR,
    generateFixed33Distributions: generateFixed33Distributions,
    analyzeGrade33Scenarios: analyzeGrade33Scenarios,
    isAutonomyOutside: isAutonomyOutside,
    generateSemesterPlanCandidates: generateSemesterPlanCandidates,
    generatePatternTimetables: generatePatternTimetables,
    linkWeeksToCalendar: linkWeeksToCalendar,
    evaluateTeacherRequests: evaluateTeacherRequests,
    summarizeCreativeSchedules: summarizeCreativeSchedules,
    generateTimetableSA: generateTimetableSA,
    computeTeacherCapacityIssues: computeTeacherCapacityIssues,
    calculateTeacherHours: calculateTeacherHours,
    assignExamProctors: assignExamProctors,
    isSameDaySwap: isSameDaySwap,
    findSwappableSlots: findSwappableSlots,
    addDaysYMD: addDaysYMD,
    build4WeekDateList: build4WeekDateList,
    build4WeekEffectiveGridCache: build4WeekEffectiveGridCache,
    findSwappableSlots4Weeks: findSwappableSlots4Weeks,
    findSubstituteTeachers4Weeks: findSubstituteTeachers4Weeks,
    buildTeacherBusyIndex: buildTeacherBusyIndex,
    findSubstituteForSlot: findSubstituteForSlot,
    findChainSwapsForPair: findChainSwapsForPair,
    classifySwapSlot: classifySwapSlot,
    classifySwapSlots4Weeks: classifySwapSlots4Weeks,
    computeClassSubjectLedger: computeClassSubjectLedger,
    previewSwapLedger: previewSwapLedger,
    validateSwapBundleTransaction: validateSwapBundleTransaction,
    getSchoolDaysBetween: getSchoolDaysBetween,
    auditSemesterHours: auditSemesterHours,
    suggestHoursRemedies: suggestHoursRemedies,
    computeTeacherPlannedLoad: computeTeacherPlannedLoad,
    buildClassesFromGradeCounts: buildClassesFromGradeCounts,
    parseClassSelection: parseClassSelection,
    detectAssignmentOverlaps: detectAssignmentOverlaps,
    calculateCurriculumDemand: calculateCurriculumDemand,
    getTeacherSubjects: getTeacherSubjects,
    mergeDuplicateTeachersByName: mergeDuplicateTeachersByName,
    summarizeTeachersBySubject: summarizeTeachersBySubject,
    calculateSubjectDemandAndAverages: calculateSubjectDemandAndAverages,
    computeTeacherActualHoursBreakdown: computeTeacherActualHoursBreakdown
  };
}));
