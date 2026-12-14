/**
 * src/config.js
 * 환경 설정 (GitHub Pages 정적 배포 시 API_URL과 CLIENT_ID를 실제 값으로 교체)
 */
(function (root) {
  root.TIMETABLE_CONFIG = {
    // 'demo': 브라우저 로컬 스토리지 DemoServer 사용 (즉시 실행/테스트용)
    // 'real': Google Apps Script 백엔드 + GIS OAuth 사용
    MODE: 'real',
    API_URL: 'https://script.google.com/macros/s/AKfycbyZc9HnN1FyHyfbpjmWmA32Fc0_bLuaan1dKRsoSMiuH_akO6IuNXd3MYV21UYrmXs-/exec',
    CLIENT_ID: '1009696664217-e9st34kp8aatpchj0rj5v3uuvd7agbtm.apps.googleusercontent.com',
    SNAPSHOT_URL: '',
    SCHOOL_NAME: '서산명지중학교'
  };
}(typeof globalThis !== 'undefined' ? globalThis : this));
