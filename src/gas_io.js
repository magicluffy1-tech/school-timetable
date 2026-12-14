/**
 * src/gas_io.js
 * Google Apps Script 백엔드 (build.py에서 shared.js와 합쳐 dist/gas/Code.gs로 빌드)
 * - Script Properties: CLIENT_ID, ADMIN_EMAILS, SHEET_ID
 * - LockService.getScriptLock() (10초) + version 낙관적 잠금
 * - 행 단위 업데이트 최적화(5.4절): 변경 시트 전체 덮어쓰기 대신 id 행만 단일 Range 업데이트
 * - 정적 스냅샷(스냅샷 탭 / JSON) 갱신
 */

var SHEET_SCHEMAS = {
  '설정': ['key', 'value', 'updatedAt'],
  '교사': ['id', 'name', 'subject', 'maxHours', 'unavailableSlots', 'isActive', 'homeroomClassId', 'extraCreativeHours', 'extraSportsHours', 'gradePlanJson', 'subjectsJson', 'isSportsTeacher', 'pinnedSlotsJson', 'constraintMetaJson', 'constraintMemo', 'constraintMemoAt'],
  '학급': ['id', 'grade', 'classNum', 'roomName', 'isActive'],
  '학급수': ['grade', 'classCount'],
  '수업배정': ['id', 'grade', 'classId', 'subject', 'teacherId', 'weeklyHours', 'targetSemesterHours', 'preferDouble', 'excludedSlots', 'excludeReason', 'semester', 'category', 'programName', 'operationType', 'bundleId', 'curriculumRef'],
  '기초시간표': ['slotId', 'dayOfWeek', 'period', 'classId', 'assignId', 'teacherId', 'subject', 'locked', 'blockSize'],
  '변경': ['id', 'seq', 'type', 'status', 'payloadJson', 'version', 'updatedAt'],
  '시험': ['id', 'title', 'date', 'period', 'grade', 'subject', 'isPublic'],
  '사용자': ['email', 'teacherId', 'role', 'isApproved'],
  '기록': ['logId', 'timestamp', 'operatorEmail', 'action', 'targetId', 'detail'],
  '스냅샷': ['key', 'json', 'updatedAt'],
  '편제': ['id', 'grade', 'semester', 'category', 'subject', 'semesterHours', 'weeklyHours', 'department', 'note'],
  '고정칸': ['id', 'dayOfWeek', 'period', 'grade', 'content', 'semester'],
  '진행단계': ['stepNo', 'stepName', 'status', 'confirmedAt', 'version', 'warningReason', 'editingFromVersion'],
  '제출현황': ['teacherId', 'submittedAt', 'version', 'fileName'],
  '학기계획': ['id', 'grade', 'semester', 'weekNo', 'subject', 'hours', 'patternId', 'strategy'],
  '주간패턴': ['patternId', 'grade', 'semester', 'dayOfWeek', 'period', 'classId', 'assignId', 'teacherId', 'subject', 'locked'],
  '주차날짜': ['weekNo', 'semester', 'startDate', 'endDate', 'schoolDays', 'patternId'],
  '교사요구': ['id', 'teacherId', 'kind', 'detailJson', 'priority', 'note', 'submittedAt'],
  '요구반영결과': ['teacherId', 'requestId', 'status', 'reason', 'genVersion'],
  '교사확인': ['teacherId', 'timetableVersion', 'status', 'comment', 'updatedAt'],
  '창체영역': ['code', 'name', 'countHours', 'color'],
  '창체일정': ['id', 'date', 'period', 'grade', 'classId', 'areaCode', 'activityName', 'isVolunteer', 'location', 'teacherId', 'status'],
  '동아리': ['id', 'name', 'teacherId', 'location', 'targetGrades'],
  // 학기 계획·교사 요구·백업 등 전용 시트 매핑이 없는 데이터를 항목 1개 = 1행(JSON)으로 보관
  '컬렉션': ['key', 'idx', 'part', 'json']
};

// 컬렉션 시트에 저장·복원하는 상태 키 (loadFullState_가 시트에서 따로 읽지 않는 것들)
var EXTRA_COLLECTION_KEYS = [
  'backups', 'semesterPlans', 'weeklyPatterns', 'weekDates', 'submissions', 'teacherRequests',
  'requestEvalResults', 'teacherConfirmations', 'creativeAreas', 'creativeSchedules', 'clubs',
  'periodTemplates', 'editDraft',
  'submissionBackups', 'teacherSubmissionStatus', 'adminNegotiationSelections', 'adminVsFileConflicts'
];
var COLLECTION_CHUNK = 45000; // 시트 셀 1칸 5만 자 제한보다 작게 나눠 저장

function getProp_(key) {
  return PropertiesService.getScriptProperties().getProperty(key) || '';
}

function getSpreadsheet_() {
  var sheetId = getProp_('SHEET_ID');
  return sheetId ? SpreadsheetApp.openById(sheetId) : SpreadsheetApp.getActiveSpreadsheet();
}

function ensureSheets_(ss) {
  Object.keys(SHEET_SCHEMAS).forEach(function (name) {
    var sheet = ss.getSheetByName(name);
    if (!sheet) {
      sheet = ss.insertSheet(name);
      sheet.appendRow(SHEET_SCHEMAS[name]);
    } else if (sheet.getLastRow() === 0) {
      sheet.appendRow(SHEET_SCHEMAS[name]);
    }
  });
}

function readSheetRows_(ss, name) {
  var sheet = ss.getSheetByName(name);
  if (!sheet || sheet.getLastRow() <= 1) return [];
  var values = sheet.getDataRange().getValues();
  var headers = values[0];
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var rowObj = {};
    for (var c = 0; c < headers.length; c++) {
      rowObj[headers[c]] = values[i][c];
    }
    rows.push(rowObj);
  }
  return rows;
}

function loadFullState_(ss) {
  ensureSheets_(ss);
  var st = TimetableShared.emptyState();

  var settingsRows = readSheetRows_(ss, '설정');
  settingsRows.forEach(function (r) {
    if (!r.key) return;
    // writeSettings_는 객체를 JSON, 그 밖은 문자열로 쓴다. 숫자·true/false·객체는 JSON으로 되살리고
    // '2026-2', '2026-08-24' 같은 일반 문자열은 그대로 둔다. ("false" 문자열이 참으로 취급되던 문제 방지)
    var raw = r.value;
    if (typeof raw === 'string') {
      try { raw = JSON.parse(raw); } catch (e) {}
    }
    st.settings[r.key] = raw;
  });
  // 학교 이름은 스크립트 속성 SCHOOL_NAME을 우선한다 (없으면 샘플 이름이 그대로 보였음)
  var schoolName = getProp_('SCHOOL_NAME');
  if (schoolName) st.settings.schoolName = schoolName;

  st.teachers = readSheetRows_(ss, '교사').map(function (t) {
    var unavail = t.unavailableSlots;
    if (typeof unavail === 'string' && unavail) {
      try { unavail = JSON.parse(unavail); } catch (e) { unavail = unavail.split(','); }
    } else if (!Array.isArray(unavail)) {
      unavail = [];
    }
    var gradePlan = null;
    if (t.gradePlanJson) {
      try { gradePlan = JSON.parse(t.gradePlanJson); } catch (e) {}
    }
    var subjects = [];
    if (t.subjectsJson) {
      try { subjects = JSON.parse(t.subjectsJson); } catch (e) {}
    }
    if (!Array.isArray(subjects) || !subjects.length) {
      subjects = String(t.subject || '').split(/[,\n\r/]+/).map(function (s) { return s.trim(); }).filter(Boolean);
    }
    var pinnedSlots = [];
    if (t.pinnedSlotsJson) {
      try { pinnedSlots = JSON.parse(t.pinnedSlotsJson); } catch (e) { pinnedSlots = []; }
    }
    var constraintMeta = {};
    if (t.constraintMetaJson) {
      try { constraintMeta = JSON.parse(t.constraintMetaJson); } catch (e) { constraintMeta = {}; }
    }
    return {
      id: String(t.id),
      name: String(t.name),
      subject: String(t.subject),
      subjects: subjects,
      homeroomClassId: String(t.homeroomClassId || ''),
      isSportsTeacher: t.isSportsTeacher === true || t.isSportsTeacher === 'TRUE' || t.isSportsTeacher === 'true',
      maxHours: Number(t.maxHours) || 18,
      extraCreativeHours: Number(t.extraCreativeHours) || 0,
      extraSportsHours: Number(t.extraSportsHours) || 0,
      gradePlan: gradePlan,
      unavailableSlots: unavail,
      pinnedSlots: Array.isArray(pinnedSlots) ? pinnedSlots : [],
      constraintMeta: (constraintMeta && typeof constraintMeta === 'object') ? constraintMeta : {},
      constraintMemo: String(t.constraintMemo || ''),
      constraintMemoAt: String(t.constraintMemoAt || ''),
      isActive: t.isActive !== false && t.isActive !== 'FALSE'
    };
  });

  st.classes = readSheetRows_(ss, '학급').map(function (c) {
    return {
      id: String(c.id),
      grade: Number(c.grade),
      classNum: Number(c.classNum),
      roomName: String(c.roomName),
      isActive: c.isActive !== false && c.isActive !== 'FALSE'
    };
  });

  var ccRows = readSheetRows_(ss, '학급수');
  st.classCounts = { 1: 0, 2: 0, 3: 0 };
  if (ccRows.length > 0) {
    ccRows.forEach(function (r) {
      var g = Number(r.grade);
      if (g >= 1 && g <= 3) st.classCounts[g] = Number(r.classCount) || 0;
    });
  } else {
    st.classes.forEach(function (c) {
      if (c.isActive !== false && st.classCounts[c.grade] != null) st.classCounts[c.grade] += 1;
    });
  }

  st.curriculum = readSheetRows_(ss, '편제').map(function (cu, idx) {
    var semH = Number(cu.semesterHours) || 0;
    return {
      id: String(cu.id || ('CUR_' + (idx + 1))),
      grade: Number(cu.grade),
      semester: Number(cu.semester),
      category: String(cu.category || '교과'),
      subject: String(cu.subject || ''),
      semesterHours: semH,
      weeklyHours: cu.weeklyHours !== '' && cu.weeklyHours != null
        ? Number(cu.weeklyHours)
        : Math.round((semH / 17) * 100) / 100,
      department: String(cu.department || ''),
      note: String(cu.note || '')
    };
  });

  var fsRows = readSheetRows_(ss, '고정칸');
  st.fixedSlots = fsRows.length > 0
    ? fsRows.map(function (r, idx) {
        return {
          id: String(r.id || ('FIX_' + (idx + 1))),
          dayOfWeek: String(r.dayOfWeek || '수'),
          period: Number(r.period) || 6,
          grade: String(r.grade || 'all'),
          content: String(r.content || '창체'),
          semester: String(r.semester || 'all')
        };
      })
    : TimetableShared.clone(TimetableShared.DEFAULT_FIXED_SLOTS);

  var wfRows = readSheetRows_(ss, '진행단계');
  st.workflowSteps = wfRows.length === TimetableShared.WORKFLOW_STEPS.length
    ? wfRows.map(function (w) {
        return {
          stepNo: Number(w.stepNo),
          stepName: String(w.stepName),
          status: String(w.status || 'pending'),
          confirmedAt: w.confirmedAt ? String(w.confirmedAt) : null,
          version: Number(w.version) || 0,
          warningReason: String(w.warningReason || ''),
          editingFromVersion: w.editingFromVersion ? Number(w.editingFromVersion) : undefined
        };
      })
    : TimetableShared.createDefaultWorkflowSteps();

  st.assignments = readSheetRows_(ss, '수업배정').map(function (a) {
    var excl = a.excludedSlots;
    if (typeof excl === 'string' && excl) {
      try { excl = JSON.parse(excl); } catch (e) { excl = excl.split(',').map(function (s) { return s.trim(); }).filter(Boolean); }
    } else if (!Array.isArray(excl)) {
      excl = [];
    }
    return {
      id: String(a.id),
      grade: Number(a.grade),
      semester: a.semester ? Number(a.semester) : undefined,
      classId: String(a.classId),
      category: String(a.category || '교과'),
      subject: String(a.subject),
      programName: String(a.programName || ''),
      teacherId: String(a.teacherId),
      weeklyHours: Number(a.weeklyHours),
      targetSemesterHours: a.targetSemesterHours ? Number(a.targetSemesterHours) : undefined,
      preferDouble: a.preferDouble === true || a.preferDouble === 'TRUE',
      excludedSlots: excl,
      excludeReason: String(a.excludeReason || ''),
      operationType: String(a.operationType || '일반'),
      bundleId: String(a.bundleId || ''),
      curriculumRef: String(a.curriculumRef || '')
    };
  });

  st.baseTimetable = readSheetRows_(ss, '기초시간표').map(function (b) {
    return {
      slotId: String(b.slotId),
      dayOfWeek: String(b.dayOfWeek),
      period: Number(b.period),
      classId: String(b.classId),
      assignId: String(b.assignId),
      teacherId: String(b.teacherId),
      subject: String(b.subject || ''),
      locked: b.locked === true || b.locked === 'TRUE',
      blockSize: Number(b.blockSize) || 1
    };
  });

  st.changes = readSheetRows_(ss, '변경').map(function (ch) {
    var parsed = {};
    try { parsed = JSON.parse(ch.payloadJson || '{}'); } catch (e) {}
    parsed.id = String(ch.id);
    parsed.seq = Number(ch.seq);
    parsed.type = String(ch.type);
    parsed.status = String(ch.status);
    parsed.version = Number(ch.version);
    parsed.updatedAt = String(ch.updatedAt);
    return parsed;
  });

  st.exams = readSheetRows_(ss, '시험').map(function (ex) {
    return {
      id: String(ex.id),
      title: String(ex.title),
      date: String(ex.date),
      period: Number(ex.period),
      grade: Number(ex.grade),
      subject: String(ex.subject),
      isPublic: ex.isPublic !== false && ex.isPublic !== 'FALSE'
    };
  });

  st.users = readSheetRows_(ss, '사용자').map(function (u) {
    return {
      email: String(u.email).toLowerCase(),
      teacherId: String(u.teacherId || ''),
      role: String(u.role || 'teacher'),
      isApproved: u.isApproved === true || u.isApproved === 'TRUE'
    };
  });

  st.logs = readSheetRows_(ss, '기록');
  loadCollections_(ss, st);
  return st;
}

/**
 * 시트 전체를 헤더 + rows로 교체한다.
 * 먼저 덮어쓰고 남는 옛 행·열만 나중에 지워서, 쓰기 도중 실패해도 시트가 빈 채로 남지 않게 한다.
 */
function writeSheetRowsSafely_(sheet, headers, rows) {
  var width = headers.length;
  // setValues는 행마다 칸 수가 범위와 정확히 같아야 하므로 머리글 칸 수에 맞춘다
  rows = (rows || []).map(function (r) {
    var row = r.slice(0, width);
    while (row.length < width) row.push('');
    return row;
  });
  var total = rows.length + 1;
  if (rows.length > 0) {
    // '1-1', '2026-12-10' 등이 Google Sheets에서 날짜로 자동 변환되지 않도록 텍스트 서식 적용
    sheet.getRange(2, 1, rows.length, width).setNumberFormat('@');
  }
  sheet.getRange(1, 1, total, width).setValues([headers].concat(rows));

  var lastRow = sheet.getLastRow();
  if (lastRow > total) {
    sheet.getRange(total + 1, 1, lastRow - total, Math.max(sheet.getLastColumn(), width)).clearContent();
  }
  var lastCol = sheet.getLastColumn();
  if (lastCol > width) {
    sheet.getRange(1, width + 1, total, lastCol - width).clearContent();
  }
}

// ===== 시트 쓰기 도우미 (여러 핸들러가 같은 칸 순서로 쓰도록 한 곳에 모음) =====

function writeSettings_(ss, settings) {
  var nowIso = new Date().toISOString();
  var rows = Object.keys(settings || {}).map(function (k) {
    var val = settings[k];
    return [k, (typeof val === 'object') ? JSON.stringify(val) : String(val), nowIso];
  });
  writeSheetRowsSafely_(ss.getSheetByName('설정'), SHEET_SCHEMAS['설정'], rows);
}

function assignmentRow_(a) {
  return [
    a.id, a.grade, a.classId, a.subject, a.teacherId, a.weeklyHours,
    a.targetSemesterHours || '', Boolean(a.preferDouble),
    JSON.stringify(a.excludedSlots || []), a.excludeReason || '',
    a.semester || '', a.category || '교과', a.programName || '',
    a.operationType || '일반', a.bundleId || '', a.curriculumRef || ''
  ];
}

function writeAssignments_(ss, list) {
  writeSheetRowsSafely_(ss.getSheetByName('수업배정'), SHEET_SCHEMAS['수업배정'], (list || []).map(assignmentRow_));
}

function writeBaseTimetable_(ss, list) {
  writeSheetRowsSafely_(ss.getSheetByName('기초시간표'), SHEET_SCHEMAS['기초시간표'], (list || []).map(function (b) {
    return [b.slotId, b.dayOfWeek, b.period, b.classId, b.assignId, b.teacherId, b.subject || '', Boolean(b.locked), b.blockSize || 1];
  }));
}

function writeClasses_(ss, list) {
  writeSheetRowsSafely_(ss.getSheetByName('학급'), SHEET_SCHEMAS['학급'], (list || []).map(function (c) {
    return [c.id, c.grade, c.classNum, c.roomName, c.isActive !== false];
  }));
}

function writeTeachers_(ss, list) {
  writeSheetRowsSafely_(ss.getSheetByName('교사'), SHEET_SCHEMAS['교사'], (list || []).map(function (t) {
    return [
      t.id, t.name, t.subject, t.maxHours || 18,
      JSON.stringify(t.unavailableSlots || []), t.isActive !== false,
      t.homeroomClassId || '', Number(t.extraCreativeHours) || 0,
      Number(t.extraSportsHours) || 0, t.gradePlan ? JSON.stringify(t.gradePlan) : '',
      JSON.stringify(t.subjects || []), Boolean(t.isSportsTeacher),
      JSON.stringify(t.pinnedSlots || []), JSON.stringify(t.constraintMeta || {}),
      String(t.constraintMemo || ''), String(t.constraintMemoAt || '')
    ];
  }));
}

function writeCurriculum_(ss, list) {
  writeSheetRowsSafely_(ss.getSheetByName('편제'), SHEET_SCHEMAS['편제'], (list || []).map(function (cu, idx) {
    var semH = Number(cu.semesterHours) || 0;
    return [cu.id || ('CUR_' + (idx + 1)), Number(cu.grade), Number(cu.semester), cu.category || '교과',
      cu.subject || '', semH, Math.round((semH / 17) * 100) / 100, cu.department || '', cu.note || ''];
  }));
}

function writeWorkflow_(ss, steps) {
  writeSheetRowsSafely_(ss.getSheetByName('진행단계'), SHEET_SCHEMAS['진행단계'], (steps || []).map(function (s) {
    return [s.stepNo, s.stepName, s.status, s.confirmedAt || '', s.version || 0, s.warningReason || '', s.editingFromVersion || ''];
  }));
}

/**
 * 컬렉션 시트: 키마다 첫 행(idx -1)에 배열 표시 또는 값 전체, 배열이면 항목마다 1행(idx 0..n-1).
 * 긴 JSON은 COLLECTION_CHUNK 단위로 part를 나눠 저장한다.
 */
function pushCollectionRows_(rows, key, idx, json) {
  var part = 0;
  for (var off = 0; off === 0 || off < json.length; off += COLLECTION_CHUNK) {
    rows.push([key, idx, part++, json.slice(off, off + COLLECTION_CHUNK)]);
  }
}

function saveCollections_(ss, st, keys) {
  var rows = readSheetRows_(ss, '컬렉션').filter(function (r) {
    return keys.indexOf(String(r.key)) === -1;
  }).map(function (r) {
    return [String(r.key), Number(r.idx), Number(r.part) || 0, String(r.json)];
  });
  keys.forEach(function (k) {
    var v = st[k];
    if (v === undefined) return; // 삭제된 값(예: 확정 후 editDraft)은 행을 남기지 않는다
    var isArr = Array.isArray(v);
    pushCollectionRows_(rows, k, -1, isArr ? '"__array__"' : JSON.stringify(v));
    if (isArr) v.forEach(function (item, i) { pushCollectionRows_(rows, k, i, JSON.stringify(item)); });
  });
  writeSheetRowsSafely_(ss.getSheetByName('컬렉션'), SHEET_SCHEMAS['컬렉션'], rows);
}

function loadCollections_(ss, st) {
  var byKey = {};
  readSheetRows_(ss, '컬렉션').forEach(function (r) {
    var k = String(r.key);
    if (EXTRA_COLLECTION_KEYS.indexOf(k) === -1) return;
    var idx = Number(r.idx);
    byKey[k] = byKey[k] || {};
    (byKey[k][idx] = byKey[k][idx] || [])[Number(r.part) || 0] = String(r.json);
  });
  Object.keys(byKey).forEach(function (k) {
    var parts = byKey[k];
    if (!parts[-1]) return;
    var head = JSON.parse(parts[-1].join(''));
    if (head !== '__array__') {
      st[k] = head;
      return;
    }
    st[k] = Object.keys(parts).map(Number).filter(function (i) { return i >= 0; })
      .sort(function (a, b) { return a - b; })
      .map(function (i) { return JSON.parse(parts[i].join('')); });
  });
}

function upsertChangeRow_(ss, changeObj) {
  var sheet = ss.getSheetByName('변경');
  var values = sheet.getDataRange().getValues();
  var rowData = [
    String(changeObj.id),
    changeObj.seq,
    String(changeObj.type),
    String(changeObj.status),
    JSON.stringify(changeObj),
    changeObj.version,
    String(changeObj.updatedAt || new Date().toISOString())
  ];

  for (var r = 1; r < values.length; r++) {
    if (String(values[r][0]) === String(changeObj.id)) {
      var rg = sheet.getRange(r + 1, 1, 1, rowData.length);
      rg.setNumberFormat('@');
      rg.setValues([rowData]);
      return;
    }
  }
  sheet.appendRow(rowData);
}

function appendLogRow_(ss, logObj) {
  if (!logObj) return;
  var sheet = ss.getSheetByName('기록');
  sheet.appendRow([
    logObj.logId,
    logObj.timestamp,
    logObj.operatorEmail,
    logObj.action,
    logObj.targetId,
    logObj.detail
  ]);
}

function updateSnapshotSheet_(ss, state) {
  var sheet = ss.getSheetByName('스냅샷');
  var pub = TimetableShared.publicView(state);
  var nowIso = new Date().toISOString();
  var json = JSON.stringify(pub);
  // 셀 1칸은 5만 자까지라 학급이 많은 학교에서는 한 칸에 담을 수 없다 → 'public_timetable#0', '#1' … 로 나눠 저장
  var rows = [];
  for (var off = 0, n = 0; off === 0 || off < json.length; off += COLLECTION_CHUNK, n++) {
    rows.push(['public_timetable#' + n, json.slice(off, off + COLLECTION_CHUNK), nowIso]);
  }
  writeSheetRowsSafely_(sheet, SHEET_SCHEMAS['스냅샷'], rows);
  return pub;
}

function verifyGoogleIdToken_(idToken, ss) {
  if (!idToken) {
    return { ok: false, errorCode: 'UNAUTHORIZED', error: '인증 토큰이 없습니다.' };
  }
  var expectedClientId = getProp_('CLIENT_ID');
  if (!expectedClientId) {
    return { ok: false, errorCode: 'SERVER_CONFIG_ERROR', error: '서버에 CLIENT_ID 스크립트 속성이 설정되지 않았습니다.' };
  }
  var resp = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken), {
    muteHttpExceptions: true
  });
  if (resp.getResponseCode() !== 200) {
    return { ok: false, errorCode: 'UNAUTHORIZED', error: '유효하지 않거나 만료된 Google 토큰입니다.' };
  }
  var info = JSON.parse(resp.getContentText());
  if (info.aud !== expectedClientId) {
    return { ok: false, errorCode: 'UNAUTHORIZED', error: '토큰 대상(CLIENT_ID)이 일치하지 않습니다.' };
  }
  if (info.email_verified !== true && info.email_verified !== 'true') {
    return { ok: false, errorCode: 'UNAUTHORIZED', error: '이메일 인증이 완료되지 않은 Google 계정입니다.' };
  }
  var email = String(info.email || '').toLowerCase();
  var adminEmails = getProp_('ADMIN_EMAILS').toLowerCase().split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  var users = readSheetRows_(ss, '사용자');
  var found = null;
  for (var i = 0; i < users.length; i++) {
    if (String(users[i].email).toLowerCase() === email) {
      found = users[i];
      break;
    }
  }

  var isAdmin = adminEmails.indexOf(email) !== -1 || (found && found.role === 'admin');
  if (!isAdmin && !found) {
    return {
      ok: false,
      needsSignup: true,
      email: email,
      errorCode: 'PENDING_APPROVAL',
      error: '신규 가입 신청이 접수되었습니다(' + email + '). 관리자 승인 후 로그인할 수 있습니다.'
    };
  }
  if (!isAdmin && found.isApproved !== true && found.isApproved !== 'TRUE') {
    return {
      ok: false,
      errorCode: 'PENDING_APPROVAL',
      error: '관리자 승인 대기 중인 계정입니다: ' + email
    };
  }

  return {
    ok: true,
    user: {
      email: email,
      teacherId: found ? String(found.teacherId || '') : '',
      role: isAdmin ? 'admin' : 'teacher',
      isApproved: true
    }
  };
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  var ss = getSpreadsheet_();
  var st = loadFullState_(ss);
  TimetableShared.expireOverdueChanges(st);
  return jsonOut_({ ok: true, data: TimetableShared.publicView(st) });
}

/**
 * 결보강·교체 상태가 바뀔 때 메일로 알린다 (앱이 닫혀 있어도 놓치지 않게).
 *  - 새 신청(requested) → 상대 교사 / 수락됨(accepted) → 관리자 / 반영(applied)·반려(rejected) → 신청자
 * 메일에는 교사 이름·날짜·교시·반만 넣는다 (학생 정보 없음). 실패해도 변경 처리는 그대로 진행한다.
 */
function notifyChangeByMail_(ss, state, change, prevStatus) {
  try {
    if (typeof MailApp === 'undefined' || !change || change.status === prevStatus) return;
    var users = readSheetRows_(ss, '사용자').filter(function (u) {
      return u.email && (u.isApproved === true || String(u.isApproved).toUpperCase() === 'TRUE');
    });
    var to = [];
    var subject = '';
    var lead = '';
    if (change.status === 'requested' && change.partnerId) {
      to = users.filter(function (u) { return String(u.teacherId) === String(change.partnerId); });
      subject = '[시간표] 수업 교체 신청이 도착했습니다';
      lead = '수락 또는 반려해 주세요.';
    } else if (change.status === 'accepted') {
      to = users.filter(function (u) { return u.role === 'admin'; });
      subject = '[시간표] 승인할 신청이 있습니다';
      lead = '상대 교사가 수락했습니다. 승인해 주세요.';
    } else if (change.status === 'applied' || change.status === 'rejected') {
      to = users.filter(function (u) { return String(u.teacherId) === String(change.requesterId); });
      subject = change.status === 'applied' ? '[시간표] 신청한 교체가 반영되었습니다' : '[시간표] 신청한 교체가 반려·만료되었습니다';
      lead = change.status === 'applied' ? '시간표에 반영되었습니다.' : '반려되었거나 기한이 지났습니다.';
    }
    if (!to.length) return;
    if (MailApp.getRemainingDailyQuota() < to.length + 3) return;
    var nameOf = function (tid) {
      var t = (state.teachers || []).filter(function (x) { return String(x.id) === String(tid); })[0];
      return t ? t.name : String(tid || '');
    };
    var it = (change.items && change.items[0]) || {};
    var lines = [lead, '',
      '신청자: ' + nameOf(change.requesterId) + (change.partnerId ? ' / 상대: ' + nameOf(change.partnerId) : ''),
      '수업: ' + (it.date || '') + ' ' + (it.period ? it.period + '교시 ' : '') + (it.classId || '')];
    if (change.status === 'requested' && change.expiresAt) {
      lines.push('응답 기한: ' + Utilities.formatDate(new Date(change.expiresAt), 'Asia/Seoul', 'M월 d일 HH:mm') + ' (수업 20분 전에 자동 만료)');
    }
    lines.push('', '시간표 앱의 [결보강·교체]에서 처리하세요.');
    var body = lines.join('\n');
    to.forEach(function (u) { MailApp.sendEmail(String(u.email), subject, body); });
  } catch (err) {
    // 메일 실패(권한·한도)가 변경 처리를 막지 않게 한다
    try { console.error('notifyChangeByMail_ 실패: ' + err); } catch (e2) {}
  }
}

function doPost(e) {
  var body = {};
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return jsonOut_({ ok: false, errorCode: 'BAD_JSON', error: '요청 JSON 파싱 실패' });
  }

  var ss = getSpreadsheet_();
  var auth = verifyGoogleIdToken_(body.idToken, ss);
  if (!auth.ok) {
    if (auth.needsSignup && auth.email) {
      var signupLock = LockService.getScriptLock();
      if (signupLock.tryLock(5000)) {
        try {
          var existUsers = readSheetRows_(ss, '사용자');
          var already = existUsers.some(function (u) { return String(u.email).toLowerCase() === auth.email; });
          if (!already) {
            ss.getSheetByName('사용자').appendRow([auth.email, '', 'teacher', false]);
          }
        } finally {
          signupLock.releaseLock();
        }
      }
    }
    return jsonOut_(auth);
  }

  if (body.action === 'privateView') {
    var stRead = loadFullState_(ss);
    TimetableShared.expireOverdueChanges(stRead);
    return jsonOut_({
      ok: true,
      user: auth.user,
      data: TimetableShared.privateView(stRead, auth.user)
    });
  }

  // 쓰기 트랜잭션 전 구간 LockService 적용 (최대 10초)
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return jsonOut_({ ok: false, errorCode: 'LOCK_TIMEOUT', error: '서버 동시 작업 대기 시간이 초과되었습니다.' });
  }

  try {
    var st = loadFullState_(ss);

    if (body.action === 'mutate') {
      // 교사 연결(teacherId)이 없는 일반 교사는 남의 이름으로 신청·수락·취소할 수 있게 되므로 막는다
      if (auth.user.role !== 'admin' && !auth.user.teacherId) {
        return jsonOut_({ ok: false, errorCode: 'FORBIDDEN', error: '관리자가 사용자 목록에서 이 계정에 교사를 연결해야 신청·수락할 수 있습니다.' });
      }
      var prevLogLen = st.logs.length;
      var prevStatus = {};
      (st.changes || []).forEach(function (c) { prevStatus[c.id] = c.status; });
      var res = TimetableShared.mutate(st, body.payload, {
        actorEmail: auth.user.email,
        role: auth.user.role,
        teacherId: auth.user.teacherId
      });
      if (!res.ok) {
        return jsonOut_({
          ok: false,
          errorCode: res.errorCode,
          error: res.error,
          data: TimetableShared.privateView(res.state, auth.user)
        });
      }

      // 자동 만료된 다른 변경 건들도 시트에 저장해 반복 AUTO_EXPIRE 로그 방지
      if (Array.isArray(res.expiredIds) && res.expiredIds.length > 0) {
        res.expiredIds.forEach(function (eid) {
          var expObj = (res.state.changes || []).filter(function (c) { return c.id === eid; })[0];
          if (expObj) upsertChangeRow_(ss, expObj);
        });
      }

      if (res.change) {
        upsertChangeRow_(ss, res.change);
        notifyChangeByMail_(ss, res.state, res.change, prevStatus[res.change.id]);
      }
      for (var i = prevLogLen; i < res.state.logs.length; i++) {
        appendLogRow_(ss, res.state.logs[i]);
      }

      var pubSnap = null;
      if (res.change && (res.change.status === 'applied' || res.change.status === 'cancelled')) {
        pubSnap = updateSnapshotSheet_(ss, res.state);
      }

      return jsonOut_({
        ok: true,
        change: res.change,
        data: TimetableShared.privateView(res.state, auth.user),
        publicSnapshot: pubSnap
      });
    }

    if (body.action === 'saveBaseTimetable') {
      if (auth.user.role !== 'admin') {
        return jsonOut_({ ok: false, errorCode: 'FORBIDDEN', error: '관리자만 기초 시간표를 저장할 수 있습니다.' });
      }
      var sheet = ss.getSheetByName('기초시간표');
      var rows = (body.baseTimetable || []).map(function (b) {
        return [b.slotId, b.dayOfWeek, b.period, b.classId, b.assignId, b.teacherId, b.subject || '', Boolean(b.locked), b.blockSize || 1];
      });
      writeSheetRowsSafely_(sheet, SHEET_SCHEMAS['기초시간표'], rows);
      st.baseTimetable = body.baseTimetable || [];
      updateSnapshotSheet_(ss, st);
      return jsonOut_({ ok: true, data: TimetableShared.privateView(st, auth.user) });
    }

    if (body.action === 'saveClassCounts') {
      if (auth.user.role !== 'admin') {
        return jsonOut_({ ok: false, errorCode: 'FORBIDDEN', error: '관리자만 학급 수 및 특별실 설정을 변경할 수 있습니다.' });
      }
      var p = body.payload || {};
      var syncRes = TimetableShared.syncClassesWithCounts(st, p.classCounts || st.classCounts);
      st.classes = syncRes.classes;
      st.classCounts = syncRes.classCounts;

      var ccSheet = ss.getSheetByName('학급수');
      writeSheetRowsSafely_(ccSheet, SHEET_SCHEMAS['학급수'], [
        [1, st.classCounts[1]],
        [2, st.classCounts[2]],
        [3, st.classCounts[3]]
      ]);

      var cSheet2 = ss.getSheetByName('학급');
      var cRows2 = st.classes.map(function (c) {
        return [c.id, c.grade, c.classNum, c.roomName, c.isActive !== false];
      });
      writeSheetRowsSafely_(cSheet2, SHEET_SCHEMAS['학급'], cRows2);

      if (p.specialRooms) {
        st.settings.specialRooms = Object.assign({}, TimetableShared.DEFAULT_SPECIAL_ROOMS, p.specialRooms);
      }
      if (p.defaultTeacherMaxHours != null) {
        st.settings.defaultTeacherMaxHours = Math.max(1, Number(p.defaultTeacherMaxHours) || 18);
      }
      if (p.subjectChoiceMode) {
        st.settings.subjectChoiceMode = p.subjectChoiceMode;
      }
      writeSettings_(ss, st.settings);

      updateSnapshotSheet_(ss, st);
      return jsonOut_({ ok: true, data: TimetableShared.privateView(st, auth.user), warnings: syncRes.warnings });
    }

    if (body.action === 'saveFixedSlots') {
      if (auth.user.role !== 'admin') {
        return jsonOut_({ ok: false, errorCode: 'FORBIDDEN', error: '관리자만 고정 칸을 저장할 수 있습니다.' });
      }
      st.fixedSlots = body.fixedSlots || [];
      if (body.dayPeriods) {
        st.settings.dayPeriods = body.dayPeriods;
      }
      var fsSheet = ss.getSheetByName('고정칸');
      var fsRowsOut = st.fixedSlots.map(function (fs, idx) {
        return [
          fs.id || ('FIX_' + (idx + 1)),
          fs.dayOfWeek,
          Number(fs.period),
          String(fs.grade || 'all'),
          fs.content || '창체',
          String(fs.semester || 'all')
        ];
      });
      writeSheetRowsSafely_(fsSheet, SHEET_SCHEMAS['고정칸'], fsRowsOut);
      if (body.dayPeriods) writeSettings_(ss, st.settings); // 요일별 교시 수 변경도 시트에 남긴다
      var fsWarnings = TimetableShared.validateFixedSlotsWithDayPeriods(st.fixedSlots, st.settings.dayPeriods);
      updateSnapshotSheet_(ss, st);
      return jsonOut_({ ok: true, data: TimetableShared.privateView(st, auth.user), warnings: fsWarnings });
    }

    if (body.action === 'confirmWorkflowStep') {
      if (auth.user.role !== 'admin') {
        return jsonOut_({ ok: false, errorCode: 'FORBIDDEN', error: '관리자만 단계를 확정할 수 있습니다.' });
      }
      var cRes = TimetableShared.confirmWorkflowStep(st, body.stepNo, new Date().toISOString());
      if (!cRes.ok) return jsonOut_(cRes);
      writeWorkflow_(ss, st.workflowSteps);
      saveCollections_(ss, st, ['editDraft']); // 확정하면 편집 초안이 지워진다
      updateSnapshotSheet_(ss, st);
      return jsonOut_({ ok: true, data: TimetableShared.privateView(st, auth.user), step: cRes.step });
    }

    if (body.action === 'rollbackFromStep') {
      if (auth.user.role !== 'admin') {
        return jsonOut_({ ok: false, errorCode: 'FORBIDDEN', error: '관리자만 단계를 초기화할 수 있습니다.' });
      }
      var rbRes = TimetableShared.rollbackFromStep(st, body.fromStepNo, body.reason, new Date().toISOString());
      // 초기화는 수업배정·기초시간표·학기계획 등을 비우고 백업을 남기므로 모두 시트에 반영한다
      writeWorkflow_(ss, st.workflowSteps);
      writeAssignments_(ss, st.assignments);
      writeBaseTimetable_(ss, st.baseTimetable);
      saveCollections_(ss, st, EXTRA_COLLECTION_KEYS);
      updateSnapshotSheet_(ss, st);
      return jsonOut_({ ok: true, data: TimetableShared.privateView(st, auth.user), warning: rbRes.warning, backedUp: rbRes.backedUp });
    }

    if (body.action === 'beginEditWorkflowStep' || body.action === 'cancelEditWorkflowStep') {
      if (auth.user.role !== 'admin') {
        return jsonOut_({ ok: false, errorCode: 'FORBIDDEN', error: '관리자 전용입니다.' });
      }
      var isBegin = body.action === 'beginEditWorkflowStep';
      var edRes = isBegin
        ? TimetableShared.beginEditWorkflowStep(st, body.stepNo, new Date().toISOString())
        : TimetableShared.cancelEditWorkflowStep(st, body.stepNo);
      if (!edRes.ok) return jsonOut_(edRes);
      writeWorkflow_(ss, st.workflowSteps);
      if (!isBegin) {
        // 편집 취소는 편제·학급·교사·수업배정·설정·제출현황을 편집 시작 시점으로 되돌린다
        writeCurriculum_(ss, st.curriculum);
        writeClasses_(ss, st.classes);
        writeTeachers_(ss, st.teachers);
        writeAssignments_(ss, st.assignments);
        writeSettings_(ss, st.settings);
      }
      saveCollections_(ss, st, ['editDraft', 'submissions']);
      updateSnapshotSheet_(ss, st);
      return jsonOut_({ ok: true, data: TimetableShared.privateView(st, auth.user), step: edRes.step });
    }

    if (body.action === 'saveCollection') {
      if (auth.user.role !== 'admin') {
        return jsonOut_({ ok: false, errorCode: 'FORBIDDEN', error: '관리자만 데이터를 저장할 수 있습니다.' });
      }
      // 사용자·변경 이력 등 핵심 데이터를 이 경로로 덮어쓰지 못하게 허용 목록만 받는다
      if (EXTRA_COLLECTION_KEYS.indexOf(body.key) === -1 || body.key === 'editDraft' || body.key === 'backups') {
        return jsonOut_({ ok: false, errorCode: 'BAD_REQUEST', error: '저장할 수 없는 데이터 종류입니다: ' + body.key });
      }
      st[body.key] = body.value;
      saveCollections_(ss, st, [body.key]);
      updateSnapshotSheet_(ss, st);
      return jsonOut_({ ok: true, data: TimetableShared.privateView(st, auth.user) });
    }

    if (body.action === 'submitTeacherConfirmation') {
      var p = body.payload || {};
      var tid = p.teacherId || auth.user.teacherId;
      if (auth.user.role !== 'admin' && auth.user.teacherId && tid !== auth.user.teacherId) {
        return jsonOut_({ ok: false, errorCode: 'FORBIDDEN', error: '본인 확인만 제출할 수 있습니다.' });
      }
      var kcSheet = ss.getSheetByName('교사확인');
      if (!Array.isArray(st.teacherConfirmations)) st.teacherConfirmations = [];
      var idx = -1;
      for (var ci = 0; ci < st.teacherConfirmations.length; ci++) {
        if (st.teacherConfirmations[ci].teacherId === tid) { idx = ci; break; }
      }
      var rec = {
        teacherId: tid,
        timetableVersion: p.timetableVersion || 'v1',
        status: p.status || 'confirmed',
        comment: p.comment || '',
        updatedAt: new Date().toISOString()
      };
      if (idx !== -1) st.teacherConfirmations[idx] = rec;
      else st.teacherConfirmations.push(rec);
      writeSheetRowsSafely_(kcSheet, SHEET_SCHEMAS['교사확인'], st.teacherConfirmations.map(function (c) {
        return [c.teacherId, c.timetableVersion, c.status, c.comment, c.updatedAt];
      }));
      saveCollections_(ss, st, ['teacherConfirmations']); // 다음 요청에서도 앞선 교사들의 확인이 남도록
      updateSnapshotSheet_(ss, st);
      return jsonOut_({ ok: true, data: TimetableShared.privateView(st, auth.user), confirmation: rec });
    }

    if (body.action === 'saveSemesterConfig') {
      if (auth.user.role !== 'admin') {
        return jsonOut_({ ok: false, errorCode: 'FORBIDDEN', error: '관리자만 학기 설정을 저장할 수 있습니다.' });
      }
      var patch = body.settingsPatch || {};
      Object.keys(patch).forEach(function (k) {
        st.settings[k] = patch[k];
      });
      // 텍스트 서식으로 통째로 다시 써서 '2026-08-24' 같은 값이 날짜로 바뀌지 않게 한다
      writeSettings_(ss, st.settings);
      if (body.assignmentTargets && typeof body.assignmentTargets === 'object') {
        st.assignments = (st.assignments || []).map(function (a) {
          if (body.assignmentTargets[a.id] !== undefined) {
            a.targetSemesterHours = Number(body.assignmentTargets[a.id]);
          }
          return a;
        });
        // 수업배정 16칸 전체를 쓴다(예전에는 10칸만 써서 setValues 크기 오류 + 학기·구분 등 유실)
        writeAssignments_(ss, st.assignments);
      }
      return jsonOut_({ ok: true, data: TimetableShared.privateView(st, auth.user) });
    }

    if (body.action === 'saveMasterData') {
      if (auth.user.role !== 'admin') {
        return jsonOut_({ ok: false, errorCode: 'FORBIDDEN', error: '관리자만 기초자료를 저장할 수 있습니다.' });
      }
      var mp = body.masterPayload || {};
      if (Array.isArray(mp.classes)) {
        writeClasses_(ss, mp.classes); // 5칸(isActive 포함). 예전 4칸 쓰기는 setValues 크기 오류로 저장 실패
        st.classes = mp.classes;
      }
      if (Array.isArray(mp.teachers)) {
        writeTeachers_(ss, mp.teachers);
        st.teachers = mp.teachers;
      }
      if (Array.isArray(mp.assignments)) {
        var seenAssignKeys = {};
        var dedupAssigns = [];
        for (var ai = mp.assignments.length - 1; ai >= 0; ai--) {
          var ca = mp.assignments[ai];
          if (!ca) continue;
          var aKey = (Number(ca.semester || 1)) + '||' + String(ca.classId || '').trim() + '||' + TimetableShared.subjectMatchKey(ca.subject || '');
          if (seenAssignKeys[aKey]) continue;
          seenAssignKeys[aKey] = true;
          dedupAssigns.unshift(ca);
        }
        var aSheet = ss.getSheetByName('수업배정');
        var aRows = dedupAssigns.map(function (a) {
          return [
            a.id, a.grade, a.classId, a.subject, a.teacherId, a.weeklyHours,
            a.targetSemesterHours || '', Boolean(a.preferDouble),
            JSON.stringify(a.excludedSlots || []), a.excludeReason || '',
            a.semester || '', a.category || '교과', a.programName || '',
            a.operationType || '일반', a.bundleId || '', a.curriculumRef || ''
          ];
        });
        writeSheetRowsSafely_(aSheet, SHEET_SCHEMAS['수업배정'], aRows);
        st.assignments = dedupAssigns;
      }
      if (Array.isArray(mp.baseTimetable)) {
        st.baseTimetable = mp.baseTimetable;
        var bSheetReplace = ss.getSheetByName('기초시간표');
        var bRowsReplace = st.baseTimetable.map(function (b) {
          return [b.slotId, b.dayOfWeek, b.period, b.classId, b.assignId, b.teacherId, b.subject || '', Boolean(b.locked), b.blockSize || 1];
        });
        writeSheetRowsSafely_(bSheetReplace, SHEET_SCHEMAS['기초시간표'], bRowsReplace);
      } else if (Array.isArray(mp.lockedSlots)) {
        var unlocked = (st.baseTimetable || []).filter(function (s) { return !s.locked; });
        var newLocked = mp.lockedSlots.map(function (lk, idx) {
          return {
            slotId: lk.slotId || ('LOCK_' + (idx + 1)),
            dayOfWeek: lk.dayOfWeek,
            period: Number(lk.period),
            classId: lk.classId,
            assignId: lk.assignId || 'LOCKED_CUSTOM',
            teacherId: lk.teacherId || 'NONE',
            subject: lk.subject || '창체',
            locked: true,
            blockSize: 1
          };
        });
        st.baseTimetable = newLocked.concat(unlocked);
        var bSheet = ss.getSheetByName('기초시간표');
        var bRows = st.baseTimetable.map(function (b) {
          return [b.slotId, b.dayOfWeek, b.period, b.classId, b.assignId, b.teacherId, b.subject || '', Boolean(b.locked), b.blockSize || 1];
        });
        writeSheetRowsSafely_(bSheet, SHEET_SCHEMAS['기초시간표'], bRows);
      }
      updateSnapshotSheet_(ss, st);
      return jsonOut_({ ok: true, data: TimetableShared.privateView(st, auth.user) });
    }

    if (body.action === 'saveExams') {
      if (auth.user.role !== 'admin') {
        return jsonOut_({ ok: false, errorCode: 'FORBIDDEN', error: '관리자만 시험 시간표를 저장할 수 있습니다.' });
      }
      var eSheet = ss.getSheetByName('시험');
      var eRows = (body.exams || []).map(function (ex) {
        return [ex.id, ex.title, ex.date, Number(ex.period), Number(ex.grade), ex.subject, ex.isPublic !== false];
      });
      writeSheetRowsSafely_(eSheet, SHEET_SCHEMAS['시험'], eRows);
      st.exams = body.exams || [];
      updateSnapshotSheet_(ss, st);
      return jsonOut_({ ok: true, data: TimetableShared.privateView(st, auth.user) });
    }

    if (body.action === 'saveCurriculum') {
      if (auth.user.role !== 'admin') {
        return jsonOut_({ ok: false, errorCode: 'FORBIDDEN', error: '관리자만 교육과정 편제를 저장할 수 있습니다.' });
      }
      var curSheet = ss.getSheetByName('편제');
      var curItems = body.curriculum || [];
      var curRows = curItems.map(function (cu, idx) {
        var semH = Number(cu.semesterHours) || 0;
        var wkH = Math.round((semH / 17) * 100) / 100;
        return [
          cu.id || ('CUR_' + (idx + 1)),
          Number(cu.grade),
          Number(cu.semester),
          cu.category || '교과',
          cu.subject || '',
          semH,
          wkH,
          cu.department || '',
          cu.note || ''
        ];
      });
      writeSheetRowsSafely_(curSheet, SHEET_SCHEMAS['편제'], curRows);
      st.curriculum = curItems;
      updateSnapshotSheet_(ss, st);
      return jsonOut_({ ok: true, data: TimetableShared.privateView(st, auth.user) });
    }

    if (body.action === 'saveUsers') {
      if (auth.user.role !== 'admin') {
        return jsonOut_({ ok: false, errorCode: 'FORBIDDEN', error: '관리자만 사용자 권한을 변경할 수 있습니다.' });
      }
      var uSheet = ss.getSheetByName('사용자');
      uSheet.clearContents();
      uSheet.appendRow(SHEET_SCHEMAS['사용자']);
      var uRows = (body.users || []).map(function (u) {
        return [String(u.email).toLowerCase(), u.teacherId || '', u.role || 'teacher', Boolean(u.isApproved)];
      });
      if (uRows.length) {
        uSheet.getRange(2, 1, uRows.length, SHEET_SCHEMAS['사용자'].length).setValues(uRows);
      }
      st.users = body.users || [];
      return jsonOut_({ ok: true, data: TimetableShared.privateView(st, auth.user) });
    }

    return jsonOut_({ ok: false, errorCode: 'UNKNOWN_ACTION', error: '지원하지 않는 action입니다.' });
  } finally {
    lock.releaseLock();
  }
}
