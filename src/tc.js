/**
 * tc.js — 교사 제약 등록부 (배정금지·이동금지) 계산·파일·병합 엔진 (UI 없는 순수 함수)
 * SPEC_교사제약_이동배정금지.md (3~5장) 기준
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TC = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DAYS = ['월', '화', '수', '목', '금'];
  var DEFAULT_DAY_PERIODS = { '월': 7, '화': 7, '수': 6, '목': 7, '금': 6 };

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function slotKey(day, period) {
    if (!day) return '';
    if (period === undefined || period === null || period === '' || period === '종일') return String(day).trim();
    return String(day).trim() + '-' + Number(period);
  }

  function parseKey(key) {
    var s = String(key || '').trim();
    if (!s) return null;
    var m = /^([월화수목금])(?:-(\d+))?$/.exec(s);
    if (!m) return null;
    return { day: m[1], period: m[2] ? Number(m[2]) : null, isDay: !m[2] };
  }

  function normalizeTeacher(teacher) {
    var t = clone(teacher || {});
    if (!Array.isArray(t.unavailableSlots)) {
      t.unavailableSlots = t.unavailableSlots
        ? String(t.unavailableSlots).split(',').map(function (s) { return s.trim(); }).filter(Boolean)
        : [];
    } else {
      t.unavailableSlots = t.unavailableSlots.map(function (s) { return String(s || '').trim(); }).filter(Boolean);
    }
    if (!Array.isArray(t.pinnedSlots)) t.pinnedSlots = [];
    t.pinnedSlots = t.pinnedSlots.map(function (p) {
      return {
        day: String(p.day || '').trim(),
        period: Number(p.period),
        classId: String(p.classId || '').trim(),
        subject: String(p.subject || '').trim()
      };
    }).filter(function (p) { return p.day && p.period >= 1; });
    if (!t.constraintMeta || typeof t.constraintMeta !== 'object') t.constraintMeta = {};
    if (typeof t.constraintMemo !== 'string') t.constraintMemo = '';
    if (typeof t.constraintMemoAt !== 'string') t.constraintMemoAt = '';
    return t;
  }

  function slotState(teacher, day, period) {
    var t = teacher || {};
    var d = String(day || '').trim();
    var p = (period !== undefined && period !== null && period !== '') ? Number(period) : null;
    var unavail = Array.isArray(t.unavailableSlots) ? t.unavailableSlots : [];
    var meta = (t.constraintMeta && typeof t.constraintMeta === 'object') ? t.constraintMeta : {};
    var dKey = d;
    var sKey = p ? (d + '-' + p) : d;

    // 같은 칸이 배정금지와 이동금지에 동시 존재 시 배정금지 우선
    if (unavail.indexOf(dKey) !== -1) {
      return { state: 'noAssign', via: 'day', pin: null, meta: meta[dKey] || null };
    }
    if (p && unavail.indexOf(sKey) !== -1) {
      return { state: 'noAssign', via: 'slot', pin: null, meta: meta[sKey] || null };
    }
    if (p && Array.isArray(t.pinnedSlots)) {
      for (var i = 0; i < t.pinnedSlots.length; i++) {
        var pin = t.pinnedSlots[i];
        if (pin.day === d && Number(pin.period) === p) {
          return { state: 'noMove', via: 'slot', pin: pin, meta: meta[sKey] || null };
        }
      }
    }
    return { state: 'free', via: '', pin: null, meta: meta[sKey] || meta[dKey] || null };
  }

  function canAssign(teacher, day, period) {
    return slotState(teacher, day, period).state !== 'noAssign';
  }

  function canMove(teacher, day, period) {
    var st = slotState(teacher, day, period).state;
    return st !== 'noMove' && st !== 'noAssign';
  }

  function pins(teachers) {
    var out = [];
    (teachers || []).forEach(function (t) {
      if (!t || t.isActive === false) return;
      (t.pinnedSlots || []).forEach(function (p) {
        if (slotState(t, p.day, p.period).state === 'noMove') {
          out.push({
            teacherId: t.id,
            teacherName: t.name || t.id,
            day: p.day,
            period: Number(p.period),
            classId: p.classId || '',
            subject: p.subject || ''
          });
        }
      });
    });
    return out;
  }

  function blockReason(teacher, day, period) {
    var st = slotState(teacher, day, period);
    var name = (teacher && teacher.name) ? teacher.name : '해당 교사';
    if (st.state === 'noMove' && st.pin) {
      var clsTxt = st.pin.classId ? (' ' + st.pin.classId) : '';
      var subTxt = st.pin.subject ? (' ' + st.pin.subject) : '';
      return name + ' 선생님 이동금지 수업(' + day + ' ' + period + '교시' + clsTxt + subTxt + ')';
    }
    if (st.state === 'noAssign') {
      if (st.via === 'day') return name + ' 선생님 배정금지(' + day + ' 종일)';
      return name + ' 선생님 배정금지(' + day + ' ' + period + '교시)';
    }
    return '';
  }

  function setConstraint(teacher, dayOrKey, periodOrNull, kind, options) {
    var opts = options || {};
    var t = normalizeTeacher(teacher);
    var pk = parseKey(dayOrKey);
    var day = pk ? pk.day : String(dayOrKey || '').trim();
    var period = (periodOrNull !== undefined && periodOrNull !== null && periodOrNull !== '')
      ? Number(periodOrNull)
      : (pk && !pk.isDay ? pk.period : null);
    var key = slotKey(day, period);
    if (!key) return t;
    var at = opts.at || new Date().toISOString();
    var by = opts.by || '관리자';

    // 기존 해당 키 제거
    t.unavailableSlots = t.unavailableSlots.filter(function (s) { return s !== key; });
    if (period) {
      t.pinnedSlots = t.pinnedSlots.filter(function (p) { return !(p.day === day && Number(p.period) === period); });
    } else {
      // 종일 배정금지로 설정해도 기존 pinnedSlots는 유지할지/제거할지: 명시적 종일 noAssign은 그대로 unavailableSlots에 추가
    }

    if (kind === 'noAssign') {
      t.unavailableSlots.push(key);
      t.constraintMeta[key] = { t: 'noAssign', at: at, by: by };
    } else if (kind === 'noMove' && period) {
      t.pinnedSlots.push({
        day: day,
        period: period,
        classId: String(opts.classId || '').trim(),
        subject: String(opts.subject || '').trim()
      });
      t.constraintMeta[key] = { t: 'noMove', at: at, by: by };
    } else {
      t.constraintMeta[key] = { t: 'free', at: at, by: by };
    }
    return t;
  }

  function toggleLine(teacher, target, isDay, options) {
    var opts = options || {};
    var dp = opts.dayPeriods || DEFAULT_DAY_PERIODS;
    var t = normalizeTeacher(teacher);
    var at = opts.at || new Date().toISOString();
    var by = opts.by || '관리자';

    if (isDay) {
      var day = String(target).trim();
      var maxP = Number(dp[day]) || 7;
      var hasDayBlock = t.unavailableSlots.indexOf(day) !== -1;
      if (hasDayBlock) {
        t = setConstraint(t, day, null, 'free', { at: at, by: by });
        for (var p = 1; p <= maxP; p++) {
          if (slotState(t, day, p).state === 'noAssign') {
            t = setConstraint(t, day, p, 'free', { at: at, by: by });
          }
        }
      } else {
        // 이동금지 칸은 건드리지 않고, 종일이 아닌 빈 칸에만 배정금지 적용
        var allFreeOrNoAssign = true;
        for (var p2 = 1; p2 <= maxP; p2++) {
          if (slotState(t, day, p2).state === 'noMove') allFreeOrNoAssign = false;
        }
        if (allFreeOrNoAssign) {
          t = setConstraint(t, day, null, 'noAssign', { at: at, by: by });
        } else {
          for (var p3 = 1; p3 <= maxP; p3++) {
            if (slotState(t, day, p3).state === 'free') {
              t = setConstraint(t, day, p3, 'noAssign', { at: at, by: by });
            }
          }
        }
      }
      return t;
    }

    // 교시 줄 토글 (이동금지 칸은 제외)
    var per = Number(target);
    var nonPinned = [];
    DAYS.forEach(function (d) {
      if (per <= (Number(dp[d]) || 7)) {
        var st = slotState(t, d, per);
        if (st.state !== 'noMove') nonPinned.push({ day: d, state: st.state });
      }
    });
    var allBlocked = nonPinned.length > 0 && nonPinned.every(function (x) { return x.state === 'noAssign'; });
    nonPinned.forEach(function (x) {
      if (allBlocked) {
        if (t.unavailableSlots.indexOf(x.day) !== -1) {
          // 종일 차단이 걸려 있었다면 다른 교시들을 개별 유지하고 해당 교시만 해제하지 않도록, 종일을 풀고 나머지 교시 재설정
          var dMax = Number(dp[x.day]) || 7;
          t = setConstraint(t, x.day, null, 'free', { at: at, by: by });
          for (var k = 1; k <= dMax; k++) {
            if (k !== per && slotState(t, x.day, k).state === 'free') {
              t = setConstraint(t, x.day, k, 'noAssign', { at: at, by: by });
            }
          }
        } else {
          t = setConstraint(t, x.day, per, 'free', { at: at, by: by });
        }
      } else if (x.state === 'free') {
        t = setConstraint(t, x.day, per, 'noAssign', { at: at, by: by });
      }
    });
    return t;
  }

  function setMemo(teacher, memo, options) {
    var opts = options || {};
    var t = normalizeTeacher(teacher);
    t.constraintMemo = String(memo || '').trim();
    t.constraintMemoAt = opts.at || new Date().toISOString();
    return t;
  }

  function availability(teacher, assignments, dayPeriods) {
    var t = normalizeTeacher(teacher);
    var dp = dayPeriods || DEFAULT_DAY_PERIODS;
    var totalSlots = 0;
    var blockedSlots = 0;
    var pinnedCount = 0;
    DAYS.forEach(function (d) {
      var maxP = Number(dp[d]) || 7;
      for (var p = 1; p <= maxP; p++) {
        totalSlots++;
        var st = slotState(t, d, p).state;
        if (st === 'noAssign') blockedSlots++;
        else if (st === 'noMove') pinnedCount++;
      }
    });
    var availableSlots = totalSlots - blockedSlots;
    var assignedHours = (assignments || [])
      .filter(function (a) { return a && a.teacherId === t.id; })
      .reduce(function (acc, a) { return acc + (Number(a.weeklyHours) || 0); }, 0);
    return {
      totalSlots: totalSlots,
      blockedSlots: blockedSlots,
      pinnedSlots: pinnedCount,
      availableSlots: availableSlots,
      assignedHours: assignedHours,
      shortage: Math.max(0, assignedHours - availableSlots)
    };
  }

  function validate(teachers, assignments, dayPeriods) {
    var warnings = [];
    (teachers || []).forEach(function (rawT) {
      if (!rawT || rawT.isActive === false) return;
      var t = normalizeTeacher(rawT);
      var av = availability(t, assignments, dayPeriods);
      if (av.assignedHours > 0 && av.availableSlots < av.assignedHours) {
        warnings.push({
          teacherId: t.id,
          teacherName: t.name,
          level: 'warn',
          message: t.name + ': 배정 가능 칸(' + av.availableSlots + ') < 담당 시수(' + av.assignedHours + ')'
        });
      }
      var pinSeen = {};
      t.pinnedSlots.forEach(function (p) {
        var k = p.day + '-' + p.period;
        if (pinSeen[k]) {
          warnings.push({
            teacherId: t.id,
            teacherName: t.name,
            level: 'error',
            message: t.name + ': ' + p.day + ' ' + p.period + '교시에 이동금지 수업이 중복 지정되었습니다.'
          });
        }
        pinSeen[k] = true;
      });
    });
    return warnings;
  }

  function buildSlotsMapFromTeacher(teacher) {
    var t = normalizeTeacher(teacher);
    var slots = {};
    t.unavailableSlots.forEach(function (k) {
      var m = t.constraintMeta[k] || {};
      slots[k] = { t: 'noAssign', at: m.at || '', by: m.by || '' };
    });
    t.pinnedSlots.forEach(function (p) {
      var k = p.day + '-' + p.period;
      if (slots[k] && slots[k].t === 'noAssign') return;
      var m = t.constraintMeta[k] || {};
      slots[k] = { t: 'noMove', classId: p.classId, subject: p.subject, at: m.at || '', by: m.by || '' };
    });
    Object.keys(t.constraintMeta).forEach(function (k) {
      if (!slots[k] && t.constraintMeta[k] && t.constraintMeta[k].t === 'free') {
        slots[k] = { t: 'free', at: t.constraintMeta[k].at || '', by: t.constraintMeta[k].by || '' };
      }
    });
    return slots;
  }

  function toFile(teachers, exportedAt) {
    var ts = exportedAt || new Date().toISOString();
    return {
      format: 'teacher-constraints',
      version: 1,
      exportedAt: ts,
      teachers: (teachers || []).filter(function (t) { return t && t.isActive !== false; }).map(function (t) {
        var nt = normalizeTeacher(t);
        return {
          id: nt.id,
          name: nt.name,
          subject: nt.subject || '',
          slots: buildSlotsMapFromTeacher(nt),
          memo: nt.constraintMemo || '',
          memoAt: nt.constraintMemoAt || ''
        };
      })
    };
  }

  function parseJson(jsonText) {
    try {
      var data = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText;
      if (!data || data.format !== 'teacher-constraints' || !Array.isArray(data.teachers)) {
        return { ok: false, errors: ['올바른 교사 제약 JSON 형식이 아닙니다.'], teachers: [] };
      }
      return { ok: true, errors: [], exportedAt: data.exportedAt || '', teachers: data.teachers };
    } catch (e) {
      return { ok: false, errors: ['JSON 파싱 오류: ' + e.message], teachers: [] };
    }
  }

  function csvEscape(v) {
    var s = String(v == null ? '' : v);
    if (/[,"\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function toCsv(teachers) {
    var lines = ['교사ID,교사,과목,요일,교시,구분,학급,고정과목,메모'];
    (teachers || []).filter(function (t) { return t && t.isActive !== false; }).forEach(function (rawT) {
      var t = normalizeTeacher(rawT);
      var rows = [];
      t.unavailableSlots.forEach(function (k) {
        var pk = parseKey(k);
        if (!pk) return;
        rows.push([t.id, t.name, t.subject || '', pk.day, pk.isDay ? '종일' : String(pk.period), '배정금지', '', '', t.constraintMemo || '']);
      });
      t.pinnedSlots.forEach(function (p) {
        rows.push([t.id, t.name, t.subject || '', p.day, String(p.period), '이동금지', p.classId || '', p.subject || '', t.constraintMemo || '']);
      });
      if (!rows.length) {
        rows.push([t.id, t.name, t.subject || '', '', '', '', '', '', t.constraintMemo || '']);
      }
      rows.forEach(function (r) {
        lines.push(r.map(csvEscape).join(','));
      });
    });
    return '\uFEFF' + lines.join('\r\n');
  }

  function splitCsvLine(line) {
    var out = [];
    var cur = '';
    var inQ = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line[i];
      if (inQ) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') inQ = false;
        else cur += ch;
      } else {
        if (ch === '"') inQ = true;
        else if (ch === ',') { out.push(cur); cur = ''; }
        else cur += ch;
      }
    }
    out.push(cur);
    return out;
  }

  function parseCsv(csvText, options) {
    var opts = options || {};
    var at = opts.at || new Date().toISOString();
    var by = opts.by || 'CSV';
    var clean = String(csvText || '').replace(/^\uFEFF/, '');
    var rawLines = clean.split(/\r?\n/).filter(function (l) { return l.trim() !== ''; });
    if (!rawLines.length) return { ok: false, errors: ['빈 CSV 파일입니다.'], teachers: [] };

    var hdr = splitCsvLine(rawLines[0]).map(function (c) { return c.trim(); });
    if (hdr.indexOf('교사') === -1 || hdr.indexOf('요일') === -1 || hdr.indexOf('구분') === -1) {
      return { ok: false, errors: ['1행: 필수 머리글(교사ID,교사,과목,요일,교시,구분,학급,고정과목,메모)을 확인하세요.'], teachers: [] };
    }
    var idxOf = function (n) { return hdr.indexOf(n); };
    var errors = [];
    var byTeacher = {};
    var order = [];

    for (var li = 1; li < rawLines.length; li++) {
      var cols = splitCsvLine(rawLines[li]);
      var rowNo = li + 1;
      var tid = String(cols[idxOf('교사ID')] || '').trim();
      var name = String(cols[idxOf('교사')] || '').trim();
      var subj = String(cols[idxOf('과목')] || '').trim();
      var day = String(cols[idxOf('요일')] || '').trim();
      var perRaw = String(cols[idxOf('교시')] || '').trim();
      var kindRaw = String(cols[idxOf('구분')] || '').trim();
      var classId = String(cols[idxOf('학급')] || '').trim();
      var pinSubj = String(cols[idxOf('고정과목')] || '').trim();
      var memo = String(cols[idxOf('메모')] || '').trim();

      if (!tid && !name) {
        errors.push(rowNo + '행: 교사ID 또는 교사 이름을 확인하세요.');
        continue;
      }
      var tKey = tid || (name + '||' + subj);
      if (!byTeacher[tKey]) {
        byTeacher[tKey] = { id: tid, name: name, subject: subj, slots: {}, memo: '', memoAt: '' };
        order.push(tKey);
      }
      if (memo) {
        byTeacher[tKey].memo = memo;
        byTeacher[tKey].memoAt = at;
      }
      if (!day && !perRaw && !kindRaw) continue;

      if (DAYS.indexOf(day) === -1) {
        errors.push(rowNo + '행: 요일(' + day + ')을 확인하세요.');
        continue;
      }
      var isDay = (perRaw === '종일' || perRaw === '');
      var perNum = isDay ? null : Number(perRaw);
      if (!isDay && (!isFinite(perNum) || perNum < 1 || perNum > 7)) {
        errors.push(rowNo + '행: 교시(' + perRaw + ')를 확인하세요.');
        continue;
      }
      var kindMap = { '배정금지': 'noAssign', '이동금지': 'noMove', '해제': 'free' };
      var kType = kindMap[kindRaw];
      if (!kType) {
        errors.push(rowNo + '행: 구분(' + kindRaw + ')을 확인하세요.');
        continue;
      }
      if (kType === 'noMove' && isDay) {
        errors.push(rowNo + '행: 이동금지는 교시(1~7)를 지정해야 합니다.');
        continue;
      }
      var sk = slotKey(day, perNum);
      byTeacher[tKey].slots[sk] = {
        t: kType,
        classId: classId,
        subject: pinSubj,
        at: at,
        by: by
      };
    }

    if (errors.length > 0) {
      return { ok: false, errors: errors, teachers: [] };
    }
    return {
      ok: true,
      errors: [],
      teachers: order.map(function (k) { return byTeacher[k]; })
    };
  }

  /**
   * 5시트 '근무 조건'처럼 전체 목록 스냅샷으로 돌아오는 입력을 병합용 incoming으로 변환.
   * 기존에 있던 제한 중 새 스냅샷에 빠진 칸은 { t: 'free', at, by }로 명시해 해제되도록 한다.
   */
  function snapshotToIncoming(teacher, snap) {
    var t = normalizeTeacher(teacher);
    var s = snap || {};
    var at = s.at || new Date().toISOString();
    var by = s.by || (t.name + '.xlsx');
    var slots = {};

    (s.unavail || []).forEach(function (k) {
      var clean = String(k || '').trim();
      if (clean) slots[clean] = { t: 'noAssign', at: at, by: by };
    });
    (s.pins || []).forEach(function (p) {
      var k = slotKey(p.day, p.period);
      if (k && !slots[k]) {
        slots[k] = { t: 'noMove', classId: p.classId || '', subject: p.subject || '', at: at, by: by };
      }
    });

    // 기존 제약 중 새 스냅샷에 빠진 칸은 해제(free)로 전달
    t.unavailableSlots.forEach(function (k) {
      if (!slots[k]) slots[k] = { t: 'free', at: at, by: by };
    });
    t.pinnedSlots.forEach(function (p) {
      var k = slotKey(p.day, p.period);
      if (k && !slots[k]) slots[k] = { t: 'free', at: at, by: by };
    });

    return {
      id: t.id,
      name: t.name,
      subject: t.subject || '',
      slots: slots,
      memo: s.memo !== undefined ? String(s.memo) : '',
      memoAt: s.memo !== undefined ? at : ''
    };
  }

  function findMatchingTeacher(teachers, inc) {
    if (inc.id) {
      var byId = teachers.find(function (t) { return t.id === inc.id; });
      if (byId) return byId;
    }
    if (inc.name) {
      var nameMatches = teachers.filter(function (t) {
        if (t.name !== inc.name) return false;
        if (inc.subject && t.subject) {
          return String(t.subject).indexOf(inc.subject) !== -1 || String(inc.subject).indexOf(t.subject) !== -1;
        }
        return true;
      });
      if (nameMatches.length === 1) return nameMatches[0];
    }
    return null;
  }

  function slotEqual(a, b) {
    if (!a && !b) return true;
    if (!a || !b) return false;
    if (a.t !== b.t) return false;
    if (a.t === 'noMove') {
      return String(a.classId || '') === String(b.classId || '') && String(a.subject || '') === String(b.subject || '');
    }
    return true;
  }

  function mergeConstraints(teachers, incomingList, options) {
    var opts = options || {};
    var mode = opts.mode || 'latest'; // 'latest' | 'restrict' | 'admin'
    var nextTeachers = (teachers || []).map(normalizeTeacher);
    var changes = [];
    var conflicts = [];
    var unmatched = [];

    (incomingList || []).forEach(function (inc) {
      var target = findMatchingTeacher(nextTeachers, inc);
      if (!target) {
        unmatched.push(inc);
        return;
      }
      var curMap = buildSlotsMapFromTeacher(target);
      var incSlots = inc.slots || {};

      Object.keys(incSlots).forEach(function (k) {
        var fVal = incSlots[k];
        var aVal = curMap[k] || { t: 'free', at: (target.constraintMeta[k] && target.constraintMeta[k].at) || '', by: '관리자' };
        if (slotEqual(aVal, fVal)) return;

        var chosen = 'admin';
        var reason = '';
        if (mode === 'admin') {
          chosen = 'admin';
          reason = '관리자 입력 우선';
        } else if (mode === 'restrict') {
          var rank = { free: 0, noMove: 1, noAssign: 2 };
          if ((rank[fVal.t] || 0) > (rank[aVal.t] || 0)) {
            chosen = 'file';
            reason = '제한 우선';
          } else {
            chosen = 'admin';
            reason = '제한 우선';
          }
        } else {
          // latest
          var aAt = aVal.at || '';
          var fAt = fVal.at || '';
          if (fAt > aAt) {
            chosen = 'file';
            reason = '최신 수정 우선';
          } else {
            chosen = 'admin';
            reason = '최신 수정 우선';
          }
        }

        var isConflict = (aVal.t !== 'free' && fVal.t !== 'free') || (aVal.t !== 'free' && fVal.t === 'free');
        if (isConflict) {
          conflicts.push({
            teacherId: target.id,
            teacherName: target.name,
            key: k,
            adminVal: aVal,
            fileVal: fVal,
            chosen: chosen,
            reason: reason
          });
        }

        if (chosen === 'file') {
          var pk = parseKey(k);
          if (pk) {
            var updated = setConstraint(target, pk.day, pk.isDay ? null : pk.period, fVal.t, {
              classId: fVal.classId || '',
              subject: fVal.subject || '',
              at: fVal.at || new Date().toISOString(),
              by: fVal.by || '파일'
            });
            Object.assign(target, updated);
            changes.push({
              teacherId: target.id,
              teacherName: target.name,
              key: k,
              from: aVal.t,
              to: fVal.t,
              by: fVal.by || '파일'
            });
          }
        }
      });

      if (inc.memo && (mode !== 'admin') && (!target.constraintMemoAt || (inc.memoAt || '') > target.constraintMemoAt)) {
        if (target.constraintMemo !== inc.memo) {
          target.constraintMemo = inc.memo;
          target.constraintMemoAt = inc.memoAt || new Date().toISOString();
          changes.push({ teacherId: target.id, teacherName: target.name, key: '메모', from: '', to: 'memo', by: '파일' });
        }
      }
    });

    return {
      teachers: nextTeachers,
      changes: changes,
      conflicts: conflicts,
      unmatched: unmatched
    };
  }

  function adoptIncoming(newTeacher, inc) {
    var t = normalizeTeacher(newTeacher);
    var slots = (inc && inc.slots) || {};
    Object.keys(slots).forEach(function (k) {
      var pk = parseKey(k);
      if (!pk) return;
      var v = slots[k];
      t = setConstraint(t, pk.day, pk.isDay ? null : pk.period, v.t, {
        classId: v.classId || '',
        subject: v.subject || '',
        at: v.at || new Date().toISOString(),
        by: v.by || '파일'
      });
    });
    if (inc && inc.memo) {
      t = setMemo(t, inc.memo, { at: inc.memoAt || new Date().toISOString() });
    }
    return t;
  }

  return {
    DAYS: DAYS,
    DEFAULT_DAY_PERIODS: DEFAULT_DAY_PERIODS,
    slotKey: slotKey,
    parseKey: parseKey,
    normalizeTeacher: normalizeTeacher,
    slotState: slotState,
    canAssign: canAssign,
    canMove: canMove,
    pins: pins,
    blockReason: blockReason,
    setConstraint: setConstraint,
    toggleLine: toggleLine,
    setMemo: setMemo,
    availability: availability,
    validate: validate,
    toFile: toFile,
    parseJson: parseJson,
    toCsv: toCsv,
    parseCsv: parseCsv,
    snapshotToIncoming: snapshotToIncoming,
    mergeConstraints: mergeConstraints,
    adoptIncoming: adoptIncoming
  };
});
