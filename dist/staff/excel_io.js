/**
 * src/excel_io.js
 * 브라우저/Node 공용 - 순수 JS 기반 엑셀(.xlsx, OOXML) 양식 생성 및 파싱 모듈
 * - 외부 CDN 없이 스쿨넷/오프라인 환경에서도 100% 동작
 * - 양식 다운로드: STORE ZIP 기반 표준 .xlsx (시트: 교사_기초자료입력, 작성안내)
 * - 파일 업로드: Excel 저장 파일(.xlsx STORE/DEFLATE) 및 .csv 다중 파일 파싱 지원
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    var shared = require('./shared.js');
    module.exports = factory(shared);
  } else {
    root.ExcelTemplateIO = factory(root.TimetableShared);
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (Shared) {
  'use strict';

  var CRC_TABLE = (function () {
    var table = new Uint32Array(256);
    for (var i = 0; i < 256; i++) {
      var c = i;
      for (var k = 0; k < 8; k++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[i] = c >>> 0;
    }
    return table;
  }());

  function crc32(bytes) {
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function toUtf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    return new Uint8Array(Buffer.from(str, 'utf8'));
  }

  function fromUtf8Bytes(bytes) {
    if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(bytes);
    return Buffer.from(bytes).toString('utf8');
  }

  function escXml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function unescXml(str) {
    return String(str || '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&');
  }

  function buildStoreZip(entries) {
    var localChunks = [];
    var centralChunks = [];
    var offset = 0;

    for (var i = 0; i < entries.length; i++) {
      var nameBytes = toUtf8Bytes(entries[i].name);
      var dataBytes = typeof entries[i].content === 'string'
        ? toUtf8Bytes(entries[i].content)
        : entries[i].content;
      var crc = crc32(dataBytes);
      var size = dataBytes.length;

      var lh = new Uint8Array(30 + nameBytes.length);
      var lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034B50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint16(10, 0, true);
      lv.setUint16(12, 0x5421, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      lh.set(nameBytes, 30);
      localChunks.push(lh, dataBytes);

      var ch = new Uint8Array(46 + nameBytes.length);
      var cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014B50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, 0, true);
      cv.setUint16(14, 0x5421, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);
      centralChunks.push(ch);

      offset += lh.length + dataBytes.length;
    }

    var centralSize = centralChunks.reduce(function (acc, c) { return acc + c.length; }, 0);
    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054B50, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);

    var out = new Uint8Array(offset + centralSize + eocd.length);
    var pos = 0;
    localChunks.forEach(function (c) { out.set(c, pos); pos += c.length; });
    centralChunks.forEach(function (c) { out.set(c, pos); pos += c.length; });
    out.set(eocd, pos);
    return out;
  }

  function colIndexToLetter(idx) {
    var s = '';
    var n = idx + 1;
    while (n > 0) {
      var rem = (n - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function letterToColIndex(letters) {
    var col = 0;
    for (var i = 0; i < letters.length; i++) {
      col = col * 26 + (letters.charCodeAt(i) - 64);
    }
    return col - 1;
  }

  function buildWorksheetXml(rows, sheetOpts) {
    var sheetRows = rows.map(function (row, rIdx) {
      var cells = row.map(function (rawVal, cIdx) {
        var ref = colIndexToLetter(cIdx) + (rIdx + 1);
        var isObj = rawVal && typeof rawVal === 'object' && !Array.isArray(rawVal);
        var val = isObj ? rawVal.value : rawVal;
        var formula = isObj ? rawVal.formula : null;
        var sAttr = (isObj && rawVal.locked) ? ' s="1"' : ' s="0"';
        if (formula) {
          var cached = (typeof val === 'number' && !isNaN(val)) ? val : 0;
          return '<c r="' + ref + '"' + sAttr + '><f>' + escXml(formula) + '</f><v>' + cached + '</v></c>';
        }
        if (typeof val === 'number' && !isNaN(val)) {
          return '<c r="' + ref + '"' + sAttr + ' t="n"><v>' + val + '</v></c>';
        }
        return '<c r="' + ref + '"' + sAttr + ' t="inlineStr"><is><t>' + escXml(val == null ? '' : String(val)) + '</t></is></c>';
      }).join('');
      return '<row r="' + (rIdx + 1) + '">' + cells + '</row>';
    }).join('');

    var protectXml = (sheetOpts && sheetOpts.protect)
      ? '<sheetProtection sheet="1" objects="1" scenarios="1"/>'
      : '';
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetData>' + sheetRows + '</sheetData>' +
      protectXml +
      '</worksheet>';
  }

  /**
   * 교사 배포용 기초자료 작성 엑셀(.xlsx) 양식 생성
   * onlyTeacherId 지정 시 해당 교사 1명의 행만 포함된 개인용 .xlsx 생성
   */
  function buildTemplateXlsxBytes(state, onlyTeacherId) {
    var allTeachers = (state && state.teachers) || [];
    var teachers = onlyTeacherId
      ? allTeachers.filter(function (t) { return t.id === onlyTeacherId; })
      : allTeachers;
    var assignments = (state && state.assignments) || [];

    var headers = [
      '교사ID', '교사명', '담당과목', '담임반',
      '1학년_담당반', '1학년_반당시수',
      '2학년_담당반', '2학년_반당시수',
      '3학년_담당반', '3학년_반당시수',
      '창체_추가시수', '스포츠_추가시수',
      '2연강여부(Y/N)', '출강불가(요일/교시)', '과목배제시간', '배제사유'
    ];

    function formatClassNums(list, planObj) {
      var ids = (planObj && Array.isArray(planObj.classIds))
        ? planObj.classIds
        : list.map(function (a) { return a.classId; });
      return ids.map(function (cid) {
        var parts = String(cid).split('-');
        return parts[1] || cid;
      }).join(',');
    }

    var dataRows = [headers];
    teachers.forEach(function (t) {
      var tAssigns = assignments.filter(function (a) { return a.teacherId === t.id; });
      var g1List = tAssigns.filter(function (a) { return Number(a.grade) === 1; });
      var g2List = tAssigns.filter(function (a) { return Number(a.grade) === 2; });
      var g3List = tAssigns.filter(function (a) { return Number(a.grade) === 3; });
      var gp = t.gradePlan || {};
      var g1Classes = formatClassNums(g1List, gp[1]);
      var g1Hrs = gp[1] ? Number(gp[1].hoursPerClass) : (g1List[0] ? Number(g1List[0].weeklyHours) : 0);
      var g2Classes = formatClassNums(g2List, gp[2]);
      var g2Hrs = gp[2] ? Number(gp[2].hoursPerClass) : (g2List[0] ? Number(g2List[0].weeklyHours) : 0);
      var g3Classes = formatClassNums(g3List, gp[3]);
      var g3Hrs = gp[3] ? Number(gp[3].hoursPerClass) : (g3List[0] ? Number(g3List[0].weeklyHours) : 0);

      var anyDouble = tAssigns.some(function (a) { return Boolean(a.preferDouble); });
      var exclList = [];
      var reasonList = [];
      tAssigns.forEach(function (a) {
        if (Array.isArray(a.excludedSlots)) {
          a.excludedSlots.forEach(function (s) { if (exclList.indexOf(s) === -1) exclList.push(s); });
        }
        if (a.excludeReason && reasonList.indexOf(a.excludeReason) === -1) {
          reasonList.push(a.excludeReason);
        }
      });

      dataRows.push([
        t.id,
        t.name,
        t.subject,
        t.homeroomClassId || '',
        g1Classes, g1Hrs,
        g2Classes, g2Hrs,
        g3Classes, g3Hrs,
        Number(t.extraCreativeHours) || 0,
        Number(t.extraSportsHours) || 0,
        anyDouble ? 'Y' : 'N',
        Array.isArray(t.unavailableSlots) ? t.unavailableSlots.join(', ') : (t.unavailableSlots || ''),
        exclList.join(', '),
        reasonList.join(', ')
      ]);
    });

    var guideRows = [
      ['항목', '작성 방법 및 예시'],
      ['교사ID', '신규 교사는 비워두세요. 업로드 시 과목코드+랜덤 ID(예: T_HIS_4K9M)가 자동 부여됩니다.'],
      ['교사명 / 담당과목', '본인 성명과 우리 학교 교과목명 입력 (아래 과목코드표 참고)'],
      ['담임반', '담임인 경우 학급 입력 (예: 1-1), 비담임은 비워두세요.'],
      ['학년별 담당반 / 반당시수', '예: 1~5반 주당 4시간이면 담당반="1~5" (또는 "1,2,3,4,5"), 반당시수=4 입력'],
      ['창체 / 스포츠 추가시수', '비교과(창체, 스포츠) 담당 주당 시수 입력 (교과 기준시수에 자동 합산)'],
      ['2연강여부(Y/N)', '미술/기술가정/체육 등 2연강 블록 수업이면 Y, 아니면 N'],
      ['출강불가 / 과목배제시간', '순회교사 불가 요일(예: 화, 목-7) 또는 과목 배제 시간(예: 월-1) 및 사유'],
      ['', ''],
      ['[우리학교 과목코드표]', '교과목 14개 + 비교과 2개']
    ];
    ((Shared && Shared.SCHOOL_SUBJECTS) || []).forEach(function (s) {
      guideRows.push(['교과 [' + s.code + ']', s.name]);
    });
    ((Shared && Shared.EXTRA_SUBJECTS) || []).forEach(function (s) {
      guideRows.push(['비교과 [' + s.code + ']', s.name + ' (추가시수)']);
    });

    var contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '</Types>';

    var rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>';

    var workbookXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets>' +
      '<sheet name="교사_기초자료입력" sheetId="1" r:id="rId1"/>' +
      '<sheet name="작성안내" sheetId="2" r:id="rId2"/>' +
      '</sheets>' +
      '</workbook>';

    var wbRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
      '</Relationships>';

    return buildStoreZip([
      { name: '[Content_Types].xml', content: contentTypes },
      { name: '_rels/.rels', content: rels },
      { name: 'xl/workbook.xml', content: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', content: wbRels },
      { name: 'xl/worksheets/sheet1.xml', content: buildWorksheetXml(dataRows) },
      { name: 'xl/worksheets/sheet2.xml', content: buildWorksheetXml(guideRows) }
    ]);
  }

  function buildTemplateXlsxBlob(state, onlyTeacherId) {
    return new Blob([buildTemplateXlsxBytes(state, onlyTeacherId)], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
  }

  /**
   * 모든 교사별 개인용 .xlsx 파일(1인 1파일)을 하나의 .zip 아카이브로 일괄 생성
   */
  function buildAllTeachersZipBytes(state) {
    var teachers = (state && state.teachers) || [];
    var zipEntries = teachers.map(function (t) {
      var safeName = (t.name || t.id).replace(/[\\/:*?"<>|]/g, '_');
      return {
        name: t.id + '_' + safeName + '_기초자료.xlsx',
        content: buildTemplateXlsxBytes(state, t.id)
      };
    });
    return buildStoreZip(zipEntries);
  }

  function buildAllTeachersZipBlob(state) {
    return new Blob([buildAllTeachersZipBytes(state)], { type: 'application/zip' });
  }

  /**
   * 사전 교사 등록 없이 전체 교사에게 바로 배포할 수 있는 공용 빈 엑셀(.xlsx) 양식 생성
   * - 교사ID는 비워두고 업로드 시 과목코드+랜덤 ID 자동 생성
   */
  function buildBlankTeacherFormXlsxBytes() {
    var blankState = {
      teachers: [
        {
          id: '',
          name: '홍길동(예시-지우고작성)',
          subject: '역사',
          homeroomClassId: '1-1',
          gradePlan: {
            1: { classIds: ['1-1'], hoursPerClass: 3 },
            2: { classIds: ['2-1'], hoursPerClass: 3 },
            3: { classIds: [], hoursPerClass: 0 }
          },
          extraCreativeHours: 1,
          extraSportsHours: 0,
          unavailableSlots: ['화']
        }
      ],
      assignments: []
    };
    return buildTemplateXlsxBytes(blankState);
  }

  function buildBlankTeacherFormXlsxBlob() {
    return new Blob([buildBlankTeacherFormXlsxBytes()], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
  }

  async function decompressRaw(bytes, compressionMethod) {
    if (compressionMethod === 0) return bytes;
    if (compressionMethod !== 8) {
      throw new Error('지원하지 않는 ZIP 압축 방식입니다: ' + compressionMethod);
    }
    if (typeof DecompressionStream !== 'undefined') {
      var ds = new DecompressionStream('deflate-raw');
      var writer = ds.writable.getWriter();
      writer.write(bytes);
      writer.close();
      var resp = new Response(ds.readable);
      var ab = await resp.arrayBuffer();
      return new Uint8Array(ab);
    }
    if (typeof require === 'function') {
      var zlib = require('zlib');
      return new Uint8Array(zlib.inflateRawSync(Buffer.from(bytes)));
    }
    throw new Error('DEFLATE 압축 해제 환경을 사용할 수 없습니다.');
  }

  /**
   * ZIP(xlsx) 내부 파일 맵 추출 (Central Directory 기준)
   */
  async function unzipEntries(uint8) {
    var view = new DataView(uint8.buffer, uint8.byteOffset, uint8.byteLength);
    // End of Central Directory 검색
    var eocdOffset = -1;
    for (var i = uint8.length - 22; i >= Math.max(0, uint8.length - 65558); i--) {
      if (view.getUint32(i, true) === 0x06054B50) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset === -1) throw new Error('유효한 .xlsx(ZIP) 파일이 아닙니다.');

    var cdOffset = view.getUint32(eocdOffset + 16, true);
    var totalEntries = view.getUint16(eocdOffset + 10, true);
    var files = {};
    var ptr = cdOffset;

    for (var idx = 0; idx < totalEntries; idx++) {
      if (view.getUint32(ptr, true) !== 0x02014B50) break;
      var compMethod = view.getUint16(ptr + 10, true);
      var compSize = view.getUint32(ptr + 20, true);
      var nameLen = view.getUint16(ptr + 28, true);
      var extraLen = view.getUint16(ptr + 30, true);
      var commentLen = view.getUint16(ptr + 32, true);
      var localOffset = view.getUint32(ptr + 42, true);
      var name = fromUtf8Bytes(uint8.subarray(ptr + 46, ptr + 46 + nameLen));

      var lNameLen = view.getUint16(localOffset + 26, true);
      var lExtraLen = view.getUint16(localOffset + 28, true);
      var dataStart = localOffset + 30 + lNameLen + lExtraLen;
      var rawSlice = uint8.subarray(dataStart, dataStart + compSize);
      files[name] = await decompressRaw(rawSlice, compMethod);

      ptr += 46 + nameLen + extraLen + commentLen;
    }
    return files;
  }

  function parseSharedStrings(xmlText) {
    var strings = [];
    var siRegex = /<si[^>]*>([\s\S]*?)<\/si>/g;
    var m;
    while ((m = siRegex.exec(xmlText)) !== null) {
      var tRegex = /<t[^>]*>([\s\S]*?)<\/t>/g;
      var tm;
      var combined = '';
      while ((tm = tRegex.exec(m[1])) !== null) {
        combined += unescXml(tm[1]);
      }
      strings.push(combined);
    }
    return strings;
  }

  function parseSheetRows(xmlText, sharedStrings) {
    var rows = [];
    var rowRegex = /<row[^>]*>([\s\S]*?)<\/row>/g;
    var rm;
    while ((rm = rowRegex.exec(xmlText)) !== null) {
      var rowArr = [];
      var cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
      var cm;
      while ((cm = cellRegex.exec(rm[1])) !== null) {
        var attrs = cm[1];
        var body = cm[2];
        var refMatch = /r="([A-Z]+)\d+"/.exec(attrs);
        var colIdx = refMatch ? letterToColIndex(refMatch[1]) : rowArr.length;
        var typeMatch = /t="([^"]+)"/.exec(attrs);
        var cellType = typeMatch ? typeMatch[1] : 'n';

        var val = '';
        if (cellType === 'inlineStr') {
          var isMatch = /<t[^>]*>([\s\S]*?)<\/t>/.exec(body);
          val = isMatch ? unescXml(isMatch[1]) : '';
        } else {
          var vMatch = /<v[^>]*>([\s\S]*?)<\/v>/.exec(body);
          var rawV = vMatch ? unescXml(vMatch[1]) : '';
          if (cellType === 's') {
            val = sharedStrings[Number(rawV)] || '';
          } else {
            val = rawV;
          }
        }
        rowArr[colIdx] = val;
      }
      rows.push(rowArr);
    }
    return rows;
  }

  function parseCsvText(csvText) {
    var clean = csvText.replace(/^\uFEFF/, '');
    return clean.split(/\r?\n/).filter(function (l) { return l.trim() !== ''; }).map(function (line) {
      var out = [];
      var cur = '';
      var inQuotes = false;
      for (var i = 0; i < line.length; i++) {
        var ch = line[i];
        if (ch === '"') {
          inQuotes = !inQuotes;
        } else if (ch === ',' && !inQuotes) {
          out.push(cur.trim());
          cur = '';
        } else {
          cur += ch;
        }
      }
      out.push(cur.trim());
      return out;
    });
  }

  async function parseRowsFromBuffer(uint8, fileName) {
    if (fileName && /\.csv$/i.test(fileName)) {
      return parseCsvText(fromUtf8Bytes(uint8));
    }
    var files = await unzipEntries(uint8);
    var sharedStrings = files['xl/sharedStrings.xml']
      ? parseSharedStrings(fromUtf8Bytes(files['xl/sharedStrings.xml']))
      : [];
    var sheetFile = files['xl/worksheets/sheet1.xml'];
    if (!sheetFile) throw new Error('엑셀 시트(sheet1.xml)를 찾을 수 없습니다.');
    return parseSheetRows(fromUtf8Bytes(sheetFile), sharedStrings);
  }

  function rowsToObjects(rawRows) {
    if (!rawRows || rawRows.length < 2) return [];
    var headers = rawRows[0].map(function (h) { return String(h || '').trim(); });
    var objs = [];
    for (var i = 1; i < rawRows.length; i++) {
      var r = rawRows[i];
      if (!r || r.every(function (v) { return v == null || String(v).trim() === ''; })) continue;
      var obj = {};
      for (var c = 0; c < headers.length; c++) {
        if (headers[c]) obj[headers[c]] = r[c] == null ? '' : String(r[c]).trim();
      }
      objs.push(obj);
    }
    return objs;
  }

  /**
   * 파싱된 교사 기초자료 행들을 state.teachers & state.assignments에 병합 또는 전체 교체 반영
   * @param {Object} [options] { replaceAll: true } 이면 기존 교사·수업배정을 모두 삭제하고 업로드 데이터만 반영
   */
  function mergeImportedRowsIntoState(state, rowObjs, options) {
    var opts = options || {};
    var replaceAll = Boolean(opts.replaceAll);
    var teachers = replaceAll ? [] : JSON.parse(JSON.stringify(state.teachers || []));
    var assignments = replaceAll ? [] : JSON.parse(JSON.stringify(state.assignments || []));
    var classes = state.classes || [];
    var updatedTeachers = 0;
    var addedTeachers = 0;
    var updatedAssignments = 0;
    var touchedTeacherIds = [];

    var classesByGrade = {};
    classes.forEach(function (c) {
      var g = Number(c.grade);
      if (!classesByGrade[g]) classesByGrade[g] = [];
      classesByGrade[g].push(c);
    });

    rowObjs.forEach(function (row) {
      var rawTid = (row['교사ID'] || '').trim();
      var tid = /비워|자동/.test(rawTid) ? '' : rawTid;
      var tName = (row['교사명'] || '').trim();
      var tSub = (row['담당과목'] || '').trim();
      if (!tName && !tid) return;
      // 빈 양식의 예시 행은 자동 건너뜀
      if (tName.indexOf('(예시') !== -1) return;

      // 이름이 같으면 담당 과목이 달라도 동일한 교사(1교사 다과목 담당 지원)
      var teacher = teachers.find(function (t) {
        return (tid && t.id === tid) || (tName && t.name === tName);
      });

      var rawHomeroom = (row['담임반'] || '').trim();
      var hrMatch = /(\d+)\s*[-학년\s]+\s*(\d+)/.exec(rawHomeroom);
      var homeroomClassId = hrMatch ? (hrMatch[1] + '-' + hrMatch[2]) : rawHomeroom;

      var unavail = (row['출강불가(요일/교시)'] || '')
        .split(',')
        .map(function (s) { return s.trim(); })
        .filter(Boolean);
      var extraCreative = Number(row['창체_추가시수']) || 0;
      var extraSports = Number(row['스포츠_추가시수']) || 0;
      var rowSubject = tSub || (teacher ? teacher.subject : '미정');
      var subjectCode = Shared && Shared.resolveSubjectCode ? Shared.resolveSubjectCode(rowSubject) : 'ETC';

      if (teacher) {
        if (tName) teacher.name = tName;
        var subjArr = Array.isArray(teacher.subjects)
          ? teacher.subjects.slice()
          : String(teacher.subject || '').split(/[/,]/).map(function (s) { return s.trim(); }).filter(Boolean);
        if (tSub && subjArr.indexOf(tSub) === -1) {
          subjArr.push(tSub);
        }
        teacher.subjects = subjArr;
        teacher.subject = subjArr.join('/') || rowSubject;
        if (homeroomClassId) teacher.homeroomClassId = homeroomClassId;
        var TC_ref1 = (typeof window !== 'undefined' && window.TC) || (typeof require === 'function' ? require('./tc.js') : null);
        if (row['기준일시'] && TC_ref1) {
          var inc1 = TC_ref1.snapshotToIncoming(teacher, {
            unavail: unavail,
            pins: [],
            at: String(row['기준일시']).trim(),
            by: '엑셀업로드'
          });
          var m1 = TC_ref1.mergeConstraints([teacher], [inc1], { mode: 'latest' });
          if (m1.teachers && m1.teachers[0]) {
            teacher.unavailableSlots = m1.teachers[0].unavailableSlots;
            teacher.pinnedSlots = m1.teachers[0].pinnedSlots;
            teacher.constraintMeta = m1.teachers[0].constraintMeta;
          }
        } else if (unavail.length > 0) {
          var mergedUnavail = (teacher.unavailableSlots || []).slice();
          unavail.forEach(function (u) { if (mergedUnavail.indexOf(u) === -1) mergedUnavail.push(u); });
          teacher.unavailableSlots = mergedUnavail;
        }
        if (row['창체_추가시수'] !== undefined && row['창체_추가시수'] !== '') teacher.extraCreativeHours = extraCreative;
        if (row['스포츠_추가시수'] !== undefined && row['스포츠_추가시수'] !== '') teacher.extraSportsHours = extraSports;
        updatedTeachers++;
      } else {
        if (!tid) {
          tid = (Shared && Shared.generateRandomTeacherId)
            ? Shared.generateRandomTeacherId(rowSubject, teachers)
            : ('T_' + Math.random().toString(36).slice(2, 6).toUpperCase());
        }
        teacher = {
          id: tid,
          name: tName,
          subject: rowSubject,
          subjects: [rowSubject],
          subjectCode: subjectCode,
          homeroomClassId: homeroomClassId,
          maxHours: 16,
          extraCreativeHours: extraCreative,
          extraSportsHours: extraSports,
          unavailableSlots: unavail,
          isActive: true
        };
        teachers.push(teacher);
        addedTeachers++;
      }
      if (touchedTeacherIds.indexOf(teacher.id) === -1) {
        touchedTeacherIds.push(teacher.id);
      }

      var preferDouble = /^y|true|1|예$/i.test(row['2연강여부(Y/N)'] || '');
      var excludedSlots = (row['과목배제시간'] || '')
        .split(',')
        .map(function (s) { return s.trim(); })
        .filter(Boolean);
      var excludeReason = row['배제사유'] || '';
      var gradePlan = Object.assign({}, teacher.gradePlan || {});
      var subjectTotalHours = 0;
      var hasGradeInput = false;

      [1, 2, 3].forEach(function (grade) {
        var clsKey = grade + '학년_담당반';
        var cntKey = grade + '학년_담당반수';
        var hrsKey = grade + '학년_반당시수';
        var legacyKey = grade + '학년_주당시수';
        var gradeClasses = classesByGrade[grade] || [];

        var selectedIds = null;
        var hoursPerClass = 0;

        if (row[clsKey] !== undefined || row[hrsKey] !== undefined) {
          hasGradeInput = true;
          hoursPerClass = Math.max(0, Number(row[hrsKey]) || 0);
          var rawCls = String(row[clsKey] || '').trim();
          if (rawCls) {
            selectedIds = [];
            var validMap = {};
            gradeClasses.forEach(function (c) { validMap[c.id] = true; });
            if (/^(전체|all|\*)$/i.test(rawCls)) {
              selectedIds = gradeClasses.map(function (c) { return c.id; });
            } else {
              rawCls.split(',').map(function (s) { return s.trim(); }).filter(Boolean).forEach(function (part) {
                if (validMap[part]) {
                  if (selectedIds.indexOf(part) === -1) selectedIds.push(part);
                  return;
                }
                var rMatch = /^(\d+)\s*[-~]\s*(\d+)$/.exec(part);
                if (rMatch) {
                  var sNum = Number(rMatch[1]);
                  var eNum = Number(rMatch[2]);
                  for (var n = Math.min(sNum, eNum); n <= Math.max(sNum, eNum); n++) {
                    var cid = grade + '-' + n;
                    if (validMap[cid] && selectedIds.indexOf(cid) === -1) selectedIds.push(cid);
                  }
                  return;
                }
                var cand = grade + '-' + part;
                if (validMap[cand] && selectedIds.indexOf(cand) === -1) selectedIds.push(cand);
              });
            }
          } else if (row[cntKey] !== undefined) {
            var cnt = Math.min(gradeClasses.length, Math.max(0, Number(row[cntKey]) || 0));
            selectedIds = gradeClasses.slice(0, cnt).map(function (c) { return c.id; });
          } else {
            selectedIds = [];
          }
        } else if (row[legacyKey] !== undefined && row[legacyKey] !== '') {
          hasGradeInput = true;
          hoursPerClass = Math.max(0, Number(row[legacyKey]) || 0);
          selectedIds = hoursPerClass > 0 ? gradeClasses.map(function (c) { return c.id; }) : [];
        } else {
          return;
        }

        gradePlan[grade] = {
          classIds: selectedIds,
          classCount: selectedIds.length,
          hoursPerClass: hoursPerClass
        };
        subjectTotalHours += selectedIds.length * hoursPerClass;

        gradeClasses.forEach(function (cls) {
          var idx = -1;
          for (var i = 0; i < assignments.length; i++) {
            if (
              assignments[i].teacherId === teacher.id &&
              assignments[i].classId === cls.id &&
              assignments[i].subject === rowSubject
            ) {
              idx = i;
              break;
            }
          }
          if (selectedIds.indexOf(cls.id) !== -1 && hoursPerClass > 0) {
            if (idx !== -1) {
              assignments[idx].weeklyHours = hoursPerClass;
              assignments[idx].preferDouble = preferDouble;
              assignments[idx].excludedSlots = excludedSlots;
              assignments[idx].excludeReason = excludeReason;
            } else {
              assignments.push({
                id: 'A_' + teacher.id + '_' + cls.id + '_' + (assignments.length + 1),
                grade: grade,
                classId: cls.id,
                subject: rowSubject,
                teacherId: teacher.id,
                weeklyHours: hoursPerClass,
                preferDouble: preferDouble,
                excludedSlots: excludedSlots,
                excludeReason: excludeReason
              });
            }
            updatedAssignments++;
          } else if (idx !== -1) {
            assignments.splice(idx, 1);
            updatedAssignments++;
          }
        });
      });

      if (hasGradeInput) {
        teacher.gradePlan = gradePlan;
        // 다과목 담당 교사의 경우 해당 교사의 전체 수업배정 시수를 합산해 기준시수 산출
        var totalTeacherAssignHours = assignments
          .filter(function (a) { return a.teacherId === teacher.id; })
          .reduce(function (acc, a) { return acc + (Number(a.weeklyHours) || 0); }, 0);
        teacher.maxHours = totalTeacherAssignHours;
      } else if (row['기준시수']) {
        teacher.maxHours = Number(row['기준시수']) || teacher.maxHours;
      }
    });

    return {
      teachers: teachers,
      assignments: assignments,
      touchedTeacherIds: touchedTeacherIds,
      summary: {
        updatedTeachers: updatedTeachers,
        addedTeachers: addedTeachers,
        updatedAssignments: updatedAssignments
      }
    };
  }

  /**
   * 정기고사 시험 시간표 작성용 엑셀(.xlsx) 양식 생성
   */
  function buildExamTemplateXlsxBytes(state) {
    var exams = (state && state.exams) || [];
    var headers = ['시험명', '시험일자', '교시', '학년', '과목'];
    var dataRows = [headers];
    if (exams.length > 0) {
      exams.forEach(function (ex) {
        dataRows.push([ex.title || '정기고사', ex.date || '', Number(ex.period) || 1, Number(ex.grade) || 1, ex.subject || '']);
      });
    } else {
      var today = new Date().toISOString().slice(0, 10);
      dataRows.push(['2학기 기말고사', today, 1, 1, '국어']);
      dataRows.push(['2학기 기말고사', today, 2, 1, '자습']);
    }

    var guideRows = [
      ['항목', '작성 안내'],
      ['시험일자', 'YYYY-MM-DD 형식 (예: 2026-12-18)'],
      ['교시 / 학년', '숫자로 입력 (예: 1, 2, 3)'],
      ['과목', "시험 과목명 입력. 시험이 없는 자습 시간은 '자습'으로 입력하면 학기 시수 부족 교사가 우선 배정됩니다."]
    ];

    var contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '</Types>';

    var rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>';

    var workbookXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets>' +
      '<sheet name="시험시간표_입력" sheetId="1" r:id="rId1"/>' +
      '<sheet name="작성안내" sheetId="2" r:id="rId2"/>' +
      '</sheets>' +
      '</workbook>';

    var wbRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
      '</Relationships>';

    return buildStoreZip([
      { name: '[Content_Types].xml', content: contentTypes },
      { name: '_rels/.rels', content: rels },
      { name: 'xl/workbook.xml', content: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', content: wbRels },
      { name: 'xl/worksheets/sheet1.xml', content: buildWorksheetXml(dataRows) },
      { name: 'xl/worksheets/sheet2.xml', content: buildWorksheetXml(guideRows) }
    ]);
  }

  function buildExamTemplateXlsxBlob(state) {
    return new Blob([buildExamTemplateXlsxBytes(state)], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
  }

  function parseExamRowsToExams(rowObjs) {
    var list = [];
    (rowObjs || []).forEach(function (r, idx) {
      var date = (r['시험일자'] || '').trim();
      var subject = (r['과목'] || '').trim();
      if (!date || !subject) return;
      list.push({
        id: 'E_' + (idx + 1) + '_' + Date.now().toString(36),
        title: (r['시험명'] || '정기고사').trim(),
        date: date,
        period: Number(r['교시']) || 1,
        grade: Number(r['학년']) || 1,
        subject: subject,
        isPublic: true
      });
    });
    return list;
  }

  function buildGenericGridXlsxBlob(sheetName, headers, rows) {
    var safeSheet = String(sheetName || 'Sheet1').replace(/[\\/?*[\]:]/g, '_').slice(0, 31);
    var dataRows = [headers].concat(rows || []);
    var contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '</Types>';
    var rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>';
    var workbookXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets><sheet name="' + escXml(safeSheet) + '" sheetId="1" r:id="rId1"/></sheets>' +
      '</workbook>';
    var wbRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '</Relationships>';

    var bytes = buildStoreZip([
      { name: '[Content_Types].xml', content: contentTypes },
      { name: '_rels/.rels', content: rels },
      { name: 'xl/workbook.xml', content: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', content: wbRels },
      { name: 'xl/worksheets/sheet1.xml', content: buildWorksheetXml(dataRows) }
    ]);
    return new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  /**
   * 한 줄의 CSV/TSV 파싱 (따옴표 지원)
   */
  function splitDelimitedLine(line, delimiter) {
    var out = [];
    var cur = '';
    var inQuote = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line[i];
      if (ch === '"') {
        if (inQuote && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuote = !inQuote;
        }
      } else if (ch === delimiter && !inQuote) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  }

  /**
   * 탭(한글/엑셀 복붙) 또는 쉼표(CSV) 텍스트를 2차원 배열로 파싱
   */
  function parseCurriculumTextToRows(rawText) {
    var clean = String(rawText || '').replace(/^\uFEFF/, '');
    var lines = clean.split(/\r?\n/).filter(function (l) { return l.trim() !== ''; });
    if (!lines.length) return [];
    var firstLine = lines[0];
    var tabCount = (firstLine.match(/\t/g) || []).length;
    var commaCount = (firstLine.match(/,/g) || []).length;
    var delimiter = tabCount >= commaCount && tabCount > 0 ? '\t' : ',';
    return lines.map(function (l) { return splitDelimitedLine(l, delimiter); });
  }

  /**
   * 파싱된 편제 객체 행들을 정규화
   */
  function parseCurriculumRowObjs(rowObjs) {
    var items = [];
    (rowObjs || []).forEach(function (row, idx) {
      var grade = Number(String(row['학년'] || '').replace(/[^0-9]/g, ''));
      var semester = Number(String(row['학기'] || '').replace(/[^0-9]/g, ''));
      var subject = String(row['과목'] || row['과목명'] || '').trim();
      if (!grade || !semester || !subject) return;
      var category = String(row['구분'] || '교과').trim() || '교과';
      var semHours = Number(String(row['학기시수'] || row['시수'] || '').replace(/[^0-9.]/g, '')) || 0;
      var weeklyHours = Math.round((semHours / 17) * 100) / 100;
      var department = String(row['담당교과'] || '').trim();
      var note = String(row['비고'] || '').trim();
      items.push({
        id: 'CUR_' + grade + '_' + semester + '_' + (items.length + 1),
        grade: grade,
        semester: semester,
        category: category,
        subject: subject,
        semesterHours: semHours,
        weeklyHours: weeklyHours,
        department: department,
        note: note
      });
    });
    return items;
  }

  /**
   * 2차원 표 행(rows)에서 표준 편제표(형식 A) 또는 학년·학기 교차표(형식 B) 자동 파싱
   */
  function parseMatrixHoursValue(cellStr, isSemesterHoursTable) {
    var s = String(cellStr || '').trim();
    if (!s || s === '-' || s === '·' || /^-\s*\d/.test(s)) return 0;
    var nums = s.match(/\d+(?:\.\d+)?/g);
    if (!nums || !nums.length) return 0;
    var parsedNums = nums.map(Number).filter(function (n) { return isFinite(n) && n > 0; });
    if (!parsedNums.length) return 0;
    // "51(3)" 또는 "3(51)" 형태면 10 초과 값(학기시수) 우선
    var over10 = parsedNums.find(function (n) { return n > 10; });
    if (over10 != null) return Math.round(over10);
    // 표 전체가 학기시수 기준(17, 34, 51 등 포함)이면 10 이하 값(자율 10, 진로 5, 1)도 그대로 학기시수로 유지
    return isSemesterHoursTable ? Math.round(parsedNums[0]) : Math.round(parsedNums[0] * 17);
  }

  function normalizeCurriculumLabel(str) {
    return String(str || '')
      .normalize('NFKC')
      .replace(/[\u00B7\uFF65\u2219\u2022\u2027\u30FB]/g, '·')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function compactCurriculumLabel(str) {
    return normalizeCurriculumLabel(str).replace(/\s+/g, '');
  }

  function parseMatrixRowsToCurriculum(rows) {
    if (!rows || rows.length < 2) return { items: [], verification: null };

    // 1단계: 제목 줄(상위 4행)에서 학년(1학년/2학년/3학년) 열 범위 확정
    var gradeByCol = {};
    var maxCols = rows.slice(0, 4).reduce(function (m, r) { return Math.max(m, r.length); }, 0);
    var headerRowLimit = Math.min(4, rows.length);
    var dataStartRow = 1;

    for (var hr = 0; hr < headerRowLimit; hr++) {
      var lastG = 0;
      var foundGradeInRow = false;
      for (var hc = 0; hc < maxCols; hc++) {
        var hCell = normalizeCurriculumLabel(rows[hr] && rows[hr][hc]);
        var hComp = compactCurriculumLabel(hCell);
        var gm = /([123])\s*학\s*년/.exec(hCell);
        if (gm) {
          lastG = Number(gm[1]);
          gradeByCol[hc] = lastG;
          foundGradeInRow = true;
        } else if (lastG && !/^(계|합계|총계|비고)/.test(hComp)) {
          if (!gradeByCol[hc]) gradeByCol[hc] = lastG;
        } else if (/^(계|합계|총계|비고)/.test(hComp)) {
          lastG = 0;
        }
      }
      if (foundGradeInRow) dataStartRow = Math.max(dataStartRow, hr + 1);
    }

    // 2단계: 각 열의 학기(1학기/자유학기/증감/2학기) 매핑 + 칸번호별 매핑 표 생성
    var rawCols = [];
    for (var sc = 0; sc < maxCols; sc++) {
      var topCell = normalizeCurriculumLabel(rows[0] && rows[0][sc]);
      var subCell = normalizeCurriculumLabel(rows[1] && rows[1][sc]);
      var combinedCell = normalizeCurriculumLabel([topCell, subCell].filter(Boolean).join(' '));
      var compSub = compactCurriculumLabel(subCell || topCell);

      // 데이터 시작 행 판별: 2번째 줄에 학기/자유학기/증감 등이 있으면 dataStartRow >= 2
      if (/학\s*기|자유\s*학기|증\s*감/.test(subCell)) {
        dataStartRow = Math.max(dataStartRow, 2);
      }

      var mapped = null;
      var skipReason = '';
      if (/^증감$/.test(compSub)) {
        skipReason = '증감(제외)';
      } else if (/^비고$/.test(compSub) || /^비고$/.test(compactCurriculumLabel(topCell))) {
        skipReason = '비고(제외)';
      } else if (/기준시수/.test(compactCurriculumLabel(topCell)) || /기준시수/.test(compSub)) {
        skipReason = '기준시수(제외)';
      } else {
        var gsm = /([123])\s*(?:학\s*년|[-./])\s*([12])\s*(?:학\s*기)?/.exec(subCell) ||
                  /([123])\s*(?:학\s*년|[-./])\s*([12])\s*(?:학\s*기)?/.exec(topCell);
        var freeMatch = /자유\s*학기/.exec(subCell || topCell);
        var semMatch = /([12])\s*학\s*기/.exec(subCell) ||
                       (/^[12]$/.test(compSub) && gradeByCol[sc] ? [compSub, compSub] : null);
        if (freeMatch && gradeByCol[sc]) {
          mapped = { grade: gradeByCol[sc], semester: 1, isFreeSem: true };
        } else if (gsm) {
          mapped = { grade: Number(gsm[1]), semester: Number(gsm[2]), isFreeSem: false };
        } else if (semMatch && gradeByCol[sc]) {
          mapped = { grade: gradeByCol[sc], semester: Number(semMatch[1]), isFreeSem: false };
        }
      }
      rawCols.push({
        colIndex: sc,
        topHeader: topCell,
        subHeader: subCell,
        combinedHeader: combinedCell,
        mapped: mapped,
        skipReason: skipReason
      });
    }

    // 같은 학년에 '자유학기' 열이 있으면 감축 전 '1학기' 열은 제외하고 자유학기 열을 1학년 1학기로 사용
    var hasFreeSemByGrade = {};
    rawCols.forEach(function (rc) {
      if (rc.mapped && rc.mapped.isFreeSem) {
        hasFreeSemByGrade[rc.mapped.grade] = true;
      }
    });

    var colMap = {};
    var columnMapping = [];
    rawCols.forEach(function (rc) {
      if (rc.mapped) {
        if (!rc.mapped.isFreeSem && rc.mapped.semester === 1 && hasFreeSemByGrade[rc.mapped.grade]) {
          columnMapping.push({
            colIndex: rc.colIndex,
            header: rc.subHeader || rc.topHeader || ('칸 ' + rc.colIndex),
            mappedLabel: rc.mapped.grade + '학년 1학기 감축 전(제외)'
          });
          return;
        }
        colMap[rc.colIndex] = { grade: rc.mapped.grade, semester: rc.mapped.semester, isFreeSem: rc.mapped.isFreeSem };
        columnMapping.push({
          colIndex: rc.colIndex,
          header: rc.subHeader || rc.topHeader || ('칸 ' + rc.colIndex),
          mappedLabel: rc.mapped.grade + '학년 ' + rc.mapped.semester + '학기' + (rc.mapped.isFreeSem ? '(자유학기)' : '')
        });
      } else if (rc.skipReason || rc.topHeader || rc.subHeader) {
        columnMapping.push({
          colIndex: rc.colIndex,
          header: rc.subHeader || rc.topHeader || ('칸 ' + rc.colIndex),
          mappedLabel: rc.skipReason || '메타/과목 열'
        });
      }
    });

    var mappedCols = Object.keys(colMap).map(Number).sort(function (a, b) { return a - b; });
    if (mappedCols.length < 2) return { items: [], verification: null };

    var firstDataCol = Math.min.apply(null, mappedCols);
    // 표의 데이터 셀 중 10을 초과하는 시수(17, 34, 51, 68 등)가 하나라도 있으면 학기시수 표로 판정
    var isSemesterHoursTable = false;
    for (var checkR = dataStartRow; checkR < rows.length && !isSemesterHoursTable; checkR++) {
      mappedCols.forEach(function (colIdx) {
        var m = String((rows[checkR] && rows[checkR][colIdx]) || '').match(/\d+(?:\.\d+)?/g);
        if (m && m.some(function (x) { return Number(x) > 10; })) {
          isSemesterHoursTable = true;
        }
      });
    }

    function extractLabel(dRow) {
      var cands = dRow.slice(0, firstDataCol).filter(function (cell) {
        var s = normalizeCurriculumLabel(cell);
        if (!s) return false;
        if (/^[\d,.\s()~/%+-]+$/.test(s)) return false;
        return /[가-힣a-zA-Z]/.test(s);
      });
      return cands.length ? normalizeCurriculumLabel(cands[cands.length - 1]) : '';
    }

    function rowHasDataNumbers(dRow) {
      return mappedCols.some(function (colIdx) {
        var s = String((dRow && dRow[colIdx]) || '').trim();
        return /\d/.test(s);
      });
    }

    function isSummaryOrMetaLabel(label) {
      var cmp = compactCurriculumLabel(label);
      return /합계|총계|이수과목|기준시수|총이수|\(A\)|\(B\)|\(C\)/.test(cmp) ||
        /^(소계|계|이수|구분|교과|과목|교과\(군\)|교과계|창체계|창의적체험활동계)$/.test(cmp);
    }

    // 3) 이름 없는 숫자 줄 <-> 숫자 없는 이름 줄 병합 전처리 (한글 병합 셀 보정)
    var mergedRows = [];
    for (var i = dataStartRow; i < rows.length; i++) {
      var cur = rows[i] || [];
      var next = rows[i + 1];
      var curLabel = extractLabel(cur);
      var curHasNum = rowHasDataNumbers(cur);
      if (next) {
        var nextLabel = extractLabel(next);
        var nextHasNum = rowHasDataNumbers(next);
        // 케이스 A: 이름 없는 숫자 줄 + 바로 다음 숫자 없는 이름 줄 (예: 진로활동)
        if (!curLabel && curHasNum && nextLabel && !nextHasNum && !isSummaryOrMetaLabel(nextLabel)) {
          var combinedA = cur.slice();
          for (var ci = 0; ci < firstDataCol; ci++) {
            if (!normalizeCurriculumLabel(combinedA[ci]) && normalizeCurriculumLabel(next[ci])) {
              combinedA[ci] = next[ci];
            }
          }
          mergedRows.push(combinedA);
          i++;
          continue;
        }
        // 케이스 B: 숫자 없는 이름 줄 + 바로 다음 이름 없는 숫자 줄
        if (curLabel && !curHasNum && !isSummaryOrMetaLabel(curLabel) && !nextLabel && nextHasNum) {
          var combinedB = next.slice();
          for (var ci2 = 0; ci2 < firstDataCol; ci2++) {
            if (!normalizeCurriculumLabel(combinedB[ci2]) && normalizeCurriculumLabel(cur[ci2])) {
              combinedB[ci2] = cur[ci2];
            }
          }
          mergedRows.push(combinedB);
          i++;
          continue;
        }
      }
      mergedRows.push(cur);
    }

    var parsedItems = [];
    var verification = {
      subjectCountBySem: {},
      reportedA: {},
      reportedB: {},
      reportedC: {},
      reportedTotal: {},
      columnMapping: columnMapping
    };

    var currentZone = '교과'; // '교과' | '창체' | '자유학기'

    mergedRows.forEach(function (dRow) {
      // 구역(Zone) 감지: 행 앞부분(0..firstDataCol-1)에서 '창의적체험활동' 또는 '자유학기활동' 확인
      var prefixCompact = dRow.slice(0, firstDataCol).map(compactCurriculumLabel).join('|');
      if (/창의적체험활동|창·?체활동|^창체(\||$)/.test(prefixCompact) && !/합계|\(B\)/.test(prefixCompact)) {
        currentZone = '창체';
      } else if (/자유학기활동|^자유학기(\||$)/.test(prefixCompact) && !/합계|\(C\)/.test(prefixCompact)) {
        currentZone = '자유학기';
      } else if (/^교과(\||$)|^학교자율/.test(prefixCompact) && !/합계|\(A\)/.test(prefixCompact)) {
        currentZone = '교과';
      }

      var subj = extractLabel(dRow);
      if (!subj) return;
      var cmp = compactCurriculumLabel(subj);

      // 2) 검산용 / 제외 행 분리
      if (isSummaryOrMetaLabel(subj)) {
        mappedCols.forEach(function (colIdx) {
          var info = colMap[colIdx];
          var bKey = info.grade + '-' + info.semester;
          var rawCell = String((dRow && dRow[colIdx]) || '').trim();
          if (/이수과목/.test(cmp)) {
            var cntMatch = /\d+/.exec(rawCell);
            if (cntMatch) verification.subjectCountBySem[bKey] = Number(cntMatch[0]);
            return;
          }
          var vNum = parseMatrixHoursValue(rawCell, isSemesterHoursTable);
          if (vNum <= 0) return;
          if (/\(A\)/.test(cmp) || /교과합계|교과계/.test(cmp)) {
            verification.reportedA[bKey] = vNum;
          } else if (/\(B\)/.test(cmp) || /창·?체.*합계|창의적체험활동.*합계|창체계/.test(cmp)) {
            verification.reportedB[bKey] = vNum;
          } else if (/\(C\)/.test(cmp) || /자유학기.*합계|자유학기계/.test(cmp)) {
            verification.reportedC[bKey] = vNum;
          } else if (/총계|총이수|전체합계/.test(cmp)) {
            verification.reportedTotal[bKey] = vNum;
          }
        });
        // 합계 행 이후 구역 초기화
        if (/\(A\)/.test(cmp) || /교과합계/.test(cmp)) currentZone = '창체';
        if (/\(B\)/.test(cmp) || /창·?체.*합계/.test(cmp)) currentZone = '자유학기';
        return;
      }

      // 4) 구역 + 행 이름 기반 분류 (창체 구역 내 스포츠클럽/창체 활용은 모두 창체 B로 분류!)
      var isAutonomous = /^자율/.test(cmp);
      var isClub = /^동아리/.test(cmp);
      var isSports = (/스포츠|창체활용/.test(cmp)) && (currentZone === '창체' || /^(학교)?스포츠|^창체활용/.test(cmp));
      var isCareerCreative = /^진로활동$/.test(cmp);
      var isCreativeTotal = /^(창체|창의적체험활동)$/.test(cmp);

      var cat;
      if (currentZone === '창체' || isAutonomous || isClub || isSports || isCareerCreative || isCreativeTotal) {
        cat = '창체';
      } else if (currentZone === '자유학기' || /자유학기|주제선택|진로탐색/.test(cmp)) {
        cat = '자유학기';
      } else if (/인공지능|학교자율/.test(cmp)) {
        cat = '학교자율';
      } else {
        cat = '교과';
      }

      var canonicalSubj = isAutonomous
        ? '자율·자치'
        : (isClub
          ? '동아리'
          : (isSports
            ? '스포츠클럽'
            : (isCareerCreative ? '진로' : (isCreativeTotal ? '창체' : subj))));

      // 주제선택 활동 85 -> 증감/비고 칸의 "국어17 사회17 수학17 과학17 영어17" 파싱해 5행 분리
      var topicParts = [];
      if (cat === '자유학기' && /주제선택/.test(cmp) && !/[()]/.test(cmp)) {
        var rowTextForTopics = dRow.map(normalizeCurriculumLabel).join(' ');
        var topicRe = /(국어|사회|역사|도덕|수학|과학|기술·?가정|정보|체육|음악|미술|영어|보건|진로)\s*(\d+)/g;
        var tm;
        while ((tm = topicRe.exec(rowTextForTopics)) !== null) {
          var tDept = tm[1].replace(/기술가정/, '기술·가정');
          var tHrs = Number(tm[2]) || 17;
          if (!topicParts.some(function (tp) { return tp.dept === tDept; })) {
            topicParts.push({ dept: tDept, hours: tHrs });
          }
        }
      }

      var deptName = cat === '창체'
        ? (isSports ? '체육' : '담임')
        : (cat === '자유학기' && /진로탐색/.test(cmp) ? '진로' : canonicalSubj);

      mappedCols.forEach(function (colIdx) {
        var semH = parseMatrixHoursValue(dRow[colIdx], isSemesterHoursTable);
        if (semH > 0) {
          var info = colMap[colIdx];
          if (topicParts.length === 0 && semH === 85) {
            topicParts = ['국어', '사회', '수학', '과학', '영어'].map(function (d) { return { dept: d, hours: 17 }; });
          }
          if (topicParts.length >= 2) {
            topicParts.forEach(function (tp) {
              parsedItems.push({
                id: 'CUR_' + info.grade + '_' + info.semester + '_' + (parsedItems.length + 1),
                grade: info.grade,
                semester: info.semester,
                category: '자유학기',
                subject: '주제선택(' + tp.dept + ')',
                semesterHours: tp.hours,
                weeklyHours: Math.round((tp.hours / 17) * 100) / 100,
                department: tp.dept,
                note: '주제선택 분리'
              });
            });
            return;
          }
          parsedItems.push({
            id: 'CUR_' + info.grade + '_' + info.semester + '_' + (parsedItems.length + 1),
            grade: info.grade,
            semester: info.semester,
            category: cat,
            subject: canonicalSubj,
            semesterHours: semH,
            weeklyHours: Math.round((semH / 17) * 100) / 100,
            department: deptName,
            note: ''
          });
        }
      });
    });

    // 원문 학기별 이수과목 수를 각 항목에 메타 보존 (저장 후 재렌더링 시에도 유지)
    parsedItems.forEach(function (it) {
      var k = it.grade + '-' + it.semester;
      if (verification.subjectCountBySem[k] != null) {
        it.reportedSemCount = verification.subjectCountBySem[k];
      }
    });

    return { items: parsedItems, verification: verification };
  }

  function parseRowsToCurriculumWithMeta(rows) {
    if (!rows || !rows.length) return { items: [], verification: null };
    var headerIdx = -1;
    for (var i = 0; i < Math.min(5, rows.length); i++) {
      var line = normalizeCurriculumLabel(rows[i].join('|'));
      if (line.indexOf('학년') !== -1 && line.indexOf('학기') !== -1 && (line.indexOf('과목') !== -1 || line.indexOf('교과') !== -1)) {
        headerIdx = i;
        break;
      }
    }
    if (headerIdx !== -1) {
      var objs = rowsToObjects(rows.slice(headerIdx));
      var itemsA = parseCurriculumRowObjs(objs);
      if (itemsA.length > 0) return { items: itemsA, verification: null };
    }
    return parseMatrixRowsToCurriculum(rows);
  }

  function parseRowsToCurriculumItems(rows) {
    var res = parseRowsToCurriculumWithMeta(rows);
    var items = res.items || [];
    if (res.verification) items._verification = res.verification;
    return items;
  }

  /**
   * 텍스트(CSV 또는 탭 구분 복붙)에서 직접 편제 목록 추출
   * - 표1 + 표2 등 여러 표가 함께 붙여넣어져도 표 블록별 파싱 후 가장 완전한 표(표1 우선)를 선택
   */
  function parseCurriculumText(rawText) {
    var clean = String(rawText || '').replace(/^\uFEFF/, '');
    var rawBlocks = clean.split(/\r?\n\s*\r?\n+/).filter(function (b) { return b.trim() !== ''; });
    if (rawBlocks.length <= 1) {
      var rows = parseCurriculumTextToRows(clean);
      return parseRowsToCurriculumItems(rows);
    }
    var bestItems = [];
    rawBlocks.forEach(function (blk) {
      var rowsB = parseCurriculumTextToRows(blk);
      var parsed = parseRowsToCurriculumItems(rowsB);
      if (parsed.length > bestItems.length) {
        bestItems = parsed;
      }
    });
    return bestItems;
  }

  /**
   * 편제 데이터 검증 (F1 완료 기준 + 검산 오류 + 창체 합계 기준 17 비배수 경고)
   */
  function validateCurriculum(items, verificationArg) {
    var list = Array.isArray(items) ? items : [];
    var verification = verificationArg || (items && items._verification) || null;
    var buckets = {};
    list.forEach(function (it) {
      var key = it.grade + '-' + it.semester;
      if (!buckets[key]) {
        buckets[key] = {
          grade: Number(it.grade),
          semester: Number(it.semester),
          items: []
        };
      }
      buckets[key].items.push(it);
    });

    var semesters = [];
    var warnings = [];
    var auditErrors = [];
    var all561Ok = true;
    var CREATIVE_SUB_NAMES = ['자율·자치', '동아리', '스포츠클럽', '진로'];

    Object.keys(buckets).sort().forEach(function (key) {
      var b = buckets[key];
      var sumSem = 0;
      var sumA = 0; // 교과
      var sumB = 0; // 창체
      var sumC = 0; // 자유학기
      var creativeSubSum = 0;
      var hasCreativeSub = false;
      var nonDivisible = [];

      b.items.forEach(function (it) {
        var semH = Number(it.semesterHours) || 0;
        sumSem += semH;
        if (it.category === '창체') {
          sumB += semH;
        } else if (it.category === '자유학기') {
          sumC += semH;
        } else {
          sumA += semH;
        }

        // 창체 세부 영역은 개별 행으로 17 비배수 경고하지 않음 (합계로만 검사)
        var isCreativeSubItem = it.category === '창체' && CREATIVE_SUB_NAMES.indexOf(it.subject) !== -1;
        if (isCreativeSubItem) {
          hasCreativeSub = true;
          creativeSubSum += semH;
          return;
        }

        if (semH % 17 !== 0) {
          var w = {
            grade: b.grade,
            semester: b.semester,
            category: it.category,
            subject: it.subject,
            semesterHours: semH,
            weeklyHours: Math.round((semH / 17) * 100) / 100,
            warningReason: '기간별 시간표 필요 (17로 나누어떨어지지 않음)'
          };
          nonDivisible.push(w);
          warnings.push(w);
        }
      });

      // 창체 세부 영역이 있는 경우 창체 합계 기준으로 17 비배수 경고 판정
      if (hasCreativeSub && creativeSubSum % 17 !== 0) {
        var cw = {
          grade: b.grade,
          semester: b.semester,
          category: '창체',
          subject: '창체 합계',
          semesterHours: creativeSubSum,
          weeklyHours: Math.round((creativeSubSum / 17) * 100) / 100,
          warningReason: '기간별 시간표 필요 (17로 나누어떨어지지 않음)'
        };
        nonDivisible.push(cw);
        warnings.push(cw);
      }

      // 검산용 합계와 비교 -> 불일치 시 "읽기 오류: ○○ 묶음"
      var semHasAuditError = false;
      if (verification) {
        if (verification.reportedA[key] != null && verification.reportedA[key] !== sumA) {
          semHasAuditError = true;
          auditErrors.push('읽기 오류: ' + b.grade + '학년 ' + b.semester + '학기 교과 합계(A) 묶음 (파싱 ' + sumA + ' ≠ 표 ' + verification.reportedA[key] + ')');
        }
        if (verification.reportedB[key] != null && verification.reportedB[key] !== sumB) {
          semHasAuditError = true;
          auditErrors.push('읽기 오류: ' + b.grade + '학년 ' + b.semester + '학기 창체 합계(B) 묶음 (파싱 ' + sumB + ' ≠ 표 ' + verification.reportedB[key] + ')');
        }
        if (verification.reportedC[key] != null && verification.reportedC[key] !== sumC) {
          semHasAuditError = true;
          auditErrors.push('읽기 오류: ' + b.grade + '학년 ' + b.semester + '학기 자유학기 합계(C) 묶음 (파싱 ' + sumC + ' ≠ 표 ' + verification.reportedC[key] + ')');
        }
        if (verification.reportedTotal[key] != null && verification.reportedTotal[key] !== sumSem) {
          semHasAuditError = true;
          auditErrors.push('읽기 오류: ' + b.grade + '학년 ' + b.semester + '학기 총계 묶음 (파싱 ' + sumSem + ' ≠ 표 ' + verification.reportedTotal[key] + ')');
        }
      }

      var sumWeekly = Math.round((sumSem / 17) * 100) / 100;
      var ok561 = sumSem === 561;
      if (!ok561) all561Ok = false;
      var itemReportedCount = b.items.reduce(function (acc, it) {
        return acc != null ? acc : (it.reportedSemCount != null ? Number(it.reportedSemCount) : null);
      }, null);
      var reportedCount = (verification && verification.subjectCountBySem && verification.subjectCountBySem[key] != null)
        ? verification.subjectCountBySem[key]
        : (itemReportedCount != null ? itemReportedCount : b.items.length);

      semesters.push({
        key: key,
        grade: b.grade,
        semester: b.semester,
        subjectCount: reportedCount,
        parsedRowCount: b.items.length,
        sumA: sumA,
        sumB: sumB,
        sumC: sumC,
        hasAuditError: semHasAuditError,
        totalSemesterHours: sumSem,
        totalWeeklyHours: sumWeekly,
        is561Ok: ok561,
        is33Ok: Math.abs(sumWeekly - 33) < 0.01,
        nonDivisibleItems: nonDivisible
      });
    });

    return {
      semesters: semesters,
      warnings: warnings,
      auditErrors: auditErrors,
      columnMapping: (verification && verification.columnMapping) || [],
      summary: {
        totalItems: list.length,
        semesterCount: semesters.length,
        all561Ok: semesters.length > 0 && all561Ok,
        warningCount: warnings.length,
        auditErrorCount: auditErrors.length
      }
    };
  }

  function buildCurriculumTemplateXlsxBlob() {
    var headers = ['학년', '학기', '구분', '과목', '학기시수', '주당시수', '담당교과', '비고'];
    var sampleRows = [
      [1, 1, '교과', '국어', 51, 3, '국어', '자유학기'],
      [1, 1, '창체', '창체', 34, 2, '담임', '자율·동아리·스포츠·진로']
    ];
    return buildGenericGridXlsxBlob('교육과정편제', headers, sampleRows);
  }

  function decodeXmlEntities(str) {
    return String(str || '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&');
  }

  /**
   * HWPX(ZIP/OWPML) 바이너리에서 모든 표(<hp:tbl>)를 2차원 문자열 배열 목록으로 추출
   */
  async function parseTablesFromHwpxBuffer(uint8) {
    var entries = await unzipEntries(uint8);
    var sectionNames = Object.keys(entries)
      .filter(function (name) { return /^Contents\/section\d+\.xml$/i.test(name); })
      .sort();
    var tables = [];
    var decoder = new TextDecoder('utf-8');

    sectionNames.forEach(function (secName) {
      var xml = decoder.decode(entries[secName]);
      var tblRegex = /<(?:hp:)?tbl\b[^>]*>([\s\S]*?)<\/(?:hp:)?tbl>/g;
      var tblMatch;
      while ((tblMatch = tblRegex.exec(xml)) !== null) {
        var tblBody = tblMatch[1];
        var rows = [];
        var occupied = {}; // "r,c" -> true (rowSpan/colSpan 병합 추적)
        var trRegex = /<(?:hp:)?tr\b[^>]*>([\s\S]*?)<\/(?:hp:)?tr>/g;
        var trMatch;
        var rIdx = 0;
        while ((trMatch = trRegex.exec(tblBody)) !== null) {
          var trBody = trMatch[1];
          var row = [];
          var cIdx = 0;
          var tcRegex = /<(?:hp:)?tc\b[^>]*>([\s\S]*?)<\/(?:hp:)?tc>/g;
          var tcMatch;
          while ((tcMatch = tcRegex.exec(trBody)) !== null) {
            while (occupied[rIdx + ',' + cIdx]) {
              row.push('');
              cIdx++;
            }
            var tcBody = tcMatch[1];
            var colSpanMatch = /colSpan="(\d+)"/i.exec(tcBody);
            var rowSpanMatch = /rowSpan="(\d+)"/i.exec(tcBody);
            var colSpan = colSpanMatch ? Math.max(1, Number(colSpanMatch[1]) || 1) : 1;
            var rowSpan = rowSpanMatch ? Math.max(1, Number(rowSpanMatch[1]) || 1) : 1;

            var texts = [];
            var tRegex = /<(?:hp:)?t\b[^>]*>([\s\S]*?)<\/(?:hp:)?t>/g;
            var tMatch;
            while ((tMatch = tRegex.exec(tcBody)) !== null) {
              var txt = decodeXmlEntities(tMatch[1].replace(/<[^>]+>/g, '')).trim();
              if (txt) texts.push(txt);
            }
            row.push(texts.join(' ').replace(/\s+/g, ' ').trim());

            for (var rr = 0; rr < rowSpan; rr++) {
              for (var cc = 0; cc < colSpan; cc++) {
                occupied[(rIdx + rr) + ',' + (cIdx + cc)] = true;
              }
            }
            for (var sp = 1; sp < colSpan; sp++) {
              row.push('');
            }
            cIdx += colSpan;
          }
          if (row.some(function (c) { return c !== ''; })) {
            rows.push(row);
          }
          rIdx++;
        }
        if (rows.length > 0) tables.push(rows);
      }
    });
    return tables;
  }

  /**
   * HWPX 파일 버퍼에서 교육과정 편제 목록과 원본 표 텍스트(TSV)를 추출
   * - 형식 A: 표준 편제표 (학년, 학기, 구분, 과목, 학기시수, ...)
   * - 형식 B: 학교 공문 교차표 (과목 행 × 1~3학년 1·2학기 열)
   */
  async function parseCurriculumFromHwpxBuffer(uint8) {
    var tables = await parseTablesFromHwpxBuffer(uint8);
    var parsedItems = [];
    var tsvBlocks = [];

    var bestTableItems = [];
    tables.forEach(function (rows) {
      tsvBlocks.push(rows.map(function (r) { return r.join('\t'); }).join('\n'));
      var items = parseRowsToCurriculumItems(rows);
      // 여러 표(예: 전체학년 편제 + 신입생 편제)가 있을 때 가장 완전한 단일 편제표를 우선 선택
      if (items.length > bestTableItems.length) {
        bestTableItems = items;
      }
    });
    parsedItems = bestTableItems;

    return {
      items: parsedItems,
      tsvText: tsvBlocks.join('\n\n'),
      tableCount: tables.length
    };
  }

  /**
   * 편제 반영 후 기초자료에서 내려받는 [교사명 · 고려사항 작성용] 엑셀(.xlsx) 생성
   */
  function buildAssignmentTeacherWorkbookBlob(state) {
    var headers = [
      '배정ID', '학년', '학급', '구분', '과목', '프로그램명', '운영형태', '묶음ID', '주당시수',
      '교사명', '담임반', '2연강여부(Y/N)', '출강불가(요일/교시)', '과목배제시간', '배제사유'
    ];
    var teacherById = {};
    (state && state.teachers || []).forEach(function (t) { teacherById[t.id] = t; });
    var rows = (state && state.assignments || []).map(function (a) {
      var t = teacherById[a.teacherId];
      return [
        a.id,
        a.grade,
        a.classId,
        a.category || '교과',
        a.subject,
        a.programName || '',
        a.operationType || '일반',
        a.bundleId || '',
        a.weeklyHours,
        t ? t.name : '',
        t ? (t.homeroomClassId || '') : '',
        a.preferDouble ? 'Y' : 'N',
        t && Array.isArray(t.unavailableSlots) ? t.unavailableSlots.join(', ') : '',
        Array.isArray(a.excludedSlots) ? a.excludedSlots.join(', ') : '',
        a.excludeReason || ''
      ];
    });
    return buildGenericGridXlsxBlob('교사배정_고려사항', headers, rows);
  }

  /**
   * 작성 완료된 [교사명 · 고려사항 작성용] 엑셀 행들을 state.teachers & state.assignments에 반영
   */
  function applyAssignmentTeacherRows(state, rowObjs) {
    var teachers = JSON.parse(JSON.stringify((state && state.teachers) || []));
    var assignments = JSON.parse(JSON.stringify((state && state.assignments) || []));
    var touchedTeacherIds = [];
    var updatedCount = 0;

    (rowObjs || []).forEach(function (row) {
      var assignId = String(row['배정ID'] || '').trim();
      var classId = String(row['학급'] || '').trim();
      var subject = String(row['과목'] || '').trim();
      var tName = String(row['교사명'] || '').trim();
      if (!assignId && (!classId || !subject)) return;

      var assignObj = assignments.find(function (a) {
        return (assignId && a.id === assignId) || (a.classId === classId && a.subject === subject);
      });
      if (!assignObj) return;

      if (row['프로그램명'] !== undefined) {
        assignObj.programName = String(row['프로그램명'] || '').trim();
      }
      if (row['운영형태'] !== undefined && String(row['운영형태'] || '').trim()) {
        assignObj.operationType = String(row['운영형태'] || '').trim();
      }
      if (row['묶음ID'] !== undefined) {
        assignObj.bundleId = String(row['묶음ID'] || '').trim();
      }
      assignObj.preferDouble = /^y|true|1|예$/i.test(String(row['2연강여부(Y/N)'] || ''));
      assignObj.excludedSlots = String(row['과목배제시간'] || '')
        .split(',')
        .map(function (s) { return s.trim(); })
        .filter(Boolean);
      assignObj.excludeReason = String(row['배제사유'] || '').trim();

      if (tName) {
        var teacher = teachers.find(function (t) { return t.name === tName; });
        var rawHomeroom = String(row['담임반'] || '').trim();
        var hrMatch = /(\d+)\s*[-학년\s]+\s*(\d+)/.exec(rawHomeroom);
        var homeroomClassId = hrMatch ? (hrMatch[1] + '-' + hrMatch[2]) : rawHomeroom;
        var unavail = String(row['출강불가(요일/교시)'] || '')
          .split(',')
          .map(function (s) { return s.trim(); })
          .filter(Boolean);

        if (!teacher) {
          var newTid = (Shared && Shared.generateRandomTeacherId)
            ? Shared.generateRandomTeacherId(assignObj.subject, teachers)
            : ('T_' + Math.random().toString(36).slice(2, 6).toUpperCase());
          teacher = {
            id: newTid,
            name: tName,
            subject: assignObj.department || assignObj.subject,
            subjects: [assignObj.subject],
            subjectCode: Shared && Shared.resolveSubjectCode ? Shared.resolveSubjectCode(assignObj.subject) : 'ETC',
            homeroomClassId: homeroomClassId,
            maxHours: 16,
            extraCreativeHours: 0,
            extraSportsHours: 0,
            unavailableSlots: unavail,
            isActive: true
          };
          teachers.push(teacher);
        } else {
          var subjArr = Array.isArray(teacher.subjects)
            ? teacher.subjects.slice()
            : String(teacher.subject || '').split(/[/,]/).map(function (s) { return s.trim(); }).filter(Boolean);
          if (assignObj.subject && subjArr.indexOf(assignObj.subject) === -1) {
            subjArr.push(assignObj.subject);
          }
          teacher.subjects = subjArr;
          teacher.subject = subjArr.join('/');
          if (homeroomClassId) teacher.homeroomClassId = homeroomClassId;
          if (unavail.length) {
            var mergedUnavail = (teacher.unavailableSlots || []).slice();
            unavail.forEach(function (u) { if (mergedUnavail.indexOf(u) === -1) mergedUnavail.push(u); });
            teacher.unavailableSlots = mergedUnavail;
          }
        }
        assignObj.teacherId = teacher.id;
        if (touchedTeacherIds.indexOf(teacher.id) === -1) touchedTeacherIds.push(teacher.id);
      }
      updatedCount++;
    });

    // 교사별 기준시수 자동 재산출
    teachers.forEach(function (t) {
      var sumH = assignments
        .filter(function (a) { return a.teacherId === t.id; })
        .reduce(function (acc, a) { return acc + (Number(a.weeklyHours) || 0); }, 0);
      if (sumH > 0) {
        t.maxHours = sumH;
      }
    });

    return {
      teachers: teachers,
      assignments: assignments,
      touchedTeacherIds: touchedTeacherIds,
      updatedCount: updatedCount
    };
  }

  // ===== 교사별 5시트(.xlsx: 안내 / 담당 수업 / 스클·창체 / 근무 조건 / 내 시수 SUMIF) 생성 및 통합 =====
  function buildStylesXmlForLocking() {
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="1"><font><sz val="11"/><name val="Malgun Gothic"/></font></fonts>' +
      '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="2">' +
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyProtection="1"><protection locked="0"/></xf>' +
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyProtection="1"><protection locked="1"/></xf>' +
      '</cellXfs>' +
      '</styleSheet>';
  }

  function buildMultiSheetXlsxBytes(sheets) {
    var list = (sheets || []).map(function (s, idx) {
      return {
        name: String(s.name || ('Sheet' + (idx + 1))).replace(/[\\/*?:[\]]/g, '').slice(0, 31),
        rows: s.rows || [],
        protect: Boolean(s.protect)
      };
    });
    var zipEntries = [];
    var contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-officedocument.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      list.map(function (_, idx) {
        return '<Override PartName="/xl/worksheets/sheet' + (idx + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
      }).join('') +
      '</Types>';
    var rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>';
    var workbookXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets>' + list.map(function (s, idx) {
        return '<sheet name="' + escXml(s.name) + '" sheetId="' + (idx + 1) + '" r:id="rId' + (idx + 1) + '"/>';
      }).join('') + '</sheets></workbook>';
    var wbRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      list.map(function (_, idx) {
        return '<Relationship Id="rId' + (idx + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (idx + 1) + '.xml"/>';
      }).join('') + '</Relationships>';

    zipEntries.push({ name: '[Content_Types].xml', content: contentTypes });
    zipEntries.push({ name: '_rels/.rels', content: rels });
    zipEntries.push({ name: 'xl/workbook.xml', content: workbookXml });
    zipEntries.push({ name: 'xl/styles.xml', content: buildStylesXmlForLocking() });
    zipEntries.push({ name: 'xl/_rels/workbook.xml.rels', content: wbRels });
    list.forEach(function (s, idx) {
      zipEntries.push({ name: 'xl/worksheets/sheet' + (idx + 1) + '.xml', content: buildWorksheetXml(s.rows, s) });
    });
    return buildStoreZip(zipEntries);
  }

  function getTeacherWorkbookFileName(state, teacher, semester) {
    var year = (state && state.settings && state.settings.schoolYear) || new Date().getFullYear();
    var sem = Number(semester || (state && state.settings && state.settings.activeSemester) || 1);
    var tName = (teacher && teacher.name) ? teacher.name : '교사';
    return '기초자료_' + year + '-' + sem + '_' + tName + '.xlsx';
  }

  function buildTeacher5SheetXlsxBytes(state, teacherId, semester) {
    var sem = Number(semester || (state && state.settings && state.settings.activeSemester) || 1);
    var teacher = ((state && state.teachers) || []).find(function (t) { return t.id === teacherId; });
    if (!teacher) return buildMultiSheetXlsxBytes([{ name: '담당 수업', rows: [['교사 없음']] }]);

    var Core = (typeof window !== 'undefined' && window.TimetableCore) || (typeof require === 'function' ? require('./core.js') : null);
    var tSubjs = Core && Core.getTeacherSubjects
      ? Core.getTeacherSubjects(teacher, state && state.curriculum)
      : String(teacher.subject || '').split(/[,\n\r]+/).map(function (s) { return s.trim(); }).filter(Boolean);
    var avgData = Core && Core.calculateSubjectDemandAndAverages ? Core.calculateSubjectDemandAndAverages(state, sem) : { subjectAverages: [], teacherExpected: [] };
    var avgByDept = {};
    avgData.subjectAverages.forEach(function (sa) { avgByDept[sa.subject] = sa; });
    var expObj = avgData.teacherExpected.find(function (e) { return e.teacherId === teacher.id; });
    var deadline = (state && state.settings && state.settings.submissionDeadline) || '별도 안내일';

    // 시트 1: 안내
    var guideRows = [
      ['항목', '안내 내용'],
      ['작성 대상', teacher.name + ' (' + tSubjs.join(', ') + ')'],
      ['제출 기한', deadline],
      ['작성 방법', '[담당 수업] 시트에서 2인 이상 과목의 담당(O) 칸에 대문자 O를 입력하세요. 1인 과목은 자동(O)으로 채워져 있습니다.'],
      ['수정 금지 칸', '배정ID·학년·학급·과목·주당시수·구분 칸은 잠겨 있으므로 수정하지 마세요.'],
      ['시수 자동 계산', '[내 시수] 시트의 SUMIF 수식이 담당(O) 입력에 따라 실시간 계산합니다.']
    ];

    // 시트 2: 담당 수업
    var assigns = ((state && state.assignments) || []).filter(function (a) {
      if (a.semester && Number(a.semester) !== sem) return false;
      if (a.category === '창체' || a.subject === '창체(고정)' || a.subject === '스포츠클럽') return false;
      var dept = String(a.department || a.subject || '').replace(/기술가정/, '기술·가정');
      return a.teacherId === teacher.id || tSubjs.some(function (ts) {
        return dept === ts || String(a.subject || '').indexOf(ts) !== -1;
      });
    });

    var classRows = [[
      { value: '배정ID', locked: true },
      { value: '학년', locked: true },
      { value: '학급', locked: true },
      { value: '과목', locked: true },
      { value: '주당시수', locked: true },
      { value: '구분', locked: true },
      { value: '담당(O)', locked: true },
      { value: '2연강희망(Y/N)', locked: true }
    ]];

    var byDeptAssigns = {};
    var deptKeys = [];
    assigns.forEach(function (a) {
      var d = String(a.department || a.subject || '').replace(/기술가정/, '기술·가정');
      if (!byDeptAssigns[d]) { byDeptAssigns[d] = []; deptKeys.push(d); }
      byDeptAssigns[d].push(a);
    });

    var rowCursor = 2;
    deptKeys.forEach(function (dept) {
      var info = avgByDept[dept];
      var isSingle = info ? info.isSingleTeacher : true;
      var headerMsg = isSingle
        ? (dept + ' · 총 ' + (info ? info.totalDemand : 0) + '시간 · 교사 1명 → 자동')
        : (dept + ' · 총 ' + (info ? info.totalDemand : 0) + '시간 · 교사 ' + info.teacherCount + '명(' + info.teacherNames.join(', ') + ') · 평균 ' + info.avgHours + '시간 → 협의해서 맡을 반에 O');
      classRows.push([
        { value: '', locked: true },
        { value: '', locked: true },
        { value: '', locked: true },
        { value: headerMsg, locked: true },
        { value: '', locked: true },
        { value: '', locked: true },
        { value: '', locked: true },
        { value: '', locked: true }
      ]);
      rowCursor += 1;

      byDeptAssigns[dept].forEach(function (a) {
        var oMark = isSingle ? 'O' : (a.teacherId === teacher.id ? 'O' : '');
        var kindLabel = isSingle ? '자동' : '선택';
        classRows.push([
          { value: a.id, locked: true },
          { value: a.grade, locked: true },
          { value: a.classId, locked: true },
          { value: a.subject, locked: true },
          { value: Number(a.weeklyHours) || 0, locked: true },
          { value: kindLabel, locked: true },
          { value: oMark, locked: isSingle },
          { value: a.preferDouble ? 'Y' : 'N', locked: false }
        ]);
        rowCursor += 1;
      });
    });

    // 시트 3: 스클·창체
    var scRows = [
      ['구분', '대상 반', '주당 시수', '담당(O)'],
      ['창체(담임)', teacher.homeroomClassId || '(비담임)', teacher.homeroomClassId ? 2 : 0, teacher.homeroomClassId ? 'O' : ''],
      ['스포츠클럽', teacher.isSportsTeacher ? '담당 반' : '(해당 시 반 입력)', teacher.isSportsTeacher ? 1 : 0, teacher.isSportsTeacher ? 'O' : '']
    ];

    // 시트 4: 근무 조건
    var pinStr = Array.isArray(teacher.pinnedSlots) && teacher.pinnedSlots.length
      ? teacher.pinnedSlots.map(function (p) { return p.day + '-' + p.period + ':' + (p.classId || '') + ' ' + (p.subject || ''); }).join(', ')
      : '';
    var condRows = [
      ['항목', '값'],
      ['교사ID', teacher.id],
      ['교사명', teacher.name],
      ['출강불가(요일/교시)', Array.isArray(teacher.unavailableSlots) ? teacher.unavailableSlots.join(', ') : ''],
      ['이동금지(요일-교시:학급 과목, 쉼표 구분)', pinStr],
      ['하루최대시수', (state.settings && state.settings.dailyMaxTeacherHours) || 5],
      ['담임학급', teacher.homeroomClassId || ''],
      ['비고', teacher.constraintMemo || ''],
      ['기준일시', new Date().toISOString()]
    ];

    // 시트 5: 내 시수 (SUMIF 실시간 계산)
    var maxRow = Math.max(20, rowCursor);
    var myHoursRows = [
      ['항목', '계산 시수', '참고(예상 평균)'],
      ['담당 교과(O) 합계', { formula: 'SUMIF(\'담당 수업\'!$G$2:$G$' + maxRow + ',"O",\'담당 수업\'!$E$2:$E$' + maxRow + ')', value: 0, locked: true }, expObj ? expObj.expectedSubjectHours : 0],
      ['창체(담임)', teacher.homeroomClassId ? 2 : 0, expObj ? expObj.creativeHours : 0],
      ['스클(담당)', expObj ? expObj.sportsHours : 0, expObj ? expObj.sportsHours : 0],
      ['총 기준시수', { formula: 'B2+B3+B4', value: 0, locked: true }, expObj ? expObj.expectedTotal : 0],
      ['평균 대비 차이', { formula: 'B5-C5', value: 0, locked: true }, 0]
    ];

    return buildMultiSheetXlsxBytes([
      { name: '안내', rows: guideRows, protect: true },
      { name: '담당 수업', rows: classRows, protect: true },
      { name: '스클·창체', rows: scRows, protect: false },
      { name: '근무 조건', rows: condRows, protect: false },
      { name: '내 시수', rows: myHoursRows, protect: true }
    ]);
  }

  function buildTeacher3SheetXlsxBytes(state, teacherId, semester) {
    return buildTeacher5SheetXlsxBytes(state, teacherId, semester);
  }

  function buildTeacher3SheetXlsxBlob(state, teacherId, semester) {
    return new Blob([buildTeacher5SheetXlsxBytes(state, teacherId, semester)], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
  }

  function buildAllTeachers3SheetZipBlob(state, semester) {
    var sem = Number(semester || (state && state.settings && state.settings.activeSemester) || 1);
    var files = (state && state.teachers || []).map(function (t) {
      return {
        name: getTeacherWorkbookFileName(state, t, sem),
        content: buildTeacher5SheetXlsxBytes(state, t.id, sem)
      };
    });
    return new Blob([buildStoreZip(files)], { type: 'application/zip' });
  }

  async function parseAllSheetsFromXlsxBuffer(uint8) {
    var entries = await unzipEntries(uint8);
    var sharedStrings = [];
    if (entries['xl/sharedStrings.xml']) {
      var ssXml = new TextDecoder('utf-8').decode(entries['xl/sharedStrings.xml']);
      var siRegex = /<si[^>]*>([\s\S]*?)<\/si>/g;
      var siM;
      while ((siM = siRegex.exec(ssXml)) !== null) {
        var tTxt = [];
        var tRe = /<t[^>]*>([\s\S]*?)<\/t>/g;
        var tm;
        while ((tm = tRe.exec(siM[1])) !== null) {
          tTxt.push(decodeXmlEntities(tm[1]));
        }
        sharedStrings.push(tTxt.join(''));
      }
    }
    var sheetNames = Object.keys(entries)
      .filter(function (n) { return /^xl\/worksheets\/sheet\d+\.xml$/i.test(n); })
      .sort();
    var result = [];
    sheetNames.forEach(function (sn) {
      var xml = new TextDecoder('utf-8').decode(entries[sn]);
      result.push(parseSheetRows(xml, sharedStrings));
    });
    return result;
  }

  /**
   * 다중 교사 3시트 파일 통합 + 미배정/중복/불가용 과다/형식오류 검사
   * @param {Object} state
   * @param {Array} parsedWorkbooks [{ fileName, sheets: [sheet1Rows, sheet2Rows] }]
   */
  function integrateTeacher5SheetWorkbooks(state, parsedWorkbooks) {
    var teachers = JSON.parse(JSON.stringify((state && state.teachers) || []));
    var assignments = JSON.parse(JSON.stringify((state && state.assignments) || []));
    var assignMap = {};
    assignments.forEach(function (a) { assignMap[a.id] = a; });
    var teacherById = {};
    teachers.forEach(function (t) { teacherById[t.id] = t; });

    var Core = (typeof window !== 'undefined' && window.TimetableCore) || (typeof require === 'function' ? require('./core.js') : null);
    var Shared = (typeof window !== 'undefined' && window.TimetableShared) || (typeof require === 'function' ? require('./shared.js') : null);
    function normSubj(s) {
      return (Shared && Shared.normalizeSubjectName)
        ? Shared.normalizeSubjectName(s)
        : String(s || '').trim().replace(/[\u00B7\u2219\uFF65\u2022\u2027\u318D]/g, '·').replace(/\s+/g, '').replace(/기술·?가정/g, '기술·가정');
    }
    var subjSummary = Core && Core.summarizeTeachersBySubject ? Core.summarizeTeachersBySubject(teachers, state && state.curriculum) : [];
    var subjCountMap = {};
    subjSummary.forEach(function (s) { subjCountMap[normSubj(s.subject)] = s; });

    var claimsByAssign = {}; // assignId -> [teacherId]
    var doublePrefs = {};
    var formatErrors = [];
    var legacyWarnings = [];
    var submissions = JSON.parse(JSON.stringify((state && state.submissions) || []));
    var submissionBackups = JSON.parse(JSON.stringify((state && state.submissionBackups) || []));
    var teacherRequests = JSON.parse(JSON.stringify((state && state.teacherRequests) || []));
    var teacherStatusMap = JSON.parse(JSON.stringify((state && state.teacherSubmissionStatus) || {}));
    var adminNegMap = (state && state.adminNegotiationSelections) || {};
    var adminVsFileConflicts = [];
    var uploadedTeacherIds = {};

    (parsedWorkbooks || []).forEach(function (wb) {
      var sheets = wb.sheets || [];
      // 5시트 또는 구 2/3시트 자동 판별: '배정ID'가 있는 시트 = 담당 수업, '교사ID'/'교사명'이 있는 시트 = 근무 조건
      var classSheetRows = null;
      var condSheetRows = null;
      sheets.forEach(function (sh) {
        if (!Array.isArray(sh) || !sh.length) return;
        var hdrStr = (sh[0] || []).map(function (c) { return String(c || '').trim(); }).join('|');
        if (!classSheetRows && hdrStr.indexOf('배정ID') !== -1) {
          classSheetRows = sh;
        }
        var flat = sh.slice(0, 6).map(function (r) { return String((r && r[0]) || '').trim(); }).join('|');
        if (!condSheetRows && (flat.indexOf('교사ID') !== -1 || flat.indexOf('교사명') !== -1)) {
          condSheetRows = sh;
        }
      });
      if (!classSheetRows && sheets[0]) classSheetRows = sheets[0];
      if (!condSheetRows && sheets[1]) condSheetRows = sheets[1];

      var hasKindCol = classSheetRows && Array.isArray(classSheetRows[0]) && classSheetRows[0].some(function (c) {
        return String(c || '').trim() === '구분';
      });
      if (sheets.length < 5 || !hasKindCol) {
        legacyWarnings.push(wb.fileName + ': 예전 양식 — 다시 받아서 작성 필요');
      }

      var s1Rows = classSheetRows ? rowsToObjects(classSheetRows) : [];
      var s2Rows = condSheetRows || [];
      var condMap = {};
      s2Rows.forEach(function (r) {
        if (r && r[0]) condMap[String(r[0]).trim()] = String(r[1] || '').trim();
      });

      var tid = condMap['교사ID'] || '';
      var tName = condMap['교사명'] || '';
      var tObj = teachers.find(function (t) { return (tid && t.id === tid) || (tName && t.name === tName); });
      if (!tObj) {
        formatErrors.push(wb.fileName + ': 등록되지 않은 교사(' + (tName || tid || '미상') + ')입니다.');
        return;
      }
      uploadedTeacherIds[tObj.id] = true;

      // 이전 제출본 백업 후 덮어쓰기
      var prevSub = submissions.find(function (s) { return s.teacherId === tObj.id; });
      if (prevSub) {
        submissionBackups.push(Object.assign({}, prevSub, { backedUpAt: new Date().toISOString() }));
        submissions = submissions.filter(function (s) { return s.teacherId !== tObj.id; });
      }

      var unavail = (condMap['출강불가(요일/교시)'] || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
      var rawPinsStr = condMap['이동금지(요일-교시:학급 과목, 쉼표 구분)'] || condMap['이동금지'] || '';
      var parsedPins = [];
      String(rawPinsStr).split(',').map(function (s) { return s.trim(); }).filter(Boolean).forEach(function (tok) {
        var pm = /^([월화수목금])-(\d+)\s*:\s*(.*)$/.exec(tok);
        if (!pm) return;
        var rest = pm[3].trim().split(/\s+/);
        parsedPins.push({ day: pm[1], period: Number(pm[2]), classId: rest[0] || '', subject: rest.slice(1).join(' ') || '' });
      });
      var dailyMax = Number(condMap['하루최대시수']) || 5;
      var homeroom = condMap['담임학급'] || '';
      var clubName = condMap['동아리명'] || '';
      var note = condMap['비고'] || '';
      var baseAt = condMap['기준일시'] || '';

      var diffs = [];
      var TC_ref5 = (typeof window !== 'undefined' && window.TC) || (typeof require === 'function' ? require('./tc.js') : null);
      if (baseAt && TC_ref5) {
        var mergeMode5 = (state && state.settings && state.settings.constraintMergeMode) || 'latest';
        var inc5 = TC_ref5.snapshotToIncoming(tObj, {
          unavail: unavail,
          pins: parsedPins,
          memo: note,
          at: new Date().toISOString(),
          by: wb.fileName
        });
        // 파일 내보낸 기준일시(baseAt)와 현재 관리자 수정시각(at) 비교: 내보낸 뒤 관리자가 수정한 칸은 관리자 at가 더 늦으므로 유지됨
        Object.keys(inc5.slots).forEach(function (k) {
          var prevMeta = tObj.constraintMeta && tObj.constraintMeta[k];
          if (prevMeta && prevMeta.at && prevMeta.at > baseAt) {
            inc5.slots[k].at = baseAt; // 관리자 수정이 더 최신
          }
        });
        var m5 = TC_ref5.mergeConstraints([tObj], [inc5], { mode: mergeMode5 });
        if (m5.teachers && m5.teachers[0]) {
          tObj.unavailableSlots = m5.teachers[0].unavailableSlots;
          tObj.pinnedSlots = m5.teachers[0].pinnedSlots;
          tObj.constraintMeta = m5.teachers[0].constraintMeta;
          tObj.constraintMemo = m5.teachers[0].constraintMemo;
          tObj.constraintMemoAt = m5.teachers[0].constraintMemoAt;
        }
        (m5.changes || []).forEach(function (c) {
          if (c.to === 'free') diffs.push('출강 불가 ' + c.key + ' 해제');
          else if (c.to === 'noAssign') diffs.push('출강 불가 ' + c.key + ' 추가');
          else if (c.to === 'noMove') diffs.push('이동금지 ' + c.key + ' 추가');
        });
      } else {
        if (!baseAt) legacyWarnings.push(wb.fileName + ': 예전 양식(기준일시 없음) — 다시 받아서 작성 필요');
        var prevUnavail = Array.isArray(tObj.unavailableSlots) ? tObj.unavailableSlots : [];
        unavail.forEach(function (u) {
          if (prevUnavail.indexOf(u) === -1) diffs.push('출강 불가 ' + u + ' 추가');
        });
        var merged5 = prevUnavail.slice();
        unavail.forEach(function (u) { if (merged5.indexOf(u) === -1) merged5.push(u); });
        tObj.unavailableSlots = merged5;
      }
      if (homeroom && homeroom !== (tObj.homeroomClassId || '')) {
        diffs.push('담임 ' + homeroom + ' 변경');
      }

      tObj.dailyMaxHours = dailyMax;
      if (homeroom) tObj.homeroomClassId = homeroom;
      if (clubName) tObj.clubName = clubName;

      teacherRequests = teacherRequests.filter(function (rq) { return rq.teacherId !== tObj.id; });
      if ((tObj.unavailableSlots || []).length > 0) {
        teacherRequests.push({
          id: 'REQ_' + tObj.id + '_UNAVAIL',
          teacherId: tObj.id,
          kind: 'unavailable',
          detail: { slots: tObj.unavailableSlots },
          priority: 'required',
          note: tObj.unavailableSlots.join(', ') + ' 출강 불가',
          submittedAt: new Date().toISOString()
        });
      }
      if (condMap['하루최대시수']) {
        teacherRequests.push({
          id: 'REQ_' + tObj.id + '_DAILYMAX',
          teacherId: tObj.id,
          kind: 'daily_max',
          detail: { maxHours: dailyMax },
          priority: 'preferred',
          note: '하루 최대 ' + dailyMax + '시간',
          submittedAt: new Date().toISOString()
        });
      }
      if (note) {
        teacherRequests.push({
          id: 'REQ_' + tObj.id + '_NOTE',
          teacherId: tObj.id,
          kind: 'note',
          detail: { text: note },
          priority: 'preferred',
          note: note,
          submittedAt: new Date().toISOString()
        });
      }

      s1Rows.forEach(function (row) {
        var aid = String(row['배정ID'] || '').trim();
        if (!aid) return;
        if (!assignMap[aid]) {
          formatErrors.push(wb.fileName + ': 존재하지 않는 배정ID(' + aid + ')');
          return;
        }
        var markO = /^[oO○●✓1yY]$/.test(String(row['담당(O)'] || '').trim());
        if (markO) {
          if (!claimsByAssign[aid]) claimsByAssign[aid] = [];
          if (claimsByAssign[aid].indexOf(tObj.id) === -1) claimsByAssign[aid].push(tObj.id);
          if (assignMap[aid].teacherId !== tObj.id) {
            diffs.push(assignMap[aid].classId + ' ' + assignMap[aid].subject + ' O 추가');
          }
          if (/^[yY1]$/.test(String(row['2연강희망(Y/N)'] || '').trim())) {
            doublePrefs[aid] = true;
            teacherRequests.push({
              id: 'REQ_' + tObj.id + '_DBL_' + aid,
              teacherId: tObj.id,
              kind: 'prefer_double',
              detail: { assignId: aid, classId: assignMap[aid].classId, subject: assignMap[aid].subject },
              priority: 'preferred',
              note: assignMap[aid].classId + ' ' + assignMap[aid].subject + ' 2연강 희망',
              submittedAt: new Date().toISOString()
            });
          }
        }
      });

      submissions.push({
        teacherId: tObj.id,
        teacherName: tObj.name,
        fileName: wb.fileName,
        diffs: diffs,
        submittedAt: new Date().toISOString()
      });
      teacherStatusMap[tObj.id] = {
        status: 'modified',
        fileName: wb.fileName,
        diffs: diffs.length ? diffs : ['변경 없음 (확인 제출)']
      };
    });

    // 미제출 교사는 '기본안 동의' 상태로 기록
    teachers.forEach(function (t) {
      if (t.isActive === false) return;
      if (!uploadedTeacherIds[t.id] && !teacherStatusMap[t.id]) {
        teacherStatusMap[t.id] = { status: 'default_agreed', diffs: ['기본안 동의'] };
      }
    });

    // 통합 배정 반영 & 빠짐/겹침 검출
    var duplicateConflicts = [];
    var unassignedList = [];
    assignments.forEach(function (a) {
      if (a.category === '창체' || a.subject === '창체(고정)' || a.subject === '스포츠클럽') return;
      var dept = normSubj(a.department || a.subject);
      var info = subjCountMap[dept];
      var isSingle = info && info.teacherCount === 1;
      var claimers = claimsByAssign[a.id];

      if (claimers && claimers.length > 1) {
        a.teacherId = claimers[0];
        var names = claimers.map(function (id) { return teacherById[id] ? teacherById[id].name : id; }).join('·');
        duplicateConflicts.push({
          assignId: a.id,
          classId: a.classId,
          subject: a.subject,
          teacherIds: claimers,
          detail: a.classId + ' ' + a.subject + ': ' + names + ' 모두 표시 (겹침)'
        });
      } else if (isSingle && info.teacherIds[0]) {
        // 버그 1 수정: 1인 과목은 업로드 파일의 빈칸과 상관없이 항상 자동 O 유지
        a.teacherId = info.teacherIds[0];
        if (doublePrefs[a.id]) a.preferDouble = true;
      } else if (claimers && claimers.length === 1) {
        a.teacherId = claimers[0];
        if (doublePrefs[a.id]) a.preferDouble = true;
        if (adminNegMap[a.id] && adminNegMap[a.id] !== claimers[0]) {
          var admName = teacherById[adminNegMap[a.id]] ? teacherById[adminNegMap[a.id]].name : adminNegMap[a.id];
          var fileNameT = teacherById[claimers[0]] ? teacherById[claimers[0]].name : claimers[0];
          adminVsFileConflicts.push({
            assignId: a.id,
            detail: a.classId + ' ' + a.subject + ': 관리자 입력(' + admName + ') vs 파일 O(' + fileNameT + ') 충돌'
          });
        }
      } else {
        if (adminNegMap[a.id]) {
          a.teacherId = adminNegMap[a.id];
        } else if (!uploadedTeacherIds[a.teacherId] && !isSingle && info && info.teacherCount >= 2) {
          a.teacherId = '';
          unassignedList.push({
            assignId: a.id,
            classId: a.classId,
            subject: a.subject,
            detail: a.classId + ' ' + a.subject + ': 협의 결과 필요'
          });
        } else if (!a.teacherId) {
          unassignedList.push({
            assignId: a.id,
            classId: a.classId,
            subject: a.subject,
            detail: a.classId + ' ' + a.subject + ': 담당 없음 (빠짐)'
          });
        }
      }
    });

    if (Core && Core.computeTeacherActualHoursBreakdown) {
      var tempState = Object.assign({}, state, { teachers: teachers, assignments: assignments });
      teachers.forEach(function (t) {
        var bd = Core.computeTeacherActualHoursBreakdown(tempState, t.id);
        t.maxHours = bd.total;
      });
    }

    var negotiationBySubj = {};
    assignments.forEach(function (a) {
      if (a.category === '창체' || a.subject === '창체(고정)' || a.subject === '스포츠클럽') return;
      var dept = String(a.department || a.subject || '').replace(/기술가정/, '기술·가정');
      if (!negotiationBySubj[dept]) negotiationBySubj[dept] = {};
      var tid = a.teacherId || '__NONE__';
      if (!negotiationBySubj[dept][tid]) {
        negotiationBySubj[dept][tid] = {
          teacherName: tid === '__NONE__' ? '미배정' : (teacherById[tid] ? teacherById[tid].name : tid),
          hours: 0,
          classes: []
        };
      }
      negotiationBySubj[dept][tid].hours += Number(a.weeklyHours) || 0;
      negotiationBySubj[dept][tid].classes.push(a.classId + (String(a.subject).indexOf('주제선택') !== -1 ? '(주제)' : ''));
    });
    var negotiationSummary = Object.keys(negotiationBySubj).map(function (dept) {
      var parts = Object.keys(negotiationBySubj[dept]).map(function (tid) {
        var it = negotiationBySubj[dept][tid];
        return it.teacherName + ' ' + it.hours + '(' + it.classes.join(', ') + ')';
      });
      return { subject: dept, summaryText: dept + ': ' + parts.join(' / ') };
    });

    var submittedSet = {};
    submissions.forEach(function (s) { submittedSet[s.teacherId] = true; });
    var missingTeachers = teachers.filter(function (t) { return t.isActive !== false && !submittedSet[t.id]; });

    var missingBySubj = {};
    unassignedList.forEach(function (u) {
      var s = String(u.subject || '과목');
      if (!missingBySubj[s]) missingBySubj[s] = [];
      missingBySubj[s].push(u.classId);
    });
    var missingNegotiationMessage = unassignedList.length
      ? ('협의 결과 필요: ' + Object.keys(missingBySubj).map(function (s) { return s + ' ' + missingBySubj[s].join(', '); }).join(' / '))
      : '';

    return {
      ok: formatErrors.length === 0 && duplicateConflicts.length === 0 && unassignedList.length === 0 && adminVsFileConflicts.length === 0,
      teachers: teachers,
      assignments: assignments,
      teacherRequests: teacherRequests,
      submissions: submissions,
      submissionBackups: submissionBackups,
      teacherSubmissionStatus: teacherStatusMap,
      missingTeachers: missingTeachers,
      duplicateConflicts: duplicateConflicts,
      adminVsFileConflicts: adminVsFileConflicts,
      unassignedList: unassignedList,
      missingNegotiationMessage: missingNegotiationMessage,
      formatErrors: formatErrors,
      legacyWarnings: legacyWarnings,
      negotiationSummary: negotiationSummary
    };
  }

  function integrateTeacher3SheetWorkbooks(state, parsedWorkbooks) {
    return integrateTeacher5SheetWorkbooks(state, parsedWorkbooks);
  }

  return {
    buildTemplateXlsxBytes: buildTemplateXlsxBytes,
    buildTemplateXlsxBlob: buildTemplateXlsxBlob,
    buildBlankTeacherFormXlsxBytes: buildBlankTeacherFormXlsxBytes,
    buildBlankTeacherFormXlsxBlob: buildBlankTeacherFormXlsxBlob,
    buildAllTeachersZipBytes: buildAllTeachersZipBytes,
    buildAllTeachersZipBlob: buildAllTeachersZipBlob,
    buildExamTemplateXlsxBytes: buildExamTemplateXlsxBytes,
    buildExamTemplateXlsxBlob: buildExamTemplateXlsxBlob,
    buildGenericGridXlsxBlob: buildGenericGridXlsxBlob,
    buildCurriculumTemplateXlsxBlob: buildCurriculumTemplateXlsxBlob,
    buildAssignmentTeacherWorkbookBlob: buildAssignmentTeacherWorkbookBlob,
    applyAssignmentTeacherRows: applyAssignmentTeacherRows,
    buildTeacher5SheetXlsxBytes: buildTeacher5SheetXlsxBytes,
    buildTeacher3SheetXlsxBytes: buildTeacher3SheetXlsxBytes,
    buildTeacher3SheetXlsxBlob: buildTeacher3SheetXlsxBlob,
    getTeacherWorkbookFileName: getTeacherWorkbookFileName,
    buildAllTeachers3SheetZipBlob: buildAllTeachers3SheetZipBlob,
    parseAllSheetsFromXlsxBuffer: parseAllSheetsFromXlsxBuffer,
    integrateTeacher5SheetWorkbooks: integrateTeacher5SheetWorkbooks,
    integrateTeacher3SheetWorkbooks: integrateTeacher3SheetWorkbooks,
    parseExamRowsToExams: parseExamRowsToExams,
    parseCurriculumTextToRows: parseCurriculumTextToRows,
    parseCurriculumRowObjs: parseCurriculumRowObjs,
    parseCurriculumText: parseCurriculumText,
    parseTablesFromHwpxBuffer: parseTablesFromHwpxBuffer,
    parseCurriculumFromHwpxBuffer: parseCurriculumFromHwpxBuffer,
    validateCurriculum: validateCurriculum,
    unzipEntries: unzipEntries,
    parseRowsFromBuffer: parseRowsFromBuffer,
    rowsToObjects: rowsToObjects,
    mergeImportedRowsIntoState: mergeImportedRowsIntoState
  };
}));
