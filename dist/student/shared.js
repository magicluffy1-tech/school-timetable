/**
 * src/shared.js
 * 브라우저(student, staff) 및 Google Apps Script 공용 모듈
 * - 상태 모델(emptyState)
 * - 교시 시작 시각 및 20분 전 만료(computeExpiresAt, expireOverdueChanges)
 * - 서버/클라이언트 공용 충돌 검증(validateChange)
 * - 4단계 상태 전이 머신(mutate: request, accept, approve, apply, adminProxyApprove, convertToStudy, reject, cancel)
 * - 날짜별 변경 레이어 병합(computeDayCells)
 * - 뷰 필터(publicView, privateView)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TimetableShared = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var DEFAULT_PERIOD_TIMES = {
    1: '08:50',
    2: '09:45',
    3: '10:40',
    4: '11:35',
    5: '13:20',
    6: '14:15',
    7: '15:10'
  };

  var VALID_TYPES = ['swap', 'sub', 'study', 'pull'];
  var VALID_STATUSES = ['requested', 'accepted', 'approved', 'applied', 'rejected', 'cancelled'];
  var VALID_REASON_TYPES = ['swap', 'trip', 'leave', 'event', '시수 조정'];
  var DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'];

  // 우리 학교 공식 14개 교과목 고정 코드표
  var SCHOOL_SUBJECTS = [
    { code: 'KOR', name: '국어' },
    { code: 'ENG', name: '영어' },
    { code: 'MAT', name: '수학' },
    { code: 'SOC', name: '사회' },
    { code: 'HIS', name: '역사' },
    { code: 'SCI', name: '과학' },
    { code: 'PE', name: '체육' },
    { code: 'TEC', name: '기술·가정' },
    { code: 'ART', name: '미술' },
    { code: 'MUS', name: '음악' },
    { code: 'CAR', name: '진로' },
    { code: 'ETH', name: '도덕' },
    { code: 'INF', name: '정보' },
    { code: 'HEA', name: '보건' }
  ];

  // 비교과 (추가 시수)
  var EXTRA_SUBJECTS = [
    { code: 'CRE', name: '창체' },
    { code: 'SPT', name: '스포츠' }
  ];

  /**
   * 비교용 키: NFKC + 공백 및 모든 가운뎃점(· ∙ ･ • ‧ ㆍ) 제거 (예: '기술 · 가정' -> '기술가정')
   */
  function subjectMatchKey(name) {
    var s = String(name || '');
    if (typeof s.normalize === 'function') s = s.normalize('NFKC');
    s = s.replace(/[\u00B7\u2219\uFF65\u30FB\u2022\u2027\u318D\s]/g, '');
    return s;
  }

  /**
   * 과목명 정규화 (멱등: normalize(normalize(x)) === normalize(x))
   * - 비교용 키로 편제의 정식 이름을 찾거나 '기술가정' -> '기술·가정' 통일
   * - 가운뎃점/공백으로 과목을 쪼개지 않음 ('사회·역사'는 1개 과목으로 유지)
   */
  function normalizeSubjectName(name, curriculumRows) {
    var s = String(name || '');
    if (typeof s.normalize === 'function') s = s.normalize('NFKC');
    s = s.replace(/[\u00B7\u2219\uFF65\u30FB\u2022\u2027\u318D]/g, '·').trim();
    var key = subjectMatchKey(s);
    if (!key) return '';
    if (Array.isArray(curriculumRows)) {
      for (var i = 0; i < curriculumRows.length; i++) {
        var r = curriculumRows[i];
        var cand = String((r && (r.department || r.subject)) || '').trim();
        if (cand && subjectMatchKey(cand) === key) {
          return cand.replace(/[\u00B7\u2219\uFF65\u30FB\u2022\u2027\u318D]/g, '·').replace(/\s+/g, '');
        }
      }
    }
    if (key === '기술가정') return '기술·가정';
    return s.replace(/\s*·\s*/g, '·').replace(/\s+/g, '');
  }

  function resolveSubjectCode(subjectName) {
    var clean = normalizeSubjectName(subjectName);
    for (var i = 0; i < SCHOOL_SUBJECTS.length; i++) {
      if (normalizeSubjectName(SCHOOL_SUBJECTS[i].name) === clean || SCHOOL_SUBJECTS[i].code === clean.toUpperCase()) {
        return SCHOOL_SUBJECTS[i].code;
      }
    }
    for (var j = 0; j < EXTRA_SUBJECTS.length; j++) {
      if (EXTRA_SUBJECTS[j].name === clean || EXTRA_SUBJECTS[j].code === clean.toUpperCase()) {
        return EXTRA_SUBJECTS[j].code;
      }
    }
    return 'ETC';
  }

  function generateRandomTeacherId(subjectName, existingTeachers) {
    var code = resolveSubjectCode(subjectName);
    var existingSet = {};
    (existingTeachers || []).forEach(function (t) { existingSet[t.id] = true; });
    var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (var attempt = 0; attempt < 50; attempt++) {
      var rand = '';
      for (var k = 0; k < 4; k++) {
        rand += chars.charAt(Math.floor(Math.random() * chars.length));
      }
      var id = 'T_' + code + '_' + rand;
      if (!existingSet[id]) return id;
    }
    return 'T_' + code + '_' + Date.now().toString(36).slice(-4).toUpperCase();
  }

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function formatDateYMD(dateObj) {
    return (
      dateObj.getFullYear() +
      '-' +
      pad2(dateObj.getMonth() + 1) +
      '-' +
      pad2(dateObj.getDate())
    );
  }

  function getDayOfWeekKorean(dateStr) {
    var parts = String(dateStr).split('-');
    if (parts.length !== 3) return '';
    var d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    return DAY_NAMES[d.getDay()] || '';
  }

  function emptyState() {
    return {
      settings: {
        schoolName: '한빛중학교 (소규모 샘플)',
        semester: '2026-2',
        semesterStart: '2026-08-24',
        semesterEnd: '2026-12-30',
        schoolDaysTarget: 95,
        holidays: [],
        periodsPerDay: 7,
        dayPeriods: { '월': 7, '화': 7, '수': 6, '목': 7, '금': 6 },
        weeklyTargetHours: 33,
        periodTimes: clone(DEFAULT_PERIOD_TIMES),
        snapshotVersion: 1,
        updatedAt: new Date().toISOString()
      },
      teachers: [],
      classes: [],
      assignments: [],
      baseTimetable: [],
      changes: [],
      exams: [],
      users: [],
      logs: []
    };
  }

  function getPeriodStartTime(settings, period) {
    var times = (settings && settings.periodTimes) || DEFAULT_PERIOD_TIMES;
    return times[period] || times[String(period)] || DEFAULT_PERIOD_TIMES[period] || '08:50';
  }

  /**
   * 대상 교시 시작 20분 전 ISO 타임스탬프 산출 (항상 KST +09:00 기준)
   * (지침서 4.2.3: 예 1교시 08:50 시작 시 08:30)
   */
  function computeExpiresAt(dateStr, period, settings) {
    var timeStr = getPeriodStartTime(settings, period);
    var dParts = String(dateStr).split('-').map(Number);
    var tParts = String(timeStr).split(':').map(Number);
    var kstOffsetMin = (settings && settings.timezoneOffsetMinutes !== undefined) ? Number(settings.timezoneOffsetMinutes) : 540;
    var utcMs = Date.UTC(dParts[0], dParts[1] - 1, dParts[2], tParts[0], tParts[1], 0, 0) - (kstOffsetMin + 20) * 60000;
    return new Date(utcMs).toISOString();
  }

  function computeEarliestExpiresAt(items, settings) {
    if (!items || !items.length) return new Date().toISOString();
    var minIso = null;
    for (var i = 0; i < items.length; i++) {
      var iso = computeExpiresAt(items[i].date, items[i].period, settings);
      if (!minIso || iso < minIso) {
        minIso = iso;
      }
    }
    return minIso;
  }

  function appendHistory(change, action, actorEmail, detail, nowIso) {
    if (!Array.isArray(change.history)) change.history = [];
    change.history.push({
      at: nowIso,
      action: action,
      actor: actorEmail || 'system',
      detail: detail || ''
    });
  }

  function appendLog(state, operatorEmail, action, targetId, detail, nowIso) {
    if (!Array.isArray(state.logs)) state.logs = [];
    state.logs.push({
      logId: 'L' + (state.logs.length + 1) + '_' + Date.now().toString(36),
      timestamp: nowIso,
      operatorEmail: operatorEmail || 'system',
      action: action,
      targetId: targetId || '',
      detail: detail || ''
    });
  }

  /**
   * 만료 엔진: status === 'requested' 이며 now > expiresAt 인 건을 자동 rejected 처리
   */
  function expireOverdueChanges(state, nowIso) {
    var now = nowIso || new Date().toISOString();
    var expiredIds = [];
    var changes = state.changes || [];
    for (var i = 0; i < changes.length; i++) {
      var ch = changes[i];
      if (ch.status === 'requested' && ch.expiresAt && now > ch.expiresAt) {
        ch.status = 'rejected';
        ch.version = (ch.version || 1) + 1;
        ch.updatedAt = now;
        appendHistory(ch, 'auto_expire', 'system', '수업 시작 20분 전 미응답으로 자동 만료', now);
        appendLog(state, 'system', 'AUTO_EXPIRE', ch.id, '20분 전 만료 자동 반려', now);
        expiredIds.push(ch.id);
      }
    }
    return expiredIds;
  }

  var DEFAULT_CREATIVE_AREAS = [
    { code: 'AUTO', name: '자율·자치', countHours: true, color: '#2563eb' },
    { code: 'CLUB', name: '동아리', countHours: true, color: '#16a34a' },
    { code: 'SPORTS', name: '스포츠클럽', countHours: true, color: '#ea580c' },
    { code: 'CAREER', name: '진로', countHours: true, color: '#9333ea' }
  ];

  /**
   * 특정 일자의 기초 시간표(기간별/주차패턴 포함) + applied 변경 + 창체 일정 레이어 순차 병합
   */
  function computeDayCells(state, dateStr) {
    var dow = getDayOfWeekKorean(dateStr);
    var cells = {}; // key: `${classId}__${period}`
    var base = (state.baseTimetable || []).slice();

    // 주차패턴(weeklyPatterns + weekDates) 적용
    var matchedWeek = (state.weekDates || []).find(function (wd) {
      return wd.startDate <= dateStr && dateStr <= wd.endDate;
    });
    if (matchedWeek && matchedWeek.patternId && Array.isArray(state.weeklyPatterns) && state.weeklyPatterns.length) {
      var patSlots = state.weeklyPatterns.filter(function (wp) { return wp.patternId === matchedWeek.patternId; });
      if (patSlots.length > 0) base = patSlots;
    }

    // 기간별 시간표(periodTemplates)가 해당 날짜에 있으면 해당 학년/학급 슬롯 덮어쓰기
    var activeTpls = (state.periodTemplates || []).filter(function (tpl) {
      return tpl.startDate && tpl.endDate && tpl.startDate <= dateStr && dateStr <= tpl.endDate;
    });
    if (activeTpls.length > 0) {
      var tplSlots = [];
      activeTpls.forEach(function (tpl) {
        (tpl.baseTimetable || []).forEach(function (s) { tplSlots.push(s); });
      });
      if (tplSlots.length > 0) {
        var tplClassSet = {};
        tplSlots.forEach(function (s) { tplClassSet[s.classId] = true; });
        base = base.filter(function (s) { return !tplClassSet[s.classId]; }).concat(tplSlots);
      }
    }

    var assignMap = {};
    var teacherMap = {};

    (state.assignments || []).forEach(function (a) { assignMap[a.id] = a; });
    (state.teachers || []).forEach(function (t) { teacherMap[t.id] = t; });

    var areaNameByCode = {};
    (state.creativeAreas || DEFAULT_CREATIVE_AREAS).forEach(function (ar) { areaNameByCode[ar.code] = ar.name; });

    for (var i = 0; i < base.length; i++) {
      var slot = base[i];
      if (slot.dayOfWeek !== dow) continue;
      var assign = assignMap[slot.assignId] || {};
      var teacher = teacherMap[slot.teacherId] || {};
      var key = slot.classId + '__' + slot.period;
      var subj = assign.subject || slot.subject || '';
      var creativeInfo = null;

      // 반영된 창체 일정(applied) 매칭
      if (String(subj).indexOf('창체') !== -1 && Array.isArray(state.creativeSchedules)) {
        var gradeNum = Number(String(slot.classId || '').split('-')[0]) || 0;
        creativeInfo = state.creativeSchedules.find(function (cs) {
          if (cs.status !== 'applied') return false;
          if (cs.date !== dateStr || Number(cs.period) !== Number(slot.period)) return false;
          if (cs.classId) return cs.classId === slot.classId;
          return Number(cs.grade) === gradeNum;
        });
      }

      var creativeAreaLabel = creativeInfo ? (areaNameByCode[creativeInfo.areaCode] || creativeInfo.areaCode) : '';
      var displaySubj = creativeAreaLabel ? ('창체 · ' + creativeAreaLabel) : subj;

      cells[key] = {
        date: dateStr,
        dayOfWeek: dow,
        period: Number(slot.period),
        classId: slot.classId,
        assignId: slot.assignId,
        subject: displaySubj,
        baseSubject: subj,
        programName: assign.programName || '',
        creativeAreaCode: creativeInfo ? creativeInfo.areaCode : '',
        creativeActivityName: creativeInfo ? (creativeInfo.activityName || '') : '',
        teacherId: slot.teacherId,
        teacherName: teacher.name || slot.teacherId,
        locked: Boolean(slot.locked),
        source: 'base',
        changeId: null,
        changeType: null
      };
    }

    var appliedChanges = (state.changes || [])
      .filter(function (c) { return c.status === 'applied'; })
      .slice()
      .sort(function (a, b) { return (a.seq || 0) - (b.seq || 0); });

    for (var j = 0; j < appliedChanges.length; j++) {
      var ch = appliedChanges[j];
      var items = ch.items || [];
      for (var k = 0; k < items.length; k++) {
        var item = items[k];
        if (item.date !== dateStr) continue;
        var cKey = item.classId + '__' + item.period;
        var itemAssign = assignMap[item.assignId] || {};
        var itemTeacher = teacherMap[item.teacherId] || {};
        cells[cKey] = {
          date: dateStr,
          dayOfWeek: dow,
          period: Number(item.period),
          classId: item.classId,
          assignId: item.assignId,
          subject: item.subject || itemAssign.subject || (ch.type === 'study' ? '자습' : ''),
          teacherId: item.teacherId,
          teacherName: itemTeacher.name || item.teacherId,
          locked: false,
          source: 'change',
          changeId: ch.id,
          changeType: ch.type
        };
      }
    }

    return cells;
  }

  /**
   * 서버/클라이언트 공용 충돌 검증 (validateChange)
   * - 스키마 필수값 검증
   * - 교사의 동시간대 중복 배정 여부 검증
   * - 변경 대상 셀의 기존 applied 충돌 여부 검증
   */
  var KOREAN_PUBLIC_HOLIDAYS_MMDD = {
    '01-01': '신정',
    '03-01': '삼일절',
    '05-05': '어린이날',
    '06-06': '현충일',
    '08-15': '광복절',
    '10-03': '개천절',
    '10-09': '한글날',
    '12-25': '성탄절'
  };

  function getHolidayName(dateStr, settings) {
    if (!dateStr) return '';
    var dStr = String(dateStr).trim();
    var hList = (settings && settings.holidays) || [];
    if (Array.isArray(hList)) {
      for (var i = 0; i < hList.length; i++) {
        var h = hList[i];
        if (typeof h === 'string' && h.trim() === dStr) return '휴일';
        if (h && typeof h === 'object' && String(h.date || '').trim() === dStr) return String(h.name || '휴일');
      }
    }
    var mmdd = dStr.slice(5, 10);
    return KOREAN_PUBLIC_HOLIDAYS_MMDD[mmdd] || '';
  }

  function isPublicHoliday(dateStr, settings) {
    return Boolean(getHolidayName(dateStr, settings));
  }

  function validateChange(state, candidateChange, options) {
    options = options || {};
    var errors = [];
    if (!candidateChange || typeof candidateChange !== 'object') {
      return { ok: false, errors: ['변경 데이터가 올바르지 않습니다.'] };
    }
    if (VALID_TYPES.indexOf(candidateChange.type) === -1) {
      errors.push('지원하지 않는 변경 유형입니다: ' + candidateChange.type);
    }
    if (VALID_REASON_TYPES.indexOf(candidateChange.reasonType) === -1) {
      errors.push('지원하지 않는 사유 유형입니다: ' + candidateChange.reasonType);
    }
    if (!candidateChange.requesterId) {
      errors.push('신청 교사 ID가 필요합니다.');
    }
    if (!Array.isArray(candidateChange.items) || candidateChange.items.length === 0) {
      errors.push('변경 대상 교시(items)가 최소 1개 이상 필요합니다.');
    }
    if (errors.length) {
      return { ok: false, errors: errors };
    }

    // 날짜별로 현재 applied 상태의 셀 계산 (자기 자신 제외)
    var tempState = clone(state);
    if (candidateChange.id) {
      tempState.changes = (tempState.changes || []).filter(function (c) {
        return c.id !== candidateChange.id;
      });
    }

    var datesSeen = {};
    var dayCellsByDate = {};
    for (var i = 0; i < candidateChange.items.length; i++) {
      var it = candidateChange.items[i];
      if (!it.date || !it.period || !it.classId || !it.teacherId) {
        errors.push('변경 항목에 date, period, classId, teacherId가 모두 필요합니다.');
        continue;
      }
      if (!datesSeen[it.date]) {
        datesSeen[it.date] = true;
        dayCellsByDate[it.date] = computeDayCells(tempState, it.date);
      }
    }
    if (errors.length) {
      return { ok: false, errors: errors };
    }

    // 변경 대상 셀을 가상으로 반영한 뒤 교사 동시간대 중복 배정 검사
    var affectedDates = Object.keys(datesSeen);
    for (var dIdx = 0; dIdx < affectedDates.length; dIdx++) {
      var dStr = affectedDates[dIdx];
      var cells = dayCellsByDate[dStr];

      // 1) 기존 applied/진행 중(requested·accepted·approved) 변경 및 고정 블록(locked) 충돌 검사
      var activePendingMap = {};
      (state.changes || []).forEach(function (ch) {
        if (ch.id === candidateChange.id) return;
        if (ch.status === 'requested' || ch.status === 'accepted' || ch.status === 'approved') {
          (ch.items || []).forEach(function (pit) {
            if (pit.date === dStr) {
              activePendingMap[pit.classId + '__' + pit.period] = ch.id + '(' + ch.status + ')';
            }
          });
        }
      });

      if (!options.allowOverwriteApplied) {
        for (var m = 0; m < candidateChange.items.length; m++) {
          var item = candidateChange.items[m];
          if (item.date !== dStr) continue;
          var cellKey = item.classId + '__' + item.period;
          var existing = cells[cellKey];
          if (existing && existing.locked) {
            errors.push(
              dStr + ' ' + item.period + '교시(' + item.classId + ')는 고정 블록(' + (existing.subject || '창체') + ')이므로 교체할 수 없습니다.'
            );
          } else if (existing && existing.source === 'change') {
            errors.push(
              dStr + ' ' + item.period + '교시(' + item.classId + ')에 이미 반영된 변경(' + existing.changeId + ')이 있습니다.'
            );
          } else if (activePendingMap[cellKey]) {
            errors.push(
              dStr + ' ' + item.period + '교시(' + item.classId + ')에 이미 진행 중인 변경(' + activePendingMap[cellKey] + ')이 있습니다.'
            );
          }
        }
      }

      // 2) 가상 적용 후 교사 동시간대 중복 검사
      var virtualCells = clone(cells);
      for (var n = 0; n < candidateChange.items.length; n++) {
        var itm = candidateChange.items[n];
        if (itm.date !== dStr) continue;
        var vKey = itm.classId + '__' + itm.period;
        virtualCells[vKey] = {
          date: dStr,
          period: Number(itm.period),
          classId: itm.classId,
          assignId: itm.assignId,
          teacherId: itm.teacherId
        };
      }

      var teacherNameById = {};
      ((state && state.teachers) || []).forEach(function (t) {
        if (t && t.id) teacherNameById[t.id] = t.name || t.id;
      });
      var teacherPeriodMap = {};
      var allKeys = Object.keys(virtualCells);
      for (var kIdx = 0; kIdx < allKeys.length; kIdx++) {
        var cell = virtualCells[allKeys[kIdx]];
        if (!cell || !cell.teacherId || cell.teacherId === 'NONE') continue;
        var tpKey = cell.period + '__' + cell.teacherId;
        if (teacherPeriodMap[tpKey] && teacherPeriodMap[tpKey] !== cell.classId) {
          var tDispName = teacherNameById[cell.teacherId] || cell.teacherId;
          errors.push(
            dStr + ' ' + cell.period + '교시: ' + tDispName + ' 선생님이 ' +
            teacherPeriodMap[tpKey] + '와 ' + cell.classId + '에 동시에 배정되어 있습니다. 시간표를 먼저 고쳐 주세요.'
          );
        } else {
          teacherPeriodMap[tpKey] = cell.classId;
        }
      }
    }

    return { ok: errors.length === 0, errors: errors };
  }

  function buildOrigSnapshot(state, items) {
    var byDate = {};
    var orig = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (!byDate[it.date]) {
        byDate[it.date] = computeDayCells(state, it.date);
      }
      var cell = byDate[it.date][it.classId + '__' + it.period];
      orig.push({
        date: it.date,
        period: Number(it.period),
        classId: it.classId,
        assignId: cell ? cell.assignId : 'FREE',
        teacherId: cell ? cell.teacherId : 'NONE',
        subject: cell ? cell.subject : ''
      });
    }
    return orig;
  }

  function findChangeIndex(state, id) {
    var changes = state.changes || [];
    for (var i = 0; i < changes.length; i++) {
      if (changes[i].id === id) return i;
    }
    return -1;
  }

  function nextSeq(state) {
    var maxSeq = 0;
    var changes = state.changes || [];
    for (var i = 0; i < changes.length; i++) {
      if ((changes[i].seq || 0) > maxSeq) maxSeq = changes[i].seq;
    }
    return maxSeq + 1;
  }

  function nextChangeId(state) {
    var maxNum = 0;
    var changes = state.changes || [];
    for (var i = 0; i < changes.length; i++) {
      var m = /^C(\d+)$/.exec(changes[i].id || '');
      if (m && Number(m[1]) > maxNum) maxNum = Number(m[1]);
    }
    return 'C' + (maxNum + 1);
  }

  /**
   * 4단계 상태 전이 머신 (mutate)
   * action:
   *  - 'request': 신규 변경 요청 생성 (requested, 단 sub/study/pull이고 partnerId 없으면 accepted 가능하나 기본 requested)
   *  - 'accept': 상대 교사 수락 (requested -> accepted)
   *  - 'approve': 관리자 승인 (accepted -> approved)
   *  - 'apply': 최종 반영 (approved -> applied)
   *  - 'approveAndApply': 관리자 승인 즉시 반영 (accepted -> applied)
   *  - 'adminProxyApprove': 미응답 긴급 대리 승인 (requested -> approved 또는 바로 applied)
   *  - 'convertToStudy': 결원 시 자습 감독 전환 (requested -> applied, type='study')
   *  - 'reject': 반려 (requested/accepted/approved -> rejected)
   *  - 'cancelChange': 원복 처리 (applied/approved/accepted/requested -> cancelled)
   */
  function mutate(state, payload, context) {
    context = context || {};
    var nowIso = context.nowIso || new Date().toISOString();
    var actorEmail = context.actorEmail || 'system';
    var nextState = clone(state);

    // 1) 만료 엔진 우선 실행
    var expiredIds = expireOverdueChanges(nextState, nowIso);

    var action = payload && payload.action;
    if (!action) {
      return { ok: false, errorCode: 'BAD_REQUEST', error: 'action이 필요합니다.', state: nextState, expiredIds: expiredIds };
    }

    var actorRole = context.role || 'teacher';
    var actorTeacherId = context.teacherId || '';

    if (action === 'request') {
      var draft = payload.change || {};
      if (actorRole !== 'admin' && actorTeacherId && draft.requesterId && draft.requesterId !== actorTeacherId) {
        return {
          ok: false,
          errorCode: 'FORBIDDEN',
          error: '일반 교사는 본인 명의로만 변경을 신청할 수 있습니다.',
          state: nextState,
          expiredIds: expiredIds
        };
      }
      var seq = nextSeq(nextState);
      var id = draft.id || nextChangeId(nextState);
      var items = (draft.items || []).map(function (it) {
        return {
          date: it.date,
          period: Number(it.period),
          classId: it.classId,
          assignId: it.assignId || 'CUSTOM',
          teacherId: it.teacherId,
          subject: it.subject || ''
        };
      });
      var expiresAt = computeEarliestExpiresAt(items, nextState.settings);
      if (nowIso > expiresAt && !context.allowExpired) {
        var expItem = null;
        for (var ei = 0; ei < items.length; ei++) {
          if (nowIso > computeExpiresAt(items[ei].date, items[ei].period, nextState.settings)) {
            expItem = items[ei];
            break;
          }
        }
        var expDesc = expItem
          ? (String(expItem.date || '').slice(5).replace('-', '/') + ' ' + expItem.period + '교시' + (expItem.subject ? ' ' + expItem.subject : ''))
          : '';
        return {
          ok: false,
          errorCode: 'EXPIRED_PERIOD',
          error: expDesc
            ? ('기준 수업(' + expDesc + ')이 이미 시작 20분 전을 지나 교체 요청을 만들 수 없습니다.')
            : '수업 시작 20분 전이 경과하여 변경 요청을 생성할 수 없습니다.',
          state: nextState
        };
      }

      var newChange = {
        id: id,
        seq: seq,
        type: draft.type || 'swap',
        status: 'requested',
        reasonType: draft.reasonType || 'swap',
        reason: draft.reason || '',
        neisChecked: Boolean(draft.neisChecked),
        requesterId: draft.requesterId,
        partnerId: draft.partnerId || null,
        items: items,
        orig: buildOrigSnapshot(nextState, items),
        expiresAt: expiresAt,
        version: 1,
        createdAt: nowIso,
        updatedAt: nowIso,
        approvedAt: null,
        appliedAt: null,
        history: []
      };
      appendHistory(newChange, 'request', actorEmail, newChange.reason || '변경 신청', nowIso);

      var valRes = validateChange(nextState, newChange);
      if (!valRes.ok) {
        return {
          ok: false,
          errorCode: 'VALIDATION_ERROR',
          error: valRes.errors.join(' '),
          state: nextState
        };
      }

      nextState.changes.push(newChange);
      appendLog(nextState, actorEmail, 'REQUEST', newChange.id, newChange.type + ' 신청', nowIso);
      return { ok: true, change: newChange, state: nextState, expiredIds: expiredIds };
    }

    // 기존 변경 건 상태 전이
    var idx = findChangeIndex(nextState, payload.id);
    if (idx === -1) {
      return { ok: false, errorCode: 'NOT_FOUND', error: '대상 변경 건을 찾을 수 없습니다: ' + payload.id, state: nextState, expiredIds: expiredIds };
    }

    var ch = nextState.changes[idx];
    var ADMIN_ONLY_ACTIONS = ['approve', 'apply', 'approveAndApply', 'adminProxyApprove', 'convertToStudy'];
    if (ADMIN_ONLY_ACTIONS.indexOf(action) !== -1 && actorRole !== 'admin') {
      return {
        ok: false,
        errorCode: 'FORBIDDEN',
        error: '관리자만 실행할 수 있는 결재 작업입니다.',
        state: nextState,
        expiredIds: expiredIds
      };
    }
    if (action === 'cancelChange' && actorRole !== 'admin') {
      if (ch.status === 'applied' || ch.status === 'approved' || (actorTeacherId && ch.requesterId !== actorTeacherId)) {
        return {
          ok: false,
          errorCode: 'FORBIDDEN',
          error: '이미 승인·반영된 건이나 타인의 요청은 관리자만 취소·원복할 수 있습니다.',
          state: nextState,
          expiredIds: expiredIds
        };
      }
    }

    if (payload.expectedVersion !== undefined && payload.expectedVersion !== null && ch.version !== Number(payload.expectedVersion)) {
      return {
        ok: false,
        errorCode: 'CONFLICT_ERROR',
        error: '다른 사용자가 먼저 수정했습니다. 새로고침 후 다시 시도하세요. (기대 버전: ' + payload.expectedVersion + ', 현재 버전: ' + ch.version + ')',
        state: nextState,
        expiredIds: expiredIds
      };
    }

    if (action === 'accept') {
      if (ch.status !== 'requested') {
        return { ok: false, errorCode: 'INVALID_TRANSITION', error: 'requested 상태만 수락할 수 있습니다. 현재: ' + ch.status, state: nextState, expiredIds: expiredIds };
      }
      if (actorRole !== 'admin') {
        if (actorTeacherId && ch.requesterId === actorTeacherId) {
          return { ok: false, errorCode: 'FORBIDDEN', error: '본인이 신청한 건을 스스로 수락할 수 없습니다.', state: nextState, expiredIds: expiredIds };
        }
        if (ch.partnerId && actorTeacherId && ch.partnerId !== actorTeacherId) {
          return { ok: false, errorCode: 'FORBIDDEN', error: '지정된 상대 교사만 수락할 수 있습니다.', state: nextState, expiredIds: expiredIds };
        }
      }
      ch.status = 'accepted';
      ch.version += 1;
      ch.updatedAt = nowIso;
      appendHistory(ch, 'accept', actorEmail, '상대 교사 수락', nowIso);
      appendLog(nextState, actorEmail, 'ACCEPT', ch.id, '상대 교사 수락', nowIso);
      return { ok: true, change: ch, state: nextState, expiredIds: expiredIds };
    }

    if (action === 'approve' || action === 'approveAndApply') {
      if (ch.status !== 'accepted') {
        return { ok: false, errorCode: 'INVALID_TRANSITION', error: 'accepted 상태만 관리자 승인할 수 있습니다. 현재: ' + ch.status, state: nextState, expiredIds: expiredIds };
      }
      if (ch.expiresAt && nowIso > ch.expiresAt && !context.allowExpired) {
        return { ok: false, errorCode: 'EXPIRED_PERIOD', error: '수업 시작 20분 전이 경과하여 승인·반영할 수 없습니다.', state: nextState, expiredIds: expiredIds };
      }
      var vApprove = validateChange(nextState, ch);
      if (!vApprove.ok) {
        return { ok: false, errorCode: 'VALIDATION_ERROR', error: vApprove.errors.join(' '), state: nextState, expiredIds: expiredIds };
      }
      ch.status = action === 'approveAndApply' ? 'applied' : 'approved';
      ch.approvedAt = nowIso;
      if (action === 'approveAndApply') ch.appliedAt = nowIso;
      ch.version += 1;
      ch.updatedAt = nowIso;
      appendHistory(ch, action, actorEmail, action === 'approveAndApply' ? '관리자 승인 및 즉시 반영' : '관리자 승인', nowIso);
      appendLog(nextState, actorEmail, action === 'approveAndApply' ? 'APPROVE_AND_APPLY' : 'APPROVE', ch.id, '관리자 승인', nowIso);
      return { ok: true, change: ch, state: nextState, expiredIds: expiredIds };
    }

    if (action === 'apply') {
      if (ch.status !== 'approved') {
        return { ok: false, errorCode: 'INVALID_TRANSITION', error: 'approved 상태만 최종 반영할 수 있습니다. 현재: ' + ch.status, state: nextState, expiredIds: expiredIds };
      }
      if (ch.expiresAt && nowIso > ch.expiresAt && !context.allowExpired) {
        return { ok: false, errorCode: 'EXPIRED_PERIOD', error: '수업 시작 20분 전이 경과하여 반영할 수 없습니다.', state: nextState, expiredIds: expiredIds };
      }
      var vApply = validateChange(nextState, ch);
      if (!vApply.ok) {
        return { ok: false, errorCode: 'VALIDATION_ERROR', error: vApply.errors.join(' '), state: nextState, expiredIds: expiredIds };
      }
      ch.status = 'applied';
      ch.appliedAt = nowIso;
      ch.version += 1;
      ch.updatedAt = nowIso;
      appendHistory(ch, 'apply', actorEmail, '시간표 최종 반영', nowIso);
      appendLog(nextState, actorEmail, 'APPLY', ch.id, '시간표 최종 반영', nowIso);
      return { ok: true, change: ch, state: nextState, expiredIds: expiredIds };
    }

    if (action === 'adminProxyApprove') {
      if (ch.status !== 'requested' && ch.status !== 'accepted') {
        return { ok: false, errorCode: 'INVALID_TRANSITION', error: 'requested 또는 accepted 상태만 대리 승인할 수 있습니다.', state: nextState, expiredIds: expiredIds };
      }
      if (ch.expiresAt && nowIso > ch.expiresAt && !context.allowExpired) {
        return { ok: false, errorCode: 'EXPIRED_PERIOD', error: '수업 시작 20분 전이 경과하여 대리 승인할 수 없습니다.', state: nextState, expiredIds: expiredIds };
      }
      var vProxy = validateChange(nextState, ch);
      if (!vProxy.ok) {
        return { ok: false, errorCode: 'VALIDATION_ERROR', error: vProxy.errors.join(' '), state: nextState, expiredIds: expiredIds };
      }
      var applyNow = payload.applyImmediately !== false;
      ch.status = applyNow ? 'applied' : 'approved';
      ch.approvedAt = nowIso;
      if (applyNow) ch.appliedAt = nowIso;
      ch.version += 1;
      ch.updatedAt = nowIso;
      appendHistory(ch, 'admin_proxy_approve', actorEmail, payload.detail || '구두 확인 후 관리자 대리 승인', nowIso);
      appendLog(nextState, actorEmail, 'PROXY_APPROVE', ch.id, '관리자 긴급 대리 승인', nowIso);
      return { ok: true, change: ch, state: nextState, expiredIds: expiredIds };
    }

    if (action === 'convertToStudy') {
      if (ch.status !== 'requested' && ch.status !== 'accepted') {
        return { ok: false, errorCode: 'INVALID_TRANSITION', error: 'requested 또는 accepted 상태만 자습 전환할 수 있습니다.', state: nextState, expiredIds: expiredIds };
      }
      if (ch.expiresAt && nowIso > ch.expiresAt && !context.allowExpired) {
        return { ok: false, errorCode: 'EXPIRED_PERIOD', error: '수업 시작 20분 전이 경과하여 자습 전환할 수 없습니다.', state: nextState, expiredIds: expiredIds };
      }
      var supervisorId = payload.supervisorId || ch.partnerId || ch.requesterId;
      ch.type = 'study';
      ch.partnerId = supervisorId;
      ch.items = ch.items.map(function (it) {
        return {
          date: it.date,
          period: Number(it.period),
          classId: it.classId,
          assignId: 'STUDY',
          teacherId: supervisorId,
          subject: '자습'
        };
      });
      var vStudy = validateChange(nextState, ch);
      if (!vStudy.ok) {
        return { ok: false, errorCode: 'VALIDATION_ERROR', error: vStudy.errors.join(' '), state: nextState, expiredIds: expiredIds };
      }
      ch.status = 'applied';
      ch.approvedAt = nowIso;
      ch.appliedAt = nowIso;
      ch.version += 1;
      ch.updatedAt = nowIso;
      appendHistory(ch, 'convert_to_study', actorEmail, '자습 감독(' + supervisorId + ') 긴급 전환 및 반영', nowIso);
      appendLog(nextState, actorEmail, 'CONVERT_STUDY', ch.id, '자습 감독 전환: ' + supervisorId, nowIso);
      return { ok: true, change: ch, state: nextState, expiredIds: expiredIds };
    }

    if (action === 'reject') {
      if (ch.status === 'applied' || ch.status === 'cancelled') {
        return { ok: false, errorCode: 'INVALID_TRANSITION', error: '이미 반영되었거나 취소된 건은 반려할 수 없습니다.', state: nextState, expiredIds: expiredIds };
      }
      if (actorRole !== 'admin' && actorTeacherId && ch.requesterId !== actorTeacherId && ch.partnerId !== actorTeacherId) {
        return { ok: false, errorCode: 'FORBIDDEN', error: '신청 교사, 상대 교사 또는 관리자만 반려할 수 있습니다.', state: nextState, expiredIds: expiredIds };
      }
      ch.status = 'rejected';
      ch.version += 1;
      ch.updatedAt = nowIso;
      appendHistory(ch, 'reject', actorEmail, payload.detail || '반려 처리', nowIso);
      appendLog(nextState, actorEmail, 'REJECT', ch.id, payload.detail || '반려', nowIso);
      return { ok: true, change: ch, state: nextState, expiredIds: expiredIds };
    }

    if (action === 'cancelChange') {
      if (ch.status === 'cancelled') {
        return { ok: false, errorCode: 'INVALID_TRANSITION', error: '이미 취소된 변경 건입니다.', state: nextState, expiredIds: expiredIds };
      }
      ch.status = 'cancelled';
      ch.version += 1;
      ch.updatedAt = nowIso;
      appendHistory(ch, 'cancel_rollback', actorEmail, payload.detail || 'orig 스냅샷 기반 원복 취소', nowIso);
      appendLog(nextState, actorEmail, 'CANCEL_ROLLBACK', ch.id, '원복 취소 처리', nowIso);
      return { ok: true, change: ch, state: nextState, expiredIds: expiredIds };
    }

    return { ok: false, errorCode: 'UNKNOWN_ACTION', error: '알 수 없는 액션입니다: ' + action, state: nextState, expiredIds: expiredIds };
  }

  /**
   * 학생용 공개 뷰 필터 (applied 상태만 노출, 개인정보/사용자/로그 제외)
   */
  function publicView(state) {
    var teachersSafe = (state.teachers || []).map(function (t) {
      return { id: t.id, name: t.name, subject: t.subject };
    });
    var appliedChanges = (state.changes || []).filter(function (c) {
      return c.status === 'applied';
    }).map(function (c) {
      return {
        id: c.id,
        seq: c.seq,
        type: c.type,
        status: c.status,
        items: c.items,
        appliedAt: c.appliedAt
      };
    });
    var publicExams = (state.exams || []).filter(function (e) {
      return e.isPublic !== false;
    });

    return {
      settings: {
        schoolName: state.settings && state.settings.schoolName,
        semester: state.settings && state.settings.semester,
        periodsPerDay: (state.settings && state.settings.periodsPerDay) || 7,
        dayPeriods: (state.settings && state.settings.dayPeriods) || { '월': 7, '화': 7, '수': 6, '목': 7, '금': 6 },
        periodTimes: (state.settings && state.settings.periodTimes) || clone(DEFAULT_PERIOD_TIMES),
        holidays: (state.settings && Array.isArray(state.settings.holidays)) ? clone(state.settings.holidays) : [],
        snapshotVersion: (state.settings && state.settings.snapshotVersion) || 1,
        updatedAt: (state.settings && state.settings.updatedAt) || new Date().toISOString()
      },
      teachers: teachersSafe,
      classes: clone(state.classes || []),
      assignments: clone(state.assignments || []),
      baseTimetable: clone(state.baseTimetable || []),
      changes: appliedChanges,
      exams: clone(publicExams),
      creativeAreas: clone(state.creativeAreas || DEFAULT_CREATIVE_AREAS),
      creativeSchedules: clone((state.creativeSchedules || []).filter(function (cs) { return cs.status === 'applied'; })),
      periodTemplates: clone(state.periodTemplates || []),
      weekDates: clone(state.weekDates || []),
      weeklyPatterns: clone(state.weeklyPatterns || [])
    };
  }

  /**
   * 교사/관리자용 뷰 필터
   */
  function privateView(state, user) {
    var cloned = clone(state);
    if (!user || user.role !== 'admin') {
      // 일반 교사에게는 본인 계정 정보만 노출하고 타인 이메일 및 관리자 감사 로그는 제외
      var myEmail = user && user.email ? String(user.email).toLowerCase() : '';
      cloned.users = (cloned.users || []).filter(function (u) {
        return myEmail && String(u.email).toLowerCase() === myEmail;
      }).map(function (u) {
        return { email: u.email, teacherId: u.teacherId, role: u.role, isApproved: u.isApproved };
      });
      cloned.logs = [];
      // 결보강 사유(병가·연가 등)는 신청자·상대·해당 수업 교사·관리자만 본다
      var myTid = (user && user.teacherId) || '';
      (cloned.changes || []).forEach(function (ch) {
        var involved = myTid && (ch.requesterId === myTid || ch.partnerId === myTid ||
          (ch.items || []).concat(ch.orig || []).some(function (it) { return it && it.teacherId === myTid; }));
        if (involved) return;
        ch.reason = '';
        if (ch.reasonType === 'leave') ch.reasonType = '';
        (ch.history || []).forEach(function (h) { if (h.action === 'request') h.detail = '변경 신청'; });
      });
      if (!(cloned.settings && cloned.settings.reviewPublished)) {
        cloned.teacherRequests = [];
        cloned.requestEvalResults = [];
      }
    }
    return cloned;
  }

  var DEFAULT_SPECIAL_ROOMS = {
    '체육': 3,
    '음악': 1,
    '미술': 1,
    '과학': 2,
    '컴퓨터': 1
  };

  var DEFAULT_FIXED_SLOTS = [
    { id: 'FIX_WED_6', dayOfWeek: '수', period: 6, grade: 'all', content: '창체', semester: 'all' },
    { id: 'FIX_WED_7', dayOfWeek: '수', period: 7, grade: 'all', content: '창체', semester: 'all' }
  ];

  function validateFixedSlotsWithDayPeriods(fixedSlots, dayPeriods) {
    var dp = dayPeriods || { '월': 7, '화': 7, '수': 7, '목': 6, '금': 6 };
    var warnings = [];
    (fixedSlots || []).forEach(function (fs) {
      var maxP = Number(dp[fs.dayOfWeek]) || 7;
      if (Number(fs.period) > maxP) {
        warnings.push(
          fs.dayOfWeek + '요일 ' + fs.period + '교시 고정(' + (fs.content || '창체') +
          ') 불가: 현재 ' + fs.dayOfWeek + '요일 최대 교시는 ' + maxP + '교시입니다.'
        );
      }
    });
    return warnings;
  }

  /**
   * SPEC 2-1 & 2-6 완료 기준 5번:
   * 편제 창체 시수와 고정 칸(수 6·7 = 34시간) + 스포츠클럽(17시간) 정합성 검증
   */
  function validateCreativeFixedBalance(curriculum, fixedSlots, grade, semester, creativeSlotsLimit) {
    var g = Number(grade);
    var sem = Number(semester);
    var curRows = (curriculum || []).filter(function (c) {
      return Number(c.grade) === g && Number(c.semester) === sem && c.category === '창체';
    });
    if (!curRows.length) return null;

    var totalCreativeHours = curRows.reduce(function (acc, r) { return acc + (Number(r.semesterHours) || 0); }, 0);
    var fixedCount = (fixedSlots || []).filter(function (fs) {
      var gradeOk = fs.grade === 'all' || Number(fs.grade) === g;
      var semOk = fs.semester === 'all' || Number(fs.semester) === sem;
      return gradeOk && semOk && String(fs.content || '').indexOf('창체') !== -1;
    }).length;
    // 2단계에서 그 학년 창체 칸 수를 정했으면(0칸 포함) 그만큼만 창체 고정 칸으로 센다
    if (creativeSlotsLimit !== undefined && creativeSlotsLimit !== null && !isNaN(Number(creativeSlotsLimit))) {
      fixedCount = Math.min(fixedCount, Number(creativeSlotsLimit));
    }
    var fixedHours = fixedCount * 17;

    // 1학년 1학기는 스포츠클럽(17)이 수요일 고정 칸 안에서 운영됨
    var sportsOutHours = 0;
    var note = String(curRows[0].note || '');
    var spMatch = /스포츠클럽\s*(\d+)/.exec(note);
    var spVal = spMatch ? Number(spMatch[1]) : 17;
    if (!(g === 1 && sem === 1) && totalCreativeHours >= 40) {
      sportsOutHours = spVal;
    }
    var creativeInFixed = totalCreativeHours - sportsOutHours;
    var diff = fixedHours - creativeInFixed;

    var warning = null;
    if (diff > 0) {
      warning = g + '학년 ' + sem + '학기: 창체 고정 ' + fixedHours + '시간 vs 편제 창체 ' +
        creativeInFixed + (sportsOutHours > 0 ? '(+스포츠클럽 ' + sportsOutHours + ')' : '') +
        ' → ' + diff + '시간 남음';
    } else if (diff < 0) {
      warning = g + '학년 ' + sem + '학기: 창체 고정 ' + fixedHours + '시간 vs 편제 창체 ' +
        creativeInFixed + ' → ' + Math.abs(diff) + '시간 부족';
    }

    return {
      grade: g,
      semester: sem,
      fixedHours: fixedHours,
      creativeInFixed: creativeInFixed,
      sportsOutHours: sportsOutHours,
      diff: diff,
      warning: warning
    };
  }

  /**
   * F2: 학년별 학급 수(1-1~1-N)에 맞춰 학급 목록을 동기화.
   * 학급 수를 줄일 때 시간표/배정/변경이력에 쓰인 학급은 삭제하지 않고 비활성(isActive: false) 처리.
   */
  function syncClassesWithCounts(state, classCounts) {
    var counts = {
      1: Math.max(0, Number(classCounts && classCounts[1]) || 0),
      2: Math.max(0, Number(classCounts && classCounts[2]) || 0),
      3: Math.max(0, Number(classCounts && classCounts[3]) || 0)
    };
    var usedMap = {};
    (state && state.baseTimetable || []).forEach(function (b) {
      if (b && b.classId) usedMap[String(b.classId)] = true;
    });
    (state && state.assignments || []).forEach(function (a) {
      if (a && a.classId) usedMap[String(a.classId)] = true;
    });
    (state && state.changes || []).forEach(function (ch) {
      (ch && ch.items || []).forEach(function (it) {
        if (it && it.classId) usedMap[String(it.classId)] = true;
      });
    });

    var existingMap = {};
    (state && state.classes || []).forEach(function (c) {
      existingMap[String(c.id)] = clone(c);
    });

    var nextClasses = [];
    var warnings = [];

    [1, 2, 3].forEach(function (g) {
      var targetCnt = counts[g];
      for (var n = 1; n <= targetCnt; n++) {
        var cid = g + '-' + n;
        var prev = existingMap[cid];
        if (prev) {
          prev.isActive = true;
          nextClasses.push(prev);
        } else {
          nextClasses.push({
            id: cid,
            grade: g,
            classNum: n,
            roomName: g + '학년 ' + n + '반',
            isActive: true
          });
        }
      }
      // 축소된 기존 학급 확인
      (state && state.classes || []).forEach(function (c) {
        if (Number(c.grade) === g && Number(c.classNum) > targetCnt) {
          if (usedMap[String(c.id)]) {
            var deactivated = clone(c);
            deactivated.isActive = false;
            nextClasses.push(deactivated);
            warnings.push(c.id + ' 학급은 시간표/이력에 사용되어 삭제하지 않고 비활성 처리했습니다.');
          }
        }
      });
    });

    return {
      classes: nextClasses,
      classCounts: counts,
      warnings: warnings
    };
  }

  // ===== 전체 작업 흐름 ①~⑩ 진행단계 · 잠금 · 백업 후 초기화 =====
  var WORKFLOW_STEPS = [
    { stepNo: 1, key: 'curriculum', name: '편제표', tab: 'wizard' },
    { stepNo: 2, key: 'scale_fixed_33', name: '학급·고정 칸·33 배분', tab: 'wizard' },
    { stepNo: 3, key: 'teachers', name: '교사 명단·과목별 교사 수', tab: 'wizard' },
    { stepNo: 4, key: 'avg_export', name: '평균 확인·파일 보내기', tab: 'wizard' },
    { stepNo: 5, key: 'upload_merge', name: '받아서 올리기·통합', tab: 'wizard' },
    { stepNo: 6, key: 'review_edit', name: '검토·수정', tab: 'wizard' },
    { stepNo: 7, key: 'confirm_master', name: '기초자료 확정', tab: 'wizard' },
    { stepNo: 8, key: 'base_timetable', name: '시간표 만들기', tab: 'wizard' },
    { stepNo: 9, key: 'review_publish', name: '교사 검토', tab: 'wizard' },
    { stepNo: 10, key: 'semester_ops', name: '확정·공개', tab: 'timetable' }
  ];

  function createDefaultWorkflowSteps() {
    return WORKFLOW_STEPS.map(function (s, idx) {
      return {
        stepNo: s.stepNo,
        stepName: s.name,
        status: idx === 0 ? 'in_progress' : 'pending',
        confirmedAt: null,
        version: 0
      };
    });
  }

  function ensureWorkflowSteps(state) {
    if (!state) return createDefaultWorkflowSteps();
    if (!Array.isArray(state.workflowSteps) || state.workflowSteps.length !== WORKFLOW_STEPS.length) {
      state.workflowSteps = createDefaultWorkflowSteps();
    } else {
      // 기존 저장 데이터 단계명/키를 새 순서 정의와 동기화 (상태는 유지)
      state.workflowSteps.forEach(function (st, idx) {
        if (WORKFLOW_STEPS[idx]) {
          st.stepNo = WORKFLOW_STEPS[idx].stepNo;
          st.stepName = WORKFLOW_STEPS[idx].name;
        }
      });
    }
    return state.workflowSteps;
  }

  function confirmWorkflowStep(state, stepNo, nowIso) {
    var ts = nowIso || new Date().toISOString();
    var steps = ensureWorkflowSteps(state);
    var num = Number(stepNo);
    var prevUnconfirmed = steps.filter(function (s) {
      return s.stepNo < num && s.status !== 'confirmed';
    });
    if (prevUnconfirmed.length > 0) {
      return {
        ok: false,
        errorCode: 'STEP_LOCKED',
        error: prevUnconfirmed[0].stepNo + '단계(' + prevUnconfirmed[0].stepName + ')를 먼저 확정해야 ' + num + '단계를 확정할 수 있습니다.'
      };
    }
    var target = steps.find(function (s) { return Number(s.stepNo) === num; });
    if (!target) {
      return { ok: false, errorCode: 'INVALID_STEP', error: '존재하지 않는 단계입니다: ' + stepNo };
    }
    // 이미 확정된 단계는 두 번 눌러도 확정 상태가 풀리지 않도록 멱등 유지
    if (target.status === 'confirmed') {
      return { ok: true, step: target, steps: steps, alreadyConfirmed: true };
    }
    var wasEditing = target.status === 'editing';
    target.status = 'confirmed';
    target.confirmedAt = ts;
    target.warningReason = '';
    delete target.editingFromVersion;
    target.version = (Number(target.version) || 0) + 1;
    if (state.editDraft && Number(state.editDraft.stepNo) === num) {
      delete state.editDraft;
    }

    if (wasEditing) {
      steps.forEach(function (s) {
        if (Number(s.stepNo) > num && (s.status === 'confirmed' || s.status === 'in_progress')) {
          s.status = 'warning';
          s.warningReason = num + '단계가 수정(v' + target.version + ')되어 다시 확인이 필요합니다.';
        }
      });
    }

    var nextStep = steps.find(function (s) { return Number(s.stepNo) === num + 1; });
    if (nextStep && nextStep.status === 'pending') {
      nextStep.status = 'in_progress';
    }
    return { ok: true, step: target, steps: steps, wasEditing: wasEditing };
  }

  /**
   * 완료 단계 [수정하기] 진입: v1 스냅샷을 editDraft에 저장하고 'editing'(편집 중 vN->vN+1) 상태로 전환
   */
  function beginEditWorkflowStep(state, stepNo, nowIso) {
    var steps = ensureWorkflowSteps(state);
    var num = Number(stepNo);
    var target = steps.find(function (s) { return Number(s.stepNo) === num; });
    if (!target) return { ok: false, error: '존재하지 않는 단계입니다.' };
    state.editDraft = {
      stepNo: num,
      startedAt: nowIso || new Date().toISOString(),
      snapshot: {
        curriculum: clone(state.curriculum || []),
        classes: clone(state.classes || []),
        teachers: clone(state.teachers || []),
        assignments: clone(state.assignments || []),
        submissions: clone(state.submissions || []),
        settings: clone(state.settings || {}),
        workflowSteps: clone(steps)
      }
    };
    target.editingFromVersion = Number(target.version) || 1;
    target.status = 'editing';
    return { ok: true, step: target, steps: steps };
  }

  /**
   * [수정 취소]: editDraft의 v1 스냅샷으로 원복
   */
  function cancelEditWorkflowStep(state, stepNo) {
    if (!state || !state.editDraft || Number(state.editDraft.stepNo) !== Number(stepNo)) {
      return { ok: false, error: '취소할 편집 내역이 없습니다.' };
    }
    var snap = state.editDraft.snapshot;
    state.curriculum = clone(snap.curriculum || []);
    state.classes = clone(snap.classes || []);
    state.teachers = clone(snap.teachers || []);
    state.assignments = clone(snap.assignments || []);
    state.submissions = clone(snap.submissions || []);
    state.settings = clone(snap.settings || {});
    state.workflowSteps = clone(snap.workflowSteps || []);
    delete state.editDraft;
    return { ok: true, steps: state.workflowSteps };
  }

  /**
   * F2: 이미 확정된 단계가 현재 검증 기준을 통과하지 못하면 'warning'(⚠) 상태로 되돌림
   */
  function revalidateWorkflowSteps(state, checks) {
    var steps = ensureWorkflowSteps(state);
    if (!checks || typeof checks !== 'object') return steps;
    steps.forEach(function (s) {
      var chk = checks[s.stepNo];
      if (!chk) return;
      if (s.status === 'confirmed' && !chk.ok) {
        s.status = 'warning';
        s.warningReason = chk.reason || '검증 기준이 충족되지 않아 다시 확인이 필요합니다.';
      } else if (s.status === 'warning' && chk.ok) {
        s.warningReason = '';
      }
    });
    return steps;
  }

  function rollbackFromStep(state, fromStepNo, reason, nowIso) {
    var ts = nowIso || new Date().toISOString();
    var fromNo = Number(fromStepNo) || 1;
    var steps = ensureWorkflowSteps(state);
    var resetFrom = fromNo <= 1 ? 3 : (fromNo + 1); // ① 편제 재반영 시 ③~⑨ 백업 후 초기화

    var hasDownstreamProgress = steps.some(function (s) {
      return s.stepNo >= resetFrom && s.stepNo <= 9 && s.status !== 'pending';
    }) || (fromNo <= 1 && ((state.baseTimetable || []).length > 0 || (state.semesterPlans || []).length > 0));

    var warning = null;
    if (hasDownstreamProgress) {
      if (!Array.isArray(state.backups)) state.backups = [];
      state.backups.push({
        backupId: 'BK_' + (state.backups.length + 1),
        at: ts,
        fromStep: fromNo,
        reason: reason || (fromNo + '단계 재반영으로 인한 자동 백업'),
        snapshot: {
          assignments: clone(state.assignments || []),
          teacherConditions: clone(state.teacherConditions || []),
          submissions: clone(state.submissions || []),
          semesterPlans: clone(state.semesterPlans || []),
          weeklyPatterns: clone(state.weeklyPatterns || []),
          baseTimetable: clone(state.baseTimetable || []),
          workflowSteps: clone(steps)
        }
      });

      steps.forEach(function (s) {
        if (s.stepNo >= resetFrom && s.stepNo <= 9) {
          s.status = 'pending';
          s.confirmedAt = null;
        }
      });
      if (fromNo <= 1) {
        state.assignments = [];
        state.submissions = [];
        state.semesterPlans = [];
        state.weeklyPatterns = [];
        state.baseTimetable = [];
      } else if (resetFrom <= 8) {
        state.semesterPlans = [];
        state.weeklyPatterns = [];
        state.baseTimetable = [];
      }
      warning = fromNo + '단계를 다시 반영하여 ' + resetFrom + '~9단계 데이터를 백업(BK_' + state.backups.length + ') 후 초기화했습니다.';
    }

    return {
      ok: true,
      backedUp: hasDownstreamProgress,
      warning: warning,
      steps: steps
    };
  }

  return {
    DEFAULT_PERIOD_TIMES: DEFAULT_PERIOD_TIMES,
    DEFAULT_SPECIAL_ROOMS: DEFAULT_SPECIAL_ROOMS,
    DEFAULT_FIXED_SLOTS: DEFAULT_FIXED_SLOTS,
    DEFAULT_CREATIVE_AREAS: DEFAULT_CREATIVE_AREAS,
    WORKFLOW_STEPS: WORKFLOW_STEPS,
    VALID_TYPES: VALID_TYPES,
    VALID_STATUSES: VALID_STATUSES,
    VALID_REASON_TYPES: VALID_REASON_TYPES,
    SCHOOL_SUBJECTS: SCHOOL_SUBJECTS,
    EXTRA_SUBJECTS: EXTRA_SUBJECTS,
    subjectMatchKey: subjectMatchKey,
    normalizeSubjectName: normalizeSubjectName,
    resolveSubjectCode: resolveSubjectCode,
    generateRandomTeacherId: generateRandomTeacherId,
    emptyState: emptyState,
    clone: clone,
    formatDateYMD: formatDateYMD,
    getDayOfWeekKorean: getDayOfWeekKorean,
    getPeriodStartTime: getPeriodStartTime,
    computeExpiresAt: computeExpiresAt,
    expireOverdueChanges: expireOverdueChanges,
    computeDayCells: computeDayCells,
    isPublicHoliday: isPublicHoliday,
    getHolidayName: getHolidayName,
    KOREAN_PUBLIC_HOLIDAYS_MMDD: KOREAN_PUBLIC_HOLIDAYS_MMDD,
    validateChange: validateChange,
    mutate: mutate,
    publicView: publicView,
    privateView: privateView,
    syncClassesWithCounts: syncClassesWithCounts,
    validateFixedSlotsWithDayPeriods: validateFixedSlotsWithDayPeriods,
    validateCreativeFixedBalance: validateCreativeFixedBalance,
    createDefaultWorkflowSteps: createDefaultWorkflowSteps,
    ensureWorkflowSteps: ensureWorkflowSteps,
    confirmWorkflowStep: confirmWorkflowStep,
    beginEditWorkflowStep: beginEditWorkflowStep,
    cancelEditWorkflowStep: cancelEditWorkflowStep,
    revalidateWorkflowSteps: revalidateWorkflowSteps,
    rollbackFromStep: rollbackFromStep
  };
}));
