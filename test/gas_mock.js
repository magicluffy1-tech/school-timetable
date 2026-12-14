// 가짜 Apps Script 환경: dist/gas/Code.gs 를 그대로 실행한다.
// 실제 시트처럼: setValues 크기 불일치 오류, 셀 5만 자 제한, 텍스트 서식(@)이 아니면 '1-1'·'2026-12-10'·숫자 문자열 자동 변환.
const fs = require('fs'), vm = require('vm');
const CELL_LIMIT = 50000;

function autoConvert(v, fmt) {
  if (fmt === '@') return typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : (typeof v === 'number' ? String(v) : v); // 텍스트 서식 칸은 문자열로 저장
  if (typeof v !== 'string') return v;
  if (/^\d{1,4}-\d{1,2}(-\d{1,2})?$/.test(v)) return new Date(v.length <= 5 ? '2026-' + v : v); // 날짜로 바뀜
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (v === 'TRUE' || v === 'FALSE') return v === 'TRUE';
  return v;
}

class Sheet {
  constructor(name) { this.name = name; this.d = []; this.fmt = []; }
  _set(r, c, v) {
    if (typeof v === 'string' && v.length > CELL_LIMIT) throw new Error(`[${this.name}] 셀 ${CELL_LIMIT}자 초과 (${v.length}자)`);
    (this.d[r] = this.d[r] || [])[c] = autoConvert(v, (this.fmt[r] || [])[c]);
  }
  getLastRow() { let n = 0; this.d.forEach((r, i) => { if (r && r.some(v => v !== '' && v !== undefined && v !== null)) n = i + 1; }); return n; }
  getLastColumn() { let n = 0; this.d.forEach(r => (r || []).forEach((v, j) => { if (v !== '' && v !== undefined && v !== null) n = Math.max(n, j + 1); })); return n; }
  appendRow(row) { const r = this.getLastRow(); row.forEach((v, j) => this._set(r, j, v)); }
  clearContents() { this.d = []; }
  getDataRange() { return this.getRange(1, 1, Math.max(this.getLastRow(), 1), Math.max(this.getLastColumn(), 1)); }
  getRange(r, c, nr = 1, nc = 1) {
    const s = this;
    if (r < 1 || c < 1 || nr < 1 || nc < 1) throw new Error(`[${s.name}] 잘못된 범위 ${r},${c},${nr},${nc}`);
    return {
      setValues(v) {
        if (v.length !== nr || v.some(x => x.length !== nc)) throw new Error(`[${s.name}] setValues 크기 불일치: 범위 ${nr}x${nc}, 데이터 ${v.length}x${v[0] && v[0].length}`);
        v.forEach((row, i) => row.forEach((x, j) => s._set(r - 1 + i, c - 1 + j, x)));
      },
      setNumberFormat(f) { for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) (s.fmt[r - 1 + i] = s.fmt[r - 1 + i] || [])[c - 1 + j] = f; },
      clearContent() { for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) if (s.d[r - 1 + i]) s.d[r - 1 + i][c - 1 + j] = ''; },
      getValues() { const out = []; for (let i = 0; i < nr; i++) { const row = []; for (let j = 0; j < nc; j++) { const x = (s.d[r - 1 + i] || [])[c - 1 + j]; row.push(x === undefined || x === null ? '' : x); } out.push(row); } return out; }
    };
  }
}
class Spreadsheet {
  constructor() { this.sheets = {}; }
  getSheetByName(n) { return this.sheets[n] || null; }
  insertSheet(n) { return (this.sheets[n] = new Sheet(n)); }
}

function createGas(codePath, props) {
  const ss = new Spreadsheet();
  const tokens = {}; // idToken -> email
  const ctx = {
    console,
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, openById: () => ss },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: t => ({ text: t, setMimeType() { return this; } }) },
    UrlFetchApp: {
      fetch(url) {
        const tok = decodeURIComponent(url.split('id_token=')[1]);
        const email = tokens[tok];
        return { getResponseCode: () => (email ? 200 : 400), getContentText: () => JSON.stringify({ aud: props.CLIENT_ID, email, email_verified: true }) };
      }
    }
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(codePath, 'utf8'), ctx, { filename: 'Code.gs' });
  const call = (email, body) => {
    const tok = 'tok_' + email; tokens[tok] = email;
    const out = ctx.doPost({ postData: { contents: JSON.stringify(Object.assign({ idToken: tok }, body)) } });
    return JSON.parse(out.text);
  };
  const get = () => JSON.parse(ctx.doGet({ parameter: {} }).text);
  return { ss, ctx, call, get };
}
module.exports = { createGas };
