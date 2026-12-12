module.exports = function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.statusCode = 405;
    res.end('지원하지 않는 HTTP 메서드입니다.');
    return;
  }

  const hasDataGoKrKey = Boolean(String(process.env.DATA_GO_KR_SERVICE_KEY || '').trim());

  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.statusCode = 200;
  res.end(
    JSON.stringify({
      mapProvider: 'leaflet',
      hasDataGoKrKey,
    })
  );
};
