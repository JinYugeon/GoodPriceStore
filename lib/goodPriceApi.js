const https = require('https');

const API_BASE_URL = 'https://apis.data.go.kr/6510000/goodPriceStoreService';
const API_OPERATION = 'getGoodPirceStoreList';

const API_ERROR_MESSAGES = {
  '11': '필수 요청 파라미터가 누락되었습니다.',
  '20': '공공데이터 API 서비스 접근이 거부되었습니다. 활용신청 승인 상태를 확인해 주세요.',
  '22': '일일 요청 트래픽 제한을 초과했습니다. 잠시 후 다시 시도해 주세요.',
  '23': '초당 서비스 요청 제한을 초과했습니다. 잠시 후 다시 시도해 주세요.',
  '30': '등록되지 않은 공공데이터포털 인증키입니다. DATA_GO_KR_SERVICE_KEY를 확인해 주세요.',
  '31': '공공데이터포털 인증키의 활용기간이 만료되었습니다.',
  '32': '등록되지 않은 IP 또는 도메인에서의 요청입니다.',
  '33': '잘못된 인증키(INVALID_CERT_KEY_ERROR)입니다. Encoding/Decoding 키를 확인해 주세요.',
};

/**
 * 공공데이터포털 인증키의 이중 인코딩을 방지합니다.
 * - 이미 %XX 형태로 인코딩된 키(Encoding 키)는 그대로 사용
 * - 원본 키(Decoding 키)는 encodeURIComponent로 안전하게 인코딩
 */
function formatServiceKey(rawKey) {
  const trimmed = String(rawKey || '').trim();
  if (!trimmed) return '';
  if (/%[0-9A-Fa-f]{2}/.test(trimmed)) {
    return trimmed;
  }
  return encodeURIComponent(trimmed);
}

/**
 * HTTPS GET 요청을 Promise로 감쌉니다.
 */
function fetchUrlText(targetUrl, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      targetUrl,
      {
        headers: {
          Accept: 'application/json, text/plain, */*',
          'User-Agent': 'JejuGoodPriceStoreApp/1.0',
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode || 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('공공데이터 API 응답 시간이 초과되었습니다(10초).'));
    });

    req.on('error', (err) => reject(err));
  });
}

function extractXmlTag(xmlText, tagName) {
  const regex = new RegExp(`<${tagName}>([\\s\\S]*?)</${tagName}>`, 'i');
  const match = xmlText.match(regex);
  return match ? match[1].trim() : '';
}

/**
 * 공공데이터 API 응답(JSON 또는 XML 오류)을 표준 형태로 파싱합니다.
 */
function parsePublicApiPayload(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    throw new Error('공공데이터 API로부터 빈 응답을 받았습니다.');
  }

  if (trimmed.startsWith('<')) {
    const reasonCode = extractXmlTag(trimmed, 'returnReasonCode') || extractXmlTag(trimmed, 'resultCode');
    const authMsg = extractXmlTag(trimmed, 'returnAuthMsg') || extractXmlTag(trimmed, 'resultMsg');
    const errMsg = extractXmlTag(trimmed, 'errMsg');
    const friendly =
      API_ERROR_MESSAGES[reasonCode] ||
      authMsg ||
      errMsg ||
      '공공데이터 API가 JSON 대신 XML 오류를 반환했습니다.';

    const error = new Error(friendly);
    error.apiCode = reasonCode || 'XML_ERROR';
    error.detail = [authMsg, errMsg].filter(Boolean).join(' / ');
    throw error;
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error('공공데이터 API 응답을 JSON으로 해석하지 못했습니다.');
  }

  // 공공데이터포털 게이트웨이는 오류 시 JSON 형태의 OpenAPI_ServiceResponse를 반환할 수도 있음
  if (parsed && parsed.OpenAPI_ServiceResponse && parsed.OpenAPI_ServiceResponse.cmmMsgHeader) {
    const cmm = parsed.OpenAPI_ServiceResponse.cmmMsgHeader;
    const reasonCode = String(cmm.returnReasonCode ?? '').trim();
    const authMsg = String(cmm.returnAuthMsg ?? '').trim();
    const errMsg = String(cmm.errMsg ?? '').trim();
    const friendly =
      API_ERROR_MESSAGES[reasonCode] ||
      authMsg ||
      errMsg ||
      '공공데이터 API 게이트웨이 오류가 발생했습니다.';
    const error = new Error(friendly);
    error.apiCode = reasonCode || 'GATEWAY_ERROR';
    error.detail = [authMsg, errMsg].filter(Boolean).join(' / ');
    throw error;
  }

  // 공식 명세는 { header, body } 형태이지만, 게이트웨이 버전에 따라 { response: { header, body } }도 지원
  const root = parsed && parsed.response ? parsed.response : parsed;
  const header = root?.header || {};
  const body = root?.body || {};

  const resultCode = String(header.resultCode ?? '').trim();
  const resultMsg = String(header.resultMsg ?? '').trim();

  if (resultCode !== '00') {
    const friendly =
      API_ERROR_MESSAGES[resultCode] ||
      `공공데이터 API 오류가 발생했습니다. (코드: ${resultCode || '알 수 없음'})`;
    const error = new Error(friendly);
    error.apiCode = resultCode || 'API_ERROR';
    error.detail = resultMsg;
    throw error;
  }

  const rawItemsContainer = body.items;
  let rawItemList = [];

  if (Array.isArray(rawItemsContainer)) {
    rawItemList = rawItemsContainer;
  } else if (rawItemsContainer && typeof rawItemsContainer === 'object') {
    const itemField = rawItemsContainer.item;
    if (Array.isArray(itemField)) {
      rawItemList = itemField;
    } else if (itemField && typeof itemField === 'object') {
      rawItemList = [itemField];
    }
  }

  return {
    header: { resultCode, resultMsg },
    pageNo: Number(body.pageNo) || 1,
    numOfRows: Number(body.numOfRows) || rawItemList.length,
    totalCount: Number(body.totalCount) || rawItemList.length,
    items: rawItemList,
  };
}

/**
 * 공공데이터포털에서 제주시 착한가격업소 전체 목록을 조회합니다.
 */
async function fetchAllGoodPriceStores({ serviceKey, bsshNm = '' }) {
  const encodedKey = formatServiceKey(serviceKey);
  const pageSize = 1000;
  const maxPages = 50;
  const allItems = [];

  const buildPageUrl = (pageNo) => {
    const queryParts = [
      `serviceKey=${encodedKey}`,
      `pageNo=${encodeURIComponent(String(pageNo))}`,
      `numOfRows=${encodeURIComponent(String(pageSize))}`,
    ];
    if (bsshNm) {
      queryParts.push(`bsshNm=${encodeURIComponent(bsshNm)}`);
    }
    return `${API_BASE_URL}/${API_OPERATION}?${queryParts.join('&')}`;
  };

  const firstRes = await fetchUrlText(buildPageUrl(1));
  if (firstRes.statusCode >= 400) {
    try {
      parsePublicApiPayload(firstRes.body);
    } catch (parsedErr) {
      throw parsedErr;
    }
    throw new Error(`공공데이터 API 서버 HTTP 오류 (${firstRes.statusCode})`);
  }

  const firstPage = parsePublicApiPayload(firstRes.body);
  allItems.push(...firstPage.items);

  const totalCount = firstPage.totalCount;
  const effectivePageSize = Math.max(firstPage.items.length, firstPage.numOfRows || pageSize);

  if (totalCount > allItems.length && effectivePageSize > 0) {
    const totalPages = Math.min(Math.ceil(totalCount / effectivePageSize), maxPages);
    for (let page = 2; page <= totalPages; page += 1) {
      // 공공데이터포털 초당 요청 제한(HTTP 429)을 피하기 위해 페이지 간 짧은 대기 적용
      await new Promise((resolve) => setTimeout(resolve, 350));
      const nextRes = await fetchUrlText(buildPageUrl(page));
      const nextPage = parsePublicApiPayload(nextRes.body);
      if (nextPage.items.length === 0) break;
      allItems.push(...nextPage.items);
    }
  }

  return {
    totalCount,
    items: allItems,
  };
}

module.exports = {
  formatServiceKey,
  parsePublicApiPayload,
  fetchAllGoodPriceStores,
};
