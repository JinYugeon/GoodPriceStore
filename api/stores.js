const { fetchAllGoodPriceStores } = require('../lib/goodPriceApi');

function sendJson(res, payload, cacheControl = 'no-store') {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', cacheControl);
  res.statusCode = 200;
  res.end(JSON.stringify(payload));
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.statusCode = 405;
    res.end('지원하지 않는 HTTP 메서드입니다.');
    return;
  }

  const serviceKey = String(process.env.DATA_GO_KR_SERVICE_KEY || '').trim();
  const requestUrl = new URL(req.url || '/', `https://${req.headers.host || 'localhost'}`);
  const forceRefresh = requestUrl.searchParams.get('refresh') === '1';
  const bsshNm = String(requestUrl.searchParams.get('bsshNm') || '').trim();

  if (!serviceKey) {
    sendJson(res, {
      ok: false,
      mode: 'test',
      reason: 'MISSING_API_KEY',
      message:
        '공공데이터포털 인증키(DATA_GO_KR_SERVICE_KEY)가 아직 설정되지 않아 테스트 데이터를 표시합니다.',
    });
    return;
  }

  try {
    const result = await fetchAllGoodPriceStores({ serviceKey, bsshNm });
    const cacheHeader =
      !bsshNm && !forceRefresh
        ? 'public, s-maxage=300, stale-while-revalidate=600'
        : 'no-store';

    sendJson(
      res,
      {
        ok: true,
        mode: 'live',
        cached: false,
        fetchedAt: new Date().toISOString(),
        totalCount: result.totalCount,
        items: result.items,
      },
      cacheHeader
    );
  } catch (err) {
    sendJson(res, {
      ok: false,
      mode: 'error',
      reason: err.apiCode || 'FETCH_ERROR',
      message: err.message || '공공데이터 API를 불러오지 못했습니다.',
      detail: err.detail || '',
    });
  }
};
