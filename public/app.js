(() => {
  'use strict';

  // 제주시 중심 기본 좌표 (제주시청 인근)
  const JEJU_CITY_CENTER = { lat: 33.4996213, lng: 126.5311884 };
  const DEFAULT_ZOOM = 12;
  const CLUSTER_ZOOM_THRESHOLD = 14;
  const CLUSTER_MIN_MARKERS = 30;
  const MAX_COMPARE_STORES = 4;

  const state = {
    rawTotalCount: 0,
    allStores: [],
    filteredStores: [],
    selectedStoreId: null,
    selectedCategory: '전체',
    searchQuery: '',
    onlyWithCoords: false,
    sortBy: 'default',
    dataMode: 'loading', // 'live' | 'test' | 'error'
    compareIds: [],
    config: {
      mapProvider: 'leaflet',
      hasDataGoKrKey: false,
    },
    mapReady: false,
    mapError: '',
    map: null,
    infoWindow: null,
    storeMarkers: new Map(),
    clusterMarkers: [],
    myLocationMarker: null,
    mobileView: 'split',
    toastTimer: null,
  };

  const dom = {
    dataModeBadge: document.getElementById('dataModeBadge'),
    testDataBanner: document.getElementById('testDataBanner'),
    apiErrorBanner: document.getElementById('apiErrorBanner'),
    apiErrorText: document.getElementById('apiErrorText'),
    apiErrorDetail: document.getElementById('apiErrorDetail'),
    searchInput: document.getElementById('searchInput'),
    searchClearBtn: document.getElementById('searchClearBtn'),
    onlyWithCoordsCheckbox: document.getElementById('onlyWithCoordsCheckbox'),
    sortSelect: document.getElementById('sortSelect'),
    categoryFilters: document.getElementById('categoryFilters'),
    resultCountText: document.getElementById('resultCountText'),
    rawIndustriesNote: document.getElementById('rawIndustriesNote'),
    workspaceGrid: document.getElementById('workspaceGrid'),
    storeListPanel: document.getElementById('storeListPanel'),
    loadingState: document.getElementById('loadingState'),
    emptyState: document.getElementById('emptyState'),
    emptyStateTitle: document.getElementById('emptyStateTitle'),
    emptyStateDesc: document.getElementById('emptyStateDesc'),
    storeList: document.getElementById('storeList'),
    leafletMap: document.getElementById('leafletMap'),
    mapControls: document.getElementById('mapControls'),
    mapNoticeToast: document.getElementById('mapNoticeToast'),
    mapFallback: document.getElementById('mapFallback'),
    mapFallbackBadge: document.getElementById('mapFallbackBadge'),
    mapFallbackTitle: document.getElementById('mapFallbackTitle'),
    mapFallbackDesc: document.getElementById('mapFallbackDesc'),
    selectedWithoutMapBox: document.getElementById('selectedWithoutMapBox'),
    compareCountBadge: document.getElementById('compareCountBadge'),
    compareModal: document.getElementById('compareModal'),
    compareModalBody: document.getElementById('compareModalBody'),
    guideModal: document.getElementById('guideModal'),
  };

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normalizeTextForSearch(value) {
    return String(value ?? '')
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase();
  }

  /**
   * 실제 API의 indutyNm(업종명)을 기본 필터 분류로 매핑합니다.
   * 원본 indutyNm은 별도로 보존하여 화면에 있는 그대로 표시합니다.
   */
  function classifyIndustry(rawIndustry) {
    const text = normalizeTextForSearch(rawIndustry);
    if (!text) return '기타 업종';

    if (/비요식|비요/.test(text)) {
      return '기타 업종';
    }

    if (
      /요식|음식|식당|외식|한식|중식|일식|양식|분식|카페|커피|제과|빵|치킨|피자|국수|고기|횟집|일반음식|휴게음식|단란|주점|백반/.test(
        text
      )
    ) {
      return '음식점';
    }

    if (/이미용|미용|이용|헤어|이발|뷰티/.test(text)) {
      return '이미용업';
    }

    if (/세탁|크리닝|클리닝|빨래/.test(text)) {
      return '세탁업';
    }

    return '기타 업종';
  }

  /**
   * 위도·경도 좌표를 검증하고, 필요 시 위경도 뒤바뀜 여부를 보정합니다.
   */
  function parseCoordinates(rawLat, rawLng) {
    const latStr = String(rawLat ?? '').trim();
    const lngStr = String(rawLng ?? '').trim();
    if (!latStr || !lngStr) {
      return { lat: null, lng: null, hasValidCoords: false };
    }

    let lat = Number(latStr);
    let lng = Number(lngStr);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat === 0 || lng === 0) {
      return { lat: null, lng: null, hasValidCoords: false };
    }

    // 공공데이터에서 간혹 위도/경도가 뒤바뀐 경우(126.x, 33.x) 보정
    if (lat >= 120 && lat <= 135 && lng >= 30 && lng <= 40) {
      const temp = lat;
      lat = lng;
      lng = temp;
    }

    const isKoreaRange = lat >= 32 && lat <= 39 && lng >= 124 && lng <= 132;
    if (!isKoreaRange) {
      return { lat: null, lng: null, hasValidCoords: false };
    }

    return { lat, lng, hasValidCoords: true };
  }

  /**
   * 품목 및 가격 문자열(prdlstCn)을 메뉴별 배열로 파싱합니다.
   */
  function parseMenuItems(rawMenuText) {
    const text = String(rawMenuText ?? '')
      .replace(/\u3000/g, ' ')
      .replace(/,\s*~/g, '~')
      .trim();
    if (!text) {
      return { items: [], minPrice: null };
    }

    const segments = text
      .split(/[/\n;|]+|,(?=\s*[^\d\s~])/)
      .map((part) => part.trim())
      .filter(Boolean);

    const parsedItems = [];
    let minPrice = null;

    for (const seg of segments) {
      // 예: "고기국수 7,000원", "염색25,000원", "주먹밥 2,000~2,500원", "염색 20,000원~30,000원", "펌 15,000원~"
      const rangeMatch = seg.match(
        /^(.+?)\s*[:(\-]?\s*(\d{1,3}(?:,\d{3})+|\d{3,7})\s*원?\s*~\s*(?:(\d{1,3}(?:,\d{3})+|\d{3,7})\s*원?)?$/
      );
      if (rangeMatch) {
        const name = rangeMatch[1].replace(/[(:]+$/, '').trim();
        const low = Number(rangeMatch[2].replace(/,/g, ''));
        const high = rangeMatch[3] ? Number(rangeMatch[3].replace(/,/g, '')) : null;
        if (name && Number.isFinite(low) && low > 0) {
          const priceText = high
            ? `${low.toLocaleString('ko-KR')}~${high.toLocaleString('ko-KR')}원`
            : `${low.toLocaleString('ko-KR')}원~`;
          parsedItems.push({ name, priceValue: low, priceText });
          if (minPrice === null || low < minPrice) minPrice = low;
          continue;
        }
      }

      const match = seg.match(/^(.+?)\s*[:(\-]?\s*(\d{1,3}(?:,\d{3})+|\d{3,7})\s*원?\)?$/);
      if (match) {
        const name = match[1].replace(/[(:]+$/, '').trim();
        const numeric = Number(match[2].replace(/,/g, ''));
        if (name && Number.isFinite(numeric) && numeric > 0) {
          parsedItems.push({
            name,
            priceValue: numeric,
            priceText: `${numeric.toLocaleString('ko-KR')}원`,
          });
          if (minPrice === null || numeric < minPrice) {
            minPrice = numeric;
          }
          continue;
        }
      }

      parsedItems.push({
        name: seg,
        priceValue: null,
        priceText: '',
      });
    }

    return { items: parsedItems, minPrice };
  }

  /**
   * 동일 업소(업소명+도로명주소)의 과거 연월 이력이 여러 건 있는 경우
   * 가장 최신 선정 연월(및 데이터코드) 기준으로 1건만 남깁니다.
   */
  function deduplicateLatestStores(rawItems) {
    const storeMap = new Map();

    const getRecencyScore = (item) => {
      const yr = Number(item?.slctnYr) || 0;
      const mm = Number(item?.slctnMm) || 0;
      const cd = Number(item?.dataCd) || 0;
      return yr * 100000000 + mm * 1000000 + cd;
    };

    for (let i = 0; i < rawItems.length; i += 1) {
      const item = rawItems[i];
      const nameKey = normalizeTextForSearch(item?.bsshNm);
      const addrKey = normalizeTextForSearch(item?.rnAdres);
      const key = `${nameKey}|${addrKey}` || `idx-${i}`;

      const prev = storeMap.get(key);
      if (!prev || getRecencyScore(item) >= getRecencyScore(prev)) {
        storeMap.set(key, item);
      }
    }

    return Array.from(storeMap.values());
  }

  /**
   * API 원본 레코드를 화면·지도용 표준 객체로 변환합니다.
   */
  function normalizeStore(raw, index) {
    const bsshNm = String(raw?.bsshNm ?? '').trim() || '업소명 미상';
    const indutyNm = String(raw?.indutyNm ?? '').trim() || '업종 미표기';
    const emdNm = String(raw?.emdNm ?? '').trim();
    const rnAdres = String(raw?.rnAdres ?? '').trim();
    const rawTel = String(raw?.bsshTelno ?? '').trim();
    const bsshTelno = rawTel === '-' || rawTel === '정보없음' ? '' : rawTel;
    const prdlstCn = String(raw?.prdlstCn ?? '')
      .replace(/\u3000/g, ' ')
      .trim();
    const rawEtc = String(raw?.etcCn ?? '').trim();
    const etcCn = rawEtc === '-' || rawEtc === '정보없음' ? '' : rawEtc;
    const slctnYr = String(raw?.slctnYr ?? '').trim();
    const slctnMm = String(raw?.slctnMm ?? '').trim();
    const dataCd = String(raw?.dataCd ?? '').trim();

    const coords = parseCoordinates(raw?.laCrdnt, raw?.loCrdnt);
    const menuInfo = parseMenuItems(prdlstCn);
    const categoryGroup = classifyIndustry(indutyNm);
    const fullAddress = [rnAdres, emdNm && !rnAdres.includes(emdNm) ? `(${emdNm})` : '']
      .filter(Boolean)
      .join(' ');

    const searchBlob = normalizeTextForSearch(
      [bsshNm, prdlstCn, rnAdres, emdNm, indutyNm, categoryGroup, etcCn].join(' ')
    );

    return {
      id: dataCd ? `${dataCd}-${index}` : `store-${index}-${bsshNm}`,
      dataCd,
      slctnYr,
      slctnMm,
      emdNm,
      bsshNm,
      indutyNm,
      categoryGroup,
      rnAdres,
      fullAddress: fullAddress || '주소 정보 없음',
      bsshTelno,
      prdlstCn,
      menuItems: menuInfo.items,
      minPrice: menuInfo.minPrice,
      etcCn,
      lat: coords.lat,
      lng: coords.lng,
      hasValidCoords: coords.hasValidCoords,
      searchBlob,
      searchBlobNoSpace: searchBlob.replace(/\s+/g, ''),
    };
  }

  function showToast(message) {
    if (state.toastTimer) {
      clearTimeout(state.toastTimer);
    }
    dom.mapNoticeToast.textContent = message;
    dom.mapNoticeToast.classList.remove('hidden');
    state.toastTimer = setTimeout(() => {
      dom.mapNoticeToast.classList.add('hidden');
    }, 3500);
  }

  function updateDataModeUI({ mode, message = '', detail = '' }) {
    state.dataMode = mode;
    dom.dataModeBadge.classList.remove('status-loading', 'status-live', 'status-test', 'status-error');

    if (mode === 'live') {
      dom.dataModeBadge.textContent = '실제 공공데이터';
      dom.dataModeBadge.classList.add('status-live');
      dom.testDataBanner.classList.add('hidden');
      dom.apiErrorBanner.classList.add('hidden');
    } else if (mode === 'test') {
      dom.dataModeBadge.textContent = '테스트 데이터 모드';
      dom.dataModeBadge.classList.add('status-test');
      dom.testDataBanner.classList.remove('hidden');
      dom.apiErrorBanner.classList.add('hidden');
    } else if (mode === 'error') {
      dom.dataModeBadge.textContent = 'API 연결 오류';
      dom.dataModeBadge.classList.add('status-error');
      dom.apiErrorText.textContent = message || '공공데이터 API를 불러오지 못했습니다.';
      dom.apiErrorDetail.textContent = detail ? `(${detail})` : '';
      dom.apiErrorBanner.classList.remove('hidden');
    } else {
      dom.dataModeBadge.textContent = '데이터 확인 중...';
      dom.dataModeBadge.classList.add('status-loading');
    }
  }

  function renderRawIndustriesSummary() {
    if (state.allStores.length === 0) {
      dom.rawIndustriesNote.classList.add('hidden');
      return;
    }

    const counts = new Map();
    for (const store of state.allStores) {
      counts.set(store.indutyNm, (counts.get(store.indutyNm) || 0) + 1);
    }

    const summary = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([name, count]) => `${name}(${count})`)
      .join(' · ');

    dom.rawIndustriesNote.textContent = `불러온 데이터의 실제 업종 항목: ${summary}`;
    dom.rawIndustriesNote.classList.remove('hidden');
  }

  function matchesSearch(store, normalizedQuery, noSpaceQuery) {
    if (!normalizedQuery) return true;
    return (
      store.searchBlob.includes(normalizedQuery) ||
      (noSpaceQuery && store.searchBlobNoSpace.includes(noSpaceQuery))
    );
  }

  function applyFiltersAndRender() {
    const normalizedQuery = normalizeTextForSearch(state.searchQuery);
    const noSpaceQuery = normalizedQuery.replace(/\s+/g, '');

    dom.searchClearBtn.classList.toggle('hidden', state.searchQuery.length === 0);

    // 1) 검색어 및 좌표 옵션이 반영된 목록으로 업종별 건수 계산
    const baseMatched = state.allStores.filter((store) => {
      if (state.onlyWithCoords && !store.hasValidCoords) return false;
      return matchesSearch(store, normalizedQuery, noSpaceQuery);
    });

    const categoryCounts = {
      전체: baseMatched.length,
      음식점: 0,
      이미용업: 0,
      세탁업: 0,
      '기타 업종': 0,
    };

    for (const store of baseMatched) {
      categoryCounts[store.categoryGroup] = (categoryCounts[store.categoryGroup] || 0) + 1;
    }

    dom.categoryFilters.querySelectorAll('.chip-btn').forEach((btn) => {
      const cat = btn.dataset.category;
      btn.classList.toggle('active', cat === state.selectedCategory);
      const countEl = btn.querySelector('.chip-count');
      if (countEl) {
        countEl.textContent = String(categoryCounts[cat] ?? 0);
      }
    });

    // 2) 업종 필터 적용 (검색어와 동시 적용)
    let filtered = baseMatched.filter((store) => {
      if (state.selectedCategory === '전체') return true;
      return store.categoryGroup === state.selectedCategory;
    });

    // 3) 정렬
    if (state.sortBy === 'name_asc') {
      filtered = [...filtered].sort((a, b) => a.bsshNm.localeCompare(b.bsshNm, 'ko'));
    } else if (state.sortBy === 'price_asc') {
      filtered = [...filtered].sort((a, b) => {
        if (a.minPrice === null && b.minPrice === null) return 0;
        if (a.minPrice === null) return 1;
        if (b.minPrice === null) return -1;
        return a.minPrice - b.minPrice;
      });
    }

    state.filteredStores = filtered;

    const withCoordsCount = filtered.filter((s) => s.hasValidCoords).length;
    const withoutCoordsCount = filtered.length - withCoordsCount;
    const dedupNote =
      state.rawTotalCount > state.allStores.length
        ? ` (과거 이력 중복 제외 · 원본 ${state.rawTotalCount}건)`
        : '';
    dom.resultCountText.textContent = `총 ${state.allStores.length}개 중 ${filtered.length}개 표시 (지도 ${withCoordsCount}개${
      withoutCoordsCount > 0 ? ` · 좌표 없음 ${withoutCoordsCount}개` : ''
    })${dedupNote}`;

    renderStoreList();
    syncMapMarkers();
  }

  function renderStoreList() {
    dom.loadingState.classList.add('hidden');

    if (state.filteredStores.length === 0) {
      dom.storeList.innerHTML = '';
      if (state.allStores.length === 0) {
        dom.emptyStateTitle.textContent = '표시할 착한가격업소 데이터가 없습니다.';
        dom.emptyStateDesc.textContent = '새로고침하거나 테스트 데이터 모드로 화면을 확인해 보세요.';
      } else {
        dom.emptyStateTitle.textContent = '검색·필터 조건에 맞는 업소가 없습니다.';
        dom.emptyStateDesc.textContent =
          state.selectedCategory !== '전체'
            ? `"${state.selectedCategory}" 분류에 해당하는 검색 결과가 없습니다. 전체 업종으로 바꾸거나 검색어를 지워 보세요.`
            : '다른 업소명, 메뉴명 또는 주소 키워드로 검색해 보세요.';
      }
      dom.emptyState.classList.remove('hidden');
      return;
    }

    dom.emptyState.classList.add('hidden');

    const fragment = document.createDocumentFragment();
    for (const store of state.filteredStores) {
      const li = document.createElement('li');
      const isSelected = store.id === state.selectedStoreId;
      const inCompare = state.compareIds.includes(store.id);

      li.className = `store-card${isSelected ? ' selected' : ''}`;
      li.dataset.storeId = store.id;
      li.tabIndex = 0;

      const selectedDateText =
        store.slctnYr && store.slctnMm
          ? `${store.slctnYr}.${store.slctnMm.padStart(2, '0')} 선정`
          : store.slctnYr
            ? `${store.slctnYr}년 선정`
            : '';

      const menuHtml =
        store.menuItems.length > 0
          ? `<div class="menu-chips">${store.menuItems
              .map(
                (item) =>
                  `<span class="menu-chip"><span>${escapeHtml(item.name)}</span>${
                    item.priceText
                      ? `<span class="menu-chip-price">${escapeHtml(item.priceText)}</span>`
                      : ''
                  }</span>`
              )
              .join('')}</div>`
          : `<div class="menu-raw">${escapeHtml(store.prdlstCn || '메뉴 및 가격 정보 없음')}</div>`;

      li.innerHTML = `
        <div class="card-top">
          <h3 class="store-name">${escapeHtml(store.bsshNm)}</h3>
          <div class="badge-row">
            <span class="industry-badge">${escapeHtml(store.indutyNm)}</span>
            ${selectedDateText ? `<span class="year-badge">${escapeHtml(selectedDateText)}</span>` : ''}
          </div>
        </div>
        ${
          !store.hasValidCoords
            ? '<span class="no-coord-badge">위치 좌표 없음 (지도 마커 미표시)</span>'
            : ''
        }
        <div class="card-info">
          <div class="info-line"><span>📍</span><span>${escapeHtml(store.fullAddress)}</span></div>
          ${
            store.bsshTelno
              ? `<div class="info-line"><span>📞</span><span>${escapeHtml(store.bsshTelno)}</span></div>`
              : ''
          }
        </div>
        <div class="menu-section">
          <div class="menu-label">주요 메뉴 · 가격</div>
          ${menuHtml}
        </div>
        ${store.etcCn ? `<div class="etc-note">💬 ${escapeHtml(store.etcCn)}</div>` : ''}
        <div class="card-actions">
          <button
            type="button"
            class="card-action-btn"
            data-action="focus-map"
            ${!store.hasValidCoords ? 'disabled title="좌표 정보가 없어 지도로 이동할 수 없습니다"' : ''}
          >
            ${store.hasValidCoords ? '지도에서 위치 보기' : '좌표 정보 없음'}
          </button>
          <button
            type="button"
            class="card-action-btn${inCompare ? ' in-compare' : ''}"
            data-action="toggle-compare"
          >
            ${inCompare ? '✓ 비교함 담김' : '+ 비교 담기'}
          </button>
        </div>
      `;

      li.addEventListener('click', (event) => {
        const actionBtn = event.target.closest('[data-action]');
        if (actionBtn) {
          event.stopPropagation();
          const action = actionBtn.dataset.action;
          if (action === 'toggle-compare') {
            toggleCompare(store.id);
          } else if (action === 'focus-map') {
            selectStore(store.id, { panMap: true, scrollList: false });
          }
          return;
        }
        selectStore(store.id, { panMap: true, scrollList: false });
      });

      li.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          selectStore(store.id, { panMap: true, scrollList: false });
        }
      });

      fragment.appendChild(li);
    }

    dom.storeList.innerHTML = '';
    dom.storeList.appendChild(fragment);
  }

  function updateSelectedCardHighlight({ scrollList = false } = {}) {
    dom.storeList.querySelectorAll('.store-card').forEach((card) => {
      const isSelected = card.dataset.storeId === state.selectedStoreId;
      card.classList.toggle('selected', isSelected);
      if (isSelected && scrollList) {
        card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
  }

  function renderSelectedPreviewInFallback(store) {
    if (!store) {
      dom.selectedWithoutMapBox.classList.add('hidden');
      return;
    }

    dom.selectedWithoutMapBox.innerHTML = `
      <strong>선택한 업소 미리보기:</strong> ${escapeHtml(store.bsshNm)} (${escapeHtml(store.indutyNm)})<br />
      <span>주소: ${escapeHtml(store.fullAddress)}</span><br />
      <span>메뉴·가격: ${escapeHtml(store.prdlstCn || '정보 없음')}</span>
    `;
    dom.selectedWithoutMapBox.classList.remove('hidden');
  }

  function buildInfoWindowHtml(store) {
    const telHtml = store.bsshTelno
      ? `<a class="info-window-tel" href="tel:${escapeHtml(store.bsshTelno.replace(/[^0-9+]/g, ''))}">${escapeHtml(
          store.bsshTelno
        )}</a>`
      : '전화번호 정보 없음';

    const selectedDateText =
      store.slctnYr && store.slctnMm
        ? `${store.slctnYr}년 ${store.slctnMm}월 선정`
        : store.slctnYr
          ? `${store.slctnYr}년 선정`
          : '';

    return `
      <div class="info-window">
        <div class="info-window-header">
          <h4 class="info-window-title">${escapeHtml(store.bsshNm)}</h4>
        </div>
        <div class="info-window-row"><strong>업종:</strong> ${escapeHtml(store.indutyNm)}${
          selectedDateText ? ` · ${escapeHtml(selectedDateText)}` : ''
        }</div>
        <div class="info-window-row"><strong>주소:</strong> ${escapeHtml(store.fullAddress)}</div>
        <div class="info-window-row"><strong>전화:</strong> ${telHtml}</div>
        <div class="info-window-menu">
          <strong>메뉴 · 가격</strong><br />
          ${escapeHtml(store.prdlstCn || '등록된 메뉴 정보 없음')}
        </div>
        ${store.etcCn ? `<div class="info-window-row" style="margin-top:6px;"><strong>참고:</strong> ${escapeHtml(store.etcCn)}</div>` : ''}
      </div>
    `;
  }

  function createLeafletStoreIcon(store, isSelected) {
    const bg = isSelected ? '#ea580c' : '#0f766e';
    const scale = isSelected ? 'transform:scale(1.1);' : '';
    const shortName = escapeHtml(store.bsshNm.replace(/^\[테스트\]\s*/, '').slice(0, 8));

    return L.divIcon({
      className: 'custom-store-div-icon',
      html: `
        <div style="display:inline-flex;flex-direction:column;align-items:center;${scale}cursor:pointer;transform:translate(-50%,-100%);">
          <div style="background:${bg};color:#fff;padding:4px 8px;border-radius:999px;font-size:12px;font-weight:700;white-space:nowrap;box-shadow:0 3px 8px rgba(0,0,0,0.22);border:2px solid #fff;">
            ${shortName}
          </div>
          <div style="width:0;height:0;border-left:6px solid transparent;border-right:6px solid transparent;border-top:7px solid ${bg};margin-top:-1px;"></div>
        </div>
      `,
      iconSize: [0, 0],
      iconAnchor: [0, 0],
    });
  }

  function createLeafletClusterIcon(count) {
    return L.divIcon({
      className: 'custom-cluster-div-icon',
      html: `
        <div style="width:38px;height:38px;border-radius:50%;background:rgba(15,118,110,0.92);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:13px;border:3px solid #fff;box-shadow:0 4px 10px rgba(0,0,0,0.25);cursor:pointer;">
          ${count}
        </div>
      `,
      iconSize: [38, 38],
      iconAnchor: [19, 19],
    });
  }

  function clearClusterMarkers() {
    for (const marker of state.clusterMarkers) {
      marker.remove();
    }
    state.clusterMarkers = [];
  }

  /**
   * 업소 데이터가 바뀔 때 Leaflet 마커 객체를 한 번만 생성해 재사용합니다(성능 최적화).
   */
  function rebuildStoreMarkers() {
    for (const marker of state.storeMarkers.values()) {
      marker.remove();
    }
    state.storeMarkers.clear();

    if (!state.mapReady || !window.L) return;

    for (const store of state.allStores) {
      if (!store.hasValidCoords) continue;

      const marker = L.marker([store.lat, store.lng], {
        title: store.bsshNm,
        icon: createLeafletStoreIcon(store, false),
        zIndexOffset: 0,
      });

      marker.on('click', () => {
        selectStore(store.id, { panMap: false, scrollList: true });
      });

      state.storeMarkers.set(store.id, marker);
    }
  }

  /**
   * 현재 필터링된 업소와 지도 줌/영역에 맞춰 마커 또는 클러스터를 표시합니다.
   */
  function syncMapMarkers() {
    if (!state.mapReady || !state.map || !window.L) return;

    clearClusterMarkers();

    const visibleStoreIds = new Set();
    const storesWithCoords = [];
    for (const store of state.filteredStores) {
      if (store.hasValidCoords) {
        visibleStoreIds.add(store.id);
        storesWithCoords.push(store);
      }
    }

    const zoom = state.map.getZoom() ?? DEFAULT_ZOOM;
    const bounds = state.map.getBounds();
    const shouldCluster =
      zoom < CLUSTER_ZOOM_THRESHOLD && storesWithCoords.length > CLUSTER_MIN_MARKERS;

    if (shouldCluster) {
      for (const [id, marker] of state.storeMarkers.entries()) {
        if (id === state.selectedStoreId && visibleStoreIds.has(id)) {
          const store = state.allStores.find((s) => s.id === id);
          if (store) marker.setIcon(createLeafletStoreIcon(store, true));
          marker.setZIndexOffset(1000);
          if (!state.map.hasLayer(marker)) marker.addTo(state.map);
        } else if (state.map.hasLayer(marker)) {
          marker.remove();
        }
      }

      // 간단한 격자(Grid) 클러스터링으로 대량 마커 성능 보장
      const gridSizeDeg = zoom <= 11 ? 0.04 : zoom === 12 ? 0.022 : 0.012;
      const buckets = new Map();

      for (const store of storesWithCoords) {
        if (store.id === state.selectedStoreId) continue;
        const gx = Math.floor(store.lat / gridSizeDeg);
        const gy = Math.floor(store.lng / gridSizeDeg);
        const key = `${gx}:${gy}`;
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(store);
      }

      for (const group of buckets.values()) {
        if (group.length === 1) {
          const singleStore = group[0];
          const marker = state.storeMarkers.get(singleStore.id);
          if (marker) {
            marker.setIcon(createLeafletStoreIcon(singleStore, false));
            marker.setZIndexOffset(0);
            if (!state.map.hasLayer(marker)) marker.addTo(state.map);
          }
          continue;
        }

        let latSum = 0;
        let lngSum = 0;
        for (const s of group) {
          latSum += s.lat;
          lngSum += s.lng;
        }
        const centerLatLng = [latSum / group.length, lngSum / group.length];

        const clusterMarker = L.marker(centerLatLng, {
          icon: createLeafletClusterIcon(group.length),
          zIndexOffset: 200,
        }).addTo(state.map);

        clusterMarker.on('click', () => {
          state.map.setView(centerLatLng, Math.min(zoom + 2, 16), { animate: true });
        });

        state.clusterMarkers.push(clusterMarker);
      }
      return;
    }

    // 개별 마커 표시 모드 (마커 수가 많으면 현재 지도 영역 위주로 렌더링)
    const useBoundsCulling = storesWithCoords.length > 80 && bounds;

    for (const store of state.allStores) {
      const marker = state.storeMarkers.get(store.id);
      if (!marker) continue;

      const isVisible = visibleStoreIds.has(store.id);
      const isSelected = store.id === state.selectedStoreId;

      if (!isVisible) {
        if (state.map.hasLayer(marker)) marker.remove();
        continue;
      }

      if (useBoundsCulling && !isSelected) {
        if (!bounds.contains(marker.getLatLng())) {
          if (state.map.hasLayer(marker)) marker.remove();
          continue;
        }
      }

      marker.setIcon(createLeafletStoreIcon(store, isSelected));
      marker.setZIndexOffset(isSelected ? 1000 : 0);
      if (!state.map.hasLayer(marker)) {
        marker.addTo(state.map);
      }
    }
  }

  function selectStore(storeId, { panMap = true, scrollList = true } = {}) {
    const store = state.allStores.find((item) => item.id === storeId);
    if (!store) return;

    state.selectedStoreId = store.id;
    updateSelectedCardHighlight({ scrollList });

    if (!state.mapReady) {
      renderSelectedPreviewInFallback(store);
      return;
    }

    if (!store.hasValidCoords) {
      if (state.infoWindow) state.map.closePopup(state.infoWindow);
      showToast(`"${store.bsshNm}" 업소는 위도·경도 좌표가 없어 지도에 표시되지 않습니다.`);
      syncMapMarkers();
      return;
    }

    // 모바일에서 목록만 보기 상태였다면 사용자가 지도를 확인할 수 있게 분할 보기로 전환
    if (window.innerWidth <= 900 && state.mobileView === 'list') {
      setMobileView('split');
    }

    if (panMap) {
      const targetZoom = Math.max(state.map.getZoom() ?? DEFAULT_ZOOM, 15);
      state.map.setView([store.lat, store.lng], targetZoom, { animate: true });
    }

    syncMapMarkers();

    const marker = state.storeMarkers.get(store.id);
    if (marker && state.infoWindow) {
      if (!state.map.hasLayer(marker)) {
        marker.addTo(state.map);
      }
      state.infoWindow
        .setLatLng([store.lat, store.lng])
        .setContent(buildInfoWindowHtml(store))
        .openOn(state.map);
    }
  }

  function showMapFallback({ title, desc }) {
    state.mapReady = false;
    dom.mapControls.classList.add('hidden');
    dom.mapFallbackBadge.textContent = '지도 로드 오류';
    dom.mapFallbackBadge.classList.add('is-error');
    dom.mapFallbackTitle.textContent = title;
    dom.mapFallbackDesc.textContent = desc;
    dom.mapFallback.classList.remove('hidden');

    if (state.selectedStoreId) {
      const selected = state.allStores.find((s) => s.id === state.selectedStoreId);
      renderSelectedPreviewInFallback(selected);
    }
  }

  function initializeMapInstance() {
    if (!window.L) {
      showMapFallback({
        title: 'Leaflet 지도 라이브러리를 불러오지 못했습니다',
        desc: '인터넷 연결 또는 방화벽 설정을 확인한 뒤 페이지를 새로고침해 주세요. (지도 로드 전에도 왼쪽 업소 목록·검색·필터·가격 비교는 정상 작동합니다.)',
      });
      return;
    }

    dom.mapFallback.classList.add('hidden');
    dom.mapControls.classList.remove('hidden');

    const map = L.map(dom.leafletMap, {
      center: [JEJU_CITY_CENTER.lat, JEJU_CITY_CENTER.lng],
      zoom: DEFAULT_ZOOM,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);

    const infoPopup = L.popup({
      maxWidth: 320,
      offset: [0, -24],
    });

    map.on('moveend zoomend', () => {
      syncMapMarkers();
    });

    state.map = map;
    state.infoWindow = infoPopup;
    state.mapReady = true;

    rebuildStoreMarkers();
    syncMapMarkers();
  }

  function loadTestDataset() {
    const rawList = Array.isArray(window.JEJU_TEST_STORES) ? window.JEJU_TEST_STORES : [];
    state.rawTotalCount = rawList.length;
    state.allStores = rawList.map((item, idx) => normalizeStore(item, idx));
    state.selectedStoreId = null;
    updateDataModeUI({ mode: 'test' });
    renderRawIndustriesSummary();
    rebuildStoreMarkers();
    applyFiltersAndRender();
  }

  async function loadStoresFromServer({ forceRefresh = false } = {}) {
    dom.loadingState.classList.remove('hidden');
    dom.emptyState.classList.add('hidden');
    dom.storeList.innerHTML = '';
    updateDataModeUI({ mode: 'loading' });

    try {
      const endpoint = forceRefresh ? '/api/stores?refresh=1' : '/api/stores';
      const response = await fetch(endpoint);
      if (!response.ok) {
        throw new Error(`서버 응답 오류 (HTTP ${response.status})`);
      }

      const payload = await response.json();

      if (payload.ok && Array.isArray(payload.items)) {
        state.rawTotalCount = payload.items.length;
        const latestItems = deduplicateLatestStores(payload.items);
        state.allStores = latestItems.map((item, idx) => normalizeStore(item, idx));
        state.selectedStoreId = null;
        updateDataModeUI({ mode: 'live' });
        renderRawIndustriesSummary();
        rebuildStoreMarkers();
        applyFiltersAndRender();
        return;
      }

      if (payload.mode === 'test' && payload.reason === 'MISSING_API_KEY') {
        loadTestDataset();
        return;
      }

      // API 오류 발생 시 웹사이트가 멈추지 않고 안내 표시 + 테스트 데이터 전환 버튼 제공
      state.rawTotalCount = 0;
      state.allStores = [];
      updateDataModeUI({
        mode: 'error',
        message: payload.message || '공공데이터 API 요청에 실패했습니다.',
        detail: payload.detail || '',
      });
      renderRawIndustriesSummary();
      rebuildStoreMarkers();
      applyFiltersAndRender();
    } catch (err) {
      state.allStores = [];
      updateDataModeUI({
        mode: 'error',
        message: err.message || '서버와 통신하는 중 오류가 발생했습니다.',
      });
      renderRawIndustriesSummary();
      rebuildStoreMarkers();
      applyFiltersAndRender();
    }
  }

  function toggleCompare(storeId) {
    const exists = state.compareIds.includes(storeId);
    if (exists) {
      state.compareIds = state.compareIds.filter((id) => id !== storeId);
    } else {
      if (state.compareIds.length >= MAX_COMPARE_STORES) {
        showToast(`가격 비교함에는 최대 ${MAX_COMPARE_STORES}개 업소까지 담을 수 있습니다.`);
        return;
      }
      state.compareIds.push(storeId);
    }

    dom.compareCountBadge.textContent = String(state.compareIds.length);
    renderStoreList();
    if (!dom.compareModal.classList.contains('hidden')) {
      renderCompareModal();
    }
  }

  function renderCompareModal() {
    const selectedStores = state.compareIds
      .map((id) => state.allStores.find((s) => s.id === id))
      .filter(Boolean);

    if (selectedStores.length === 0) {
      dom.compareModalBody.innerHTML = `
        <div class="state-box">
          <p class="state-icon">🧺</p>
          <p class="state-title">비교함에 담긴 업소가 없습니다.</p>
          <p class="state-desc">업소 목록 카드에서 <strong>+ 비교 담기</strong> 버튼을 눌러 메뉴와 가격을 나란히 비교해 보세요.</p>
        </div>
      `;
      return;
    }

    dom.compareModalBody.innerHTML = `
      <div class="compare-grid">
        ${selectedStores
          .map((store) => {
            const menuListHtml =
              store.menuItems.length > 0
                ? `<ul class="compare-menu-list">${store.menuItems
                    .map(
                      (m) =>
                        `<li>${escapeHtml(m.name)} ${
                          m.priceText ? `<strong>${escapeHtml(m.priceText)}</strong>` : ''
                        }</li>`
                    )
                    .join('')}</ul>`
                : `<p>${escapeHtml(store.prdlstCn || '메뉴 정보 없음')}</p>`;

            return `
              <div class="compare-col">
                <div class="compare-col-head">
                  <div>
                    <h3>${escapeHtml(store.bsshNm)}</h3>
                    <span class="industry-badge">${escapeHtml(store.indutyNm)}</span>
                  </div>
                  <button
                    type="button"
                    class="btn btn-sm btn-ghost"
                    data-remove-compare="${escapeHtml(store.id)}"
                  >
                    제외
                  </button>
                </div>
                <div class="compare-min-price">
                  최저 확인 가격: ${
                    store.minPrice !== null ? `${store.minPrice.toLocaleString('ko-KR')}원` : '가격 미확인'
                  }
                </div>
                <div><strong>메뉴 · 가격</strong>${menuListHtml}</div>
                <div style="font-size:0.82rem;color:#4b5563;">📍 ${escapeHtml(store.fullAddress)}</div>
                <div style="font-size:0.82rem;color:#4b5563;">📞 ${escapeHtml(store.bsshTelno || '정보 없음')}</div>
              </div>
            `;
          })
          .join('')}
      </div>
    `;

    dom.compareModalBody.querySelectorAll('[data-remove-compare]').forEach((btn) => {
      btn.addEventListener('click', () => {
        toggleCompare(btn.dataset.removeCompare);
      });
    });
  }

  function setMobileView(viewMode) {
    state.mobileView = viewMode;
    dom.workspaceGrid.classList.remove('mobile-view-split', 'mobile-view-list', 'mobile-view-map');
    dom.workspaceGrid.classList.add(`mobile-view-${viewMode}`);

    document.querySelectorAll('.mobile-tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mobileView === viewMode);
    });

    if (state.mapReady && state.map && viewMode !== 'list') {
      setTimeout(() => {
        state.map.invalidateSize();
      }, 60);
    }
  }

  function handleMyLocation() {
    if (!state.mapReady || !state.map || !window.L) return;

    if (!navigator.geolocation) {
      showToast('이 브라우저에서는 위치 정보 기능을 지원하지 않습니다.');
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords;
        state.map.setView([latitude, longitude], 14, { animate: true });

        if (state.myLocationMarker) {
          state.myLocationMarker.setLatLng([latitude, longitude]);
        } else {
          state.myLocationMarker = L.circleMarker([latitude, longitude], {
            radius: 8,
            color: '#ffffff',
            weight: 3,
            fillColor: '#2563eb',
            fillOpacity: 1,
          })
            .bindTooltip('내 현재 위치')
            .addTo(state.map);
        }
        showToast('현재 위치 주변으로 지도를 이동했습니다.');
      },
      () => {
        showToast('위치 권한이 거부되었거나 현재 위치를 확인할 수 없습니다.');
      },
      { timeout: 8000 }
    );
  }

  function bindEvents() {
    dom.searchInput.addEventListener('input', (event) => {
      state.searchQuery = event.target.value;
      applyFiltersAndRender();
    });

    dom.searchClearBtn.addEventListener('click', () => {
      state.searchQuery = '';
      dom.searchInput.value = '';
      applyFiltersAndRender();
      dom.searchInput.focus();
    });

    dom.onlyWithCoordsCheckbox.addEventListener('change', (event) => {
      state.onlyWithCoords = event.target.checked;
      applyFiltersAndRender();
    });

    dom.sortSelect.addEventListener('change', (event) => {
      state.sortBy = event.target.value;
      applyFiltersAndRender();
    });

    dom.categoryFilters.addEventListener('click', (event) => {
      const btn = event.target.closest('.chip-btn');
      if (!btn) return;
      state.selectedCategory = btn.dataset.category || '전체';
      applyFiltersAndRender();
    });

    document.getElementById('resetFiltersBtn').addEventListener('click', () => {
      state.searchQuery = '';
      state.selectedCategory = '전체';
      state.onlyWithCoords = false;
      state.sortBy = 'default';
      dom.searchInput.value = '';
      dom.onlyWithCoordsCheckbox.checked = false;
      dom.sortSelect.value = 'default';
      applyFiltersAndRender();
    });

    document.getElementById('refreshBtn').addEventListener('click', () => {
      loadStoresFromServer({ forceRefresh: true });
    });

    document.getElementById('retryApiBtn').addEventListener('click', () => {
      loadStoresFromServer({ forceRefresh: true });
    });

    document.getElementById('useTestFallbackBtn').addEventListener('click', () => {
      loadTestDataset();
    });

    document.getElementById('resetMapCenterBtn').addEventListener('click', () => {
      if (!state.mapReady || !state.map) return;
      state.map.closePopup();
      state.map.setView([JEJU_CITY_CENTER.lat, JEJU_CITY_CENTER.lng], DEFAULT_ZOOM, { animate: true });
    });

    document.getElementById('myLocationBtn').addEventListener('click', handleMyLocation);

    document.querySelectorAll('.mobile-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        setMobileView(btn.dataset.mobileView || 'split');
      });
    });

    document.getElementById('openCompareBtn').addEventListener('click', () => {
      renderCompareModal();
      dom.compareModal.classList.remove('hidden');
    });

    document.getElementById('closeCompareModalBtn').addEventListener('click', () => {
      dom.compareModal.classList.add('hidden');
    });

    document.getElementById('clearCompareBtn').addEventListener('click', () => {
      state.compareIds = [];
      dom.compareCountBadge.textContent = '0';
      renderStoreList();
      renderCompareModal();
    });

    const openGuide = () => dom.guideModal.classList.remove('hidden');
    document.getElementById('openGuideBtn').addEventListener('click', openGuide);
    document.getElementById('bannerGuideBtn').addEventListener('click', openGuide);
    document.getElementById('closeGuideModalBtn').addEventListener('click', () => {
      dom.guideModal.classList.add('hidden');
    });

    [dom.compareModal, dom.guideModal].forEach((modal) => {
      modal.addEventListener('click', (event) => {
        if (event.target === modal) {
          modal.classList.add('hidden');
        }
      });
    });
  }

  async function init() {
    bindEvents();

    try {
      const configRes = await fetch('/api/config');
      if (configRes.ok) {
        state.config = await configRes.json();
      }
    } catch {
      // 설정 조회 실패 시에도 화면은 테스트/안내 모드로 계속 작동
    }

    initializeMapInstance();
    await loadStoresFromServer();
  }

  init();
})();
