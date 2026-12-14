/**
 * src/staff.js
 * 교사·관리자용 웹앱 (dist/staff/)
 * - GIS 로그인 / Demo 계정 전환
 * - 결보강 신청, 4단계 결재, 20분 전 미응답 긴급 정렬 & 대리 승인 / 자습 전환
 * - 원클릭 통보 문구 복사, 결보강 대장 1줄 탭 복사, 원복(cancelChange)
 * - 담금질 기법(SA) 시간표 자동 생성, 정기고사 감독 배정, 시수 현황, 정적 스냅샷 내보내기
 */
(function (root) {
  'use strict';

  var Shared = root.TimetableShared;
  var Core = root.TimetableCore;
  var Common = root.TimetableCommon;
  var Hwpx = root.HwpxGenerator;
  var Excel = root.ExcelTemplateIO;
  var Config = root.TIMETABLE_CONFIG || {};

  var server = Common.getServer();
  var state = null;
  var currentUser = null;
  var currentTab = 'timetable';
  var currentWeekBase = Common.getSchoolWeekBase(new Date());
  var selectedClassId = '1-1';
  var lastLoadedAt = 0;
  var changeFilter = 'all';
  var STAFF_VIEW_KEY = 'staff_view_mode_v1';
  // 일일/주간: 고른 적이 있으면 그것, 없으면 휴대폰은 일일·넓은 화면은 주간
  var staffViewMode = (function () {
    try { var v = localStorage.getItem(STAFF_VIEW_KEY); if (v === 'day' || v === 'week') return v; } catch (e) {}
    return window.innerWidth <= 640 ? 'day' : 'week';
  })();
  var staffDayIdx = null; // 일일 보기에서 고른 요일 (null이면 오늘)

  // '2026-12-10' → '12/10(목)'
  function shortDateDow(ymd) {
    if (!ymd) return '';
    var p = String(ymd).split('-');
    return Number(p[1]) + '/' + Number(p[2]) + '(' + Shared.getDayOfWeekKorean(ymd) + ')';
  }
  var lastGeneratedSA = null;
  var pickedSource = null;
  var sameDayOnlyFilter = false;
  var editingHwpxChangeId = null;
  var pendingCurriculum = null;
  var fourWeekCache = null;
  var expandedWeeks4W = {};
  var lastPlanBundle = null;
  var selectedPlanCandidate = null;
  var timetableViewMode = 'my';
  var activeWizardStepNo = 1;
  var wizardReadOnlyStepNo = null;
  var adminSubSec = 'hours';
  var wizardMounted = false;
  var editingUnavailTeacherIdx = null;
  var pendingConfirmCallback = null;
  var editCheckPassed = false;

  function init() {
    mountWizardAndAdminPanels();
    bindStaticEvents();
    if (server.isDemo) {
      renderDemoUserSwitcher();
      loadPrivateState();
    } else {
      initGIS();
    }

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(function () {});
    }

    // 다른 창에 있다가 돌아오면(1분 이상 지났을 때) 최신 신청·결재 상태를 다시 불러온다
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible' || !state) return;
      if (Date.now() - lastLoadedAt < 60000) return;
      if (!canAutoRefresh()) return;
      loadPrivateState();
    });
  }

  // 작업 중인 화면은 건드리지 않는다: 결보강·시간표 탭에서, 창·선택·입력 중이 아닐 때만
  function canAutoRefresh() {
    if (currentTab !== 'dashboard' && currentTab !== 'timetable') return false;
    if (pickedSource) return false;
    if (document.querySelector('.modal-backdrop:not(.hidden)')) return false;
    var reason = document.getElementById('req-reason');
    if (reason && reason.value.trim()) return false;
    var dayBox = document.getElementById('dayoff-rows');
    if (dayBox && dayBox.children.length) return false;
    return true;
  }

  function initGIS() {
    var authBox = document.getElementById('gis-auth-box');
    if (authBox) authBox.classList.remove('hidden');

    function setupClient() {
      if (typeof google === 'undefined' || !google.accounts || !google.accounts.id) return;
      google.accounts.id.initialize({
        client_id: Config.CLIENT_ID,
        callback: function (response) {
          if (response && response.credential) {
            server.setToken(response.credential);
            if (authBox) authBox.classList.add('hidden');
            loadPrivateState();
          }
        }
      });
      var btnContainer = document.getElementById('gis-signin-btn');
      if (btnContainer) {
        google.accounts.id.renderButton(btnContainer, { theme: 'outline', size: 'medium' });
      }
    }

    if (typeof google !== 'undefined' && google.accounts && google.accounts.id) {
      setupClient();
    } else {
      var script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.onload = setupClient;
      script.onerror = function () {
        Common.showToast('Google Identity Services 스크립트를 불러오지 못했습니다.', 'error');
      };
      document.head.appendChild(script);
    }
  }

  function renderDemoUserSwitcher() {
    var box = document.getElementById('demo-user-box');
    if (!box) return;
    box.classList.remove('hidden');
    var sel = document.getElementById('demo-user-select');
    var cur = server.getCurrentUser();
    var demoUsers = [
      { email: 'admin@hanbit.ms.kr', teacherId: 'T01', role: 'admin', isApproved: true, label: '김민수 (관리자·국어)' },
      { email: 'math@hanbit.ms.kr', teacherId: 'T02', role: 'teacher', isApproved: true, label: '이서연 (교사·수학)' },
      { email: 'eng@hanbit.ms.kr', teacherId: 'T03', role: 'teacher', isApproved: true, label: '박지훈 (교사·영어)' },
      { email: 'soc@hanbit.ms.kr', teacherId: 'T04', role: 'teacher', isApproved: true, label: '최유진 (교사·사회)' },
      { email: 'sci@hanbit.ms.kr', teacherId: 'T05', role: 'teacher', isApproved: true, label: '정태영 (교사·과학)' },
      { email: 'pe@hanbit.ms.kr', teacherId: 'T06', role: 'teacher', isApproved: true, label: '강하늘 (교사·체육)' }
    ];
    sel.innerHTML = demoUsers.map(function (u) {
      return '<option value="' + u.email + '"' + (cur && cur.email === u.email ? ' selected' : '') + '>' +
        u.label + '</option>';
    }).join('');
    sel.addEventListener('change', function (e) {
      var found = demoUsers.find(function (u) { return u.email === e.target.value; });
      if (found) {
        server.setCurrentUser(found);
        loadPrivateState();
        Common.showToast(found.label + ' 계정으로 전환했습니다.', 'info');
      }
    });

    var resetBtn = document.getElementById('btn-demo-reset');
    if (resetBtn) {
      resetBtn.addEventListener('click', function () {
        openConfirmActionModal(
          '전체 초기화 확인',
          '이 브라우저에 저장된 시간표·교사·변경 내역이 모두 지워지고 샘플 데이터로 바뀝니다. 먼저 [전체 백업]을 내려받으세요. 초기화할까요?',
          function () {
            server.resetSample();
            loadPrivateState();
            Common.showToast('샘플 데이터를 초기 상태로 복원했습니다.', 'success');
          }
        );
      });
    }
  }

  function bindStaticEvents() {
    document.querySelectorAll('.tab-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        switchTab(btn.getAttribute('data-tab'));
      });
    });

    var reqForm = document.getElementById('change-request-form');
    if (reqForm) reqForm.addEventListener('submit', handleCreateRequest);

    var typeSel = document.getElementById('req-type');
    if (typeSel) typeSel.addEventListener('change', toggleSwapFields);

    var clsSel = document.getElementById('staff-class-select');
    if (clsSel) {
      clsSel.addEventListener('change', function (e) {
        selectedClassId = e.target.value;
        pickedSource = null;
        renderTimetable();
      });
    }

    var sameDayBtn = document.getElementById('btn-filter-sameday');
    if (sameDayBtn) {
      sameDayBtn.addEventListener('click', function () {
        sameDayOnlyFilter = !sameDayOnlyFilter;
        sameDayBtn.textContent = '당일 교체만 보기: ' + (sameDayOnlyFilter ? 'ON' : 'OFF');
        sameDayBtn.classList.toggle('btn-primary', sameDayOnlyFilter);
        renderTimetable();
      });
    }

    var clearPickBtn = document.getElementById('btn-clear-swap-pick');
    if (clearPickBtn) {
      clearPickBtn.addEventListener('click', function () {
        pickedSource = null;
        renderTimetable();
      });
    }

    var myViewBtn = document.getElementById('btn-view-my-timetable');
    var clsViewBtn = document.getElementById('btn-view-class-timetable');
    if (myViewBtn) {
      myViewBtn.addEventListener('click', function () {
        timetableViewMode = 'my';
        pickedSource = null;
        renderTimetable();
      });
    }
    if (clsViewBtn) {
      clsViewBtn.addEventListener('click', function () {
        timetableViewMode = 'class';
        pickedSource = null;
        renderTimetable();
      });
    }

    document.querySelectorAll('#admin-subnav [data-admin-sec]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        adminSubSec = btn.getAttribute('data-admin-sec');
        document.querySelectorAll('#admin-subnav [data-admin-sec]').forEach(function (b) {
          b.classList.toggle('active', b.getAttribute('data-admin-sec') === adminSubSec);
        });
        document.querySelectorAll('.admin-subpanel').forEach(function (p) {
          p.classList.toggle('hidden', p.id !== 'admin-sec-' + adminSubSec);
        });
      });
    });

    var masterMoreBtn = document.getElementById('btn-master-more');
    var masterMoreDrop = document.getElementById('master-more-dropdown');
    if (masterMoreBtn && masterMoreDrop) {
      masterMoreBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        masterMoreDrop.classList.toggle('hidden');
      });
    }
    var settingsMoreBtn = document.getElementById('btn-settings-more');
    var settingsMoreDrop = document.getElementById('settings-more-dropdown');
    if (settingsMoreBtn && settingsMoreDrop) {
      settingsMoreBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        settingsMoreDrop.classList.toggle('hidden');
      });
    }
    document.addEventListener('click', function () {
      if (masterMoreDrop) masterMoreDrop.classList.add('hidden');
      if (settingsMoreDrop) settingsMoreDrop.classList.add('hidden');
    });

    var expSnapAdmin = document.getElementById('btn-export-snapshot-admin');
    if (expSnapAdmin) expSnapAdmin.addEventListener('click', handleDownloadSnapshot);

    var expFullBtn = document.getElementById('btn-export-full-backup');
    if (expFullBtn) expFullBtn.addEventListener('click', handleDownloadFullBackup);
    var impFullBtn = document.getElementById('btn-import-full-backup');
    var impFullInput = document.getElementById('input-import-full-backup');
    var canRestore = typeof server.restoreFullState === 'function';
    // 실서버(구글 시트) 모드에는 초기화·불러오기를 두지 않는다 (시트 자체와 드라이브 버전 기록이 백업)
    if (!canRestore) {
      if (impFullBtn) impFullBtn.classList.add('hidden');
      var demoResetBtn = document.getElementById('btn-demo-reset');
      var moreWrap = demoResetBtn && demoResetBtn.closest('.more-menu-wrap');
      if (moreWrap) moreWrap.classList.add('hidden');
    }
    if (impFullBtn && impFullInput && canRestore) {
      impFullBtn.addEventListener('click', function () { impFullInput.click(); });
      impFullInput.addEventListener('change', handleImportFullBackup);
    }

    document.querySelectorAll('[data-staff-view]').forEach(function (b) {
      b.addEventListener('click', function () {
        staffViewMode = b.getAttribute('data-staff-view');
        try { localStorage.setItem(STAFF_VIEW_KEY, staffViewMode); } catch (e) {}
        renderTimetable();
      });
    });

    var dayoffLoad = document.getElementById('btn-dayoff-load');
    if (dayoffLoad) dayoffLoad.addEventListener('click', handleDayoffLoad);
    var dayoffSubmit = document.getElementById('btn-dayoff-submit');
    if (dayoffSubmit) dayoffSubmit.addEventListener('click', handleDayoffSubmit);
    var dayoffClear = document.getElementById('btn-dayoff-clear');
    if (dayoffClear) dayoffClear.addEventListener('click', clearDayoff);

    var noticeClose = document.getElementById('btn-request-notice-close');
    if (noticeClose) noticeClose.addEventListener('click', function () {
      document.getElementById('request-notice').classList.add('hidden');
    });
    var noticeCopy = document.getElementById('btn-request-notice-copy');
    if (noticeCopy) noticeCopy.addEventListener('click', async function () {
      await Common.copyText(document.getElementById('request-notice-text').value);
      Common.showToast('알림 문구를 복사했습니다. 메신저에 붙여 넣어 보내세요.', 'success');
    });

    var closeUnavailBtn = document.getElementById('btn-close-unavail-matrix');
    if (closeUnavailBtn) {
      closeUnavailBtn.addEventListener('click', function () {
        document.getElementById('unavail-matrix-modal').classList.add('hidden');
      });
    }
    var clearUnavailBtn = document.getElementById('btn-clear-unavail-matrix');
    if (clearUnavailBtn) {
      clearUnavailBtn.addEventListener('click', function () {
        if (editingTcDraft && typeof TC !== 'undefined') {
          var nowIso = new Date().toISOString();
          (editingTcDraft.unavailableSlots || []).slice().forEach(function (k) {
            editingTcDraft = TC.setConstraint(editingTcDraft, k, null, 'free', { at: nowIso, by: '관리자' });
          });
          (editingTcDraft.pinnedSlots || []).slice().forEach(function (p) {
            editingTcDraft = TC.setConstraint(editingTcDraft, p.day, p.period, 'free', { at: nowIso, by: '관리자' });
          });
          renderUnavailMatrixModalGrid();
        } else {
          document.querySelectorAll('#unavail-matrix-table input[type="checkbox"]').forEach(function (cb) { cb.checked = false; });
        }
      });
    }
    var saveUnavailBtn = document.getElementById('btn-save-unavail-matrix');
    if (saveUnavailBtn) saveUnavailBtn.addEventListener('click', saveUnavailMatrixModal);

    var tcPinClsSel = document.getElementById('tc-pin-class');
    if (tcPinClsSel) {
      tcPinClsSel.addEventListener('change', function () {
        var customEl = document.getElementById('tc-pin-class-custom');
        if (customEl) customEl.classList.toggle('hidden', tcPinClsSel.value !== '__CUSTOM__');
      });
    }
    var tcDlJsonBtn = document.getElementById('btn-tc-dl-json');
    if (tcDlJsonBtn) tcDlJsonBtn.addEventListener('click', handleDownloadTcJson);
    var tcDlCsvBtn = document.getElementById('btn-tc-dl-csv');
    if (tcDlCsvBtn) tcDlCsvBtn.addEventListener('click', handleDownloadTcCsv);
    var tcUpBtn = document.getElementById('btn-tc-upload');
    var tcUpInp = document.getElementById('input-tc-upload');
    if (tcUpBtn && tcUpInp) {
      tcUpBtn.addEventListener('click', function () { tcUpInp.click(); });
      tcUpInp.addEventListener('change', handleUploadTcFiles);
    }
    var tcModeSel = document.getElementById('tc-merge-mode');
    if (tcModeSel) {
      tcModeSel.addEventListener('change', function () {
        if (!state) return;
        if (!state.settings) state.settings = {};
        state.settings.constraintMergeMode = tcModeSel.value;
        if (pendingTcMergeFiles.length) openTcMergePreviewModal();
      });
    }
    var tcRbBtn = document.getElementById('btn-tc-rollback');
    if (tcRbBtn) tcRbBtn.addEventListener('click', handleRollbackTcMerge);
    var closeTcMergeBtn = document.getElementById('btn-close-tc-merge');
    var cancelTcMergeBtn = document.getElementById('btn-cancel-tc-merge');
    [closeTcMergeBtn, cancelTcMergeBtn].forEach(function (b) {
      if (b) b.addEventListener('click', function () {
        pendingTcMergeFiles = [];
        var m = document.getElementById('tc-merge-modal');
        if (m) m.classList.add('hidden');
      });
    });
    var applyTcMergeBtn = document.getElementById('btn-apply-tc-merge');
    if (applyTcMergeBtn) applyTcMergeBtn.addEventListener('click', handleApplyTcMerge);

    var cancelConfBtn = document.getElementById('btn-confirm-action-cancel');
    if (cancelConfBtn) {
      cancelConfBtn.addEventListener('click', function () {
        pendingConfirmCallback = null;
        document.getElementById('confirm-action-modal').classList.add('hidden');
      });
    }
    var okConfBtn = document.getElementById('btn-confirm-action-ok');
    if (okConfBtn) {
      okConfBtn.addEventListener('click', function () {
        var cb = pendingConfirmCallback;
        pendingConfirmCallback = null;
        document.getElementById('confirm-action-modal').classList.add('hidden');
        if (typeof cb === 'function') cb();
      });
    }

    var closeHwpxBtn = document.getElementById('btn-close-hwpx');
    if (closeHwpxBtn) {
      closeHwpxBtn.addEventListener('click', function () {
        document.getElementById('hwpx-modal').classList.add('hidden');
      });
    }

    var downloadHwpxBtn = document.getElementById('btn-download-hwpx-confirm');
    if (downloadHwpxBtn) {
      downloadHwpxBtn.addEventListener('click', function () { handleDownloadHwpxConfirm('hwpx'); });
    }

    var downloadDocBtn = document.getElementById('btn-download-doc-confirm');
    if (downloadDocBtn) {
      downloadDocBtn.addEventListener('click', function () { handleDownloadHwpxConfirm('doc'); });
    }

    var batchBtn = document.getElementById('btn-batch-approve');
    if (batchBtn) batchBtn.addEventListener('click', handleBatchApprove);

    var runSaBtn = document.getElementById('btn-run-sa');
    if (runSaBtn) runSaBtn.addEventListener('click', handleRunSA);

    var applySaBtn = document.getElementById('btn-apply-sa');
    if (applySaBtn) applySaBtn.addEventListener('click', handleApplySA);

    var proctorBtn = document.getElementById('btn-assign-proctors');
    if (proctorBtn) proctorBtn.addEventListener('click', handleAssignProctors);

    var snapBtn = document.getElementById('btn-download-snapshot');
    if (snapBtn) snapBtn.addEventListener('click', handleDownloadSnapshot);

    var refreshBtn = document.getElementById('btn-staff-refresh');
    if (refreshBtn) refreshBtn.addEventListener('click', loadPrivateState);

    var saveSemBtn = document.getElementById('btn-save-semester-config');
    if (saveSemBtn) saveSemBtn.addEventListener('click', handleSaveSemesterConfig);

    var runAuditBtn = document.getElementById('btn-run-semester-audit');
    if (runAuditBtn) runAuditBtn.addEventListener('click', renderSemesterAudit);

    var saveMasterBtn = document.getElementById('btn-save-master');
    if (saveMasterBtn) saveMasterBtn.addEventListener('click', handleSaveMasterData);
    var saveAssignsBtn = document.getElementById('btn-save-assigns');
    if (saveAssignsBtn) saveAssignsBtn.addEventListener('click', handleSaveMasterData);

    var addTeacherBtn = document.getElementById('btn-add-teacher');
    if (addTeacherBtn) addTeacherBtn.addEventListener('click', handleAddTeacher);

    var addAssignBtn = document.getElementById('btn-add-assign');
    if (addAssignBtn) addAssignBtn.addEventListener('click', handleAddAssign);

    var addLockedBtn = document.getElementById('btn-add-locked');
    if (addLockedBtn) addLockedBtn.addEventListener('click', handleAddLocked);

    var applyTgBtn = document.getElementById('btn-apply-teacher-grade-hours');
    if (applyTgBtn) applyTgBtn.addEventListener('click', handleApplyTeacherGradeHours);

    var dlBlankBtn = document.getElementById('btn-download-blank-form');
    if (dlBlankBtn) dlBlankBtn.addEventListener('click', handleDownloadBlankTeacherForm);

    var dlZipBtn = document.getElementById('btn-download-teachers-zip');
    if (dlZipBtn) dlZipBtn.addEventListener('click', handleDownloadAllTeachersZip);

    var upExcelReplaceInput = document.getElementById('input-upload-excel-replace');
    if (upExcelReplaceInput) upExcelReplaceInput.addEventListener('change', function (e) { handleUploadExcelFiles(e, true); });

    var upExcelInput = document.getElementById('input-upload-excel');
    if (upExcelInput) upExcelInput.addEventListener('change', function (e) { handleUploadExcelFiles(e, false); });

    var scaleBtn = document.getElementById('btn-apply-school-scale');
    if (scaleBtn) scaleBtn.addEventListener('click', handleApplySchoolScale);

    var saClassSel = document.getElementById('sa-preview-class-select');
    if (saClassSel) saClassSel.addEventListener('change', renderSAPreview);

    var addUserBtn = document.getElementById('btn-add-user');
    if (addUserBtn) addUserBtn.addEventListener('click', handleAddUser);

    var saveUsersBtn = document.getElementById('btn-save-users');
    if (saveUsersBtn) saveUsersBtn.addEventListener('click', handleSaveUsers);

    var proctorHwpxBtn = document.getElementById('btn-download-proctor-hwpx');
    if (proctorHwpxBtn) proctorHwpxBtn.addEventListener('click', handleDownloadProctorHwpx);

    var proctorXlsxBtn = document.getElementById('btn-download-proctor-xlsx');
    if (proctorXlsxBtn) proctorXlsxBtn.addEventListener('click', handleDownloadProctorXlsx);

    var proctorDocBtn = document.getElementById('btn-download-proctor-doc');
    if (proctorDocBtn) proctorDocBtn.addEventListener('click', handleDownloadProctorDoc);

    var proctorClsSel = document.getElementById('proctor-grid-class-select');
    if (proctorClsSel) proctorClsSel.addEventListener('change', renderProctorGrid);

    var addExamBtn = document.getElementById('btn-add-exam');
    if (addExamBtn) addExamBtn.addEventListener('click', handleAddExam);

    var dlExamExcelBtn = document.getElementById('btn-download-exam-excel');
    if (dlExamExcelBtn) dlExamExcelBtn.addEventListener('click', handleDownloadExamExcel);

    var upExamExcelInp = document.getElementById('input-upload-exam-excel');
    if (upExamExcelInp) upExamExcelInp.addEventListener('change', handleUploadExamExcel);

    var dlCurBtn = document.getElementById('btn-download-curriculum-template');
    if (dlCurBtn) dlCurBtn.addEventListener('click', handleDownloadCurriculumTemplate);

    var upCurInp = document.getElementById('input-upload-curriculum');
    if (upCurInp) upCurInp.addEventListener('change', handleUploadCurriculumFile);

    var parsePasteBtn = document.getElementById('btn-parse-curriculum-paste');
    if (parsePasteBtn) parsePasteBtn.addEventListener('click', handleParseCurriculumPaste);

    var saveCurBtn = document.getElementById('btn-save-curriculum');
    if (saveCurBtn) saveCurBtn.addEventListener('click', handleSaveCurriculum);

    var applyCurMasterBtn = document.getElementById('btn-apply-curriculum-to-master');
    if (applyCurMasterBtn) applyCurMasterBtn.addEventListener('click', handleApplyCurriculumToMaster);

    var dlAssignXlsxBtn = document.getElementById('btn-download-assign-teacher-xlsx');
    if (dlAssignXlsxBtn) dlAssignXlsxBtn.addEventListener('click', handleDownloadAssignTeacherXlsx);

    var upAssignXlsxInp = document.getElementById('input-upload-assign-teacher-xlsx');
    if (upAssignXlsxInp) upAssignXlsxInp.addEventListener('change', handleUploadAssignTeacherXlsx);

    var previewBodyEl = document.getElementById('curriculum-preview-tbody');
    if (previewBodyEl) {
      previewBodyEl.addEventListener('change', handleCurriculumPreviewEdit);
      previewBodyEl.addEventListener('click', handleCurriculumPreviewClick);
    }

    var saveCcBtn = document.getElementById('btn-save-class-counts');
    if (saveCcBtn) saveCcBtn.addEventListener('click', handleSaveClassCounts);

    ['f2-cls-1', 'f2-cls-2', 'f2-cls-3', 'f2-teacher-max-hours', 'f2-room-pe', 'f2-room-music', 'f2-room-art', 'f2-room-sci', 'f2-room-com', 'f2-demand-semester', 'f2-demand-grade'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.addEventListener('change', renderDemandPanel);
      if (el && el.tagName === 'INPUT') el.addEventListener('input', renderDemandPanel);
    });

    var wed7Btn = document.getElementById('btn-preset-wed7');
    if (wed7Btn) wed7Btn.addEventListener('click', handlePresetWed7);

    var saveFixBtn = document.getElementById('btn-save-fixed-slots');
    if (saveFixBtn) saveFixBtn.addEventListener('click', handleSaveFixedSlots);

    document.querySelectorAll('button[data-week-jump]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var wOff = Number(btn.getAttribute('data-week-jump')) || 0;
        var base = Common.getSchoolWeekBase(new Date());
        base.setDate(base.getDate() + wOff * 7);
        currentWeekBase = base;
        if (pickedSource && Core.addDaysYMD) {
          var todayW = Shared.formatDateYMD(Common.getSchoolWeekBase(new Date()));
          var srcWOff = Math.floor((new Date(pickedSource.date + 'T00:00:00Z') - new Date(todayW + 'T00:00:00Z')) / (7 * 86400000));
          var dayDelta = (wOff - srcWOff) * 7;
          if (dayDelta !== 0) {
            var nextSrcDate = Core.addDaysYMD(pickedSource.date, dayDelta);
            var shortDate = String(nextSrcDate).slice(5).replace('-', '/');
            openConfirmActionModal(
              '기준 수업도 함께 옮길까요?',
              '기준 수업을 ' + shortDate + ' ' + pickedSource.period + '교시로 바꿀까요?',
              function () {
                pickedSource = Object.assign({}, pickedSource, { date: nextSrcDate });
                fourWeekCache = null;
                renderTimetable();
              }
            );
          }
        }
        renderTimetable();
      });
    });

    ['chk-4w-sameweek', 'chk-4w-nowarn', 'sel-4w-sort'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.addEventListener('change', render4WeekCandidatesPanel);
    });

    var confirmStepBtn = document.getElementById('btn-confirm-current-step');
    if (confirmStepBtn) confirmStepBtn.addEventListener('click', handleConfirmCurrentStep);

    var dl3ZipBtn = document.getElementById('btn-download-3sheet-zip');
    if (dl3ZipBtn) dl3ZipBtn.addEventListener('click', handleDownload3SheetZip);
    var step4ZipBtn = document.getElementById('btn-step4-zip');
    if (step4ZipBtn) step4ZipBtn.addEventListener('click', handleDownload3SheetZip);
    var deadlineInp = document.getElementById('cfg-submission-deadline');
    if (deadlineInp) {
      deadlineInp.addEventListener('change', function () {
        if (state && state.settings) state.settings.submissionDeadline = deadlineInp.value;
      });
    }

    var up3Inp = document.getElementById('input-upload-3sheet-files');
    if (up3Inp) up3Inp.addEventListener('change', handleUpload3SheetFiles);
    var upS5Inp = document.getElementById('input-step5-upload-files');
    if (upS5Inp) upS5Inp.addEventListener('change', handleUpload3SheetFiles);
    var s5ProceedBtn = document.getElementById('btn-step5-proceed-default');
    if (s5ProceedBtn) s5ProceedBtn.addEventListener('click', handleStep5ProceedDefault);

    var genPlanBtn = document.getElementById('btn-gen-semester-plan');
    if (genPlanBtn) genPlanBtn.addEventListener('click', handleGenSemesterPlan);

    var genFixed33Btn = document.getElementById('btn-gen-fixed33');
    if (genFixed33Btn) genFixed33Btn.addEventListener('click', handleGenFixed33Candidates);

    var tt17Btn = document.getElementById('btn-tt17-open');
    if (tt17Btn) {
      tt17Btn.addEventListener('click', function () {
        var g = Number((document.getElementById('plan-grade-select') || {}).value || 2);
        var sem = Number((document.getElementById('plan-semester-select') || {}).value || 1);
        tt17Open(g, sem);
      });
    }

    var toggleMultiBtn = document.getElementById('btn-toggle-multi-pattern');
    if (toggleMultiBtn) {
      toggleMultiBtn.addEventListener('click', function () {
        var box = document.getElementById('multi-pattern-box');
        if (box) box.classList.toggle('hidden');
      });
    }

    var genPatBtn = document.getElementById('btn-gen-pattern-timetables');
    if (genPatBtn) genPatBtn.addEventListener('click', handleGenPatternTimetables);

    var addCrBtn = document.getElementById('btn-add-creative-schedule');
    if (addCrBtn) addCrBtn.addEventListener('click', handleAddCreativeSchedule);

    var pubCrBtn = document.getElementById('btn-publish-creative');
    if (pubCrBtn) pubCrBtn.addEventListener('click', handlePublishCreativeSchedules);

    var crVolSel = document.getElementById('creative-volunteer-target');
    if (crVolSel) crVolSel.addEventListener('change', handleChangeVolunteerTarget);

    var revSort = document.getElementById('review-sort-select');
    if (revSort) revSort.addEventListener('change', renderReviewTab);

    var revTeacherSel = document.getElementById('review-teacher-select');
    if (revTeacherSel) revTeacherSel.addEventListener('change', renderReviewDetail);

    var dlRevXlsx = document.getElementById('btn-download-review-xlsx');
    if (dlRevXlsx) dlRevXlsx.addEventListener('click', handleDownloadReviewXlsx);

    var pubRevBtn = document.getElementById('btn-toggle-review-publish');
    if (pubRevBtn) pubRevBtn.addEventListener('click', handleToggleReviewPublish);
  }

  // 부가 기능(extras.js)이 쓰는 최소한의 연결
  window.StaffBridge = {
    getState: function () { return state; },
    getUser: function () { return currentUser; },
    switchTab: function (n) { switchTab(n); },
    teacherName: function (id) { return teacherName(id); },
    refreshTimetable: function () { var b = document.getElementById('btn-staff-refresh'); if (b) b.click(); }
  };

  function switchTab(tabName) {
    currentTab = tabName;
    document.querySelectorAll('.tab-btn').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-tab') === tabName);
    });
    document.querySelectorAll('.tab-panel').forEach(function (p) {
      p.classList.toggle('hidden', p.id !== 'panel-' + tabName);
    });
  }

  function toggleSwapFields() {
    var typeVal = document.getElementById('req-type').value;
    var swapBox = document.getElementById('swap-target-box');
    if (swapBox) {
      swapBox.classList.toggle('hidden', typeVal !== 'swap');
    }
  }

  async function loadPrivateState() {
    try {
      var res = await server.fetchPrivateView();
      if (!res || !res.ok) {
        Common.showToast((res && res.error) || '데이터를 불러오지 못했습니다.', 'error');
        return;
      }
      state = res.data;
      currentUser = res.user;
      lastLoadedAt = Date.now();
    } catch (err) {
      Common.showToast('서버 통신 오류: ' + err.message, 'error');
      return;
    }
    renderAll();
  }

  function renderAll() {
    if (!state) return;
    if (window.StaffExtras) window.StaffExtras.onState();
    fourWeekCache = null;
    var userBadge = document.getElementById('current-user-badge');
    if (userBadge && currentUser) {
      userBadge.textContent = currentUser.email + ' (' + (currentUser.role === 'admin' ? '관리자' : '교사') + ')';
    }
    applyRoleVisibility();
    populateFormSelects();
    renderChangesDashboard();
    renderTimetable();
    renderMasterData();
    renderSemesterInputs();
    renderSemesterAudit();
    renderTeacherHours();
    renderProctorRuleTeachers();
    renderExamScheduleChips();
    renderCurriculumPanel();
    syncF2InputsFromState();
    renderDemandPanel();
    renderFixedSlotsPanel();
    renderWorkflowStepper();
    renderCreativePanel();
    renderHourAdjustHelper();
    renderReviewTab();
    renderLogs();
  }

  function applyRoleVisibility() {
    var isAdmin = Boolean(currentUser && currentUser.role === 'admin');
    var adminTabs = ['wizard', 'admin', 'curriculum', 'master', 'generator', 'hours'];
    document.querySelectorAll('[data-admin-only="true"]').forEach(function (el) {
      el.classList.toggle('hidden', !isAdmin);
    });
    var snapBtn = document.getElementById('btn-download-snapshot');
    if (snapBtn) snapBtn.classList.toggle('hidden', !isAdmin);

    var reviewPub = Boolean(state && state.settings && state.settings.reviewPublished);
    var revTabBtn = document.querySelector('.tab-btn[data-tab="review"]');
    if (revTabBtn) revTabBtn.classList.toggle('hidden', !isAdmin && !reviewPub);

    if (!isAdmin && adminTabs.indexOf(currentTab) !== -1) {
      switchTab('timetable');
    }
    if (!isAdmin && currentTab === 'review' && !reviewPub) {
      switchTab('timetable');
    }
  }

  function teacherName(tid) {
    var t = (state.teachers || []).find(function (x) { return x.id === tid; });
    return t ? t.name : (tid || '-');
  }

  function populateFormSelects() {
    var teachers = state.teachers || [];
    var classes = state.classes || [];

    var reqSel = document.getElementById('req-requester');
    var partnerSel = document.getElementById('req-partner');
    var classSel = document.getElementById('req-class');
    var staffClassSel = document.getElementById('staff-class-select');
    var dateInput = document.getElementById('req-date');
    var swapDateInput = document.getElementById('req-swap-date');

    // 다시 그려도 고르던 값은 그대로 둔다 (수락·승인 뒤 양식이 초기화되던 문제)
    var keep = {};
    [partnerSel, classSel].forEach(function (el) { if (el && el.value) keep[el.id] = el.value; });
    if (reqSel) {
      var prevReq = reqSel.value;
      reqSel.innerHTML = teachers.map(function (t) {
        var sel = (prevReq && currentUser && currentUser.role === 'admin') ? (prevReq === t.id ? ' selected' : '') : (currentUser && currentUser.teacherId === t.id ? ' selected' : '');
        return '<option value="' + t.id + '"' + sel + '>' + Common.escapeHtml(t.name + ' (' + t.subject + ')') + '</option>';
      }).join('');
      // 일반 교사는 본인 명의로만 신청할 수 있으므로(서버 검사와 동일) 선택을 잠근다
      reqSel.disabled = !(currentUser && currentUser.role === 'admin');
    }
    if (partnerSel) {
      partnerSel.innerHTML = teachers.map(function (t) {
        return '<option value="' + t.id + '">' + Common.escapeHtml(t.name + ' (' + t.subject + ')') + '</option>';
      }).join('');
    }
    if (classSel) {
      classSel.innerHTML = classes.map(function (c) {
        return '<option value="' + c.id + '">' + Common.escapeHtml(c.roomName || c.id) + '</option>';
      }).join('');
    }
    [partnerSel, classSel].forEach(function (el) {
      if (el && keep[el.id] && el.querySelector('option[value="' + keep[el.id] + '"]')) el.value = keep[el.id];
    });
    var dayoffSel = document.getElementById('dayoff-teacher');
    if (dayoffSel) {
      var isAdminUser = currentUser && currentUser.role === 'admin';
      var prevDo = dayoffSel.value;
      dayoffSel.innerHTML = teachers.map(function (t) {
        return '<option value="' + t.id + '">' + Common.escapeHtml(t.name + ' (' + t.subject + ')') + '</option>';
      }).join('');
      if (isAdminUser && prevDo) dayoffSel.value = prevDo;
      else if (currentUser && currentUser.teacherId) dayoffSel.value = currentUser.teacherId;
      dayoffSel.disabled = !isAdminUser;
    }
    if (staffClassSel) {
      if (!classes.some(function (c) { return c.id === selectedClassId; }) && classes[0]) {
        selectedClassId = classes[0].id;
      }
      staffClassSel.innerHTML = classes.map(function (c) {
        return '<option value="' + c.id + '"' + (c.id === selectedClassId ? ' selected' : '') + '>' +
          Common.escapeHtml(c.roomName || c.id) + '</option>';
      }).join('');
    }
    if (dateInput && !dateInput.value) {
      var tomorrow = Common.addDays(new Date(), 1);
      if (tomorrow.getDay() === 0) tomorrow = Common.addDays(tomorrow, 1);
      if (tomorrow.getDay() === 6) tomorrow = Common.addDays(tomorrow, 2);
      dateInput.value = Shared.formatDateYMD(tomorrow);
    }
    if (swapDateInput && !swapDateInput.value && dateInput) {
      swapDateInput.value = dateInput.value;
    }
  }

  async function handleCreateRequest(e) {
    e.preventDefault();
    var type = document.getElementById('req-type').value;
    var reasonType = document.getElementById('req-reason-type').value;
    var reason = document.getElementById('req-reason').value.trim();
    var requesterId = document.getElementById('req-requester').value;
    var partnerId = document.getElementById('req-partner').value;
    var classId = document.getElementById('req-class').value;
    var date = document.getElementById('req-date').value;
    var period = Number(document.getElementById('req-period').value);

    if (partnerId && partnerId === requesterId) {
      Common.showToast('상대(보강·감독) 교사를 신청 교사와 다른 사람으로 고르세요.', 'warn');
      return;
    }
    var dayCells = Shared.computeDayCells(state, date);
    var origCell = dayCells[classId + '__' + period];
    var partnerObj = (state.teachers || []).find(function (t) { return t.id === partnerId; });

    var items = [];
    if (type === 'swap') {
      var swapDate = document.getElementById('req-swap-date').value || date;
      var swapPeriod = Number(document.getElementById('req-swap-period').value);
      var swapDayCells = Shared.computeDayCells(state, swapDate);
      var swapOrigCell = swapDayCells[classId + '__' + swapPeriod];
      var reqObj = (state.teachers || []).find(function (t) { return t.id === requesterId; });

      items.push({
        date: date,
        period: period,
        classId: classId,
        assignId: (swapOrigCell && swapOrigCell.assignId) || 'SWAP_A',
        teacherId: partnerId,
        subject: (swapOrigCell && swapOrigCell.subject) || (partnerObj ? partnerObj.subject : '교체')
      });
      items.push({
        date: swapDate,
        period: swapPeriod,
        classId: classId,
        assignId: (origCell && origCell.assignId) || 'SWAP_B',
        teacherId: requesterId,
        subject: (origCell && origCell.subject) || (reqObj ? reqObj.subject : '교체')
      });
    } else if (type === 'study') {
      items.push({
        date: date,
        period: period,
        classId: classId,
        assignId: 'STUDY',
        teacherId: partnerId,
        subject: '자습'
      });
    } else {
      items.push({
        date: date,
        period: period,
        classId: classId,
        assignId: (origCell && origCell.assignId) || 'SUB',
        teacherId: partnerId,
        subject: (partnerObj ? partnerObj.subject + '(보강)' : '보강')
      });
    }

    var res = await server.mutateChange({
      action: 'request',
      change: {
        type: type,
        reasonType: reasonType,
        reason: reason || '수업 일정 조정',
        requesterId: requesterId,
        partnerId: partnerId,
        items: items
      }
    });

    if (!res.ok) {
      Common.showToast(res.error || '요청 생성 실패', 'error');
      return;
    }

    state = res.data;
    renderAll();
    Common.showToast('변경 요청(' + res.change.id + ')이 등록되었습니다.', 'success');
    showRequestNotice(res.change);
  }

  function isUrgentChange(ch) {
    if (ch.status !== 'requested' || !ch.expiresAt) return false;
    var diffMs = new Date(ch.expiresAt).getTime() - Date.now();
    // 만료까지 40분 이내(수업 시작 60분 전 ~ 20분 전 구간) 또는 임박 건을 긴급 강조
    return diffMs <= 40 * 60 * 1000;
  }

  function renderChangesDashboard() {
    var listEl = document.getElementById('changes-list');
    if (!listEl || !state) return;

    var changes = (state.changes || []).slice().sort(function (a, b) {
      var uA = isUrgentChange(a) ? 0 : 1;
      var uB = isUrgentChange(b) ? 0 : 1;
      if (uA !== uB) return uA - uB;
      return (b.seq || 0) - (a.seq || 0);
    });

    // 거르기: 처리할 것(수락·승인·반영 대기) / 끝난 것(반영·반려·취소)
    var TODO = ['requested', 'accepted', 'approved'];
    var counts = { all: changes.length, todo: 0, done: 0 };
    changes.forEach(function (c) { if (TODO.indexOf(c.status) !== -1) counts.todo++; else counts.done++; });
    var filterEl = document.getElementById('changes-filter');
    if (filterEl) {
      filterEl.innerHTML = [['all', '전체'], ['todo', '처리할 것'], ['done', '끝난 것']].map(function (f) {
        return '<button type="button" class="chip' + (changeFilter === f[0] ? ' active' : '') + '" data-change-filter="' + f[0] + '">' +
          f[1] + ' <span class="chip-count">' + counts[f[0]] + '</span></button>';
      }).join('');
      filterEl.querySelectorAll('[data-change-filter]').forEach(function (b) {
        b.addEventListener('click', function () {
          changeFilter = b.getAttribute('data-change-filter');
          renderChangesDashboard();
        });
      });
    }
    if (changeFilter !== 'all') {
      changes = changes.filter(function (c) {
        var isTodo = TODO.indexOf(c.status) !== -1;
        return changeFilter === 'todo' ? isTodo : !isTodo;
      });
    }

    if (!changes.length) {
      listEl.innerHTML = '<p class="muted empty-note">' + (changeFilter === 'todo' ? '지금 처리할 신청이 없습니다.' : '등록된 결보강·수업교체 내역이 없습니다.') + '</p>';
      return;
    }

    var statusLabels = {
      requested: ['수락 대기', 'badge-warn'],
      accepted: ['승인 대기', 'badge-primary'],
      approved: ['반영 대기', 'badge-primary'],
      applied: ['반영 완료', 'badge-success'],
      rejected: ['반려/만료', 'badge-danger'],
      cancelled: ['원복 취소', 'badge-muted']
    };

    var isAdmin = currentUser && currentUser.role === 'admin';
    var myTeacherId = (currentUser && currentUser.teacherId) || '';

    listEl.innerHTML = changes.map(function (ch) {
      var urgent = isUrgentChange(ch);
      var stInfo = statusLabels[ch.status] || [ch.status, 'badge-muted'];
      var firstItem = (ch.items && ch.items[0]) || {};
      var firstOrig = (ch.orig && ch.orig[0]) || {};
      var expTime = '-';
      if (ch.expiresAt) {
        var expD = new Date(ch.expiresAt);
        expTime = expD.toTimeString().slice(0, 5);
        if (Shared.formatDateYMD(expD) !== Shared.formatDateYMD(new Date())) expTime = shortDateDow(Shared.formatDateYMD(expD)) + ' ' + expTime;
      }
      var canAccept = isAdmin || (myTeacherId && ch.requesterId !== myTeacherId && (!ch.partnerId || ch.partnerId === myTeacherId));
      var canReject = isAdmin || (myTeacherId && (ch.requesterId === myTeacherId || ch.partnerId === myTeacherId));

      var buttons = '';
      if (ch.status === 'requested') {
        if (canAccept) {
          buttons += '<button class="btn btn-sm btn-primary" data-act="accept" data-id="' + ch.id + '" data-ver="' + ch.version + '">상대 수락</button>';
        }
        if (isAdmin) {
          buttons += '<button class="btn btn-sm btn-outline-warn" data-act="adminProxyApprove" data-id="' + ch.id + '" data-ver="' + ch.version + '">관리자 대리 승인</button>';
          buttons += '<button class="btn btn-sm btn-outline-danger" data-act="convertToStudy" data-id="' + ch.id + '" data-ver="' + ch.version + '">자습 감독 전환</button>';
        }
        if (canReject) {
          buttons += '<button class="btn btn-sm" data-act="reject" data-id="' + ch.id + '" data-ver="' + ch.version + '">반려</button>';
        }
      } else if (ch.status === 'accepted' && isAdmin) {
        buttons += '<button class="btn btn-sm btn-success" data-act="approveAndApply" data-id="' + ch.id + '" data-ver="' + ch.version + '">승인 및 즉시 반영</button>';
        buttons += '<button class="btn btn-sm" data-act="approve" data-id="' + ch.id + '" data-ver="' + ch.version + '">승인만</button>';
        buttons += '<button class="btn btn-sm" data-act="reject" data-id="' + ch.id + '" data-ver="' + ch.version + '">반려</button>';
      } else if (ch.status === 'approved' && isAdmin) {
        buttons += '<button class="btn btn-sm btn-success" data-act="apply" data-id="' + ch.id + '" data-ver="' + ch.version + '">최종 반영</button>';
      } else if (ch.status === 'applied' && isAdmin) {
        buttons += '<button class="btn btn-sm btn-outline-danger" data-act="cancelChange" data-id="' + ch.id + '" data-ver="' + ch.version + '">원복 취소</button>';
      }

      // 원클릭 통보 문구 복사 & 결보강 대장 1줄 복사 & 한글(.hwpx) 문서
      var isSameDay = Core.isSameDaySwap(ch);
      if (ch.status === 'requested' && ch.partnerId) {
        buttons += '<button class="btn btn-sm" data-request-notice="' + ch.id + '">요청 알림 문구</button>';
      }
      if (ch.status === 'approved' || ch.status === 'applied') {
        buttons += '<button class="btn btn-sm" data-copy-notify="' + ch.id + '">통보 문구 복사</button>';
        buttons += '<button class="btn btn-sm" data-copy-ledger="' + ch.id + '">대장 1줄 복사</button>';
      }
      if (!isSameDay) {
        buttons += '<button class="btn btn-sm" data-hwpx-doc="' + ch.id + '">한글문서(.hwpx)</button>';
      }

      return '<div class="change-item ' + (urgent ? 'urgent' : '') + '">' +
        '<div>' +
          '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
            '<strong>' + ch.id + '</strong>' +
            '<span class="badge ' + stInfo[1] + '">' + stInfo[0] + '</span>' +
            (isSameDay ? '' : '<span class="doc-note">문서 필요</span>') +
            (ch.status === 'requested'
              ? (urgent ? '<span class="badge badge-danger">긴급 · ' + expTime + '까지 수락</span>' : '<span class="muted">' + expTime + '까지 수락</span>')
              : '') +
          '</div>' +
          '<div class="change-main">' +
            '<strong>' + Common.escapeHtml(shortDateDow(firstItem.date)) + ' ' + (firstItem.period || '') + '교시 · ' + Common.escapeHtml(firstItem.classId || '') + '</strong>' +
            ' <span class="muted">' + Common.escapeHtml(firstOrig.subject || '') + ' → ' + Common.escapeHtml(firstItem.subject || '') + '</span>' +
          '</div>' +
          '<div class="change-sub">' +
            Common.escapeHtml(teacherName(ch.requesterId)) + ' → ' + Common.escapeHtml(teacherName(ch.partnerId)) +
            ' · 사유: ' + (ch.reason ? Common.escapeHtml(ch.reason) : '비공개') +
          '</div>' +
        '</div>' +
        '<div class="controls-row">' + buttons + '</div>' +
      '</div>';
    }).join('');

    listEl.querySelectorAll('[data-act]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        handleMutateAction(
          btn.getAttribute('data-act'),
          btn.getAttribute('data-id'),
          Number(btn.getAttribute('data-ver'))
        );
      });
    });

    listEl.querySelectorAll('[data-request-notice]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var target = (state.changes || []).find(function (c) { return c.id === btn.getAttribute('data-request-notice'); });
        showRequestNotice(target);
      });
    });

    listEl.querySelectorAll('[data-copy-notify]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        copyNotifyTemplate(btn.getAttribute('data-copy-notify'));
      });
    });

    listEl.querySelectorAll('[data-copy-ledger]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        copyLedgerLine(btn.getAttribute('data-copy-ledger'));
      });
    });

    listEl.querySelectorAll('[data-hwpx-doc]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        openHwpxModal(btn.getAttribute('data-hwpx-doc'));
      });
    });
  }

  function openHwpxModal(changeId) {
    var ch = (state.changes || []).find(function (c) { return c.id === changeId; });
    if (!ch) return;
    editingHwpxChangeId = changeId;

    var modal = document.getElementById('hwpx-modal');
    var firstItem = (ch.items && ch.items[0]) || {};
    var firstOrig = (ch.orig && ch.orig[0]) || {};

    document.getElementById('hwpx-title').value = '결·보강 및 수업교체 계획서 (' + ch.id + ')';
    document.getElementById('hwpx-drafter').value = teacherName(ch.requesterId);
    document.getElementById('hwpx-date').value = new Date().toISOString().slice(0, 10);
    document.getElementById('hwpx-reason').value = ch.reason || '';
    document.getElementById('hwpx-preview-summary').textContent =
      '대상: ' + (firstOrig.date || '') + ' ' + (firstOrig.period || '') + '교시 (' + (firstOrig.classId || '') + ') ' +
      (firstOrig.subject || '') + '(' + teacherName(firstOrig.teacherId) + ') → ' +
      (firstItem.date || '') + ' ' + (firstItem.period || '') + '교시 ' +
      (firstItem.subject || '') + '(' + teacherName(firstItem.teacherId) + ')';

    modal.classList.remove('hidden');
  }

  function handleDownloadHwpxConfirm(format) {
    var ch = (state.changes || []).find(function (c) { return c.id === editingHwpxChangeId; });
    if (!ch || !Hwpx) return;

    var typeMap = { swap: '수업교체', sub: '보강', study: '자습', pull: '당김' };
    var rows = (ch.items || []).map(function (it, idx) {
      var orig = (ch.orig && ch.orig[idx]) || (ch.orig && ch.orig[0]) || {};
      return {
        typeLabel: typeMap[ch.type] || ch.type,
        origTime: (orig.date || '') + ' ' + (orig.period || '') + '교시',
        newTime: (it.date || '') + ' ' + (it.period || '') + '교시',
        classId: it.classId || orig.classId || '',
        origInfo: (orig.subject || '') + ' (' + teacherName(orig.teacherId) + ')',
        newInfo: (it.subject || '') + ' (' + teacherName(it.teacherId) + ')',
        reason: document.getElementById('hwpx-reason').value || ch.reason || ''
      };
    });

    var approvalRaw = document.getElementById('hwpx-approval').value || '담당, 교무부장, 교감, 교장';
    var docData = {
      title: document.getElementById('hwpx-title').value,
      schoolName: (state.settings && state.settings.schoolName) || '한빛중학교',
      docDate: document.getElementById('hwpx-date').value,
      drafter: document.getElementById('hwpx-drafter').value,
      approvalLine: approvalRaw.split(',').map(function (s) { return s.trim(); }).filter(Boolean),
      rows: rows,
      note: document.getElementById('hwpx-note').value
    };

    var isDoc = format === 'doc';
    var blob = isDoc ? Hwpx.buildCompatibleDocBlob(docData) : Hwpx.buildHwpxBlob(docData);
    var ext = isDoc ? '.doc' : '.hwpx';
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '결보강계획서_' + ch.id + ext;
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);

    document.getElementById('hwpx-modal').classList.add('hidden');
    Common.showToast('문서(결보강계획서_' + ch.id + ext + ')를 다운로드했습니다.', 'success');
  }

  async function handleMutateAction(action, id, expectedVersion) {
    var res = await server.mutateChange({
      action: action,
      id: id,
      expectedVersion: expectedVersion
    });
    if (!res.ok) {
      Common.showToast(res.error || '처리 실패', 'error');
      await loadPrivateState();
      return;
    }
    state = res.data;
    renderAll();
    Common.showToast(id + ' 처리가 완료되었습니다.', 'success');
  }

  async function handleBatchApprove() {
    if (!currentUser || currentUser.role !== 'admin') {
      Common.showToast('관리자만 일괄 결재할 수 있습니다.', 'warn');
      return;
    }
    var targets = (state.changes || []).filter(function (c) { return c.status === 'accepted'; });
    if (!targets.length) {
      Common.showToast('승인 대기(accepted) 상태인 건이 없습니다.', 'info');
      return;
    }
    var count = 0;
    var failCount = 0;
    var lastError = '';
    for (var i = 0; i < targets.length; i++) {
      var res = await server.mutateChange({
        action: 'approveAndApply',
        id: targets[i].id,
        expectedVersion: targets[i].version
      });
      if (res.ok) {
        state = res.data;
        count++;
      } else {
        failCount++;
        lastError = res.error || res.errorCode || '실패';
      }
    }
    renderAll();
    if (failCount > 0) {
      Common.showToast(count + '건 승인, ' + failCount + '건 실패 (' + lastError + ')', 'warn');
    } else {
      Common.showToast(count + '건을 일괄 승인·반영했습니다.', 'success');
    }
  }

  /**
   * 4.3.2 원클릭 통보 문구 복사 (맞교환 전 교시 포함 + 학생용 확인링크)
   */
  async function copyNotifyTemplate(changeId) {
    var ch = (state.changes || []).find(function (c) { return c.id === changeId; });
    if (!ch) return;
    var items = ch.items || [];
    var origs = ch.orig || [];
    var timeSummary = items.map(function (it) {
      return (it.date || '') + ' ' + (it.period || '') + '교시(' + (it.classId || '') + ')';
    }).join(' ↔ ');
    var subSummary = items.map(function (it, idx) {
      var o = origs[idx] || origs[0] || {};
      return (o.subject || '') + '→' + (it.subject || '');
    }).join(', ');
    var studentUrl = new URL('../student/', window.location.href).href;
    var text = '[시간표 알림] ' + teacherName(ch.requesterId) + ' ↔ ' + teacherName(ch.partnerId) +
      ' 수업 교체 안내 / 일시: ' + timeSummary +
      ' / 과목: ' + subSummary +
      ' / 확인링크: ' + studentUrl;
    await Common.copyText(text);
    Common.showToast('통보 문구를 클립보드에 복사했습니다.', 'success');
  }

  /**
   * 4.3.3 결보강 대장 1줄 탭 구분 텍스트 복사 (맞교환 전 교시 포함)
   */
  async function copyLedgerLine(changeId) {
    var ch = (state.changes || []).find(function (c) { return c.id === changeId; });
    if (!ch) return;
    var items = ch.items || [];
    var origs = ch.orig || [];
    var firstItem = items[0] || {};
    var periodSummary = items.map(function (it) { return (it.period || '') + '교시'; }).join('↔');
    var subSummary = items.map(function (it, idx) {
      var o = origs[idx] || origs[0] || {};
      return (o.subject || '') + '→' + (it.subject || '');
    }).join(', ');
    var line = [
      firstItem.date || '',
      periodSummary,
      firstItem.classId || '',
      subSummary,
      teacherName(firstItem.teacherId),
      ch.reason || ''
    ].join('\t');
    await Common.copyText(line);
    Common.showToast('결보강 대장 1줄(탭 구분)을 복사했습니다.', 'success');
  }

  function renderTimetable() {
    var head = document.getElementById('staff-timetable-head');
    var body = document.getElementById('staff-timetable-body');
    var guide = document.getElementById('swap-guide-text');
    var clearBtn = document.getElementById('btn-clear-swap-pick');
    var titleEl = document.getElementById('staff-timetable-title');
    var myBtn = document.getElementById('btn-view-my-timetable');
    var clsBtn = document.getElementById('btn-view-class-timetable');
    var clsWrap = document.getElementById('staff-class-select-wrap');
    if (!head || !body || !state) return;

    var myTid = currentUser && currentUser.teacherId ? currentUser.teacherId : '';
    var effectiveMode = (timetableViewMode === 'my' && myTid) ? 'my' : 'class';
    if (myBtn) {
      myBtn.classList.toggle('btn-primary', effectiveMode === 'my');
      myBtn.classList.toggle('btn-secondary', effectiveMode !== 'my');
      myBtn.disabled = !myTid;
    }
    if (clsBtn) {
      clsBtn.classList.toggle('btn-primary', effectiveMode === 'class');
      clsBtn.classList.toggle('btn-secondary', effectiveMode !== 'class');
    }
    if (clsWrap) clsWrap.classList.toggle('hidden', effectiveMode === 'my');
    if (titleEl) {
      titleEl.textContent = effectiveMode === 'my'
        ? ('내 시간표 · ' + teacherName(myTid))
        : ('학급 시간표 · ' + selectedClassId);
    }

    var week = Common.getWeekDates(currentWeekBase);
    var periodsPerDay = (state.settings && state.settings.periodsPerDay) || 7;

    head.innerHTML = '<th>교시</th>' + week.map(function (w) {
      return '<th>' + w.dayOfWeek + '<br><span class="muted">' + w.shortDate + '</span></th>';
    }).join('');

    var dayCellsMap = {};
    week.forEach(function (w) {
      dayCellsMap[w.dateStr] = Shared.computeDayCells(state, w.dateStr);
    });

    var swappableMap = null;
    if (pickedSource) {
      var targetClsForSwap = pickedSource.classId || selectedClassId;
      selectedClassId = targetClsForSwap;
      swappableMap = Core.findSwappableSlots(
        state,
        pickedSource.date,
        pickedSource.period,
        targetClsForSwap,
        week
      );
      if (guide) {
        guide.innerHTML = '<strong>' + Common.escapeHtml(shortDateDow(pickedSource.date)) + ' ' + pickedSource.period + '교시 ' +
          Common.escapeHtml(targetClsForSwap) + ' ' + Common.escapeHtml(pickedSource.cell.subject) + '(' + Common.escapeHtml(pickedSource.cell.teacherName) + ')</strong> 선택됨. ' +
          '초록 칸은 같은 날, 노란 칸은 다른 날 교체입니다. 누르면 바로 신청됩니다.';
      }
      if (clearBtn) clearBtn.classList.remove('hidden');
    } else {
      if (guide) {
        guide.textContent = '바꿀 수업을 누르면 교체할 수 있는 시간이 색으로 표시됩니다.';
      }
      if (clearBtn) clearBtn.classList.add('hidden');
    }

    var dpMap = (state.settings && state.settings.dayPeriods) || { '월': 7, '화': 7, '수': 6, '목': 7, '금': 6 };
    var html = '';
    for (var p = 1; p <= periodsPerDay; p++) {
      html += '<tr><td class="period-col">' + p + '교시<span class="pc-time">' + Common.periodRangeLabel(state.settings, p) + '</span></td>';
      for (var d = 0; d < week.length; d++) {
        var dateStr = week[d].dateStr;
        var dow = week[d].dayOfWeek;
        var maxDayP = Number(dpMap[dow]) || 7;
        var cell = null;
        var cellClassId = selectedClassId;

        if (effectiveMode === 'my' && !pickedSource) {
          var cellsForDay = dayCellsMap[dateStr] || {};
          var keys = Object.keys(cellsForDay);
          for (var ki = 0; ki < keys.length; ki++) {
            var cand = cellsForDay[keys[ki]];
            if (cand && Number(cand.period) === p && cand.teacherId === myTid) {
              cell = cand;
              cellClassId = cand.classId;
              break;
            }
          }
        } else {
          cell = dayCellsMap[dateStr][selectedClassId + '__' + p];
        }

        if (p > maxDayP && !cell) {
          html += '<td><div class="cell-box cell-locked muted" style="font-size:0.75rem;">6교시 운영</div></td>';
          continue;
        }
        if (!cell) {
          html += '<td><div class="cell-box muted">-</div></td>';
          continue;
        }

        var cls = 'cell-box cell-clickable';
        var extraBadge = '';
        var titleText = '';
        var todayYmd = Shared.formatDateYMD(new Date());
        var max4WYmd = Core.addDaysYMD ? Core.addDaysYMD(todayYmd, 27) : todayYmd;
        var outOf4W = dateStr < todayYmd || dateStr > max4WYmd;

        if (pickedSource && swappableMap) {
          var swInfo = swappableMap[dateStr + '__' + p];
          if (swInfo && swInfo.isSelf) {
            cls += ' cell-selected';
            extraBadge = '<span class="cell-swap-badge badge-primary">선택됨</span>';
          } else if (swInfo && swInfo.swappable && (!sameDayOnlyFilter || swInfo.isSameDay)) {
            cls += swInfo.isSameDay ? ' cell-swappable' : ' cell-swappable-diff';
            extraBadge = swInfo.isSameDay
              ? '<span class="cell-swap-badge badge-swap-ok">같은 날 교체</span>'
              : '<span class="cell-swap-badge badge-swap-diff">다른 날 · 문서</span>';
            titleText = swInfo.reason;
          } else {
            cls += ' cell-unswappable';
            titleText = (swInfo && swInfo.reason) || (sameDayOnlyFilter ? '당일 교체가 아님' : '교체 불가');
            extraBadge = ''; // 이유는 칸에 올리면(title) 또는 누르면 안내로 보여 준다. 칸에 글을 늘어놓지 않는다
          }
        } else {
          if (cell.source === 'change') cls += ' cell-changed';
          else if (cell.locked) cls += ' cell-locked';
          if (outOf4W && !cell.locked) {
            cls += ' cell-disabled';
            titleText = '지난 수업 또는 4주 밖 수업 (교체 요청 불가)';
          }
        }

        var myView = effectiveMode === 'my' && !pickedSource;
        var scol = myView ? Common.gradeColor(cellClassId) : Common.subjectColor(cell.baseSubject || cell.subject);
        var inlineStyle = ' style="' + (scol ? '--sc:' + scol + ';' : '') + ((outOf4W && !pickedSource && !cell.locked) ? 'opacity:0.45;cursor:not-allowed;' : '') + '"';
        if (scol) cls += ' has-subj';
        var statusTagHtml = '';
        if (cell.source === 'change') statusTagHtml = '<span class="cell-tag">교체</span>';
        else if (cell.locked) statusTagHtml = '<span class="cell-tag">고정</span>';
        // 내 시간표: 어느 반인지가 중요하므로 학급을 크게, 과목은 작게
        var subLine = myView ? Common.escapeHtml(cellClassId) : Common.escapeHtml(cell.subject);
        var subTeacher = myView
          ? ('<span class="cell-teacher">' + Common.escapeHtml(cell.subject) + '</span>')
          : ('<span class="cell-teacher">' + Common.escapeHtml(cell.teacherName) + '</span>');

        html += '<td><div class="' + cls + '" data-date="' + dateStr + '" data-period="' + p + '" data-class-id="' + Common.escapeHtml(cellClassId) + '" title="' + Common.escapeHtml(titleText) + '"' + inlineStyle + '>' +
          extraBadge +
          statusTagHtml +
          '<span class="cell-subject">' + subLine + '</span>' +
          subTeacher +
          '</div></td>';
      }
      html += '</tr>';
    }
    body.innerHTML = html;
    Common.decorateWeekTable(head, body, week, state.settings);
    var weekLabelEl = document.getElementById('staff-week-label');
    if (weekLabelEl) weekLabelEl.textContent = Common.weekRangeLabel(week);
    // 지금 보는 주 버튼을 눌린 모양으로
    var baseMon = Common.getWeekDates(Common.getSchoolWeekBase(new Date()))[0].dateStr;
    var weekOff = Math.round((new Date(week[0].dateStr + 'T00:00:00Z') - new Date(baseMon + 'T00:00:00Z')) / (7 * 86400000));
    document.querySelectorAll('button[data-week-jump]').forEach(function (b) {
      b.classList.toggle('btn-secondary', Number(b.getAttribute('data-week-jump')) === weekOff);
    });
    renderTodayStripAndNow(body, week, dayCellsMap, effectiveMode, myTid);
    applyStaffViewMode(head, body, week);
    // '당일 교체만 보기'는 교체할 수업을 골랐을 때만 의미가 있어 그때만 보인다
    var sameDayBtn = document.getElementById('btn-filter-sameday');
    if (sameDayBtn) sameDayBtn.classList.toggle('hidden', !pickedSource);

    body.querySelectorAll('.cell-clickable').forEach(function (el) {
      el.addEventListener('click', function () {
        var dt = el.getAttribute('data-date');
        var pr = Number(el.getAttribute('data-period'));
        var cid = el.getAttribute('data-class-id');
        if (cid) selectedClassId = cid;
        handleTimetableCellClick(dt, pr, dayCellsMap, swappableMap);
      });
    });

    render4WeekCandidatesPanel();
  }

  function render4WeekCandidatesPanel() {
    var panel = document.getElementById('swap-4week-panel');
    var groupsEl = document.getElementById('swap-4week-groups');
    var countEl = document.getElementById('swap-4week-count');
    var subBox = document.getElementById('sub-4week-box');
    if (!panel || !groupsEl || !Core.findSwappableSlots4Weeks) return;

    if (!pickedSource || !state) {
      panel.classList.add('hidden');
      groupsEl.innerHTML = '';
      return;
    }

    var todayYmd = Shared.formatDateYMD(new Date());
    if (!fourWeekCache || fourWeekCache.todayStr !== todayYmd) {
      fourWeekCache = Core.build4WeekEffectiveGridCache(state, todayYmd);
    }

    var res4 = Core.findSwappableSlots4Weeks(
      state,
      pickedSource.date,
      pickedSource.period,
      pickedSource.classId,
      todayYmd,
      fourWeekCache,
      { nowIso: new Date().toISOString() }
    );
    panel.classList.remove('hidden');

    if (!res4.ok) {
      if (countEl) countEl.textContent = '0건';
      groupsEl.innerHTML = '<div class="muted">' + Common.escapeHtml(res4.error) + '</div>';
      if (subBox) subBox.innerHTML = '';
      return;
    }

    var sameWeekOnly = Boolean(document.getElementById('chk-4w-sameweek') && document.getElementById('chk-4w-sameweek').checked);
    var noWarnOnly = Boolean(document.getElementById('chk-4w-nowarn') && document.getElementById('chk-4w-nowarn').checked);
    var sortBy = (document.getElementById('sel-4w-sort') && document.getElementById('sel-4w-sort').value) || 'date';

    var sourceWeekOffset = Math.floor((new Date(pickedSource.date + 'T00:00:00Z') - new Date(todayYmd + 'T00:00:00Z')) / (7 * 86400000));
    var filtered = res4.candidates.filter(function (c) {
      if (sameWeekOnly && c.weekOffset !== sourceWeekOffset) return false;
      if (noWarnOnly && c.warningCount > 0) return false;
      return true;
    });

    filtered.sort(function (a, b) {
      if (sortBy === 'warn' && a.warningCount !== b.warningCount) {
        return a.warningCount - b.warningCount;
      }
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return a.period - b.period;
    });

    if (countEl) countEl.textContent = '총 ' + filtered.length + '건 가능';

    if (!filtered.length) {
      groupsEl.innerHTML = '<div class="muted">조건에 맞는 4주 내 교체 가능 후보가 없습니다.</div>';
    } else {
      var byWeek = {};
      filtered.forEach(function (c) {
        if (!byWeek[c.weekOffset]) byWeek[c.weekOffset] = { label: c.weekLabel, items: [] };
        byWeek[c.weekOffset].items.push(c);
      });

      groupsEl.innerHTML = Object.keys(byWeek).sort(function (a, b) { return Number(a) - Number(b); }).map(function (wkKey) {
        var grp = byWeek[wkKey];
        var isExp = Boolean(expandedWeeks4W[wkKey]);
        var visible = isExp ? grp.items : grp.items.slice(0, 10);
        var btns = visible.map(function (c) {
          var warnTxt = c.warningCount > 0 ? (' ⚠(' + c.warnings.join(', ') + ')') : '';
          var badgeCls = c.isSameDay ? 'btn-success' : 'btn-warn';
          return '<button type="button" class="btn btn-sm ' + badgeCls + '" data-4w-date="' + c.date + '" data-4w-period="' + c.period + '" style="margin:3px;">' +
            Common.escapeHtml(c.date + '(' + c.dayOfWeek + ') ' + c.period + '교시 · ' + c.subject + '(' + c.teacherName + ')' + warnTxt) +
            '</button>';
        }).join('');
        var moreBtn = (!isExp && grp.items.length > 10)
          ? '<button type="button" class="btn btn-sm" data-4w-more="' + wkKey + '">더 보기 (+' + (grp.items.length - 10) + ')</button>'
          : '';
        return '<div style="margin-bottom:10px;"><strong>' + Common.escapeHtml(grp.label) + ' (' + grp.items.length + '건)</strong><div>' + btns + moreBtn + '</div></div>';
      }).join('');

      groupsEl.querySelectorAll('button[data-4w-more]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          expandedWeeks4W[btn.getAttribute('data-4w-more')] = true;
          render4WeekCandidatesPanel();
        });
      });

      groupsEl.querySelectorAll('button[data-4w-date]').forEach(function (btn) {
        btn.addEventListener('click', async function () {
          var tDate = btn.getAttribute('data-4w-date');
          var tPeriod = Number(btn.getAttribute('data-4w-period'));
          var targetCand = filtered.find(function (x) { return x.date === tDate && x.period === tPeriod; });
          if (!targetCand) return;
          var res = await server.mutateChange({
            action: 'request',
            change: {
              type: 'swap',
              reasonType: 'swap',
              reason: targetCand.isSameDay ? '당일 수업 맞교체' : '4주 내 다른 날 수업 맞교체',
              requesterId: pickedSource.cell.teacherId,
              partnerId: targetCand.teacherId,
              items: [
                {
                  date: pickedSource.date,
                  period: pickedSource.period,
                  classId: pickedSource.classId,
                  assignId: targetCand.assignId,
                  teacherId: targetCand.teacherId,
                  subject: targetCand.subject
                },
                {
                  date: targetCand.date,
                  period: targetCand.period,
                  classId: pickedSource.classId,
                  assignId: pickedSource.cell.assignId,
                  teacherId: pickedSource.cell.teacherId,
                  subject: pickedSource.cell.subject
                }
              ]
            }
          });
          if (!res.ok) {
            Common.showToast(res.error || '교체 요청 실패', 'error');
          } else {
            state = res.data;
            pickedSource = null;
            fourWeekCache = null;
            renderAll();
            Common.showToast('4주 후보(' + tDate + ' ' + tPeriod + '교시)로 교체 신청을 등록했습니다.', 'success');
            showRequestNotice(res.change);
          }
        });
      });
    }

    if (subBox && Core.classifySwapSlots4Weeks) {
      var cls4 = Core.classifySwapSlots4Weeks(state, pickedSource.date, pickedSource.period, pickedSource.classId, todayYmd, { cache: fourWeekCache, maxDepth: 2, nowIso: new Date().toISOString() });
      if (cls4.ok) {
        var extraCands = cls4.candidates.filter(function (c) { return c.grade === 'chain' || c.grade === 'substitute'; }).slice(0, 6);
        var sumLine = '<strong>5단계 판정 요약:</strong> ' +
          '✅ 맞교환 ' + (cls4.counts.swap || 0) + ' · ' +
          '🔗 연쇄 ' + (cls4.counts.chain || 0) + ' · ' +
          '🧑‍🏫 보강 ' + (cls4.counts.substitute || 0) + ' · ' +
          '⛔ 불가 ' + (cls4.counts.blocked || 0) + ' · ' +
          '⚠️ 충돌 ' + (cls4.counts.conflict || 0);
        var extraHtml = extraCands.length
          ? '<div style="margin-top:6px;">' + extraCands.map(function (c, i) {
              var led = Core.previewSwapLedger ? Core.previewSwapLedger(state, pickedSource.classId, pickedSource.cell, c.targetCell, c) : null;
              var ledTxt = led ? (' · 시수: ' + led.summaryText) : '';
              var styleCls = c.grade === 'chain' ? 'btn-primary' : 'btn-secondary';
              var label = c.grade === 'chain'
                ? (c.badge + ' · ' + c.date + '(' + c.dayOfWeek + ') ' + c.period + '교시 ' + c.subject + ' (문서 ' + c.docCount + '건)' + ledTxt)
                : (c.badge + ' · ' + c.date + '(' + c.dayOfWeek + ') ' + c.period + '교시 ' + c.subject + ' → 대체 ' + c.substitute.teacherName + '(' + c.substitute.priorityLabel + ')' + ledTxt);
              return '<button type="button" class="btn btn-sm ' + styleCls + '" data-extra-swap="' + i + '" style="margin:2px;">' + Common.escapeHtml(label) + '</button>';
            }).join('') + '</div>'
          : '';
        subBox.innerHTML = sumLine + extraHtml;
        subBox.querySelectorAll('[data-extra-swap]').forEach(function (btn) {
          btn.addEventListener('click', async function () {
            var picked = extraCands[Number(btn.getAttribute('data-extra-swap'))];
            if (!picked) return;
            if (picked.grade === 'chain' && picked.bestBundle) {
              var tx = Core.validateSwapBundleTransaction(state, picked.bestBundle.changes);
              if (!tx.ok) {
                Common.showToast(tx.error || '연쇄 교체 충돌로 전체 취소했습니다.', 'error');
                return;
              }
              var appliedCount = 0;
              for (var ti = 0; ti < tx.applied.length; ti++) {
                var rTx = await server.mutateChange({ action: 'request', change: tx.applied[ti] });
                if (!rTx.ok) {
                  Common.showToast('연쇄 교체 저장 중 충돌: ' + (rTx.error || ''), 'error');
                  return;
                }
                state = rTx.data;
                appliedCount++;
              }
              pickedSource = null;
              fourWeekCache = null;
              renderAll();
              Common.showToast('연쇄 교체 ' + appliedCount + '건을 한 묶음으로 신청했습니다.', 'success');
            } else if (picked.grade === 'substitute' && picked.substitute) {
              Common.showToast('보강 제안: ' + picked.subDate + ' ' + picked.subPeriod + '교시 대체 교사 ' + picked.substitute.teacherName + ' (' + picked.substitute.priorityLabel + ', 시수차이 ' + picked.ledgerDelta + ')', 'info');
            }
          });
        });
      }
    } else if (subBox && Core.findSubstituteTeachers4Weeks) {
      var subs = Core.findSubstituteTeachers4Weeks(state, pickedSource.date, pickedSource.period, pickedSource.classId, todayYmd, fourWeekCache);
      subBox.innerHTML = '<strong>대강 가능 교사 (' + subs.length + '명):</strong> ' +
        (subs.length ? subs.map(function (s) { return Common.escapeHtml(s.teacherName + '(' + s.subject + ')'); }).join(', ') : '<span class="muted">없음</span>');
    }
  }

  async function handleTimetableCellClick(dateStr, period, dayCellsMap, swappableMap) {
    var clickedCell = dayCellsMap[dateStr] && dayCellsMap[dateStr][selectedClassId + '__' + period];
    if (!clickedCell) return;

    if (!pickedSource) {
      if (clickedCell.locked) {
        Common.showToast('고정 블록(창체·동아리 등)은 교체할 수 없습니다.', 'warn');
        return;
      }
      var todayStr = Shared.formatDateYMD(new Date());
      var max4W = Core.addDaysYMD ? Core.addDaysYMD(todayStr, 27) : todayStr;
      if (dateStr < todayStr || dateStr > max4W) {
        Common.showToast('오늘부터 4주 이내(' + todayStr + ' ~ ' + max4W + ') 수업만 교체 요청할 수 있습니다.', 'warn');
        return;
      }
      if (Shared.computeExpiresAt) {
        var slotExp = Shared.computeExpiresAt(dateStr, period, state && state.settings);
        if (new Date().toISOString() > slotExp) {
          Common.showToast('이 수업은 이미 시작 20분 전이 지나 교체할 수 없습니다.', 'warn');
          return;
        }
      }
      expandedWeeks4W = {};
      pickedSource = { date: dateStr, period: period, classId: selectedClassId, cell: clickedCell };
      renderTimetable();
      return;
    }

    if (pickedSource.date === dateStr && pickedSource.period === period) {
      pickedSource = null;
      renderTimetable();
      return;
    }

    var swInfo = swappableMap && swappableMap[dateStr + '__' + period];
    if (!swInfo || !swInfo.swappable || (sameDayOnlyFilter && !swInfo.isSameDay)) {
      Common.showToast((swInfo && swInfo.reason) || '교체할 수 없는 시간입니다.', 'warn');
      return;
    }

    var isSameDay = pickedSource.date === dateStr;
    var reasonText = isSameDay
      ? '당일 수업 교체 (' + pickedSource.period + '교시 ↔ ' + period + '교시)'
      : '이일 수업 교체 (' + pickedSource.date + ' ' + pickedSource.period + '교시 ↔ ' + dateStr + ' ' + period + '교시)';

    var res = await server.mutateChange({
      action: 'request',
      change: {
        type: 'swap',
        reasonType: 'swap',
        reason: reasonText,
        requesterId: pickedSource.cell.teacherId,
        partnerId: clickedCell.teacherId,
        items: [
          {
            date: pickedSource.date,
            period: pickedSource.period,
            classId: selectedClassId,
            assignId: clickedCell.assignId,
            teacherId: clickedCell.teacherId,
            subject: clickedCell.subject
          },
          {
            date: dateStr,
            period: period,
            classId: selectedClassId,
            assignId: pickedSource.cell.assignId,
            teacherId: pickedSource.cell.teacherId,
            subject: pickedSource.cell.subject
          }
        ]
      }
    });

    if (!res.ok) {
      Common.showToast(res.error || '교체 신청 실패', 'error');
      return;
    }

    state = res.data;
    pickedSource = null;
    renderAll();
    Common.showToast(
      res.change.id + ' 교체 신청 완료! ' + (isSameDay ? '(당일 교체: 문서 불필요)' : '(다른 날 교체: 결보강 문서 필요)'),
      'success'
    );
    showRequestNotice(res.change);
  }

  function renderMasterData() {
    if (!state) return;
    var teachers = state.teachers || [];
    var classes = state.classes || [];
    var assignments = state.assignments || [];
    var lockedSlots = (state.baseTimetable || []).filter(function (s) { return s.locked; });

    // 0. 학교 규모 (학년별 학급 수) 및 요일별 교시 수 표시
    [1, 2, 3].forEach(function (g) {
      var inp = document.getElementById('cfg-grade' + g + '-classes');
      if (inp) {
        inp.value = classes.filter(function (c) { return Number(c.grade) === g; }).length;
      }
    });
    var scaleSum = document.getElementById('school-scale-summary');
    if (scaleSum) {
      scaleSum.textContent = '현재 총 ' + classes.length + '학급';
    }
    var dp = (state.settings && state.settings.dayPeriods) || { '월': 7, '화': 7, '수': 6, '목': 7, '금': 6 };
    var sumDayPeriods = 0;
    ['월', '화', '수', '목', '금'].forEach(function (d) {
      var sel = document.getElementById('cfg-day-' + d);
      var val = Number(dp[d]) || 7;
      if (sel) sel.value = String(val);
      sumDayPeriods += val;
    });
    var wkBadge = document.getElementById('weekly-hours-total-badge');
    if (wkBadge) {
      var targetWk = (state.settings && Number(state.settings.weeklyTargetHours)) || 33;
      wkBadge.textContent = '주간 총 ' + sumDayPeriods + '시수 / 기준 ' + targetWk + '시수' + (sumDayPeriods === targetWk ? ' (충족)' : ' (조정필요)');
      wkBadge.className = sumDayPeriods === targetWk ? 'badge badge-success' : 'badge badge-danger';
    }

    // 우리학교 14개 교과 + 2개 비교과 코드표 및 datalist 채우기
    var subjLegend = document.getElementById('school-subjects-legend');
    var subjList = document.getElementById('school-subjects-list');
    var schoolSubjs = Shared.SCHOOL_SUBJECTS || [];
    var extraSubjs = Shared.EXTRA_SUBJECTS || [];
    if (subjLegend) {
      subjLegend.innerHTML =
        '<strong>우리학교 교과목(14):</strong> ' +
        schoolSubjs.map(function (s) { return '<span class="badge badge-muted" style="margin:1px 3px;">' + s.name + '</span>'; }).join('');
    }
    if (subjList) {
      subjList.innerHTML = schoolSubjs.map(function (s) {
        return '<option value="' + Common.escapeHtml(s.name) + '">' + s.code + '</option>';
      }).join('');
    }

    // 추가 폼 셀렉트 채우기
    var clsOpts = classes.map(function (c) {
      return '<option value="' + c.id + '">' + Common.escapeHtml(c.roomName || c.id) + '</option>';
    }).join('');
    var tOpts = teachers.map(function (t) {
      return '<option value="' + t.id + '">' + Common.escapeHtml(t.name + ' (' + t.subject + ')') + '</option>';
    }).join('');

    ['add-a-class', 'add-l-class'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.innerHTML = clsOpts;
    });
    ['add-a-teacher', 'add-l-teacher', 'add-u-teacher'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.innerHTML = tOpts;
    });

    // 1. 교사 표
    var submittedMap = (state.settings && state.settings.submittedTeachers) || {};
    var submittedCount = teachers.filter(function (t) { return Boolean(submittedMap[t.id]); }).length;
    var subStatusEl = document.getElementById('master-submit-status');
    if (subStatusEl) {
      subStatusEl.textContent = '회신 반영 ' + submittedCount + ' / ' + teachers.length + '명';
      subStatusEl.className = submittedCount === teachers.length && teachers.length > 0 ? 'badge badge-success' : 'badge badge-primary';
    }

    var tBody = document.getElementById('master-teachers-body');
    var curSem = Number((state.settings && state.settings.activeSemester) || 1);
    if (tBody) {
      tBody.innerHTML = teachers.map(function (t, idx) {
        var unavail = Array.isArray(t.unavailableSlots) ? t.unavailableSlots.join(', ') : (t.unavailableSlots || '');
        var isSub = Boolean(submittedMap[t.id]);
        var tSubjs = Core.getTeacherSubjects ? Core.getTeacherSubjects(t) : [t.subject || ''];
        var hrOpts = '<option value="">(비담임)</option>' + classes.map(function (c) {
          return '<option value="' + Common.escapeHtml(c.id) + '"' + (t.homeroomClassId === c.id ? ' selected' : '') + '>' +
            Common.escapeHtml(c.id) + '</option>';
        }).join('');
        var bd = Core.computeTeacherActualHoursBreakdown
          ? Core.computeTeacherActualHoursBreakdown(state, t.id, curSem)
          : { total: Number(t.maxHours) || 0, breakdownText: '', diffLabel: '' };
        t.maxHours = bd.total;
        return '<tr data-t-idx="' + idx + '">' +
          '<td><input type="text" class="input" data-t-field="name" value="' + Common.escapeHtml(t.name) + '" style="width:86px;padding:3px 6px;" /></td>' +
          '<td><input type="text" class="input" data-t-field="subjects" value="' + Common.escapeHtml(tSubjs.join(', ')) + '" placeholder="예: 사회, 역사" style="width:130px;padding:3px 6px;" /></td>' +
          '<td><select class="select" data-t-field="homeroomClassId" style="padding:3px 6px;">' + hrOpts + '</select></td>' +
          '<td style="text-align:center;"><input type="checkbox" data-t-field="isSportsTeacher"' + (t.isSportsTeacher ? ' checked' : '') + ' /></td>' +
          '<td><strong>' + bd.total + '시간</strong>' +
            (bd.breakdownText ? '<div class="muted" style="font-size:0.76rem;">' + Common.escapeHtml(bd.breakdownText) + '</div>' : '') +
            (bd.diffLabel ? '<span class="badge badge-muted" style="font-size:0.72rem;">' + Common.escapeHtml(bd.diffLabel) + '</span>' : '') +
          '</td>' +
          '<td>' +
            '<span class="muted" style="font-size:0.82rem;">' + Common.escapeHtml(unavail || '없음') + '</span> ' +
            '<input type="hidden" data-t-field="unavailableSlots" value="' + Common.escapeHtml(unavail) + '" />' +
            '<button type="button" class="btn btn-sm btn-secondary" data-edit-unavail="' + idx + '">시간 선택</button>' +
          '</td>' +
          '<td>' +
            (isSub ? '<span class="badge badge-done">제출완료</span> ' : '<span class="badge badge-muted">미제출</span> ') +
            '<button class="btn btn-sm" data-dl-one-teacher="' + Common.escapeHtml(t.id) + '">양식(.xlsx)</button>' +
          '</td>' +
          '<td><button class="btn btn-sm" style="color:#DC2626;" data-del-teacher="' + idx + '">삭제</button></td>' +
          '</tr>';
      }).join('');
      tBody.querySelectorAll('[data-edit-unavail]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          openUnavailMatrixModal(Number(btn.getAttribute('data-edit-unavail')));
        });
      });
      tBody.querySelectorAll('[data-del-teacher]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var delIdx = Number(btn.getAttribute('data-del-teacher'));
          var tObj = state.teachers[delIdx];
          openConfirmActionModal('교사 삭제 확인', (tObj ? tObj.name : '해당 교사') + '을(를) 명단에서 삭제할까요?', function () {
            state.teachers.splice(delIdx, 1);
            renderMasterData();
          });
        });
      });
      tBody.querySelectorAll('[data-dl-one-teacher]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          handleDownloadSingleTeacherExcel(btn.getAttribute('data-dl-one-teacher'));
        });
      });
    }

    // 중복 이름 교사 합치기 배너 (예: '김사회' 2줄)
    var dupBanner = document.getElementById('dup-teacher-merge-banner');
    if (dupBanner) {
      var nameCounts = {};
      teachers.forEach(function (t) {
        var nk = String(t.name || '').trim();
        if (nk) nameCounts[nk] = (nameCounts[nk] || 0) + 1;
      });
      var dupNames = Object.keys(nameCounts).filter(function (k) { return nameCounts[k] >= 2; });
      if (dupNames.length > 0) {
        dupBanner.classList.remove('hidden');
        dupBanner.innerHTML = '같은 이름의 교사가 여러 줄 등록되어 있습니다: <strong>' + Common.escapeHtml(dupNames.join(', ')) + '</strong> ' +
          '<button type="button" id="btn-merge-dup-teachers" class="btn btn-sm btn-primary" style="margin-left:8px;">같은 사람으로 합치기</button>';
        var mergeBtn = document.getElementById('btn-merge-dup-teachers');
        if (mergeBtn) {
          mergeBtn.addEventListener('click', function () {
            openConfirmActionModal(
              '같은 이름 교사 합치기',
              dupNames.join(', ') + ' 교사의 여러 행을 한 사람(다중 담당과목)으로 합칠까요?',
              function () {
                if (Core.mergeDuplicateTeachersByName) {
                  var mRes = Core.mergeDuplicateTeachersByName(state.teachers, state.assignments);
                  state.teachers = mRes.teachers;
                  state.assignments = mRes.assignments;
                  renderMasterData();
                  Common.showToast(mRes.mergedCount + '건의 중복 교사 행을 한 사람으로 합쳤습니다.', 'success');
                }
              }
            );
          });
        }
      } else {
        dupBanner.classList.add('hidden');
      }
    }

    // ③ 과목별 교사 수 자동 집계 표
    var subjCountBox = document.getElementById('subject-teacher-count-box');
    if (subjCountBox && Core.summarizeTeachersBySubject) {
      var subjSum = Core.summarizeTeachersBySubject(teachers, state.curriculum || []);
      subjCountBox.innerHTML = '<h4 style="margin:6px 0;">과목별 교사 수 요약</h4>' +
        '<div style="display:flex;flex-wrap:wrap;gap:6px;">' +
        subjSum.map(function (s) {
          var cls = s.zeroWarning ? 'badge-warn-stripe' : 'badge-done';
          return '<span class="badge ' + cls + '" style="padding:5px 9px;">' +
            Common.escapeHtml(s.subject) + ': ' + s.teacherCount + '명' +
            (s.teacherNames.length ? ' (' + Common.escapeHtml(s.teacherNames.join(', ')) + ')' : ' ⚠ 미배정') +
          '</span>';
        }).join('') +
        '</div>';
    }
    renderTeacherConstraintsCard();

    // ④ 과목별 총 수요 · 평균 시수 · 교사별 예상 기준시수 화면
    var s4SubjBody = document.getElementById('step4-subject-avg-body');
    var s4TeachBody = document.getElementById('step4-teacher-exp-body');
    if (s4SubjBody && s4TeachBody && Core.calculateSubjectDemandAndAverages) {
      var avgData = Core.calculateSubjectDemandAndAverages(state, curSem);
      s4SubjBody.innerHTML = avgData.subjectAverages.map(function (sa) {
        return '<tr>' +
          '<td><strong>' + Common.escapeHtml(sa.subject) + '</strong></td>' +
          '<td>' + sa.totalDemand + '시간</td>' +
          '<td>' + sa.teacherCount + '명' + (sa.zeroWarning ? ' ⚠' : '') + '</td>' +
          '<td class="muted">' + Common.escapeHtml(sa.teacherNames.join(', ') || '-') + '</td>' +
          '<td>' + (sa.isSingleTeacher ? '<strong>' + sa.avgHours + '시간 (자동)</strong>' : (sa.avgHours + '시간 (참고)')) + '</td>' +
          '</tr>';
      }).join('') || '<tr><td colspan="5" class="muted">편제 데이터가 필요합니다.</td></tr>';

      s4TeachBody.innerHTML = avgData.teacherExpected.map(function (te) {
        return '<tr>' +
          '<td><strong>' + Common.escapeHtml(te.name) + '</strong></td>' +
          '<td><strong>' + te.expectedTotal + '시간</strong></td>' +
          '<td class="muted" style="font-size:0.8rem;">' + Common.escapeHtml(te.breakdownText) + '</td>' +
          '<td><button type="button" class="btn btn-sm" data-s4-dl="' + Common.escapeHtml(te.teacherId) + '">양식(.xlsx)</button></td>' +
          '</tr>';
      }).join('');
      s4TeachBody.querySelectorAll('[data-s4-dl]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          handleDownloadSingleTeacherExcel(btn.getAttribute('data-s4-dl'));
        });
      });
    }

    // ⑥ 협의 결과 요약 (항상 정식 과목 단위 키 사용, 쉼표 묶음 키 금지)
    var negBox = document.getElementById('negotiation-summary-box');
    if (negBox) {
      var bySubjNeg = {};
      assignments.forEach(function (a) {
        if (a.category === '창체' || a.subject === '창체(고정)' || a.subject === '스포츠클럽') return;
        var rawDept = String(a.department || a.subject || '');
        var rawTokens = rawDept.indexOf(',') !== -1 ? rawDept.split(/[,\n\r]+/) : [rawDept];
        var d = (Shared.normalizeSubjectName ? Shared.normalizeSubjectName(rawTokens[0].trim(), state.curriculum) : rawTokens[0].trim()) || rawDept;
        if (!bySubjNeg[d]) bySubjNeg[d] = {};
        var tid = a.teacherId || '__NONE__';
        if (!bySubjNeg[d][tid]) bySubjNeg[d][tid] = { name: tid === '__NONE__' ? '미배정' : teacherName(tid), hours: 0, cls: [] };
        bySubjNeg[d][tid].hours += Number(a.weeklyHours) || 0;
        bySubjNeg[d][tid].cls.push(a.classId);
      });
      var negLines = Object.keys(bySubjNeg).map(function (d) {
        var parts = Object.keys(bySubjNeg[d]).map(function (tid) {
          var it = bySubjNeg[d][tid];
          return it.name + ' ' + it.hours + '(' + it.cls.join(', ') + ')';
        });
        return '<div><strong>' + Common.escapeHtml(d) + ':</strong> ' + Common.escapeHtml(parts.join(' / ')) + '</div>';
      });
      negBox.innerHTML = negLines.length
        ? ('<div class="card" style="padding:10px 12px;background:#F8FAFD;border:1px solid #DCE3EE;"><strong>과목별 협의 결과 요약</strong><div style="margin-top:6px;font-size:0.86rem;">' + negLines.join('') + '</div></div>')
        : '';
    }

    // 1-2. 교사별 · 학년별 주당 시수 매트릭스
    renderTeacherGradeMatrix(teachers, classes, assignments);
    renderStep6Review();
    renderTotalVolumePanel();
    renderStep5UploadRoundtrip();
    renderMasterAssignmentsAndEnd();
  }

  function renderStep5UploadRoundtrip() {
    var stBody = document.getElementById('step5-status-body');
    var negBody = document.getElementById('step5-negotiation-body');
    var valMsg = document.getElementById('step5-validation-msg');
    if (!stBody || !negBody || !state) return;

    var teachers = (state.teachers || []).filter(function (t) { return t && t.isActive !== false; });
    var assigns = state.assignments || [];
    var statusMap = state.teacherSubmissionStatus || {};
    var adminNegMap = state.adminNegotiationSelections || {};
    var subjSum = Core.summarizeTeachersBySubject ? Core.summarizeTeachersBySubject(teachers, state.curriculum || []) : [];
    var subjInfoMap = {};
    subjSum.forEach(function (s) { subjInfoMap[s.subject] = s; });

    stBody.innerHTML = teachers.map(function (t) {
      var st = statusMap[t.id] || { status: 'default_agreed', diffs: ['기본안 동의'] };
      var badgeCls = st.status === 'modified' ? 'badge-primary' : (st.status === 'error' ? 'badge-warn-stripe' : 'badge-done');
      var badgeLabel = st.status === 'modified' ? '수정 제출' : (st.status === 'error' ? '오류' : '기본안 동의');
      var diffHtml = (st.diffs || []).map(function (d) {
        var isChanged = st.status === 'modified' && d !== '기본안 동의';
        return isChanged
          ? ('<span class="badge badge-primary" style="margin:2px;">' + Common.escapeHtml(d) + '</span>')
          : ('<span class="muted">' + Common.escapeHtml(d) + '</span>');
      }).join(' ');
      return '<tr>' +
        '<td><strong>' + Common.escapeHtml(t.name) + '</strong></td>' +
        '<td><span class="badge ' + badgeCls + '">' + badgeLabel + '</span></td>' +
        '<td>' + diffHtml + '</td>' +
      '</tr>';
    }).join('');

    var multiAssigns = assigns.filter(function (a) {
      if (a.category === '창체' || a.subject === '창체(고정)' || a.subject === '스포츠클럽') return false;
      var dept = Shared.normalizeSubjectName ? Shared.normalizeSubjectName(a.department || a.subject) : (a.department || a.subject);
      var info = subjInfoMap[dept];
      return info && info.teacherCount >= 2;
    });

    if (!multiAssigns.length) {
      negBody.innerHTML = '<tr><td colspan="3" class="muted">모두 1인 과목입니다. 기본안대로 진행할 수 있습니다.</td></tr>';
    } else {
      negBody.innerHTML = multiAssigns.map(function (a) {
        var dept = Shared.normalizeSubjectName ? Shared.normalizeSubjectName(a.department || a.subject) : (a.department || a.subject);
        var info = subjInfoMap[dept];
        var candIds = (info && info.teacherIds) || [];
        var curTid = adminNegMap[a.id] || a.teacherId || '';
        var opts = '<option value="">(선택 필요)</option>' + candIds.map(function (tid) {
          return '<option value="' + Common.escapeHtml(tid) + '"' + (curTid === tid ? ' selected' : '') + '>' + Common.escapeHtml(teacherName(tid)) + '</option>';
        }).join('');
        var hasConflict = (state.adminVsFileConflicts || []).some(function (c) { return c.assignId === a.id; });
        var stBadge = hasConflict
          ? '<span class="badge badge-warn-stripe">충돌</span>'
          : (curTid ? '<span class="badge badge-done">완료</span>' : '<span class="badge badge-warn-stripe">협의 필요</span>');
        return '<tr>' +
          '<td><strong>' + Common.escapeHtml(a.classId + ' · ' + a.subject) + '</strong> (' + a.weeklyHours + 'h)</td>' +
          '<td><select class="select" data-neg-assign-id="' + Common.escapeHtml(a.id) + '">' + opts + '</select></td>' +
          '<td>' + stBadge + '</td>' +
        '</tr>';
      }).join('');
      negBody.querySelectorAll('select[data-neg-assign-id]').forEach(function (sel) {
        sel.addEventListener('change', function () {
          var aid = sel.getAttribute('data-neg-assign-id');
          if (!state.adminNegotiationSelections) state.adminNegotiationSelections = {};
          state.adminNegotiationSelections[aid] = sel.value;
          var aObj = (state.assignments || []).find(function (x) { return x.id === aid; });
          if (aObj) aObj.teacherId = sel.value;
          renderStep5UploadRoundtrip();
        });
      });
    }

    if (valMsg) {
      var missingMulti = multiAssigns.filter(function (a) { return !(adminNegMap[a.id] || a.teacherId); });
      if (missingMulti.length > 0) {
        var bySubj = {};
        missingMulti.forEach(function (m) {
          if (!bySubj[m.subject]) bySubj[m.subject] = [];
          bySubj[m.subject].push(m.classId);
        });
        valMsg.textContent = '협의 결과 필요: ' + Object.keys(bySubj).map(function (s) { return s + ' ' + bySubj[s].join(', '); }).join(' / ');
        valMsg.classList.remove('hidden');
      } else {
        valMsg.classList.add('hidden');
      }
    }
  }

  function renderMasterAssignmentsAndEnd() {
    if (!state) return;
    var assignments = state.assignments || [];
    var teachers = state.teachers || [];
    var classes = state.classes || [];
    var lockedSlots = (state.baseTimetable || []).filter(function (s) { return s.locked; });

    // 2. 수업배정 표 (주당 시수, 2연강 블록, 필수 배제 조건)
    var aBody = document.getElementById('master-assignments-body');
    if (aBody) {
      aBody.innerHTML = assignments.map(function (a, idx) {
        var excl = Array.isArray(a.excludedSlots) ? a.excludedSlots.join(', ') : (a.excludedSlots || '');
        var opType = a.operationType || '일반';
        return '<tr data-a-idx="' + idx + '">' +
          '<td>' + Common.escapeHtml(a.classId) + '</td>' +
          '<td><input type="text" class="input" data-a-field="subject" value="' + Common.escapeHtml(a.subject) + '" style="width:90px;padding:3px 6px;" /></td>' +
          '<td><input type="text" class="input" data-a-field="programName" value="' + Common.escapeHtml(a.programName || '') + '" placeholder="예: AI탐구" style="width:100px;padding:3px 6px;" /></td>' +
          '<td><select class="select" data-a-field="operationType" style="padding:3px 4px;">' +
            ['일반', '합반', '분반', '이동수업', '담임'].map(function (opt) {
              return '<option value="' + opt + '"' + (opType === opt ? ' selected' : '') + '>' + opt + '</option>';
            }).join('') +
          '</select></td>' +
          '<td><input type="text" class="input" data-a-field="bundleId" value="' + Common.escapeHtml(a.bundleId || '') + '" placeholder="묶음ID" style="width:65px;padding:3px 6px;" /></td>' +
          '<td>' + (a.teacherId ? Common.escapeHtml(teacherName(a.teacherId)) : '<span class="muted">(미배정)</span>') + '</td>' +
          '<td><input type="number" class="input" data-a-field="weeklyHours" value="' + (a.weeklyHours || 1) + '" min="1" max="12" style="width:60px;padding:3px 6px;" /></td>' +
          '<td class="muted" style="font-size:11px;">' + Common.escapeHtml(a.curriculumRef || '') + '</td>' +
          '<td><input type="checkbox" data-a-field="preferDouble"' + (a.preferDouble ? ' checked' : '') + ' /></td>' +
          '<td><input type="text" class="input" data-a-field="excludedSlots" value="' + Common.escapeHtml(excl) + '" placeholder="예: 월-1, 금-7" style="width:120px;padding:3px 6px;" /></td>' +
          '<td><input type="text" class="input" data-a-field="excludeReason" value="' + Common.escapeHtml(a.excludeReason || '') + '" placeholder="배제 사유" style="width:130px;padding:3px 6px;" /></td>' +
          '<td><button class="btn btn-sm btn-danger" data-del-assign="' + idx + '">삭제</button></td>' +
          '</tr>';
      }).join('');
      aBody.querySelectorAll('[data-del-assign]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          state.assignments.splice(Number(btn.getAttribute('data-del-assign')), 1);
          renderMasterData();
        });
      });
    }

    // 3. 필수 고정 배정 표
    var lBody = document.getElementById('master-locked-body');
    if (lBody) {
      lBody.innerHTML = lockedSlots.map(function (lk) {
        return '<tr>' +
          '<td>' + Common.escapeHtml(lk.dayOfWeek) + '</td>' +
          '<td>' + lk.period + '교시</td>' +
          '<td>' + Common.escapeHtml(lk.classId) + '</td>' +
          '<td><strong>' + Common.escapeHtml(lk.subject) + '</strong></td>' +
          '<td>' + Common.escapeHtml(teacherName(lk.teacherId)) + '</td>' +
          '<td><button class="btn btn-sm btn-danger" data-del-locked="' + Common.escapeHtml(lk.slotId) + '">삭제</button></td>' +
          '</tr>';
      }).join('');
      lBody.querySelectorAll('[data-del-locked]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var sid = btn.getAttribute('data-del-locked');
          state.baseTimetable = (state.baseTimetable || []).filter(function (s) { return s.slotId !== sid; });
          renderMasterData();
        });
      });
    }

    // 4. Google 계정 로그인 승인 및 권한 관리 표
    renderMasterUsers(teachers);
  }

  function renderMasterUsers(teachers) {
    var uBody = document.getElementById('master-users-body');
    if (!uBody || !state) return;
    var users = state.users || [];
    uBody.innerHTML = users.map(function (u, idx) {
      var teacherOpts = '<option value="">(미매핑)</option>' + (teachers || []).map(function (t) {
        return '<option value="' + t.id + '"' + (u.teacherId === t.id ? ' selected' : '') + '>' +
          Common.escapeHtml(t.name + ' (' + t.subject + ')') + '</option>';
      }).join('');
      return '<tr data-u-idx="' + idx + '">' +
        '<td>' + Common.escapeHtml(u.email) + '</td>' +
        '<td><select class="select" data-u-field="teacherId">' + teacherOpts + '</select></td>' +
        '<td><select class="select" data-u-field="role">' +
          '<option value="teacher"' + (u.role !== 'admin' ? ' selected' : '') + '>일반 교사</option>' +
          '<option value="admin"' + (u.role === 'admin' ? ' selected' : '') + '>관리자</option>' +
        '</select></td>' +
        '<td><label><input type="checkbox" data-u-field="isApproved"' + (u.isApproved ? ' checked' : '') + ' /> 승인</label></td>' +
        '<td><button class="btn btn-sm btn-danger" data-del-user="' + idx + '">삭제</button></td>' +
        '</tr>';
    }).join('');

    uBody.querySelectorAll('[data-del-user]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.users.splice(Number(btn.getAttribute('data-del-user')), 1);
        renderMasterUsers(state.teachers || []);
      });
    });
  }

  function collectUsersFromDOM() {
    document.querySelectorAll('#master-users-body tr[data-u-idx]').forEach(function (tr) {
      var idx = Number(tr.getAttribute('data-u-idx'));
      var u = state.users[idx];
      if (!u) return;
      u.teacherId = tr.querySelector('[data-u-field="teacherId"]').value;
      u.role = tr.querySelector('[data-u-field="role"]').value;
      u.isApproved = tr.querySelector('[data-u-field="isApproved"]').checked;
    });
  }

  function handleAddUser() {
    collectUsersFromDOM();
    var email = document.getElementById('add-u-email').value.trim().toLowerCase();
    var teacherId = document.getElementById('add-u-teacher').value;
    var role = document.getElementById('add-u-role').value;
    if (!email || email.indexOf('@') === -1) {
      Common.showToast('올바른 Google 이메일 주소를 입력하세요.', 'warn');
      return;
    }
    if ((state.users || []).some(function (u) { return u.email === email; })) {
      Common.showToast('이미 등록된 이메일입니다.', 'warn');
      return;
    }
    state.users.push({ email: email, teacherId: teacherId, role: role, isApproved: true });
    document.getElementById('add-u-email').value = '';
    renderMasterUsers(state.teachers || []);
  }

  async function handleSaveUsers() {
    if (!state) return;
    collectUsersFromDOM();
    var res = await server.saveUsers(state.users);
    if (!res.ok) {
      Common.showToast(res.error || '사용자 권한 저장 실패', 'error');
      return;
    }
    state = res.data;
    renderMasterUsers(state.teachers || []);
    Common.showToast('Google 계정 권한 및 승인 상태를 저장했습니다.', 'success');
  }

  function collectMasterEditsFromDOM() {
    document.querySelectorAll('#master-teachers-body tr[data-t-idx]').forEach(function (tr) {
      var idx = Number(tr.getAttribute('data-t-idx'));
      var t = state.teachers[idx];
      if (!t) return;
      t.name = tr.querySelector('[data-t-field="name"]').value.trim();
      var subjEl = tr.querySelector('[data-t-field="subjects"]') || tr.querySelector('[data-t-field="subject"]');
      if (subjEl) {
        var sList = subjEl.value.split(/[,\n\r]+/).map(function (s) {
          var clean = s.trim();
          return (clean && Shared.normalizeSubjectName) ? Shared.normalizeSubjectName(clean, state.curriculum) : clean;
        }).filter(Boolean);
        t.subjects = sList;
        t.subject = sList.join(', ');
      }
      var hrEl = tr.querySelector('[data-t-field="homeroomClassId"]');
      if (hrEl) t.homeroomClassId = hrEl.value;
      var spEl = tr.querySelector('[data-t-field="isSportsTeacher"]');
      if (spEl) t.isSportsTeacher = spEl.checked;
      if (Core.computeTeacherActualHoursBreakdown) {
        t.maxHours = Core.computeTeacherActualHoursBreakdown(state, t.id).total;
      }
      var rawU = tr.querySelector('[data-t-field="unavailableSlots"]').value;
      var parsedU = rawU.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
      var prevU = Array.isArray(t.unavailableSlots) ? t.unavailableSlots : [];
      if (parsedU.join(',') !== prevU.join(',')) {
        if (typeof TC !== 'undefined') {
          var nowU = new Date().toISOString();
          var nt = TC.normalizeTeacher(t);
          prevU.forEach(function (k) {
            if (parsedU.indexOf(k) === -1) nt = TC.setConstraint(nt, k, null, 'free', { at: nowU, by: '관리자' });
          });
          parsedU.forEach(function (k) {
            if (prevU.indexOf(k) === -1) nt = TC.setConstraint(nt, k, null, 'noAssign', { at: nowU, by: '관리자' });
          });
          t.unavailableSlots = nt.unavailableSlots;
          t.constraintMeta = nt.constraintMeta;
        } else {
          t.unavailableSlots = parsedU;
        }
      }
      // pinnedSlots, constraintMeta, constraintMemo, constraintMemoAt는 DOM 표에서 덮어쓰지 않음
    });

    document.querySelectorAll('#master-assignments-body tr[data-a-idx]').forEach(function (tr) {
      var idx = Number(tr.getAttribute('data-a-idx'));
      var a = state.assignments[idx];
      if (!a) return;
      a.subject = tr.querySelector('[data-a-field="subject"]').value.trim();
      var progEl = tr.querySelector('[data-a-field="programName"]');
      if (progEl) a.programName = progEl.value.trim();
      var opEl = tr.querySelector('[data-a-field="operationType"]');
      if (opEl) a.operationType = opEl.value;
      var bdEl = tr.querySelector('[data-a-field="bundleId"]');
      if (bdEl) a.bundleId = bdEl.value.trim();
      a.weeklyHours = Number(tr.querySelector('[data-a-field="weeklyHours"]').value) || 1;
      a.preferDouble = tr.querySelector('[data-a-field="preferDouble"]').checked;
      var rawE = tr.querySelector('[data-a-field="excludedSlots"]').value;
      a.excludedSlots = rawE.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
      a.excludeReason = tr.querySelector('[data-a-field="excludeReason"]').value.trim();
    });
  }

  function nextTeacherId() {
    var maxNum = 0;
    (state.teachers || []).forEach(function (t) {
      var m = /^T(\d+)$/.exec(String(t.id || ''));
      if (m && Number(m[1]) > maxNum) maxNum = Number(m[1]);
    });
    return 'T' + String(maxNum + 1).padStart(2, '0');
  }

  function nextAssignId(prefix) {
    var existing = {};
    (state.assignments || []).forEach(function (a) { existing[a.id] = true; });
    var n = (state.assignments || []).length + 1;
    var cand = (prefix || 'A') + '_' + n;
    while (existing[cand]) {
      n += 1;
      cand = (prefix || 'A') + '_' + n;
    }
    return cand;
  }

  function handleAddTeacher() {
    collectMasterEditsFromDOM();
    var name = document.getElementById('add-t-name').value.trim();
    var rawSubj = document.getElementById('add-t-subject').value.trim();
    var subjList = rawSubj.split(/[,\n\r]+/).map(function (s) {
      var clean = s.trim();
      return (clean && Shared.normalizeSubjectName) ? Shared.normalizeSubjectName(clean, state.curriculum) : clean;
    }).filter(Boolean);
    var subject = subjList[0] || '';
    var unavail = document.getElementById('add-t-unavail').value.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    if (!name || !subject) {
      Common.showToast('교사명과 담당과목을 입력하세요.', 'warn');
      return;
    }
    var dupTeacher = (state.teachers || []).find(function (t) { return t.name === name; });
    if (dupTeacher) {
      var sArr = Core.getTeacherSubjects ? Core.getTeacherSubjects(dupTeacher, state.curriculum) : [dupTeacher.subject];
      subjList.forEach(function (s) { if (sArr.indexOf(s) === -1) sArr.push(s); });
      dupTeacher.subjects = sArr;
      dupTeacher.subject = sArr.join(', ');
      Common.showToast(name + ' 교사가 이미 등록되어 있어 담당 과목(' + dupTeacher.subject + ')으로 통합했습니다.', 'info');
    } else {
      var nextId = Shared.generateRandomTeacherId
        ? Shared.generateRandomTeacherId(subject, state.teachers)
        : nextTeacherId();
      var subCode = Shared.resolveSubjectCode ? Shared.resolveSubjectCode(subject) : 'ETC';
      state.teachers.push({ id: nextId, name: name, subject: subjList.join(', '), subjects: subjList, subjectCode: subCode, homeroomClassId: '', maxHours: 0, extraCreativeHours: 0, extraSportsHours: 0, unavailableSlots: unavail, isActive: true });
    }
    document.getElementById('add-t-name').value = '';
    document.getElementById('add-t-subject').value = '';
    document.getElementById('add-t-unavail').value = '';
    renderMasterData();
  }

  function handleAddAssign() {
    collectMasterEditsFromDOM();
    var classId = document.getElementById('add-a-class').value;
    var subject = document.getElementById('add-a-subject').value.trim();
    var teacherId = document.getElementById('add-a-teacher').value;
    var weeklyHours = Number(document.getElementById('add-a-hours').value) || 1;
    var preferDouble = document.getElementById('add-a-double').checked;
    var excludedSlots = document.getElementById('add-a-exclude').value.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    var excludeReason = document.getElementById('add-a-reason').value.trim();
    if (!subject) {
      Common.showToast('과목명을 입력하세요.', 'warn');
      return;
    }
    var clsObj = (state.classes || []).find(function (c) { return c.id === classId; });
    var nextId = nextAssignId('A_' + teacherId + '_' + classId);
    state.assignments.push({
      id: nextId,
      grade: clsObj ? clsObj.grade : 1,
      classId: classId,
      subject: subject,
      teacherId: teacherId,
      weeklyHours: weeklyHours,
      preferDouble: preferDouble,
      excludedSlots: excludedSlots,
      excludeReason: excludeReason
    });
    document.getElementById('add-a-subject').value = '';
    document.getElementById('add-a-exclude').value = '';
    document.getElementById('add-a-reason').value = '';
    renderMasterData();
  }

  function handleAddLocked() {
    collectMasterEditsFromDOM();
    var dayOfWeek = document.getElementById('add-l-day').value;
    var period = Number(document.getElementById('add-l-period').value);
    var classId = document.getElementById('add-l-class').value;
    var subject = document.getElementById('add-l-subject').value.trim();
    var teacherId = document.getElementById('add-l-teacher').value;
    if (!subject) {
      Common.showToast('고정 과목명을 입력하세요.', 'warn');
      return;
    }
    state.baseTimetable.push({
      slotId: 'LOCK_' + Date.now(),
      dayOfWeek: dayOfWeek,
      period: period,
      classId: classId,
      assignId: 'LOCKED_CUSTOM',
      subject: subject,
      teacherId: teacherId,
      locked: true,
      blockSize: 1
    });
    document.getElementById('add-l-subject').value = '';
    renderMasterData();
  }

  async function handleApplySchoolScale() {
    if (!state) return;
    collectMasterEditsFromDOM();
    var g1 = Number(document.getElementById('cfg-grade1-classes').value) || 0;
    var g2 = Number(document.getElementById('cfg-grade2-classes').value) || 0;
    var g3 = Number(document.getElementById('cfg-grade3-classes').value) || 0;
    var newClasses = Core.buildClassesFromGradeCounts({ 1: g1, 2: g2, 3: g3 });
    if (!newClasses.length) {
      Common.showToast('최소 1개 이상의 학급이 필요합니다.', 'warn');
      return;
    }
    var newDayPeriods = {};
    var sumWk = 0;
    ['월', '화', '수', '목', '금'].forEach(function (d) {
      var el = document.getElementById('cfg-day-' + d);
      var v = Number((el && el.value) || 7);
      newDayPeriods[d] = v;
      sumWk += v;
    });
    state.settings.dayPeriods = newDayPeriods;
    state.settings.periodsPerDay = Math.max.apply(null, Object.keys(newDayPeriods).map(function (k) { return newDayPeriods[k]; }));
    state.classes = newClasses;
    // 제거된 학급 및 6교시 요일 초과 고정 슬롯 정리
    var validSet = {};
    newClasses.forEach(function (c) { validSet[c.id] = true; });
    state.assignments = (state.assignments || []).filter(function (a) { return Boolean(validSet[a.classId]); });
    state.baseTimetable = (state.baseTimetable || []).filter(function (s) {
      return Boolean(validSet[s.classId]) && Number(s.period) <= (newDayPeriods[s.dayOfWeek] || 7);
    });

    await server.saveSemesterConfig({ dayPeriods: newDayPeriods, periodsPerDay: state.settings.periodsPerDay });
    renderMasterData();
    renderTimetable();
    populateFormSelects();
    Common.showToast(
      '학급 ' + newClasses.length + '개 · 주간 ' + sumWk + '시수로 적용했습니다.' + (sumWk !== 33 ? ' (주의: 학년별 법정 기준 33시수와 다름)' : ''),
      sumWk === 33 ? 'success' : 'warn'
    );
  }

  function renderTeacherGradeMatrix(teachers, classes, assignments) {
    var head = document.getElementById('master-teacher-grade-head');
    var body = document.getElementById('master-teacher-grade-body');
    var warnBox = document.getElementById('master-overlap-warning');
    if (!head || !body) return;

    // 동일 학급·동일 과목 중복 배정 경고 및 [중복 N건 정리] 버튼 표시
    if (warnBox) {
      var dupRes = Core.findDuplicateAssignments ? Core.findDuplicateAssignments(assignments, state.curriculum) : { duplicateCount: 0, groups: [] };
      var overlaps = Core.detectAssignmentOverlaps ? Core.detectAssignmentOverlaps(assignments, teachers) : [];
      var warnHtmlParts = [];
      if (dupRes.duplicateCount > 0) {
        warnHtmlParts.push(
          '<div><strong>수업배정 중복 ' + dupRes.duplicateCount + '건이 발견되었습니다:</strong> ' +
          Common.escapeHtml(dupRes.groups.slice(0, 5).map(function (g) { return g.detail; }).join(', ')) +
          (dupRes.groups.length > 5 ? ' 외 ' + (dupRes.groups.length - 5) + '건' : '') +
          ' <button type="button" id="btn-cleanup-dup-assigns" class="btn btn-sm btn-danger" style="margin-left:8px;">중복 ' + dupRes.duplicateCount + '건 정리</button></div>'
        );
      }
      if (overlaps.length > 0) {
        warnHtmlParts.push('<div><strong>학급·과목 중복 배정 주의:</strong> ' + overlaps.map(function (o) { return Common.escapeHtml(o.detail); }).join(' / ') + '</div>');
      }
      if (warnHtmlParts.length > 0) {
        warnBox.classList.remove('hidden');
        warnBox.innerHTML = warnHtmlParts.join('');
        var cleanupBtn = document.getElementById('btn-cleanup-dup-assigns');
        if (cleanupBtn) {
          cleanupBtn.addEventListener('click', async function () {
            var yr = (state.settings && state.settings.schoolYear) || '2027';
            if (!Array.isArray(state.assignmentBackups)) state.assignmentBackups = [];
            state.assignmentBackups.push({
              backedUpAt: new Date().toISOString(),
              reason: '수업배정 중복 정리',
              items: Shared.clone(state.assignments || [])
            });
            var dedup = Core.deduplicateAssignments(state.assignments, yr, state.curriculum, true);
            state.assignments = dedup.cleaned;
            var saveRes = await server.saveMasterData({ assignments: state.assignments });
            if (saveRes && saveRes.ok) state = saveRes.data;
            renderAll();
            Common.showToast('중복 ' + dedup.removedCount + '건을 백업 후 정리했습니다. (최신 버전 유지)', 'success');
          });
        }
      } else {
        warnBox.classList.add('hidden');
        warnBox.innerHTML = '';
      }
    }

    // 학급별 편성 시수 검토 요약 (교과 + 고정 칸(창체·스클) = 주 33시수 충족 여부 검토)
    var reviewBox = document.getElementById('master-class-review-box');
    if (reviewBox) {
      var targetWk = (state.settings && Number(state.settings.weeklyTargetHours)) || 33;
      var curSemReview = (state.settings && Number(state.settings.activeSemester)) || 1;
      var gfMapReview = (state.settings && state.settings.gradeFixedSlots) || {};
      var isFixedAssign = function (a) {
        return a.category === '창체' || a.subject === '창체(고정)' || a.subject === '스포츠클럽' || a.locked === true;
      };
      var classSummaryHtml = classes.map(function (cls) {
        var clsAssigns = assignments.filter(function (a) { return a.classId === cls.id; });
        var subjH = clsAssigns.filter(function (a) { return !isFixedAssign(a); })
          .reduce(function (acc, a) { return acc + (Number(a.weeklyHours) || 0); }, 0);
        var fixedFromAssigns = clsAssigns.filter(isFixedAssign)
          .reduce(function (acc, a) { return acc + (Number(a.weeklyHours) || 0); }, 0);
        var gfCfg = gfMapReview[cls.grade + '-' + curSemReview] || gfMapReview[String(cls.grade)] || null;
        var fallbackFixed = gfCfg
          ? ((Number(gfCfg.creativeSlots) || 0) + (Number(gfCfg.sportsSlots) || 0))
          : ((Number(cls.grade) === 1 && curSemReview === 1) ? 2 : 3);
        var lockH = fixedFromAssigns > 0 ? fixedFromAssigns : fallbackFixed;
        var totalH = subjH + lockH;
        var badgeCls = totalH === targetWk ? 'badge-success' : (totalH === 0 || totalH > targetWk ? 'badge-danger' : 'badge-warn');
        return '<span class="badge ' + badgeCls + '" style="margin:2px 4px 2px 0;">' +
          Common.escapeHtml(cls.id) + ': 교과 ' + subjH + 'h + 고정 ' + lockH + 'h = ' + totalH + '/' + targetWk + 'h</span>';
      }).join('');
      reviewBox.innerHTML = '<strong>학급별 수합 검토 요약 (학년별 주 ' + targetWk + '시수 기준):</strong><div style="margin-top:4px;display:flex;flex-wrap:wrap;">' +
        (classSummaryHtml || '<span class="muted">등록된 학급이 없습니다.</span>') + '</div>';
    }

    var grades = [];
    var classesByGrade = {};
    classes.forEach(function (c) {
      var g = Number(c.grade);
      if (grades.indexOf(g) === -1) grades.push(g);
      if (!classesByGrade[g]) classesByGrade[g] = [];
      classesByGrade[g].push(c);
    });
    grades.sort(function (a, b) { return a - b; });

    var schoolDaysTarget = (state.settings && Number(state.settings.schoolDaysTarget)) || 95;

    head.innerHTML = '<th>교사</th><th>담당과목</th>' +
      grades.map(function (g) {
        return '<th>' + g + '학년 (총 ' + (classesByGrade[g] || []).length + '반)<br><span class="muted">담당 반 체크 × 반당시수</span></th>';
      }).join('') +
      '<th>고정 칸(창체·스클)</th><th>주당 합계</th>';

    var curSemTbl = (state.settings && Number(state.settings.activeSemester)) || 1;
    body.innerHTML = teachers.map(function (t) {
      var gp = t.gradePlan || {};
      var gradeCells = grades.map(function (g) {
        var gClasses = classesByGrade[g] || [];
        // 체크 표시는 저장된 gradePlan이 아니라 실제 수업배정(담당 교사)에서 읽는다 (화면과 실제가 어긋나지 않게)
        var curSemMx = (state.settings && Number(state.settings.activeSemester)) || 1;
        var matching = assignments.filter(function (a) {
          return a.teacherId === t.id && Number(a.grade) === g && (!a.semester || Number(a.semester) === curSemMx);
        });
        var selectedIds = matching.map(function (a) { return a.classId; });

        var checkboxes = gClasses.map(function (cls) {
          var checked = selectedIds.indexOf(cls.id) !== -1 ? ' checked' : '';
          var clsH = matching.filter(function (a) { return a.classId === cls.id; })
            .reduce(function (s, a) { return s + (Number(a.weeklyHours) || 0); }, 0);
          return '<label style="display:inline-flex;align-items:center;gap:2px;margin-right:6px;font-size:0.8rem;cursor:pointer;">' +
            '<input type="checkbox" data-tg-cls="' + t.id + '" data-tg-grade="' + g + '" value="' + Common.escapeHtml(cls.id) + '"' + checked + ' />' +
            cls.classNum + '반' + (clsH ? ' <span class="muted">(' + clsH + 'h)</span>' : '') + '</label>';
        }).join('');

        // 시수는 ②단계 편제에서 정해지므로 여기서는 읽기 전용으로만 보여 준다
        return '<td style="text-align:left;min-width:150px;">' +
          '<div style="display:flex;flex-wrap:wrap;gap:2px;">' + (checkboxes || '<span class="muted">-</span>') + '</div>' +
          '</td>';
      }).join('');

      var bd = Core.computeTeacherActualHoursBreakdown ? Core.computeTeacherActualHoursBreakdown(state, t.id, curSemTbl) : null;
      // core.js는 항목별 시수를 bd.items 안에 담아 돌려준다 (예전 코드는 bd.subjectHours를 읽어 undefined/NaN이 표시됨)
      var bdItems = (bd && bd.items) || {};
      var subjSumH = bd ? (Number(bd.actualSubjectTotal) || 0) : 0;
      var fixedCrH = Number(bdItems.creativeHours) || 0;
      var fixedSpH = Number(bdItems.sportsHours) || 0;
      var fixedSumH = fixedCrH + fixedSpH;
      var wkTotal = bd ? bd.total : 0;

      return '<tr>' +
        '<td><strong>' + Common.escapeHtml(t.name) + '</strong></td>' +
        '<td>' + Common.escapeHtml(t.subject) + '</td>' +
        gradeCells +
        '<td>창체 ' + fixedCrH + ' + 스클 ' + fixedSpH + '</td>' +
        '<td>' +
          '<span class="badge badge-primary">교과 ' + subjSumH + 'h + 고정 ' + fixedSumH + 'h = ' + wkTotal + 'h/주</span>' +
        '</td>' +
        '</tr>';
    }).join('');
  }

  // ===== ⑥ 검토·수정: 점검 3칸 카드 (2026-12-10 Claude 추가) =====
  // ① 학급별 주 33시간 ② 수업마다 담당 교사 1명(빠짐·겹침 0) ③ 교사별 시수 — 셋 다 ✓이면 ⑦ 확정 가능.
  // 고치는 곳도 이 카드 안에 둔다(예전에는 ⑦에서 '미배정 14행'으로 막혀도 고칠 곳이 보이지 않았음).
  function step6IsFixed(a) {
    return a.category === '창체' || a.subject === '창체(고정)' || a.subject === '스포츠클럽' || a.locked === true;
  }

  // ⑥ 고치기 도우미: 빨간 학급을 누르면 열리는 패널의 대상 학급 (2026-12-10 Claude)
  var step6FixClass = '';

  // ⑥에서 바꾼 내용을 바로 저장하고 화면 전체를 다시 계산한다
  async function step6Persist(msg) {
    var r = await server.saveMasterData({ teachers: state.teachers, assignments: state.assignments });
    if (!r || !r.ok) { Common.showToast((r && r.error) || '저장에 실패했습니다.', 'error'); return false; }
    state = r.data;
    renderAll();
    if (msg) Common.showToast(msg, 'success');
    return true;
  }

  // 학급 하나의 '왜 33이 아닌지' 진단 + 바로 고치는 패널 HTML
  function step6FixPanelHtml(cls, rows, targetWk, curSem, vol) {
    var esc = Common.escapeHtml;
    var g = Number(cls.grade);
    var isFixedRow = step6IsFixed;
    var seen = {};
    var own = rows.filter(function (a) {
      if (a.classId !== cls.id) return false;
      if (seen[a.subject]) return false;
      seen[a.subject] = true;
      return true;
    });
    var subjRows = own.filter(function (a) { return !isFixedRow(a); });
    var fixedRows = own.filter(isFixedRow);
    var subjSum = subjRows.reduce(function (acc, a) { return acc + (Number(a.weeklyHours) || 0); }, 0);
    var fixedSum = fixedRows.reduce(function (acc, a) { return acc + (Number(a.weeklyHours) || 0); }, 0);
    var total = subjSum + fixedSum;
    var gf = ((state.settings && state.settings.gradeFixedSlots) || {})[g + '-' + curSem] || { creativeSlots: 2, sportsSlots: (g === 1 && curSem === 1 ? 0 : 1) };
    var cr = Number(gf.creativeSlots) || 0;
    var sp = Number(gf.sportsSlots) || 0;
    var T = targetWk - cr - sp;
    var reasons = [];
    if (fixedSum !== cr + sp) reasons.push('고정 칸(창체·스클)이 ' + fixedSum + '시간인데 2단계 설정은 창체 ' + cr + ' + 스클 ' + sp + ' = ' + (cr + sp) + '칸입니다. → 아래 [2단계 설정대로 다시 만들기]');
    if (subjSum !== T) reasons.push('교과 합이 ' + subjSum + '시간인데 교과 칸은 ' + T + '칸입니다 (' + (subjSum > T ? subjSum - T + '시간 많음' : T - subjSum + '시간 모자람') + '). → 아래 표에서 주당 시간을 고치거나, 2단계에서 배분안을 다시 고르세요.');
    (vol.causeMessages || []).forEach(function (m) {
      if (m.indexOf(cls.id + '반') === 0 || m.indexOf(cls.id + ' ') === 0) reasons.push(m);
    });
    if (!reasons.length) reasons.push('주당 합계는 맞습니다. 학기 시수 문구를 확인하세요.');
    var crOpts = [0, 1, 2, 3].map(function (n) { return '<option value="' + n + '"' + (cr === n ? ' selected' : '') + '>' + n + '칸</option>'; }).join('');
    var spOpts = [0, 1, 2].map(function (n) { return '<option value="' + n + '"' + (sp === n ? ' selected' : '') + '>' + n + '칸</option>'; }).join('');
    return '<div class="s6-fix" id="s6-fix-panel" data-fix-class="' + esc(cls.id) + '" style="margin-top:10px;padding:12px;border:2px solid #4C8DF6;border-radius:10px;background:#F7FAFF;">' +
      '<div class="controls-row" style="justify-content:space-between;"><strong>' + esc(cls.id) + ' 고치기 도우미 · 지금 ' + total + '/' + targetWk + '시간</strong>' +
        '<button type="button" class="btn btn-sm btn-secondary" id="s6-fix-close">닫기</button></div>' +
      '<div style="margin-top:6px;font-size:0.88rem;"><strong>왜 틀렸나요?</strong><ul style="margin:4px 0 0 18px;">' +
        reasons.map(function (r) { return '<li>' + esc(r) + '</li>'; }).join('') + '</ul></div>' +
      '<div style="margin-top:8px;font-size:0.88rem;"><strong>방법 1. 주당 시간 바로 고치기</strong> <span class="muted">(교과 ' + T + '칸 + 고정 ' + (cr + sp) + '칸 = ' + targetWk + ')</span></div>' +
      '<div class="table-wrap"><table class="s6-table"><thead><tr><th>과목</th><th>주당</th><th>학기 목표</th><th>17주 시수 · 차이</th></tr></thead><tbody>' +
        subjRows.map(function (a) {
          var tgt = Number(a.targetSemesterHours) || 0;
          var w = Number(a.weeklyHours) || 0;
          var d = 17 * w - tgt;
          return '<tr><td>' + esc(a.subject) + '</td>' +
            '<td><input type="number" min="0" max="10" class="input" style="width:60px;padding:2px 6px;" data-s6-wk="' + esc(a.subject) + '" data-s6-tgt="' + tgt + '" value="' + w + '" /></td>' +
            '<td>' + (tgt || '-') + 'h</td><td data-s6-wk-out="' + esc(a.subject) + '">' + (17 * w) + 'h · ' + (tgt ? (d === 0 ? '딱 맞음' : (d > 0 ? '+' + d : d) + 'h') : '') + '</td></tr>';
        }).join('') +
        fixedRows.map(function (a) {
          return '<tr class="muted"><td>' + esc(a.subject) + ' (고정)</td><td>' + (Number(a.weeklyHours) || 0) + '</td><td colspan="2">2단계 창체·스클 칸으로 정해짐</td></tr>';
        }).join('') +
      '</tbody></table></div>' +
      '<div class="controls-row" style="gap:10px;margin-top:6px;flex-wrap:wrap;">' +
        '<span id="s6-fix-sum" class="badge"></span>' +
        '<label style="font-size:0.85rem;"><input type="checkbox" id="s6-fix-all-grade" checked /> ' + g + '학년 다른 반에도 똑같이</label>' +
        '<button type="button" class="btn btn-sm btn-primary" id="s6-fix-save">변경 저장</button>' +
      '</div>' +
      '<div style="margin-top:10px;font-size:0.88rem;"><strong>방법 2. 2단계 창체·스클 칸 바꾸고 편제대로 다시 만들기</strong> <span class="muted">(담당 교사는 그대로, 이전 목록은 백업)</span></div>' +
      '<div class="controls-row" style="gap:10px;margin-top:4px;flex-wrap:wrap;">' +
        '<label style="font-size:0.85rem;">' + g + '학년 ' + curSem + '학기 창체 <select class="select" id="s6-fix-cr" style="padding:2px 6px;">' + crOpts + '</select></label>' +
        '<label style="font-size:0.85rem;">스클 <select class="select" id="s6-fix-sp" style="padding:2px 6px;">' + spOpts + '</select></label>' +
        '<button type="button" class="btn btn-sm btn-secondary" id="s6-fix-rebuild">2단계 설정대로 다시 만들기</button>' +
      '</div>' +
    '</div>';
  }

  function renderStep6Review() {
    var box = document.getElementById('step6-review-card');
    if (!box || !state) return;
    var curSem = (state.settings && Number(state.settings.activeSemester)) || 1;
    var targetWk = (state.settings && Number(state.settings.weeklyTargetHours)) || 33;
    var norm = function (x) {
      var v = String(x || '').trim();
      return (v && Shared.normalizeSubjectName) ? Shared.normalizeSubjectName(v, state.curriculum) : v;
    };
    var classes = (state.classes || []).filter(function (c) { return c.isActive !== false; });
    var teachers = (state.teachers || []).filter(function (t) { return t && t.isActive !== false; });
    var rows = (state.assignments || []).filter(function (a) { return !a.semester || Number(a.semester) === curSem; });

    // 같은 반·같은 과목 묶음 (점검 기준은 core.validateSchoolTotalVolume 과 같음)
    var groups = {};
    var groupOrder = [];
    rows.forEach(function (a) {
      var k = a.classId + '__' + a.subject;
      if (!groups[k]) { groups[k] = []; groupOrder.push(k); }
      groups[k].push(a);
    });

    // ① 학급별 주당 시수
    var clsWk = {};
    classes.forEach(function (c) { clsWk[c.id] = 0; });
    groupOrder.forEach(function (k) {
      var rep = groups[k][0];
      if (clsWk[rep.classId] !== undefined) clsWk[rep.classId] += Number(rep.weeklyHours) || 0;
    });
    var badCls = classes.filter(function (c) { return clsWk[c.id] !== targetWk; });
    // ⑦ 확정과 같은 검사기를 함께 써서 '여기선 통과, ⑦에선 막힘'이 없게 한다
    var vol = Core.validateSchoolTotalVolume ? Core.validateSchoolTotalVolume(state) : { ok: true, causeMessages: [], explainedDifferences: [] };
    var semMsgs = (vol.causeMessages || []).filter(function (m) { return m.indexOf('학기 시수') !== -1; });
    var semExplained = (vol.explainedDifferences || []).filter(function (e) { return e.type === '학기 시수'; });
    var c1ok = classes.length > 0 && badCls.length === 0 && semMsgs.length === 0;
    var semBadCls = {};
    semMsgs.forEach(function (m) { var mm = /^(\d+-\d+)반/.exec(m); if (mm) semBadCls[mm[1]] = true; });
    // 빨간 학급(또는 학기 시수 문구)을 누르면 아래에 고치기 도우미가 열린다
    // 학급별 고정 칸(창체·스클) 실제 값과 학년별 2단계 방법을 함께 보여 줘서 '학년마다 다르게 정한 것'이 반영됐는지 바로 보이게 한다
    var fixedByCls = {};
    groupOrder.forEach(function (k) {
      var rep = groups[k][0];
      if (!step6IsFixed(rep)) return;
      var f = fixedByCls[rep.classId] = fixedByCls[rep.classId] || { cr: 0, sp: 0 };
      if (rep.subject === '스포츠클럽') f.sp += Number(rep.weeklyHours) || 0; else f.cr += Number(rep.weeklyHours) || 0;
    });
    var fixTxt = function (cid) { var f = fixedByCls[cid] || { cr: 0, sp: 0 }; return ' (창체 ' + f.cr + '·스클 ' + f.sp + ')'; };
    var gfAll6 = (state.settings && state.settings.gradeFixedSlots) || {};
    var gradeList6 = classes.map(function (c) { return Number(c.grade); }).filter(function (v, i, a) { return a.indexOf(v) === i; }).sort();
    var methodHtml = '<div style="margin-top:8px;font-size:0.86rem;"><strong>학년별 2단계 방법</strong> ' +
      gradeList6.map(function (gg) {
        var cfg = gfAll6[gg + '-' + curSem];
        var cr = cfg && cfg.creativeSlots !== undefined ? Number(cfg.creativeSlots) : 2;
        var sp = cfg && cfg.sportsSlots !== undefined ? Number(cfg.sportsSlots) : (gg === 1 && curSem === 1 ? 0 : 1);
        var hasAuto = (state.curriculum || []).some(function (r) { return Number(r.grade) === gg && Number(r.semester) === curSem && r.category === '학교자율'; });
        var dist = state.settings && state.settings['fixed33_dist_' + gg + '_' + curSem];
        var plus = Array.isArray(dist) ? dist.filter(function (d) { return Number(d.weeklyHours) > Number(d.q); }).map(function (d) { return d.subject; }) : [];
        return '<span class="s6-chip" style="margin:2px 4px 2px 0;">' + gg + '학년: 창체 ' + (cr === 0 ? '고정 안 함' : cr + '칸') + ' · 스클 ' + sp + '칸' +
          (hasAuto ? ' · 학교자율 ' + (Core.isAutonomyOutside(state.settings, gg, curSem) ? '시간표 밖' : '매주') : '') +
          (plus.length ? ' · +1: ' + Common.escapeHtml(plus.join('·')) : '') + '</span>';
      }).join('') +
      ' <button type="button" class="btn btn-sm btn-secondary" id="btn-s6-goto-step2">2단계에서 방법 바꾸기</button></div>';
    var c1Html = '<div class="s6-chips">' + classes.map(function (c) {
      var ok = clsWk[c.id] === targetWk && !semBadCls[c.id];
      return ok
        ? '<span class="s6-chip">' + Common.escapeHtml(c.id) + ' ' + clsWk[c.id] + '/' + targetWk + fixTxt(c.id) + '</span>'
        : '<button type="button" class="s6-chip bad" style="cursor:pointer;border:none;" data-s6-fix-class="' + Common.escapeHtml(c.id) + '" title="눌러서 고치기">' +
          Common.escapeHtml(c.id) + ' ' + clsWk[c.id] + '/' + targetWk + fixTxt(c.id) + ' ▸ 고치기</button>';
    }).join('') + '</div>' + methodHtml +
      semMsgs.map(function (m) {
        var mm = /^(\d+-\d+)반/.exec(m);
        return '<p class="s6-hint" style="color:var(--danger);margin-top:6px;">✗ ' + Common.escapeHtml(m) +
          (mm ? ' <button type="button" class="btn btn-sm btn-secondary" data-s6-fix-class="' + Common.escapeHtml(mm[1]) + '">고치기</button>' : '') + '</p>';
      }).join('') +
      (!c1ok ? '<p class="s6-hint" style="margin-top:6px;">빨간 학급을 누르면 <strong>왜 틀렸는지와 고치는 방법</strong>이 바로 아래에 열립니다.</p>' : '') +
      (step6FixClass && classes.some(function (c) { return c.id === step6FixClass; })
        ? step6FixPanelHtml(classes.find(function (c) { return c.id === step6FixClass; }), rows, targetWk, curSem, vol) : '') +
      semExplained.map(function (e) { return '<p class="s6-hint" style="margin-top:6px;">학기 시수 참고(허용): ' + Common.escapeHtml(e.detail) + '</p>'; }).join('') +
      (c1ok ? '' : '<p class="s6-hint" style="margin-top:8px;">수업 목록이 편제와 다릅니다. 담당 교사는 그대로 두고 편제대로 목록을 다시 만들 수 있습니다. ' +
        '<button type="button" id="btn-s6-rebuild" class="btn btn-sm btn-secondary">편제대로 수업 목록 다시 만들기</button></p>');

    // ② 빠짐(담당 없음)·겹침(2명 이상)
    var subjSum = Core.summarizeTeachersBySubject ? Core.summarizeTeachersBySubject(teachers, state.curriculum || []) : [];
    var candMap = {};
    subjSum.forEach(function (x) { candMap[x.subject] = x.teacherIds || []; });
    // 담당 교사 선택 상자 (②의 빠짐, ③의 시수 초과 교사 옮기기에서 함께 씀)
    var teacherSelect = function (a, placeholder, skipTid) {
      var cands = (candMap[norm(a.department || a.subject)] || []).filter(function (tid) { return tid !== skipTid; });
      var others = teachers.filter(function (t) { return cands.indexOf(t.id) === -1 && t.id !== skipTid; });
      return '<select class="select" data-s6-assign="' + Common.escapeHtml(a.id) + '"><option value="">' + Common.escapeHtml(placeholder) + '</option>' +
        (cands.length ? '<optgroup label="이 과목 교사">' + cands.map(function (tid) {
          return '<option value="' + Common.escapeHtml(tid) + '">' + Common.escapeHtml(teacherName(tid)) + '</option>';
        }).join('') + '</optgroup>' : '') +
        '<optgroup label="다른 교사">' + others.map(function (t) {
          return '<option value="' + Common.escapeHtml(t.id) + '">' + Common.escapeHtml(t.name) + '</option>';
        }).join('') + '</optgroup></select>';
    };
    var problems = [];
    groupOrder.forEach(function (k) {
      var grp = groups[k];
      var assigned = grp.filter(function (a) { return a.teacherId; });
      var empty = grp.filter(function (a) { return !a.teacherId; });
      var special = assigned.length > 1 && assigned.every(function (a) {
        return ['분반', '코티칭', '합반', '이동수업'].indexOf(a.operationType || '일반') !== -1;
      });
      if (assigned.length > 1 && !special) problems.push({ kind: 'dup', grp: grp, assigned: assigned });
      else if (empty.length && assigned.length) problems.push({ kind: 'leftover', grp: grp, empty: empty, assigned: assigned });
      else if (empty.length) empty.forEach(function (a) { problems.push({ kind: 'missing', a: a }); });
    });
    var c2ok = problems.length === 0;
    var nMissing = problems.filter(function (x) { return x.kind === 'missing'; }).length;
    var nDup = problems.length - nMissing;
    var c2Html = c2ok ? '' :
      '<p class="s6-hint">빨간 줄만 고치면 됩니다. 고르는 즉시 저장되고 점검 결과가 다시 계산됩니다.</p>' +
      '<div class="table-wrap"><table class="s6-table"><thead><tr><th>학급 · 과목</th><th>문제</th><th>고치기</th></tr></thead><tbody>' +
      problems.map(function (pb) {
        if (pb.kind === 'missing') {
          var a = pb.a;
          return '<tr><td><strong>' + Common.escapeHtml(a.classId + ' ' + a.subject) + '</strong> <span class="muted">' + (Number(a.weeklyHours) || 0) + 'h</span></td>' +
            '<td><span class="s6-chip bad">담당 없음</span><div class="muted" style="font-size:0.78rem;margin-top:2px;">' +
              Common.escapeHtml((function () {
                var cs = candMap[norm(a.department || a.subject)] || [];
                if (!cs.length) return '왜? 3단계 교사 명단에 이 과목(' + norm(a.department || a.subject) + ') 교사가 없습니다. 다른 교사를 고르거나 3단계에서 담당과목을 추가하세요.';
                return '왜? 이 과목 교사가 ' + cs.length + '명(' + cs.map(teacherName).join('·') + ')이라 자동으로 정하지 않았습니다. 한 명을 고르세요.';
              })()) + '</div></td>' +
            '<td>' + teacherSelect(a, '담당 교사 선택', '') + '</td></tr>';
        }
        var rep = pb.grp[0];
        var label = '<td><strong>' + Common.escapeHtml(rep.classId + ' ' + rep.subject) + '</strong> <span class="muted">' + (Number(rep.weeklyHours) || 0) + 'h</span></td>';
        if (pb.kind === 'leftover') {
          return '<tr>' + label + '<td><span class="s6-chip bad">빈 줄이 남음</span> <span class="muted">이미 ' + Common.escapeHtml(pb.assigned.map(function (x) { return teacherName(x.teacherId); }).join('·')) + ' 담당</span></td>' +
            '<td><button type="button" class="btn btn-sm btn-secondary" data-s6-drop-empty="' + Common.escapeHtml(rep.classId + '__' + rep.subject) + '">빈 줄 지우기</button></td></tr>';
        }
        return '<tr>' + label + '<td><span class="s6-chip bad">겹침</span> <span class="muted">' + Common.escapeHtml(pb.assigned.map(function (x) { return teacherName(x.teacherId); }).join('·')) + ' 모두 지정</span></td>' +
          '<td>' + pb.assigned.map(function (x) {
            return '<button type="button" class="btn btn-sm btn-secondary" style="margin:2px;" data-s6-keep="' + Common.escapeHtml(x.id) + '">' + Common.escapeHtml(teacherName(x.teacherId)) + '만 남기기</button>';
          }).join('') + '<div class="muted" style="font-size:0.78rem;">분반·코티칭이면 세부 편집에서 운영형태를 바꾸세요.</div></td></tr>';
      }).join('') + '</tbody></table></div>';

    // ③ 교사별 실제 시수 (평균과 비교)
    var c3Rows = teachers.map(function (t) {
      var bd = Core.computeTeacherActualHoursBreakdown ? Core.computeTeacherActualHoursBreakdown(state, t.id, curSem) : null;
      var clsList = rows.filter(function (a) { return a.teacherId === t.id && !step6IsFixed(a); })
        .map(function (a) { return a.classId; })
        .filter(function (v, i, arr) { return arr.indexOf(v) === i; });
      return {
        t: t, total: bd ? bd.total : 0, text: bd ? bd.breakdownText : '', diff: bd ? bd.diffLabel : '', cls: clsList
      };
    });
    var zeroT = c3Rows.filter(function (r) { return r.total === 0; });
    var capIssues = vol.capacityIssues || [];
    var c3ok = zeroT.length === 0 && capIssues.length === 0;
    var c3Html = capIssues.map(function (ci) {
      var own = rows.filter(function (a) { return a.teacherId === ci.teacherId; });
      return '<p class="s6-hint" style="color:var(--danger);">✗ ' + Common.escapeHtml(ci.detail) + '. 아래에서 몇 개를 다른 교사에게 옮기세요.</p>' +
        '<div class="table-wrap"><table class="s6-table"><thead><tr><th>' + Common.escapeHtml(ci.name) + ' 선생님 수업</th><th>다른 교사에게 옮기기</th></tr></thead><tbody>' +
        own.map(function (a) {
          return '<tr><td>' + Common.escapeHtml(a.classId + ' ' + a.subject) + ' <span class="muted">' + (Number(a.weeklyHours) || 0) + 'h</span></td>' +
            '<td>' + teacherSelect(a, '그대로 두기', ci.teacherId) + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    }).join('') + (zeroT.length === 0 ? '' : '<p class="s6-hint">수업이 하나도 없는 교사가 있습니다: ' + Common.escapeHtml(zeroT.map(function (r) { return r.t.name; }).join(', ')) + ' (맞다면 그대로 진행해도 됩니다)</p>') +
      '<div class="table-wrap"><table class="s6-table"><thead><tr><th>교사</th><th>담당 반</th><th>주당 시수 (항목)</th><th>평균 대비</th></tr></thead><tbody>' +
      c3Rows.map(function (r) {
        return '<tr><td><strong>' + Common.escapeHtml(r.t.name) + '</strong></td>' +
          '<td>' + Common.escapeHtml(r.cls.join(', ') || '-') + '</td>' +
          '<td><strong>' + r.total + 'h</strong> <span class="muted">' + Common.escapeHtml(r.text) + '</span></td>' +
          '<td>' + Common.escapeHtml(r.diff || '-') + '</td></tr>';
      }).join('') + '</tbody></table></div>';

    var allOk = c1ok && c2ok && Boolean(vol.ok);
    var section = function (ok, n, title, body, warnOnly) {
      var cls = ok ? 'ok' : (warnOnly ? 'ok' : 'bad');
      return '<div class="s6-check ' + cls + '"><div class="s6-check-title"><span class="s6-mark">' + (ok ? '✓' : (warnOnly ? '!' : '✗')) + '</span>' + n + ' ' + title + '</div>' + body + '</div>';
    };
    box.innerHTML =
      '<div class="s6-head"><h3>이 단계에서는 아래 3가지만 확인하세요</h3>' +
        '<span class="s6-total ' + (allOk ? 'ok' : 'bad') + '">' + (allOk ? '모두 통과 · 다음 단계로 가세요' : '고칠 것 ' + Math.max(1, badCls.length + semMsgs.length + problems.length + capIssues.length) + '건') + '</span></div>' +
      section(c1ok, '①', '학급마다 주 ' + targetWk + '시간이 맞나요?', c1Html) +
      section(c2ok, '②', '수업마다 담당 교사가 1명씩 있나요?' + (c2ok ? '' : ' (빠짐 ' + nMissing + ' · 겹침 ' + nDup + ')'), c2Html || '<span class="muted">빠짐·겹침 없음</span>') +
      section(c3ok, '③', '교사별 시수가 적당한가요?', c3Html, capIssues.length === 0) +
      '<div class="s6-foot"><span>①·②가 ✓이고 ③에 빨간 줄(일주일 칸보다 많은 교사)이 없어야 다음 단계로 갈 수 있습니다.</span>' +
        '<button type="button" id="btn-s6-save" class="btn btn-sm btn-secondary">지금 저장</button></div>';

    box.querySelectorAll('select[data-s6-assign]').forEach(function (sel) {
      sel.addEventListener('change', function () {
        var aid = sel.getAttribute('data-s6-assign');
        var aObj = (state.assignments || []).find(function (x) { return x.id === aid; });
        if (!aObj || !sel.value) return;
        aObj.teacherId = sel.value;
        if (!state.adminNegotiationSelections) state.adminNegotiationSelections = {};
        state.adminNegotiationSelections[aid] = sel.value;
        step6Persist(aObj.classId + ' ' + aObj.subject + ' → ' + teacherName(sel.value) + ' 저장했습니다.');
      });
    });
    box.querySelectorAll('[data-s6-drop-empty]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var key = btn.getAttribute('data-s6-drop-empty');
        state.assignments = (state.assignments || []).filter(function (a) {
          var inSem = !a.semester || Number(a.semester) === curSem;
          return !(inSem && !a.teacherId && (a.classId + '__' + a.subject) === key);
        });
        step6Persist('빈 줄을 지우고 저장했습니다.');
      });
    });
    box.querySelectorAll('[data-s6-keep]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var keepId = btn.getAttribute('data-s6-keep');
        var keep = (state.assignments || []).find(function (a) { return a.id === keepId; });
        if (!keep) return;
        state.assignments = (state.assignments || []).filter(function (a) {
          if (a.id === keepId) return true;
          var inSem = !a.semester || Number(a.semester) === curSem;
          return !(inSem && a.classId === keep.classId && a.subject === keep.subject);
        });
        step6Persist(keep.classId + ' ' + keep.subject + '는 ' + teacherName(keep.teacherId) + '만 남기고 저장했습니다.');
      });
    });
    var rebuildBtn = document.getElementById('btn-s6-rebuild');
    if (rebuildBtn) {
      rebuildBtn.addEventListener('click', async function () {
        await regenerateAssignmentsFromCurriculum('⑥ 편제대로 다시 만들기', true);
        renderAll();
        Common.showToast('편제대로 수업 목록을 다시 만들었습니다. (이전 목록은 백업, 담당 교사는 유지)', 'success');
      });
    }
    box.querySelectorAll('[data-s6-fix-class]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.getAttribute('data-s6-fix-class');
        step6FixClass = step6FixClass === id ? '' : id;
        renderStep6Review();
        var pn = document.getElementById('s6-fix-panel');
        if (pn && typeof pn.scrollIntoView === 'function') pn.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });
    var fixPanel = document.getElementById('s6-fix-panel');
    if (fixPanel) {
      var fixCls = classes.find(function (c) { return c.id === fixPanel.getAttribute('data-fix-class'); });
      var gfAll = (state.settings && state.settings.gradeFixedSlots) || {};
      var gfNow = gfAll[fixCls.grade + '-' + curSem] || { creativeSlots: 2, sportsSlots: (Number(fixCls.grade) === 1 && curSem === 1 ? 0 : 1) };
      var fixedNow = (Number(gfNow.creativeSlots) || 0) + (Number(gfNow.sportsSlots) || 0);
      var refreshFix = function () {
        var sum = 0;
        fixPanel.querySelectorAll('input[data-s6-wk]').forEach(function (inp) {
          var w = Math.max(0, Math.round(Number(inp.value) || 0));
          var tgt = Number(inp.getAttribute('data-s6-tgt')) || 0;
          sum += w;
          var d = 17 * w - tgt;
          var out = fixPanel.querySelector('[data-s6-wk-out="' + (window.CSS && CSS.escape ? CSS.escape(inp.getAttribute('data-s6-wk')) : inp.getAttribute('data-s6-wk')) + '"]');
          if (out) out.textContent = (17 * w) + 'h · ' + (tgt ? (d === 0 ? '딱 맞음' : (d > 0 ? '+' + d : d) + 'h') : '');
        });
        var T = targetWk - fixedNow;
        var sb = document.getElementById('s6-fix-sum');
        if (sb) {
          sb.className = 'badge ' + (sum === T ? 'badge-success' : 'badge-danger');
          sb.textContent = '교과 ' + sum + ' / ' + T + '칸' + (sum === T ? ' · 저장하면 ' + targetWk + '/' + targetWk : (sum > T ? ' · ' + (sum - T) + '시간 줄이세요' : ' · ' + (T - sum) + '시간 더 넣으세요'));
        }
        return { sum: sum, T: T };
      };
      fixPanel.querySelectorAll('input[data-s6-wk]').forEach(function (inp) { inp.addEventListener('input', refreshFix); });
      refreshFix();
      document.getElementById('s6-fix-close').addEventListener('click', function () { step6FixClass = ''; renderStep6Review(); });
      document.getElementById('s6-fix-save').addEventListener('click', async function () {
        var chk = refreshFix();
        if (chk.sum !== chk.T && !window.confirm('교과 합(' + chk.sum + ')이 교과 칸(' + chk.T + ')과 다릅니다. 그래도 저장할까요?')) return;
        var wkMap = {};
        fixPanel.querySelectorAll('input[data-s6-wk]').forEach(function (inp) { wkMap[inp.getAttribute('data-s6-wk')] = Math.max(0, Math.round(Number(inp.value) || 0)); });
        var allGrade = document.getElementById('s6-fix-all-grade').checked;
        var g = Number(fixCls.grade);
        (state.assignments || []).forEach(function (a) {
          var inSem = !a.semester || Number(a.semester) === curSem;
          var target = allGrade ? Number(a.grade || String(a.classId).split('-')[0]) === g : a.classId === fixCls.id;
          if (inSem && target && wkMap[a.subject] !== undefined && !step6IsFixed(a)) a.weeklyHours = wkMap[a.subject];
        });
        // 다시 만들기를 해도 이 값이 유지되도록 2단계 배분안(직접 만든 조합)으로도 저장
        if (allGrade && chk.sum === chk.T) {
          var dist = Object.keys(wkMap).map(function (subj) {
            var inp = fixPanel.querySelector('input[data-s6-wk="' + (window.CSS && CSS.escape ? CSS.escape(subj) : subj) + '"]');
            var h = Number(inp && inp.getAttribute('data-s6-tgt')) || 0;
            return { subject: subj, semesterHours: h, q: Math.floor(h / 17), r: h % 17, weeklyHours: wkMap[subj], diffHours: 17 * wkMap[subj] - h };
          });
          var pt = {};
          pt['fixed33_' + g + '_' + curSem] = 'CUSTOM';
          pt['fixed33_dist_' + g + '_' + curSem] = dist;
          state.settings['fixed33_' + g + '_' + curSem] = 'CUSTOM';
          state.settings['fixed33_dist_' + g + '_' + curSem] = dist;
          await saveStep2Settings(pt);
        }
        var ok = await step6Persist((allGrade ? g + '학년 모든 반' : fixCls.id) + '의 주당 시간을 저장했습니다.');
        if (ok) { step6FixClass = ''; renderStep6Review(); }
      });
      document.getElementById('s6-fix-rebuild').addEventListener('click', async function () {
        var g = Number(fixCls.grade);
        var key = g + '-' + curSem;
        if (!state.settings.gradeFixedSlots) state.settings.gradeFixedSlots = {};
        state.settings.gradeFixedSlots[key] = Object.assign({ slotText: '수 6·7' }, state.settings.gradeFixedSlots[key] || {}, {
          creativeSlots: Number(document.getElementById('s6-fix-cr').value) || 0,
          sportsSlots: Number(document.getElementById('s6-fix-sp').value) || 0
        });
        var pt = { gradeFixedSlots: state.settings.gradeFixedSlots };
        // 칸 수가 바뀌었으면 예전 배분안은 합이 맞지 않으므로 다시 계산되게 둔다(core가 합을 확인)
        await saveStep2Settings(pt);
        await regenerateAssignmentsFromCurriculum('⑥ 고치기 도우미: ' + key + ' 설정대로 다시 만들기', true);
        step6FixClass = '';
        renderAll();
        Common.showToast(g + '학년을 2단계 설정(창체 ' + state.settings.gradeFixedSlots[key].creativeSlots + '·스클 ' + state.settings.gradeFixedSlots[key].sportsSlots + ')대로 다시 만들었습니다. (담당 교사 유지)', 'success');
      });
    }
    var goto2 = document.getElementById('btn-s6-goto-step2');
    if (goto2) {
      goto2.addEventListener('click', function () {
        var t2 = document.querySelector('[data-wizard-tab="2"]');
        if (t2) t2.click();
        Common.showToast('2단계입니다. 확정된 단계면 [수정하기]를 누른 뒤, 학기 계획 카드에서 학년을 고르고 [고정 배분 후보 보기] → 방법 카드에서 바꾸세요.', 'info');
      });
    }
    var saveBtn = document.getElementById('btn-s6-save');
    if (saveBtn) {
      saveBtn.addEventListener('click', async function () {
        var r = await server.saveMasterData({ teachers: state.teachers, assignments: state.assignments });
        if (!r || !r.ok) { Common.showToast((r && r.error) || '저장에 실패했습니다.', 'error'); return; }
        state = r.data;
        renderAll();
        Common.showToast('⑥단계 수정 내용을 저장했습니다.', 'success');
      });
    }
  }

  // ② 반영과 ⑥ [편제대로 다시 만들기]가 함께 쓰는 수업배정 재생성: 백업 → 편제 기준 재생성(담당 교사 유지) → 저장
  async function regenerateAssignmentsFromCurriculum(reason, keepBaseTimetable) {
    var curSem2 = (state.settings && Number(state.settings.activeSemester)) || 1;
    var yr2 = (state.settings && state.settings.schoolYear) || '2027';
    var prevAssigns2 = Shared.clone(state.assignments || []);
    if (!Array.isArray(state.assignmentBackups)) state.assignmentBackups = [];
    if (prevAssigns2.length > 0) {
      state.assignmentBackups.push({ backedUpAt: new Date().toISOString(), reason: reason, items: prevAssigns2 });
    }
    var regenerated2 = Core.buildAssignmentsFromCurriculumForSchool(
      state.curriculum, curSem2, state.classes, state.teachers,
      {
        schoolYear: yr2,
        settings: state.settings,
        gradeFixedSlots: (state.settings && state.settings.gradeFixedSlots) || {},
        existingAssignments: prevAssigns2
      }
    );
    var otherSem2 = prevAssigns2.filter(function (a) { return a.semester && Number(a.semester) !== curSem2; });
    var payload2 = { classes: state.classes, assignments: otherSem2.concat(regenerated2) };
    if (!keepBaseTimetable) payload2.baseTimetable = []; // ② 재반영은 기존처럼 기초 시간표도 비움
    var mSave2 = await server.saveMasterData(payload2);
    if (mSave2 && mSave2.ok) state = mSave2.data;
    return mSave2;
  }

  // 담당 반 체크 → 수업배정의 '담당 교사'만 바꾼다. 줄을 새로 만들거나 지우지 않으므로 학급 합계(33)는 그대로 유지된다.
  // (예전: 체크하면 같은 과목 줄을 하나 더 만들고, 체크를 풀면 줄을 지워 학급 합계가 40/33, 21/33처럼 깨졌음)
  function handleApplyTeacherGradeHours() {
    if (!state) return;
    collectMasterEditsFromDOM();
    var curSem = (state.settings && Number(state.settings.activeSemester)) || 1;
    var norm = function (x) {
      var v = String(x || '').trim();
      return (v && Shared.normalizeSubjectName) ? Shared.normalizeSubjectName(v, state.curriculum) : v;
    };
    var isFixed = function (a) {
      return a.category === '창체' || a.subject === '창체(고정)' || a.subject === '스포츠클럽' || a.locked === true;
    };
    var changed = 0;
    var skipped = [];

    (state.teachers || []).forEach(function (tObj) {
      var tid = tObj.id;
      var tSubjs = (Core.getTeacherSubjects ? Core.getTeacherSubjects(tObj, state.curriculum) : [tObj.subject]).map(norm);
      var gradePlan = {};
      document.querySelectorAll('#master-teacher-grade-body input[data-tg-cls="' + tid + '"]').forEach(function (cb) {
        var clsId = cb.value;
        var grade = Number(cb.getAttribute('data-tg-grade'));
        var rows = (state.assignments || []).filter(function (a) {
          return a.classId === clsId && !isFixed(a) && (!a.semester || Number(a.semester) === curSem);
        });
        var mine = rows.filter(function (a) { return a.teacherId === tid; });
        if (cb.checked && mine.length === 0) {
          var cand = rows.filter(function (a) { return tSubjs.indexOf(norm(a.department || a.subject)) !== -1; });
          var take = cand.filter(function (a) { return !a.teacherId; });
          if (!take.length) take = cand; // 빈 줄이 없으면 다른 교사에게서 넘겨받음
          if (!take.length) skipped.push(tObj.name + ' ' + clsId);
          take.forEach(function (a) { a.teacherId = tid; changed++; });
        } else if (!cb.checked && mine.length > 0) {
          mine.forEach(function (a) { a.teacherId = ''; changed++; }); // 줄은 남기고 '미배정'으로
        }
        if (!gradePlan[grade]) gradePlan[grade] = { classIds: [], classCount: 0, hoursPerClass: 0 };
      });
      (state.assignments || []).forEach(function (a) {
        if (a.teacherId !== tid || (a.semester && Number(a.semester) !== curSem)) return;
        var gp = gradePlan[Number(a.grade)];
        if (!gp) return;
        if (gp.classIds.indexOf(a.classId) === -1) gp.classIds.push(a.classId);
        gp.classCount = gp.classIds.length;
        gp.hoursPerClass = Math.max(gp.hoursPerClass, Number(a.weeklyHours) || 0);
      });
      tObj.gradePlan = gradePlan;
      if (Core.computeTeacherActualHoursBreakdown) {
        tObj.maxHours = Core.computeTeacherActualHoursBreakdown(state, tid, curSem).total;
      }
    });

    renderMasterData();
    if (skipped.length) {
      Common.showToast('담당 과목 수업이 없는 반이라 지정하지 못했습니다: ' + skipped.slice(0, 3).join(', ') + (skipped.length > 3 ? ' 외 ' + (skipped.length - 3) + '건' : ''), 'warn');
    } else {
      Common.showToast('담당 반 ' + changed + '건을 반영했습니다. 위의 점검 결과를 확인하세요. (시수는 그대로)', changed ? 'success' : 'info');
    }
  }

  function handleDownloadBlankTeacherForm() {
    if (!Excel) return;
    var blob = Excel.buildBlankTeacherFormXlsxBlob();
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '교사작성용_기초자료_빈양식.xlsx';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    Common.showToast('교사 배포용 빈 엑셀 양식(.xlsx)을 다운로드했습니다. 교사들이 작성해 회신하면 그대로 업로드하세요.', 'success');
  }

  function handleDownloadSingleTeacherExcel(teacherId) {
    if (!state || !Excel) return;
    var tObj = (state.teachers || []).find(function (t) { return t.id === teacherId; });
    var blob = Excel.buildTemplateXlsxBlob(state, teacherId);
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = (tObj ? tObj.id + '_' + tObj.name : teacherId) + '_기초자료.xlsx';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    Common.showToast((tObj ? tObj.name : teacherId) + ' 교사 개인용 양식(.xlsx)을 다운로드했습니다.', 'success');
  }

  function handleDownloadAllTeachersZip() {
    if (!state || !Excel) return;
    var blob = Excel.buildAllTeachersZipBlob(state);
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '교사별_개별_기초자료_모음.zip';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    Common.showToast('교사별 개별 양식(.xlsx) ' + (state.teachers || []).length + '개를 ZIP으로 일괄 다운로드했습니다.', 'success');
  }

  async function handleUploadExcelFiles(e, isReplaceAll) {
    var files = e.target && e.target.files;
    if (!files || !files.length || !Excel || !state) return;
    var replaceAll = Boolean(isReplaceAll);

    try {
      var allRowObjs = [];
      for (var i = 0; i < files.length; i++) {
        var f = files[i];
        var ab = await f.arrayBuffer();
        var rawRows = await Excel.parseRowsFromBuffer(new Uint8Array(ab), f.name);
        var objs = Excel.rowsToObjects(rawRows);
        allRowObjs = allRowObjs.concat(objs);
      }

      if (!allRowObjs.length) {
        Common.showToast('업로드한 파일에서 읽을 수 있는 교사 데이터가 없습니다.', 'warn');
        e.target.value = '';
        return;
      }

      if (allRowObjs[0] && allRowObjs[0]['배정ID'] !== undefined) {
        var appliedAssign = Excel.applyAssignmentTeacherRows(state, allRowObjs);
        var resAssign = await server.saveMasterData({
          teachers: appliedAssign.teachers,
          assignments: appliedAssign.assignments,
          lockedSlots: (state.baseTimetable || []).filter(function (s) { return s.locked; })
        });
        if (!resAssign.ok) {
          Common.showToast(resAssign.error || '편제 배정표 반영 실패', 'error');
        } else {
          state = resAssign.data;
          renderAll();
          Common.showToast('편제 배정표 반영 완료! (교사 ' + appliedAssign.touchedTeacherIds.length + '명 · 배정 ' + appliedAssign.updatedCount + '건)', 'success');
        }
        return;
      }

      var merged = Excel.mergeImportedRowsIntoState(state, allRowObjs, { replaceAll: replaceAll });
      var submittedMap = replaceAll
        ? {}
        : Object.assign({}, (state.settings && state.settings.submittedTeachers) || {});
      (merged.touchedTeacherIds || []).forEach(function (tid) {
        submittedMap[tid] = new Date().toISOString();
      });

      await server.saveSemesterConfig({ submittedTeachers: submittedMap });
      var masterPayload = {
        teachers: merged.teachers,
        assignments: merged.assignments
      };
      if (replaceAll) {
        masterPayload.baseTimetable = [];
      } else {
        masterPayload.lockedSlots = (state.baseTimetable || []).filter(function (s) { return s.locked; });
      }
      var res = await server.saveMasterData(masterPayload);

      if (!res.ok) {
        Common.showToast(res.error || '기초자료 반영 저장 실패', 'error');
      } else {
        state = res.data;
        renderAll();
        Common.showToast(
          replaceAll
            ? ('기존 자료를 모두 삭제하고 공용 양식으로 교체 완료! (교사 ' + merged.teachers.length + '명 · 수업배정 ' + merged.assignments.length + '건)')
            : ('엑셀 누적 반영 완료! (반영 교사 ' + (merged.touchedTeacherIds || []).length + '명 · 수업배정 갱신 ' + merged.summary.updatedAssignments + '건)'),
          'success'
        );
      }
    } catch (err) {
      Common.showToast('엑셀 파일 파싱 오류: ' + err.message, 'error');
    } finally {
      e.target.value = '';
    }
  }

  async function handleSaveMasterData() {
    if (!state) return;
    collectMasterEditsFromDOM();
    var lockedSlots = (state.baseTimetable || []).filter(function (s) { return s.locked; });
    var res = await server.saveMasterData({
      classes: state.classes,
      teachers: state.teachers,
      assignments: state.assignments,
      lockedSlots: lockedSlots
    });
    if (!res.ok) {
      Common.showToast(res.error || '기초자료 저장 실패', 'error');
      return;
    }
    state = res.data;
    renderAll();
    Common.showToast('교사·주당시수·블록·필수배정/배제 기초자료를 저장했습니다.', 'success');
  }

  function renderSemesterInputs() {
    if (!state || !state.settings) return;
    var s = state.settings;
    var elStart = document.getElementById('sem-start');
    var elEnd = document.getElementById('sem-end');
    var elDays = document.getElementById('sem-days-target');
    var elAsOf = document.getElementById('sem-as-of');
    var elHol = document.getElementById('sem-holidays');

    if (elStart && !elStart.value) elStart.value = s.semesterStart || '2026-08-24';
    if (elEnd && !elEnd.value) elEnd.value = s.semesterEnd || '2026-12-30';
    if (elDays && !elDays.dataset.loaded) {
      elDays.value = s.schoolDaysTarget || 95;
      elDays.dataset.loaded = '1';
    }
    if (elAsOf && !elAsOf.value) elAsOf.value = Shared.formatDateYMD(new Date());
    if (elHol && !elHol.dataset.loaded) {
      elHol.value = Array.isArray(s.holidays) ? s.holidays.join(', ') : (s.holidays || '');
      elHol.dataset.loaded = '1';
    }
    var elPT = document.getElementById('sem-period-times');
    if (elPT && !elPT.dataset.loaded) {
      var pt = s.periodTimes || Shared.DEFAULT_PERIOD_TIMES || {};
      elPT.value = Object.keys(pt).sort(function (a, b) { return Number(a) - Number(b); }).map(function (k) { return pt[k]; }).join(', ');
      elPT.dataset.loaded = '1';
    }
  }

  // '08:50, 09:45, …' → { 1: '08:50', 2: '09:45', … }. 형식이 틀리거나 앞 교시보다 이르면 error
  function parsePeriodTimesInput(text) {
    var parts = String(text || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
    if (!parts.length) return { value: null };
    var out = {};
    var prev = '';
    for (var i = 0; i < parts.length; i++) {
      var m = /^(\d{1,2}):(\d{2})$/.exec(parts[i]);
      if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return { error: (i + 1) + '교시 시각 "' + parts[i] + '"을(를) 08:50 형식으로 써 주세요.' };
      var hhmm = (m[1].length === 1 ? '0' : '') + m[1] + ':' + m[2];
      if (prev && hhmm <= prev) return { error: (i + 1) + '교시 시각이 앞 교시보다 늦어야 합니다.' };
      out[i + 1] = hhmm;
      prev = hhmm;
    }
    return { value: out };
  }

  function readSemesterSettingsFromUI() {
    var elStart = document.getElementById('sem-start');
    var elEnd = document.getElementById('sem-end');
    var elDays = document.getElementById('sem-days-target');
    var elAsOf = document.getElementById('sem-as-of');
    var elHol = document.getElementById('sem-holidays');

    var holidays = (elHol ? elHol.value : '')
      .split(',')
      .map(function (x) { return x.trim(); })
      .filter(Boolean);
    var elPT = document.getElementById('sem-period-times');
    var ptRes = parsePeriodTimesInput(elPT ? elPT.value : '');
    // 가장 긴 요일의 교시 수만큼 넣어야 한다 (빠진 교시는 기본 시각으로 계산돼 만료 시각이 틀어짐)
    var dpAll = (state && state.settings && state.settings.dayPeriods) || {};
    var maxPeriods = Math.max.apply(null, [1].concat(Object.keys(dpAll).map(function (k) { return Number(dpAll[k]) || 0; })));
    if (ptRes.value && !ptRes.error && Object.keys(ptRes.value).length < maxPeriods) {
      ptRes.error = '교시 시작 시각을 ' + maxPeriods + '교시까지 모두 넣어 주세요.';
    }

    return {
      asOfDate: (elAsOf && elAsOf.value) || Shared.formatDateYMD(new Date()),
      settingsPatch: {
        semesterStart: (elStart && elStart.value) || '2026-08-24',
        semesterEnd: (elEnd && elEnd.value) || '2026-12-30',
        schoolDaysTarget: Number((elDays && elDays.value) || 95),
        holidays: holidays
      },
      periodTimes: ptRes.value,
      periodTimesError: ptRes.error || ''
    };
  }

  async function handleSaveSemesterConfig() {
    if (!state) return;
    var cfg = readSemesterSettingsFromUI();
    if (cfg.periodTimesError) {
      Common.showToast(cfg.periodTimesError, 'error');
      return;
    }
    if (cfg.periodTimes) cfg.settingsPatch.periodTimes = cfg.periodTimes;
    var targetMap = {};
    document.querySelectorAll('[data-target-assign]').forEach(function (inp) {
      targetMap[inp.getAttribute('data-target-assign')] = Number(inp.value);
    });

    var res = await server.saveSemesterConfig(cfg.settingsPatch, targetMap);
    if (!res.ok) {
      Common.showToast(res.error || '학기 설정 저장 실패', 'error');
      return;
    }
    state = res.data;
    renderSemesterAudit();
    Common.showToast('학기 설정 및 과목별 목표 시수를 저장했습니다.', 'success');
  }

  function renderSemesterAudit() {
    var tbody = document.getElementById('semester-audit-body');
    var summary = document.getElementById('semester-audit-summary');
    var remBox = document.getElementById('semester-remedies-box');
    if (!tbody || !state || !Core.auditSemesterHours) return;

    var cfg = readSemesterSettingsFromUI();
    var tempState = Shared.clone(state);
    tempState.settings = Object.assign({}, tempState.settings, cfg.settingsPatch);
    // 화면에서 수정 중인 목표 시수도 즉시 반영해 시뮬레이션
    document.querySelectorAll('[data-target-assign]').forEach(function (inp) {
      var aid = inp.getAttribute('data-target-assign');
      var found = (tempState.assignments || []).find(function (a) { return a.id === aid; });
      if (found) found.targetSemesterHours = Number(inp.value);
    });

    var audit = Core.auditSemesterHours(tempState, cfg.asOfDate);
    if (summary) {
      summary.innerHTML = '수업일수: <strong>' + audit.totalSchoolDays + '일</strong> (목표 ' + audit.schoolDaysTarget +
        '일 · 기준일(' + audit.asOfDate + ')까지 ' + audit.elapsedSchoolDays + '일 경과) · ' +
        (audit.shortCount > 0
          ? '<span class="badge badge-danger">시수 미달 과목 ' + audit.shortCount + '개</span>'
          : '<span class="badge badge-success">전 과목 이수 시수 충족</span>');
    }

    tbody.innerHTML = audit.rows.map(function (r) {
      var deltaStr = r.delta > 0 ? '+' + r.delta : String(r.delta);
      var statusBadge = r.status === 'SHORT'
        ? '<span class="badge badge-danger">부족 (' + deltaStr + 'h)</span>'
        : (r.status === 'SURPLUS'
          ? '<span class="badge badge-primary">여유 (' + deltaStr + 'h)</span>'
          : '<span class="badge badge-success">충족</span>');

      return '<tr>' +
        '<td>' + Common.escapeHtml(r.classId) + '</td>' +
        '<td><strong>' + Common.escapeHtml(r.subject) + '</strong></td>' +
        '<td>' + Common.escapeHtml(r.teacherName) + '</td>' +
        '<td>' + r.weeklyHours + '</td>' +
        '<td><input type="number" class="input" style="width:72px;padding:3px 6px;" data-target-assign="' + r.assignId + '" value="' + r.targetHours + '" /></td>' +
        '<td>' + r.completedHours + '</td>' +
        '<td>' + r.remainingHours + '</td>' +
        '<td><strong>' + r.projectedHours + '</strong></td>' +
        '<td>' + deltaStr + '</td>' +
        '<td>' + statusBadge + '</td>' +
        '</tr>';
    }).join('');

    if (!remBox) return;
    var remedies = Core.suggestHoursRemedies(tempState, audit, cfg.asOfDate);
    if (!remedies.length) {
      remBox.innerHTML = '<p class="muted">기준일(' + audit.asOfDate + ') 기준 모든 교과가 한 학기 목표 시수를 충족합니다.</p>';
      return;
    }

    remBox.innerHTML = remedies.map(function (rem) {
      var sugHtml = rem.suggestions.length
        ? rem.suggestions.map(function (s, idx) {
          return '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 0;border-top:1px dashed #e2e8f0;">' +
            '<span><span class="badge badge-primary">' + Common.escapeHtml(s.kindLabel) + '</span> ' +
            Common.escapeHtml(s.description) + '</span>' +
            '<button class="btn btn-sm btn-success" data-apply-remedy=\'' + Common.escapeHtml(JSON.stringify(s)) + '\'>제안대로 보강 신청</button>' +
            '</div>';
        }).join('')
        : '<div class="muted" style="margin-top:6px;">잔여 기간 내 여유/자습 슬롯이 부족합니다. 학기말 보강 주간 또는 7교시 추가 편성이 필요합니다.</div>';

      return '<div class="change-item urgent">' +
        '<div style="width:100%;">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">' +
            '<div><strong>' + Common.escapeHtml(rem.classId + ' · ' + rem.subject) + '</strong> (' + Common.escapeHtml(rem.teacherName) + ')</div>' +
            '<span class="badge badge-danger">' + rem.neededHours + '시간 부족 (목표 ' + rem.targetHours + 'h / 예상 ' + rem.projectedHours + 'h)</span>' +
          '</div>' +
          '<div style="margin-top:8px;">' + sugHtml + '</div>' +
        '</div>' +
      '</div>';
    }).join('');

    remBox.querySelectorAll('[data-apply-remedy]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var sug = JSON.parse(btn.getAttribute('data-apply-remedy'));
        applyRemedySuggestion(sug);
      });
    });
  }

  async function applyRemedySuggestion(sug) {
    var res = await server.mutateChange({
      action: 'request',
      change: {
        type: 'sub',
        reasonType: 'event',
        reason: '학기 시수 보충 (' + sug.kindLabel + ')',
        requesterId: sug.teacherId,
        partnerId: sug.teacherId,
        items: [
          {
            date: sug.date,
            period: Number(sug.period),
            classId: sug.classId,
            assignId: sug.assignId,
            teacherId: sug.teacherId,
            subject: sug.subject
          }
        ]
      }
    });
    if (!res.ok) {
      Common.showToast(res.error || '보강 신청 실패', 'error');
      return;
    }
    state = res.data;
    renderAll();
    Common.showToast(res.change.id + ' 보충 수업 신청이 등록되었습니다. (결재 대시보드에서 승인·반영 가능)', 'success');
  }

  function renderTeacherHours() {
    var box = document.getElementById('teacher-hours-body');
    if (!box || !state) return;
    var rows = Core.calculateTeacherHours(state);
    box.innerHTML = rows.map(function (r) {
      var total = r.baseHours + r.appliedDelta;
      var deltaStr = r.appliedDelta > 0 ? '+' + r.appliedDelta : String(r.appliedDelta);
      return '<tr>' +
        '<td>' + Common.escapeHtml(r.name) + '</td>' +
        '<td>' + Common.escapeHtml(r.subject) + '</td>' +
        '<td>' + r.baseHours + '</td>' +
        '<td>' + deltaStr + '</td>' +
        '<td><strong>' + total + '</strong> / ' + r.maxHours + '</td>' +
        '</tr>';
    }).join('');
  }

  function renderLogs() {
    var box = document.getElementById('audit-logs-body');
    if (!box || !state) return;
    var logs = (state.logs || []).slice().reverse().slice(0, 30);
    box.innerHTML = logs.map(function (l) {
      return '<tr>' +
        '<td class="muted">' + Common.escapeHtml((l.timestamp || '').replace('T', ' ').slice(0, 19)) + '</td>' +
        '<td>' + Common.escapeHtml(l.operatorEmail) + '</td>' +
        '<td><span class="badge badge-muted">' + Common.escapeHtml(l.action) + '</span></td>' +
        '<td>' + Common.escapeHtml(l.targetId) + '</td>' +
        '<td>' + Common.escapeHtml(l.detail) + '</td>' +
        '</tr>';
    }).join('');
  }

  function handleRunSA() {
    if (!state) return;
    var lockedSlots = (state.baseTimetable || []).filter(function (s) { return s.locked; });
    var dayPeriods = (state.settings && state.settings.dayPeriods) || Core.DEFAULT_DAY_PERIODS;
    var useFixed = Boolean(document.getElementById('chk-apply-fixed-slots') && document.getElementById('chk-apply-fixed-slots').checked);
    // 지금 학기 수업만 넣는다 (다른 학기 행까지 넣으면 학급당 66시간이 33칸에 몰린다)
    var curSem = (state.settings && Number(state.settings.activeSemester)) || 1;
    var semAssigns = (state.assignments || []).filter(function (a) { return !a.semester || Number(a.semester) === curSem; });
    var runOnce = function () {
      return Core.generateTimetableSA({
        teachers: state.teachers,
        classes: state.classes,
        assignments: semAssigns,
        lockedSlots: useFixed ? [] : lockedSlots,
        fixedSlots: useFixed ? (state.fixedSlots || Shared.DEFAULT_FIXED_SLOTS) : undefined,
        gradeFixedSlots: (state.settings && state.settings.gradeFixedSlots) || {},
        semester: curSem,
        dayPeriods: dayPeriods,
        maxIterations: 4000
      });
    };
    var res = runOnce();
    // 무작위 탐색이라 가끔 교사 중복·출강 불가 위반이 남는다: 풀 수 있는 입력이면 몇 번 더 돌려 가장 좋은 결과를 쓴다
    for (var tries = 1; tries < 5 && (res.evaluation.breakdown.teacherConflictCount > 0 || res.evaluation.breakdown.unavailableCount > 0) && !(res.capacityIssues || []).length; tries++) {
      var again = runOnce();
      if (again.evaluation.cost < res.evaluation.cost) res = again;
    }
    lastGeneratedSA = res;
    var out = document.getElementById('sa-result-box');
    var b = res.evaluation.breakdown;
    var capIssues = res.capacityIssues || [];
    var unplaced = res.unplaced || [];
    var blocking = b.teacherConflictCount > 0 || b.unavailableCount > 0 || unplaced.length > 0;
    if (out) {
      var line = function (ok, text) {
        return '<div style="color:' + (ok ? 'var(--success, #15803d)' : 'var(--danger)') + ';">' + (ok ? '✓ ' : '✗ ') + text + '</div>';
      };
      var fixHtml = '';
      if (capIssues.length) {
        fixHtml += '<div style="margin-top:6px;"><strong>왜 겹치나요?</strong> 한 교사의 주당 수업이 일주일 칸 수보다 많아 어떤 방법으로도 겹침을 없앨 수 없습니다.</div>' +
          capIssues.map(function (ci) { return '<div>· ' + Common.escapeHtml(ci.detail) + '</div>'; }).join('') +
          '<div>→ ⑥ 검토·수정에서 해당 교사의 수업 일부를 다른 교사에게 옮긴 뒤 다시 만드세요.</div>';
      } else if (b.teacherConflictCount > 0) {
        fixHtml += '<div style="margin-top:6px;">→ [시간표 만들기]를 한 번 더 누르면 다른 배치를 시도합니다. 계속 남으면 출강 불가 요일이 많은 교사의 수업을 줄여 보세요.</div>';
      }
      if (b.unavailableCount > 0 && !capIssues.length) {
        fixHtml += '<div style="margin-top:6px;">→ [시간표 만들기]를 한 번 더 누르세요. 계속 남으면 출강 불가 요일이 있는 교사의 출강 요일을 늘리거나 수업을 줄여 보세요.</div>';
      }
      if (unplaced.length) {
        fixHtml += '<div style="margin-top:6px;">칸이 모자라 못 넣은 수업: ' + Common.escapeHtml(unplaced.map(function (u) { return u.classId + ' ' + u.subject; }).join(', ')) +
          ' → 학급 주당 시수와 요일별 교시 수(고정 칸·교시 설정)를 맞추세요.</div>';
      }
      out.innerHTML =
        line(b.teacherConflictCount === 0, '같은 시간에 두 반에 들어가는 교사: ' + b.teacherConflictCount + '건') +
        line(b.unavailableCount === 0, '출강 불가 요일·제외 시간 위반: ' + b.unavailableCount + '건') +
        line(unplaced.length === 0, '못 넣은 수업: ' + unplaced.length + '시간') +
        fixHtml +
        '<div class="muted" style="margin-top:6px;">참고(줄이면 좋음): 4연강 이상 ' + b.consecutiveOver3Count +
        ' · 같은 반에 하루 2번 이상 들어가는 교사 ' + (b.sameClassSameDayTeacherCount || 0) +
        ' (한 반에서 주 5시간 넘게 가르치는 교사는 피할 수 없음) · 요일별 수업 수 고르기 ' + b.dailyVarianceScore +
        ' · 총점 ' + res.evaluation.cost + ' (낮을수록 좋음)</div>' +
        (blocking ? '<div style="margin-top:6px;"><strong>✗ 표시가 있어 반영할 수 없습니다.</strong></div>' : '');
    }
    var applyBtn = document.getElementById('btn-apply-sa');
    if (applyBtn) applyBtn.disabled = blocking;

    var previewWrap = document.getElementById('sa-preview-wrap');
    var previewSel = document.getElementById('sa-preview-class-select');
    if (previewWrap && previewSel) {
      previewWrap.classList.remove('hidden');
      previewSel.innerHTML = (state.classes || []).map(function (c) {
        return '<option value="' + c.id + '">' + Common.escapeHtml(c.roomName || c.id) + '</option>';
      }).join('');
      renderSAPreview();
    }

    if (blocking) {
      Common.showToast('시간표를 만들었지만 ✗ 문제가 남아 반영할 수 없습니다. 결과 상자의 안내를 확인하세요.', 'error');
    } else {
      Common.showToast('시간표 만들기가 완료되었습니다. 아래 미리보기를 검토 후 반영하세요.', 'success');
    }
  }

  function renderSAPreview() {
    var head = document.getElementById('sa-preview-head');
    var body = document.getElementById('sa-preview-body');
    var sel = document.getElementById('sa-preview-class-select');
    if (!head || !body || !sel || !lastGeneratedSA || !state) return;

    var cid = sel.value || ((state.classes && state.classes[0]) ? state.classes[0].id : '');
    var days = Core.DAYS || ['월', '화', '수', '목', '금'];
    var periodsPerDay = (state.settings && state.settings.periodsPerDay) || 7;

    head.innerHTML = '<th>교시</th>' + days.map(function (d) { return '<th>' + d + '</th>'; }).join('');

    var slotMap = {};
    (lastGeneratedSA.baseTimetable || []).forEach(function (s) {
      if (s.classId === cid) {
        slotMap[s.dayOfWeek + '__' + s.period] = s;
      }
    });

    var html = '';
    for (var p = 1; p <= periodsPerDay; p++) {
      html += '<tr><td class="period-col">' + p + '교시</td>';
      for (var d = 0; d < days.length; d++) {
        var s = slotMap[days[d] + '__' + p];
        if (!s) {
          html += '<td><div class="cell-box muted">-</div></td>';
        } else {
          var cls = 'cell-box' + (s.locked ? ' cell-locked' : (s.blockSize === 2 ? ' cell-changed' : ''));
          var tag = s.locked ? '<span class="cell-tag">[고정]</span>' : (s.blockSize === 2 ? '<span class="cell-tag">[2연강]</span>' : '');
          html += '<td><div class="' + cls + '">' +
            tag +
            '<span class="cell-subject">' + Common.escapeHtml(s.subject) + '</span>' +
            '<span class="cell-teacher">' + Common.escapeHtml(teacherName(s.teacherId)) + '</span>' +
            '</div></td>';
        }
      }
      html += '</tr>';
    }
    body.innerHTML = html;
  }

  async function handleApplySA() {
    if (!lastGeneratedSA) return;
    var previewSel = document.getElementById('sa-preview-class-select');
    if (previewSel && previewSel.value) {
      selectedClassId = previewSel.value;
    }
    var res = await server.saveBaseTimetable(lastGeneratedSA.baseTimetable);
    if (!res.ok) {
      Common.showToast(res.error || '기초 시간표 저장 실패', 'error');
      return;
    }
    state = res.data;
    pickedSource = null;
    var applyBtn = document.getElementById('btn-apply-sa');
    if (applyBtn) applyBtn.disabled = true;
    renderAll();
    switchTab('timetable');
    Common.showToast('생성된 시간표를 기초 시간표에 반영하고 주간 시간표로 이동했습니다.', 'success');
  }

  var lastProctorResult = null;

  function renderProctorRuleTeachers() {
    var box = document.getElementById('rule-excluded-teachers');
    if (!box || !state) return;
    box.innerHTML = (state.teachers || []).map(function (t) {
      return '<label style="font-size:0.78rem;display:inline-flex;align-items:center;gap:3px;">' +
        '<input type="checkbox" data-rule-excl-teacher="' + Common.escapeHtml(t.id) + '" />' +
        Common.escapeHtml(t.name) + '</label>';
    }).join('');
  }

  function renderExamScheduleChips() {
    var box = document.getElementById('exam-schedule-chips');
    var dateInp = document.getElementById('exam-date');
    if (dateInp && !dateInp.value) {
      dateInp.value = Shared.formatDateYMD(new Date());
    }
    if (!box || !state) return;
    var exams = state.exams || [];
    if (!exams.length) {
      box.innerHTML = '<span class="muted">등록된 시험 일정이 없습니다. 위에서 추가하세요.</span>';
      return;
    }
    box.innerHTML = exams.map(function (ex, idx) {
      return '<span class="badge badge-muted" style="gap:6px;">' +
        Common.escapeHtml(ex.date + ' ' + ex.period + '교시 · ' + ex.grade + '학년 ' + ex.subject) +
        ' <button type="button" data-del-exam="' + idx + '" style="border:none;background:none;cursor:pointer;font-weight:700;color:#b91c1c;">×</button>' +
        '</span>';
    }).join('');
    box.querySelectorAll('[data-del-exam]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        state.exams.splice(Number(btn.getAttribute('data-del-exam')), 1);
        await server.saveExams(state.exams);
        renderExamScheduleChips();
      });
    });
  }

  async function handleAddExam() {
    if (!state) return;
    var title = document.getElementById('exam-title').value.trim() || '정기고사';
    var date = document.getElementById('exam-date').value;
    var period = Number(document.getElementById('exam-period').value) || 1;
    var grade = Number(document.getElementById('exam-grade').value) || 1;
    var subject = document.getElementById('exam-subject').value.trim();
    if (!date || !subject) {
      Common.showToast('시험 날짜와 시험 과목을 입력하세요.', 'warn');
      return;
    }
    state.exams.push({
      id: 'E' + Date.now(),
      title: title,
      date: date,
      period: period,
      grade: grade,
      subject: subject,
      isPublic: true
    });
    await server.saveExams(state.exams);
    document.getElementById('exam-subject').value = '';
    renderExamScheduleChips();
    Common.showToast(grade + '학년 ' + subject + ' 시험 일정을 추가했습니다.', 'success');
  }

  function handleDownloadExamExcel() {
    if (!state || !Excel) return;
    var blob = Excel.buildExamTemplateXlsxBlob(state);
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '정기고사_시험시간표_양식.xlsx';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    Common.showToast('시험 시간표 작성용 엑셀(.xlsx) 양식을 다운로드했습니다.', 'success');
  }

  async function handleUploadExamExcel(e) {
    var file = e.target && e.target.files && e.target.files[0];
    if (!file || !Excel || !state) return;
    try {
      var ab = await file.arrayBuffer();
      var rawRows = await Excel.parseRowsFromBuffer(new Uint8Array(ab), file.name);
      var rowObjs = Excel.rowsToObjects(rawRows);
      var parsedExams = Excel.parseExamRowsToExams(rowObjs);
      if (!parsedExams.length) {
        Common.showToast('시험 시간표 파일에서 유효한 시험 행을 찾지 못했습니다.', 'warn');
        return;
      }
      state.exams = parsedExams;
      await server.saveExams(state.exams);
      renderExamScheduleChips();
      Common.showToast('시험 시간표 ' + parsedExams.length + '건을 업로드 반영했습니다.', 'success');
    } catch (err) {
      Common.showToast('시험 시간표 파싱 오류: ' + err.message, 'error');
    } finally {
      e.target.value = '';
    }
  }

  function handleAssignProctors() {
    if (!state) return;
    var excludedIds = [];
    document.querySelectorAll('#rule-excluded-teachers input[data-rule-excl-teacher]:checked').forEach(function (cb) {
      excludedIds.push(cb.getAttribute('data-rule-excl-teacher'));
    });

    var semesterAudit = Core.auditSemesterHours ? Core.auditSemesterHours(state) : null;
    var rules = {
      excludeSameSubject: Boolean(document.getElementById('rule-excl-subject') && document.getElementById('rule-excl-subject').checked),
      excludeHomeroom: Boolean(document.getElementById('rule-excl-homeroom') && document.getElementById('rule-excl-homeroom').checked),
      avoidConsecutivePeriods: Boolean(document.getElementById('rule-avoid-consec') && document.getElementById('rule-avoid-consec').checked),
      proctorsPerRoom: Number((document.getElementById('rule-proctors-per-room') && document.getElementById('rule-proctors-per-room').value) || 1),
      excludedTeacherIds: excludedIds,
      assignments: state.assignments || [],
      semesterAudit: semesterAudit
    };

    var res = Core.assignExamProctors(state.exams, state.teachers, state.classes, rules);
    lastProctorResult = res;

    var sumBox = document.getElementById('proctor-summary-box');
    if (sumBox) {
      var countsHtml = (state.teachers || []).map(function (t) {
        var cnt = res.proctorCounts[t.id] || 0;
        var isExcl = excludedIds.indexOf(t.id) !== -1;
        return '<span class="badge ' + (isExcl ? 'badge-muted' : 'badge-primary') + '" style="margin-right:4px;">' +
          Common.escapeHtml(t.name) + ': ' + (isExcl ? '제외' : cnt + '회') + '</span>';
      }).join('');
      sumBox.innerHTML = '<strong>교사별 감독 횟수:</strong> ' + countsHtml;
    }

    var ctrlBox = document.getElementById('proctor-grid-controls');
    var clsSel = document.getElementById('proctor-grid-class-select');
    if (ctrlBox && clsSel) {
      ctrlBox.classList.remove('hidden');
      var prevVal = clsSel.value;
      clsSel.innerHTML = '<option value="ALL">전체 학급 (통합)</option>' +
        (state.classes || []).map(function (c) {
          return '<option value="' + c.id + '">' + Common.escapeHtml(c.roomName || c.id) + '</option>';
        }).join('');
      if (prevVal && (prevVal === 'ALL' || (state.classes || []).some(function (c) { return c.id === prevVal; }))) {
        clsSel.value = prevVal;
      }
    }

    renderProctorGrid();

    var hwpxBtn = document.getElementById('btn-download-proctor-hwpx');
    if (hwpxBtn) hwpxBtn.classList.remove('hidden');
    var docBtn = document.getElementById('btn-download-proctor-doc');
    if (docBtn) docBtn.classList.remove('hidden');
    var xlsxBtn = document.getElementById('btn-download-proctor-xlsx');
    if (xlsxBtn) xlsxBtn.classList.remove('hidden');

    Common.showToast('규칙을 적용한 정기고사 감독관 자동 배정이 완료되었습니다.', 'success');
  }

  function formatProctorCellText(a) {
    if (!a) return '-';
    var pName = a.subProctorName ? ('정:' + a.proctorName + '/부:' + a.subProctorName) : a.proctorName;
    if (String(a.subject || '').trim() === '자습') {
      return '자습 (' + pName + (a.isShortageMakeup ? ' · 시수보충' : '') + ')';
    }
    return a.subject + ' (' + pName + ')';
  }

  function buildProctorGridExportData(selectedClass) {
    var list = (lastProctorResult && lastProctorResult.assignments) || [];
    var dates = [];
    var dateDowMap = {};
    var maxPeriod = 4;
    list.forEach(function (a) {
      if (dates.indexOf(a.date) === -1) {
        dates.push(a.date);
        dateDowMap[a.date] = a.dayOfWeek || Shared.getDayOfWeekKorean(a.date);
      }
      if (Number(a.period) > maxPeriod) maxPeriod = Number(a.period);
    });
    dates.sort();

    var cellLookup = {};
    list.forEach(function (a) {
      cellLookup[a.classId + '__' + a.date + '__' + a.period] = a;
    });

    var targetClasses = (selectedClass && selectedClass !== 'ALL')
      ? (state.classes || []).filter(function (c) { return c.id === selectedClass; })
      : (state.classes || []);

    var dateHeaders = dates.map(function (d) {
      return d.slice(5) + '(' + (dateDowMap[d] || '') + ')';
    });

    var headers = selectedClass !== 'ALL'
      ? ['교시'].concat(dateHeaders)
      : ['학급', '교시'].concat(dateHeaders);

    var rows = [];
    targetClasses.forEach(function (cls) {
      for (var p = 1; p <= maxPeriod; p++) {
        var hasAnyInPeriod = dates.some(function (d) { return Boolean(cellLookup[cls.id + '__' + d + '__' + p]); });
        if (!hasAnyInPeriod) continue;
        var rowVals = selectedClass !== 'ALL' ? [p + '교시'] : [cls.id, p + '교시'];
        dates.forEach(function (d) {
          rowVals.push(formatProctorCellText(cellLookup[cls.id + '__' + d + '__' + p]));
        });
        rows.push(rowVals);
      }
    });

    return { headers: headers, rows: rows, dates: dates, dateDowMap: dateDowMap, cellLookup: cellLookup, targetClasses: targetClasses, maxPeriod: maxPeriod };
  }

  function renderProctorGrid() {
    var head = document.getElementById('proctor-result-head');
    var body = document.getElementById('proctor-result-body');
    var clsSel = document.getElementById('proctor-grid-class-select');
    if (!head || !body || !lastProctorResult) return;

    var selectedClass = (clsSel && clsSel.value) || 'ALL';
    var grid = buildProctorGridExportData(selectedClass);

    head.innerHTML = '<tr>' + grid.headers.map(function (h) { return '<th>' + Common.escapeHtml(h) + '</th>'; }).join('') + '</tr>';

    if (!grid.rows.length) {
      body.innerHTML = '<tr><td colspan="' + grid.headers.length + '" class="muted">배정된 시험 일정이 없습니다.</td></tr>';
      return;
    }

    var html = '';
    grid.targetClasses.forEach(function (cls) {
      for (var p = 1; p <= grid.maxPeriod; p++) {
        var hasAny = grid.dates.some(function (d) { return Boolean(grid.cellLookup[cls.id + '__' + d + '__' + p]); });
        if (!hasAny) continue;
        html += '<tr>';
        if (selectedClass === 'ALL') {
          html += '<td class="period-col">' + Common.escapeHtml(cls.id) + '</td>';
        }
        html += '<td class="period-col">' + p + '교시</td>';
        grid.dates.forEach(function (d) {
          var a = grid.cellLookup[cls.id + '__' + d + '__' + p];
          if (!a) {
            html += '<td><div class="cell-box muted">-</div></td>';
          } else {
            var isStudy = String(a.subject || '').trim() === '자습';
            var boxCls = 'cell-box' + (isStudy ? ' cell-changed' : '');
            var pName = a.subProctorName ? ('정:' + a.proctorName + ' / 부:' + a.subProctorName) : a.proctorName;
            var badge = a.isShortageMakeup ? '<span class="cell-tag">[시수보충]</span>' : '';
            html += '<td><div class="' + boxCls + '">' +
              badge +
              '<span class="cell-subject">' + Common.escapeHtml(a.subject) + '</span>' +
              '<span class="cell-teacher">' + Common.escapeHtml(pName) + '</span>' +
              '</div></td>';
          }
        });
        html += '</tr>';
      }
    });
    body.innerHTML = html;
  }

  function handleDownloadProctorHwpx() {
    if (!lastProctorResult || !Hwpx || !state) return;
    var clsSel = document.getElementById('proctor-grid-class-select');
    var selectedClass = (clsSel && clsSel.value) || 'ALL';
    var grid = buildProctorGridExportData(selectedClass);

    var blob = Hwpx.buildHwpxBlob({
      title: '정기고사 감독관 시간표',
      schoolName: (state.settings && state.settings.schoolName) || '한빛중학교',
      docDate: new Date().toISOString().slice(0, 10),
      drafter: '고사계 담당',
      approvalLine: ['담당', '교무부장', '교감', '교장'],
      customHeaders: grid.headers,
      customRows: grid.rows,
      note: '동일 과목 교사 배제, 담임 반 배제 및 자습 시간 시수 부족 교사 우선 배정 적용'
    });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '정기고사_감독시간표.hwpx';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    Common.showToast('정기고사 감독시간표(.hwpx)를 다운로드했습니다.', 'success');
  }

  function handleDownloadProctorDoc() {
    if (!lastProctorResult || !Hwpx || !state) return;
    var clsSel = document.getElementById('proctor-grid-class-select');
    var selectedClass = (clsSel && clsSel.value) || 'ALL';
    var grid = buildProctorGridExportData(selectedClass);

    var blob = Hwpx.buildCompatibleDocBlob({
      title: '정기고사 감독관 시간표',
      schoolName: (state.settings && state.settings.schoolName) || '한빛중학교',
      docDate: new Date().toISOString().slice(0, 10),
      drafter: '고사계 담당',
      approvalLine: ['담당', '교무부장', '교감', '교장'],
      customHeaders: grid.headers,
      customRows: grid.rows,
      note: '동일 과목 교사 배제, 담임 반 배제 및 자습 시간 시수 부족 교사 우선 배정 적용'
    });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '정기고사_감독시간표.doc';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    Common.showToast('한글/워드 호환 감독시간표(.doc)를 다운로드했습니다.', 'success');
  }

  function handleDownloadProctorXlsx() {
    if (!lastProctorResult || !Excel || !state) return;
    var clsSel = document.getElementById('proctor-grid-class-select');
    var selectedClass = (clsSel && clsSel.value) || 'ALL';
    var grid = buildProctorGridExportData(selectedClass);
    var blob = Excel.buildGenericGridXlsxBlob('감독시간표', grid.headers, grid.rows);
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '정기고사_감독시간표.xlsx';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    Common.showToast('정기고사 감독시간표(.xlsx)를 다운로드했습니다.', 'success');
  }

  function handleDownloadSnapshot() {
    if (!state) return;
    var snapshot = Shared.publicView(state);
    var blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'public_timetable.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    Common.showToast('정적 스냅샷(public_timetable.json)을 내려받았습니다.', 'success');
  }

  // ===== 전체 백업·복원 =====
  function handleDownloadFullBackup() {
    if (!state) return;
    var payload = {
      app: 'school-timetable',
      backupVersion: 1,
      exportedAt: new Date().toISOString(),
      state: state
    };
    var blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '시간표_전체백업_' + Shared.formatDateYMD(new Date()) + '.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    Common.showToast('전체 백업 파일을 내려받았습니다. 안전한 곳에 보관하세요.', 'success');
  }

  function handleImportFullBackup(e) {
    var input = e.target;
    var file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      var parsed;
      try { parsed = JSON.parse(reader.result); } catch (err) {
        Common.showToast('백업 파일을 읽을 수 없습니다(JSON 형식 아님).', 'error');
        return;
      }
      var full = parsed && parsed.app === 'school-timetable' ? parsed.state : null;
      if (!full) {
        Common.showToast('시간표 앱 전체 백업 파일이 아닙니다.', 'error');
        return;
      }
      openConfirmActionModal(
        '백업 불러오기 확인',
        '지금 이 브라우저의 데이터가 백업(' + String(parsed.exportedAt || '').slice(0, 10) + ') 내용으로 모두 바뀝니다. 불러올까요?',
        async function () {
          var res = await server.restoreFullState(full);
          if (!res.ok) {
            Common.showToast(res.error || '백업을 불러오지 못했습니다.', 'error');
            return;
          }
          state = res.data;
          renderAll();
          Common.showToast('백업을 불러왔습니다.', 'success');
        }
      );
    };
    reader.readAsText(file, 'utf-8');
  }

  // ===== 오늘 줄: '오늘 수업 n시간 · 다음 3교시 1-1(10:40)' + 지금 교시 칸 강조 + 범례 =====
  function renderTodayStripAndNow(body, week, dayCellsMap, mode, myTid) {
    var strip = document.getElementById('staff-today-strip');
    var legend = document.getElementById('staff-legend');
    var settings = state.settings || {};
    var now = new Date();
    var todayStr = Shared.formatDateYMD(now);
    var nowHM = ('0' + now.getHours()).slice(-2) + ':' + ('0' + now.getMinutes()).slice(-2);
    var di = week.findIndex(function (w) { return w.dateStr === todayStr; });
    var dp = settings.dayPeriods || {};

    if (legend) {
      legend.innerHTML = (mode === 'my' && !pickedSource)
        ? ['1', '2', '3'].map(function (g) {
          return '<span class="legend-item"><i style="background:' + Common.gradeColor(g + '-1') + '"></i>' + g + '학년</span>';
        }).join('')
        : '<span class="legend-item"><i class="legend-changed"></i>바뀐 수업</span>';
    }

    // 지금 교시 칸
    var nowP = 0;
    if (di >= 0) {
      var maxP = Number(dp[week[di].dayOfWeek]) || 7;
      for (var p = 1; p <= maxP; p++) {
        var st = Shared.getPeriodStartTime(settings, p);
        var nx = p < maxP ? Shared.getPeriodStartTime(settings, p + 1) : '23:59';
        if (nowHM >= st && nowHM < nx) nowP = p;
      }
      if (nowP && body.rows[nowP - 1]) {
        var td = body.rows[nowP - 1].cells[di + 1];
        if (td) td.classList.add('is-now');
      }
    }

    if (!strip) return;
    if (di < 0 || mode !== 'my' || pickedSource) { strip.classList.add('hidden'); return; }
    var cells = dayCellsMap[todayStr] || {};
    var mine = Object.keys(cells).map(function (k) { return cells[k]; })
      .filter(function (c) { return c && c.teacherId === myTid; })
      .sort(function (a, b) { return a.period - b.period; });
    var next = mine.filter(function (c) { return Shared.getPeriodStartTime(settings, c.period) > nowHM; })[0];
    var cur = mine.filter(function (c) { return c.period === nowP; })[0];
    var curLabel = cur ? '<span class="ts-live"><i></i>LIVE · ' + cur.period + '교시 (' + Common.periodRangeLabel(settings, cur.period) + ')</span>' : '';
    var head = cur
      ? curLabel + '<span class="ts-main">' + Common.escapeHtml(cur.classId) + ' <em>' + Common.escapeHtml(cur.subject || '') + '</em></span>' +
        '<span class="ts-sub">남은 시간 ' + Common.minutesLeft(settings, cur.period, now) + '분</span>'
      : next
        ? '<span class="ts-live ts-next">다음 · ' + next.period + '교시 (' + Common.periodRangeLabel(settings, next.period) + ')</span><span class="ts-main">' + Common.escapeHtml(next.classId) + ' <em>' + Common.escapeHtml(next.subject || '') + '</em></span>'
        : '<span class="ts-main">' + (mine.length ? '오늘 수업이 끝났어요' : '오늘은 수업이 없어요') + '</span>';
    strip.innerHTML = head + '<span class="ts-count">오늘 ' + mine.length + '시간</span>';
    strip.classList.remove('hidden');
  }

  // ===== 일일 보기: 같은 표에서 고른 요일 열만 보여 준다 (칸 클릭·교체 기능은 그대로) =====
  function applyStaffViewMode(head, body, week) {
    document.querySelectorAll('[data-staff-view]').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-staff-view') === staffViewMode);
      b.setAttribute('aria-pressed', String(b.getAttribute('data-staff-view') === staffViewMode));
    });
    var tabs = document.getElementById('staff-day-tabs');
    var table = head && head.closest('table');
    var isDay = staffViewMode === 'day';
    if (table) table.classList.toggle('day-only', isDay);
    if (tabs) tabs.classList.toggle('hidden', !isDay);
    var rows = [head].concat(Array.prototype.slice.call(body.rows));
    if (!isDay) {
      rows.forEach(function (tr) { Array.prototype.forEach.call(tr.cells, function (c) { c.classList.remove('col-hidden'); }); });
      return;
    }
    var todayStr = Shared.formatDateYMD(new Date());
    if (staffDayIdx === null) {
      var ti = week.findIndex(function (w) { return w.dateStr === todayStr; });
      staffDayIdx = ti >= 0 ? ti : 0;
    }
    rows.forEach(function (tr) {
      Array.prototype.forEach.call(tr.cells, function (c, ci) {
        c.classList.toggle('col-hidden', ci > 0 && ci - 1 !== staffDayIdx);
      });
    });
    // 요일 탭: 교체할 수업을 골랐으면 요일마다 바꿀 수 있는 칸 수를 함께 보여 준다
    tabs.innerHTML = week.map(function (w, i) {
      var cnt = 0;
      if (pickedSource) {
        Array.prototype.forEach.call(body.rows, function (tr) {
          var td = tr.cells[i + 1];
          if (td && td.querySelector('.cell-swappable, .cell-swappable-diff')) cnt++;
        });
      }
      return '<button type="button" role="tab" class="day-tab' + (i === staffDayIdx ? ' active' : '') + (w.dateStr === todayStr ? ' today' : '') +
        '" data-staff-day="' + i + '" aria-selected="' + (i === staffDayIdx) + '">' +
        '<span class="day-tab-dow">' + w.dayOfWeek + '</span><span class="day-tab-date">' + w.shortDate + '</span>' +
        (cnt ? '<span class="day-tab-count">교체 ' + cnt + '</span>' : '') + '</button>';
    }).join('');
    tabs.querySelectorAll('[data-staff-day]').forEach(function (b) {
      b.addEventListener('click', function () {
        staffDayIdx = Number(b.getAttribute('data-staff-day'));
        applyStaffViewMode(head, body, week);
      });
    });
  }

  // ===== 하루 전체 결강: 그날 수업을 불러와 교시별 보강·자습 교사를 정해 한꺼번에 신청 =====
  function clearDayoff() {
    var rows = document.getElementById('dayoff-rows');
    if (rows) rows.innerHTML = '';
    document.getElementById('dayoff-table').classList.add('hidden');
    document.getElementById('dayoff-actions').classList.add('hidden');
    document.getElementById('dayoff-msg').textContent = '';
  }

  function handleDayoffLoad() {
    if (!state) return;
    clearDayoff();
    var tid = document.getElementById('dayoff-teacher').value;
    var date = document.getElementById('dayoff-date').value;
    var msg = document.getElementById('dayoff-msg');
    if (!date) { Common.showToast('날짜를 고르세요.', 'warn'); return; }
    var holiday = Shared.getHolidayName(date, state.settings);
    if (holiday) { msg.textContent = date + '은(는) ' + holiday + '입니다. 수업이 없습니다.'; return; }
    var dayCells = Shared.computeDayCells(state, date);
    var lessons = Object.keys(dayCells).map(function (k) { return dayCells[k]; })
      .filter(function (c) { return c && c.teacherId === tid; })
      .sort(function (a, b) { return a.period - b.period; });
    if (!lessons.length) { msg.textContent = teacherName(tid) + ' 선생님은 ' + date + '에 수업이 없습니다.'; return; }

    var byDate = {};
    byDate[date] = dayCells;
    var busyIdx = Core.buildTeacherBusyIndex(byDate);
    var rowsHtml = lessons.map(function (c) {
      var cands = Core.findSubstituteForSlot(state, date, c.period, c.classId, c.baseSubject || c.subject, busyIdx, [tid]) || [];
      var opts = cands.length
        ? cands.map(function (cd) {
          return '<option value="' + cd.teacherId + '">' + Common.escapeHtml(cd.teacherName + ' (' + cd.subject + ' · ' + cd.priorityLabel + ')') + '</option>';
        }).join('')
        : '<option value="">비어 있는 교사 없음</option>';
      return '<tr data-period="' + c.period + '" data-class="' + Common.escapeHtml(c.classId) + '" data-assign="' + Common.escapeHtml(c.assignId || '') + '">' +
        '<td>' + c.period + '교시</td><td>' + Common.escapeHtml(c.classId) + '</td><td>' + Common.escapeHtml(c.subject || '') + '</td>' +
        '<td><select class="select" data-dayoff-type><option value="sub">보강</option><option value="study">자습 감독</option><option value="skip">신청 안 함</option></select></td>' +
        '<td><select class="select" data-dayoff-teacher>' + opts + '</select></td></tr>';
    }).join('');
    document.getElementById('dayoff-rows').innerHTML = rowsHtml;
    document.getElementById('dayoff-table').classList.remove('hidden');
    document.getElementById('dayoff-actions').classList.remove('hidden');
    msg.textContent = teacherName(tid) + ' 선생님 ' + date + ' 수업 ' + lessons.length + '시간. 교시마다 맡을 교사를 확인하고 [모두 신청]을 누르세요. (추천: 같은 교과 → 같은 학년 담임 → 빈 교사, 이번 주 보강이 적은 순)';
  }

  async function handleDayoffSubmit() {
    var tid = document.getElementById('dayoff-teacher').value;
    var date = document.getElementById('dayoff-date').value;
    var reasonType = document.getElementById('dayoff-reason-type').value;
    var reason = document.getElementById('dayoff-reason').value.trim() || '하루 전체 결강';
    var rows = Array.prototype.slice.call(document.querySelectorAll('#dayoff-rows tr'));
    var todo = rows.map(function (tr) {
      return {
        period: Number(tr.getAttribute('data-period')),
        classId: tr.getAttribute('data-class'),
        assignId: tr.getAttribute('data-assign'),
        type: tr.querySelector('[data-dayoff-type]').value,
        partnerId: tr.querySelector('[data-dayoff-teacher]').value
      };
    }).filter(function (r) { return r.type !== 'skip'; });
    var missing = todo.filter(function (r) { return !r.partnerId; });
    if (missing.length) {
      Common.showToast(missing.map(function (r) { return r.period + '교시'; }).join(', ') + '에 맡을 교사가 없습니다. [신청 안 함]으로 바꾸거나 관리자와 상의하세요.', 'warn');
      return;
    }
    if (!todo.length) { Common.showToast('신청할 교시가 없습니다.', 'info'); return; }

    var made = [];
    var failed = [];
    for (var i = 0; i < todo.length; i++) {
      var r = todo[i];
      var partner = (state.teachers || []).find(function (t) { return t.id === r.partnerId; });
      var res = await server.mutateChange({
        action: 'request',
        change: {
          type: r.type,
          reasonType: reasonType,
          reason: reason,
          requesterId: tid,
          partnerId: r.partnerId,
          items: [{
            date: date,
            period: r.period,
            classId: r.classId,
            assignId: r.type === 'study' ? 'STUDY' : (r.assignId || 'SUB'),
            teacherId: r.partnerId,
            subject: r.type === 'study' ? '자습' : ((partner ? partner.subject : '') + '(보강)')
          }]
        }
      });
      if (res.ok) {
        state = res.data;
        made.push(res.change);
      } else {
        failed.push(r.period + '교시: ' + (res.error || '실패'));
      }
    }
    renderAll();
    if (made.length) {
      clearDayoff();
      showRequestNotice(made);
    }
    if (failed.length) {
      document.getElementById('dayoff-msg').textContent = '신청하지 못한 교시 — ' + failed.join(' / ');
      Common.showToast(made.length + '건 신청, ' + failed.length + '건 실패. 아래 안내를 확인하세요.', 'warn');
    } else {
      Common.showToast(made.length + '개 교시를 한꺼번에 신청했습니다.', 'success');
    }
  }

  // ===== 교체 신청 직후 상대 교사 알림 문구 =====
  function buildRequestNoticeText(ch) {
    if (!ch) return '';
    var typeMap = { swap: '수업 교체', sub: '보강', study: '자습 감독', pull: '수업 당김' };
    var first = (ch.items && ch.items[0]) || {};
    var when = (first.date || '').slice(5).replace('-', '/') + ' ' + (first.period || '') + '교시(' + (first.classId || '') + ')';
    var due = '';
    if (ch.expiresAt) {
      // 만료 시각을 한국 시간 '12/16 11:05'로 (expiresAt은 UTC ISO)
      var k = new Date(new Date(ch.expiresAt).getTime() + 9 * 3600000).toISOString();
      due = Number(k.slice(5, 7)) + '/' + Number(k.slice(8, 10)) + ' ' + k.slice(11, 16);
    }
    var label = typeMap[ch.type] || '변경';
    var appUrl = window.location.href.split('#')[0];
    return '[시간표 ' + label + ' 요청] ' + teacherName(ch.partnerId) + ' 선생님, ' +
      teacherName(ch.requesterId) + ' 선생님이 ' + when + ' ' + label + ' 요청을 보냈습니다. ' +
      (due ? due + '까지 ' : '') + '앱에서 수락해 주세요(지나면 자동 반려). ' + appUrl;
  }

  function showRequestNotice(chOrList) {
    var box = document.getElementById('request-notice');
    var ta = document.getElementById('request-notice-text');
    var list = (Array.isArray(chOrList) ? chOrList : [chOrList]).filter(function (c) { return c && c.partnerId; });
    if (!box || !ta || !list.length) return;
    ta.value = list.map(buildRequestNoticeText).join('\n\n');
    box.classList.remove('hidden');
  }

  // ===== F1: 교육과정 편제 입력 및 검증 =====
  function getActiveCurriculumRows() {
    if (Array.isArray(pendingCurriculum)) return pendingCurriculum;
    return (state && Array.isArray(state.curriculum)) ? state.curriculum : [];
  }

  // ①편제표: '기간별 시간표 필요 N건' 옆에 원인 설명과 17주 조합 도우미 진입 버튼 (개발 지침 4장)
  function step1Tt17Cause(rows, grade, semester) {
    if (typeof TT17 === 'undefined') return '';
    var tr = TT17.rowsFromCurriculum(rows, grade, semester);
    var cut = tr.filter(function (r) { return r.kind === '교과' && TT17.isOneWeekCut(Number(r.hours)); });
    var hak = tr.filter(function (r) { return r.kind === '학자시'; }).reduce(function (a, r) { return a + Number(r.hours); }, 0);
    var other = tr.filter(function (r) { return Number(r.hours) % 17 !== 0 && (r.kind === '교과' || r.kind === '학자시' || r.kind === '고정 활동') && !(r.kind === '교과' && TT17.isOneWeekCut(Number(r.hours))); });
    var crH = tr.filter(function (r) { return r.kind === '창체' || r.kind === '동아리'; }).reduce(function (a, r) { return a + Number(r.hours); }, 0);
    var txt = cut.length
      ? '원인: ' + (hak ? '학교자율시간 ' + hak + '시간을 만들려고 ' : '') + '교과 ' + cut.length + '과목(' + cut.map(function (r) { return r.name; }).join('·') + ')을 1주씩 줄임' +
        ' → 주당 칸을 올림하면 학기 중 ' + cut.reduce(function (a, r) { return a + Number(r.hours) / 16; }, 0) + '번만 자리를 비켜 주면 됩니다.'
      : '';
    if (other.length) txt += (txt ? ' ' : '원인: ') + other.map(function (r) { return r.name + ' ' + r.hours + '(' + TT17.cause(r.hours) + ')'; }).join(', ');
    if (crH % 17 !== 0) txt += (txt ? ' ' : '') + '창체(동아리 포함) ' + crH + '시간은 창체 칸과 교체로 맞춥니다.';
    return '<div style="font-size:0.82rem;color:var(--muted);font-weight:400;margin-top:4px;">' + Common.escapeHtml(txt) + '</div>' +
      '<button type="button" class="btn btn-sm btn-secondary" style="margin-top:4px;" data-tt17-open-gs="' + grade + '-' + semester + '">조합 도우미 열기</button>';
  }

  function renderCurriculumPanel() {
    var summaryBody = document.getElementById('curriculum-summary-tbody');
    var previewBody = document.getElementById('curriculum-preview-tbody');
    var errBox = document.getElementById('curriculum-audit-errors-box');
    var errList = document.getElementById('curriculum-audit-errors-list');
    var warnBox = document.getElementById('curriculum-warnings-box');
    var warnList = document.getElementById('curriculum-warnings-list');
    var colMapBox = document.getElementById('curriculum-colmap-box');
    var colMapHead = document.getElementById('curriculum-colmap-head');
    var colMapBody = document.getElementById('curriculum-colmap-body');
    var badge = document.getElementById('curriculum-status-badge');
    if (!summaryBody || !previewBody || !Excel) return;

    var rows = getActiveCurriculumRows();
    var isUnsaved = Array.isArray(pendingCurriculum);
    if (badge) {
      badge.textContent = (isUnsaved ? '미저장 미리보기: ' : '저장된 편제: ') + rows.length + '건';
    }

    if (!rows.length) {
      summaryBody.innerHTML = '<tr><td colspan="7" class="muted">편제 데이터가 없습니다. CSV/엑셀/HWPX를 올리거나 한글·엑셀 표를 붙여넣으세요.</td></tr>';
      previewBody.innerHTML = '<tr><td colspan="9" class="muted">미리보기 데이터가 없습니다.</td></tr>';
      if (errBox) errBox.classList.add('hidden');
      if (warnBox) warnBox.classList.add('hidden');
      if (colMapBox) colMapBox.classList.add('hidden');
      return;
    }

    var validation = Excel.validateCurriculum(rows);
    summaryBody.innerHTML = validation.semesters.map(function (s) {
      var warnCnt = s.nonDivisibleItems.length;
      var statusHtml = s.hasAuditError
        ? '<span style="color:#b91c1c;font-weight:700;">검산 오류 (A/B/C 불일치)</span>'
        : (s.is561Ok
          ? (warnCnt > 0
            ? '<span style="color:#b45309;font-weight:700;">합계 정상 (기간별 시간표 필요 ' + warnCnt + '건)</span>' + step1Tt17Cause(rows, s.grade, s.semester)
            : '<span style="color:#15803d;font-weight:700;">정상</span>')
          : '<span style="color:#b91c1c;font-weight:700;">시수 불일치 (기준 561 / 33)</span>');
      return '<tr>' +
        '<td>' + s.grade + '학년</td>' +
        '<td>' + s.semester + '학기</td>' +
        '<td>' + s.subjectCount + '과목</td>' +
        '<td><strong>' + s.totalSemesterHours + '</strong>시간</td>' +
        '<td><strong>' + s.totalWeeklyHours + '</strong>시간</td>' +
        '<td>' + (warnCnt > 0 ? warnCnt + '건' : '0건') + '</td>' +
        '<td>' + statusHtml + '</td>' +
        '</tr>';
    }).join('');
    summaryBody.querySelectorAll('[data-tt17-open-gs]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var gs = btn.getAttribute('data-tt17-open-gs').split('-');
        var t2 = document.querySelector('[data-wizard-tab="2"]');
        if (!t2 || t2.disabled) { Common.showToast('1단계를 반영(확정)한 뒤 2단계에서 조합 도우미를 열 수 있습니다.', 'info'); return; }
        t2.click();
        var gSel = document.getElementById('plan-grade-select');
        var sSel = document.getElementById('plan-semester-select');
        if (gSel) gSel.value = gs[0];
        if (sSel) sSel.value = gs[1];
        tt17Open(Number(gs[0]), Number(gs[1]));
      });
    });

    if (colMapBox && colMapHead && colMapBody) {
      var cmap = validation.columnMapping || [];
      if (cmap.length > 0) {
        colMapBox.classList.remove('hidden');
        colMapHead.innerHTML = cmap.map(function (m) {
          return '<th>' + m.colIndex + '번 (' + Common.escapeHtml(m.header) + ')</th>';
        }).join('');
        colMapBody.innerHTML = cmap.map(function (m) {
          return '<td>' + Common.escapeHtml(m.mappedLabel) + '</td>';
        }).join('');
      } else {
        colMapBox.classList.add('hidden');
      }
    }

    if (errBox && errList) {
      if (validation.auditErrors && validation.auditErrors.length > 0) {
        errBox.classList.remove('hidden');
        errList.innerHTML = validation.auditErrors.map(function (msg) {
          return '<li>' + Common.escapeHtml(msg) + '</li>';
        }).join('');
      } else {
        errBox.classList.add('hidden');
        errList.innerHTML = '';
      }
    }

    if (warnBox && warnList) {
      if (validation.warnings.length > 0) {
        warnBox.classList.remove('hidden');
        warnList.innerHTML = validation.warnings.map(function (w) {
          return '<li>' + Common.escapeHtml(
            w.grade + '학년 ' + w.semester + '학기 [' + w.category + '] ' + w.subject +
            ' — 학기 ' + w.semesterHours + '시간 (주 ' + w.weeklyHours + '시간) : ' + w.warningReason
          ) + '</li>';
        }).join('');
      } else {
        warnBox.classList.add('hidden');
        warnList.innerHTML = '';
      }
    }

    var CREATIVE_SUBS = ['자율·자치', '동아리', '스포츠클럽', '진로'];
    previewBody.innerHTML = rows.map(function (r, idx) {
      var isCreativeSub = r.category === '창체' && CREATIVE_SUBS.indexOf(r.subject) !== -1;
      var nonDiv = !isCreativeSub && (Number(r.semesterHours) || 0) % 17 !== 0;
      var trStyle = nonDiv ? ' style="background:#fef3c7;"' : '';
      return '<tr data-cur-idx="' + idx + '"' + trStyle + '>' +
        '<td><input type="number" min="1" max="3" class="input" style="width:48px;" data-cur-field="grade" value="' + Common.escapeHtml(r.grade) + '" /></td>' +
        '<td><input type="number" min="1" max="2" class="input" style="width:48px;" data-cur-field="semester" value="' + Common.escapeHtml(r.semester) + '" /></td>' +
        '<td><select class="select" data-cur-field="category">' +
          ['교과', '창체', '자유학기', '학교자율'].map(function (catOpt) {
            return '<option value="' + catOpt + '"' + (r.category === catOpt ? ' selected' : '') + '>' + catOpt + '</option>';
          }).join('') +
        '</select></td>' +
        '<td><input type="text" class="input" style="width:120px;" data-cur-field="subject" value="' + Common.escapeHtml(r.subject) + '" /></td>' +
        '<td><input type="number" min="0" max="300" class="input" style="width:64px;" data-cur-field="semesterHours" value="' + Common.escapeHtml(r.semesterHours) + '" /></td>' +
        '<td>' + Math.round((Number(r.semesterHours) || 0) / 17) + '시간' +
          (nonDiv ? ' <span class="muted" style="font-size:0.75rem;">(÷17=' + Common.escapeHtml(r.weeklyHours) + ')</span> ⚠' : '') + '</td>' +
        '<td><input type="text" class="input" style="width:80px;" data-cur-field="department" value="' + Common.escapeHtml(r.department || '') + '" /></td>' +
        '<td><input type="text" class="input" style="width:140px;" data-cur-field="note" value="' + Common.escapeHtml(r.note || '') + '" /></td>' +
        '<td><button type="button" class="btn btn-sm btn-danger" data-cur-del="' + idx + '">삭제</button></td>' +
        '</tr>';
    }).join('');
  }

  function ensurePendingCurriculumClone() {
    if (!Array.isArray(pendingCurriculum)) {
      pendingCurriculum = Shared.clone((state && state.curriculum) || []);
    }
    return pendingCurriculum;
  }

  function handleCurriculumPreviewEdit(e) {
    var target = e.target;
    var field = target && target.getAttribute('data-cur-field');
    if (!field) return;
    var tr = target.closest('tr[data-cur-idx]');
    if (!tr) return;
    var idx = Number(tr.getAttribute('data-cur-idx'));
    var list = ensurePendingCurriculumClone();
    if (!list[idx]) return;

    if (field === 'grade' || field === 'semester') {
      list[idx][field] = Number(target.value) || 1;
    } else if (field === 'semesterHours') {
      var semH = Math.max(0, Number(target.value) || 0);
      list[idx].semesterHours = semH;
      list[idx].weeklyHours = Math.round((semH / 17) * 100) / 100;
    } else {
      list[idx][field] = target.value;
    }
    renderCurriculumPanel();
    renderDemandPanel();
  }

  function handleCurriculumPreviewClick(e) {
    var btn = e.target && e.target.closest('button[data-cur-del]');
    if (!btn) return;
    var idx = Number(btn.getAttribute('data-cur-del'));
    var list = ensurePendingCurriculumClone();
    if (idx >= 0 && idx < list.length) {
      list.splice(idx, 1);
      renderCurriculumPanel();
      renderDemandPanel();
    }
  }

  function handleDownloadCurriculumTemplate() {
    if (!Excel) return;
    var blob = Excel.buildCurriculumTemplateXlsxBlob();
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '교육과정_편제_양식.xlsx';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    Common.showToast('교육과정 편제 양식(.xlsx)을 다운로드했습니다.', 'success');
  }

  async function handleUploadCurriculumFile(e) {
    var file = e.target && e.target.files && e.target.files[0];
    if (!file || !Excel) return;
    try {
      var parsed = [];
      if (/\.hwpx$/i.test(file.name)) {
        var abHwpx = await file.arrayBuffer();
        var hwpxRes = await Excel.parseCurriculumFromHwpxBuffer(new Uint8Array(abHwpx));
        var ta = document.getElementById('curriculum-paste-input');
        if (ta && hwpxRes.tsvText) ta.value = hwpxRes.tsvText;
        parsed = hwpxRes.items || [];
        if (!parsed.length) {
          Common.showToast(
            'HWPX 표 ' + hwpxRes.tableCount + '개를 추출해 위 입력창에 채웠으나 자동 인식된 편제 행이 없습니다. 표 내용을 확인한 뒤 [붙여넣기 파싱 및 검증]을 누르세요.',
            'warn'
          );
          return;
        }
      } else if (/\.xlsx$/i.test(file.name)) {
        var ab = await file.arrayBuffer();
        var rawRows = await Excel.parseRowsFromBuffer(new Uint8Array(ab), file.name);
        var objs = Excel.rowsToObjects(rawRows);
        parsed = Excel.parseCurriculumRowObjs(objs);
      } else {
        var text = await file.text();
        parsed = Excel.parseCurriculumText(text);
      }
      if (!parsed.length) {
        Common.showToast('편제 데이터를 읽지 못했습니다. 헤더(학년, 학기, 구분, 과목, 학기시수...)를 확인하세요.', 'warn');
        return;
      }
      pendingCurriculum = parsed;
      renderCurriculumPanel();
      Common.showToast('편제 ' + parsed.length + '건을 불러왔습니다. 검증 결과를 확인한 뒤 [검증된 편제 저장]을 누르세요.', 'success');
    } catch (err) {
      Common.showToast('편제 파일 파싱 오류: ' + err.message, 'error');
    } finally {
      e.target.value = '';
    }
  }

  function handleParseCurriculumPaste() {
    if (!Excel) return;
    var ta = document.getElementById('curriculum-paste-input');
    var rawText = ta ? ta.value : '';
    if (!rawText || !rawText.trim()) {
      Common.showToast('붙여넣을 편제 표 텍스트를 입력하세요.', 'warn');
      return;
    }
    var parsed = Excel.parseCurriculumText(rawText);
    if (!parsed.length) {
      Common.showToast('유효한 편제 행을 찾지 못했습니다. 첫 줄 헤더(학년, 학기, 구분, 과목, 학기시수...)를 포함해 주세요.', 'warn');
      return;
    }
    pendingCurriculum = parsed;
    renderCurriculumPanel();
    Common.showToast('붙여넣기 파싱 완료 (' + parsed.length + '건). 검증 결과를 확인한 뒤 저장하세요.', 'success');
  }

  async function handleSaveCurriculum() {
    var rows = getActiveCurriculumRows();
    if (!rows.length) {
      Common.showToast('저장할 편제 데이터가 없습니다.', 'warn');
      return;
    }
    var res = await server.saveCurriculum(rows);
    if (!res.ok) {
      Common.showToast(res.error || '편제 저장 실패', 'error');
      return;
    }
    pendingCurriculum = null;
    state = res.data;
    renderAll();
    Common.showToast('교육과정 편제(' + (state.curriculum || []).length + '건)를 저장했습니다.', 'success');
  }

  async function handleApplyCurriculumToMaster() {
    var curRows = getActiveCurriculumRows();
    if (!curRows.length) {
      Common.showToast('먼저 교육과정 편제를 입력하거나 불러오세요.', 'warn');
      return;
    }
    var val = Excel.validateCurriculum(curRows);
    if (val.auditErrors && val.auditErrors.length > 0) {
      Common.showToast('편제 검산 오류가 있어 반영할 수 없습니다. (' + val.auditErrors[0] + ')', 'error');
      return;
    }
    if (!val.summary.all561Ok) {
      Common.showToast('학기 합계 561시간(주 33시간)이 맞지 않는 학기가 있습니다. 검증 표를 확인하세요.', 'warn');
      return;
    }

    if (typeof server.rollbackFromStep === 'function') {
      var rbRes = await server.rollbackFromStep(1, '편제 재반영으로 인한 뒤 단계 백업 및 초기화');
      if (rbRes.ok && rbRes.warning) {
        var rbWarnEl = document.getElementById('workflow-rollback-warning');
        if (rbWarnEl) {
          rbWarnEl.classList.remove('hidden');
          rbWarnEl.textContent = '⚠ ' + rbRes.warning;
        }
        Common.showToast(rbRes.warning, 'warn');
      }
    }

    var saveCurRes = await server.saveCurriculum(curRows);
    if (!saveCurRes.ok) {
      Common.showToast(saveCurRes.error || '편제 저장 실패', 'error');
      return;
    }
    pendingCurriculum = null;

    var f2Inp = readF2Inputs();
    var ccRes = await server.saveClassCounts({
      classCounts: f2Inp.classCounts,
      specialRooms: f2Inp.specialRooms,
      defaultTeacherMaxHours: f2Inp.defaultTeacherMaxHours,
      subjectChoiceMode: f2Inp.subjectChoiceMode
    });
    if (!ccRes.ok) {
      Common.showToast(ccRes.error || '학급 수 저장 실패', 'error');
      return;
    }
    state = ccRes.data;

    if (!Array.isArray(state.assignmentBackups)) state.assignmentBackups = [];
    if ((state.assignments || []).length > 0) {
      state.assignmentBackups.push({
        backedUpAt: new Date().toISOString(),
        reason: '편제 기초자료 재반영',
        items: Shared.clone(state.assignments)
      });
    }
    var generatedAssigns = Core.buildAssignmentsFromCurriculumForSchool(
      curRows,
      f2Inp.semester,
      state.classes,
      state.teachers,
      {
        schoolYear: (state.settings && state.settings.schoolYear) || '2027',
        settings: state.settings,
        gradeFixedSlots: (state.settings && state.settings.gradeFixedSlots) || {},
        existingAssignments: state.assignments || []
      }
    );
    var otherSemAssigns = (state.assignments || []).filter(function (a) {
      return a.semester && Number(a.semester) !== Number(f2Inp.semester);
    });
    var mRes = await server.saveMasterData({
      assignments: otherSemAssigns.concat(generatedAssigns),
      baseTimetable: []
    });
    if (!mRes.ok) {
      Common.showToast(mRes.error || '기초자료 반영 실패', 'error');
      return;
    }
    state = mRes.data;
    renderAll();
    switchTab('master');
    Common.showToast(
      f2Inp.semester + '학기 편제를 기초자료(' + generatedAssigns.length + '개 수업배정)로 자동 반영했습니다. [편제 배정표(.xlsx) 다운로드]로 교사명·고려사항을 작성해 올리세요.',
      'success'
    );
  }

  function handleDownloadAssignTeacherXlsx() {
    if (!state || !Excel) return;
    if (!(state.assignments || []).length) {
      Common.showToast('내려받을 수업배정 데이터가 없습니다.', 'warn');
      return;
    }
    var blob = Excel.buildAssignmentTeacherWorkbookBlob(state);
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '기초자료_교사명_고려사항_작성용.xlsx';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    Common.showToast('교사명·고려사항 작성용 엑셀(.xlsx)을 다운로드했습니다. 교사명과 고려사항만 채워 올려주세요.', 'success');
  }

  async function handleUploadAssignTeacherXlsx(e) {
    var file = e.target && e.target.files && e.target.files[0];
    if (!file || !Excel || !state) return;
    try {
      var ab = await file.arrayBuffer();
      var rawRows = await Excel.parseRowsFromBuffer(new Uint8Array(ab), file.name);
      var objs = Excel.rowsToObjects(rawRows);
      if (!objs.length) {
        Common.showToast('업로드한 파일에서 읽을 수 있는 배정 데이터가 없습니다.', 'warn');
        return;
      }
      var applied = Excel.applyAssignmentTeacherRows(state, objs);
      var res = await server.saveMasterData({
        teachers: applied.teachers,
        assignments: applied.assignments,
        lockedSlots: (state.baseTimetable || []).filter(function (s) { return s.locked; })
      });
      if (!res.ok) {
        Common.showToast(res.error || '편제 배정표 저장 실패', 'error');
        return;
      }
      state = res.data;
      renderAll();
      Common.showToast(
        '교사명·고려사항 반영 완료! (참여 교사 ' + applied.touchedTeacherIds.length + '명 · 배정 갱신 ' + applied.updatedCount + '건)',
        'success'
      );
    } catch (err) {
      Common.showToast('편제 배정표 파싱 오류: ' + err.message, 'error');
    } finally {
      e.target.value = '';
    }
  }

  // ===== F2: 학급 수 입력 · 특별실 설정 · 교과별 수요 계산 =====
  function syncF2InputsFromState() {
    if (!state) return;
    var counts = state.classCounts || { 1: 1, 2: 1, 3: 1 };
    var rooms = Object.assign({}, Shared.DEFAULT_SPECIAL_ROOMS || { '체육': 3, '음악': 1, '미술': 1, '과학': 2, '컴퓨터': 1 }, (state.settings && state.settings.specialRooms) || {});
    var setVal = function (id, val) {
      var el = document.getElementById(id);
      if (el) el.value = val;
    };
    setVal('f2-cls-1', counts[1] != null ? counts[1] : 1);
    setVal('f2-cls-2', counts[2] != null ? counts[2] : 1);
    setVal('f2-cls-3', counts[3] != null ? counts[3] : 1);
    setVal('f2-teacher-max-hours', (state.settings && state.settings.defaultTeacherMaxHours) || 18);
    setVal('f2-room-pe', rooms['체육'] != null ? rooms['체육'] : 3);
    setVal('f2-room-music', rooms['음악'] != null ? rooms['음악'] : 1);
    setVal('f2-room-art', rooms['미술'] != null ? rooms['미술'] : 1);
    setVal('f2-room-sci', rooms['과학'] != null ? rooms['과학'] : 2);
    setVal('f2-room-com', rooms['컴퓨터'] != null ? rooms['컴퓨터'] : 1);
    setVal('f2-subject-choice-mode', (state.settings && state.settings.subjectChoiceMode) || 'class_fixed');
  }

  function readF2Inputs() {
    var numVal = function (id, defVal) {
      var el = document.getElementById(id);
      var n = el ? Number(el.value) : defVal;
      return isFinite(n) && n >= 0 ? n : defVal;
    };
    return {
      classCounts: {
        1: numVal('f2-cls-1', 1),
        2: numVal('f2-cls-2', 1),
        3: numVal('f2-cls-3', 1)
      },
      defaultTeacherMaxHours: Math.max(1, numVal('f2-teacher-max-hours', 18)),
      specialRooms: {
        '체육': numVal('f2-room-pe', 3),
        '음악': numVal('f2-room-music', 1),
        '미술': numVal('f2-room-art', 1),
        '과학': numVal('f2-room-sci', 2),
        '컴퓨터': numVal('f2-room-com', 1)
      },
      semester: numVal('f2-demand-semester', 1),
      grade: (document.getElementById('f2-demand-grade') && document.getElementById('f2-demand-grade').value) || 'all',
      subjectChoiceMode: (document.getElementById('f2-subject-choice-mode') && document.getElementById('f2-subject-choice-mode').value) || 'class_fixed'
    };
  }

  function renderDemandPanel() {
    var tbody = document.getElementById('f2-demand-tbody');
    var badge = document.getElementById('f2-demand-total-badge');
    var warnBox = document.getElementById('f2-special-room-warnings');
    if (!tbody || !Core || !Core.calculateCurriculumDemand) return;

    var curRows = getActiveCurriculumRows();
    if (!curRows.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="muted">편제 데이터가 없습니다. 먼저 1단계에서 편제를 입력/업로드하세요.</td></tr>';
      if (badge) badge.textContent = '총 수요: 0시간 · 필요 교사: 0명';
      if (warnBox) warnBox.classList.add('hidden');
      return;
    }

    var inp = readF2Inputs();
    var res = Core.calculateCurriculumDemand(curRows, inp.classCounts, {
      semester: inp.semester,
      grade: inp.grade,
      defaultTeacherMaxHours: inp.defaultTeacherMaxHours,
      weeklySlotsPerClass: 33,
      specialRooms: inp.specialRooms
    });

    if (badge) {
      badge.textContent = '총 수요: ' + Math.round(res.totalWeeklyHours) + '시간 · 필요 교사: 약 ' + Math.ceil(res.totalNeededTeachers) + '명';
    }

    if (warnBox) {
      if (res.specialRoomWarnings.length > 0) {
        warnBox.classList.remove('hidden');
        warnBox.innerHTML = '<strong>특별실 수용 초과 경고</strong><ul style="margin:6px 0 0 18px;">' +
          res.specialRoomWarnings.map(function (w) { return '<li>' + Common.escapeHtml(w.detail) + '</li>'; }).join('') +
          '</ul>';
      } else {
        warnBox.classList.add('hidden');
        warnBox.innerHTML = '';
      }
    }

    if (!res.bySubject.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="muted">선택한 학기/학년의 수요 데이터가 없습니다.</td></tr>';
      return;
    }

    tbody.innerHTML = res.bySubject.map(function (row) {
      return '<tr>' +
        '<td>' + Common.escapeHtml(row.category) + '</td>' +
        '<td><strong>' + Common.escapeHtml(row.subject) + '</strong></td>' +
        '<td>' + Common.escapeHtml(row.department) + '</td>' +
        '<td><strong>' + Math.round(row.totalHours) + '</strong>시간</td>' +
        '<td>약 ' + Math.ceil(row.neededTeachers) + '명</td>' +
        '</tr>';
    }).join('');
  }

  async function handleSaveClassCounts() {
    var inp = readF2Inputs();
    var res = await server.saveClassCounts({
      classCounts: inp.classCounts,
      specialRooms: inp.specialRooms,
      defaultTeacherMaxHours: inp.defaultTeacherMaxHours,
      subjectChoiceMode: inp.subjectChoiceMode
    });
    if (!res.ok) {
      Common.showToast(res.error || '학급 수 저장 실패', 'error');
      return;
    }
    state = res.data;
    var syncWarnBox = document.getElementById('f2-class-sync-warnings');
    if (syncWarnBox) {
      if (res.warnings && res.warnings.length > 0) {
        syncWarnBox.classList.remove('hidden');
        syncWarnBox.innerHTML = '<strong>학급 축소 비활성 안내</strong><ul style="margin:6px 0 0 18px;">' +
          res.warnings.map(function (w) { return '<li>' + Common.escapeHtml(w) + '</li>'; }).join('') +
          '</ul>';
      } else {
        syncWarnBox.classList.add('hidden');
        syncWarnBox.innerHTML = '';
      }
    }
    renderAll();
    Common.showToast('학급 수(1학년 ' + inp.classCounts[1] + ' / 2학년 ' + inp.classCounts[2] + ' / 3학년 ' + inp.classCounts[3] + ') 및 특별실 설정을 저장했습니다.', 'success');
  }

  // ===== 추가기능 1단계: 창체 고정 칸 & 요일별 교시 정합성 =====
  function renderFixedSlotsPanel() {
    if (!state) return;
    var dp = (state.settings && state.settings.dayPeriods) || Core.DEFAULT_DAY_PERIODS;
    var setN = function (id, v) { var el = document.getElementById(id); if (el) el.value = v; };
    setN('dp-mon', dp['월'] || 7);
    setN('dp-tue', dp['화'] || 7);
    setN('dp-wed', dp['수'] || 6);
    setN('dp-thu', dp['목'] || 7);
    setN('dp-fri', dp['금'] || 6);

    var fixed = state.fixedSlots || Shared.DEFAULT_FIXED_SLOTS || [];
    var sumEl = document.getElementById('fixed-slots-summary');
    if (sumEl) {
      var sumDp = (Number(dp['월']) || 0) + (Number(dp['화']) || 0) + (Number(dp['수']) || 0) + (Number(dp['목']) || 0) + (Number(dp['금']) || 0);
      sumEl.textContent = '주간 총 교시: ' + sumDp + '칸 · 고정 칸: ' + fixed.map(function (f) { return f.dayOfWeek + f.period + '(' + f.content + ')'; }).join(', ');
    }

    var warnEl = document.getElementById('fixed-slots-warnings');
    if (warnEl && Shared.validateFixedSlotsWithDayPeriods) {
      var warns = Shared.validateFixedSlotsWithDayPeriods(fixed, dp);
      var curRows = getActiveCurriculumRows();
      if (curRows.length && Shared.validateCreativeFixedBalance) {
        [1, 2, 3].forEach(function (g) {
          [1, 2].forEach(function (s) {
            var gfc = state.settings && state.settings.gradeFixedSlots && state.settings.gradeFixedSlots[g + '-' + s];
            var bal = Shared.validateCreativeFixedBalance(curRows, fixed, g, s, gfc ? gfc.creativeSlots : undefined);
            if (bal && bal.warning) warns.push(bal.warning);
          });
        });
      }
      if (warns.length > 0) {
        warnEl.classList.remove('hidden');
        warnEl.innerHTML = warns.map(function (w) { return '<div>⚠ ' + Common.escapeHtml(w) + '</div>'; }).join('');
      } else {
        warnEl.classList.add('hidden');
        warnEl.innerHTML = '';
      }
    }
  }

  function handlePresetWed7() {
    var setN = function (id, v) { var el = document.getElementById(id); if (el) el.value = v; };
    setN('dp-mon', 7);
    setN('dp-tue', 7);
    setN('dp-wed', 7);
    setN('dp-thu', 6);
    setN('dp-fri', 6);
    var chk = document.getElementById('chk-apply-fixed-slots');
    if (chk) chk.checked = true;
    Common.showToast('수요일 7교시(월7·화7·수7·목6·금6 = 33칸)로 프리셋을 적용했습니다. [고정 칸·교시 저장]을 누르세요.', 'info');
  }

  async function handleSaveFixedSlots() {
    var getN = function (id, def) {
      var el = document.getElementById(id);
      return el ? (Number(el.value) || def) : def;
    };
    var dp = {
      '월': getN('dp-mon', 7),
      '화': getN('dp-tue', 7),
      '수': getN('dp-wed', 7),
      '목': getN('dp-thu', 6),
      '금': getN('dp-fri', 6)
    };
    var fixed = (state && state.fixedSlots && state.fixedSlots.length)
      ? state.fixedSlots
      : Shared.clone(Shared.DEFAULT_FIXED_SLOTS);
    var res = await server.saveFixedSlots(fixed, dp);
    if (!res.ok) {
      Common.showToast(res.error || '고정 칸 저장 실패', 'error');
      return;
    }
    state = res.data;
    renderAll();
    if (res.warnings && res.warnings.length) {
      Common.showToast('고정 칸·교시 저장 완료 (경고 ' + res.warnings.length + '건 확인 필요)', 'warn');
    } else {
      Common.showToast('고정 칸(수 6·7 창체) 및 요일별 교시를 저장했습니다.', 'success');
    }
  }

  function getWorkflowValidationChecks() {
    var checks = {};
    if (!state) return checks;
    var hasCur = Array.isArray(state.curriculum) && state.curriculum.length > 0;
    checks[1] = { ok: hasCur, reason: hasCur ? '' : '편제 데이터가 없습니다.' };
    if (Core.validateSchoolTotalVolume) {
      var vol = Core.validateSchoolTotalVolume(state);
      checks[7] = {
        ok: Boolean(vol.ok),
        reason: vol.ok ? '' : ((vol.causeMessages && vol.causeMessages[0]) || '학교 총량 검증(학급당 33칸)·빠짐/겹침 불일치')
      };
    }
    var hasBase = Array.isArray(state.baseTimetable) && state.baseTimetable.length > 0;
    checks[8] = { ok: hasBase, reason: hasBase ? '' : '생성된 기초 시간표가 없습니다.' };
    return checks;
  }

  function openConfirmActionModal(title, message, onConfirm) {
    var modal = document.getElementById('confirm-action-modal');
    var tEl = document.getElementById('confirm-action-title');
    var mEl = document.getElementById('confirm-action-message');
    if (!modal) {
      if (typeof onConfirm === 'function') onConfirm();
      return;
    }
    if (tEl) tEl.textContent = title || '작업 확인';
    if (mEl) mEl.textContent = message || '계속 진행할까요?';
    pendingConfirmCallback = onConfirm;
    modal.classList.remove('hidden');
  }

  var editingTcDraft = null;
  var pendingTcMergeFiles = [];
  var lastTcMergePreview = null;

  function renderTeacherConstraintsCard() {
    var tbody = document.getElementById('tc-summary-body');
    var warnBox = document.getElementById('tc-warnings-box');
    var modeSel = document.getElementById('tc-merge-mode');
    var rbBtn = document.getElementById('btn-tc-rollback');
    if (!tbody || !state || typeof TC === 'undefined') return;
    if (modeSel) modeSel.value = (state.settings && state.settings.constraintMergeMode) || 'latest';
    if (rbBtn) rbBtn.classList.toggle('hidden', !(Array.isArray(state.tcBackups) && state.tcBackups.length > 0));

    var dp = (state.settings && state.settings.dayPeriods) || { '월': 7, '화': 7, '수': 6, '목': 7, '금': 6 };
    var teachers = (state.teachers || []).filter(function (t) { return t && t.isActive !== false; });
    var warns = TC.validate(teachers, state.assignments || [], dp);
    if (warnBox) {
      warnBox.innerHTML = warns.length
        ? warns.map(function (w) { return '<span class="badge badge-warn" style="margin:2px 4px 2px 0;">' + Common.escapeHtml(w.message) + '</span>'; }).join('')
        : '<span class="muted">가용 시수 부족 또는 중복 고정 수업 경고가 없습니다.</span>';
    }

    tbody.innerHTML = teachers.map(function (rawT) {
      var origIdx = (state.teachers || []).indexOf(rawT);
      var t = TC.normalizeTeacher(rawT);
      var unavailTxt = t.unavailableSlots.length ? t.unavailableSlots.join(', ') : '-';
      var pinTxt = t.pinnedSlots.length
        ? t.pinnedSlots.map(function (p) { return p.day + p.period + '(' + (p.classId || '') + ' ' + (p.subject || '') + ')'; }).join(', ')
        : '-';
      var latestBy = '';
      var latestAt = '';
      Object.keys(t.constraintMeta || {}).forEach(function (k) {
        var m = t.constraintMeta[k];
        if (m && m.at && m.at >= latestAt) { latestAt = m.at; latestBy = m.by || ''; }
      });
      var srcBadge = latestBy ? ('<span class="badge badge-muted">' + Common.escapeHtml(latestBy) + '</span>') : '<span class="muted">-</span>';
      return '<tr>' +
        '<td><strong>' + Common.escapeHtml(t.name) + '</strong></td>' +
        '<td>' + Common.escapeHtml(unavailTxt) + '</td>' +
        '<td>' + Common.escapeHtml(pinTxt) + '</td>' +
        '<td class="muted" style="font-size:0.82rem;">' + Common.escapeHtml(t.constraintMemo || '-') + '</td>' +
        '<td>' + srcBadge + '</td>' +
        '<td><button type="button" class="btn btn-sm" data-tc-edit="' + origIdx + '">제약 편집</button></td>' +
        '</tr>';
    }).join('') || '<tr><td colspan="6" class="muted">등록된 교사가 없습니다.</td></tr>';

    tbody.querySelectorAll('[data-tc-edit]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        openUnavailMatrixModal(Number(btn.getAttribute('data-tc-edit')));
      });
    });
  }

  function getSelectedPinClassAndSubject() {
    var sel = document.getElementById('tc-pin-class');
    var cust = document.getElementById('tc-pin-class-custom');
    var subInp = document.getElementById('tc-pin-subject');
    var classId = '';
    if (sel) {
      classId = sel.value === '__CUSTOM__' ? (cust ? cust.value.trim() : '') : sel.value;
    }
    var subject = subInp ? subInp.value.trim() : '';
    return { classId: classId, subject: subject };
  }

  function renderUnavailMatrixModalGrid() {
    var tbl = document.getElementById('unavail-matrix-table');
    var availLine = document.getElementById('tc-modal-avail-line');
    if (!tbl || !editingTcDraft || typeof TC === 'undefined') return;
    var days = TC.DAYS;
    var dp = (state && state.settings && state.settings.dayPeriods) || TC.DEFAULT_DAY_PERIODS;
    var maxP = Math.max.apply(null, days.map(function (d) { return Number(dp[d]) || 7; }));

    var thead = '<thead><tr><th>교시</th>' + days.map(function (d) {
      var wholeChecked = editingTcDraft.unavailableSlots.indexOf(d) !== -1 ? ' checked' : '';
      return '<th>' + d + '<br><label style="font-size:0.75rem;font-weight:400;"><input type="checkbox" data-unavail-day="' + d + '"' + wholeChecked + ' /> 종일</label></th>';
    }).join('') + '</tr></thead>';

    var tbody = '<tbody>';
    for (var p = 1; p <= maxP; p++) {
      tbody += '<tr><td class="period-col" data-tc-period-toggle="' + p + '" title="클릭 시 ' + p + '교시 전체 토글" style="cursor:pointer;">' + p + '교시</td>';
      for (var di = 0; di < days.length; di++) {
        var day = days[di];
        var dMax = Number(dp[day]) || 7;
        if (p > dMax) {
          tbody += '<td class="muted">-</td>';
        } else {
          var st = TC.slotState(editingTcDraft, day, p);
          var clsArr = [];
          var label = '';
          if (st.state === 'noAssign') {
            clsArr.push('is-blocked');
            label = 'X';
          } else if (st.state === 'noMove') {
            clsArr.push('is-pinned');
            label = ((st.pin && st.pin.classId ? st.pin.classId + ' ' : '') + (st.pin && st.pin.subject ? st.pin.subject : '고정')).trim();
          }
          if (st.meta && st.meta.by && st.meta.by !== '관리자') {
            clsArr.push('is-uploaded');
          }
          var titleTxt = st.meta && st.meta.by ? (st.meta.by + ' · ' + (st.meta.at || '')) : '';
          tbody += '<td class="' + clsArr.join(' ') + '" data-unavail-cell="' + day + '-' + p + '"' +
            (titleTxt ? ' title="' + Common.escapeHtml(titleTxt) + '"' : '') +
            ' style="font-size:0.78rem;min-width:58px;">' + Common.escapeHtml(label) + '</td>';
        }
      }
      tbody += '</tr>';
    }
    tbody += '</tbody>';
    tbl.innerHTML = thead + tbody;

    tbl.querySelectorAll('td[data-unavail-cell]').forEach(function (td) {
      td.addEventListener('click', function () {
        var parts = td.getAttribute('data-unavail-cell').split('-');
        var d = parts[0];
        var per = Number(parts[1]);
        var cur = TC.slotState(editingTcDraft, d, per).state;
        var next = cur === 'free' ? 'noAssign' : (cur === 'noAssign' ? 'noMove' : 'free');
        var pinInfo = getSelectedPinClassAndSubject();
        editingTcDraft = TC.setConstraint(editingTcDraft, d, per, next, {
          classId: pinInfo.classId,
          subject: pinInfo.subject,
          by: '관리자'
        });
        renderUnavailMatrixModalGrid();
      });
    });
    tbl.querySelectorAll('input[data-unavail-day]').forEach(function (cb) {
      cb.addEventListener('change', function () {
        editingTcDraft = TC.toggleLine(editingTcDraft, cb.getAttribute('data-unavail-day'), true, { dayPeriods: dp, by: '관리자' });
        renderUnavailMatrixModalGrid();
      });
    });
    tbl.querySelectorAll('[data-tc-period-toggle]').forEach(function (td) {
      td.addEventListener('click', function () {
        editingTcDraft = TC.toggleLine(editingTcDraft, Number(td.getAttribute('data-tc-period-toggle')), false, { dayPeriods: dp, by: '관리자' });
        renderUnavailMatrixModalGrid();
      });
    });

    if (availLine) {
      var av = TC.availability(editingTcDraft, (state && state.assignments) || [], dp);
      availLine.innerHTML = '배정 가능 칸 <strong>' + av.availableSlots + ' / ' + av.totalSlots + '</strong> · 담당 시수 ' + av.assignedHours + 'h' +
        (av.shortage > 0 ? (' <span class="badge badge-warn">가용 칸 ' + av.shortage + '시간 부족</span>') : '');
    }
  }

  function openUnavailMatrixModal(teacherIdx) {
    if (!state || !state.teachers || !state.teachers[teacherIdx]) return;
    editingUnavailTeacherIdx = teacherIdx;
    var t = state.teachers[teacherIdx];
    editingTcDraft = typeof TC !== 'undefined' ? TC.normalizeTeacher(t) : null;
    var modal = document.getElementById('unavail-matrix-modal');
    var titleEl = document.getElementById('unavail-matrix-title');
    if (!modal) return;
    if (titleEl) titleEl.textContent = t.name + ' 교사 — 출강 불가·고정 수업';

    // 담당 배정 학급 목록 + 직접 입력 옵션
    var pinClsSel = document.getElementById('tc-pin-class');
    var pinClsCust = document.getElementById('tc-pin-class-custom');
    var pinSubInp = document.getElementById('tc-pin-subject');
    if (pinClsSel) {
      var tAssigns = (state.assignments || []).filter(function (a) { return a.teacherId === t.id; });
      var seenCls = {};
      var clsOpts = [];
      tAssigns.forEach(function (a) {
        if (a.classId && !seenCls[a.classId]) {
          seenCls[a.classId] = true;
          clsOpts.push(a.classId);
        }
      });
      if (!clsOpts.length) {
        (state.classes || []).forEach(function (c) {
          if (c.isActive !== false && !seenCls[c.id]) {
            seenCls[c.id] = true;
            clsOpts.push(c.id);
          }
        });
      }
      pinClsSel.innerHTML = clsOpts.map(function (cid) {
        return '<option value="' + Common.escapeHtml(cid) + '">' + Common.escapeHtml(cid) + '</option>';
      }).join('') + '<option value="__CUSTOM__">직접 입력...</option>';
      if (pinClsCust) { pinClsCust.value = ''; pinClsCust.classList.add('hidden'); }
    }
    if (pinSubInp) {
      var firstSubj = (Array.isArray(t.subjects) && t.subjects[0]) || String(t.subject || '').split(/[,\n\r]+/)[0].trim();
      pinSubInp.value = firstSubj || '';
    }
    var memoEl = document.getElementById('tc-modal-memo');
    if (memoEl) memoEl.value = (editingTcDraft && editingTcDraft.constraintMemo) || '';

    renderUnavailMatrixModalGrid();
    modal.classList.remove('hidden');
  }

  function saveUnavailMatrixModal() {
    if (editingUnavailTeacherIdx === null || !state || !state.teachers[editingUnavailTeacherIdx]) return;
    if (editingTcDraft && typeof TC !== 'undefined') {
      var memoEl = document.getElementById('tc-modal-memo');
      if (memoEl) {
        editingTcDraft = TC.setMemo(editingTcDraft, memoEl.value);
      }
      Object.assign(state.teachers[editingUnavailTeacherIdx], editingTcDraft);
      var rowInput = document.querySelector('#master-teachers-body tr[data-t-idx="' + editingUnavailTeacherIdx + '"] [data-t-field="unavailableSlots"]');
      if (rowInput) rowInput.value = (editingTcDraft.unavailableSlots || []).join(', ');
    }
    document.getElementById('unavail-matrix-modal').classList.add('hidden');
    editingUnavailTeacherIdx = null;
    editingTcDraft = null;
    renderMasterData();
    Common.showToast('출강 불가·고정 수업을 반영했습니다. (저장 버튼으로 확정하세요)', 'info');
  }

  function handleDownloadTcJson() {
    if (!state || typeof TC === 'undefined') return;
    var data = TC.toFile(state.teachers || [], new Date().toISOString());
    var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '교사제약_' + Shared.formatDateYMD(new Date()) + '.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    Common.showToast('교사 제약 JSON 파일을 내려받았습니다.', 'success');
  }

  function handleDownloadTcCsv() {
    if (!state || typeof TC === 'undefined') return;
    var csv = TC.toCsv(state.teachers || []);
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '교사제약_' + Shared.formatDateYMD(new Date()) + '.csv';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    Common.showToast('교사 제약 CSV 파일을 내려받았습니다.', 'success');
  }

  async function handleUploadTcFiles(e) {
    var files = Array.from((e.target && e.target.files) || []);
    if (!files.length || !state || typeof TC === 'undefined') return;
    pendingTcMergeFiles = [];
    try {
      for (var i = 0; i < files.length; i++) {
        var f = files[i];
        var txt = await f.text();
        var parsed = /\.json$/i.test(f.name) ? TC.parseJson(txt) : TC.parseCsv(txt, { by: f.name });
        pendingTcMergeFiles.push({ fileName: f.name, parsed: parsed });
      }
      openTcMergePreviewModal();
    } catch (err) {
      Common.showToast('제약 파일 읽기 오류: ' + err.message, 'error');
    } finally {
      e.target.value = '';
    }
  }

  function openTcMergePreviewModal() {
    var modal = document.getElementById('tc-merge-modal');
    var body = document.getElementById('tc-merge-body');
    var applyBtn = document.getElementById('btn-apply-tc-merge');
    if (!modal || !body || !state || typeof TC === 'undefined') return;

    var mode = (document.getElementById('tc-merge-mode') && document.getElementById('tc-merge-mode').value) || 'latest';
    var fileErrors = [];
    var workingTeachers = (state.teachers || []).map(TC.normalizeTeacher);
    var allChanges = [];
    var allConflicts = [];
    var allUnmatched = [];

    pendingTcMergeFiles.forEach(function (pf) {
      if (!pf.parsed || !pf.parsed.ok) {
        (pf.parsed && pf.parsed.errors ? pf.parsed.errors : ['파일 형식 오류']).forEach(function (msg) {
          fileErrors.push(pf.fileName + ': ' + msg);
        });
        return;
      }
      var res = TC.mergeConstraints(workingTeachers, pf.parsed.teachers || [], { mode: mode });
      workingTeachers = res.teachers;
      allChanges = allChanges.concat(res.changes || []);
      allConflicts = allConflicts.concat(res.conflicts || []);
      (res.unmatched || []).forEach(function (u) {
        allUnmatched.push(Object.assign({ fileName: pf.fileName }, u));
      });
    });

    lastTcMergePreview = {
      hasErrors: fileErrors.length > 0,
      teachers: workingTeachers,
      changes: allChanges,
      conflicts: allConflicts,
      unmatched: allUnmatched
    };

    var html = '';
    if (fileErrors.length > 0) {
      html += '<div class="badge-danger" style="padding:8px 10px;border-radius:8px;margin-bottom:10px;"><strong>파일 오류 (수정 후 다시 올리세요):</strong><br>' +
        fileErrors.map(Common.escapeHtml).join('<br>') + '</div>';
    }
    html += '<h4 style="margin:6px 0;">변경 내역 (' + allChanges.length + '건)</h4>';
    if (allChanges.length) {
      html += '<div class="table-wrap"><table class="timetable"><thead><tr><th>교사</th><th>칸</th><th>이전</th><th>이후</th><th>출처</th></tr></thead><tbody>' +
        allChanges.map(function (c) {
          return '<tr><td>' + Common.escapeHtml(c.teacherName) + '</td><td>' + Common.escapeHtml(c.key) + '</td><td>' +
            Common.escapeHtml(c.from) + '</td><td>' + Common.escapeHtml(c.to) + '</td><td>' + Common.escapeHtml(c.by) + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    } else {
      html += '<p class="muted">변경 사항이 없습니다.</p>';
    }

    if (allConflicts.length) {
      html += '<h4 style="margin:10px 0 6px;">충돌 내역 (' + allConflicts.length + '건)</h4>' +
        '<div class="table-wrap"><table class="timetable"><thead><tr><th>교사</th><th>칸</th><th>관리자</th><th>파일</th><th>채택</th></tr></thead><tbody>' +
        allConflicts.map(function (cf) {
          return '<tr><td>' + Common.escapeHtml(cf.teacherName) + '</td><td>' + Common.escapeHtml(cf.key) + '</td><td>' +
            Common.escapeHtml(cf.adminVal.t) + '</td><td>' + Common.escapeHtml(cf.fileVal.t) + '</td><td><strong>' +
            (cf.chosen === 'file' ? '파일 채택' : '관리자 유지') + '</strong> (' + Common.escapeHtml(cf.reason) + ')</td></tr>';
        }).join('') + '</tbody></table></div>';
    }

    if (allUnmatched.length) {
      html += '<h4 style="margin:10px 0 6px;">명단에 없는 교사 (' + allUnmatched.length + '명 — 체크 시 새 교사로 추가)</h4>' +
        allUnmatched.map(function (u, idx) {
          return '<label style="display:block;margin:4px 0;"><input type="checkbox" data-tc-adopt="' + idx + '" /> ' +
            Common.escapeHtml((u.name || '(이름없음)') + ' (' + (u.subject || '과목미상') + ', ' + u.fileName + ')') + '</label>';
        }).join('');
    }

    body.innerHTML = html;
    if (applyBtn) applyBtn.disabled = fileErrors.length > 0;
    modal.classList.remove('hidden');
  }

  async function handleApplyTcMerge() {
    if (!lastTcMergePreview || lastTcMergePreview.hasErrors || !state || typeof TC === 'undefined') return;
    if (!Array.isArray(state.tcBackups)) state.tcBackups = [];
    state.tcBackups.push({
      backedUpAt: new Date().toISOString(),
      teachers: Shared.clone(state.teachers || [])
    });

    var nextTeachers = Shared.clone(lastTcMergePreview.teachers || []);
    document.querySelectorAll('#tc-merge-body input[data-tc-adopt]:checked').forEach(function (cb) {
      var u = lastTcMergePreview.unmatched[Number(cb.getAttribute('data-tc-adopt'))];
      if (!u) return;
      var newId = u.id || ('T_' + Math.random().toString(36).slice(2, 6).toUpperCase());
      var baseT = { id: newId, name: u.name || '신규교사', subject: u.subject || '국어', subjects: u.subject ? [u.subject] : [], isActive: true };
      nextTeachers.push(TC.adoptIncoming(baseT, u));
    });

    state.teachers = nextTeachers;
    var res = await server.saveMasterData({ teachers: state.teachers });
    if (res && res.ok) state = res.data;
    pendingTcMergeFiles = [];
    lastTcMergePreview = null;
    document.getElementById('tc-merge-modal').classList.add('hidden');
    renderAll();
    Common.showToast('교사 제약을 병합 반영했습니다.', 'success');
  }

  async function handleRollbackTcMerge() {
    if (!state || !Array.isArray(state.tcBackups) || !state.tcBackups.length) return;
    var last = state.tcBackups.pop();
    state.teachers = last.teachers || [];
    var res = await server.saveMasterData({ teachers: state.teachers });
    if (res && res.ok) state = res.data;
    renderAll();
    Common.showToast('직전 제약 병합을 되돌렸습니다.', 'info');
  }

  // 2단계 설정(창체·스클 칸, 33 배분안)을 서버에 바로 저장한다.
  // 예전에는 화면 메모리에만 있다가 다음 저장 응답으로 state가 바뀌면 사라져, 6단계 이후에는 기본값(창체 2칸)으로 계산됐음.
  async function saveStep2Settings(patch) {
    var r = await server.saveSemesterConfig(patch);
    if (r && r.ok && r.data && r.data.settings) {
      state.settings = Object.assign({}, state.settings, r.data.settings);
    } else if (r && !r.ok) {
      Common.showToast(r.error || '2단계 설정 저장 실패', 'error');
    }
    return r;
  }

  function renderGradeFixedSlotsBox() {
    var box = document.getElementById('grade-fixed-slots-box');
    if (!box || !state) return;
    if (!state.settings) state.settings = {};
    if (!state.settings.gradeFixedSlots) {
      state.settings.gradeFixedSlots = {
        '1-1': { creativeSlots: 2, sportsSlots: 0, slotText: '수 6·7' },
        '1-2': { creativeSlots: 2, sportsSlots: 1, slotText: '수 6·7' },
        '2-1': { creativeSlots: 2, sportsSlots: 1, slotText: '수 6·7' },
        '2-2': { creativeSlots: 2, sportsSlots: 1, slotText: '수 6·7' },
        '3-1': { creativeSlots: 2, sportsSlots: 1, slotText: '수 6·7' },
        '3-2': { creativeSlots: 2, sportsSlots: 1, slotText: '수 6·7' }
      };
    }
    // 작업 중인 학기 기준으로 보여 준다 (예전: 없는 선택 상자를 읽어 늘 2학기를 보여 줘서, 1학기 작업 중 바꾼 값이 반영되지 않았음)
    var curSem = (state.settings && Number(state.settings.activeSemester)) || 1;
    var html = '<strong style="font-size:0.9rem;">학년별 창체 · 스포츠클럽 고정 칸 (' + curSem + '학기, 주 33칸 중 차감)</strong>' +
      '<div class="muted" style="font-size:0.8rem;margin-top:2px;">창체 0칸 = 창체를 고정 칸으로 잡지 않고 그만큼 교과(1칸 = 17시간)로 씁니다. 바꾸면 바로 저장되고, [반영하고 다음 단계]에서 수업배정이 다시 만들어집니다.</div>' +
      '<div class="controls-row" style="margin-top:8px;flex-wrap:wrap;gap:12px;">';
    [1, 2, 3].forEach(function (g) {
      var key = g + '-' + curSem;
      var cfg = state.settings.gradeFixedSlots[key] || { creativeSlots: 2, sportsSlots: (g === 1 && curSem === 1 ? 0 : 1), slotText: '수 6·7' };
      var subjSlots = 33 - (Number(cfg.creativeSlots) + Number(cfg.sportsSlots));
      html += '<div style="padding:8px 10px;border:1px solid #DCE3EE;border-radius:8px;background:#FAFBFD;">' +
        '<strong>' + g + '학년 ' + curSem + '학기</strong><br>' +
        '<label style="font-size:0.84rem;">창체 <select class="select" data-gf-grade="' + key + '" data-gf-field="creativeSlots" style="padding:2px 6px;">' +
          [0, 1, 2, 3].map(function (n) { return '<option value="' + n + '"' + (Number(cfg.creativeSlots) === n ? ' selected' : '') + '>' + (n === 0 ? '0칸(고정 안 함)' : n + '칸') + '</option>'; }).join('') +
        '</select></label> ' +
        '<label style="font-size:0.84rem;">스클 <select class="select" data-gf-grade="' + key + '" data-gf-field="sportsSlots" style="padding:2px 6px;">' +
          [0, 1, 2].map(function (n) { return '<option value="' + n + '"' + (Number(cfg.sportsSlots) === n ? ' selected' : '') + '>' + n + '칸</option>'; }).join('') +
        '</select></label> ' +
        '<span class="badge badge-primary" style="margin-left:4px;">교과 ' + subjSlots + '칸</span>' +
      '</div>';
    });
    html += '</div>';
    box.innerHTML = html;
    box.querySelectorAll('select[data-gf-grade]').forEach(function (sel) {
      sel.addEventListener('change', function () {
        var key = sel.getAttribute('data-gf-grade');
        var field = sel.getAttribute('data-gf-field');
        if (!state.settings.gradeFixedSlots[key]) {
          state.settings.gradeFixedSlots[key] = { creativeSlots: 2, sportsSlots: 1, slotText: '수 6·7' };
        }
        state.settings.gradeFixedSlots[key][field] = Number(sel.value) || 0;
        // 칸 수가 바뀌면 예전에 고른 33 배분안은 합이 맞지 않으므로 지운다 (반영 때 새 칸 수로 다시 계산됨)
        var kp = key.split('-');
        state.settings['fixed33_' + kp[0] + '_' + kp[1]] = '';
        state.settings['fixed33_dist_' + kp[0] + '_' + kp[1]] = [];
        var patch = { gradeFixedSlots: state.settings.gradeFixedSlots };
        patch['fixed33_' + kp[0] + '_' + kp[1]] = '';
        patch['fixed33_dist_' + kp[0] + '_' + kp[1]] = [];
        saveStep2Settings(patch);
        Common.showToast(kp[0] + '학년 ' + kp[1] + '학기 ' + (field === 'creativeSlots' ? '창체' : '스클') + ' ' + (Number(sel.value) || 0) + '칸으로 저장했습니다. (다른 학년은 그대로)', 'success');
        renderGradeFixedSlotsBox();
        if (Number(document.getElementById('plan-grade-select') && document.getElementById('plan-grade-select').value) === Number(kp[0]) &&
            Number(document.getElementById('plan-semester-select') && document.getElementById('plan-semester-select').value) === Number(kp[1])) {
          handleGenFixed33Candidates();
        }
      });
    });
  }

  var WIZARD_TAB_LABELS = {
    1: '①편제표',
    2: '②학급·고정·33배분',
    3: '③교사명단',
    4: '④평균·파일보내기',
    5: '⑤올리기·통합',
    6: '⑥검토·수정',
    7: '⑦확정',
    8: '⑧만들기',
    9: '⑨교사검토',
    10: '⑩공개'
  };

  var WIZARD_STEP_DESCS = {
    1: '교육과정 편제표(HWPX · CSV · 붙여넣기)를 불러오고 학기별 561/33 검산 결과를 확인합니다.',
    2: '학년별 학급 수, 요일별 교시, 학년별 창체·스클 고정 칸과 주 33 교과 배분안을 선택해 주당 정수 시수를 확정합니다.',
    3: '교사 명단, 다중 담당과목, 담임·스클 담당을 설정하고 과목별 교사 수(0명 경고·같은 이름 합치기)를 확인합니다.',
    4: '과목별 총 수요·교사 수·평균 시수와 교사별 예상 기준시수를 확인한 뒤 교사별 5시트 파일(.xlsx/.zip)을 내려받습니다.',
    5: '교사들이 회신한 기초자료 파일을 일괄 업로드해 반별 O 표시를 통합하고 빠짐·겹침을 검사합니다.',
    6: '아래 점검 카드에서 빨간 줄만 고치면 됩니다. ①학급별 33시간 ②수업마다 담당 교사 1명이 모두 ✓이면 다음 단계로 넘어갈 수 있습니다.',
    7: '모든 학급 33칸 총량 등식(33 × 학급 수)과 빠짐·겹침 0건을 검증한 뒤 기초자료를 확정합니다.',
    8: '확정된 기초자료와 교사 요구사항을 반영해 17주 고정 기초 시간표를 만듭니다.',
    9: '생성된 시간표를 교사들에게 공개해 확인·의견을 받은 뒤 기초 시간표를 확정합니다.',
    10: '학생용 시간표 스냅샷을 공개하고 주간 시간표 탭에서 학기 운영을 시작합니다.'
  };

  function mountWizardAndAdminPanels() {
    if (wizardMounted) return;
    var tabsEl = document.getElementById('wizard-step-tabs');
    var slotsWrap = document.getElementById('wizard-slots-container');
    if (!tabsEl || !slotsWrap) return;
    wizardMounted = true;

    var stepDefs = (Shared && Shared.WORKFLOW_STEPS) || [];
    tabsEl.innerHTML = stepDefs.map(function (s) {
      return '<button type="button" class="wizard-step-tab" role="tab" data-wizard-tab="' + s.stepNo + '">' +
        '<span>' + Common.escapeHtml(WIZARD_TAB_LABELS[s.stepNo] || (s.stepNo + '단계')) + '</span>' +
        '<span class="tab-status" id="wizard-tab-status-' + s.stepNo + '">🔒잠김</span>' +
      '</button>';
    }).join('');

    slotsWrap.innerHTML = stepDefs.map(function (s) {
      return '<div class="wizard-pane hidden" id="wizard-slot-' + s.stepNo + '"></div>';
    }).join('');

    function moveEl(elId, targetId) {
      var el = document.getElementById(elId);
      var tgt = document.getElementById(targetId);
      if (el && tgt) tgt.appendChild(el);
    }

    // 1~10단계 각 슬롯에 기존 화면 요소 재배치(재사용)
    moveEl('curriculum-step1-card', 'wizard-slot-1');

    // 2단계: PC에서 좌우 2단(좌: 학급·교시·고정칸 + 33배분안 / 우: 교과 수요·특별실 점검 결과)
    var s2Slot = document.getElementById('wizard-slot-2');
    if (s2Slot) {
      s2Slot.innerHTML = '<div class="wizard-two-col"><div class="wizard-col-box" id="w2-left"></div><div class="wizard-col-side" id="w2-right"></div></div>';
      moveEl('scale-periods-box', 'w2-left');
      moveEl('semester-plan-card', 'w2-left');
      moveEl('curriculum-step2-card', 'w2-right');
    }

    moveEl('master-sec-teachers', 'wizard-slot-3');
    moveEl('step4-demand-avg-card', 'wizard-slot-4');
    moveEl('step5-upload-roundtrip-card', 'wizard-slot-5');
    moveEl('master-sec-assigns', 'wizard-slot-6');
    moveEl('total-volume-card', 'wizard-slot-7');
    moveEl('sa-generator-card', 'wizard-slot-8');

    // Step 9 교사 검토 공개·확정
    var s9Slot = document.getElementById('wizard-slot-9');
    if (s9Slot) {
      s9Slot.innerHTML = '<div class="card" style="box-shadow:none;border:1px solid #DCE3EE;">' +
        '<p id="wizard-step9-info" class="muted" style="margin-bottom:12px;">교사별 검토 화면을 교사에게 공개하고 의견을 확인한 뒤 기초 시간표를 확정합니다.</p>' +
        '<div class="controls-row" style="gap:8px;">' +
          '<button type="button" id="btn-step9-open-review" class="btn btn-sm btn-secondary">교사별 검토 탭에서 상세 확인</button>' +
        '</div>' +
      '</div>';
      s9Slot.querySelector('#btn-step9-open-review').addEventListener('click', function () { switchTab('review'); });
    }
    // Step 10 학기 운영·학생 앱 공개
    var s10Slot = document.getElementById('wizard-slot-10');
    if (s10Slot) {
      s10Slot.innerHTML = '<div class="card" style="box-shadow:none;border:1px solid #DCE3EE;">' +
        '<p class="muted" style="margin-bottom:12px;">기초 시간표가 확정되었습니다. 학생 시간표 스냅샷을 내보내고 주간 시간표 탭에서 학기 운영을 시작하세요.</p>' +
        '<div class="controls-row" style="gap:8px;">' +
          '<button type="button" id="btn-step10-snapshot" class="btn btn-sm btn-secondary">학생 시간표 공개(스냅샷)</button>' +
          '<button type="button" id="btn-step10-go-ops" class="btn btn-primary">운영 시간표 열기</button>' +
        '</div>' +
      '</div>';
      s10Slot.querySelector('#btn-step10-snapshot').addEventListener('click', handleDownloadSnapshot);
      s10Slot.querySelector('#btn-step10-go-ops').addEventListener('click', function () { switchTab('timetable'); });
    }

    // ⚙ 관리 탭에 기존 관리 카드 재배치
    var hoursPanel = document.getElementById('panel-hours');
    var hoursTarget = document.getElementById('admin-sec-hours');
    if (hoursPanel && hoursTarget) {
      while (hoursPanel.firstChild) hoursTarget.appendChild(hoursPanel.firstChild);
    }
    moveEl('proctor-exam-card', 'admin-sec-exams');
    moveEl('creative-ledger-card', 'admin-sec-creative');
    moveEl('users-manage-card', 'admin-sec-users');
    moveEl('master-sec-upload', 'admin-sec-settings-tools');

    // 단계 탭 클릭 (완료/진행/경고 단계만 선택 가능, 잠긴 단계 클릭 불가)
    tabsEl.querySelectorAll('[data-wizard-tab]').forEach(function (tabBtn) {
      tabBtn.addEventListener('click', function () {
        if (tabBtn.disabled) return;
        var no = Number(tabBtn.getAttribute('data-wizard-tab'));
        activeWizardStepNo = no;
        var st = (Shared.ensureWorkflowSteps(state) || []).find(function (x) { return x.stepNo === no; });
        wizardReadOnlyStepNo = (st && st.status === 'confirmed') ? no : null;
        renderWorkflowStepper();
      });
    });

    // [수정하기] 버튼 -> 확인 창("뒤 단계 백업 후 초기화") -> 편집 중(v1->v2)
    var editBtn = document.getElementById('btn-wizard-edit');
    if (editBtn) {
      editBtn.addEventListener('click', function () {
        var no = activeWizardStepNo;
        openConfirmActionModal(
          no + '단계 수정 확인',
          '뒤 단계 백업 후 초기화됩니다. 수정 모드로 열까요?',
          async function () {
            var edRes = await server.beginEditWorkflowStep(no);
            if (!edRes || !edRes.ok) {
              Common.showToast((edRes && edRes.error) || '수정 모드로 전환하지 못했습니다.', 'error');
              return;
            }
            state = edRes.data;
            activeWizardStepNo = no;
            wizardReadOnlyStepNo = null;
            editCheckPassed = false;
            renderAll();
          }
        );
      });
    }

    // [수정 취소] 버튼 -> v1 원복
    var cancelEditBtn = document.getElementById('btn-wizard-cancel-edit');
    if (cancelEditBtn) {
      cancelEditBtn.addEventListener('click', async function () {
        var no = activeWizardStepNo;
        var cRes = await server.cancelEditWorkflowStep(no);
        if (!cRes || !cRes.ok) {
          // 실패했는데 '되돌렸습니다'라고 안내하지 않도록 여기서 멈춘다
          Common.showToast((cRes && cRes.error) || '수정 취소에 실패했습니다.', 'error');
          return;
        }
        state = cRes.data;
        editCheckPassed = false;
        wizardReadOnlyStepNo = no;
        renderAll();
        Common.showToast('수정을 취소하고 이전 확정(v1) 상태로 되돌렸습니다.', 'info');
      });
    }

    // 하단 고정 [◀ 이전] [점검] [반영하고 다음 단계 ▶]
    var prevBtn = document.getElementById('btn-wizard-prev');
    if (prevBtn) {
      prevBtn.addEventListener('click', function () {
        if (activeWizardStepNo > 1) {
          activeWizardStepNo -= 1;
          var st = (Shared.ensureWorkflowSteps(state) || []).find(function (x) { return x.stepNo === activeWizardStepNo; });
          wizardReadOnlyStepNo = (st && st.status === 'confirmed') ? activeWizardStepNo : null;
          renderWorkflowStepper();
        }
      });
    }
    var checkBtn = document.getElementById('btn-wizard-check');
    if (checkBtn) {
      checkBtn.addEventListener('click', function () {
        runWizardStepCheck(activeWizardStepNo);
      });
    }
    var nextBtn = document.getElementById('btn-wizard-next');
    if (nextBtn) {
      nextBtn.addEventListener('click', async function () {
        var steps = Shared.ensureWorkflowSteps(state);
        var cur = steps.find(function (s) { return s.stepNo === activeWizardStepNo; });
        if (cur && cur.status === 'confirmed') {
          if (activeWizardStepNo < 10) {
            activeWizardStepNo += 1;
            var nxt = steps.find(function (s) { return s.stepNo === activeWizardStepNo; });
            wizardReadOnlyStepNo = (nxt && nxt.status === 'confirmed') ? activeWizardStepNo : null;
            renderWorkflowStepper();
          } else {
            switchTab('timetable');
          }
          return;
        }
        if (cur && (cur.status === 'editing' || cur.status === 'in_progress' || cur.status === 'warning')) {
          if (cur.status === 'editing' && !editCheckPassed) {
            Common.showToast('먼저 [점검] 버튼을 눌러 이상이 없는지 확인하세요.', 'warn');
            return;
          }
          if (activeWizardStepNo === 3 || activeWizardStepNo === 5 || activeWizardStepNo === 6) {
            collectMasterEditsFromDOM();
            var mSave = await server.saveMasterData({ teachers: state.teachers, assignments: state.assignments });
            if (mSave && mSave.ok) state = mSave.data;
          }
        }
        await confirmWizardStep(activeWizardStepNo);
      });
    }
  }

  /**
   * [점검]은 읽기 전용: state를 수정하지 않고 현재 입력값 기준으로 점검 결과만 표시
   */
  function runWizardStepCheck(stepNo) {
    if (!state) return false;
    if (stepNo === 1 && (!state.curriculum || !state.curriculum.length)) {
      editCheckPassed = false;
      Common.showToast('편제 데이터가 없습니다.', 'error');
      renderWorkflowStepper();
      return false;
    }
    if (stepNo === 3) {
      var previewTeachers = [];
      document.querySelectorAll('#master-teachers-body tr[data-t-idx]').forEach(function (tr) {
        var idx = Number(tr.getAttribute('data-t-idx'));
        var orig = state.teachers[idx];
        if (!orig) return;
        var subjInput = tr.querySelector('[data-t-field="subjects"]');
        var sList = subjInput
          ? subjInput.value.split(/[,\n\r]+/).map(function (s) {
              var c = s.trim();
              return (c && Shared.normalizeSubjectName) ? Shared.normalizeSubjectName(c, state.curriculum) : c;
            }).filter(Boolean)
          : (orig.subjects || []);
        previewTeachers.push(Object.assign({}, orig, {
          name: (tr.querySelector('[data-t-field="name"]') && tr.querySelector('[data-t-field="name"]').value.trim()) || orig.name,
          subjects: sList,
          subject: sList.join(', ')
        }));
      });
      if (!previewTeachers.length) {
        editCheckPassed = false;
        Common.showToast('교사가 최소 1명 이상 등록되어야 합니다.', 'error');
        renderWorkflowStepper();
        return false;
      }
      var subjCountBox = document.getElementById('subject-teacher-count-box');
      if (subjCountBox && Core.summarizeTeachersBySubject) {
        var subjSum = Core.summarizeTeachersBySubject(previewTeachers, state.curriculum || []);
        subjCountBox.innerHTML = '<h4 style="margin:6px 0;">과목별 교사 수 요약 (점검 결과)</h4>' +
          '<div style="display:flex;flex-wrap:wrap;gap:6px;">' +
          subjSum.map(function (s) {
            var cls = s.zeroWarning ? 'badge-warn-stripe' : 'badge-done';
            return '<span class="badge ' + cls + '" style="padding:5px 9px;">' +
              Common.escapeHtml(s.subject) + ': ' + s.teacherCount + '명' +
              (s.teacherNames.length ? ' (' + Common.escapeHtml(s.teacherNames.join(', ')) + ')' : ' ⚠ 미배정') +
            '</span>';
          }).join('') +
          '</div>';
      }
    }
    if (stepNo === 7 && Core.validateSchoolTotalVolume) {
      var vol = Core.validateSchoolTotalVolume(state);
      if (!vol.ok) {
        editCheckPassed = false;
        Common.showToast('총량 검증 불일치: ' + (vol.causeMessages[0] || '오류'), 'error');
        renderWorkflowStepper();
        return false;
      }
    }
    editCheckPassed = true;
    renderWorkflowStepper();
    Common.showToast(stepNo + '단계 점검 통과! [반영하고 다음 단계 ▶]를 누르세요.', 'success');
    return true;
  }

  async function confirmWizardStep(stepNo) {
    if (!state || !Shared.confirmWorkflowStep) return;
    if (stepNo === 2 && state.curriculum && state.curriculum.length > 0 && Core.buildAssignmentsFromCurriculumForSchool) {
      // 2단계(학급·고정 칸·33 배분) 반영/재반영 시 수업배정은 백업 → 삭제 → 재생성(덧붙이기 금지)
      await regenerateAssignmentsFromCurriculum('2단계 반영/재반영');
    }
    if (stepNo === 6 && Core.validateSchoolTotalVolume) {
      // ⑥에서 빠짐·겹침·33을 다 맞춰야 넘어간다 (예전: ⑥은 그냥 통과하고 ⑦에서 막혀 고칠 곳이 없었음)
      var vol6 = Core.validateSchoolTotalVolume(state);
      if (!vol6.ok) {
        var firstBad = (vol6.classIssues || []).map(function (m) { var mm = /(\d+-\d+)/.exec(String(m)); return mm && mm[1]; }).filter(Boolean)[0] ||
          (vol6.causeMessages || []).map(function (m) { var mm = /^(\d+-\d+)반/.exec(String(m)); return mm && mm[1]; }).filter(Boolean)[0] || '';
        if (firstBad) step6FixClass = firstBad;
        renderAll();
        var card6 = document.getElementById('step6-review-card');
        if (card6 && typeof card6.scrollIntoView === 'function') card6.scrollIntoView({ behavior: 'smooth', block: 'start' });
        Common.showToast('아직 고칠 것이 있습니다. 위 점검 카드의 빨간 줄을 고친 뒤 다시 누르세요: ' + (vol6.causeMessages[0] || ''), 'error');
        return;
      }
    }
    if (stepNo === 7 && Core.validateSchoolTotalVolume) {
      var volCheck = Core.validateSchoolTotalVolume(state);
      if (!volCheck.ok) {
        Common.showToast('학교 총량 검증(빠짐·겹침 0건 및 33×학급)을 통과해야 기초자료를 확정할 수 있습니다: ' + (volCheck.causeMessages[0] || '불일치'), 'error');
        return;
      }
    }
    var res = await server.confirmWorkflowStep(stepNo);
    if (!res.ok) {
      Common.showToast(res.error || '단계 확정 실패', 'error');
      return;
    }
    state = res.data;
    editCheckPassed = false;
    activeWizardStepNo = Math.min(10, stepNo + 1);
    wizardReadOnlyStepNo = null;
    renderAll();
    Common.showToast(stepNo + '단계를 확정(v' + (res.step && res.step.version ? res.step.version : 1) + ')하고 다음 단계로 이동했습니다.', 'success');
  }

  // ===== 전체 흐름 1~10단계 단일 행 탭 + 단계 화면 갱신 =====
  function renderWorkflowStepper() {
    if (!state || !Shared.ensureWorkflowSteps) return;
    if (Shared.revalidateWorkflowSteps) {
      Shared.revalidateWorkflowSteps(state, getWorkflowValidationChecks());
    }
    renderGradeFixedSlotsBox();
    var steps = Shared.ensureWorkflowSteps(state);
    var currentInProg = steps.find(function (s) { return s.status === 'warning' || s.status === 'in_progress'; });
    if (!activeWizardStepNo && currentInProg) activeWizardStepNo = currentInProg.stepNo;

    steps.forEach(function (s) {
      var tabBtn = document.querySelector('[data-wizard-tab="' + s.stepNo + '"]');
      var stEl = document.getElementById('wizard-tab-status-' + s.stepNo);
      var slotEl = document.getElementById('wizard-slot-' + s.stepNo);
      var isSelected = activeWizardStepNo === s.stepNo;
      if (tabBtn) {
        tabBtn.classList.toggle('is-active', isSelected);
        tabBtn.classList.toggle('is-done', !isSelected && s.status === 'confirmed');
        tabBtn.classList.toggle('is-warning', s.status === 'warning');
        tabBtn.classList.toggle('is-locked', s.status === 'pending');
        tabBtn.disabled = s.status === 'pending';
        tabBtn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
        if (isSelected && typeof tabBtn.scrollIntoView === 'function') {
          try { tabBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' }); } catch (e) {}
        }
      }
      if (stEl) {
        if (s.status === 'confirmed') stEl.textContent = '✓완료';
        else if (s.status === 'editing') stEl.textContent = '✎편집';
        else if (s.status === 'warning') stEl.textContent = '⚠다시';
        else if (s.status === 'in_progress') stEl.textContent = '●진행';
        else stEl.textContent = '🔒잠김';
      }
      if (slotEl) slotEl.classList.toggle('hidden', !isSelected);
    });

    var activeStep = steps.find(function (s) { return s.stepNo === activeWizardStepNo; }) || steps[0];
    var wizardPanel = document.getElementById('panel-wizard');
    var titleEl = document.getElementById('wizard-stage-title');
    var badgeEl = document.getElementById('wizard-stage-badge');
    var descEl = document.getElementById('wizard-stage-desc');
    var warnEl = document.getElementById('wizard-stage-warn');
    var editBtn = document.getElementById('btn-wizard-edit');
    var prevBtn = document.getElementById('btn-wizard-prev');
    var nextBtn = document.getElementById('btn-wizard-next');
    var statusTxt = document.getElementById('wizard-bottom-status');

    if (activeStep) {
      var isReadOnly = wizardReadOnlyStepNo === activeStep.stepNo && activeStep.status === 'confirmed';
      if (wizardPanel) wizardPanel.classList.toggle('is-readonly', isReadOnly);
      if (titleEl) titleEl.textContent = activeStep.stepNo + '단계: ' + activeStep.stepName;
      if (descEl) descEl.textContent = WIZARD_STEP_DESCS[activeStep.stepNo] || '';
      if (badgeEl) {
        if (activeStep.status === 'confirmed') {
          badgeEl.className = 'badge badge-done';
          badgeEl.textContent = '✓완료' + (activeStep.version ? ' v' + activeStep.version : '');
        } else if (activeStep.status === 'editing') {
          var fromV = activeStep.editingFromVersion || activeStep.version || 1;
          badgeEl.className = 'badge badge-primary';
          badgeEl.textContent = '편집 중 (v' + fromV + '→v' + (fromV + 1) + ')';
        } else if (activeStep.status === 'warning') {
          badgeEl.className = 'badge badge-warn-stripe';
          badgeEl.textContent = '⚠다시 확인';
        } else {
          badgeEl.className = 'badge badge-primary';
          badgeEl.textContent = '●진행 중';
        }
      }
      if (warnEl) {
        if (activeStep.status === 'warning' && activeStep.warningReason) {
          warnEl.textContent = '⚠ ' + activeStep.warningReason;
          warnEl.classList.remove('hidden');
        } else {
          warnEl.classList.add('hidden');
        }
      }
      var cancelEditBtn = document.getElementById('btn-wizard-cancel-edit');
      var checkBtn = document.getElementById('btn-wizard-check');
      if (editBtn) editBtn.classList.toggle('hidden', activeStep.status !== 'confirmed');
      if (cancelEditBtn) cancelEditBtn.classList.toggle('hidden', activeStep.status !== 'editing');
      if (checkBtn) checkBtn.classList.toggle('hidden', activeStep.status !== 'editing' && activeStep.status !== 'in_progress' && activeStep.status !== 'warning');
      if (prevBtn) prevBtn.disabled = activeStep.stepNo <= 1;
      if (nextBtn) {
        nextBtn.disabled = (activeStep.status === 'editing' && !editCheckPassed);
        nextBtn.textContent = activeStep.stepNo >= 10 ? '완료 · 운영 시간표 열기 ▶' : (activeStep.status === 'confirmed' ? '다음 단계 ▶' : '반영하고 다음 단계 ▶');
      }
      if (statusTxt) {
        statusTxt.textContent = (activeStep.stepNo) + ' / 10단계' + (isReadOnly ? ' (읽기 전용 보기)' : '');
      }
    }
  }

  async function handleConfirmCurrentStep() {
    if (!state || !Shared.ensureWorkflowSteps) return;
    var steps = Shared.ensureWorkflowSteps(state);
    var currentStep = steps.find(function (s) { return s.status === 'in_progress' || s.status === 'warning'; });
    if (!currentStep) {
      Common.showToast('모든 단계가 이미 확정되었습니다.', 'info');
      return;
    }
    if (currentStep.stepNo === 6 && Core.validateSchoolTotalVolume) {
      var volCheck = Core.validateSchoolTotalVolume(state);
      if (!volCheck.ok) {
        Common.showToast('학교 총량 검증을 통과해야 6단계(기초자료 확정)를 확정할 수 있습니다: ' + (volCheck.causeMessages[0] || '불일치'), 'error');
        return;
      }
    }
    var res = await server.confirmWorkflowStep(currentStep.stepNo);
    if (!res.ok) {
      Common.showToast(res.error || '단계 확정 실패', 'error');
      return;
    }
    state = res.data;
    renderAll();
    Common.showToast(currentStep.stepNo + '단계(' + currentStep.stepName + ')를 확정했습니다.', 'success');
  }

  function renderTotalVolumePanel() {
    var badge = document.getElementById('total-volume-badge');
    var sumEl = document.getElementById('total-volume-summary');
    var causeEl = document.getElementById('total-volume-causes');
    var expEl = document.getElementById('total-volume-explained');
    var feasEl = document.getElementById('feasibility-warnings');
    if (!badge || !sumEl || !state || !Core.validateSchoolTotalVolume) return;

    var vol = Core.validateSchoolTotalVolume(state);
    badge.textContent = vol.ok ? '총량 일치 (확정 가능)' : '총량 불일치 (확정 불가)';
    badge.style.background = vol.ok ? '#dcfce7' : '#fee2e2';
    badge.style.color = vol.ok ? '#166534' : '#991b1b';

    sumEl.innerHTML =
      '<span>① 학급 기준(33/561): <strong>' + (vol.step1Ok ? '통과' : '불일치') + '</strong></span> · ' +
      '<span>② 배정 완결성(미배정 ' + vol.unassignedRows.length + ' · 중복 ' + vol.duplicateRows.length + '): <strong>' + (vol.step2Ok ? '통과' : '오류') + '</strong></span> · ' +
      '<span>③ 총량 등식: <strong>배정 ' + vol.classAssignedWeekly + '시간(학기 ' + vol.classAssignedSemester + ')</strong> / 기준 <strong>' + vol.expectedWeekly + '시간(' + vol.expectedSemester + ')</strong> · 교사 실제 수업 <strong>' + vol.teacherActualWeekly + '시간</strong></span>';

    if (causeEl) {
      if (vol.causeMessages.length > 0) {
        causeEl.classList.remove('hidden');
        causeEl.innerHTML = '<strong>불일치 원인</strong><ul style="margin:4px 0 0 18px;">' +
          vol.causeMessages.map(function (m) { return '<li>' + Common.escapeHtml(m) + '</li>'; }).join('') + '</ul>' +
          '<button type="button" id="btn-goto-step6" class="btn btn-sm btn-primary" style="margin-top:8px;">⑥ 검토·수정으로 가서 고치기</button>';
        var go6 = document.getElementById('btn-goto-step6');
        if (go6) {
          go6.addEventListener('click', function () {
            activeWizardStepNo = 6;
            var st6 = (Shared.ensureWorkflowSteps(state) || []).find(function (x) { return x.stepNo === 6; });
            wizardReadOnlyStepNo = (st6 && st6.status === 'confirmed') ? 6 : null;
            renderWorkflowStepper();
            if (st6 && st6.status === 'confirmed') Common.showToast('⑥단계는 확정 상태입니다. [수정하기]를 누른 뒤 고치세요.', 'info');
          });
        }
      } else {
        causeEl.classList.add('hidden');
      }
    }

    if (expEl) {
      if (vol.explainedDifferences.length > 0) {
        expEl.classList.remove('hidden');
        expEl.innerHTML = '<strong>설명된 차이 (합반·분반·이동수업 선언 허용)</strong><ul style="margin:4px 0 0 18px;">' +
          vol.explainedDifferences.map(function (e) { return '<li>' + Common.escapeHtml(e.detail) + '</li>'; }).join('') + '</ul>';
      } else {
        expEl.classList.add('hidden');
      }
    }

    if (feasEl && Core.checkGenerationFeasibility) {
      var feas = Core.checkGenerationFeasibility(state);
      if (!feas.feasible) {
        feasEl.classList.remove('hidden');
        feasEl.innerHTML = '<strong>사전 실현 가능성 경고 (시간표 생성 불가 위험)</strong><ul style="margin:4px 0 0 18px;">' +
          feas.issues.map(function (i) { return '<li>' + Common.escapeHtml(i.teacherName + ': ' + i.reason) + '</li>'; }).join('') + '</ul>';
      } else {
        feasEl.classList.add('hidden');
      }
    }
  }

  // ===== 교사별 3시트(.xlsx) 일괄 다운로드 & 다중 통합 업로드 =====
  function handleDownload3SheetZip() {
    if (!state || !Excel) return;
    var sem = (state.settings && state.settings.activeSemester) || 1;
    var blob = Excel.buildAllTeachers3SheetZipBlob(state, sem);
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '교사별_기초자료_3시트_일괄.zip';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    Common.showToast('교사별 3시트(.xlsx) ZIP 파일을 다운로드했습니다.', 'success');
  }

  async function handleUpload3SheetFiles(e) {
    var files = e.target && e.target.files;
    if (!files || !files.length || !Excel || !state) return;
    try {
      var workbooks = [];
      for (var i = 0; i < files.length; i++) {
        var ab = await files[i].arrayBuffer();
        var sheets = await Excel.parseAllSheetsFromXlsxBuffer(new Uint8Array(ab));
        workbooks.push({ fileName: files[i].name, sheets: sheets });
      }
      var res = Excel.integrateTeacher5SheetWorkbooks ? Excel.integrateTeacher5SheetWorkbooks(state, workbooks) : Excel.integrateTeacher3SheetWorkbooks(state, workbooks);
      state.teacherSubmissionStatus = res.teacherSubmissionStatus || {};
      state.adminVsFileConflicts = res.adminVsFileConflicts || [];
      await server.saveCollection('submissions', res.submissions);
      await server.saveCollection('teacherRequests', res.teacherRequests);
      var mRes = await server.saveMasterData({ teachers: res.teachers, assignments: res.assignments });
      if (mRes.ok) {
        state = mRes.data;
        state.teacherSubmissionStatus = res.teacherSubmissionStatus || {};
        state.adminVsFileConflicts = res.adminVsFileConflicts || [];
        renderAll();
      }
      var msg = '파일 통합 완료! 수정 제출 ' + res.submissions.length + '명 · 미배정 ' + res.unassignedList.length + '건 · 중복 ' + res.duplicateConflicts.length + '건';
      if (res.legacyWarnings && res.legacyWarnings.length > 0) {
        msg = '⚠ ' + res.legacyWarnings[0] + ' | ' + msg;
      }
      Common.showToast(msg, (res.ok && !(res.legacyWarnings && res.legacyWarnings.length)) ? 'success' : 'warn');
    } catch (err) {
      Common.showToast('파일 통합 오류: ' + err.message, 'error');
    } finally {
      e.target.value = '';
    }
  }

  async function handleStep5ProceedDefault() {
    if (!state || !Excel) return;
    var res = Excel.integrateTeacher5SheetWorkbooks ? Excel.integrateTeacher5SheetWorkbooks(state, []) : Excel.integrateTeacher3SheetWorkbooks(state, []);
    state.teachers = res.teachers;
    state.assignments = res.assignments;
    state.teacherSubmissionStatus = res.teacherSubmissionStatus || {};
    state.adminVsFileConflicts = res.adminVsFileConflicts || [];
    if (!res.ok) {
      renderMasterData();
      var errMsg = res.missingNegotiationMessage || (res.duplicateConflicts[0] && res.duplicateConflicts[0].detail) || '협의 결과 또는 빠짐/겹침을 확인하세요.';
      Common.showToast(errMsg, 'error');
      return;
    }
    var mRes = await server.saveMasterData({ teachers: state.teachers, assignments: state.assignments });
    if (mRes && mRes.ok) state = mRes.data;
    await confirmWizardStep(5);
  }

  function renderHourAdjustHelper() {
    var bodyEl = document.getElementById('hour-adjust-body');
    var selEl = document.getElementById('adjust-grade-select');
    if (!bodyEl || !state) return;
    var key = (selEl && selEl.value) || '2-1';
    var parts = key.split('-');
    var distKey = 'fixed33_dist_' + parts[0] + '_' + parts[1];
    var dist = state.settings && state.settings[distKey];
    if (!Array.isArray(dist) || !dist.length) {
      bodyEl.innerHTML = '<div class="muted">' + parts[0] + '학년 ' + parts[1] + '학기에 선택된 고정 배분안이 없습니다. [시간표 생성 → 7단계]에서 배분안을 선택하세요.</div>';
      return;
    }
    var adjustedBySubj = {};
    (state.changes || []).forEach(function (ch) {
      if (ch.status !== 'applied' || ch.reasonType !== '시수 조정') return;
      (ch.items || []).forEach(function (it) {
        if (it.fromSubject) adjustedBySubj[it.fromSubject] = (adjustedBySubj[it.fromSubject] || 0) - 1;
        if (it.toSubject) adjustedBySubj[it.toSubject] = (adjustedBySubj[it.toSubject] || 0) + 1;
      });
    });
    var rows = dist.filter(function (d) { return d.diffHours !== 0; }).map(function (d) {
      var delta = adjustedBySubj[d.subject] || 0;
      var remaining = d.diffHours + delta;
      var badgeCls = remaining > 0 ? 'badge-primary' : (remaining < 0 ? 'badge-warn-stripe' : 'badge-done');
      var statusTxt = remaining > 0 ? ('+' + remaining + '시간 줄이기 필요') : (remaining < 0 ? (Math.abs(remaining) + '시간 보충 필요') : '조정 완료');
      return '<span class="badge ' + badgeCls + '" style="margin:3px 4px;padding:5px 10px;">' +
        Common.escapeHtml(d.subject) + ': ' + statusTxt + '</span>';
    });
    bodyEl.innerHTML = rows.length
      ? ('<div style="display:flex;flex-wrap:wrap;gap:4px;">' + rows.join('') + '</div>')
      : '<div class="badge badge-done">모든 과목 시수 조정이 완료되었습니다.</div>';
  }

  // ===== 2단계: 17주 고정 시간표 조합 도우미 (개발 지침 4·8·9·10장, 2026-12-11 Claude) =====
  // 계산은 TT17(src/tt17.js) 순수 함수, 여기서는 그리기·입력·저장만 한다. 학년×학기마다 상태 하나(settings.tt17_<학년>_<학기>).
  var tt17View = { key: '', g: 0, sem: 0, st: null, open: false, saveTimer: null };
  var TT17_STEPS = ['① 편제 입력', '② 제안 선택', '③ 고정 순서', '④ 교과 올림/내림', '⑤ 동아리 운영', '⑥ 학자시 처리', '⑦ 결과·비교'];

  function tt17LoadState(g, sem) {
    var key = 'tt17_' + g + '_' + sem;
    var saved = state.settings && state.settings[key];
    if (typeof saved === 'string') { try { saved = JSON.parse(saved); } catch (e) { saved = null; } }
    var st;
    if (saved && Array.isArray(saved.rows) && saved.rows.length) {
      st = Object.assign(TT17.defaultState(), saved);
    } else {
      st = TT17.defaultState(g + '학년 ' + sem + '학기', TT17.rowsFromCurriculum(getActiveCurriculumRows(), g, sem));
      st.hak = { mode: 'fixed', weeks: [] };
      st.step = 1; // 처음 열면 ② 제안부터 보여 준다 (편제는 1단계에서 이미 읽음)
    }
    st.label = st.label || (g + '학년 ' + sem + '학기');
    return st;
  }

  function tt17Open(g, sem) {
    var box = document.getElementById('tt17-helper-box');
    if (!box || typeof TT17 === 'undefined') return;
    if (!getActiveCurriculumRows().length) { Common.showToast('먼저 1단계에서 교육과정 편제를 반영하세요.', 'warn'); return; }
    tt17View.g = g; tt17View.sem = sem; tt17View.key = g + '-' + sem;
    tt17View.st = tt17LoadState(g, sem);
    tt17View.open = true;
    tt17Render();
    if (box.scrollIntoView) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function tt17Persist() {
    if (!tt17View.st) return;
    clearTimeout(tt17View.saveTimer);
    var key = 'tt17_' + tt17View.g + '_' + tt17View.sem;
    var snap = JSON.parse(JSON.stringify(tt17View.st));
    state.settings[key] = snap;
    tt17View.saveTimer = setTimeout(function () {
      var p = {};
      p[key] = snap;
      saveStep2Settings(p);
    }, 700);
  }

  // 입력이 바뀌면 버튼 없이 바로: 저장(지연) + 다시 계산·그리기
  function tt17Changed(keepFocusSel) {
    tt17Persist();
    tt17Render(keepFocusSel);
  }

  function tt17WeekToggles(attr, selected, extraFn) {
    return '<div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:6px;">' + TT17.WEEKS.map(function (w) {
      var on = selected.indexOf(w) !== -1;
      return '<button type="button" class="btn btn-sm ' + (on ? 'btn-primary' : 'btn-secondary') + '" style="min-width:46px;padding:4px 6px;" ' + attr + '="' + w + '">' +
        w + '주' + (extraFn ? extraFn(w) : '') + '</button>';
    }).join('') + '</div>';
  }

  var TT17_BAD = 'background:var(--danger-bg);color:var(--danger);';

  function tt17StepBody(step, st, res, props) {
    var esc = Common.escapeHtml;
    var kinds = ['교과', '학자시', '창체', '동아리', '고정 활동'];
    if (step === 0) {
      var nonDiv = st.rows.filter(function (r) { return (Number(r.hours) || 0) % 17 !== 0; }).length;
      return '<div style="overflow-x:auto;"><table class="table" style="min-width:720px;font-size:0.88rem;"><thead><tr><th>과목</th><th>구분</th><th>학기 시수</th><th>÷17</th><th>17주 고정 가능?</th><th>추정 원인</th><th></th></tr></thead><tbody>' +
        st.rows.map(function (r, i) {
          var h = Number(r.hours) || 0;
          var q = Math.floor(h / 17);
          var rr = h % 17;
          return '<tr><td><input class="input" style="min-width:120px;" data-tt17-name="' + i + '" value="' + esc(r.name) + '"></td>' +
            '<td><select class="select" data-tt17-kind="' + i + '">' + kinds.map(function (k) { return '<option' + (k === r.kind ? ' selected' : '') + '>' + k + '</option>'; }).join('') + '</select></td>' +
            '<td><input class="input" type="number" min="0" style="width:80px;" data-tt17-hours="' + i + '" value="' + h + '"></td>' +
            '<td>' + (Math.round(h / 17 * 100) / 100) + '</td>' +
            '<td>' + (rr === 0 ? '<span class="badge badge-done">딱 맞음</span>' : '<span style="color:var(--warn);">17×' + q + ' + ' + rr + '</span>') + '</td>' +
            '<td class="muted">' + esc(rr === 0 ? '' : TT17.cause(h)) + '</td>' +
            '<td><button type="button" class="btn btn-sm btn-secondary" data-tt17-del="' + i + '">삭제</button></td></tr>';
        }).join('') +
        '<tr><td colspan="2"><strong>합계</strong> <button type="button" class="btn btn-sm btn-secondary" id="tt17-add-row">+행</button></td><td><strong>' + res.total + '</strong></td>' +
        '<td colspan="4">' + (res.total === 561 ? '<span class="badge badge-done">561 맞음</span>' : '<span class="badge" style="' + TT17_BAD + '">561과 ' + (res.total - 561 > 0 ? '+' : '') + (res.total - 561) + '</span>') +
        ' · 비배수 ' + nonDiv + '건</td></tr></tbody></table></div>' +
        '<div class="muted" style="font-size:0.84rem;margin:6px 0;">17로 나누어떨어지지 않는 과목은 주로 <strong>학교자율시간을 만들려고 교과를 1주씩 줄여서</strong> 생깁니다(예: 주 4칸 × 16주 = 64). 이런 과목은 주 4칸으로 고정하고 한 주만 자리를 비켜 주면(올림) 17주 고정 시간표가 됩니다.</div>' +
        '<textarea id="tt17-paste" class="input" rows="3" style="width:100%;" placeholder="붙여넣기: 줄마다 과목 [탭/쉼표/공백] 시수 (예: 국어 64)"></textarea>' +
        '<div class="controls-row" style="flex-wrap:wrap;gap:6px;margin-top:6px;">' +
          '<button type="button" class="btn btn-sm btn-secondary" id="tt17-paste-apply">붙여넣기 적용</button>' +
          '<button type="button" class="btn btn-sm btn-secondary" id="tt17-from-app">앱 편제(1단계)에서 다시 불러오기</button>' +
          '<button type="button" class="btn btn-sm btn-secondary" id="tt17-sample">예시로 되돌리기</button>' +
          '<button type="button" class="btn btn-sm btn-secondary" id="tt17-preset21">편제표 2학년 1학기 불러오기</button>' +
          (st.label === '예시' ? '<span class="badge" style="background:var(--warn-bg);color:var(--warn);">예시 숫자</span>' : '') +
        '</div>';
    }
    if (step === 1) {
      return '<div class="card" style="padding:10px 12px;margin:0 0 8px;"><strong>편제 진단</strong><ul style="margin:6px 0 0 18px;font-size:0.9rem;">' +
        TT17.diagnose(st).map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul></div>' +
        '<div class="controls-row" style="flex-wrap:wrap;gap:10px;margin-bottom:8px;font-size:0.9rem;">' +
          '<label>다른 학년 공통 창체 칸 수(스클 제외) <input class="input" type="number" min="0" max="6" style="width:60px;" id="tt17-common" value="' + Number(st.common) + '"></label>' +
          '<label>행사 주간 <input class="input" type="number" min="1" max="17" style="width:60px;" id="tt17-event" value="' + Number(st.eventWeek) + '">주</label></div>' +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:8px;">' + props.map(function (c, ci) {
          var r = c.result;
          var hakTxt = !r.hakH ? '없음' : (c.cfg.hak.mode === 'fixed' ? '고정 칸(주 ' + (r.hakH / 17) + '칸)' : '주차별 분산(' + c.cfg.hak.weeks.length + '주)');
          return '<div class="card" style="padding:10px 12px;margin:0;border:2px solid ' + (c.recommended ? '#22C55E' : (c.ok ? 'var(--border)' : '#EF4444')) + ';">' +
            '<div>' + (c.recommended ? '<span class="badge badge-done">추천</span> ' : (c.ok ? '<span class="badge badge-primary">가능</span> ' : '<span class="badge" style="' + TT17_BAD + '">불가</span> ')) +
            '<strong>' + esc(c.title) + '</strong></div>' +
            '<div class="muted" style="font-size:0.85rem;margin-top:2px;">' + esc(c.desc) + '</div>' +
            (c.recommended ? '<div style="font-size:0.85rem;margin-top:4px;color:var(--success);">' + esc(c.reason) + '</div>' : '') +
            (c.ok ? '<div style="font-size:0.86rem;margin-top:6px;line-height:1.6;">전 학년 창체 시간 일치: <strong>' + (c.match ? '예' : '아니오') + '</strong><br>시간표 바뀌는 주: <strong>' + r.changedWeeks + '주</strong> · 교과 변동: <strong>' + r.changes + '건</strong><br>창체→교체: <strong>' + r.swaps + '회</strong> · 학자시: <strong>' + hakTxt + '</strong></div>'
              : '<div style="font-size:0.85rem;margin-top:6px;color:var(--danger);">' + esc(r.errors[0] || '') + '</div>') +
            '<div style="font-size:0.83rem;margin-top:6px;">' + c.pros.map(function (t) { return '<div>👍 ' + esc(t) + '</div>'; }).join('') +
              c.cons.map(function (t) { return '<div style="color:#92400E;">⚠ ' + esc(t) + '</div>'; }).join('') + '</div>' +
            '<button type="button" class="btn btn-sm ' + (c.recommended ? 'btn-primary' : 'btn-secondary') + '" style="margin-top:8px;" data-tt17-pick="' + ci + '"' + (c.ok ? '' : ' disabled') + '>이 안으로 진행</button>' +
          '</div>';
        }).join('') + '</div>';
    }
    if (step === 2) {
      var maxCh = Math.max(Math.floor(res.chH / 17), Number(st.common) || 0, Number(st.chFixed) || 0);
      var opts = [];
      for (var c2 = 0; c2 <= maxCh; c2++) {
        var flex = res.chH - 17 * c2;
        opts.push('<option value="' + c2 + '"' + (c2 === Number(st.chFixed) ? ' selected' : '') + '>' + c2 + '칸 — ' +
          (flex >= 0 ? '변동 창체 ' + flex + '시간' : '창체 칸 중 ' + (-flex) + '회는 교과·학자시로 교체') + (c2 === Number(st.common) && c2 > 0 ? ' · 전 학년 공통' : '') + '</option>');
      }
      var html = '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:8px;">' +
        '<button type="button" class="card" style="text-align:left;padding:10px 12px;margin:0;cursor:pointer;border:2px solid ' + (st.order === 'subject' ? 'var(--primary)' : 'var(--border)') + ';" data-tt17-order="subject"><strong>교과 먼저</strong><div class="muted" style="font-size:0.85rem;">창체 0칸. 교과를 먼저 고정하고 남는 칸을 창체로 씁니다.</div></button>' +
        '<button type="button" class="card" style="text-align:left;padding:10px 12px;margin:0;cursor:pointer;border:2px solid ' + (st.order === 'changche' ? 'var(--primary)' : 'var(--border)') + ';" data-tt17-order="changche"><strong>창체 먼저</strong><div class="muted" style="font-size:0.85rem;">이 학년 창체 시수만큼(' + Math.floor(res.chH / 17) + '칸) 먼저 고정합니다.</div></button></div>' +
        '<div style="margin-top:10px;font-size:0.9rem;">창체 고정 칸 <select class="select" id="tt17-chfixed">' + opts.join('') + '</select></div>';
      if (res.chFlex < 0) {
        var plan = (st.swapWeeks && st.swapWeeks.length) ? st.swapWeeks : res.weeks.filter(function (o) { return o.swap; }).map(function (o) { return o.w; });
        html += '<div class="card" style="padding:10px 12px;margin:8px 0 0;"><strong>교체 주차</strong> <span class="muted" style="font-size:0.85rem;">(' + (st.swapWeeks && st.swapWeeks.length ? '직접 고름' : '자동 배치') + ' · 교체 ' + (-res.chFlex) + '회)</span>' +
          '<div class="muted" style="font-size:0.84rem;margin-top:4px;">다른 학년이 학급자치처럼 학년별로 따로 하는 주를 고르세요. 전교 행사·동아리 주는 피하는 게 좋습니다.</div>' +
          tt17WeekToggles('data-tt17-swapw', plan, function (w) { var o = res.weeks[w - 1]; return o && o.swap ? ' ·' + o.swap : ''; }) +
          '<button type="button" class="btn btn-sm btn-secondary" style="margin-top:6px;" id="tt17-swap-auto">자동 배치로</button></div>';
      }
      return html;
    }
    if (step === 3) {
      var subs = res.subjects.filter(function (s) { return s.mode !== 'exact'; });
      return '<div class="controls-row" style="gap:6px;margin-bottom:8px;"><button type="button" class="btn btn-sm btn-secondary" data-tt17-allmode="ceil">모두 올림</button>' +
        '<button type="button" class="btn btn-sm btn-secondary" data-tt17-allmode="floor">모두 내림</button><button type="button" class="btn btn-sm btn-secondary" data-tt17-allmode="auto">자동</button></div>' +
        (subs.length ? '<div style="overflow-x:auto;"><table class="table" style="font-size:0.88rem;"><thead><tr><th>교과</th><th>학기 시수</th><th>방법</th><th>추정 원인</th></tr></thead><tbody>' + subs.map(function (s) {
          var q = Math.floor(s.hours / 17);
          var r = s.hours % 17;
          return '<tr><td>' + esc(s.name) + '</td><td>' + s.hours + '</td><td><select class="select" data-tt17-mode="' + esc(s.name) + '">' +
            '<option value="ceil"' + (s.mode === 'ceil' ? ' selected' : '') + '>올림: 주 ' + (q + 1) + '칸, ' + (17 - r) + '주는 빠짐</option>' +
            '<option value="floor"' + (s.mode === 'floor' ? ' selected' : '') + '>내림: 주 ' + q + '칸, ' + r + '주는 1시간 추가</option></select></td><td class="muted">' + esc(TT17.cause(s.hours)) + '</td></tr>';
        }).join('') + '</tbody></table></div>' : '<div class="muted">17로 나누어떨어지지 않는 교과가 없습니다.</div>');
    }
    if (step === 4) {
      var cm = st.club.mode;
      return (res.clubH ? '<div class="muted" style="font-size:0.88rem;">동아리 ' + res.clubH + '시간</div>' : '<div class="muted" style="margin-bottom:6px;">이 편제에는 동아리 행이 없습니다.</div>') +
        '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;">' +
        [['weekly', '매주 고정'], ['inside', '창체 고정 칸 안에서'], ['block', '월 1회 모아서(블록)']].map(function (m) {
          return '<button type="button" class="btn btn-sm ' + (cm === m[0] ? 'btn-primary' : 'btn-secondary') + '" data-tt17-club="' + m[0] + '">' + m[1] + '</button>';
        }).join('') + '</div>' +
        (cm === 'block' ? '<div style="margin-top:8px;"><span class="muted" style="font-size:0.85rem;">프리셋</span> ' +
          [['4,8,12,16', '월 1회'], ['5,10,15', '3회'], ['2,4,6,8,10,12,14,16', '격주'], ['17', '한 주에 통째로(17주)']].map(function (p) {
            return '<button type="button" class="btn btn-sm btn-secondary" data-tt17-clubpreset="' + p[0] + '">' + p[1] + '</button>';
          }).join(' ') +
          tt17WeekToggles('data-tt17-clubw', st.club.weeks || [], function (w) { var o = res.weeks[w - 1]; return o && o.club ? ' ·' + o.club + 'h' : ''; }) + '</div>' : '');
    }
    if (step === 5) {
      var hm = st.hak.mode;
      return (res.hakH ? '<div class="muted" style="font-size:0.88rem;">학자시 ' + res.hakH + '시간</div>' : '<div class="muted">이 편제에는 학자시 행이 없습니다.</div>') +
        '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;">' +
        [['fixed', '매주 고정 칸'], ['weeks', '주차를 정해 넣기']].map(function (m) {
          return '<button type="button" class="btn btn-sm ' + (hm === m[0] ? 'btn-primary' : 'btn-secondary') + '" data-tt17-hak="' + m[0] + '">' + m[1] + '</button>';
        }).join('') + '</div>' +
        (hm === 'weeks' ? '<div style="margin-top:8px;"><span class="muted" style="font-size:0.85rem;">프리셋</span> ' +
          '<button type="button" class="btn btn-sm btn-secondary" data-tt17-hakpreset="one">한 주에 몰기(9주)</button> ' +
          '<button type="button" class="btn btn-sm btn-secondary" data-tt17-hakpreset="even">고르게 나누기(동아리 주 피함)</button> ' +
          '<button type="button" class="btn btn-sm btn-secondary" data-tt17-hakpreset="club">동아리 주와 같은 주</button>' +
          tt17WeekToggles('data-tt17-hakw', st.hak.weeks || [], function (w) { var o = res.weeks[w - 1]; return o && o.hak ? ' ·' + o.hak + 'h' : ''; }) + '</div>' : '');
    }
    // ⑦ 결과
    var sumFixed = res.fixed.reduce(function (a, f) { return a + f.slots; }, 0);
    var grp = function (arr) { var m = {}; arr.forEach(function (n) { m[n] = (m[n] || 0) + 1; }); return Object.keys(m).map(function (n) { return n + (m[n] > 1 ? ' ×' + m[n] : ''); }).join(', '); };
    return (res.errors.length ? res.errors.map(function (e) { return '<div class="card" style="padding:8px 12px;margin:0 0 6px;border:2px solid #EF4444;color:var(--danger);font-size:0.9rem;">✗ ' + esc(e) + '</div>'; }).join('')
        : '<div class="card" style="padding:8px 12px;margin:0 0 6px;border:2px solid #22C55E;color:var(--success);font-weight:700;">✓ 33칸 × 17주가 매주 맞습니다.</div>') +
      res.warnings.map(function (e) { return '<div style="color:var(--warn);font-size:0.88rem;">⚠ ' + esc(e) + '</div>'; }).join('') +
      '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px;align-items:start;">' +
        '<div><strong>학생 안내용 기본 시간표</strong><table class="table" style="font-size:0.88rem;margin-top:4px;"><thead><tr><th>항목</th><th>주당 칸</th></tr></thead><tbody>' +
          res.fixed.map(function (f) { return '<tr><td>' + esc(f.name) + ' <span class="muted">(' + esc(f.kind) + ')</span></td><td>' + f.slots + '</td></tr>'; }).join('') +
          '<tr><td>변동 칸 (기본 표시 "창체")</td><td>' + Math.max(0, res.R) + '</td></tr><tr><td><strong>합계</strong></td><td><strong>' + (sumFixed + Math.max(0, res.R)) + '</strong></td></tr></tbody></table></div>' +
        '<div class="card" style="padding:10px 12px;margin:0;font-size:0.88rem;line-height:1.7;"><strong>요약</strong><br>교과 변동 ' + res.changes + '건 · 창체→교체 ' + res.swaps + '회<br>시간표 바뀌는 주 ' + res.changedWeeks + '주 · 주당 창체 ' + res.chMin + '~' + res.chMax + '칸</div>' +
      '</div>' +
      '<div style="overflow-x:auto;margin-top:8px;"><table class="table" style="min-width:760px;font-size:0.84rem;"><thead><tr><th>주</th><th>빠지는 교과</th><th>추가 교과</th><th>창체→교체</th><th>동아리</th><th>학자시</th><th>창체</th><th>검증(33)</th></tr></thead><tbody>' +
        res.weeks.map(function (o) {
          // 그 주 33칸 = 고정 칸 − 비켜 준 교과 − 교체한 창체 칸 + 변동 칸 + (비켜 준 자리·교체한 자리에 들어간 동아리·학자시·추가 교과·창체)
          var used = (sumFixed - o.gives.length - o.swap) + o.club + o.hak + o.needs.length + o.ch;
          var okW = o.ch >= 0 && used === 33;
          return '<tr' + (o.gives.length || o.needs.length || o.swap ? ' style="background:var(--changed-bg);"' : '') + '><td>' + o.w + '</td><td>' + esc(grp(o.gives)) + '</td><td>' + esc(grp(o.needs)) + '</td><td>' + (o.swap || '') + '</td><td>' + (o.club || '') + '</td><td>' + (o.hak || '') + '</td><td>' + o.ch + '</td><td>' + (okW ? '✓ 33' : '<span style="color:var(--danger);">✗ ' + used + '</span>') + '</td></tr>';
        }).join('') + '</tbody></table></div>' +
      '<div class="controls-row" style="flex-wrap:wrap;gap:6px;margin-top:8px;">' +
        '<input class="input" id="tt17-save-name" placeholder="조합 이름 (예: 공통 창체안)" style="min-width:200px;">' +
        '<button type="button" class="btn btn-sm btn-secondary" id="tt17-save">이 조합 저장</button>' +
        '<button type="button" class="btn btn-sm btn-secondary" id="tt17-json">JSON 복사</button>' +
        '<button type="button" class="btn btn-sm btn-primary" id="tt17-apply"' + (res.ok ? '' : ' disabled') + '>이 조합을 2단계에 반영 (수업배정 다시 만들기)</button>' +
      '</div>' +
      ((st.saved || []).length ? '<div style="overflow-x:auto;margin-top:8px;"><table class="table" style="min-width:760px;font-size:0.84rem;"><thead><tr><th>이름</th><th>창체 고정</th><th>동아리</th><th>학자시</th><th>변동 칸</th><th>교과 변동</th><th>바뀌는 주</th><th>창체/주</th><th>상태</th><th></th></tr></thead><tbody>' +
        st.saved.map(function (sv, si) {
          var rr = TT17.compute(TT17.withCfg(st, sv.cfg));
          var cl = sv.cfg.club || {};
          var hk = sv.cfg.hak || {};
          var clubTxt = cl.mode === 'weekly' ? '매주' : (cl.mode === 'inside' ? '창체 칸 안' : '블록 ' + (cl.weeks || []).join('·'));
          var hakTxt2 = hk.mode === 'fixed' ? '고정' : '주차 ' + (hk.weeks || []).length + '주';
          return '<tr><td>' + esc(sv.name) + '</td><td>' + rr.chFixed + '</td><td>' + esc(clubTxt) + '</td><td>' + hakTxt2 + '</td><td>' + rr.R + '</td><td>' + rr.changes + '</td><td>' + rr.changedWeeks + '</td><td>' + rr.chMin + '~' + rr.chMax + '</td>' +
            '<td>' + (rr.ok ? '<span class="badge badge-done">맞음</span>' : '<span style="color:var(--danger);">확인 필요</span>') + '</td>' +
            '<td><button type="button" class="btn btn-sm btn-secondary" data-tt17-load="' + si + '">불러오기</button> <button type="button" class="btn btn-sm btn-secondary" data-tt17-unsave="' + si + '">삭제</button></td></tr>';
        }).join('') + '</tbody></table></div>' : '');
  }

  function tt17Render(keepFocusSel) {
    var box = document.getElementById('tt17-helper-box');
    if (!box) return;
    if (!tt17View.open || !tt17View.st) { box.innerHTML = ''; return; }
    var st = tt17View.st;
    var esc = Common.escapeHtml;
    var res = TT17.compute(st);
    var props = TT17.proposals(st);
    var step = Math.max(0, Math.min(6, Number(st.step) || 0));
    var caret = null;
    if (keepFocusSel && document.activeElement && box.contains(document.activeElement)) {
      try { caret = document.activeElement.selectionStart; } catch (e) { caret = null; }
    }
    var tabs = '<div style="display:flex;flex-wrap:wrap;gap:4px;margin:8px 0;">' + TT17_STEPS.map(function (t, i) {
      return '<button type="button" class="btn btn-sm ' + (i === step ? 'btn-primary' : 'btn-secondary') + '" data-tt17-step="' + i + '">' + t + '</button>';
    }).join('') + '</div>';
    var bar = '<div style="position:sticky;bottom:72px;z-index:5;margin-top:10px;padding:8px 12px;background:var(--surface);box-shadow:0 -2px 8px rgba(0,0,0,0.08);border:1px solid var(--border);border-radius:8px;display:flex;flex-wrap:wrap;gap:12px;align-items:center;font-size:0.88rem;">' +
      '<button type="button" class="btn btn-sm btn-secondary" id="tt17-prev"' + (step === 0 ? ' disabled' : '') + '>◀ 이전</button>' +
      '<span>합계 <strong>' + res.total + '/561</strong></span><span>변동 칸 <strong>' + res.R + '</strong></span><span>교과 변동 <strong>' + res.changes + '</strong>건</span>' +
      (res.ok ? '<span class="badge badge-done">33×17 맞음</span>' : '<span class="badge" style="' + TT17_BAD + '">확인 필요 ' + res.errors.length + '</span>') +
      '<button type="button" class="btn btn-sm btn-primary" id="tt17-next" style="margin-left:auto;"' + (step === 6 ? ' disabled' : '') + '>다음 ▶</button></div>';
    box.innerHTML = '<div class="card" id="tt17-card" style="padding:12px;margin:0 0 12px;border:2px solid var(--primary);">' +
      '<div class="controls-row" style="justify-content:space-between;flex-wrap:wrap;gap:6px;"><div><strong>17주 고정 시간표 조합 도우미</strong> · ' + esc(st.label) +
        (st.pickedTitle ? ' <span class="badge badge-primary">' + esc(st.pickedTitle) + '</span>' : '') + '</div>' +
      '<button type="button" class="btn btn-sm btn-secondary" id="tt17-close">닫기</button></div>' + tabs + tt17StepBody(step, st, res, props) + bar + '</div>';
    tt17Bind(box, res, props);
    if (keepFocusSel) {
      var el = box.querySelector(keepFocusSel);
      if (el) { el.focus(); try { if (caret != null) el.setSelectionRange(caret, caret); } catch (e) { /* number input */ } }
    }
  }

  function tt17Bind(box, res, props) {
    var st = tt17View.st;
    var q = function (sel) { return box.querySelector(sel); };
    var each = function (sel, fn) { box.querySelectorAll(sel).forEach(fn); };
    var on = function (sel, ev, fn) { var el = q(sel); if (el) el.addEventListener(ev, fn); };
    var click = function (sel, fn) { each(sel, function (b) { b.addEventListener('click', function () { fn(b); }); }); };
    var toggle = function (arr, w) { var i = arr.indexOf(w); if (i === -1) arr.push(w); else arr.splice(i, 1); arr.sort(function (a, b) { return a - b; }); };
    var copy = function (o) { return JSON.parse(JSON.stringify(o)); };
    var evenHakWeeks = function () {
      var w = TT17.hakOpts(st, st.club.mode === 'block' ? st.club.weeks : []).filter(function (h) { return h.mode === 'weeks'; })[0];
      return w ? w.weeks : [];
    };
    click('[data-tt17-step]', function (b) { st.step = Number(b.getAttribute('data-tt17-step')); tt17Changed(); });
    on('#tt17-prev', 'click', function () { st.step = Math.max(0, st.step - 1); tt17Changed(); });
    on('#tt17-next', 'click', function () { st.step = Math.min(6, st.step + 1); tt17Changed(); });
    on('#tt17-close', 'click', function () { tt17View.open = false; tt17Render(); });
    // ① 편제
    each('[data-tt17-name]', function (el) { el.addEventListener('input', function () { var i = Number(el.getAttribute('data-tt17-name')); st.rows[i].name = el.value; tt17Changed('[data-tt17-name="' + i + '"]'); }); });
    each('[data-tt17-hours]', function (el) { el.addEventListener('input', function () { var i = Number(el.getAttribute('data-tt17-hours')); st.rows[i].hours = Number(el.value) || 0; tt17Changed('[data-tt17-hours="' + i + '"]'); }); });
    each('[data-tt17-kind]', function (el) { el.addEventListener('change', function () { st.rows[Number(el.getAttribute('data-tt17-kind'))].kind = el.value; tt17Changed(); }); });
    click('[data-tt17-del]', function (b) { st.rows.splice(Number(b.getAttribute('data-tt17-del')), 1); tt17Changed(); });
    on('#tt17-add-row', 'click', function () { st.rows.push({ name: '새 과목', hours: 0, kind: '교과' }); tt17Changed(); });
    on('#tt17-paste-apply', 'click', function () {
      var rows = TT17.parsePaste((q('#tt17-paste') || {}).value);
      if (!rows.length) { Common.showToast('붙여넣을 줄이 없습니다. "과목 시수" 형식으로 넣어 주세요.', 'warn'); return; }
      st.rows = rows; st.modes = {}; st.label = tt17View.g + '학년 ' + tt17View.sem + '학기'; tt17Changed();
    });
    on('#tt17-from-app', 'click', function () {
      st.rows = TT17.rowsFromCurriculum(getActiveCurriculumRows(), tt17View.g, tt17View.sem); st.modes = {}; st.label = tt17View.g + '학년 ' + tt17View.sem + '학기'; tt17Changed();
    });
    on('#tt17-sample', 'click', function () { var s2 = TT17.sampleState(); s2.saved = st.saved || []; tt17View.st = s2; tt17Changed(); });
    on('#tt17-preset21', 'click', function () { st.rows = copy(TT17.PRESET_2_1); st.modes = {}; st.label = '2학년 1학기'; st.step = 1; tt17Changed(); });
    // ② 제안
    on('#tt17-common', 'input', function (e) { st.common = Number(e.target.value) || 0; tt17Changed('#tt17-common'); });
    on('#tt17-event', 'input', function (e) { st.eventWeek = Math.max(1, Math.min(17, Number(e.target.value) || 17)); tt17Changed('#tt17-event'); });
    click('[data-tt17-pick]', function (b) {
      var c = props[Number(b.getAttribute('data-tt17-pick'))];
      Object.keys(c.cfg).forEach(function (k) { st[k] = copy(c.cfg[k]); });
      st.pickedTitle = c.title; st.step = 6; tt17Changed();
    });
    // ③ 고정 순서
    click('[data-tt17-order]', function (b) {
      st.order = b.getAttribute('data-tt17-order');
      st.chFixed = st.order === 'subject' ? 0 : Math.floor(res.chH / 17);
      st.swapWeeks = []; tt17Changed();
    });
    on('#tt17-chfixed', 'change', function (e) { st.chFixed = Number(e.target.value) || 0; st.swapWeeks = []; tt17Changed(); });
    click('[data-tt17-swapw]', function (b) {
      if (!st.swapWeeks || !st.swapWeeks.length) st.swapWeeks = res.weeks.filter(function (o) { return o.swap; }).map(function (o) { return o.w; });
      toggle(st.swapWeeks, Number(b.getAttribute('data-tt17-swapw'))); tt17Changed();
    });
    on('#tt17-swap-auto', 'click', function () { st.swapWeeks = []; tt17Changed(); });
    // ④ 올림/내림
    each('[data-tt17-mode]', function (el) { el.addEventListener('change', function () { st.modes = st.modes || {}; st.modes[el.getAttribute('data-tt17-mode')] = el.value; tt17Changed(); }); });
    click('[data-tt17-allmode]', function (b) {
      var m = b.getAttribute('data-tt17-allmode');
      st.modes = {};
      if (m !== 'auto') res.subjects.forEach(function (s) { if (s.mode !== 'exact') st.modes[s.name] = m; });
      tt17Changed();
    });
    // ⑤ 동아리
    click('[data-tt17-club]', function (b) {
      st.club.mode = b.getAttribute('data-tt17-club');
      if (st.club.mode === 'block' && !(st.club.weeks || []).length) st.club.weeks = [4, 8, 12, 16];
      tt17Changed();
    });
    click('[data-tt17-clubpreset]', function (b) { st.club.weeks = b.getAttribute('data-tt17-clubpreset').split(',').map(Number); tt17Changed(); });
    click('[data-tt17-clubw]', function (b) { st.club.weeks = st.club.weeks || []; toggle(st.club.weeks, Number(b.getAttribute('data-tt17-clubw'))); tt17Changed(); });
    // ⑥ 학자시
    click('[data-tt17-hak]', function (b) {
      st.hak.mode = b.getAttribute('data-tt17-hak');
      if (st.hak.mode === 'weeks' && !(st.hak.weeks || []).length) st.hak.weeks = evenHakWeeks();
      tt17Changed();
    });
    click('[data-tt17-hakpreset]', function (b) {
      var p = b.getAttribute('data-tt17-hakpreset');
      st.hak.weeks = p === 'one' ? [9] : (p === 'club' ? (st.club.weeks || []).slice() : evenHakWeeks());
      tt17Changed();
    });
    click('[data-tt17-hakw]', function (b) { st.hak.weeks = st.hak.weeks || []; toggle(st.hak.weeks, Number(b.getAttribute('data-tt17-hakw'))); tt17Changed(); });
    // ⑦ 결과·비교
    var cfgOf = function () { return copy({ chFixed: st.chFixed, order: st.order, modes: st.modes || {}, club: st.club, hak: st.hak, swapWeeks: st.swapWeeks || [], common: st.common, eventWeek: st.eventWeek }); };
    on('#tt17-save', 'click', function () {
      var nm = ((q('#tt17-save-name') || {}).value || '').trim() || st.pickedTitle || ('조합 ' + ((st.saved || []).length + 1));
      st.saved = st.saved || [];
      st.saved.push({ name: nm, cfg: cfgOf() });
      tt17Changed();
      Common.showToast('"' + nm + '" 조합을 저장했습니다. 아래 비교표에서 다른 조합과 비교할 수 있습니다.', 'success');
    });
    click('[data-tt17-load]', function (b) {
      var sv = st.saved[Number(b.getAttribute('data-tt17-load'))];
      Object.keys(sv.cfg).forEach(function (k) { st[k] = copy(sv.cfg[k]); });
      st.pickedTitle = sv.name; tt17Changed();
    });
    click('[data-tt17-unsave]', function (b) { st.saved.splice(Number(b.getAttribute('data-tt17-unsave')), 1); tt17Changed(); });
    on('#tt17-json', 'click', function () {
      var txt = JSON.stringify(TT17.exportPlan(st, res), null, 2);
      var done = function () { Common.showToast('결과 JSON을 복사했습니다.', 'success'); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(done, function () { window.prompt('복사하세요', txt); });
      else window.prompt('복사하세요', txt);
    });
    on('#tt17-apply', 'click', function () { tt17ApplyToStep2(res); });
  }

  // 10장: 고른 조합 → 2단계 저장값(학년별 창체·스클 칸, 교과 칸 배분, 학자시 운영) + 주차 계획(tt17plan_<학년>_<학기>)
  function tt17ApplyToStep2(res) {
    var st = tt17View.st;
    var g = tt17View.g;
    var sem = tt17View.sem;
    if (!res.ok) { Common.showToast('33×17이 맞지 않는 조합은 반영할 수 없습니다. 오류를 먼저 고치세요.', 'warn'); return; }
    var curNames = getActiveCurriculumRows().filter(function (r) { return Number(r.grade) === g && Number(r.semester) === sem; })
      .map(function (r) { return String(r.subject || '').trim(); });
    var slotsOf = function (kind) { return res.fixed.filter(function (f) { return f.kind === kind; }).reduce(function (a, f) { return a + f.slots; }, 0); };
    var sp = slotsOf('고정 활동');
    var hakFixed = slotsOf('학자시');
    // 학생 기본 시간표에서 변동 칸은 '창체'로 보이므로: 창체 칸 = 고정 창체 + 매주 동아리 + 변동 칸
    var cr = res.chFixed + slotsOf('동아리') + Math.max(0, res.R);
    var dist = res.subjects.map(function (s) {
      return { subject: s.name, semesterHours: s.hours, q: Math.floor(s.hours / 17), r: s.hours % 17, weeklyHours: s.slots, diffHours: 17 * s.slots - s.hours };
    });
    if (hakFixed) {
      st.rows.filter(function (r) { return r.kind === '학자시'; }).forEach(function (r) {
        var h = Number(r.hours) || 0;
        dist.push({ subject: r.name, semesterHours: h, q: h / 17, r: 0, weeklyHours: h / 17, diffHours: 0 });
      });
    }
    var missing = dist.filter(function (d) { return curNames.indexOf(d.subject) === -1; }).map(function (d) { return d.subject; });
    if (missing.length) {
      Common.showToast('앱 편제에 없는 과목 이름이 있어 반영할 수 없습니다: ' + missing.join(', ') + '. ① 편제 입력에서 [앱 편제(1단계)에서 다시 불러오기]를 누르세요.', 'warn');
      return;
    }
    var T = 33 - cr - sp;
    var dsum = dist.reduce(function (a, d) { return a + d.weeklyHours; }, 0);
    if (dsum !== T) { Common.showToast('교과 칸 합(' + dsum + ')이 33 − 창체 ' + cr + ' − 스클 ' + sp + ' = ' + T + '과 다릅니다. 설정을 확인하세요.', 'error'); return; }
    var gfAll = JSON.parse(JSON.stringify((state.settings && state.settings.gradeFixedSlots) || {}));
    gfAll[g + '-' + sem] = Object.assign({ slotText: '수 6·7' }, gfAll[g + '-' + sem] || {}, { creativeSlots: cr, sportsSlots: sp });
    state.settings.gradeFixedSlots = gfAll;
    var p = { gradeFixedSlots: gfAll };
    p['autonomyOutside_' + g + '_' + sem] = res.hakH > 0 && hakFixed === 0;
    p['fixed33_' + g + '_' + sem] = 'TT17';
    p['fixed33_dist_' + g + '_' + sem] = dist;
    p['tt17plan_' + g + '_' + sem] = TT17.exportPlan(st, res);
    p['tt17_' + g + '_' + sem] = JSON.parse(JSON.stringify(st));
    clearTimeout(tt17View.saveTimer);
    return applyStep2Patch(g, sem, p, '17주 조합(' + (st.pickedTitle || '직접 조정') + ')');
  }

  // ===== 2단계: 주 33칸 고정 교과 배분 (가능한 조합 전부 + 직접 만들기 + 17주 고정 방법 안내) =====
  // 2026-12-10 Claude: 예전에는 후보 1~2개만 보여 줘서 원하는 조합을 고를 수 없었음
  var fixed33View = { key: '', show: 20, must: '' };

  // 2단계 설정을 저장하고, 그 학기 수업배정이 이미 있으면 담당 교사를 그대로 둔 채 바로 다시 만든다
  async function applyStep2Patch(g, sem, pPatch, label) {
    Object.keys(pPatch).forEach(function (k) { state.settings[k] = pPatch[k]; });
    var r = await saveStep2Settings(pPatch);
    if (!r || !r.ok) return;
    var curSem = (state.settings && Number(state.settings.activeSemester)) || 1;
    var hasRows = (state.assignments || []).some(function (a) { return Number(a.grade) === g && Number(a.semester || curSem) === sem; });
    if (hasRows && sem === curSem && state.curriculum && state.curriculum.length) {
      await regenerateAssignmentsFromCurriculum('2단계 변경(' + g + '학년): ' + label, true);
      renderAll();
      handleGenFixed33Candidates();
      Common.showToast(g + '학년 ' + sem + '학기 ' + label + '을 저장하고 수업배정에 바로 반영했습니다. (담당 교사 유지, 이전 목록 백업)', 'success');
    } else {
      renderGradeFixedSlotsBox();
      handleGenFixed33Candidates();
      Common.showToast(g + '학년 ' + sem + '학기 ' + label + '을 저장했습니다. [반영하고 다음 단계]에서 수업배정에 들어갑니다.', 'success');
    }
  }

  function saveFixed33Choice(g, sem, id, dist, label) {
    var pPatch = {};
    pPatch['fixed33_' + g + '_' + sem] = id;
    pPatch['fixed33_dist_' + g + '_' + sem] = dist;
    return applyStep2Patch(g, sem, pPatch, label);
  }

  function handleGenFixed33Candidates() {
    if (!state || !Core.generateFixed33Distributions) return;
    var cur = getActiveCurriculumRows();
    if (!cur.length) {
      Common.showToast('먼저 1단계에서 교육과정 편제를 반영하세요.', 'warn');
      return;
    }
    var g = Number((document.getElementById('plan-grade-select') && document.getElementById('plan-grade-select').value) || 2);
    var sem = Number((document.getElementById('plan-semester-select') && document.getElementById('plan-semester-select').value) || 1);
    var gfMap = (state.settings && state.settings.gradeFixedSlots) || {};
    var gfCfg = gfMap[g + '-' + sem] || { creativeSlots: 2, sportsSlots: (g === 1 && sem === 1 ? 0 : 1) };
    var res = Core.generateFixed33Distributions(cur, g, sem, {
      creativeSlots: gfCfg.creativeSlots,
      sportsSlots: gfCfg.sportsSlots,
      excludeSchoolAutonomy: Core.isAutonomyOutside(state.settings, g, sem), // 수업배정과 같은 기준(2단계에서 고른 학교자율 운영 방식)
      prioritySubjects: ['국어', '수학', '영어']
    });
    var scen = Core.analyzeGrade33Scenarios ? Core.analyzeGrade33Scenarios(cur, g, sem, {
      gradeFixedSlots: gfMap, settings: state.settings
    }) : null;
    var autoOutNow = Core.isAutonomyOutside(state.settings, g, sem);
    var viewKey = g + '-' + sem + '-' + res.subjectTargetSlots;
    if (fixed33View.key !== viewKey) fixed33View = { key: viewKey, show: 20, must: '' };
    var T = res.subjectTargetSlots;
    var items = res.items || [];
    var esc = Common.escapeHtml;

    var sumEl = document.getElementById('fixed33-summary');
    var boxEl = document.getElementById('fixed33-candidates-box');
    if (sumEl) {
      sumEl.innerHTML = g + '학년 ' + sem + '학기: 33 − 창체 ' + res.creativeSlots + '칸 − 스클 ' + res.sportsSlots +
        '칸 = <strong>교과 ' + T + '칸</strong> · 가능한 조합 <strong>' + (res.totalCombos || res.candidates.length) + '개</strong>';
    }
    if (!boxEl) return;
    if (!state.settings) state.settings = {};

    // 지금 저장된 안 (합이 교과 칸과 맞을 때만 유효)
    var savedId = state.settings['fixed33_' + g + '_' + sem] || '';
    var savedDist = state.settings['fixed33_dist_' + g + '_' + sem];
    var savedSum = Array.isArray(savedDist) ? savedDist.reduce(function (a, d) { return a + (Number(d.weeklyHours) || 0); }, 0) : -1;
    var savedValid = savedSum === T;
    var selectedId = savedValid ? savedId : (res.candidates[0] && res.candidates[0].id);
    var curWeekly = {};
    (savedValid ? savedDist : (res.candidates[0] ? res.candidates[0].distribution : [])).forEach(function (d) { curWeekly[d.subject] = Number(d.weeklyHours) || 0; });

    // 0) 편제를 그대로 넣으면 주 몇 시수인지 먼저 알려 주고, 33에 맞추는 방법들을 장단점과 함께 비교 (2026-12-10 Claude)
    var scenHtml = '';
    if (scen) {
      var a0 = scen.asIs;
      var overTxt = scen.over33 > 0 ? '<strong style="color:var(--danger);">주 ' + a0.total + '시수 → 33보다 ' + scen.over33 + '시간 많습니다.</strong>'
        : (scen.over33 < 0 ? '<strong style="color:var(--danger);">주 ' + a0.total + '시수 → 33보다 ' + (-scen.over33) + '시간 적습니다.</strong>' : '<strong>주 33시수로 딱 맞습니다.</strong>');
      scenHtml = '<div class="card" style="padding:12px;margin:0;border:2px solid ' + (scen.over33 ? '#EF4444' : '#22C55E') + ';">' +
        '<strong>먼저 확인: 편제를 그대로(과목 시수 ÷ 17을 반올림) 주간 시간표에 넣으면</strong>' +
        '<div style="margin-top:6px;font-size:0.92rem;">교과 ' + a0.subject + (a0.autonomy ? ' + 학교자율 ' + a0.autonomy : '') + ' + 창체 ' + a0.creative + ' + 스클 ' + a0.sports + ' = ' + overTxt + '</div>' +
        (scen.over33 ? '<div class="muted" style="margin-top:4px;font-size:0.84rem;">한 주는 33칸뿐이라 무엇을 줄이거나 시간표 밖으로 뺄지 정해야 합니다. 아래 방법들은 모두 33칸에 맞습니다. ' +
          '차이는 <strong>학기 중 옮겨야 할 시간</strong>(시간 교체·기간 운영으로 맞출 시간)과 운영 방식입니다.</div>' : '') +
      '</div>' +
      '<div style="margin-top:4px;"><strong>33시수에 맞추는 방법 ' + scen.scenarios.length + '가지</strong> <span class="muted" style="font-size:0.84rem;">(나중에 고칠 과목이 적은 순)</span></div>' +
      '<div class="muted" style="font-size:0.84rem;">가장 단순한 출발점: 편제에서 학교자율 때문에 1주씩 줄인 과목을 <strong>감축 전 시수(학기 시수÷17 반올림)</strong>로 되돌려 17주 고정 시간표를 만들고, ' +
        '줄인 1주분은 학교자율 운영 시간으로 씁니다. 33칸과 안 맞을 때만 가장 적은 과목을 ±1 하고, 그 과목만 학기 중에 고칩니다.</div>' +
      scen.scenarios.map(function (sc, si) {
        return '<div class="card" style="padding:10px 12px;margin:0;border:2px solid ' + (sc.isCurrent ? '#4C8DF6' : '#DCE3EE') + ';">' +
          '<div class="controls-row" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">' +
            '<div>' + (sc.recommended ? '<span class="badge badge-done" style="margin-right:4px;">추천: 가장 단순</span>' : '') +
              '<strong>' + esc(sc.title) + '</strong> <span class="muted" style="font-size:0.84rem;">→ 교과 ' + sc.subjectTargetSlots + '칸 · 조합 ' + sc.totalCombos + '개</span></div>' +
            '<button type="button" class="btn btn-sm ' + (sc.isCurrent ? 'btn-primary' : 'btn-secondary') + '" data-pick-scen="' + si + '">' + (sc.isCurrent ? '지금 이 방법' : '이 방법으로 하기') + '</button>' +
          '</div>' +
          '<div style="margin-top:4px;font-size:0.9rem;">나중에 고칠 과목: <strong>' + (sc.fixSubjects.length ? sc.fixSubjects.length + '개 (' + esc(sc.fixSubjects.join('·')) + ' ±1)' : '없음 (감축 전 시수 그대로 딱 맞음)') + '</strong></div>' +
          '<div style="margin-top:2px;font-size:0.9rem;">학기 중 옮겨야 할 시간: <strong>' + sc.moveHours + '시간</strong>' +
            (sc.over.length ? ' <span class="muted">· 넘치는 과목 ' + esc(sc.over.join(', ')) + '</span>' : '') +
            (sc.under.length ? ' <span class="muted">· 모자라는 과목 ' + esc(sc.under.join(', ')) + '</span>' : '') + '</div>' +
          (sc.pros.length ? '<div style="font-size:0.85rem;margin-top:4px;">' + sc.pros.map(function (t) { return '<div>👍 ' + esc(t) + '</div>'; }).join('') + '</div>' : '') +
          (sc.cons.length ? '<div style="font-size:0.85rem;margin-top:2px;color:#92400E;">' + sc.cons.map(function (t) { return '<div>⚠ ' + esc(t) + '</div>'; }).join('') + '</div>' : '') +
        '</div>';
      }).join('') +
      '<div class="muted" style="font-size:0.8rem;">방법을 고르면 그 방법 안에서 어느 과목에 칸을 줄지(조합)를 아래에서 고릅니다. 처음에는 <strong>감축 전 시수 기준안</strong>(가장 단순)이 들어갑니다.</div>';
    }

    // 1) 17주 고정 시간표 만드는 방법 (이 학년 숫자로 설명)
    var plusWord = res.R >= 0 ? '한 칸 더(+1)' : '한 칸 덜(−1)';
    var guide = '<details class="card" style="padding:12px;margin:0;border:1px solid #DCE3EE;" open>' +
      '<summary style="cursor:pointer;font-weight:700;">17주 고정 시간표는 이렇게 만듭니다 (' + g + '학년 ' + sem + '학기 숫자로 설명)</summary>' +
      '<ol style="margin:8px 0 0 18px;font-size:0.88rem;line-height:1.6;">' +
        '<li>한 학기 17주 동안 <strong>매주 같은 시간표</strong>를 쓰려면 과목마다 주당 시간이 정수여야 합니다.</li>' +
        '<li>과목 학기 시수 ÷ 17 = <strong>몫(매주 기본 시간)</strong> + 나머지. 몫을 모두 더하면 <strong>' + res.sumQ + '칸</strong>입니다.</li>' +
        '<li>교과 칸은 <strong>' + T + '칸</strong>이므로 ' + (res.R === 0 ? '<strong>남거나 모자라는 칸이 없습니다.</strong>' :
          '<strong>' + Math.abs(res.R) + '칸</strong>이 ' + (res.R > 0 ? '남습니다. 남는 칸을 받을 과목을 고르는 것이' : '모자랍니다. 한 칸 줄일 과목을 고르는 것이') + ' 아래의 <strong>조합</strong>입니다.') + '</li>' +
        '<li>' + plusWord + ' 받은 과목은 학기 시수보다 넘치고(+), 못 받은 나머지 과목은 모자랍니다(−). 학기 중 <strong>시간 교체</strong>로 넘치는 과목 시간을 모자라는 과목에 줍니다.</li>' +
        '<li><strong>교체 수</strong> = 넘치는 시간과 모자라는 시간 중 큰 값. 적을수록 학기 중 손볼 일이 적습니다. 꼭 늘리고 싶은 과목이 있으면 아래 [꼭 포함할 과목]으로 거르거나 직접 만드세요.</li>' +
      '</ol>' +
      '<div class="table-wrap" style="margin-top:8px;"><table class="s6-table"><thead><tr><th>과목</th><th>학기 시수</th><th>÷17 몫</th><th>나머지</th><th>' + plusWord + ' 받으면</th><th>못 받으면</th></tr></thead><tbody>' +
      items.map(function (it) {
        var up = res.R >= 0 ? (17 * (it.q + 1) - it.semesterHours) : (17 * (it.q - 1) - it.semesterHours);
        var stay = 17 * it.q - it.semesterHours;
        var fmt = function (v) { return v === 0 ? '딱 맞음' : (v > 0 ? '+' + v + 'h 넘침' : v + 'h 모자람'); };
        return '<tr><td>' + esc(it.subject) + '</td><td>' + it.semesterHours + '</td><td>' + it.q + '</td><td>' + it.r + '</td>' +
          '<td>주 ' + (it.q + (res.R >= 0 ? 1 : -1)) + ' · ' + fmt(up) + '</td><td>주 ' + it.q + ' · ' + fmt(stay) + '</td></tr>';
      }).join('') + '</tbody></table></div>' +
      '<p class="muted" style="font-size:0.8rem;margin-top:6px;">매주 시간표가 달라져도 된다면 위 [다른 방식 보기 (주차별 변동형)]으로 교체 없이 맞추는 방법도 있습니다.</p>' +
    '</details>';

    // 2) 조합 목록 (거르기 + 20개씩 더 보기)
    var subjOpts = items.map(function (it) {
      return '<option value="' + esc(it.subject) + '"' + (fixed33View.must === it.subject ? ' selected' : '') + '>' + esc(it.subject) + '</option>';
    }).join('');
    var list = res.candidates.filter(function (c) {
      if (!fixed33View.must) return true;
      var d = c.distribution.find(function (x) { return x.subject === fixed33View.must; });
      return d && d.weeklyHours !== d.q;
    });
    var shown = list.slice(0, fixed33View.show);
    // 조합마다 '무엇이 좋아지고 무엇을 감수하는지'를 문장으로 설명
    var majors = ['국어', '수학', '영어', '과학'];
    var explainCombo = function (c) {
      var plus = c.distribution.filter(function (d) { return d.weeklyHours > d.q; });
      var minus = c.distribution.filter(function (d) { return d.weeklyHours < d.q; });
      var overs = c.distribution.filter(function (d) { return d.diffHours > 0; });
      var unders = c.distribution.filter(function (d) { return d.diffHours < 0; });
      var lines = [];
      if (plus.length) lines.push('👍 ' + plus.map(function (d) { return d.subject; }).join('·') + '을(를) 매주 1시간 더 → 이 과목들은 주 ' +
        plus.map(function (d) { return d.subject + ' ' + d.weeklyHours; }).join(', ') + '시간으로 수업 흐름이 끊기지 않습니다.');
      if (minus.length) lines.push('➖ ' + minus.map(function (d) { return d.subject; }).join('·') + '을(를) 매주 1시간 줄입니다.');
      var majorUnder = unders.filter(function (d) { return majors.indexOf(d.subject) !== -1; });
      var majorPlus = plus.filter(function (d) { return majors.indexOf(d.subject) !== -1; });
      if (majorPlus.length) lines.push('👍 주요 과목(' + majorPlus.map(function (d) { return d.subject; }).join('·') + ') 시수를 먼저 챙깁니다.');
      if (overs.length) lines.push('↔ 넘치는 ' + overs.map(function (d) { return d.subject + ' ' + d.diffHours + 'h'; }).join(', ') + ' 는 학기 중 다른 과목에 수업을 넘겨줍니다.');
      if (unders.length) lines.push('⚠ 모자라는 ' + unders.map(function (d) { return d.subject + ' ' + (-d.diffHours) + 'h'; }).join(', ') + ' 는 학기 중 그만큼 받아 와야 합니다' +
        (majorUnder.length ? ' (주요 과목 ' + majorUnder.map(function (d) { return d.subject; }).join('·') + ' 포함: 교체를 놓치면 진도에 영향).' : '.'));
      if (!lines.length) return '';
      return '<div style="margin-top:6px;font-size:0.82rem;line-height:1.5;border-top:1px dashed #DCE3EE;padding-top:4px;">' + lines.map(function (t) { return '<div>' + esc(t) + '</div>'; }).join('') + '</div>';
    };
    var cardsHtml = shown.map(function (c) {
      var idx = res.candidates.indexOf(c);
      var isSel = c.id === selectedId;
      var tagsHtml = (c.tags || []).map(function (tg) {
        return '<span class="badge badge-done" style="margin-right:4px;">' + esc(tg) + '</span>';
      }).join('');
      var changed = c.distribution.filter(function (d) { return d.weeklyHours !== d.q; }).map(function (d) { return d.subject + (d.weeklyHours > d.q ? ' +1' : ' −1'); });
      var diffBadges = c.distribution.filter(function (d) { return d.diffHours !== 0; }).map(function (d) {
        return '<span class="badge ' + (d.diffHours > 0 ? 'badge-primary' : 'badge-warn-stripe') + '" style="margin:2px;">' +
          esc(d.subject) + ' ' + (d.diffHours > 0 ? '+' : '') + d.diffHours + 'h</span>';
      }).join('');
      return '<div class="card" style="padding:10px 12px;margin:0;border:2px solid ' + (isSel ? '#4C8DF6' : '#DCE3EE') + ';">' +
        '<div class="controls-row" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">' +
          '<div>' + tagsHtml + '<strong>교체 ' + c.swapCount + '회</strong>' +
            (changed.length ? ' <span class="muted" style="font-size:0.84rem;">· ' + esc(changed.join(', ')) + '</span>' : '') + '</div>' +
          '<button type="button" class="btn btn-sm ' + (isSel ? 'btn-primary' : 'btn-secondary') + '" data-pick-fixed33="' + idx + '">' + (isSel ? '선택됨' : '이 안 선택') + '</button>' +
        '</div>' +
        '<div style="margin-top:4px;font-size:0.88rem;">' + esc(c.summaryText) +
          ' <strong>+ 창체(고정) ' + res.creativeSlots + ' + 스클 ' + res.sportsSlots + ' = ' + (T + res.creativeSlots + res.sportsSlots) + '</strong>' +
          (autoOutNow && scen && scen.autonomyNames ? ' <span class="muted">(학교자율 ' + esc(scen.autonomyNames) + '는 시간표 밖)</span>' : '') + '</div>' +
        (diffBadges ? '<div style="margin-top:4px;">' + diffBadges + '</div>' : '<div class="muted" style="margin-top:4px;font-size:0.84rem;">전 과목 17주 완전 일치 (교체 0회)</div>') +
        explainCombo(c) +
      '</div>';
    }).join('');
    var curScen = scen ? scen.scenarios.find(function (x) { return x.isCurrent; }) : null;
    var listHtml = '<div class="card" style="padding:10px 12px;margin:8px 0 0;border:2px dashed #4C8DF6;background:#F7FAFF;font-size:0.9rem;">' +
        '아래 조합은 <strong>지금 방법(' + esc(curScen ? curScen.title : ('창체 ' + res.creativeSlots + '칸 + 스클 ' + res.sportsSlots + '칸')) + ')</strong> 안에서 교과 ' + T + '칸을 나누는 방법입니다. ' +
        '창체를 고정하지 않거나 학교자율을 매주 넣으려면 <strong>위의 방법 카드에서 먼저 [이 방법으로 하기]</strong>를 누르세요.</div>' +
      '<div class="controls-row" style="flex-wrap:wrap;gap:10px;margin-top:4px;">' +
        '<strong>가능한 조합 ' + list.length + '개</strong><span class="muted">(교체 수 적은 순 · ' + shown.length + '개 표시)</span>' +
        '<label style="font-size:0.85rem;">꼭 ' + (res.R >= 0 ? '+1' : '−1') + ' 할 과목 <select id="fixed33-must" class="select" style="padding:2px 6px;"><option value="">(전체)</option>' + subjOpts + '</select></label>' +
      '</div>' + cardsHtml +
      (list.length > shown.length ? '<button type="button" id="fixed33-more" class="btn btn-sm btn-secondary">20개 더 보기 (남은 ' + (list.length - shown.length) + '개)</button>' : '');

    // 3) 직접 만들기
    var editorRows = items.map(function (it) {
      var w = curWeekly[it.subject] !== undefined ? curWeekly[it.subject] : it.q;
      return '<tr><td>' + esc(it.subject) + '</td><td>' + it.semesterHours + '</td>' +
        '<td><input type="number" min="0" max="10" class="input" style="width:60px;padding:2px 6px;" data-f33-subj="' + esc(it.subject) + '" data-f33-h="' + it.semesterHours + '" data-f33-q="' + it.q + '" value="' + w + '" /></td>' +
        '<td data-f33-out="' + esc(it.subject) + '"></td></tr>';
    }).join('');
    var editorHtml = '<details class="card" style="padding:12px;margin:0;border:1px solid #DCE3EE;"' + (savedValid && savedId === 'CUSTOM' ? ' open' : '') + '>' +
      '<summary style="cursor:pointer;font-weight:700;">직접 조합 만들기 (과목별 주당 시간을 정해서 저장)</summary>' +
      '<div class="table-wrap" style="margin-top:8px;"><table class="s6-table"><thead><tr><th>과목</th><th>학기 시수</th><th>주당</th><th>17주 시수 · 차이</th></tr></thead><tbody>' + editorRows + '</tbody></table></div>' +
      '<div class="controls-row" style="gap:10px;margin-top:8px;"><span id="f33-sum" class="badge"></span>' +
        '<button type="button" id="f33-save" class="btn btn-sm btn-primary">이 조합으로 저장</button></div>' +
    '</details>';

    boxEl.innerHTML = scenHtml + guide + listHtml + editorHtml;

    boxEl.querySelectorAll('button[data-pick-scen]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var sc = scen.scenarios[Number(btn.getAttribute('data-pick-scen'))];
        if (!sc || sc.isCurrent) return;
        var gf = Object.assign({}, (state.settings && state.settings.gradeFixedSlots) || {});
        gf[g + '-' + sem] = Object.assign({ slotText: '수 6·7' }, gf[g + '-' + sem] || {}, { creativeSlots: sc.creativeSlots, sportsSlots: sc.sportsSlots });
        var pPatch = { gradeFixedSlots: gf };
        pPatch['autonomyOutside_' + g + '_' + sem] = sc.autonomyOutside;
        pPatch['fixed33_' + g + '_' + sem] = ''; // 방법이 바뀌면 조합은 교체 최소안으로 다시
        pPatch['fixed33_dist_' + g + '_' + sem] = [];
        applyStep2Patch(g, sem, pPatch, '방법(' + sc.title + ')');
      });
    });

    boxEl.querySelectorAll('button[data-pick-fixed33]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var picked = res.candidates[Number(btn.getAttribute('data-pick-fixed33'))];
        if (!picked) return;
        saveFixed33Choice(g, sem, picked.id, picked.distribution, '배분안(교체 ' + picked.swapCount + '회)');
      });
    });
    var mustSel = document.getElementById('fixed33-must');
    if (mustSel) mustSel.addEventListener('change', function () { fixed33View.must = mustSel.value; fixed33View.show = 20; handleGenFixed33Candidates(); });
    var moreBtn = document.getElementById('fixed33-more');
    if (moreBtn) moreBtn.addEventListener('click', function () { fixed33View.show += 20; handleGenFixed33Candidates(); });

    var readEditor = function () {
      var dist = [];
      boxEl.querySelectorAll('input[data-f33-subj]').forEach(function (inp) {
        var h = Number(inp.getAttribute('data-f33-h')) || 0;
        var q = Number(inp.getAttribute('data-f33-q')) || 0;
        var w = Math.max(0, Math.round(Number(inp.value) || 0));
        dist.push({ subject: inp.getAttribute('data-f33-subj'), semesterHours: h, q: q, r: h % 17, weeklyHours: w, diffHours: 17 * w - h });
      });
      return dist;
    };
    var refreshEditor = function () {
      var dist = readEditor();
      var sum = 0;
      var pos = 0;
      var neg = 0;
      dist.forEach(function (d) {
        sum += d.weeklyHours;
        if (d.diffHours > 0) pos += d.diffHours; else neg -= d.diffHours;
        var out = boxEl.querySelector('[data-f33-out="' + (window.CSS && CSS.escape ? CSS.escape(d.subject) : d.subject) + '"]');
        if (out) out.textContent = (17 * d.weeklyHours) + 'h · ' + (d.diffHours === 0 ? '딱 맞음' : (d.diffHours > 0 ? '+' + d.diffHours + 'h 넘침' : d.diffHours + 'h 모자람'));
      });
      var sumEl2 = document.getElementById('f33-sum');
      var ok = sum === T;
      if (sumEl2) {
        sumEl2.className = 'badge ' + (ok ? 'badge-success' : 'badge-danger');
        sumEl2.textContent = '합계 ' + sum + ' / 교과 ' + T + '칸' + (ok ? ' · 교체 ' + Math.max(pos, neg) + '회' : (sum > T ? ' · ' + (sum - T) + '칸 줄이세요' : ' · ' + (T - sum) + '칸 더 넣으세요'));
      }
      var saveB = document.getElementById('f33-save');
      if (saveB) saveB.disabled = !ok;
      return { dist: dist, ok: ok, swap: Math.max(pos, neg) };
    };
    boxEl.querySelectorAll('input[data-f33-subj]').forEach(function (inp) { inp.addEventListener('input', refreshEditor); });
    refreshEditor();
    var f33Save = document.getElementById('f33-save');
    if (f33Save) {
      f33Save.addEventListener('click', function () {
        var st = refreshEditor();
        if (!st.ok) return;
        saveFixed33Choice(g, sem, 'CUSTOM', st.dist, '직접 만든 조합(교체 ' + st.swap + '회)');
      });
    }
  }

  // ===== ⑧ 학기 계획 (17주 조합) & 패턴별 시간표 & 주차 날짜 연결 =====
  function handleGenSemesterPlan() {
    if (!state || !Core.generateSemesterPlanCandidates) return;
    var cur = getActiveCurriculumRows();
    if (!cur.length) {
      Common.showToast('먼저 [학기 준비 (편제)] 탭에서 교육과정 편제를 입력하세요.', 'warn');
      return;
    }
    var g = Number((document.getElementById('plan-grade-select') && document.getElementById('plan-grade-select').value) || 2);
    var sem = Number((document.getElementById('plan-semester-select') && document.getElementById('plan-semester-select').value) || 1);
    var res = Core.generateSemesterPlanCandidates(cur, g, sem, state);
    lastPlanBundle = res;
    selectedPlanCandidate = res.candidates.find(function (c) { return c.autoRecommended; }) || res.candidates[0] || null;

    var qrEl = document.getElementById('plan-qr-summary');
    if (qrEl) {
      qrEl.innerHTML = g + '학년 ' + sem + '학기: 기본 q 합계 <strong>' + res.qr.sumQ + '</strong> · 유동 칸 R = <strong>' + res.qr.R + '</strong> · 나머지 Σr = <strong>' + res.qr.sumR + '</strong> (17×R=' + (17 * res.qr.R) + ')';
    }
    var tbody = document.getElementById('plan-candidates-tbody');
    if (tbody) {
      tbody.innerHTML = res.candidates.map(function (c, idx) {
        var isSel = selectedPlanCandidate && selectedPlanCandidate.strategy === c.strategy;
        return '<tr>' +
          '<td><strong>' + Common.escapeHtml(c.name) + '</strong></td>' +
          '<td>' + c.patternCount + '개</td>' +
          '<td>' + c.changingSlotsPerWeek + '칸</td>' +
          '<td>' + c.maxSubjectGapWeeks + '주</td>' +
          '<td>' + (c.feasible ? '<span style="color:#15803d;">' + Common.escapeHtml(c.feasibilityReason) + '</span>' : '<span style="color:#b91c1c;">불가: ' + Common.escapeHtml(c.feasibilityReason) + '</span>') + '</td>' +
          '<td><button type="button" class="btn btn-sm ' + (isSel ? 'btn-success' : '') + '" data-sel-plan="' + idx + '">' + (isSel ? '선택됨' : '선택') + '</button></td>' +
          '</tr>';
      }).join('');
      tbody.querySelectorAll('button[data-sel-plan]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          selectedPlanCandidate = res.candidates[Number(btn.getAttribute('data-sel-plan'))];
          tbody.querySelectorAll('button[data-sel-plan]').forEach(function (b2, i2) {
            var active = res.candidates[i2] === selectedPlanCandidate;
            b2.classList.toggle('btn-success', active);
            b2.textContent = active ? '선택됨' : '선택';
          });
        });
      });
    }
  }

  async function handleGenPatternTimetables() {
    if (!state || !selectedPlanCandidate || !lastPlanBundle) {
      Common.showToast('먼저 [17주 조합 후보 생성]으로 전략을 선택하세요.', 'warn');
      return;
    }
    var g = lastPlanBundle.qr.grade;
    var sem = lastPlanBundle.qr.semester;
    var patRes = Core.generatePatternTimetables(state, selectedPlanCandidate, g, sem);
    if (!patRes.ok) {
      Common.showToast('패턴별 시간표를 생성할 학급이 없습니다.', 'warn');
      return;
    }
    var startDate = (document.getElementById('plan-start-date') && document.getElementById('plan-start-date').value) || '2027-03-01';
    var weekDates = Core.linkWeeksToCalendar(sem, startDate, (state.settings && state.settings.holidays) || [], state.exams || [], selectedPlanCandidate.weeks);

    var flatPatterns = [];
    patRes.patterns.forEach(function (p) {
      p.baseTimetable.forEach(function (s) { flatPatterns.push(s); });
    });
    await server.saveCollection('semesterPlans', selectedPlanCandidate.weeks);
    await server.saveCollection('weeklyPatterns', flatPatterns);
    var res = await server.saveCollection('weekDates', weekDates);
    if (res.ok) {
      state = res.data;
      var outEl = document.getElementById('plan-pattern-result');
      if (outEl) {
        outEl.textContent = g + '학년 ' + sem + '학기 패턴 ' + patRes.patterns.length + '개 생성 및 17주(' + weekDates[0].startDate + '~' + weekDates[16].endDate + ') 날짜 연결 완료!';
      }
      renderAll();
      Common.showToast('패턴별 시간표 및 17주 주차 날짜 연결을 저장했습니다.', 'success');
    }
  }

  // ===== 창체 운영 일정 · 영역별 누계 · 공개 =====
  function renderCreativePanel() {
    if (!state || !Core.summarizeCreativeSchedules) return;
    var g = Number((document.getElementById('cr-grade') && document.getElementById('cr-grade').value) || 1);
    var sem = (state.settings && state.settings.activeSemester) || 2;
    var volSel = document.getElementById('creative-volunteer-target');
    if (volSel && state.settings && state.settings.volunteerTargetArea) {
      volSel.value = state.settings.volunteerTargetArea;
    }

    var sumEl = document.getElementById('creative-summary-chips');
    var cur = getActiveCurriculumRows();
    var tempState = Object.assign({}, state, { curriculum: cur });
    if (sumEl) {
      var stats = Core.summarizeCreativeSchedules(tempState, g, sem);
      sumEl.innerHTML = stats.map(function (st) {
        return '<span class="badge" style="background:' + (st.fulfilled ? '#dcfce7' : '#fef3c7') + ';color:#1e293b;">' +
          Common.escapeHtml(st.name + ': ' + st.label) + '</span>';
      }).join('');
    }
    var listEl = document.getElementById('creative-schedule-list');
    if (listEl) {
      var items = state.creativeSchedules || [];
      listEl.innerHTML = items.length
        ? items.map(function (it) {
            return '<div>' + Common.escapeHtml(it.date + ' ' + it.period + '교시 (' + it.grade + '학년) · [' + it.areaCode + '] ' + it.activityName + (it.isVolunteer ? ' [봉사]' : '') + ' — ' + (it.status === 'applied' ? '공개됨' : '대기')) + '</div>';
          }).join('')
        : '등록된 창체 일정이 없습니다.';
    }
  }

  async function handleAddCreativeSchedule() {
    if (!state) return;
    var list = Shared.clone(state.creativeSchedules || []);
    list.push({
      id: 'CR_' + (list.length + 1),
      date: document.getElementById('cr-date').value,
      period: Number(document.getElementById('cr-period').value) || 6,
      grade: Number(document.getElementById('cr-grade').value) || 1,
      classId: '',
      areaCode: document.getElementById('cr-area').value,
      activityName: document.getElementById('cr-activity').value.trim() || '창체활동',
      isVolunteer: Boolean(document.getElementById('cr-volunteer').checked),
      status: 'draft'
    });
    var res = await server.saveCollection('creativeSchedules', list);
    if (res.ok) {
      state = res.data;
      renderCreativePanel();
      Common.showToast('창체 일정을 추가했습니다. [창체 일정 학생 앱 공개]로 반영하세요.', 'success');
    }
  }

  async function handlePublishCreativeSchedules() {
    if (!state) return;
    var list = Shared.clone(state.creativeSchedules || []).map(function (it) {
      it.status = 'applied';
      return it;
    });
    var res = await server.saveCollection('creativeSchedules', list);
    if (res.ok) {
      state = res.data;
      renderAll();
      Common.showToast('창체 일정을 학생 앱에 공개했습니다.', 'success');
    }
  }

  async function handleChangeVolunteerTarget() {
    var val = document.getElementById('creative-volunteer-target').value;
    var res = await server.saveSemesterConfig({ volunteerTargetArea: val });
    if (res.ok) {
      state = res.data;
      renderCreativePanel();
    }
  }

  // ===== 교사별 검토 탭 (전체 요약 + 5개 영역 상세 + 교사 확인/의견) =====
  function renderReviewTab() {
    var summaryCard = document.getElementById('review-admin-summary-card');
    var tbody = document.getElementById('review-summary-tbody');
    var badgeEl = document.getElementById('review-confirm-status-badge');
    var selEl = document.getElementById('review-teacher-select');
    if (!state || !tbody || !selEl) return;

    var isAdmin = Boolean(currentUser && currentUser.role === 'admin');
    var isPublished = Boolean(state.settings && state.settings.reviewPublished);
    if (summaryCard) summaryCard.classList.toggle('hidden', !isAdmin);
    var pubBtn = document.getElementById('btn-toggle-review-publish');
    if (pubBtn) {
      pubBtn.textContent = '교사에게 검토 공개: ' + (isPublished ? 'ON' : 'OFF');
      pubBtn.classList.toggle('btn-success', isPublished);
      pubBtn.classList.toggle('btn-warn', !isPublished);
    }

    var teachers = (state.teachers || []).filter(function (t) { return t.isActive !== false; });
    if (!isAdmin && currentUser && currentUser.teacherId) {
      teachers = teachers.filter(function (t) { return t.id === currentUser.teacherId; });
    }

    var evals = Core.evaluateTeacherRequests ? Core.evaluateTeacherRequests(state, state.baseTimetable) : [];
    var confMap = {};
    (state.teacherConfirmations || []).forEach(function (c) { confMap[c.teacherId] = c; });

    var sortMode = (document.getElementById('review-sort-select') && document.getElementById('review-sort-select').value) || 'unreflected';
    var rows = teachers.map(function (t) {
      var myAssigns = (state.assignments || []).filter(function (a) { return a.teacherId === t.id; });
      var wk = myAssigns.reduce(function (s, a) { return s + (Number(a.weeklyHours) || 0); }, 0);
      var semH = myAssigns.reduce(function (s, a) { return s + (Number(a.targetSemesterHours) || (Number(a.weeklyHours) || 0) * 17); }, 0);
      var myEvals = evals.filter(function (e) { return e.teacherId === t.id; });
      var refCnt = myEvals.filter(function (e) { return e.status === 'reflected'; }).length;
      var unrefCnt = myEvals.filter(function (e) { return e.status === 'unreflected'; }).length;
      var conf = confMap[t.id] || { status: 'pending', comment: '' };
      return {
        teacher: t,
        weekly: wk,
        semesterHours: semH,
        reqCount: myEvals.length,
        reflected: refCnt,
        unreflected: unrefCnt,
        confirmation: conf
      };
    });

    rows.sort(function (a, b) {
      if (sortMode === 'hours') return b.weekly - a.weekly;
      return b.unreflected - a.unreflected || b.weekly - a.weekly;
    });

    var cOk = rows.filter(function (r) { return r.confirmation.status === 'confirmed'; }).length;
    var cCom = rows.filter(function (r) { return r.confirmation.status === 'commented'; }).length;
    var cPend = rows.length - cOk - cCom;
    if (badgeEl) badgeEl.textContent = '확인 ' + cOk + ' / 의견 ' + cCom + ' / 미확인 ' + cPend;

    tbody.innerHTML = rows.map(function (r) {
      var cLabel = r.confirmation.status === 'confirmed' ? '✅ 확인함' : (r.confirmation.status === 'commented' ? '💬 의견 있음' : '⏳ 미확인');
      return '<tr style="cursor:pointer;" data-rev-tid="' + Common.escapeHtml(r.teacher.id) + '">' +
        '<td><strong>' + Common.escapeHtml(r.teacher.name) + '</strong></td>' +
        '<td>' + Common.escapeHtml(r.teacher.subject) + '</td>' +
        '<td>' + r.weekly + '</td>' +
        '<td>' + r.semesterHours + '</td>' +
        '<td>' + r.reqCount + '</td>' +
        '<td>' + r.reflected + '</td>' +
        '<td>' + r.unreflected + '</td>' +
        '<td>' + cLabel + '</td>' +
        '</tr>';
    }).join('');

    tbody.querySelectorAll('tr[data-rev-tid]').forEach(function (tr) {
      tr.addEventListener('click', function () {
        selEl.value = tr.getAttribute('data-rev-tid');
        renderReviewDetail();
      });
    });

    var prevSel = selEl.value;
    selEl.innerHTML = teachers.map(function (t) {
      return '<option value="' + Common.escapeHtml(t.id) + '">' + Common.escapeHtml(t.name + ' (' + t.subject + ')') + '</option>';
    }).join('');
    if (prevSel && teachers.some(function (t) { return t.id === prevSel; })) selEl.value = prevSel;
    renderReviewDetail();
  }

  function renderReviewDetail() {
    var detailEl = document.getElementById('review-detail-body');
    var selEl = document.getElementById('review-teacher-select');
    if (!detailEl || !selEl || !state) return;
    var isAdmin = Boolean(currentUser && currentUser.role === 'admin');
    var isPublished = Boolean(state.settings && state.settings.reviewPublished);
    if (!isAdmin && !isPublished) {
      detailEl.innerHTML = '<div class="muted" style="padding:14px;">관리자가 아직 <strong>[교사에게 검토 공개]</strong>를 켜지 않았습니다. 공개 후 본인 담당 시수·시간표·요구 반영 결과를 확인하실 수 있습니다.</div>';
      return;
    }
    var tid = selEl.value;
    var teacher = (state.teachers || []).find(function (t) { return t.id === tid; });
    if (!teacher) {
      detailEl.innerHTML = '<div class="muted">표시할 교사 정보가 없습니다.</div>';
      return;
    }

    var myAssigns = (state.assignments || []).filter(function (a) { return a.teacherId === tid; });
    var wkSum = myAssigns.reduce(function (s, a) { return s + (Number(a.weeklyHours) || 0); }, 0);
    var semSum = myAssigns.reduce(function (s, a) { return s + (Number(a.targetSemesterHours) || (Number(a.weeklyHours) || 0) * 17); }, 0);
    var evals = Core.evaluateTeacherRequests ? Core.evaluateTeacherRequests(state, state.baseTimetable).filter(function (e) { return e.teacherId === tid; }) : [];
    var mySlots = (state.baseTimetable || []).filter(function (s) { return s.teacherId === tid; });
    var conf = (state.teacherConfirmations || []).find(function (c) { return c.teacherId === tid; }) || { status: 'pending', comment: '' };

    var html = '';
    html += '<h4>① 담당 내역과 편제 근거 (주당 ' + wkSum + '시간 / 학기 ' + semSum + '시간)</h4>';
    html += '<div class="table-wrap" style="margin-bottom:12px;"><table class="timetable"><thead><tr><th>학급</th><th>과목</th><th>편제 근거</th><th>주당</th><th>학기</th><th>운영형태</th></tr></thead><tbody>' +
      (myAssigns.length ? myAssigns.map(function (a) {
        return '<tr><td>' + Common.escapeHtml(a.classId) + '</td><td>' + Common.escapeHtml(a.subject) + '</td><td class="muted">' + Common.escapeHtml(a.curriculumRef || '기본 편제') + '</td><td>' + a.weeklyHours + '</td><td>' + (a.targetSemesterHours || a.weeklyHours * 17) + '</td><td>' + Common.escapeHtml(a.operationType || '일반') + '</td></tr>';
      }).join('') : '<tr><td colspan="6" class="muted">배정된 수업이 없습니다.</td></tr>') +
      '</tbody></table></div>';

    html += '<h4>② 주간 시간표 요약 (' + mySlots.length + '칸 배정)</h4>';
    html += '<div class="muted" style="margin-bottom:12px;">' + (mySlots.length ? mySlots.map(function (s) { return s.dayOfWeek + s.period + '(' + s.classId + ' ' + s.subject + ')'; }).join(' · ') : '배정된 시간표 슬롯이 없습니다.') + '</div>';

    html += '<h4>④ 요구사항 반영 결과</h4>';
    html += '<div class="table-wrap" style="margin-bottom:12px;"><table class="timetable"><thead><tr><th>요구</th><th>결과</th><th>이유</th></tr></thead><tbody>' +
      (evals.length ? evals.map(function (e) {
        var icon = e.status === 'reflected' ? '✅ 반영' : (e.status === 'partial' ? '⚠ 부분 반영' : '❌ 미반영');
        return '<tr><td>' + Common.escapeHtml(e.note) + '</td><td>' + icon + '</td><td>' + Common.escapeHtml(e.reason) + '</td></tr>';
      }).join('') : '<tr><td colspan="3" class="muted">제출된 요구사항이 없습니다.</td></tr>') +
      '</tbody></table></div>';

    html += '<h4>⑤ 교사 확인 · 의견 (현재: ' + Common.escapeHtml(conf.status === 'confirmed' ? '확인함' : (conf.status === 'commented' ? '의견 있음' : '미확인')) + ')</h4>';
    html += '<div class="controls-row" style="gap:8px; flex-wrap:wrap;">' +
      '<input id="rev-comment-input" type="text" class="input" style="min-width:260px;" value="' + Common.escapeHtml(conf.comment || '') + '" placeholder="의견이 있으면 입력하세요" />' +
      '<button type="button" id="btn-rev-confirm" class="btn btn-sm btn-success">확인함</button>' +
      '<button type="button" id="btn-rev-comment" class="btn btn-sm btn-warn">의견 있음 제출</button>' +
      '</div>';

    detailEl.innerHTML = html;

    var btnOk = document.getElementById('btn-rev-confirm');
    var btnCom = document.getElementById('btn-rev-comment');
    if (btnOk) {
      btnOk.addEventListener('click', async function () {
        var res = await server.submitTeacherConfirmation({ teacherId: tid, status: 'confirmed', comment: document.getElementById('rev-comment-input').value.trim() });
        if (res.ok) { state = res.data; renderReviewTab(); Common.showToast('교사 확인을 제출했습니다.', 'success'); }
      });
    }
    if (btnCom) {
      btnCom.addEventListener('click', async function () {
        var res = await server.submitTeacherConfirmation({ teacherId: tid, status: 'commented', comment: document.getElementById('rev-comment-input').value.trim() });
        if (res.ok) { state = res.data; renderReviewTab(); Common.showToast('의견을 제출했습니다.', 'success'); }
      });
    }
  }

  function handleDownloadReviewXlsx() {
    if (!state || !Excel) return;
    var headers = ['교사ID', '교사명', '교과', '주당시수', '학기시수', '확인상태'];
    var confMap = {};
    (state.teacherConfirmations || []).forEach(function (c) { confMap[c.teacherId] = c.status; });
    var rows = (state.teachers || []).map(function (t) {
      var wk = (state.assignments || []).filter(function (a) { return a.teacherId === t.id; }).reduce(function (s, a) { return s + (Number(a.weeklyHours) || 0); }, 0);
      return [t.id, t.name, t.subject, wk, wk * 17, confMap[t.id] || 'pending'];
    });
    var blob = Excel.buildGenericGridXlsxBlob('교사별검토보고서', headers, rows);
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '교사별_검토_보고서.xlsx';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    Common.showToast('교사별 검토 보고서(.xlsx)를 다운로드했습니다.', 'success');
  }

  async function handleToggleReviewPublish() {
    if (!state) return;
    var nextVal = !(state.settings && state.settings.reviewPublished);
    var res = await server.saveSemesterConfig({ reviewPublished: nextVal });
    if (!res.ok) {
      Common.showToast(res.error || '검토 공개 설정 변경 실패', 'error');
      return;
    }
    state = res.data;
    renderReviewTab();
    Common.showToast(nextVal ? '교사에게 검토 화면을 공개했습니다.' : '교사 검토 화면을 비공개로 전환했습니다.', 'success');
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', init);
  }
}(typeof globalThis !== 'undefined' ? globalThis : this));
