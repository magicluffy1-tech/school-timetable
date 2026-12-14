/**
 * src/hwpx.js
 * 브라우저/Node 공용 - 한컴오피스 한글 표준(.hwpx, KS X 6101 OWPML) 및 한글/워드 호환(.doc) 문서 생성기
 * - KS X 6101 OWPML 필수 요소(colPr, 7개 언어 fontfaces, numberings, charPr/paraPr 필수 하위 태그,
 *   compatibleDocument, Preview/PrvText.txt, META-INF/container.rdf) 완전 준수
 * - 구버전 한글/오피스에서도 100% 열리는 한글/워드 호환(.doc) 생성기 동시 제공
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.HwpxGenerator = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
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

  function escXml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  var ALL_NS =
    'xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" ' +
    'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" ' +
    'xmlns:hp10="http://www.hancom.co.kr/hwpml/2016/paragraph" ' +
    'xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" ' +
    'xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" ' +
    'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" ' +
    'xmlns:hhs="http://www.hancom.co.kr/hwpml/2011/history" ' +
    'xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page" ' +
    'xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
    'xmlns:opf="http://www.idpf.org/2007/opf/" ' +
    'xmlns:ooxmlchart="http://www.hancom.co.kr/hwpml/2016/ooxmlchart" ' +
    'xmlns:hwpunitchar="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar" ' +
    'xmlns:epub="http://www.idpf.org/2007/ops" ' +
    'xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"';

  function makeParagraphXml(id, text, charPrId, paraPrId) {
    var safeText = text == null ? '' : String(text);
    var tNode = safeText ? ('<hp:t>' + escXml(safeText) + '</hp:t>') : '<hp:t/>';
    return '<hp:p id="' + id + '" paraPrIDRef="' + (paraPrId || 0) + '" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">' +
      '<hp:run charPrIDRef="' + (charPrId || 0) + '">' + tNode + '</hp:run>' +
      '</hp:p>';
  }

  function makeTableCellXml(pId, colAddr, rowAddr, width, height, text, charPrId, paraPrId, borderFillId) {
    return '<hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="' + (borderFillId || 2) + '">' +
      '<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">' +
      makeParagraphXml(pId, text, charPrId || 0, paraPrId || 1) +
      '</hp:subList>' +
      '<hp:cellAddr colAddr="' + colAddr + '" rowAddr="' + rowAddr + '"/>' +
      '<hp:cellSpan colSpan="1" rowSpan="1"/>' +
      '<hp:cellSz width="' + width + '" height="' + height + '"/>' +
      '<hp:cellMargin left="283" right="283" top="141" bottom="141"/>' +
      '</hp:tc>';
  }

  function buildSectionXml(docData) {
    var title = docData.title || '결·보강 및 수업교체 계획서';
    var schoolName = docData.schoolName || '한빛중학교';
    var docDate = docData.docDate || new Date().toISOString().slice(0, 10);
    var drafter = docData.drafter || '일과계 담당';
    var approvalLine = (docData.approvalLine && docData.approvalLine.length) ? docData.approvalLine : ['담당', '교무부장', '교감', '교장'];
    var rows = docData.rows || [];
    var note = docData.note || '위와 같이 결·보강 및 수업 교체를 실시하고자 합니다.';
    var nextPId = 1000001;

    // 1) 결재란 표
    var appCount = approvalLine.length;
    var appWidth = Math.min(8000, Math.floor(42520 / appCount));
    var appHeaderRow = '<hp:tr>' + approvalLine.map(function (role, idx) {
      return makeTableCellXml(nextPId++, idx, 0, appWidth, 1800, role, 1, 1, 3);
    }).join('') + '</hp:tr>';
    var appSignRow = '<hp:tr>' + approvalLine.map(function (_, idx) {
      return makeTableCellXml(nextPId++, idx, 1, appWidth, 3000, '', 0, 1, 2);
    }).join('') + '</hp:tr>';

    var approvalTable = '<hp:p id="' + (nextPId++) + '" paraPrIDRef="2" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">' +
      '<hp:run charPrIDRef="0">' +
      '<hp:tbl id="100000001" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="1" rowCnt="2" colCnt="' + appCount + '" cellSpacing="0" borderFillIDRef="2" noAdjust="0">' +
      '<hp:sz width="' + (appWidth * appCount) + '" widthRelTo="ABSOLUTE" height="4800" heightRelTo="ABSOLUTE" protect="0"/>' +
      '<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="RIGHT" vertOffset="0" horzOffset="0"/>' +
      '<hp:outMargin left="0" right="0" top="141" bottom="283"/>' +
      '<hp:inMargin left="283" right="283" top="141" bottom="141"/>' +
      appHeaderRow + appSignRow +
      '</hp:tbl><hp:t/>' +
      '</hp:run></hp:p>';

    // 2) 본문 표
    var headers = docData.customHeaders || ['구분', '원수업 일시', '변경 일시', '학급', '원수업(교사)', '변경수업(교사)', '사유'];
    var totalW = 42520;
    var colCount = headers.length;
    var colWidths = docData.customColWidths || headers.map(function (_, idx) {
      return idx === 0 ? 4520 : Math.floor((totalW - 4520) / Math.max(1, colCount - 1));
    });
    var actualTotalW = colWidths.reduce(function (a, b) { return a + b; }, 0);

    var headerTr = '<hp:tr>' + headers.map(function (h, idx) {
      return makeTableCellXml(nextPId++, idx, 0, colWidths[idx], 2200, h, 1, 1, 3);
    }).join('') + '</hp:tr>';

    var bodyRowsData = docData.customRows || rows.map(function (r) {
      return [r.typeLabel, r.origTime, r.newTime, r.classId, r.origInfo, r.newInfo, r.reason];
    });
    if (!bodyRowsData.length) {
      bodyRowsData = [headers.map(function () { return '-'; })];
    }

    var bodyTrs = bodyRowsData.map(function (vals, rIdx) {
      return '<hp:tr>' + vals.map(function (v, cIdx) {
        return makeTableCellXml(nextPId++, cIdx, rIdx + 1, colWidths[cIdx], 2400, v, 0, 1, 2);
      }).join('') + '</hp:tr>';
    }).join('');

    var mainTable = '<hp:p id="' + (nextPId++) + '" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">' +
      '<hp:run charPrIDRef="0">' +
      '<hp:tbl id="100000002" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="1" rowCnt="' + (bodyRowsData.length + 1) + '" colCnt="' + colCount + '" cellSpacing="0" borderFillIDRef="2" noAdjust="0">' +
      '<hp:sz width="' + actualTotalW + '" widthRelTo="ABSOLUTE" height="' + (2200 + bodyRowsData.length * 2400) + '" heightRelTo="ABSOLUTE" protect="0"/>' +
      '<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>' +
      '<hp:outMargin left="0" right="0" top="283" bottom="283"/>' +
      '<hp:inMargin left="283" right="283" top="141" bottom="141"/>' +
      headerTr + bodyTrs +
      '</hp:tbl><hp:t/>' +
      '</hp:run></hp:p>';

    // 첫 번째 문단: secPr + 필수 colPr (다단 1열 정의 누락 시 한컴 한글 크래시 발생)
    var firstPara = '<hp:p id="0" paraPrIDRef="1" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">' +
      '<hp:run charPrIDRef="2">' +
      '<hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" tabStopVal="4000" tabStopUnit="HWPUNIT" outlineShapeIDRef="1" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0">' +
      '<hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/>' +
      '<hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/>' +
      '<hp:visibility hideFirstHeader="0" hideFirstFooter="0" hideFirstMasterPage="0" border="SHOW_ALL" fill="SHOW_ALL" hideFirstPageNum="0" hideFirstEmptyLine="0" showLineNumber="0"/>' +
      '<hp:lineNumberShape restartType="0" countBy="0" distance="0" startNumber="0"/>' +
      '<hp:pagePr landscape="WIDELY" width="59528" height="84188" gutterType="LEFT_ONLY">' +
      '<hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/>' +
      '</hp:pagePr>' +
      '<hp:footNotePr><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/><hp:noteLine length="-1" type="SOLID" width="0.12 mm" color="#000000"/><hp:noteSpacing betweenNotes="283" belowLine="567" aboveLine="850"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="EACH_COLUMN" beneathText="0"/></hp:footNotePr>' +
      '<hp:endNotePr><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/><hp:noteLine length="14692344" type="SOLID" width="0.12 mm" color="#000000"/><hp:noteSpacing betweenNotes="0" belowLine="567" aboveLine="850"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="END_OF_DOCUMENT" beneathText="0"/></hp:endNotePr>' +
      '<hp:pageBorderFill type="BOTH" borderFillIDRef="1" textBorder="PAPER" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="1417" right="1417" top="1417" bottom="1417"/></hp:pageBorderFill>' +
      '<hp:pageBorderFill type="EVEN" borderFillIDRef="1" textBorder="PAPER" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="1417" right="1417" top="1417" bottom="1417"/></hp:pageBorderFill>' +
      '<hp:pageBorderFill type="ODD" borderFillIDRef="1" textBorder="PAPER" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="1417" right="1417" top="1417" bottom="1417"/></hp:pageBorderFill>' +
      '</hp:secPr>' +
      '<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>' +
      '<hp:t>' + escXml(title) + '</hp:t>' +
      '</hp:run></hp:p>';

    return '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>' +
      '<hs:sec ' + ALL_NS + '>' +
      firstPara +
      makeParagraphXml(nextPId++, '학교명: ' + schoolName + '   |   작성일: ' + docDate + '   |   작성자: ' + drafter, 0, 2) +
      approvalTable +
      mainTable +
      makeParagraphXml(nextPId++, '※ 특이사항 / 비고: ' + note, 0, 0) +
      '</hs:sec>';
  }

  function buildHeaderXml() {
    var langs = ['HANGUL', 'LATIN', 'HANJA', 'JAPANESE', 'OTHER', 'SYMBOL', 'USER'];
    var typeInfo = '<hh:typeInfo familyType="FCAT_GOTHIC" weight="6" proportion="4" contrast="0" strokeVariation="1" armStyle="1" letterform="1" midline="1" xHeight="1"/>';
    var fontFacesXml = '<hh:fontfaces itemCnt="' + langs.length + '">' + langs.map(function (lang) {
      return '<hh:fontface lang="' + lang + '" fontCnt="1"><hh:font id="0" face="함초롬돋움" type="TTF" isEmbedded="0">' + typeInfo + '</hh:font></hh:fontface>';
    }).join('') + '</hh:fontfaces>';

    var charPrCommon = '<hh:fontRef hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>' +
      '<hh:ratio hangul="100" latin="100" hanja="100" japanese="100" other="100" symbol="100" user="100"/>' +
      '<hh:spacing hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>' +
      '<hh:relSz hangul="100" latin="100" hanja="100" japanese="100" other="100" symbol="100" user="100"/>' +
      '<hh:offset hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>';
    var charPrTail =
      '<hh:underline type="NONE" shape="SOLID" color="#000000"/>' +
      '<hh:strikeout shape="NONE" color="#000000"/>' +
      '<hh:outline type="NONE"/>' +
      '<hh:shadow type="NONE" color="#C0C0C0" offsetX="10" offsetY="10"/>';

    function makeParaPr(id, align) {
      return '<hh:paraPr id="' + id + '" tabPrIDRef="0" condense="0" fontLineHeight="0" snapToGrid="1" suppressLineNumbers="0" checked="0">' +
        '<hh:align horizontal="' + align + '" vertical="BASELINE"/>' +
        '<hh:heading type="NONE" idRef="0" level="0"/>' +
        '<hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="KEEP_WORD" widowOrphan="0" keepWithNext="0" keepLines="0" pageBreakBefore="0" lineWrap="BREAK"/>' +
        '<hh:autoSpacing eAsianEng="0" eAsianNum="0"/>' +
        '<hp:switch>' +
        '<hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar">' +
        '<hh:margin><hc:intent value="0" unit="HWPUNIT"/><hc:left value="0" unit="HWPUNIT"/><hc:right value="0" unit="HWPUNIT"/><hc:prev value="0" unit="HWPUNIT"/><hc:next value="0" unit="HWPUNIT"/></hh:margin>' +
        '<hh:lineSpacing type="PERCENT" value="150" unit="HWPUNIT"/>' +
        '</hp:case>' +
        '<hp:default>' +
        '<hh:margin><hc:intent value="0" unit="HWPUNIT"/><hc:left value="0" unit="HWPUNIT"/><hc:right value="0" unit="HWPUNIT"/><hc:prev value="0" unit="HWPUNIT"/><hc:next value="0" unit="HWPUNIT"/></hh:margin>' +
        '<hh:lineSpacing type="PERCENT" value="150" unit="HWPUNIT"/>' +
        '</hp:default>' +
        '</hp:switch>' +
        '<hh:border borderFillIDRef="1" offsetLeft="0" offsetRight="0" offsetTop="0" offsetBottom="0" connect="0" ignoreMargin="0"/>' +
        '</hh:paraPr>';
    }

    var numberingsXml = '<hh:numberings itemCnt="1"><hh:numbering id="1" start="0">' +
      '<hh:paraHead start="1" level="1" align="LEFT" useInstWidth="1" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT" charPrIDRef="4294967295" checkable="0">^1.</hh:paraHead>' +
      '</hh:numbering></hh:numberings>';

    return '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>' +
      '<hh:head ' + ALL_NS + ' version="1.4" secCnt="1">' +
      '<hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/>' +
      '<hh:refList>' +
      fontFacesXml +
      '<hh:borderFills itemCnt="3">' +
      '<hh:borderFill id="1" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0"><hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/><hh:leftBorder type="NONE" width="0.1 mm" color="#000000"/><hh:rightBorder type="NONE" width="0.1 mm" color="#000000"/><hh:topBorder type="NONE" width="0.1 mm" color="#000000"/><hh:bottomBorder type="NONE" width="0.1 mm" color="#000000"/><hh:diagonal type="SOLID" width="0.1 mm" color="#000000"/></hh:borderFill>' +
      '<hh:borderFill id="2" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">' +
      '<hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/>' +
      '<hh:leftBorder type="SOLID" width="0.12 mm" color="#000000"/><hh:rightBorder type="SOLID" width="0.12 mm" color="#000000"/><hh:topBorder type="SOLID" width="0.12 mm" color="#000000"/><hh:bottomBorder type="SOLID" width="0.12 mm" color="#000000"/>' +
      '<hh:diagonal type="SOLID" width="0.1 mm" color="#000000"/>' +
      '</hh:borderFill>' +
      '<hh:borderFill id="3" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">' +
      '<hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/>' +
      '<hh:leftBorder type="SOLID" width="0.12 mm" color="#000000"/><hh:rightBorder type="SOLID" width="0.12 mm" color="#000000"/><hh:topBorder type="SOLID" width="0.12 mm" color="#000000"/><hh:bottomBorder type="SOLID" width="0.12 mm" color="#000000"/>' +
      '<hh:diagonal type="SOLID" width="0.1 mm" color="#000000"/>' +
      '<hh:fillBrush><hc:winBrush faceColor="#EDF2F7" hatchColor="#999999" alpha="0"/></hh:fillBrush>' +
      '</hh:borderFill>' +
      '</hh:borderFills>' +
      '<hh:charProperties itemCnt="3">' +
      '<hh:charPr id="0" height="1000" textColor="#000000" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1">' + charPrCommon + charPrTail + '</hh:charPr>' +
      '<hh:charPr id="1" height="1000" textColor="#000000" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1">' + charPrCommon + '<hh:bold/>' + charPrTail + '</hh:charPr>' +
      '<hh:charPr id="2" height="1600" textColor="#000000" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1">' + charPrCommon + '<hh:bold/>' + charPrTail + '</hh:charPr>' +
      '</hh:charProperties>' +
      '<hh:tabProperties itemCnt="1"><hh:tabPr id="0" autoTabLeft="0" autoTabRight="0"/></hh:tabProperties>' +
      numberingsXml +
      '<hh:paraProperties itemCnt="3">' +
      makeParaPr(0, 'LEFT') +
      makeParaPr(1, 'CENTER') +
      makeParaPr(2, 'RIGHT') +
      '</hh:paraProperties>' +
      '<hh:styles itemCnt="1"><hh:style id="0" type="PARA" name="바탕글" engName="Normal" paraPrIDRef="0" charPrIDRef="0" nextStyleIDRef="0" langID="1042" lockForm="0"/></hh:styles>' +
      '</hh:refList>' +
      '<hh:compatibleDocument targetProgram="HWP201X"><hh:layoutCompatibility/></hh:compatibleDocument>' +
      '<hh:docOption><hh:linkinfo path="" pageInherit="0" footnoteInherit="0"/></hh:docOption>' +
      '<hh:trackchageConfig flags="56"/>' +
      '</hh:head>';
  }

  function buildHwpxBytes(docData) {
    var versionXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>' +
      '<hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="1" buildNumber="0" os="1" xmlVersion="1.4" application="Hancom Office Hangul" appVersion="12, 0, 0, 0"/>';

    var settingsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>' +
      '<ha:HWPApplicationSetting xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0">' +
      '<ha:CaretPosition listIDRef="0" paraIDRef="0" pos="0"/>' +
      '</ha:HWPApplicationSetting>';

    var containerXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>' +
      '<ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf">' +
      '<ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles>' +
      '</ocf:container>';

    var manifestXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>' +
      '<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>';

    var containerRdf = '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>' +
      '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
      '<rdf:Description rdf:about=""><ns0:hasPart xmlns:ns0="http://www.hancom.co.kr/hwpml/2016/meta/pkg#" rdf:resource="Contents/header.xml"/></rdf:Description>' +
      '<rdf:Description rdf:about="Contents/header.xml"><rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2016/meta/pkg#HeaderFile"/></rdf:Description>' +
      '<rdf:Description rdf:about=""><ns0:hasPart xmlns:ns0="http://www.hancom.co.kr/hwpml/2016/meta/pkg#" rdf:resource="Contents/section0.xml"/></rdf:Description>' +
      '<rdf:Description rdf:about="Contents/section0.xml"><rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2016/meta/pkg#SectionFile"/></rdf:Description>' +
      '<rdf:Description rdf:about=""><rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2016/meta/pkg#Document"/></rdf:Description>' +
      '</rdf:RDF>';

    var contentHpf = '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>' +
      '<opf:package ' + ALL_NS + ' version="" unique-identifier="" id="">' +
      '<opf:metadata><opf:title>' + escXml(docData.title || '결보강 계획서') + '</opf:title><opf:language>ko</opf:language></opf:metadata>' +
      '<opf:manifest>' +
      '<opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>' +
      '<opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/>' +
      '<opf:item id="settings" href="settings.xml" media-type="application/xml"/>' +
      '</opf:manifest>' +
      '<opf:spine><opf:itemref idref="header" linear="yes"/><opf:itemref idref="section0" linear="yes"/></opf:spine>' +
      '</opf:package>';

    var prvText = (docData.title || '문서') + '\r\n' + (docData.schoolName || '') + ' ' + (docData.docDate || '');

    return buildStoreZip([
      { name: 'mimetype', content: 'application/hwp+zip' },
      { name: 'version.xml', content: versionXml },
      { name: 'Contents/header.xml', content: buildHeaderXml() },
      { name: 'Contents/section0.xml', content: buildSectionXml(docData) },
      { name: 'Preview/PrvText.txt', content: prvText },
      { name: 'META-INF/container.rdf', content: containerRdf },
      { name: 'Contents/content.hpf', content: contentHpf },
      { name: 'META-INF/container.xml', content: containerXml },
      { name: 'META-INF/manifest.xml', content: manifestXml },
      { name: 'settings.xml', content: settingsXml }
    ]);
  }

  function buildHwpxBlob(docData) {
    return new Blob([buildHwpxBytes(docData)], { type: 'application/hwp+zip' });
  }

  /**
   * 한컴오피스 한글 / MS Word 전 버전 100% 호환 문서(.doc) 생성
   * - 한글에서 열기 시 표·결재란·글꼴이 깨짐 없이 그대로 열리며 즉시 .hwp/.hwpx로 저장 가능
   */
  function buildCompatibleDocHtml(docData) {
    var title = docData.title || '결·보강 및 수업교체 계획서';
    var schoolName = docData.schoolName || '한빛중학교';
    var docDate = docData.docDate || new Date().toISOString().slice(0, 10);
    var drafter = docData.drafter || '일과계 담당';
    var approvalLine = (docData.approvalLine && docData.approvalLine.length) ? docData.approvalLine : ['담당', '교무부장', '교감', '교장'];
    var rows = docData.rows || [];
    var note = docData.note || '';

    var headers = docData.customHeaders || ['구분', '원수업 일시', '변경 일시', '학급', '원수업(교사)', '변경수업(교사)', '사유'];
    var bodyRows = docData.customRows || rows.map(function (r) {
      return [r.typeLabel, r.origTime, r.newTime, r.classId, r.origInfo, r.newInfo, r.reason];
    });

    return '\uFEFF<!DOCTYPE html><html lang="ko"><head><meta charset="UTF-8"><style>' +
      '@page { size: A4; margin: 18mm; }' +
      'body { font-family: "맑은 고딕", "함초롬돋움", sans-serif; font-size: 10pt; color: #000; }' +
      'h1 { text-align: center; font-size: 16pt; margin: 0 0 10px; }' +
      '.meta { text-align: right; font-size: 9.5pt; margin-bottom: 10px; }' +
      'table { border-collapse: collapse; width: 100%; margin-bottom: 14px; }' +
      'th, td { border: 1px solid #000; padding: 6px 8px; text-align: center; }' +
      'th { background: #edf2f7; font-weight: bold; }' +
      '.approval { width: 320px; margin-left: auto; }' +
      '.approval td { height: 48px; }' +
      '</style></head><body>' +
      '<h1>' + escXml(title) + '</h1>' +
      '<div class="meta">학교명: ' + escXml(schoolName) + ' | 작성일: ' + escXml(docDate) + ' | 작성자: ' + escXml(drafter) + '</div>' +
      '<table class="approval"><tr>' + approvalLine.map(function (r) { return '<th>' + escXml(r) + '</th>'; }).join('') + '</tr>' +
      '<tr>' + approvalLine.map(function () { return '<td></td>'; }).join('') + '</tr></table>' +
      '<table><thead><tr>' + headers.map(function (h) { return '<th>' + escXml(h) + '</th>'; }).join('') + '</tr></thead>' +
      '<tbody>' + bodyRows.map(function (r) {
        return '<tr>' + r.map(function (v) { return '<td>' + escXml(v) + '</td>'; }).join('') + '</tr>';
      }).join('') + '</tbody></table>' +
      '<p>※ 특이사항 / 비고: ' + escXml(note) + '</p>' +
      '</body></html>';
  }

  function buildCompatibleDocBlob(docData) {
    return new Blob([buildCompatibleDocHtml(docData)], { type: 'application/msword;charset=utf-8' });
  }

  return {
    buildHwpxBytes: buildHwpxBytes,
    buildHwpxBlob: buildHwpxBlob,
    buildCompatibleDocHtml: buildCompatibleDocHtml,
    buildCompatibleDocBlob: buildCompatibleDocBlob
  };
}));
