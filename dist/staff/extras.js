/**
 * extras.js - 시간표를 빨리 찾아 보는 검색 (학급·교사) + 휴대폰 아래 메뉴 + 처리할 신청 알림
 * 저장하는 데이터 없음. staff.js 의 window.StaffBridge 만 사용하고, 상태가 바뀔 때 onState 가 불린다.
 */
(function () {
  'use strict';
  function esc(s) { return window.TimetableCommon.escapeHtml(String(s == null ? '' : s)); }
  function bridge() { return window.StaffBridge || null; }

  function openModal(title, bodyHtml, onMount) {
    closeModal();
    var m = document.createElement('div');
    m.id = 'extras-modal';
    m.className = 'modal-backdrop';
    m.innerHTML = '<div class="modal-card x-modal"><div class="card-header"><h2 class="card-title">' + esc(title) + '</h2>' +
      '<button type="button" class="btn btn-sm" data-x-close>닫기</button></div><div class="x-body">' + bodyHtml + '</div></div>';
    document.body.appendChild(m);
    m.addEventListener('click', function (e) { if (e.target === m || e.target.hasAttribute('data-x-close')) closeModal(); });
    if (onMount) onMount(m);
    var first = m.querySelector('input');
    if (first) first.focus();
  }
  function closeModal() { var m = document.getElementById('extras-modal'); if (m) m.remove(); }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeModal(); });

  function openSearch() {
    openModal('시간표 찾기', '<input id="x-q" class="input" placeholder="반(1-1) 또는 교사 이름" autocomplete="off"><div id="x-results" class="x-results"></div>', function (m) {
      var q = m.querySelector('#x-q'), out = m.querySelector('#x-results');
      function run() {
        var b = bridge(), st = b && b.getState(); if (!st) return;
        var v = q.value.trim().toLowerCase();
        if (!v) { out.innerHTML = '<p class="muted empty-note">반 번호나 교사 이름을 입력하세요.</p>'; return; }
        var cls = (st.classes || []).filter(function (c) {
          return String(c.id).toLowerCase().indexOf(v) >= 0 || (c.grade + '학년 ' + c.classNo + '반').toLowerCase().indexOf(v) >= 0;
        }).slice(0, 8);
        var tch = (st.teachers || []).filter(function (t) { return String(t.name || '').toLowerCase().indexOf(v) >= 0; }).slice(0, 8);
        out.innerHTML = cls.map(function (c) { return '<button type="button" class="x-row" data-x-class="' + esc(c.id) + '"><strong>' + esc(c.id) + '</strong><span class="muted">학급 시간표 보기</span></button>'; }).join('') +
          tch.map(function (t) { return '<button type="button" class="x-row" data-x-teacher="' + esc(t.id) + '"><strong>' + esc(t.name) + '</strong><span class="muted">' + esc(t.subject || '') + ' · 이번 주 수업 보기</span></button>'; }).join('') ||
          '<p class="muted empty-note">찾은 결과가 없습니다.</p>';
        out.querySelectorAll('[data-x-class]').forEach(function (r) { r.addEventListener('click', function () { closeModal(); showClass(r.getAttribute('data-x-class')); }); });
        out.querySelectorAll('[data-x-teacher]').forEach(function (r) { r.addEventListener('click', function () { showTeacherWeek(r.getAttribute('data-x-teacher')); }); });
      }
      q.addEventListener('input', run); run();
    });
  }
  function showClass(classId) {
    var b = bridge(); if (!b) return;
    b.switchTab('timetable');
    var btn = document.getElementById('btn-view-class-timetable'); if (btn) btn.click();
    var sel = document.getElementById('staff-class-select');
    if (sel) { sel.value = classId; sel.dispatchEvent(new Event('change')); }
    window.scrollTo(0, 0);
  }
  function showTeacherWeek(tid) {
    var b = bridge(), st = b.getState();
    var t = (st.teachers || []).find(function (x) { return x.id === tid; }) || { name: tid };
    var C = window.TimetableCommon, S = window.TimetableShared;
    var week = C.getWeekDates(C.getSchoolWeekBase ? C.getSchoolWeekBase(new Date()) : new Date());
    var rows = week.map(function (w) {
      var cells = S.computeDayCells(st, w.dateStr);
      var mine = Object.keys(cells).map(function (k) { return cells[k]; })
        .filter(function (c) { return c && c.teacherId === tid; }).sort(function (a, b2) { return a.period - b2.period; });
      return '<div class="x-day"><strong>' + w.dayOfWeek + ' ' + esc(w.shortDate) + '</strong><span>' +
        (mine.length ? mine.map(function (c) { return c.period + '교시 ' + esc(c.classId); }).join(' · ') : '<span class="muted">수업 없음</span>') + '</span></div>';
    }).join('');
    openModal(t.name + ' 선생님 이번 주', rows);
  }


  // ---------- 처리할 신청 알림 (놓치지 않게) ----------
  // 표시: 결보강·교체 탭/아래 메뉴에 붉은 숫자 + 브라우저 제목 (N)
  // 새 신청이 오면: 화면 위 알림 띠 + 진동 + (허용했다면) 시스템 알림. 앱이 닫혀 있을 때는 서버가 보내는 메일이 맡는다.
  var baseTitle = document.title;
  var seen = null;
  function todoList() {
    var b = bridge(), st = b && b.getState(), u = b && b.getUser();
    if (!st || !u) return [];
    var tid = u.teacherId || '', admin = u.role === 'admin';
    return (st.changes || []).filter(function (c) {
      if (admin) return c.status === 'accepted' || c.status === 'approved' || (c.status === 'requested' && (!c.partnerId || c.partnerId === tid));
      return c.status === 'requested' && c.requesterId !== tid && c.partnerId === tid;
    });
  }
  function setDot(el, n) {
    if (!el) return;
    var d = el.querySelector('.x-dot');
    if (!n) { if (d) d.remove(); return; }
    if (!d) { d = document.createElement('span'); d.className = 'x-dot'; el.appendChild(d); }
    d.textContent = n > 9 ? '9+' : String(n);
  }
  function showNewBar(n) {
    var old = document.getElementById('x-newbar'); if (old) old.remove();
    var bar = document.createElement('div');
    bar.id = 'x-newbar'; bar.className = 'x-newbar'; bar.setAttribute('role', 'alert');
    bar.innerHTML = '<span>새 신청 ' + n + '건이 도착했어요</span><button type="button" class="btn btn-sm" data-x-open>확인하기</button><button type="button" class="btn btn-sm" data-x-hide aria-label="닫기">닫기</button>';
    document.body.appendChild(bar);
    bar.querySelector('[data-x-open]').addEventListener('click', function () { bar.remove(); goTab('dashboard'); });
    bar.querySelector('[data-x-hide]').addEventListener('click', function () { bar.remove(); });
  }
  function onState() {
    var todo = todoList(), n = todo.length;
    setDot(document.querySelector('.tab-btn[data-tab="dashboard"]'), n);
    setDot(document.querySelector('.bottom-nav [data-go="dashboard"]'), n);
    document.title = (n ? '(' + n + ') ' : '') + baseTitle;
    var ids = todo.map(function (c) { return c.id; });
    if (seen) {
      var fresh = ids.filter(function (id) { return seen.indexOf(id) < 0; });
      if (fresh.length) {
        showNewBar(fresh.length);
        try { if (navigator.vibrate) navigator.vibrate(200); } catch (e) {}
        try {
          if (window.Notification && Notification.permission === 'granted' && document.hidden) {
            new Notification('시간표: 새 신청 ' + fresh.length + '건', { body: '결보강·교체에서 확인하세요.' });
          }
        } catch (e) {}
      }
    }
    seen = ids;
  }
  function mountNotifyButton() {
    var controls = document.querySelector('.topbar .controls-row');
    if (!controls || document.getElementById('x-notify-btn') || !window.Notification || Notification.permission !== 'default') return;
    controls.insertAdjacentHTML('afterbegin', '<button type="button" id="x-notify-btn" class="btn btn-sm">알림 받기</button>');
    var b = document.getElementById('x-notify-btn');
    b.addEventListener('click', function () {
      Notification.requestPermission().then(function () { b.remove(); }).catch(function () { b.remove(); });
    });
  }

  function goTab(name) {
    var b = bridge(); if (!b) return;
    b.switchTab(name);
    document.querySelectorAll('.bottom-nav [data-go]').forEach(function (x) { x.classList.toggle('active', x.getAttribute('data-go') === name); });
    window.scrollTo(0, 0);
  }

  var SEARCH_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>';
  function mount() {
    var controls = document.querySelector('.topbar .controls-row');
    if (controls && !document.getElementById('x-search-btn')) {
      controls.insertAdjacentHTML('afterbegin', '<button type="button" id="x-search-btn" class="btn btn-sm x-icon" aria-label="시간표 찾기">' + SEARCH_ICON + '</button>');
      document.getElementById('x-search-btn').addEventListener('click', openSearch);
    }
    mountNotifyButton();
    if (!document.querySelector('.bottom-nav')) {
      var nav = document.createElement('nav');
      nav.className = 'bottom-nav';
      nav.setAttribute('aria-label', '아래 메뉴');
      nav.innerHTML = '<button type="button" data-go="timetable" class="active">시간표</button><button type="button" data-go="dashboard">결보강·교체</button><button type="button" data-search>찾기</button>';
      document.body.appendChild(nav);
      nav.querySelectorAll('[data-go]').forEach(function (b) { b.addEventListener('click', function () { goTab(b.getAttribute('data-go')); }); });
      nav.querySelector('[data-search]').addEventListener('click', openSearch);
      document.querySelectorAll('.tab-btn').forEach(function (b) {
        b.addEventListener('click', function () {
          nav.querySelectorAll('[data-go]').forEach(function (x) { x.classList.toggle('active', x.getAttribute('data-go') === b.getAttribute('data-tab')); });
        });
      });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
  window.StaffExtras = { onState: onState };
})();
