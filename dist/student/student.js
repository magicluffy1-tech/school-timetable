/**
 * src/student.js
 * 학생용 웹앱 (dist/student/)
 * - 로그인 없음, 학급 고정 뷰(localStorage 저장)
 * - applied 상태만 반영된 publicView 실시간 렌더링 + 오프라인 캐시/정적 스냅샷 지원
 */
(function (root) {
  'use strict';

  var Shared = root.TimetableShared;
  var Common = root.TimetableCommon;
  var CLASS_STORAGE_KEY = 'student_selected_class_v1';
  var CACHE_STORAGE_KEY = 'student_public_cache_v1';

  var server = Common.getServer();
  var currentData = null;
  var currentWeekBase = Common.getSchoolWeekBase(new Date());
  var selectedClassId = null;
  var lastLoadedAt = 0;
  var selectedDayIdx = null; // 일일 보기에서 고른 요일 (null이면 오늘)
  var VIEW_KEY = 'student_view_mode_v1';
  // 일일/주간: 고른 적이 있으면 그것, 없으면 휴대폰은 일일·넓은 화면은 주간
  var viewMode = (function () {
    try { var v = localStorage.getItem(VIEW_KEY); if (v === 'day' || v === 'week') return v; } catch (e) {}
    return (typeof window !== 'undefined' && window.innerWidth <= 640) ? 'day' : 'week';
  })();

  function applyViewMode() {
    var card = document.getElementById('student-tt-card');
    if (card) {
      card.classList.toggle('mode-day', viewMode === 'day');
      card.classList.toggle('mode-week', viewMode === 'week');
    }
    document.querySelectorAll('[data-view-mode]').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-view-mode') === viewMode);
      b.setAttribute('aria-pressed', String(b.getAttribute('data-view-mode') === viewMode));
    });
  }

  function init() {
    if (typeof localStorage !== 'undefined') {
      selectedClassId = localStorage.getItem(CLASS_STORAGE_KEY);
    }

    bindEvents();
    loadAndRender();

    // 휴대폰에서 다른 앱을 보다 돌아오면(30초 이상 지났을 때) 바뀐 시간표를 다시 받는다
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && Date.now() - lastLoadedAt > 30000) loadAndRender();
    });

    // 동일 브라우저의 교사 탭에서 DemoServer 데이터가 갱신되면 학생용 시간표도 즉시 자동 반영
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', function (e) {
        if (e.key === 'school_timetable_demo_state_v1') {
          loadAndRender();
        }
      });
    }

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(function () {});
    }
  }

  function bindEvents() {
    var classSel = document.getElementById('student-class-select');
    if (classSel) {
      classSel.addEventListener('change', function (e) {
        selectedClassId = e.target.value;
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(CLASS_STORAGE_KEY, selectedClassId);
        }
        renderTimetable();
        renderExams();
      });
    }

    var prevBtn = document.getElementById('btn-prev-week');
    var nextBtn = document.getElementById('btn-next-week');
    var todayBtn = document.getElementById('btn-this-week');
    var refreshBtn = document.getElementById('btn-refresh');

    document.querySelectorAll('[data-view-mode]').forEach(function (b) {
      b.addEventListener('click', function () {
        viewMode = b.getAttribute('data-view-mode');
        try { localStorage.setItem(VIEW_KEY, viewMode); } catch (e) {}
        applyViewMode();
      });
    });
    applyViewMode();

    if (prevBtn) prevBtn.addEventListener('click', function () {
      selectedDayIdx = null;
      currentWeekBase = Common.addDays(currentWeekBase, -7);
      renderTimetable();
    });
    if (nextBtn) nextBtn.addEventListener('click', function () {
      selectedDayIdx = null;
      currentWeekBase = Common.addDays(currentWeekBase, 7);
      renderTimetable();
    });
    if (todayBtn) todayBtn.addEventListener('click', function () {
      selectedDayIdx = null;
      currentWeekBase = Common.getSchoolWeekBase(new Date());
      renderTimetable();
    });
    if (refreshBtn) refreshBtn.addEventListener('click', loadAndRender);
  }

  async function loadAndRender() {
    var statusBadge = document.getElementById('sync-status');
    try {
      var res = await server.fetchPublicView();
      if (res && res.ok && res.data) {
        currentData = res.data;
        lastLoadedAt = Date.now();
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(currentData));
        }
        if (statusBadge) {
          statusBadge.textContent = res.fromSnapshot ? '스냅샷 동기화' : '실시간 동기화';
          statusBadge.className = 'badge badge-success';
        }
      }
    } catch (err) {
      if (typeof localStorage !== 'undefined') {
        var cached = localStorage.getItem(CACHE_STORAGE_KEY);
        if (cached) {
          currentData = JSON.parse(cached);
          if (statusBadge) {
            statusBadge.textContent = '오프라인 캐시';
            statusBadge.className = 'badge badge-warn';
          }
          Common.showToast('네트워크 연결이 원활하지 않아 저장된 시간표를 표시합니다.', 'warn');
        }
      }
    }

    if (currentData) {
      populateClassSelector();
      renderTimetable();
      renderExams();
    }
  }

  function populateClassSelector() {
    var sel = document.getElementById('student-class-select');
    if (!sel || !currentData) return;
    var classes = currentData.classes || [];
    if (!selectedClassId || !classes.some(function (c) { return c.id === selectedClassId; })) {
      selectedClassId = classes[0] ? classes[0].id : '';
    }

    sel.innerHTML = classes.map(function (c) {
      return '<option value="' + Common.escapeHtml(c.id) + '"' +
        (c.id === selectedClassId ? ' selected' : '') + '>' +
        Common.escapeHtml(c.roomName || c.id) + '</option>';
    }).join('');
  }

  function renderTimetable() {
    var tbody = document.getElementById('student-timetable-body');
    var headerRow = document.getElementById('student-timetable-head');
    var schoolTitle = document.getElementById('school-title');
    if (!tbody || !headerRow || !currentData) return;

    if (schoolTitle && currentData.settings) {
      schoolTitle.textContent = (currentData.settings.schoolName || '학교') + ' 학생 시간표';
    }

    var week = Common.getWeekDates(currentWeekBase);
    var periodsPerDay = (currentData.settings && currentData.settings.periodsPerDay) || 7;

    headerRow.innerHTML = '<th>교시</th>' + week.map(function (w) {
      return '<th>' + w.dayOfWeek + '<br><span class="muted">' + w.shortDate + '</span></th>';
    }).join('');

    // 요일별 최종 셀 계산 (기초 + applied 변경 병합)
    var dayCellsMap = {};
    week.forEach(function (w) {
      dayCellsMap[w.dateStr] = Shared.computeDayCells(currentData, w.dateStr);
    });

    var dpMap = (currentData.settings && currentData.settings.dayPeriods) || { '월': 7, '화': 7, '수': 6, '목': 7, '금': 6 };
    var rowsHtml = '';
    for (var p = 1; p <= periodsPerDay; p++) {
      var startTime = Shared.getPeriodStartTime(currentData.settings, p);
      rowsHtml += '<tr><td class="period-col">' + p + '교시<span class="pc-time">' + Common.periodRangeLabel(currentData.settings, p) + '</span></td>';
      for (var d = 0; d < week.length; d++) {
        var dateStr = week[d].dateStr;
        var maxDayP = Number(dpMap[week[d].dayOfWeek]) || 7;
        var cell = dayCellsMap[dateStr][selectedClassId + '__' + p];
        if (p > maxDayP && !cell) {
          rowsHtml += '<td><div class="cell-box cell-locked muted" style="font-size:0.75rem;">-</div></td>';
        } else if (!cell) {
          rowsHtml += '<td><div class="cell-box muted">-</div></td>';
        } else {
          var clsName = 'cell-box';
          if (cell.source === 'change') clsName += ' cell-changed';
          else if (cell.locked) clsName += ' cell-locked';

          var tag = '';
          if (cell.source === 'change') {
            var typeLabel = cell.changeType === 'swap' ? '교체' :
              cell.changeType === 'sub' ? '보강' :
              cell.changeType === 'study' ? '자습' : '변경';
            tag = '<span class="cell-tag">[' + typeLabel + '반영]</span>';
          }

          var displaySubject = (cell.programName && String(cell.subject || '').indexOf('주제선택') !== -1)
            ? ('주제선택 · ' + cell.programName)
            : (cell.programName ? (cell.subject + ' · ' + cell.programName) : cell.subject);
          rowsHtml += '<td><div class="' + clsName + ' has-subj"' + Common.subjectStyleAttr(cell.baseSubject || cell.subject) + '>' +
            tag +
            '<span class="cell-subject">' + Common.escapeHtml(displaySubject) + '</span>' +
            '<span class="cell-teacher">' + Common.escapeHtml(cell.teacherName) + '</span>' +
            '</div></td>';
        }
      }
      rowsHtml += '</tr>';
    }
    tbody.innerHTML = rowsHtml;
    Common.decorateWeekTable(headerRow, tbody, week, currentData.settings);
    var weekLabel = document.getElementById('student-week-label');
    if (weekLabel) weekLabel.textContent = Common.weekRangeLabel(week);
    renderDayView(week, dayCellsMap, dpMap, periodsPerDay);
  }

  // 휴대폰용 하루 보기: 요일 탭 + 교시 목록 (표를 옆으로 밀지 않아도 됨)
  function renderDayView(week, dayCellsMap, dpMap, periodsPerDay) {
    var tabs = document.getElementById('student-day-tabs');
    var view = document.getElementById('student-day-view');
    if (!tabs || !view) return;
    var todayStr = Shared.formatDateYMD(new Date());
    var todayIdx = week.findIndex(function (w) { return w.dateStr === todayStr; });
    if (selectedDayIdx === null) selectedDayIdx = todayIdx >= 0 ? todayIdx : 0;
    var settings = currentData.settings || {};

    tabs.innerHTML = week.map(function (w, i) {
      var isToday = w.dateStr === todayStr;
      return '<button type="button" role="tab" class="day-tab' + (i === selectedDayIdx ? ' active' : '') + (isToday ? ' today' : '') + '" data-day-idx="' + i + '" aria-selected="' + (i === selectedDayIdx) + '">' +
        '<span class="day-tab-dow">' + w.dayOfWeek + '</span><span class="day-tab-date">' + w.shortDate + '</span></button>';
    }).join('');
    tabs.querySelectorAll('[data-day-idx]').forEach(function (b) {
      b.addEventListener('click', function () {
        selectedDayIdx = Number(b.getAttribute('data-day-idx'));
        renderDayView(week, dayCellsMap, dpMap, periodsPerDay);
      });
    });

    var w = week[selectedDayIdx];
    var hol = Shared.getHolidayName(w.dateStr, settings);
    if (hol) {
      view.innerHTML = '<div class="day-empty">🎈 ' + Common.escapeHtml(hol) + ' · 수업이 없습니다.</div>';
      return;
    }
    var maxP = Math.min(periodsPerDay, Number(dpMap[w.dayOfWeek]) || 7);
    var now = new Date();
    var nowHM = ('0' + now.getHours()).slice(-2) + ':' + ('0' + now.getMinutes()).slice(-2);
    var html = '';
    if (w.dateStr === todayStr) {
      var heroP = 0, heroKind = '';
      for (var q = 1; q <= maxP; q++) {
        var qs = Shared.getPeriodStartTime(settings, q);
        var qn = q < maxP ? Shared.getPeriodStartTime(settings, q + 1) : '23:59';
        if (!dayCellsMap[w.dateStr][selectedClassId + '__' + q]) continue;
        if (nowHM >= qs && nowHM < qn) { heroP = q; heroKind = '지금'; break; }
        if (nowHM < qs) { heroP = q; heroKind = '다음'; break; }
      }
      var hc = heroP ? dayCellsMap[w.dateStr][selectedClassId + '__' + heroP] : null;
      if (heroP && hc) {
        html += '<div class="day-hero">' +
          '<span class="ts-live' + (heroKind === '지금' ? '' : ' ts-next') + '">' + (heroKind === '지금' ? '<i></i>LIVE · ' + heroP + '교시 진행 중' : '다음 · ' + heroP + '교시') + ' (' + Common.periodRangeLabel(settings, heroP) + ')</span>' +
          '<span class="ts-main">' + Common.escapeHtml(hc.subject || '') + ' <em>' + Common.escapeHtml(hc.teacherName || '') + '</em></span>' +
          (heroKind === '지금' ? '<span class="ts-sub">남은 시간 ' + Common.minutesLeft(settings, heroP, now) + '분</span>' : '') + '</div>';
      } else {
        html += '<div class="day-hero"><span class="ts-main">오늘 수업이 끝났어요</span></div>';
      }
    }
    for (var p = 1; p <= maxP; p++) {
      var cell = dayCellsMap[w.dateStr][selectedClassId + '__' + p];
      var start = Shared.getPeriodStartTime(settings, p);
      var nextStart = p < maxP ? Shared.getPeriodStartTime(settings, p + 1) : '23:59';
      var isNow = w.dateStr === todayStr && nowHM >= start && nowHM < nextStart;
      var changed = cell && cell.source === 'change';
      var typeLabel = changed ? (cell.changeType === 'swap' ? '교체' : cell.changeType === 'sub' ? '보강' : cell.changeType === 'study' ? '자습' : '변경') : '';
      html += '<div class="day-row' + (changed ? ' changed' : '') + (isNow ? ' now' : '') + (cell ? ' has-subj"' + Common.subjectStyleAttr(cell.baseSubject || cell.subject) : '"') + '>' +
        '<div class="day-period"><strong>' + p + '교시</strong><span>' + Common.periodRangeLabel(settings, p) + '</span></div>' +
        '<div class="day-subject">' +
          (cell ? '<strong>' + Common.escapeHtml(cell.subject || '') + '</strong><span class="muted">' + Common.escapeHtml(cell.teacherName || '') + '</span>' : '<span class="muted">-</span>') +
        '</div>' +
        (isNow ? '<span class="badge badge-primary">지금 수업 중</span><i class="now-bar"><b style="width:' + Math.min(100, Math.round((Common.PERIOD_MINUTES - Common.minutesLeft(settings, p, now)) / Common.PERIOD_MINUTES * 100)) + '%"></b></i>' : '') +
        (changed ? '<span class="badge badge-warn">' + typeLabel + '</span>' : '') +
      '</div>';
    }
    view.innerHTML = html;
  }

  function renderExams() {
    var box = document.getElementById('student-exam-list');
    if (!box || !currentData) return;
    var selectedCls = (currentData.classes || []).find(function (c) { return c.id === selectedClassId; });
    var grade = selectedCls ? selectedCls.grade : null;
    var exams = (currentData.exams || []).filter(function (e) {
      return !grade || String(e.grade) === String(grade);
    });

    if (!exams.length) {
      box.innerHTML = '<p class="muted">예정된 정기고사 일정이 없습니다.</p>';
      return;
    }

    var todayStr = Shared.formatDateYMD(new Date());
    exams = exams.slice().sort(function (a, b) {
      var pa = a.date < todayStr ? 1 : 0, pb = b.date < todayStr ? 1 : 0;
      if (pa !== pb) return pa - pb;
      return (a.date + a.period) < (b.date + b.period) ? -1 : 1;
    });
    box.innerHTML = exams.map(function (e) {
      var past = e.date < todayStr;
      var dd = String(e.date).split('-');
      var dLabel = Number(dd[1]) + '/' + Number(dd[2]) + '(' + Shared.getDayOfWeekKorean(e.date) + ')';
      return '<div class="change-item' + (past ? ' is-past' : '') + '">' +
        '<div><strong>' + Common.escapeHtml(e.title) + '</strong> · ' +
        dLabel + ' ' + e.period + '교시' + (past ? ' <span class="muted">(지난 시험)</span>' : '') + '</div>' +
        '<span class="badge badge-primary">' + e.grade + '학년 · ' + Common.escapeHtml(e.subject) + '</span>' +
        '</div>';
    }).join('');
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', init);
  }
}(typeof globalThis !== 'undefined' ? globalThis : this));
