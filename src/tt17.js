/**
 * tt17.js — 17주 고정 시간표 조합 도우미 계산 엔진 (UI 없는 순수 함수)
 * 개발 지침 「17주 고정 시간표 조합 도우미」 5~8장 규칙을 그대로 옮김 (2026-12-11 Claude)
 *  - compute(state) → result  : 고정 칸·변동 칸·주차별 배치·오류/경고·지표
 *  - proposals(state) → Candidate[] : 전 학년 공통 / 한 주 통째로 / 월 1회 블록 / 이 학년 창체만큼
 *  - diagnose(state) → 문장 목록 (②단계 진단 요약)
 *  - rowsFromCurriculum(curRows, g, sem) → 편제(행) 변환
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TT17 = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var S = 33;
  var W = 17;
  var TOTAL = S * W; // 561
  var WEEKS = [];
  for (var wi = 1; wi <= W; wi++) WEEKS.push(wi);

  function num(v) { var n = Number(v); return isNaN(n) ? 0 : n; }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  /** total을 n개로 나눔: 앞에서부터 나머지 +1 */
  function split(total, n) {
    if (!n) return [];
    var base = Math.floor(total / n);
    var rem = total - base * n;
    var out = [];
    for (var i = 0; i < n; i++) out.push(base + (i < rem ? 1 : 0));
    return out;
  }

  /** 1~17주(또는 pool)에서 k주를 고르게 고름. k=11 → 1·3·4·6·7·9·11·12·14·15·17 */
  function evenWeeks(k, pool) {
    pool = pool || WEEKS;
    var n = pool.length;
    k = Math.max(0, Math.min(k, n));
    if (k === 0) return [];
    if (k === 1) return [pool[Math.floor((n - 1) / 2)]];
    var out = [];
    for (var i = 0; i < k; i++) {
      var w = pool[Math.round(i * (n - 1) / (k - 1))];
      if (out.indexOf(w) === -1) out.push(w);
    }
    return out;
  }

  function isOneWeekCut(h) { return h > 0 && h % W !== 0 && h % 16 === 0; }

  /** 6장: 추정 원인 문구 */
  function cause(h) {
    h = num(h);
    if (h % W === 0) return '주 ' + (h / W) + '칸 딱 맞음';
    if (h % 16 === 0) return '1주 감축형: 주 ' + (h / 16) + '칸 × 16주 (원래 ' + (h / 16 * W) + ') → 올림이 자연스러움';
    if ((h + 1) % W === 0) return '학자시 1시간 차감(−1) 추정';
    if ((h + 2) % W === 0) return '2시간 차감 추정';
    if (h % W === 1) return '1시간 추가 추정';
    return '편제 시수 자체가 비배수';
  }

  /** 교과 모드: exact(배수) / ceil / floor */
  function modeOf(row, modes) {
    var h = num(row.hours);
    if (h % W === 0) return 'exact';
    var m = modes && modes[row.name];
    if (m === 'ceil' || m === 'floor') return m;
    return (h % W >= 9 || isOneWeekCut(h)) ? 'ceil' : 'floor';
  }

  /** 붙여넣기 줄의 구분 자동 판정 */
  function guessKind(name) {
    var s = String(name || '');
    if (/학자시|학교자율/.test(s)) return '학자시';
    if (/스클|스포츠/.test(s)) return '고정 활동';
    if (/동아리/.test(s)) return '동아리';
    if (/창체|자율|진로/.test(s)) return '창체';
    return '교과';
  }

  function parsePaste(text) {
    var rows = [];
    String(text || '').split(/\r?\n/).forEach(function (line) {
      var t = line.trim();
      if (!t) return;
      var m = /^(.*?)[\t,\s]+(-?\d+(?:\.\d+)?)\s*$/.exec(t);
      if (!m) return;
      var name = m[1].replace(/[\t,]+$/, '').trim();
      if (!name) return;
      rows.push({ name: name, hours: Number(m[2]), kind: guessKind(name) });
    });
    return rows;
  }

  function defaultState(label, rows) {
    return {
      label: label || '',
      rows: rows || [],
      modes: {},
      order: 'subject',
      chFixed: 0,
      common: 2,
      eventWeek: 17,
      club: { mode: 'block', weeks: [4, 8, 12, 16] },
      hak: { mode: 'fixed', weeks: [] },
      swapWeeks: [],
      saved: [],
      step: 0
    };
  }

  function sumKind(rows, kind) {
    return (rows || []).filter(function (r) { return r.kind === kind; }).reduce(function (a, r) { return a + num(r.hours); }, 0);
  }

  /** 7장: 계산 엔진 */
  function compute(state) {
    var st = state || {};
    var rows = (st.rows || []).filter(function (r) { return r && String(r.name || '').trim() !== ''; });
    var errors = [];
    var warnings = [];
    var res = {
      ok: false, errors: errors, warnings: warnings,
      total: 0, fixed: [], R: 0, weeks: [], subjects: [],
      chFixed: 0, chH: 0, chFlex: 0, clubH: 0, hakH: 0,
      swaps: 0, changes: 0, changedWeeks: 0, chMin: 0, chMax: 0, giveTotal: 0
    };
    var total = rows.reduce(function (a, r) { return a + num(r.hours); }, 0);
    res.total = total;
    // 7-1 합계
    if (total !== TOTAL) {
      var d = total - TOTAL;
      errors.push('학기 합계가 ' + total + '시간으로 기준 ' + TOTAL + '시간(33칸 × 17주)과 ' + (d > 0 ? '+' : '') + d + '시간 차이가 나서 어떤 조합으로도 맞지 않습니다.');
    }

    // 7-2 고정 칸
    var fixed = [];
    var subjects = [];
    rows.filter(function (r) { return r.kind === '교과'; }).forEach(function (r) {
      var h = num(r.hours);
      var mode = modeOf(r, st.modes);
      var q = Math.floor(h / W);
      var rr = h % W;
      var sb = { name: r.name, hours: h, mode: mode, slots: q, give: 0, need: 0 };
      if (mode === 'ceil') { sb.slots = q + 1; sb.give = W - rr; }
      if (mode === 'floor') { sb.need = rr; }
      subjects.push(sb);
      if (sb.slots > 0) fixed.push({ name: r.name, slots: sb.slots, kind: '교과' });
    });
    var clubH = sumKind(rows, '동아리');
    var clubMode = (st.club && st.club.mode) || 'weekly';
    var chH = sumKind(rows, '창체') + (clubMode === 'inside' ? clubH : 0);
    var chFixed = Math.max(0, Math.min(S, Math.floor(num(st.chFixed))));
    var common = num(st.common);
    var chFlex = chH - W * chFixed;
    res.clubH = clubH; res.chH = chH; res.chFixed = chFixed; res.chFlex = chFlex;
    if (chFixed > 0) fixed.push({ name: chFixed === common ? '창체 (전 학년 공통)' : '창체', slots: chFixed, kind: '창체' });

    var clubW = {};
    var hakW = {};
    WEEKS.forEach(function (w) { clubW[w] = 0; hakW[w] = 0; });
    if (clubH > 0) {
      if (clubMode === 'weekly') {
        if (clubH % W === 0) fixed.push({ name: '동아리', slots: clubH / W, kind: '동아리' });
        else errors.push('동아리 ' + clubH + '시간은 17의 배수가 아니라 매주 같은 칸으로 고정할 수 없습니다. ⑤단계에서 블록 운영을 고르세요.');
      } else if (clubMode === 'inside') {
        if (chFixed === 0) errors.push('동아리를 창체 고정 칸 안에서 운영하려면 창체 고정 칸이 1칸 이상 있어야 합니다. ③단계에서 창체 고정 칸을 늘리거나 ⑤단계에서 다른 방법을 고르세요.');
      } else {
        var cw = ((st.club && st.club.weeks) || []).filter(function (w) { return w >= 1 && w <= W; }).sort(function (a, b) { return a - b; });
        if (!cw.length) errors.push('동아리를 모아서 운영할 주차를 ⑤단계에서 고르세요.');
        var cs = split(clubH, cw.length);
        cw.forEach(function (w, i) { clubW[w] += cs[i]; });
      }
    }
    var hakH = sumKind(rows, '학자시');
    res.hakH = hakH;
    if (hakH > 0) {
      var hakMode = (st.hak && st.hak.mode) || 'fixed';
      if (hakMode === 'fixed') {
        if (hakH % W === 0) fixed.push({ name: '학자시', slots: hakH / W, kind: '학자시' });
        else errors.push('학자시 ' + hakH + '시간은 17의 배수가 아니라 매주 고정 칸으로 둘 수 없습니다. ⑥단계에서 주차 지정을 고르세요.');
      } else {
        var hw = ((st.hak && st.hak.weeks) || []).filter(function (w) { return w >= 1 && w <= W; }).sort(function (a, b) { return a - b; });
        if (!hw.length) errors.push('학자시를 넣을 주차를 ⑥단계에서 고르세요.');
        var hs = split(hakH, hw.length);
        hw.forEach(function (w, i) { hakW[w] += hs[i]; });
      }
    }
    rows.filter(function (r) { return r.kind === '고정 활동'; }).forEach(function (r) {
      var h = num(r.hours);
      if (h % W === 0) { if (h > 0) fixed.push({ name: r.name, slots: h / W, kind: '고정 활동' }); }
      else errors.push(r.name + ' ' + h + '시간은 17의 배수가 아니라 고정 활동 칸으로 둘 수 없습니다.');
    });
    var fixedSum = fixed.reduce(function (a, f) { return a + f.slots; }, 0);
    var R = S - fixedSum;
    res.fixed = fixed; res.R = R; res.subjects = subjects;
    res.giveTotal = subjects.reduce(function (a, s) { return a + s.give; }, 0);
    if (R < 0) {
      errors.push('고정 칸이 ' + fixedSum + '칸으로 33칸을 넘습니다. 창체 고정 칸을 줄이거나 학자시·동아리를 주차 지정/블록으로 바꾸거나 교과를 내림으로 바꾸세요.');
      res.ok = false;
      return res;
    }

    // 7-3 주차별 배치
    var wk = {};
    WEEKS.forEach(function (w) { wk[w] = { w: w, free: R, gives: [], needs: [], swap: 0, club: clubW[w], hak: hakW[w], ch: 0 }; });
    var giveLeft = {};
    subjects.forEach(function (s) { giveLeft[s.name] = s.give; });
    var swapLeft = Math.max(0, -chFlex);
    var swapTotal = swapLeft;
    var swapPlan = (st.swapWeeks && st.swapWeeks.length)
      ? st.swapWeeks.filter(function (w) { return w >= 1 && w <= W; })
      : evenWeeks(Math.min(swapLeft, W));
    var perSwap = swapPlan.length ? Math.min(Math.ceil(swapTotal / swapPlan.length), chFixed) : 0;
    var countIn = function (arr, name) { return arr.filter(function (x) { return x === name; }).length; };
    var doSwap = function (o, n) { o.swap += n; o.free += n; swapLeft -= n; };

    // A. 수요 주 채우기
    WEEKS.forEach(function (w) {
      var o = wk[w];
      var def = o.club + o.hak - o.free;
      if (def <= 0) return;
      if (swapPlan.indexOf(w) !== -1 && swapLeft > 0) {
        var n1 = Math.min(def, perSwap - o.swap, swapLeft);
        if (n1 > 0) { doSwap(o, n1); def -= n1; }
      }
      while (def > 0) {
        var cand = subjects.filter(function (s) { return giveLeft[s.name] > 0 && countIn(o.gives, s.name) < s.slots; });
        if (!cand.length) break;
        cand.sort(function (a, b) {
          return countIn(o.gives, a.name) - countIn(o.gives, b.name) || giveLeft[b.name] - giveLeft[a.name];
        });
        var pick = cand[0];
        o.gives.push(pick.name); o.free += 1; giveLeft[pick.name] -= 1; def -= 1;
      }
      if (def > 0 && swapLeft > 0) {
        var n3 = Math.min(def, chFixed - o.swap, swapLeft);
        if (n3 > 0) { doSwap(o, n3); def -= n3; }
      }
    });

    // B. 남은 비켜 주기
    subjects.forEach(function (s) {
      while (giveLeft[s.name] > 0) {
        var ws = WEEKS.filter(function (w) { return countIn(wk[w].gives, s.name) < s.slots; });
        if (!ws.length) break;
        ws.sort(function (a, b) {
          var da = (wk[a].club + wk[a].hak) > 0 ? 0 : 1;
          var db = (wk[b].club + wk[b].hak) > 0 ? 0 : 1;
          return da - db || (wk[a].gives.length + wk[a].needs.length) - (wk[b].gives.length + wk[b].needs.length) || a - b;
        });
        var o = wk[ws[0]];
        o.gives.push(s.name); o.free += 1; giveLeft[s.name] -= 1;
      }
    });

    // C. 내림 교과 추가
    var slack = function (o) { return o.free - o.club - o.hak - o.needs.length; };
    subjects.forEach(function (s) {
      for (var k = 0; k < s.need; k++) {
        var ws = WEEKS.filter(function (w) { return wk[w].needs.indexOf(s.name) === -1; });
        if (!ws.length) break;
        ws.sort(function (a, b) { return slack(wk[b]) - slack(wk[a]) || a - b; });
        var o = wk[ws[0]];
        if (slack(o) <= 0 && swapLeft > 0) {
          var sw = ws.filter(function (w) { return wk[w].swap < chFixed; });
          if (sw.length) { o = wk[sw[0]]; doSwap(o, 1); }
        }
        o.needs.push(s.name);
      }
    });

    // D. 창체 채우기
    var weeks = WEEKS.map(function (w) { var o = wk[w]; o.ch = o.free - o.club - o.hak - o.needs.length; return o; });
    res.weeks = weeks;

    // 7-4 검증
    var shortW = weeks.filter(function (o) { return o.ch < 0; });
    if (shortW.length) {
      var D = weeks.reduce(function (a, o) { return a + Math.max(0, o.club + o.hak - R); }, 0);
      errors.push(shortW.map(function (o) { return o.w + '주'; }).join(', ') + '에 칸이 모자랍니다. 동아리·학자시 주에 변동 칸 ' + R + '칸을 넘는 시간이 모두 ' + D +
        '시간인데, 올림 교과가 비켜 줄 수 있는 시간은 ' + res.giveTotal + '시간뿐입니다. 해결: 블록 횟수를 늘려 한 번에 몰리는 시간을 줄이거나, 학자시 주를 동아리 주와 겹치지 않게 나누거나, 내림 교과를 올림으로 바꾸거나, 창체 고정 칸을 줄이세요.');
    }
    var sumCh = weeks.reduce(function (a, o) { return a + o.ch; }, 0);
    if (!errors.length && swapLeft > 0) {
      errors.push('창체 고정 칸(' + chFixed + '칸 × 17 = ' + (chFixed * W) + '시간)이 이 학년 창체 ' + chH + '시간보다 ' + (-chFlex) + '시간 많은데, 그중 ' + swapLeft +
        '시간을 교과·학자시로 바꿔 쓸 곳이 없습니다. 학자시를 \'주차 지정\'으로 두거나 교과를 내림으로 바꾸세요.');
    }
    if (!errors.length && sumCh !== Math.max(0, chFlex)) {
      warnings.push('주차별 창체 합 ' + sumCh + '시간이 남는 창체 ' + Math.max(0, chFlex) + '시간과 다릅니다. 설정을 확인하세요.');
    }

    // 7-5 지표
    res.swaps = weeks.reduce(function (a, o) { return a + o.swap; }, 0);
    res.changes = weeks.reduce(function (a, o) { return a + o.gives.length + o.needs.length; }, 0);
    res.changedWeeks = weeks.filter(function (o) { return o.gives.length || o.needs.length || o.swap; }).length;
    res.chMin = Math.min.apply(null, weeks.map(function (o) { return o.ch; }));
    res.chMax = Math.max.apply(null, weeks.map(function (o) { return o.ch; }));
    res.ok = errors.length === 0;
    return res;
  }

  function withCfg(state, cfg) {
    var s = clone(state);
    Object.keys(cfg || {}).forEach(function (k) { s[k] = clone(cfg[k]); });
    return s;
  }

  /** 학자시 옵션 목록 */
  function hakOpts(state, avoid) {
    var hakH = sumKind(state.rows, '학자시');
    if (!hakH) return [{ mode: 'fixed', weeks: [] }];
    var out = [];
    if (hakH % W === 0) out.push({ mode: 'fixed', weeks: [] });
    if (hakH >= W) out.push({ mode: 'weeks', weeks: WEEKS.slice() });
    else {
      var pool = WEEKS.filter(function (w) { return (avoid || []).indexOf(w) === -1; });
      out.push({ mode: 'weeks', weeks: evenWeeks(hakH, pool) });
    }
    return out;
  }

  /** 8장: 제안 생성 */
  function proposals(state) {
    var st = state || defaultState();
    var common = num(st.common);
    var ev = Math.max(1, Math.min(W, num(st.eventWeek) || W));
    var clubH = sumKind(st.rows, '동아리');
    var chOnly = sumKind(st.rows, '창체');
    var list = [];
    if (common > 0) {
      list.push({
        id: 'common', title: '전 학년 공통 창체 맞춤형',
        desc: '다른 학년과 같은 시간에 창체 ' + common + '칸을 두고, 남는 창체 칸은 이 학년 교과·학자시로 바꿔 씁니다.',
        cfg: { chFixed: common, order: 'changche', club: { mode: clubH ? 'inside' : 'weekly', weeks: [] } }, avoid: [],
        pros: ['전교 행사·학년 혼합 동아리·강사 시간을 매주 같은 칸에 맞출 수 있음', '학생 안내 시간표가 전 학년 같은 모양', '담임·동아리 교사가 그 시간에 다른 수업으로 묶이지 않음'],
        cons: ['창체 시간에 이 학년만 교과·학자시를 하는 회차가 생김 → 그 시간에 들어갈 교사(담임 등)를 정해야 함', '학자시가 고정 칸 없이 흩어질 수 있음']
      });
    }
    list.push({
      id: 'week', title: '한 주 통째로 (행사 주간)',
      desc: ev + '주에 동아리·창체를 몰고, 나머지 주는 시간표를 완전히 고정합니다.',
      cfg: { chFixed: 0, order: 'subject', club: { mode: 'block', weeks: [ev] } }, avoid: [ev],
      pros: ['학기 대부분의 시간표가 완전히 고정', '교체 작업이 한 주에만 생김'],
      cons: ['그 주는 시간표가 크게 바뀜(행사 주간 안내 필요)', '다른 학년과 창체 시간이 다름']
    });
    list.push({
      id: 'month', title: '동아리 월 1회 블록',
      desc: '4·8·12·16주에 동아리를 모아서 운영합니다.',
      cfg: { chFixed: 0, order: 'subject', club: { mode: 'block', weeks: [4, 8, 12, 16] } }, avoid: [4, 8, 12, 16],
      pros: ['동아리를 길게 운영', '바뀌는 날이 한 달에 한 번으로 예측 가능'],
      cons: ['다른 학년과 창체 시간이 다름', '블록 날마다 교체 안내 필요']
    });
    var n = Math.floor((chOnly + clubH) / W);
    if (n > 0 && n !== common) {
      list.push({
        id: 'own', title: '이 학년 창체 시수만큼 고정 (' + n + '칸)',
        desc: '이 학년 창체(동아리 포함) 시수에 맞춰 창체 ' + n + '칸만 고정합니다.',
        cfg: { chFixed: n, order: 'changche', club: { mode: clubH ? 'inside' : 'weekly', weeks: [] } }, avoid: [],
        pros: ['창체 칸 교체가 거의 없음'],
        cons: ['다른 학년과 창체 칸 수가 달라 전교 운영과 어긋남']
      });
    }
    list.forEach(function (c) {
      var first = null;
      var chosen = null;
      hakOpts(st, c.avoid).forEach(function (h) {
        if (chosen) return;
        var cfg = Object.assign({}, c.cfg, { hak: h, swapWeeks: [] });
        var r = compute(withCfg(st, cfg));
        if (!first) first = { cfg: cfg, result: r };
        if (r.ok) chosen = { cfg: cfg, result: r };
      });
      var pick = chosen || first;
      c.cfg = pick.cfg;
      c.result = pick.result;
      c.ok = !!chosen;
      c.match = c.cfg.chFixed === common && common > 0;
      delete c.avoid;
    });
    var okList = list.filter(function (c) { return c.ok; }).slice().sort(function (a, b) {
      return (b.match ? 1 : 0) - (a.match ? 1 : 0) || a.result.changedWeeks - b.result.changedWeeks || a.result.changes - b.result.changes;
    });
    if (okList[0]) {
      okList[0].recommended = true;
      okList[0].reason = okList[0].match
        ? '33×17이 맞으면서 전 학년 창체 시간을 맞출 수 있어 운영이 가장 편합니다.'
        : '가능한 안 중 시간표가 바뀌는 주가 가장 적습니다.';
    }
    return list;
  }

  /** ②단계 진단 요약 문장 */
  function diagnose(state) {
    var st = state || {};
    var rows = st.rows || [];
    var out = [];
    var total = rows.reduce(function (a, r) { return a + num(r.hours); }, 0);
    out.push('학기 합계 ' + total + '시간 (' + (total === TOTAL ? '561 맞음' : '561 아님: ' + (total - TOTAL > 0 ? '+' : '') + (total - TOTAL) + '시간') + ')');
    var cut = rows.filter(function (r) { return r.kind === '교과' && isOneWeekCut(num(r.hours)); });
    if (cut.length) {
      var giveN = cut.reduce(function (a, r) { return a + num(r.hours) / 16; }, 0);
      out.push('한 주씩 줄인 교과 ' + cut.length + '과목(' + cut.map(function (r) { return r.name; }).join('·') + '): 학기 중 ' + giveN + '번 자리를 비켜 줄 수 있음');
    }
    var C = sumKind(rows, '창체') + sumKind(rows, '동아리');
    var c = num(st.common);
    if (C > 0) {
      var t = '창체(동아리 포함, 고정 활동 제외) ' + C + '시간 → 공통 창체 ' + c + '칸이면 ' + (W * c) + '시간이라 ';
      if (W * c > C) t += (W * c - C) + '회는 교과·학자시로 교체';
      else if (W * c === C) t += '딱 맞음';
      else t += (C - W * c) + '시간은 칸 밖에서 운영';
      out.push(t);
    }
    var H = sumKind(rows, '학자시');
    if (H > 0) out.push('학자시 ' + H + '시간 (' + (H % W === 0 ? '주 ' + (H / W) + '칸으로 고정 가능' : '17의 배수 아님') + ')');
    return out;
  }

  /** 앱 편제(curriculum 행) → 도우미 행. 창체 한 행의 비고 '자율10·동아리12·스포츠클럽17·진로1'을 나눠 읽는다 */
  function rowsFromCurriculum(curRows, grade, semester) {
    var g = Number(grade);
    var sem = Number(semester);
    var out = [];
    (curRows || []).filter(function (r) { return Number(r.grade) === g && Number(r.semester) === sem; }).forEach(function (r) {
      var h = num(r.semesterHours);
      var cat = String(r.category || '');
      var name = String(r.subject || '').trim();
      if (cat === '학교자율') { out.push({ name: name, hours: h, kind: '학자시' }); return; }
      if (cat === '창체' || /^창체/.test(name)) {
        var parts = [];
        var re = /(자율|동아리|스포츠클럽|스클|진로)\s*(\d+)/g;
        var m;
        while ((m = re.exec(String(r.note || ''))) !== null) parts.push({ k: m[1], h: Number(m[2]) });
        var psum = parts.reduce(function (a, p) { return a + p.h; }, 0);
        if (parts.length && psum === h) {
          parts.forEach(function (p) {
            if (!p.h) return;
            if (p.k === '동아리') out.push({ name: '창체 동아리', hours: p.h, kind: '동아리' });
            else if (p.k === '스포츠클럽' || p.k === '스클') out.push({ name: '스포츠클럽', hours: p.h, kind: '고정 활동' });
            else out.push({ name: '창체 ' + p.k, hours: p.h, kind: '창체' });
          });
        } else out.push({ name: name || '창체', hours: h, kind: '창체' });
        return;
      }
      if (/스포츠/.test(name)) { out.push({ name: name, hours: h, kind: '고정 활동' }); return; }
      out.push({ name: name, hours: h, kind: '교과' });
    });
    // 같은 이름 합치기
    var merged = [];
    out.forEach(function (r) {
      var f = merged.find(function (x) { return x.name === r.name && x.kind === r.kind; });
      if (f) f.hours += r.hours; else merged.push(Object.assign({}, r));
    });
    return merged;
  }

  /** 10장: 내보내기 JSON */
  function exportPlan(state, result) {
    var r = result || compute(state);
    return {
      label: state.label || '',
      fixed: r.fixed.map(function (f) { return { name: f.name, slots: f.slots, kind: f.kind }; }),
      flexSlots: r.R,
      club: clone(state.club || {}),
      hak: clone(state.hak || {}),
      modes: r.subjects.filter(function (s) { return s.mode !== 'exact'; }).reduce(function (a, s) { a[s.name] = s.mode; return a; }, {}),
      chFixed: r.chFixed,
      common: num(state.common),
      weeks: r.weeks.map(function (o) { return { w: o.w, gives: o.gives.slice(), needs: o.needs.slice(), swap: o.swap, club: o.club, hak: o.hak, ch: o.ch }; })
    };
  }

  // 3장 편제표 2학년 1학기 프리셋 / 13장 예시 데이터
  var PRESET_2_1 = [
    ['국어', 64], ['역사', 48], ['도덕', 32], ['수학', 64], ['과학', 64], ['기술·가정', 48], ['체육', 51],
    ['음악', 17], ['미술', 17], ['영어', 48], ['보건', 17], ['진로와 직업', 17]
  ].map(function (x) { return { name: x[0], hours: x[1], kind: '교과' }; }).concat([
    { name: '인공지능과 문제해결', hours: 34, kind: '학자시' },
    { name: '창체 자율', hours: 10, kind: '창체' },
    { name: '창체 동아리', hours: 12, kind: '동아리' },
    { name: '스포츠클럽', hours: 17, kind: '고정 활동' },
    { name: '창체 진로', hours: 1, kind: '창체' }
  ]);
  var SAMPLE = [
    ['국어', 84, '교과'], ['수학', 67, '교과'], ['영어', 67, '교과'], ['과학', 67, '교과'], ['사회', 67, '교과'],
    ['체육', 50, '교과'], ['예술', 101, '교과'], ['학자시', 7, '학자시'], ['창체', 34, '창체'], ['동아리', 17, '동아리']
  ].map(function (x) { return { name: x[0], hours: x[1], kind: x[2] }; });
  function sampleState() {
    var s = defaultState('예시', clone(SAMPLE));
    s.chFixed = 0;
    s.club = { mode: 'block', weeks: [4, 8, 12, 16] };
    s.hak = { mode: 'weeks', weeks: [2, 5, 7, 9, 11, 13, 15] };
    return s;
  }

  return {
    S: S, W: W, TOTAL: TOTAL, WEEKS: WEEKS,
    split: split, evenWeeks: evenWeeks, cause: cause, modeOf: modeOf, isOneWeekCut: isOneWeekCut,
    guessKind: guessKind, parsePaste: parsePaste, defaultState: defaultState, sampleState: sampleState,
    compute: compute, withCfg: withCfg, hakOpts: hakOpts, proposals: proposals, diagnose: diagnose,
    rowsFromCurriculum: rowsFromCurriculum, exportPlan: exportPlan,
    PRESET_2_1: PRESET_2_1, SAMPLE: SAMPLE
  };
});
