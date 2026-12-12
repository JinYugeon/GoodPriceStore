const http = require('http');
const fs = require('fs');
const path = require('path');
const {
  formatServiceKey,
  parsePublicApiPayload,
  fetchAllGoodPriceStores,
} = require('./lib/goodPriceApi');

const PUBLIC_DIR = path.join(__dirname, 'public');
const ENV_PATH = path.join(__dirname, '.env');
const CACHE_TTL_MS = 5 * 60 * 1000;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

const storeCache = {
  data: null,
  fetchedAt: 0,
};

/**
 * .env 파일을 읽어 process.env에 반영합니다. (외부 패키지 없이 동작)
 */
function loadEnvFile(envFilePath = ENV_PATH) {
  if (!fs.existsSync(envFilePath)) {
    return;
  }

  const content = fs.readFileSync(envFilePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const eqIndex = line.indexOf('=');
    if (eqIndex === -1) continue;

    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/**
 * public 폴더의 정적 파일을 안전하게 반환합니다.
 */
function serveStaticFile(reqPath, res) {
  const cleanPath = reqPath === '/' ? '/index.html' : reqPath;
  const resolvedPath = path.normalize(path.join(PUBLIC_DIR, cleanPath));

  if (!resolvedPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('접근이 허용되지 않은 경로입니다.');
    return;
  }

  fs.readFile(resolvedPath, (err, content) => {
    if (err) {
      if (err.code === 'ENOENT') {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('요청하신 파일을 찾을 수 없습니다.');
        return;
      }
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('파일을 읽는 중 오류가 발생했습니다.');
      return;
    }

    const ext = path.extname(resolvedPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    });
    res.end(content);
  });
}

function createAppServer() {
  return http.createServer(async (req, res) => {
    const requestUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = requestUrl.pathname;

    if (req.method === 'GET' && pathname === '/api/config') {
      const hasDataGoKrKey = Boolean(String(process.env.DATA_GO_KR_SERVICE_KEY || '').trim());

      sendJson(res, 200, {
        mapProvider: 'leaflet',
        hasDataGoKrKey,
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/stores') {
      const serviceKey = String(process.env.DATA_GO_KR_SERVICE_KEY || '').trim();
      const forceRefresh = requestUrl.searchParams.get('refresh') === '1';
      const bsshNm = String(requestUrl.searchParams.get('bsshNm') || '').trim();

      if (!serviceKey) {
        sendJson(res, 200, {
          ok: false,
          mode: 'test',
          reason: 'MISSING_API_KEY',
          message:
            '공공데이터포털 인증키(DATA_GO_KR_SERVICE_KEY)가 아직 설정되지 않아 테스트 데이터를 표시합니다.',
        });
        return;
      }

      if (!bsshNm && !forceRefresh && storeCache.data && Date.now() - storeCache.fetchedAt < CACHE_TTL_MS) {
        sendJson(res, 200, {
          ok: true,
          mode: 'live',
          cached: true,
          fetchedAt: new Date(storeCache.fetchedAt).toISOString(),
          totalCount: storeCache.data.totalCount,
          items: storeCache.data.items,
        });
        return;
      }

      try {
        const result = await fetchAllGoodPriceStores({ serviceKey, bsshNm });
        if (!bsshNm) {
          storeCache.data = result;
          storeCache.fetchedAt = Date.now();
        }

        sendJson(res, 200, {
          ok: true,
          mode: 'live',
          cached: false,
          fetchedAt: new Date().toISOString(),
          totalCount: result.totalCount,
          items: result.items,
        });
      } catch (err) {
        sendJson(res, 200, {
          ok: false,
          mode: 'error',
          reason: err.apiCode || 'FETCH_ERROR',
          message: err.message || '공공데이터 API를 불러오지 못했습니다.',
          detail: err.detail || '',
        });
      }
      return;
    }

    if (req.method === 'GET') {
      serveStaticFile(pathname, res);
      return;
    }

    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('지원하지 않는 HTTP 메서드입니다.');
  });
}

if (require.main === module) {
  loadEnvFile();
  const port = Number(process.env.PORT) || 3000;
  const server = createAppServer();

  server.listen(port, () => {
    console.log('====================================================');
    console.log(`제주시 착한가격업소 지도 서버가 시작되었습니다.`);
    console.log(`브라우저 접속 주소: http://localhost:${port}`);
    console.log(
      `공공데이터 API 키: ${process.env.DATA_GO_KR_SERVICE_KEY ? '설정됨' : '미설정 (테스트 데이터 모드)'}`
    );
    console.log('지도 엔진: Leaflet + OpenStreetMap (별도 지도 API 키 불필요)');
    console.log('종료하려면 Ctrl + C 를 누르세요.');
    console.log('====================================================');
  });
}

module.exports = {
  createAppServer,
  formatServiceKey,
  parsePublicApiPayload,
  loadEnvFile,
};
