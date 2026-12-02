const PC_STAC_URL = "https://planetarycomputer.microsoft.com/api/stac/v1/search";
const PC_TILE_BASE = "https://planetarycomputer.microsoft.com/api/data/v1/item/tiles/WebMercatorQuad/{z}/{x}/{y}@1x";
const VIEW_STORAGE_KEY = "sat_viewer_view_v2";
const DEFAULT_VIEW = { lat: -22.5255537, lng: -61.9839456, zoom: 12 };

const COLLECTIONS = [
  { id: "sentinel-2-l2a", label: "Sentinel-2", priority: 1, maxNativeZoom: 15 },
  { id: "landsat-c2-l2", label: "Landsat", priority: 2, maxNativeZoom: 14 },
  { id: "hls2-l30", label: "Landsat HLS", priority: 3, maxNativeZoom: 14 },
];

const DAYS_SHORT = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const DAYS_LONG = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MONTHS_SHORT = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const MONTHS_LONG = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
];

// ============================================================================
// ESTADO GLOBAL
// ============================================================================
const state = {
  selectedDate: null,
  shownMonth: startOfMonth(new Date()),
  calendarOpen: false,
  loadingCount: 0,
  searchingLatest: false,
  hintPhase: null,             // null | "latest" | "controls"
  hintTimer: null,
  passesByDate: new Map(),     // YYYY-MM-DD -> mejor pasada completa del día
  sortedDates: [],             // YYYY-MM-DD ascendente
  loadedMonths: new Map(),     // monthKey -> { bbox, rawFeatures }
  loadingMonths: new Map(),    // monthKey -> cantidad de consultas en curso
  currentPassKey: null,
  activeLayerGroup: null,
  pendingLayerGroup: null,
  moveTimer: null,
  refreshSeq: 0,
};

// ============================================================================
// DOM
// ============================================================================
const elNav = document.getElementById("date-nav");
const elBtnPrev = document.getElementById("btn-prev");
const elBtnDate = document.getElementById("btn-date");
const elDateLabel = document.getElementById("nav-date-label");
const elDateRelative = document.getElementById("nav-date-relative");
const elBtnNext = document.getElementById("btn-next");
const elTodayDivider = document.getElementById("nav-today-divider");
const elBtnToday = document.getElementById("btn-today");
const elZoomHint = document.getElementById("zoom-hint");
const elDefaultPin = document.getElementById("default-pin");
const elDefaultPinArrow = document.getElementById("default-pin-arrow");

const elPopover = document.getElementById("calendar-popover");
const elCalPrev = document.getElementById("cal-prev-month");
const elCalTitle = document.getElementById("cal-month-title");
const elCalNext = document.getElementById("cal-next-month");
const elCalGrid = document.getElementById("cal-grid");
const elCalInfo = document.getElementById("cal-capture-info");
const elCalLatest = document.getElementById("cal-latest-btn");

// ============================================================================
// MAPA Y PERSISTENCIA EN LOCALSTORAGE
// ============================================================================
function loadSavedView() {
  try {
    const raw = localStorage.getItem(VIEW_STORAGE_KEY);
    if (!raw) return DEFAULT_VIEW;
    const parsed = JSON.parse(raw);
    if (
      typeof parsed?.lat === "number" && Number.isFinite(parsed.lat) &&
      typeof parsed?.lng === "number" && Number.isFinite(parsed.lng) &&
      typeof parsed?.zoom === "number" && Number.isFinite(parsed.zoom)
    ) {
      return {
        lat: Math.max(-85, Math.min(85, parsed.lat)),
        lng: Math.max(-180, Math.min(180, parsed.lng)),
        zoom: Math.max(2, Math.min(19, parsed.zoom)),
      };
    }
  } catch (_) {}
  return DEFAULT_VIEW;
}

function saveView() {
  try {
    const c = map.getCenter();
    localStorage.setItem(
      VIEW_STORAGE_KEY,
      JSON.stringify({
        lat: Number(c.lat.toFixed(6)),
        lng: Number(c.lng.toFixed(6)),
        zoom: map.getZoom(),
      })
    );
  } catch (_) {}
}

const initialView = loadSavedView();
const map = L.map("map", {
  center: [initialView.lat, initialView.lng],
  zoom: initialView.zoom,
  zoomControl: false,
  attributionControl: true,
});

L.control.zoom({ position: "bottomright" }).addTo(map);
map.attributionControl.addAttribution("Microsoft Planetary Computer");

// ============================================================================
// TRAZADO SUTIL DE ÁREAS (ESTILO APPLE MAPS iOS 26)
// ============================================================================
const AREAS = [
  {
    name: "Los cauces",
    coords: [
      [-22.522452583900552, -62.04434319863915],
      [-22.52201232728283, -61.931854387208254],
      [-22.54026988393867, -61.93155412052156],
      [-22.540427092197035, -61.96579254359138],
      [-22.54650857331135, -61.97092586081778],
      [-22.546914668466933, -62.04239215954337],
    ],
  },
  {
    name: "Zona 2",
    coords: [
      [-22.502001878935392, -61.913775569074865],
      [-22.501461399886864, -61.83601200441624],
      [-22.563378550852804, -61.835977121338445],
      [-22.562499783287418, -61.88387455836007],
      [-22.539649861474324, -61.884033159144906],
      [-22.54023580416993, -61.893707807020135],
      [-22.520458864073913, -61.89434221015951],
      [-22.520019344355866, -61.91400870747963],
    ],
  },
  {
    name: "Zona 3",
    coords: [
      [-22.3888070294374, -61.998082905231605],
      [-22.38727507176023, -61.97723432088786],
      [-22.41178436928106, -61.97488712927299],
      [-22.411018519151327, -61.93470873163039],
      [-22.445477593844732, -61.933466100775476],
      [-22.4510923359657, -61.98897027896214],
    ],
  },
];

function getNorthernEdgeMidpoint(coords) {
  let bestIdx = 0;
  let bestAvgLat = -Infinity;
  for (let i = 0; i < coords.length; i++) {
    const a = coords[i];
    const b = coords[(i + 1) % coords.length];
    const avgLat = (a[0] + b[0]) / 2;
    if (avgLat > bestAvgLat) {
      bestAvgLat = avgLat;
      bestIdx = i;
    }
  }
  const p1 = coords[bestIdx];
  const p2 = coords[(bestIdx + 1) % coords.length];
  return [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
}

function initAreasOverlay() {
  const pane = map.createPane("areasPane");
  pane.style.zIndex = "450";
  pane.style.pointerEvents = "none";

  for (const area of AREAS) {
    L.polygon(area.coords, {
      pane: "areasPane",
      fill: false,
      color: "rgba(255, 255, 255, 0.72)",
      weight: 1.5,
      dashArray: "5 6",
      lineCap: "round",
      lineJoin: "round",
      interactive: false,
      className: "area-boundary",
    }).addTo(map);

    const anchor = getNorthernEdgeMidpoint(area.coords);
    L.marker(anchor, {
      pane: "areasPane",
      interactive: false,
      keyboard: false,
      icon: L.divIcon({
        className: "area-label-wrap",
        html: `<span class="area-label">${area.name}</span>`,
        iconSize: null,
        iconAnchor: [0, 0],
      }),
    }).addTo(map);
  }
}

initAreasOverlay();

// ============================================================================
// UTILIDADES DE FECHAS
// ============================================================================
function toLocalDateStr(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseDateStr(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function startOfMonth(date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function monthKeyOf(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function shiftMonth(date, delta) {
  return new Date(date.getFullYear(), date.getMonth() + delta, 1);
}

function formatTimeHM(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function formatLatestMapDate(pass) {
  const d = new Date(pass.datetime);
  if (Number.isNaN(d.getTime())) return "";
  const dayName = DAYS_LONG[d.getDay()];
  const dayNum = d.getDate();
  const monthName = MONTHS_LONG[d.getMonth()];
  const hhmm = formatTimeHM(pass.datetime);
  return `${dayName} ${dayNum} de ${monthName} a las ${hhmm}`;
}

function formatDateButtonLabel(pass) {
  const todayStr = toLocalDateStr(new Date());
  if (pass) {
    const hhmm = formatTimeHM(pass.datetime);
    if (pass.dateStr === todayStr) {
      return `Hoy · ${hhmm}`;
    }
    const d = parseDateStr(pass.dateStr);
    return `${DAYS_SHORT[d.getDay()]} ${d.getDate()} ${MONTHS_SHORT[d.getMonth()]} · ${hhmm}`;
  }
  if (state.selectedDate) {
    if (state.selectedDate === todayStr) return "Hoy";
    const d = parseDateStr(state.selectedDate);
    return `${DAYS_SHORT[d.getDay()]} ${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}`;
  }
  return state.loadingCount > 0 ? "Buscando..." : "Sin imagen";
}

function formatRelativeDateLabel(pass, dateStr) {
  const targetStr = pass?.dateStr || dateStr;
  if (!targetStr) return "";

  const now = new Date();
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const targetDate = parseDateStr(targetStr);
  const diffDays = Math.round((todayMidnight.getTime() - targetDate.getTime()) / 86400000);

  if (diffDays < 0) return "";
  if (diffDays === 0) {
    if (!pass?.datetime) return "hoy";
    const d = new Date(pass.datetime);
    if (Number.isNaN(d.getTime())) return "hoy";
    const diffMs = Math.max(0, now.getTime() - d.getTime());
    const diffHours = Math.floor(diffMs / 3600000);
    if (diffHours >= 1) {
      return `hace ${diffHours} ${diffHours === 1 ? "hora" : "horas"}`;
    }
    const diffMins = Math.max(1, Math.floor(diffMs / 60000));
    return `hace ${diffMins} min`;
  }
  if (diffDays < 30) {
    return `hace ${diffDays} ${diffDays === 1 ? "día" : "días"}`;
  }
  if (diffDays < 365) {
    const months = Math.floor(diffDays / 30);
    return `hace ${months} ${months === 1 ? "mes" : "meses"}`;
  }
  const years = Math.floor(diffDays / 365);
  return `hace ${years} ${years === 1 ? "año" : "años"}`;
}

function updateDateButtonDisplay(pass) {
  elDateLabel.textContent = formatDateButtonLabel(pass);
  const rel = formatRelativeDateLabel(pass, state.selectedDate);
  elDateRelative.textContent = rel;
  elDateRelative.hidden = !rel;
}

// ============================================================================
// GEOMETRÍA: VALIDACIÓN ESTRICTA 100% DEL VIEWPORT EN UNA SOLA PASADA
// ============================================================================
function pointInRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect = (yi > lat) !== (yj > lat) &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi + 0.0) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygonRings(lon, lat, rings) {
  if (!rings?.length || !pointInRing(lon, lat, rings[0])) return false;
  for (let i = 1; i < rings.length; i++) {
    if (pointInRing(lon, lat, rings[i])) return false;
  }
  return true;
}

function pointInGeometry(lon, lat, geometry) {
  if (!geometry) return false;
  if (geometry.type === "Polygon") {
    return pointInPolygonRings(lon, lat, geometry.coordinates);
  }
  if (geometry.type === "MultiPolygon") {
    return geometry.coordinates.some((poly) => pointInPolygonRings(lon, lat, poly));
  }
  return false;
}

function buildViewportGrid(bounds) {
  const west = bounds.getWest();
  const east = bounds.getEast();
  const south = bounds.getSouth();
  const north = bounds.getNorth();
  const points = [];
  for (let r = 0; r < 5; r++) {
    const lat = south + ((north - south) * r) / 4;
    for (let c = 0; c < 5; c++) {
      const lon = west + ((east - west) * c) / 4;
      points.push([lon, lat]);
    }
  }
  return points;
}

function passCoversFullViewport(items, gridPoints) {
  for (const [lon, lat] of gridPoints) {
    let covered = false;
    for (const item of items) {
      if (pointInGeometry(lon, lat, item.geometry)) {
        covered = true;
        break;
      }
    }
    if (!covered) return false;
  }
  return true;
}

// ============================================================================
// PLANETARY COMPUTER STAC (SIN FILTRO DE NUBES, MÁXIMA FRECUENCIA)
// ============================================================================
async function searchStacCollection(collectionId, bbox, rangeISO) {
  const items = [];
  let nextBody = {
    collections: [collectionId],
    bbox,
    datetime: rangeISO,
    limit: 100,
  };

  for (let page = 0; page < 4; page++) {
    const resp = await fetch(PC_STAC_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(nextBody),
    });
    if (!resp.ok) {
      throw new Error(`STAC ${collectionId} HTTP ${resp.status}`);
    }
    const data = await resp.json();
    if (Array.isArray(data.features)) {
      items.push(...data.features);
    }
    const nextLink = Array.isArray(data.links)
      ? data.links.find((l) => l.rel === "next")
      : null;
    if (!nextLink?.body) break;
    nextBody = nextLink.body;
  }
  return items;
}

function getMonthRangeISO(monthDate) {
  const start = new Date(monthDate.getFullYear(), monthDate.getMonth(), 1, 0, 0, 0);
  const end = new Date(monthDate.getFullYear(), monthDate.getMonth() + 1, 1, 0, 0, 0);
  // Margen de +-6h por diferencia de huso horario local vs UTC
  const from = new Date(start.getTime() - 6 * 3600 * 1000).toISOString();
  const to = new Date(Math.min(Date.now(), end.getTime() + 6 * 3600 * 1000)).toISOString();
  return `${from}/${to}`;
}

function expandBbox(bbox, factor = 0.35) {
  const [w, s, e, n] = bbox;
  const dw = Math.max(0.05, (e - w) * factor);
  const dh = Math.max(0.05, (n - s) * factor);
  return [
    Math.max(-180, w - dw),
    Math.max(-85, s - dh),
    Math.min(180, e + dw),
    Math.min(85, n + dh),
  ];
}

function bboxContains(outer, inner) {
  return (
    outer[0] <= inner[0] &&
    outer[1] <= inner[1] &&
    outer[2] >= inner[2] &&
    outer[3] >= inner[3]
  );
}

function currentViewportBbox() {
  const b = map.getBounds();
  return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
}

function addMonthLoading(key) {
  state.loadingMonths.set(key, (state.loadingMonths.get(key) || 0) + 1);
}

function removeMonthLoading(key) {
  const next = (state.loadingMonths.get(key) || 0) - 1;
  if (next <= 0) {
    state.loadingMonths.delete(key);
  } else {
    state.loadingMonths.set(key, next);
  }
}

function isMonthLoading(key) {
  return (state.loadingMonths.get(key) || 0) > 0;
}

async function fetchMonthFeatures(monthDate, viewportBbox) {
  const key = monthKeyOf(monthDate);
  const cached = state.loadedMonths.get(key);
  if (cached && bboxContains(cached.bbox, viewportBbox)) {
    return cached.rawFeatures;
  }

  const queryBbox = expandBbox(viewportBbox, 0.45);
  const rangeISO = getMonthRangeISO(monthDate);

  addMonthLoading(key);
  try {
    const results = await Promise.allSettled(
      COLLECTIONS.map((col) => searchStacCollection(col.id, queryBbox, rangeISO))
    );

    const rawFeatures = [];
    results.forEach((res, idx) => {
      if (res.status === "fulfilled") {
        for (const f of res.value) {
          f._colMeta = COLLECTIONS[idx];
          rawFeatures.push(f);
        }
      }
    });

    state.loadedMonths.set(key, { bbox: queryBbox, rawFeatures });
    return rawFeatures;
  } finally {
    removeMonthLoading(key);
  }
}

// ============================================================================
// AGRUPACIÓN POR PASADA ÚNICA (NUNCA MEZCLA DOS FOTOS/PASADAS DIFERENTES)
// ============================================================================
function buildPassGroupKey(feature) {
  const col = feature.collection;
  const props = feature.properties || {};
  const dt = new Date(props.datetime);
  const localDate = toLocalDateStr(dt);
  const platform = String(props.platform || "");

  if (col === "sentinel-2-l2a") {
    const orbit = props["sat:relative_orbit"] ?? "";
    const bucket15m = Math.floor(dt.getTime() / (15 * 60 * 1000));
    return `${col}|${localDate}|${platform}|${orbit}|${bucket15m}`;
  }
  if (col === "landsat-c2-l2") {
    const path = props["landsat:wrs_path"] ?? "";
    return `${col}|${localDate}|${platform}|${path}`;
  }
  const bucket15m = Math.floor(dt.getTime() / (15 * 60 * 1000));
  return `${col}|${localDate}|${bucket15m}`;
}

function computePassCloudCover(items) {
  let sum = 0;
  let count = 0;
  for (const item of items) {
    const cc = item?.properties?.["eo:cloud_cover"];
    if (typeof cc === "number" && Number.isFinite(cc)) {
      sum += cc;
      count++;
    }
  }
  if (count === 0) return null;
  return Math.max(0, Math.min(100, Math.round(sum / count)));
}

function recomputePassesForCurrentViewport() {
  const gridPoints = buildViewportGrid(map.getBounds());
  const groups = new Map();

  for (const { rawFeatures } of state.loadedMonths.values()) {
    for (const feature of rawFeatures) {
      if (!feature.properties?.datetime || !feature.geometry) continue;
      const gKey = buildPassGroupKey(feature);
      let group = groups.get(gKey);
      if (!group) {
        const dt = new Date(feature.properties.datetime);
        group = {
          passKey: gKey,
          collection: feature.collection,
          label: feature._colMeta.label,
          priority: feature._colMeta.priority,
          maxNativeZoom: feature._colMeta.maxNativeZoom,
          datetime: feature.properties.datetime,
          timestamp: dt.getTime(),
          dateStr: toLocalDateStr(dt),
          itemsMap: new Map(),
        };
        groups.set(gKey, group);
      }
      if (!group.itemsMap.has(feature.id)) {
        group.itemsMap.set(feature.id, feature);
      }
    }
  }

  const bestByDate = new Map();
  for (const group of groups.values()) {
    const items = Array.from(group.itemsMap.values());
    if (!passCoversFullViewport(items, gridPoints)) continue;

    const existing = bestByDate.get(group.dateStr);
    if (
      !existing ||
      group.priority < existing.priority ||
      (group.priority === existing.priority && group.timestamp > existing.timestamp)
    ) {
      bestByDate.set(group.dateStr, {
        passKey: group.passKey,
        collection: group.collection,
        label: group.label,
        priority: group.priority,
        maxNativeZoom: group.maxNativeZoom,
        datetime: group.datetime,
        timestamp: group.timestamp,
        dateStr: group.dateStr,
        cloudCover: computePassCloudCover(items),
        items,
      });
    }
  }

  state.passesByDate = bestByDate;
  state.sortedDates = Array.from(bestByDate.keys()).sort();
  updateStatusHint();
}

// ============================================================================
// RENDERIZADO DE TILES DE UNA SOLA PASADA
// ============================================================================
function buildTileUrl(collection, itemId) {
  const id = encodeURIComponent(itemId);
  if (collection === "sentinel-2-l2a") {
    return `${PC_TILE_BASE}?collection=sentinel-2-l2a&item=${id}&assets=visual&asset_bidx=visual|1,2,3&format=png`;
  }
  if (collection === "landsat-c2-l2") {
    const formula = encodeURIComponent("gamma RGB 2.7, saturation 1.5, sigmoidal RGB 15 0.55");
    return `${PC_TILE_BASE}?collection=landsat-c2-l2&item=${id}&assets=red&assets=green&assets=blue&nodata=0&color_formula=${formula}&format=png`;
  }
  return `${PC_TILE_BASE}?collection=hls2-l30&item=${id}&assets=B04&assets=B03&assets=B02&nodata=-9999&rescale=0,3000&format=png`;
}

function clearPendingLayer() {
  if (state.pendingCancel) {
    const cancel = state.pendingCancel;
    state.pendingCancel = null;
    cancel();
  }
  if (state.pendingLayerGroup) {
    map.removeLayer(state.pendingLayerGroup);
    state.pendingLayerGroup = null;
  }
}

function renderPass(pass) {
  if (!pass) {
    clearPendingLayer();
    if (state.activeLayerGroup) {
      map.removeLayer(state.activeLayerGroup);
      state.activeLayerGroup = null;
    }
    state.currentPassKey = null;
    return;
  }

  if (state.currentPassKey === pass.passKey && state.activeLayerGroup) {
    return;
  }

  clearPendingLayer();
  const group = L.layerGroup();
  const layers = pass.items.map((item) => {
    const opts = {
      maxNativeZoom: pass.maxNativeZoom,
      maxZoom: 19,
      zIndex: 20,
      crossOrigin: "anonymous",
    };
    if (Array.isArray(item.bbox) && item.bbox.length === 4) {
      opts.bounds = L.latLngBounds([item.bbox[1], item.bbox[0]], [item.bbox[3], item.bbox[2]]);
    }
    return L.tileLayer(buildTileUrl(pass.collection, item.id), opts);
  });

  layers.forEach((l) => group.addLayer(l));

  let loadedCount = 0;
  let settled = false;
  let timerId = null;

  const finalizeSwap = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timerId);
    state.pendingCancel = null;
    setLoading(-1);
    if (state.activeLayerGroup && state.activeLayerGroup !== group) {
      map.removeLayer(state.activeLayerGroup);
    }
    state.activeLayerGroup = group;
    state.pendingLayerGroup = null;
    state.currentPassKey = pass.passKey;
  };

  state.pendingCancel = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timerId);
    setLoading(-1);
  };

  setLoading(1);
  state.pendingLayerGroup = group;
  state.currentPassKey = pass.passKey;

  layers.forEach((l) => {
    l.once("load", () => {
      loadedCount++;
      if (loadedCount >= layers.length) {
        finalizeSwap();
      }
    });
  });

  group.addTo(map);
  timerId = setTimeout(finalizeSwap, 3200);
}

// ============================================================================
// SELECCIÓN DE FECHA, FLECHAS Y CALENDARIO
// ============================================================================
function selectDate(dateStr, syncMonth = true) {
  if (!dateStr || !state.passesByDate.has(dateStr)) return;
  if (!state.searchingLatest) {
    clearHintSequence();
  }
  state.selectedDate = dateStr;
  if (syncMonth) {
    state.shownMonth = startOfMonth(parseDateStr(dateStr));
  }
  const pass = state.passesByDate.get(dateStr);
  renderPass(pass);
  updateUI();
}

function applySelectionForCurrentViewport() {
  if (!state.selectedDate) {
    if (state.sortedDates.length) {
      selectDate(state.sortedDates[state.sortedDates.length - 1]);
    } else {
      renderPass(null);
      updateUI();
    }
    return;
  }

  if (state.passesByDate.has(state.selectedDate)) {
    selectDate(state.selectedDate, false);
  } else {
    // No hay cobertura completa en esta zona para la fecha elegida: no mostrar nada
    renderPass(null);
    updateUI();
  }
}

async function stepDate(direction) {
  if (!state.sortedDates.length) return;
  let targetDate = null;

  if (!state.selectedDate) {
    targetDate = state.sortedDates[state.sortedDates.length - 1];
  } else {
    const idx = state.sortedDates.indexOf(state.selectedDate);
    if (idx !== -1) {
      const nextIdx = idx + direction;
      if (nextIdx >= 0 && nextIdx < state.sortedDates.length) {
        targetDate = state.sortedDates[nextIdx];
      }
    } else if (direction === -1) {
      for (let i = state.sortedDates.length - 1; i >= 0; i--) {
        if (state.sortedDates[i] < state.selectedDate) {
          targetDate = state.sortedDates[i];
          break;
        }
      }
    } else if (direction === 1) {
      for (let i = 0; i < state.sortedDates.length; i++) {
        if (state.sortedDates[i] > state.selectedDate) {
          targetDate = state.sortedDates[i];
          break;
        }
      }
    }
  }

  if (targetDate) {
    selectDate(targetDate);
    return;
  }

  // Si toca ‹ en la fecha más antigua cargada, trae el mes anterior
  if (direction === -1 && state.selectedDate) {
    const oldestMonth = startOfMonth(parseDateStr(state.sortedDates[0]));
    const prevMonth = shiftMonth(oldestMonth, -1);
    setLoading(1);
    try {
      await fetchMonthFeatures(prevMonth, currentViewportBbox());
      const refDate = state.selectedDate;
      recomputePassesForCurrentViewport();
      let prevFound = null;
      for (let i = state.sortedDates.length - 1; i >= 0; i--) {
        if (state.sortedDates[i] < refDate) {
          prevFound = state.sortedDates[i];
          break;
        }
      }
      if (prevFound) {
        selectDate(prevFound);
      } else {
        updateUI();
      }
    } finally {
      setLoading(-1);
    }
  }
}

function goToLatest() {
  if (!state.sortedDates.length) return;
  const latest = state.sortedDates[state.sortedDates.length - 1];
  selectDate(latest);
}

async function ensureMonthAndRender(monthDate) {
  state.shownMonth = startOfMonth(monthDate);

  const key = monthKeyOf(state.shownMonth);
  const bbox = currentViewportBbox();
  const cached = state.loadedMonths.get(key);
  if (!cached || !bboxContains(cached.bbox, bbox)) {
    setLoading(1);
    const fetchPromise = fetchMonthFeatures(state.shownMonth, bbox);
    renderCalendar();
    try {
      await fetchPromise;
      recomputePassesForCurrentViewport();
      if (!state.selectedDate && state.sortedDates.length) {
        selectDate(state.sortedDates[state.sortedDates.length - 1], false);
        return;
      }
      updateUI();
    } catch (err) {
      console.error("Error consultando mes en STAC:", err);
    } finally {
      setLoading(-1);
      if (state.calendarOpen) {
        renderCalendar();
      }
    }
  } else {
    renderCalendar();
  }
}

function toggleCalendar(force) {
  const next = typeof force === "boolean" ? force : !state.calendarOpen;
  state.calendarOpen = next;
  elPopover.hidden = !next;
  elBtnDate.setAttribute("aria-expanded", String(next));
  if (next) {
    if (state.selectedDate) {
      state.shownMonth = startOfMonth(parseDateStr(state.selectedDate));
    }
    renderCalendar();
  }
}

function renderCalendar() {
  const now = new Date();
  const todayStr = toLocalDateStr(now);
  const year = state.shownMonth.getFullYear();
  const month = state.shownMonth.getMonth();
  const shownMonthKey = monthKeyOf(state.shownMonth);
  const isShownMonthLoading = isMonthLoading(shownMonthKey);

  elPopover.classList.toggle("is-loading", isShownMonthLoading);
  elCalGrid.setAttribute("aria-busy", String(isShownMonthLoading));
  elCalTitle.textContent = `${MONTHS_LONG[month]} ${year}`;
  const currentMonthStart = startOfMonth(now);
  elCalNext.disabled = state.shownMonth.getTime() >= currentMonthStart.getTime();

  // Primer día de la grilla (lunes = 0 .. domingo = 6)
  const firstDay = new Date(year, month, 1);
  const mondayOffset = (firstDay.getDay() + 6) % 7;
  const gridStart = new Date(year, month, 1 - mondayOffset);

  const frag = document.createDocumentFragment();
  for (let i = 0; i < 42; i++) {
    const cellDate = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
    const cellStr = toLocalDateStr(cellDate);
    const inMonth = cellDate.getMonth() === month;
    const isFuture = cellStr > todayStr;
    const hasPass = state.passesByDate.has(cellStr);
    const isSelected = cellStr === state.selectedDate;
    const isToday = cellStr === todayStr;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cal-day";
    if (!inMonth) btn.classList.add("is-outside");
    if (isToday) btn.classList.add("is-today");

    const numSpan = document.createElement("span");
    numSpan.className = "cal-day-num";
    numSpan.textContent = String(cellDate.getDate());

    if (isFuture) {
      btn.classList.add("is-future");
      btn.disabled = true;
      btn.setAttribute("aria-disabled", "true");
    } else if (hasPass) {
      btn.classList.add("is-available");
      if (isSelected) {
        btn.classList.add("is-selected");
        btn.setAttribute("aria-pressed", "true");
      }
      const pass = state.passesByDate.get(cellStr);
      if (pass.cloudCover !== null && pass.cloudCover > 25) {
        btn.classList.add("is-cloudy");
        const t = Math.max(0, Math.min(1, (pass.cloudCover - 25) / 75));
        const strokeWidth = (1.35 + t * 1.45).toFixed(2);
        const fillOpacity = (0.14 + t * 0.4).toFixed(2);

        const svgNS = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(svgNS, "svg");
        svg.setAttribute("viewBox", "0 0 36 36");
        svg.setAttribute("aria-hidden", "true");
        svg.classList.add("cal-day-cloud");

        const path = document.createElementNS(svgNS, "path");
        path.setAttribute(
          "d",
          "M 10 27.5 H 26.5 C 30.2 27.5 33 24.7 33 21.2 C 33 18.1 30.8 15.5 27.9 15 C 27.3 10.5 23.4 7.5 18.8 7.5 C 14.8 7.5 11.4 9.8 10.1 13.2 C 6.1 13.7 3 17 3 21 C 3 24.6 6.1 27.5 10 27.5 Z"
        );
        path.style.strokeWidth = strokeWidth;
        path.style.setProperty("--cloud-fill-opacity", fillOpacity);
        svg.appendChild(path);
        btn.appendChild(svg);
      }

      const cloudTitle = pass.cloudCover !== null ? ` · Nubes ${pass.cloudCover}%` : "";
      btn.title = `${DAYS_SHORT[cellDate.getDay()]} ${cellDate.getDate()} ${MONTHS_SHORT[cellDate.getMonth()]} · ${formatTimeHM(pass.datetime)} (${pass.label}${cloudTitle})`;
      btn.addEventListener("click", () => {
        selectDate(cellStr);
      });
    } else if (isShownMonthLoading || isMonthLoading(monthKeyOf(cellDate))) {
      btn.classList.add("is-loading");
      btn.disabled = true;
      btn.setAttribute("aria-disabled", "true");
      btn.title = "Buscando imágenes disponibles...";
    } else {
      btn.classList.add("is-unavailable");
      btn.disabled = true;
      btn.setAttribute("aria-disabled", "true");
      btn.title = "Sin imagen completa para esta vista";
    }

    btn.appendChild(numSpan);
    frag.appendChild(btn);
  }

  elCalGrid.replaceChildren(frag);

  const selectedPass = state.selectedDate ? state.passesByDate.get(state.selectedDate) : null;
  if (isShownMonthLoading) {
    elCalInfo.textContent = "Buscando imágenes del mes...";
  } else if (selectedPass) {
    const d = parseDateStr(selectedPass.dateStr);
    const cloudSuffix = selectedPass.cloudCover !== null ? ` · Nubes ${selectedPass.cloudCover}%` : "";
    elCalInfo.textContent = `${DAYS_SHORT[d.getDay()]} ${d.getDate()} ${MONTHS_SHORT[d.getMonth()]} ${d.getFullYear()} · ${formatTimeHM(selectedPass.datetime)} hs · ${selectedPass.label}${cloudSuffix}`;
  } else {
    elCalInfo.textContent = "Sin imagen completa en esta zona";
  }

  const latest = state.sortedDates[state.sortedDates.length - 1];
  elCalLatest.hidden = !latest || state.selectedDate === latest;
}

function clearHintSequence() {
  if (state.hintTimer) {
    clearTimeout(state.hintTimer);
    state.hintTimer = null;
  }
  state.hintPhase = null;
}

function startLatestHintSequence() {
  clearHintSequence();
  state.hintPhase = "latest";
  updateStatusHint();
  state.hintTimer = setTimeout(() => {
    state.hintPhase = "controls";
    updateStatusHint();
    state.hintTimer = setTimeout(() => {
      state.hintTimer = null;
      state.hintPhase = null;
      updateStatusHint();
    }, 7000);
  }, 5000);
}

function updateStatusHint() {
  const hasAny = state.sortedDates.length > 0;
  const hasSelectedPass = Boolean(state.selectedDate && state.passesByDate.has(state.selectedDate));

  if (!hasAny && map.getZoom() < 10) {
    clearHintSequence();
    elZoomHint.textContent = "Acercá el mapa para ver imágenes completas sin cortes";
    elZoomHint.hidden = false;
    return;
  }

  if (state.loadingCount > 0) {
    if (state.searchingLatest) {
      elZoomHint.textContent = "Buscando el mapa más reciente...";
      elZoomHint.hidden = false;
    } else {
      elZoomHint.hidden = true;
    }
    return;
  }

  if (state.selectedDate && !hasSelectedPass) {
    clearHintSequence();
    elZoomHint.textContent = "Sin imagen en esta zona para esta fecha";
    elZoomHint.hidden = false;
    return;
  }

  if (!hasAny) {
    clearHintSequence();
    elZoomHint.textContent = "Sin imágenes disponibles en esta zona";
    elZoomHint.hidden = false;
    return;
  }

  if (state.hintPhase === "latest") {
    const latestDate = state.sortedDates[state.sortedDates.length - 1];
    const latestPass = latestDate ? state.passesByDate.get(latestDate) : null;
    if (latestPass) {
      elZoomHint.textContent = `El mapa más reciente es del ${formatLatestMapDate(latestPass)}`;
      elZoomHint.hidden = false;
      return;
    }
  }

  if (state.hintPhase === "controls") {
    elZoomHint.textContent = "Tocá las flechas para avanzar o retroceder días o la fecha para abrir el calendario.";
    elZoomHint.hidden = false;
    return;
  }

  elZoomHint.hidden = true;
}

function updateDefaultPin() {
  const pt = map.latLngToContainerPoint([DEFAULT_VIEW.lat, DEFAULT_VIEW.lng]);
  const w = window.innerWidth;
  const h = window.innerHeight;
  const marginX = 28;
  const marginTop = 76;
  const marginBottom = 28;

  const isOffScreen =
    pt.x < marginX ||
    pt.x > w - marginX ||
    pt.y < marginTop ||
    pt.y > h - marginBottom;

  if (!isOffScreen) {
    if (map.getZoom() < 10) {
      elDefaultPin.hidden = false;
      elDefaultPin.classList.add("is-centered-pin");
      elDefaultPin.style.left = `${pt.x}px`;
      elDefaultPin.style.top = `${pt.y}px`;
    } else {
      elDefaultPin.hidden = true;
    }
    return;
  }

  const cx = w / 2;
  const cy = h / 2;
  const dx = pt.x - cx;
  const dy = pt.y - cy;

  const maxDx = Math.max(1, cx - marginX);
  const maxDyTop = Math.max(1, cy - marginTop);
  const maxDyBottom = Math.max(1, h - marginBottom - cy);

  let scale = Infinity;
  if (dx > 0) scale = Math.min(scale, maxDx / dx);
  else if (dx < 0) scale = Math.min(scale, -maxDx / dx);

  if (dy > 0) scale = Math.min(scale, maxDyBottom / dy);
  else if (dy < 0) scale = Math.min(scale, -maxDyTop / dy);

  const edgeX = Math.max(marginX, Math.min(w - marginX, cx + dx * scale));
  const edgeY = Math.max(marginTop, Math.min(h - marginBottom, cy + dy * scale));
  const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;

  elDefaultPin.hidden = false;
  elDefaultPin.classList.remove("is-centered-pin");
  elDefaultPin.style.left = `${edgeX}px`;
  elDefaultPin.style.top = `${edgeY}px`;
  elDefaultPinArrow.style.transform = `rotate(${angleDeg}deg)`;
}

function updateUI() {
  const pass = state.selectedDate ? state.passesByDate.get(state.selectedDate) : null;
  updateDateButtonDisplay(pass);

  const hasLatest = state.sortedDates.length > 0;
  const latest = hasLatest ? state.sortedDates[state.sortedDates.length - 1] : null;
  const hasNext = Boolean(
    hasLatest && state.selectedDate && state.sortedDates.some((d) => d > state.selectedDate)
  );

  elBtnPrev.disabled = !hasLatest;
  elBtnNext.disabled = !hasNext;

  const showTodayBtn = Boolean(latest && state.selectedDate !== latest);
  elBtnToday.hidden = !showTodayBtn;
  elTodayDivider.hidden = !showTodayBtn;

  updateStatusHint();

  if (state.calendarOpen) {
    renderCalendar();
  }
}

function setLoading(delta) {
  state.loadingCount = Math.max(0, state.loadingCount + delta);
  elNav.classList.toggle("is-loading", state.loadingCount > 0);
  if (!state.selectedDate) {
    updateDateButtonDisplay(null);
  }
  if (state.loadingCount === 0 && state.searchingLatest) {
    state.searchingLatest = false;
    const latestDate = state.sortedDates[state.sortedDates.length - 1];
    if (latestDate && state.passesByDate.has(latestDate)) {
      startLatestHintSequence();
      return;
    }
  }
  updateStatusHint();
}

// ============================================================================
// CICLO DE ACTUALIZACIÓN AL MOVER EL MAPA O INICIAR
// ============================================================================
async function refreshViewportData() {
  const seq = ++state.refreshSeq;
  const bbox = currentViewportBbox();
  const now = new Date();
  const curMonth = startOfMonth(now);
  const prevMonth = shiftMonth(curMonth, -1);

  const monthsToFetch = [curMonth, prevMonth];
  if (state.shownMonth && monthKeyOf(state.shownMonth) !== monthKeyOf(curMonth) && monthKeyOf(state.shownMonth) !== monthKeyOf(prevMonth)) {
    monthsToFetch.push(state.shownMonth);
  }

  if (!state.selectedDate) {
    clearHintSequence();
    state.searchingLatest = true;
  }

  setLoading(1);
  try {
    await Promise.all(monthsToFetch.map((m) => fetchMonthFeatures(m, bbox)));
    if (seq !== state.refreshSeq) return;

    recomputePassesForCurrentViewport();

    // Si en los últimos 2 meses no hubo ninguna imagen completa, probar 1 mes más atrás automáticamente
    if (!state.sortedDates.length && map.getZoom() >= 10) {
      const olderMonth = shiftMonth(prevMonth, -1);
      await fetchMonthFeatures(olderMonth, bbox);
      if (seq !== state.refreshSeq) return;
      recomputePassesForCurrentViewport();
    }

    applySelectionForCurrentViewport();
  } catch (err) {
    console.error("Error consultando STAC:", err);
    updateUI();
  } finally {
    setLoading(-1);
  }
}

// ============================================================================
// EVENTOS DE INTERFAZ Y MAPA
// ============================================================================
elBtnPrev.addEventListener("click", () => stepDate(-1));
elBtnNext.addEventListener("click", () => stepDate(1));
elBtnToday.addEventListener("click", goToLatest);
elCalLatest.addEventListener("click", goToLatest);
elBtnDate.addEventListener("click", () => toggleCalendar());
elDefaultPin.addEventListener("click", () => {
  map.flyTo([DEFAULT_VIEW.lat, DEFAULT_VIEW.lng], DEFAULT_VIEW.zoom, { duration: 0.85 });
});

elCalPrev.addEventListener("click", () => {
  ensureMonthAndRender(shiftMonth(state.shownMonth, -1));
});
elCalNext.addEventListener("click", () => {
  const next = shiftMonth(state.shownMonth, 1);
  if (next.getTime() <= startOfMonth(new Date()).getTime()) {
    ensureMonthAndRender(next);
  }
});

document.addEventListener("pointerdown", (e) => {
  if (!state.calendarOpen) return;
  if (!elPopover.contains(e.target) && !elBtnDate.contains(e.target)) {
    toggleCalendar(false);
  }
});

document.addEventListener("keydown", (e) => {
  if (e.target && ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) return;
  if (e.key === "Escape" && state.calendarOpen) {
    toggleCalendar(false);
  } else if (e.key === "ArrowLeft" && !elBtnPrev.disabled) {
    stepDate(-1);
  } else if (e.key === "ArrowRight" && !elBtnNext.disabled) {
    stepDate(1);
  } else if ((e.key === "h" || e.key === "H") && !elBtnToday.hidden) {
    goToLatest();
  }
});

map.on("move zoom resize", updateDefaultPin);
window.addEventListener("resize", updateDefaultPin);

map.on("moveend zoomend", () => {
  saveView();
  updateDefaultPin();
  // Re-evaluación instantánea con los datos ya cacheados mientras se agenda la consulta si hace falta
  recomputePassesForCurrentViewport();
  applySelectionForCurrentViewport();

  clearTimeout(state.moveTimer);
  state.moveTimer = setTimeout(() => {
    refreshViewportData();
  }, 420);
});

// Arranque inicial
saveView();
updateDefaultPin();
refreshViewportData();
