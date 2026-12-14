/**
 * src/config.js
 * 환경 설정 (GitHub Pages 정적 배포 시 API_URL과 CLIENT_ID를 실제 값으로 교체)
 */
(function (root) {
  root.TIMETABLE_CONFIG = {
    // 'demo': 브라우저 로컬 스토리지 DemoServer 사용 (즉시 실행/테스트용)
    // 'real': Google Apps Script 백엔드 + GIS OAuth 사용
    MODE: 'demo',
    API_URL: 'https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec',
    CLIENT_ID: 'YOUR_GOOGLE_OAUTH_CLIENT_ID.apps.googleusercontent.com',
    SNAPSHOT_URL: './public_timetable.json',
    SCHOOL_NAME: '한빛중학교'
  };
}(typeof globalThis !== 'undefined' ? globalThis : this));
