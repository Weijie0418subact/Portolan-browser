const {
  app,
  BrowserWindow,
  WebContentsView,
  ipcMain,
  session,
  dialog,
  nativeImage,
  nativeTheme,
  protocol,
  Menu,
  shell,
  clipboard,
  screen
} = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const https = require('https');
const { pathToFileURL } = require('url');
const ExtensionManager = require('./extensions');
const AdBlocker = require('./adblock');
const { PortableStore, makeId } = require('./store');
const { CookieManager } = require('./cookie-manager');
const { GitHubUpdater } = require('./updater');
const { GistSyncManager } = require('./sync');

// ==========================================
// 1. Portolan 攜帶模式路徑與自訂資源協定（必須在 ready 前執行）
// ==========================================
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'portolan-asset',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true
    }
  }
]);

function getPortableRoot() {
  if (!app.isPackaged) return __dirname;
  if (process.env.PORTABLE_EXECUTABLE_DIR) {
    return process.env.PORTABLE_EXECUTABLE_DIR;
  }
  if (process.platform === 'darwin') {
    return path.resolve(app.getPath('exe'), '../../../..');
  }
  return path.dirname(app.getPath('exe'));
}

const PORTABLE_ROOT = getPortableRoot();
const USER_DATA_DIR = path.join(PORTABLE_ROOT, 'UserData');
const CACHE_DIR = path.join(USER_DATA_DIR, 'Cache');
const FAVICON_CACHE_DIR = path.join(USER_DATA_DIR, 'FaviconCache');

fs.mkdirSync(CACHE_DIR, { recursive: true });
fs.mkdirSync(FAVICON_CACHE_DIR, { recursive: true });

app.setName('Portolan');
app.setPath('userData', USER_DATA_DIR);
app.setPath('sessionData', USER_DATA_DIR);
app.setPath('cache', CACHE_DIR);
app.commandLine.appendSwitch('disk-cache-dir', CACHE_DIR);
app.commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport');

// 統一設定標準 Chromium User-Agent（涵蓋 Worker、Iframe 與 ServiceWorker，提升網站相容性）
const CLEAN_CHROME_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome || '134.0.0.0'} Safari/537.36`;
app.userAgentFallback = CLEAN_CHROME_UA;

const APP_ICON_PATH = path.join(__dirname, 'assets', 'icon.png');
const INTERNAL_HTML_PATH = path.join(__dirname, 'internal.html');
const INTERNAL_HTML_URL = pathToFileURL(INTERNAL_HTML_PATH).href;
const INTERNAL_HTML_URL_LOWER = INTERNAL_HTML_URL.toLowerCase();
const OVERLAY_HTML_PATH = path.join(__dirname, 'overlay.html');
const ERROR_PAGE_PREFIX = 'portolan-asset://error/';

if (process.platform === 'win32') {
  app.setAppUserModelId('com.custom.portolan');
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

// ==========================================
// 2. 常數、模組與核心狀態
// ==========================================
const TAB_BAR_HEIGHT = 40;
const NAV_BAR_HEIGHT = 46;
const BOOKMARKS_BAR_HEIGHT = 34;
const PERMISSION_BAR_HEIGHT = 46;
const CWS_BAR_HEIGHT = 44;
const UPDATE_BAR_HEIGHT = 44;
const STATUS_BAR_HEIGHT = 26;
const SPLIT_GAP_WIDTH = 6;
const SPLIT_ACTIVE_HEADER = 3;

const ZOOM_LEVELS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0, 4.0, 5.0];

const BUILTIN_WALLPAPERS_DIR = path.join(__dirname, 'assets', 'wallpapers');
const CWS_HOME_URL = 'https://chromewebstore.google.com/';

const MOBILE_USER_AGENT =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36';

const FORCE_DARK_CSS = `
  html {
    filter: invert(0.92) hue-rotate(180deg) !important;
    background-color: #111214 !important;
  }
  img, video, picture, canvas, svg, iframe, [style*="background-image"] {
    filter: invert(1) hue-rotate(180deg) !important;
  }
`;

const GROUP_COLORS = {
  blue: { label: '海洋藍', hex: '#4c8df6' },
  green: { label: '森翠綠', hex: '#34a853' },
  red: { label: '珊瑚紅', hex: '#ea4335' },
  yellow: { label: '琥珀黃', hex: '#fbbc04' },
  purple: { label: '暮光紫', hex: '#a142f4' },
  cyan: { label: '青瓷藍', hex: '#24c1e0' },
  pink: { label: '櫻花粉', hex: '#f538a0' },
  orange: { label: '暖陽橘', hex: '#fa903e' }
};

const INTERNAL_ROUTES = {
  newtab: '新分頁',
  settings: '設定',
  cookies: 'Cookie 與網站資料',
  bookmarks: '書籤管理員',
  history: '瀏覽紀錄',
  downloads: '下載項目'
};

const INTERNAL_COMMAND_SUGGESTIONS = [
  { route: 'chrome://settings', title: '瀏覽器設定', keywords: 'settings 設定 主題 同步 更新 權限' },
  { route: 'chrome://bookmarks', title: '書籤管理員', keywords: 'bookmarks 書籤 資料夾 匯入 匯出' },
  { route: 'chrome://history', title: '瀏覽紀錄', keywords: 'history 歷史 瀏覽紀錄' },
  { route: 'chrome://downloads', title: '下載項目', keywords: 'downloads 下載 檔案' },
  { route: 'chrome://cookies', title: 'Cookie 與網站資料', keywords: 'cookies 網站資料 快取' },
  { route: 'chrome://extensions', title: '擴充功能側邊欄', keywords: 'extensions 擴充 外掛 crx' },
  { route: 'chrome://adblock', title: '廣告與追蹤器攔截', keywords: 'adblock 廣告 攔截 白名單' }
];

const PERMISSION_LABELS = {
  media: '攝影機 / 麥克風',
  geolocation: '位置資訊',
  notifications: '桌面通知',
  midi: 'MIDI 裝置',
  midiSysex: 'MIDI SysEx',
  pointerLock: '滑鼠游標鎖定',
  'clipboard-read': '讀取剪貼簿',
  displayCapture: '螢幕錄製與分享',
  sensors: '動作感測器',
  speakerSelection: '音訊輸出裝置',
  windowManagement: '多螢幕視窗管理'
};

const PRESET_OVERLAY_PALETTE = {
  dark: {
    'chrome-blue': { focus: '#1f2020', blur: '#18191a', toolbar: '#3c3c3c', symFocus: '#e3e3e3', symBlur: '#9aa0a6', accent: '#a8c7fa' },
    slate: { focus: '#16181d', blur: '#111317', toolbar: '#2b2f38', symFocus: '#e3e3e3', symBlur: '#94a3b8', accent: '#cbd5e1' },
    ocean: { focus: '#0f1f26', blur: '#0b171d', toolbar: '#1e3640', symFocus: '#e2f1f5', symBlur: '#8eaeb8', accent: '#67e8f9' },
    forest: { focus: '#142119', blur: '#0f1913', toolbar: '#24382c', symFocus: '#e2efe7', symBlur: '#8fa99a', accent: '#86efac' },
    rose: { focus: '#26161c', blur: '#1d1115', toolbar: '#3d252e', symFocus: '#f5e4eb', symBlur: '#b594a1', accent: '#fda4af' },
    amber: { focus: '#231c13', blur: '#1b150e', toolbar: '#3a2f20', symFocus: '#f5ebd9', symBlur: '#b3a38d', accent: '#fcd34d' },
    dusk: { focus: '#1b1728', blur: '#14111e', toolbar: '#2f2944', symFocus: '#eae5f8', symBlur: '#9d95b8', accent: '#c4b5fd' },
    nord: { focus: '#222731', blur: '#1b1f27', toolbar: '#353c4a', symFocus: '#eceff4', symBlur: '#9aa5b8', accent: '#88c0d0' }
  },
  light: {
    'chrome-blue': { focus: '#d3e3fd', blur: '#e7edf6', toolbar: '#ffffff', symFocus: '#1f1f1f', symBlur: '#5f6368', accent: '#0b57d0' },
    slate: { focus: '#dce3ec', blur: '#eaedf2', toolbar: '#ffffff', symFocus: '#1e293b', symBlur: '#475569', accent: '#334155' },
    ocean: { focus: '#cdeef5', blur: '#e3f4f8', toolbar: '#ffffff', symFocus: '#0e2c36', symBlur: '#4a6b75', accent: '#0e7490' },
    forest: { focus: '#d1f2de', blur: '#e5f6ec', toolbar: '#ffffff', symFocus: '#132a1d', symBlur: '#4b6355', accent: '#15803d' },
    rose: { focus: '#fddde3', blur: '#f8eaed', toolbar: '#ffffff', symFocus: '#331620', symBlur: '#6d4b57', accent: '#be123c' },
    amber: { focus: '#fde9bf', blur: '#f7efe0', toolbar: '#ffffff', symFocus: '#302310', symBlur: '#6d5c45', accent: '#b45309' },
    dusk: { focus: '#e3dcfe', blur: '#eeebfa', toolbar: '#ffffff', symFocus: '#21183a', symBlur: '#5a5073', accent: '#6d28d9' },
    nord: { focus: '#d5dde9', blur: '#e6ebf2', toolbar: '#f7f9fc', symFocus: '#2e3440', symBlur: '#4c566a', accent: '#4c6d99' }
  }
};

const store = new PortableStore(USER_DATA_DIR);
const extManager = new ExtensionManager(USER_DATA_DIR);
const adBlocker = new AdBlocker(USER_DATA_DIR);
const cookieManager = new CookieManager(USER_DATA_DIR);
const gistSync = new GistSyncManager(USER_DATA_DIR);
const updater = new GitHubUpdater({
  app,
  userDataDir: USER_DATA_DIR,
  appDir: __dirname,
  currentVersion: app.getVersion()
});

let mainWindow = null;
let overlayView = null;
let overlayReady = false;
let pendingOverlayPayload = null;
let incognitoSession = null;
const incognitoPermissions = new Map();

const tabs = new Map();
const tabGroups = new Map();
const closedTabsStack = []; // { url, title, favicon, pinned }
const activeDownloads = new Map();

const pendingPermissionQueue = [];
let activePermissionPrompt = null;

let activeTabId = null;
let splitPair = null; // null | { leftId, rightId, ratio: 0.5 }
let activePanel = null;
let findState = { open: false, query: '', activeMatch: 0, totalMatches: 0, matchCase: false };

// 浮動彈出層狀態 (overlayView)
let overlayState = {
  mode: null, // null | 'omnibox' | 'palette' | 'find' | 'bookmark-edit' | 'tab-group-edit' | 'downloads' | 'zoom'
  x: 0,
  y: 0,
  width: 0,
  height: 0,
  maxHeight: 500
};

// Omnibox 自動完成即時狀態
let omniboxSession = {
  rawQuery: '',
  items: [],
  selectedIndex: 0,
  rect: null,
  liveReq: null,
  debounceTimer: null
};

const dismissedCwsIds = new Set();
let isWindowFocused = true;
let isHtmlFullscreen = false;
let nextTabId = 1;
let stateThrottleTimer = null;
let sessionSaveTimer = null;
let windowStateTimer = null;
let extPopupWin = null;
let extPopupExtId = '';
let extPopupAnchor = null; // { x, y } in mainWindow content DIP
let lastExtPopupClosed = { extId: '', time: 0 };

function isInternalHtmlUrl(rawUrl) {
  return String(rawUrl || '').toLowerCase().startsWith(INTERNAL_HTML_URL_LOWER);
}

function isErrorPageUrl(rawUrl) {
  return String(rawUrl || '').toLowerCase().startsWith(ERROR_PAGE_PREFIX);
}

function parseInternalRouteInfo(rawUrl) {
  const s = String(rawUrl || '').trim();
  const m = s.match(/^(?:chrome|portolan|portable):\/\/([a-z]+)\/?(\?.*)?$/i);
  if (m) {
    const route = m[1].toLowerCase();
    if (INTERNAL_ROUTES[route]) {
      return { route, query: m[2] || '' };
    }
  }
  if (isInternalHtmlUrl(s)) {
    const hash = s.split('#')[1] || 'newtab';
    const qIdx = hash.indexOf('?');
    const route = (qIdx >= 0 ? hash.slice(0, qIdx) : hash).toLowerCase();
    const query = qIdx >= 0 ? hash.slice(qIdx) : '';
    return { route: INTERNAL_ROUTES[route] ? route : 'newtab', query };
  }
  return null;
}

function parseInternalRoute(rawUrl) {
  const info = parseInternalRouteInfo(rawUrl);
  return info ? info.route : null;
}

function getActiveCwsInfo() {
  const activeTab = activeTabId ? tabs.get(activeTabId) : null;
  if (!activeTab || activeTab.isInternal || !activeTab.url) return null;
  const extId = ExtensionManager.parseWebStoreExtensionId(activeTab.url);
  if (!extId || dismissedCwsIds.has(extId)) return null;
  return {
    id: extId,
    installed: extManager.isInstalledByCwsId(extId),
    title: activeTab.title || 'Chrome 擴充功能'
  };
}

function shouldShowUpdateBar() {
  const st = updater.getState();
  if (st.status === 'downloading' || st.status === 'applying') return true;
  if (st.status === 'available' && st.latestVersion && st.dismissedVersion !== st.latestVersion) return true;
  return false;
}

function getSidePanelWidth() {
  return store.getSettings().sidePanelWidth || 360;
}

// 頁面搜尋 Ctrl+F 已改為右上角浮動膠囊，不再推擠網頁高度！
function getTopBarHeight() {
  if (isHtmlFullscreen) return 0;
  const s = store.getSettings();
  return (
    (s.tabBarPosition !== 'bottom' ? TAB_BAR_HEIGHT : 0) +
    NAV_BAR_HEIGHT +
    (s.showBookmarksBar && s.bookmarksBarPosition !== 'bottom' ? BOOKMARKS_BAR_HEIGHT : 0) +
    (activePermissionPrompt ? PERMISSION_BAR_HEIGHT : 0) +
    (getActiveCwsInfo() ? CWS_BAR_HEIGHT : 0) +
    (shouldShowUpdateBar() ? UPDATE_BAR_HEIGHT : 0)
  );
}

function getBottomBarHeight() {
  if (isHtmlFullscreen) return 0;
  const s = store.getSettings();
  return (
    (s.tabBarPosition === 'bottom' ? TAB_BAR_HEIGHT : 0) +
    (s.showBookmarksBar && s.bookmarksBarPosition === 'bottom' ? BOOKMARKS_BAR_HEIGHT : 0) +
    (s.showStatusBar ? STATUS_BAR_HEIGHT : 0)
  );
}

function isSplitModeVisible() {
  if (!splitPair) return false;
  if (!tabs.has(splitPair.leftId) || !tabs.has(splitPair.rightId)) {
    splitPair = null;
    return false;
  }
  return activeTabId === splitPair.leftId || activeTabId === splitPair.rightId;
}

function isSafeFavicon(url) {
  return typeof url === 'string' && /^(https?:|data:image\/)/i.test(url);
}

function getOrigin(url) {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

function getHostname(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.hostname;
    }
  } catch {}
  return '';
}

function isLocalOrPrivateHost(input) {
  return /^(localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3})(:\d+)?([/?#]|$)/i.test(
    input
  );
}

function looksLikeDirectUrl(raw) {
  const s = String(raw || '').trim();
  if (!s || /\s/.test(s)) return false;
  if (/^(https?|file|about|chrome|portolan|portable|chrome-extension|view-source):/i.test(s)) return true;
  if (isLocalOrPrivateHost(s)) return true;
  return (
    /^([\w-]+\.)+[a-z]{2,}(:\d+)?([/?#]|$)/i.test(s) ||
    /^\d{1,3}(\.\d{1,3}){3}(:\d+)?([/?#]|$)/.test(s)
  );
}

function normalizeUrl(input) {
  const raw = (input || '').trim();
  if (!raw) return 'chrome://newtab';

  const internalInfo = parseInternalRouteInfo(raw);
  if (internalInfo) return `chrome://${internalInfo.route}${internalInfo.query}`;

  if (/^(https?|file|about|chrome-extension|view-source):/i.test(raw)) {
    if (
      store.getSettings().httpsFirst &&
      /^http:\/\//i.test(raw) &&
      !isLocalOrPrivateHost(raw.replace(/^http:\/\//i, ''))
    ) {
      return raw.replace(/^http:\/\//i, 'https://');
    }
    return raw;
  }
  if (isLocalOrPrivateHost(raw)) {
    return `http://${raw}`;
  }
  if (
    /^([\w-]+\.)+[a-z]{2,}(:\d+)?([/?#]|$)/i.test(raw) ||
    /^\d{1,3}(\.\d{1,3}){3}(:\d+)?([/?#]|$)/.test(raw)
  ) {
    return `https://${raw}`;
  }
  return store.getSearchUrl(raw);
}

function resolveEffectiveMode(settings) {
  if (settings.theme === 'system') {
    return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  }
  return settings.theme === 'light' ? 'light' : 'dark';
}

function getContrastInkHex(hex) {
  const clean = String(hex || '').replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return '#ffffff';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luma > 0.62 ? '#111827' : '#ffffff';
}

function getOverlayThemePayload() {
  const settings = store.getSettings();
  const mode = resolveEffectiveMode(settings);
  const isLight = mode === 'light';
  const presetMap = PRESET_OVERLAY_PALETTE[mode];
  const palette = presetMap[settings.themePreset] || presetMap['chrome-blue'];
  const accent = /^#[0-9a-fA-F]{6}$/.test(settings.accentColor) ? settings.accentColor : palette.accent;
  return {
    isLight,
    accent,
    accentInk: getContrastInkHex(accent),
    surface: isLight ? '#ffffff' : '#252629',
    surfaceElevated: isLight ? '#f2f5fa' : '#2e3035',
    border: isLight ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.13)'
  };
}

function getOverlayColors(settings, focused) {
  const mode = resolveEffectiveMode(settings);
  const presetMap = PRESET_OVERLAY_PALETTE[mode];
  const palette = presetMap[settings.themePreset] || presetMap['chrome-blue'];
  const isBottomTabs = settings.tabBarPosition === 'bottom';
  const color = isBottomTabs ? palette.toolbar : (focused ? palette.focus : palette.blur);
  const symbolColor = focused ? palette.symFocus : palette.symBlur;
  return { color, symbolColor, height: isBottomTabs ? NAV_BAR_HEIGHT : TAB_BAR_HEIGHT };
}

function updateTitleBarOverlay() {
  if (!mainWindow || mainWindow.isDestroyed() || process.platform === 'darwin' || !mainWindow.setTitleBarOverlay) {
    return;
  }
  try {
    mainWindow.setTitleBarOverlay(getOverlayColors(store.getSettings(), isWindowFocused));
  } catch {}
}

function applyNativeTheme() {
  const settings = store.getSettings();
  nativeTheme.themeSource = settings.theme;
  updateTitleBarOverlay();
  broadcastInternal({ type: 'settings', settings });
}

function showShellToast(message, isError = false) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('ui:toast', { message, isError });
}

function broadcastInternal(payload) {
  for (const tab of tabs.values()) {
    if (tab.isInternal && tab.view && !tab.view.webContents.isDestroyed()) {
      tab.view.webContents.send('internal:event', payload);
    }
  }
}

function findTabByWebContents(wc) {
  if (!wc) return null;
  for (const tab of tabs.values()) {
    if (tab.view && tab.view.webContents.id === wc.id) return tab;
  }
  return null;
}

function getCleanChromeUserAgent(rawUa) {
  return String(rawUa || '')
    .replace(/\s*Electron\/[\d.]+/gi, '')
    .replace(/\s*Portolan\/[\d.]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function getIncognitoSession() {
  if (incognitoSession) return incognitoSession;
  incognitoSession = session.fromPartition('portolan-incognito', { cache: false });
  incognitoSession.setUserAgent(getCleanChromeUserAgent(incognitoSession.getUserAgent()));
  attachPrivacyHeaders(incognitoSession);
  adBlocker.attach(
    incognitoSession,
    (webContentsId) => handleAdBlocked(webContentsId),
    (webContentsId) => getPageInfoForWebContentsId(webContentsId)
  );
  setupDownloadHandler(incognitoSession);
  setupPermissionHandler(incognitoSession, true);
  cookieManager.attach(incognitoSession);
  return incognitoSession;
}

function getActiveTabSession() {
  const tab = activeTabId ? tabs.get(activeTabId) : null;
  return tab && tab.isIncognito ? getIncognitoSession() : session.defaultSession;
}

function cleanupIncognitoIfEmpty() {
  const hasIncognito = Array.from(tabs.values()).some((t) => t.isIncognito);
  if (!hasIncognito && incognitoSession) {
    incognitoPermissions.clear();
    incognitoSession.clearStorageData().catch(() => {});
    incognitoSession.clearCache().catch(() => {});
  }
}

function getPageInfoForWebContentsId(webContentsId) {
  for (const tab of tabs.values()) {
    if (tab.view && !tab.view.webContents.isDestroyed() && tab.view.webContents.id === webContentsId) {
      return { host: getHostname(tab.url), url: tab.url };
    }
  }
  return { host: '', url: '' };
}

function handleAdBlocked(webContentsId) {
  for (const tab of tabs.values()) {
    if (tab.view && !tab.view.webContents.isDestroyed() && tab.view.webContents.id === webContentsId) {
      tab.blockedCount += 1;
      break;
    }
  }
  scheduleStateUpdate();
}

function scheduleSessionSave() {
  if (sessionSaveTimer) return;
  sessionSaveTimer = setTimeout(() => {
    sessionSaveTimer = null;
    persistSessionNow();
  }, 1000);
}

function persistSessionNow() {
  const regularTabs = Array.from(tabs.values()).filter((t) => !t.isIncognito);
  if (regularTabs.length === 0) return;
  const activeIndex = Math.max(0, regularTabs.findIndex((t) => t.id === activeTabId));
  store.saveSession(
    regularTabs.map((t) => ({ url: t.url || 'chrome://newtab', pinned: Boolean(t.pinned) })),
    activeIndex
  );
}

function scheduleWindowStateSave() {
  if (windowStateTimer) clearTimeout(windowStateTimer);
  windowStateTimer = setTimeout(() => {
    windowStateTimer = null;
    saveWindowStateNow();
  }, 400);
}

function saveWindowStateNow() {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isFullScreen()) return;
  const isMaximized = mainWindow.isMaximized();
  const bounds = isMaximized ? mainWindow.getNormalBounds() : mainWindow.getBounds();
  store.saveWindowState({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    isMaximized
  });
}

// ==========================================
// 2.5 宣告式視圖與浮動彈出層同步引擎 (Single / Split / Overlay)
// ==========================================
function computeFindOverlayBounds(winWidth, topHeight, panelWidth) {
  const w = 382;
  const h = 70;
  const availRight = Math.max(w + 16, winWidth - panelWidth);
  return {
    x: Math.max(8, availRight - w - 10),
    y: Math.max(4, topHeight + 4),
    width: w,
    height: h,
    maxHeight: h
  };
}

function syncContentViews() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const [width, height] = mainWindow.getContentSize();
  const topHeight = getTopBarHeight();
  const bottomHeight = getBottomBarHeight();
  const panelWidth = !isHtmlFullscreen && activePanel ? getSidePanelWidth() : 0;
  const availWidth = Math.max(0, width - panelWidth);
  const availHeight = Math.max(0, height - topHeight - bottomHeight);

  const desiredViews = [];

  if (isSplitModeVisible()) {
    const leftTab = tabs.get(splitPair.leftId);
    const rightTab = tabs.get(splitPair.rightId);
    if (leftTab && rightTab) {
      if (leftTab.isSleeping || !leftTab.view) wakeTabIfSleeping(leftTab);
      if (rightTab.isSleeping || !rightTab.view) wakeTabIfSleeping(rightTab);

      const ratio = Math.min(0.78, Math.max(0.22, Number(splitPair.ratio) || 0.5));
      const usableW = Math.max(0, availWidth - SPLIT_GAP_WIDTH);
      const leftW = Math.round(usableW * ratio);
      const rightW = Math.max(0, usableW - leftW);
      const paneY = isHtmlFullscreen ? 0 : topHeight + SPLIT_ACTIVE_HEADER;
      const paneH = isHtmlFullscreen ? availHeight : Math.max(0, availHeight - SPLIT_ACTIVE_HEADER);

      if (leftTab.view) {
        desiredViews.push(leftTab.view);
        leftTab.view.setBounds({ x: 0, y: paneY, width: leftW, height: paneH });
      }
      if (rightTab.view) {
        desiredViews.push(rightTab.view);
        rightTab.view.setBounds({ x: leftW + SPLIT_GAP_WIDTH, y: paneY, width: rightW, height: paneH });
      }
    }
  } else if (activeTabId && tabs.has(activeTabId)) {
    const activeTab = tabs.get(activeTabId);
    if (activeTab.isSleeping || !activeTab.view) wakeTabIfSleeping(activeTab);
    if (activeTab.view) {
      desiredViews.push(activeTab.view);
      activeTab.view.setBounds({
        x: 0,
        y: topHeight,
        width: availWidth,
        height: availHeight
      });
    }
  }

  // 若沒有其他暫態彈出層但 findState.open 為真，自動掛載右上角浮動搜尋膠囊
  if (!overlayState.mode && findState.open && !isHtmlFullscreen) {
    const fb = computeFindOverlayBounds(width, topHeight, panelWidth);
    overlayState = { mode: 'find', ...fb };
  }

  if (overlayView && overlayReady && overlayState.mode && !isHtmlFullscreen) {
    if (overlayState.mode === 'find') {
      const fb = computeFindOverlayBounds(width, topHeight, panelWidth);
      overlayState.x = fb.x;
      overlayState.y = fb.y;
      overlayState.width = fb.width;
    } else if (overlayState.mode === 'palette') {
      const pw = Math.min(604, Math.max(360, width - 32));
      overlayState.width = pw;
      overlayState.x = Math.round((width - pw) / 2);
      overlayState.y = Math.max(46, topHeight + 8);
    }

    const clampedW = Math.min(width, Math.max(160, Math.round(overlayState.width || 320)));
    const clampedH = Math.min(
      Math.max(56, height - 16),
      Math.max(56, Math.min(overlayState.maxHeight || 520, Math.round(overlayState.height || 120)))
    );
    const clampedX = Math.max(0, Math.min(width - clampedW, Math.round(overlayState.x || 0)));
    const clampedY = Math.max(0, Math.min(height - clampedH, Math.round(overlayState.y || 0)));

    desiredViews.push(overlayView);
    overlayView.setBounds({
      x: clampedX,
      y: clampedY,
      width: clampedW,
      height: clampedH
    });
  }

  // 最小差異協調 contentView.children，確保層級順序（Overlay 永遠在最上層）
  const currentChildren = mainWindow.contentView.children || [];
  for (const child of [...currentChildren]) {
    if (!desiredViews.includes(child)) {
      try {
        mainWindow.contentView.removeChildView(child);
      } catch {}
    }
  }
  for (let i = 0; i < desiredViews.length; i++) {
    const v = desiredViews[i];
    const curList = mainWindow.contentView.children || [];
    if (curList[i] !== v) {
      try {
        if (curList.includes(v)) mainWindow.contentView.removeChildView(v);
        mainWindow.contentView.addChildView(v, i);
      } catch {
        try {
          mainWindow.contentView.addChildView(v);
        } catch {}
      }
    }
  }
}

function updateActiveViewBounds() {
  syncContentViews();
}

function showOverlay(mode, bounds, renderPayload, focusOverlay = false) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!overlayView) ensureOverlayView();
  overlayState = {
    mode,
    x: bounds.x || 0,
    y: bounds.y || 0,
    width: bounds.width || 360,
    height: bounds.height || 140,
    maxHeight: bounds.maxHeight || 520
  };
  const fullPayload = {
    mode,
    theme: getOverlayThemePayload(),
    ...renderPayload
  };
  if (!overlayReady) {
    pendingOverlayPayload = { payload: fullPayload, focusOverlay };
    return;
  }
  syncContentViews();
  overlayView.webContents.send('overlay:render', fullPayload);
  if (focusOverlay) {
    overlayView.webContents.focus();
  }
}

function closeTransientOverlay(refocusActivePage = false) {
  if (!overlayState.mode) return;
  if (overlayState.mode === 'find') return; // 浮動搜尋列僅由 Esc 或關閉鈕關閉
  if (omniboxSession.debounceTimer) {
    clearTimeout(omniboxSession.debounceTimer);
    omniboxSession.debounceTimer = null;
  }
  if (omniboxSession.liveReq) {
    try { omniboxSession.liveReq.destroy(); } catch {}
    omniboxSession.liveReq = null;
  }
  overlayState.mode = null;
  if (findState.open && !isHtmlFullscreen) {
    const [w] = mainWindow ? mainWindow.getContentSize() : [1200];
    const panelW = activePanel ? getSidePanelWidth() : 0;
    const fb = computeFindOverlayBounds(w, getTopBarHeight(), panelW);
    showOverlay('find', fb, { findState, focusInput: false }, false);
  } else {
    syncContentViews();
  }
  if (refocusActivePage) {
    const tab = activeTabId ? tabs.get(activeTabId) : null;
    if (tab && tab.view && !tab.view.webContents.isDestroyed()) {
      tab.view.webContents.focus();
    }
  }
}

function sendState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const settings = store.getSettings();
  const activeTab = activeTabId ? tabs.get(activeTabId) : null;
  const wc = activeTab && activeTab.view && !activeTab.view.webContents.isDestroyed()
    ? activeTab.view.webContents
    : null;
  const navHistory = wc ? wc.navigationHistory : null;
  const currentUrl = activeTab ? activeTab.url : '';
  const activeHost = getHostname(currentUrl);
  const activeDownloadCount = Array.from(activeDownloads.values()).filter(
    (d) => d.getState() === 'progressing'
  ).length;
  const sleepingCount = Array.from(tabs.values()).filter((t) => t.isSleeping).length;
  const splitVisible = isSplitModeVisible();

  mainWindow.webContents.send('browser:state', {
    tabs: Array.from(tabs.values()).map((t) => ({
      id: t.id,
      title: t.title || '新分頁',
      url: t.url,
      favicon: t.favicon || '',
      isLoading: t.isLoading,
      blockedCount: t.blockedCount,
      pinned: Boolean(t.pinned),
      groupId: t.groupId || null,
      isIncognito: Boolean(t.isIncognito),
      isSleeping: Boolean(t.isSleeping),
      isAudible: Boolean(t.isAudible),
      isMuted: Boolean(t.isMuted),
      forceDark: Boolean(t.forceDark),
      mobileMode: Boolean(t.mobileMode),
      inSplit: Boolean(splitPair && (t.id === splitPair.leftId || t.id === splitPair.rightId))
    })),
    tabGroups: Array.from(tabGroups.values()),
    activeTabId,
    splitView: splitPair
      ? {
          active: splitVisible,
          leftId: splitPair.leftId,
          rightId: splitPair.rightId,
          ratio: splitPair.ratio,
          focusedSide: activeTabId === splitPair.rightId ? 'right' : 'left'
        }
      : null,
    activePanel,
    sidePanelWidth: settings.sidePanelWidth || 360,
    toolbarButtons: settings.toolbarButtons,
    theme: settings.theme,
    themePreset: settings.themePreset,
    accentColor: settings.accentColor,
    showBookmarksBar: settings.showBookmarksBar,
    tabBarPosition: settings.tabBarPosition || 'top',
    bookmarksBarPosition: settings.bookmarksBarPosition || 'top',
    showStatusBar: settings.showStatusBar,
    findState,
    permissionPrompt: activePermissionPrompt
      ? {
          id: activePermissionPrompt.id,
          origin: activePermissionPrompt.origin,
          permission: activePermissionPrompt.permission,
          label: activePermissionPrompt.label,
          isIncognito: activePermissionPrompt.isIncognito
        }
      : null,
    cwsPrompt: getActiveCwsInfo(),
    updatePrompt: shouldShowUpdateBar() ? updater.getState() : null,
    isWindowFocused,
    activeUrl: currentUrl,
    activeHost,
    activeIsIncognito: activeTab ? Boolean(activeTab.isIncognito) : false,
    activeForceDark: activeTab ? Boolean(activeTab.forceDark) : false,
    activeMobileMode: activeTab ? Boolean(activeTab.mobileMode) : false,
    activeZoomFactor: activeTab ? activeTab.zoomFactor || 1 : 1,
    activeBlockedCount: activeTab ? activeTab.blockedCount : 0,
    isSiteWhitelisted: Boolean(activeHost && adBlocker.isSiteWhitelisted(activeHost)),
    activeDownloadCount,
    sleepingCount,
    canGoBack: navHistory ? navHistory.canGoBack() : false,
    canGoForward: navHistory ? navHistory.canGoForward() : false,
    isLoading: activeTab ? activeTab.isLoading : false,
    isBookmarked: Boolean(currentUrl && !currentUrl.startsWith('chrome://') && store.isBookmarked(currentUrl)),
    bookmarks: store.getBookmarks(),
    readingList: store.getReadingList(),
    recentHistory: store.getHistory('', 60),
    downloads: store.getDownloads().slice(0, 40),
    notes: store.getNotes(),
    extensions: extManager.list(),
    activeExtPopupId: extPopupWin && !extPopupWin.isDestroyed() ? extPopupExtId : '',
    extensionsDir: extManager.extensionsDir,
    adblock: adBlocker.getState(),
    userDataDir: USER_DATA_DIR
  });

  // 若下載彈出層或縮放彈出層正在開啟，同步即時進度／數值
  if (overlayReady && overlayView && !overlayView.webContents.isDestroyed()) {
    if (overlayState.mode === 'downloads') {
      overlayView.webContents.send('overlay:render', {
        mode: 'downloads',
        theme: getOverlayThemePayload(),
        downloads: store.getDownloads().slice(0, 8)
      });
    } else if (overlayState.mode === 'zoom') {
      overlayView.webContents.send('overlay:render', {
        mode: 'zoom',
        theme: getOverlayThemePayload(),
        zoomFactor: activeTab ? activeTab.zoomFactor || 1 : 1
      });
    }
  }
}

function scheduleStateUpdate() {
  if (stateThrottleTimer) return;
  stateThrottleTimer = setTimeout(() => {
    stateThrottleTimer = null;
    sendState();
  }, 220);
}

// ==========================================
// 2.8 Omnibox 智慧建議、即時運算與線上搜尋自動完成
// ==========================================
function tryEvalMathExpression(raw) {
  const s = String(raw || '').trim();
  if (!s || s.length > 64) return null;
  if (!/^[0-9+\-*/%^().\s]+$/.test(s)) return null;
  if (!/[+\-*/%^]/.test(s.replace(/^-/, ''))) return null;
  // 排除純日期或 IP 格式（如 2026-12-30 或 192.168.1.1）
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(s) || /^(\d+\.){2,}\d+$/.test(s)) return null;

  // 簡易安全遞迴下降算術解析器（完全不使用 eval / Function）
  const tokens = s.match(/\d+(?:\.\d+)?|[+\-*/%^()]/g);
  if (!tokens || tokens.join('') !== s.replace(/\s+/g, '')) return null;
  let pos = 0;

  function parseExpr() {
    let val = parseTerm();
    while (pos < tokens.length && (tokens[pos] === '+' || tokens[pos] === '-')) {
      const op = tokens[pos++];
      const right = parseTerm();
      val = op === '+' ? val + right : val - right;
    }
    return val;
  }
  function parseTerm() {
    let val = parsePower();
    while (pos < tokens.length && (tokens[pos] === '*' || tokens[pos] === '/' || tokens[pos] === '%')) {
      const op = tokens[pos++];
      const right = parsePower();
      if ((op === '/' || op === '%') && right === 0) return NaN;
      val = op === '*' ? val * right : op === '/' ? val / right : val % right;
    }
    return val;
  }
  function parsePower() {
    let base = parseUnary();
    if (pos < tokens.length && tokens[pos] === '^') {
      pos++;
      const exp = parsePower();
      base = Math.pow(base, exp);
    }
    return base;
  }
  function parseUnary() {
    if (tokens[pos] === '+') { pos++; return parseUnary(); }
    if (tokens[pos] === '-') { pos++; return -parseUnary(); }
    if (tokens[pos] === '(') {
      pos++;
      const v = parseExpr();
      if (tokens[pos] !== ')') return NaN;
      pos++;
      return v;
    }
    const n = Number(tokens[pos++]);
    return Number.isFinite(n) ? n : NaN;
  }

  try {
    const result = parseExpr();
    if (pos !== tokens.length || !Number.isFinite(result)) return null;
    const rounded = Number(result.toPrecision(12));
    return String(rounded);
  } catch {
    return null;
  }
}

function buildLocalOmniboxSuggestions(rawText, liveSearchPhrases = []) {
  const q = String(rawText || '').trim();
  const qLower = q.toLowerCase();
  const settings = store.getSettings();
  const engineObj = (settings.searchEngines && settings.searchEngines[settings.searchEngine]) || { name: 'Google' };
  const engineName = engineObj.name || 'Google';
  const items = [];
  const usedUrls = new Set();

  if (q) {
    const isUrl = looksLikeDirectUrl(q);
    const directTarget = normalizeUrl(q);
    items.push({
      kind: isUrl ? 'url' : 'search',
      title: q,
      subtitle: isUrl ? `前往 ${directTarget}` : `使用 ${engineName} 搜尋`,
      value: q,
      url: directTarget,
      icon: isUrl ? 'globe' : 'search',
      badge: isUrl ? '直接前往' : `${engineName} 搜尋`
    });
    if (isUrl) usedUrls.add(directTarget.replace(/\/$/, '').toLowerCase());

    const calcVal = tryEvalMathExpression(q);
    if (calcVal !== null && calcVal !== q) {
      items.push({
        kind: 'calc',
        title: `= ${calcVal}`,
        subtitle: `${q} 的計算結果（點擊或按 Enter 複製到剪貼簿）`,
        calcResult: calcVal,
        value: calcVal,
        icon: 'calc',
        badge: '複製結果'
      });
    }
  }

  // 1. 匹配已開啟的分頁（支援一鍵「切換分頁」）
  for (const t of tabs.values()) {
    if (t.id === activeTabId || !t.url || t.url === 'chrome://newtab') continue;
    const hay = `${t.title || ''} ${t.url || ''}`.toLowerCase();
    if (q ? !hay.includes(qLower) : items.length >= 3) continue;
    items.push({
      kind: 'tab',
      tabId: t.id,
      title: t.title || t.url,
      subtitle: t.url,
      value: t.url,
      url: t.url,
      favicon: t.favicon || '',
      icon: 'tab',
      badge: '切換分頁'
    });
    usedUrls.add(t.url.replace(/\/$/, '').toLowerCase());
    if (items.length >= 5) break;
  }

  // 2. 匹配內建系統頁與指令
  if (q) {
    for (const ic of INTERNAL_COMMAND_SUGGESTIONS) {
      if (ic.route.includes(qLower) || ic.title.toLowerCase().includes(qLower) || ic.keywords.includes(qLower)) {
        if (usedUrls.has(ic.route)) continue;
        usedUrls.add(ic.route);
        items.push({
          kind: 'url',
          title: ic.title,
          subtitle: ic.route,
          value: ic.route,
          url: ic.route,
          icon: 'cmd',
          badge: 'Portolan 系統頁'
        });
        if (items.length >= 7) break;
      }
    }
  }

  // 3. 匹配書籤與歷史紀錄
  const localMatches = store.searchLocalSuggestions(q, q ? 6 : 5);
  for (const lm of localMatches) {
    const key = (lm.url || '').replace(/\/$/, '').toLowerCase();
    if (usedUrls.has(key)) continue;
    usedUrls.add(key);
    items.push({
      ...lm,
      value: lm.url
    });
    if (items.length >= 8) break;
  }

  // 4. 線上搜尋引擎即時自動完成詞彙
  for (const phrase of liveSearchPhrases) {
    const p = String(phrase || '').trim();
    if (!p || p.toLowerCase() === qLower) continue;
    if (items.some((x) => x.kind === 'search' && x.title.toLowerCase() === p.toLowerCase())) continue;
    items.push({
      kind: 'search',
      title: p,
      subtitle: `${engineName} 搜尋建議`,
      value: p,
      url: store.getSearchUrl(p),
      icon: 'search',
      badge: ''
    });
    if (items.length >= 10) break;
  }

  return { items: items.slice(0, 10), engineName };
}

function fetchSearchAutocomplete(query, engineKey, onResult) {
  if (omniboxSession.liveReq) {
    try { omniboxSession.liveReq.destroy(); } catch {}
    omniboxSession.liveReq = null;
  }
  const encoded = encodeURIComponent(query);
  const endpoint =
    engineKey === 'duckduckgo'
      ? `https://duckduckgo.com/ac/?q=${encoded}&type=list`
      : engineKey === 'bing'
        ? `https://api.bing.com/osjson.aspx?query=${encoded}`
        : `https://suggestqueries.google.com/complete/search?client=firefox&hl=zh-TW&q=${encoded}`;

  const req = https.get(
    endpoint,
    { headers: { 'User-Agent': CLEAN_CHROME_UA, Accept: 'application/json' } },
    (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return onResult([]);
      }
      const chunks = [];
      let total = 0;
      res.on('data', (c) => {
        total += c.length;
        if (total < 64 * 1024) chunks.push(c);
      });
      res.on('end', () => {
        try {
          const text = Buffer.concat(chunks).toString('utf-8');
          const parsed = JSON.parse(text);
          // OpenSearch JSON 格式: [query, ["sug1", "sug2", ...]] 或 DDG [{phrase: "..."}]
          if (Array.isArray(parsed) && Array.isArray(parsed[1])) {
            return onResult(parsed[1].filter((x) => typeof x === 'string').slice(0, 5));
          }
          if (Array.isArray(parsed) && parsed[0] && typeof parsed[0].phrase === 'string') {
            return onResult(parsed.map((x) => x.phrase).filter(Boolean).slice(0, 5));
          }
        } catch {}
        onResult([]);
      });
    }
  );
  req.on('error', () => onResult([]));
  req.setTimeout(1500, () => {
    req.destroy();
    onResult([]);
  });
  omniboxSession.liveReq = req;
}

function handleOmniboxInput({ text, rect, forceOpen = false }) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const raw = String(text ?? '');
  omniboxSession.rawQuery = raw;
  if (rect && typeof rect.left === 'number') omniboxSession.rect = rect;

  if (!raw.trim() && !forceOpen) {
    if (overlayState.mode === 'omnibox') closeTransientOverlay(false);
    return;
  }

  const { items, engineName } = buildLocalOmniboxSuggestions(raw, []);
  omniboxSession.items = items;
  omniboxSession.selectedIndex = 0;

  if (items.length === 0) {
    if (overlayState.mode === 'omnibox') closeTransientOverlay(false);
    return;
  }

  const r = omniboxSession.rect || { left: 140, bottom: 84, width: 620 };
  const bounds = {
    x: Math.round(r.left - 12),
    y: Math.round(r.bottom - 2),
    width: Math.max(360, Math.round(r.width + 24)),
    height: Math.min(460, items.length * 40 + 58),
    maxHeight: 470
  };
  showOverlay('omnibox', bounds, { items, selectedIndex: 0, engineName }, false);

  // 啟動防抖線上搜尋建議（無痕模式或輸入完整網址時自動停用，保護隱私）
  if (omniboxSession.debounceTimer) {
    clearTimeout(omniboxSession.debounceTimer);
    omniboxSession.debounceTimer = null;
  }
  const activeTab = activeTabId ? tabs.get(activeTabId) : null;
  const settings = store.getSettings();
  const trimmed = raw.trim();
  if (
    trimmed.length >= 1 &&
    settings.searchSuggestions !== false &&
    !(activeTab && activeTab.isIncognito) &&
    !/^[a-z]+:\/\//i.test(trimmed)
  ) {
    omniboxSession.debounceTimer = setTimeout(() => {
      omniboxSession.debounceTimer = null;
      fetchSearchAutocomplete(trimmed, settings.searchEngine, (phrases) => {
        if (overlayState.mode !== 'omnibox' || omniboxSession.rawQuery !== raw || phrases.length === 0) return;
        const merged = buildLocalOmniboxSuggestions(raw, phrases);
        omniboxSession.items = merged.items;
        if (omniboxSession.selectedIndex >= merged.items.length) {
          omniboxSession.selectedIndex = 0;
        }
        showOverlay(
          'omnibox',
          {
            ...bounds,
            height: Math.min(460, merged.items.length * 40 + 58)
          },
          {
            items: merged.items,
            selectedIndex: omniboxSession.selectedIndex,
            engineName: merged.engineName
          },
          false
        );
      });
    }, 120);
  }
}

function executeOmniboxItem(item, openInNewTab = false) {
  closeTransientOverlay(false);
  if (!item) return;

  if (item.kind === 'calc' && item.calcResult) {
    clipboard.writeText(String(item.calcResult));
    showShellToast(`已複製計算結果：${item.calcResult}`);
    return;
  }

  if (item.kind === 'tab' && item.tabId && tabs.has(item.tabId) && !openInNewTab) {
    switchTab(item.tabId);
    return;
  }

  const target = item.value || item.url || '';
  if (!target) return;
  const activeTab = activeTabId ? tabs.get(activeTabId) : null;
  if (openInNewTab || !activeTab) {
    createTab(target, true, {
      incognito: activeTab ? activeTab.isIncognito : false,
      adjacentToTabId: activeTabId,
      openerTabId: activeTabId
    });
  } else {
    navigateTab(activeTab, target);
  }
}

// ==========================================
// 2.9 全域指令面板與分頁快搜 (Ctrl+K / Ctrl+Shift+A)
// ==========================================
function getBrowserCommandsList() {
  const settings = store.getSettings();
  const activeTab = activeTabId ? tabs.get(activeTabId) : null;
  return [
    { id: 'new-tab', title: '新增分頁', desc: '開啟新的空白分頁', shortcut: 'Ctrl+T', keywords: 'new tab 新增分頁', featured: true },
    { id: 'new-incognito', title: '新增無痕隱私分頁', desc: '不留下瀏覽紀錄與 Cookie', shortcut: 'Ctrl+Shift+N', keywords: 'incognito private 無痕 隱私', featured: true },
    {
      id: 'split-toggle',
      title: splitPair ? '關閉雙分頁並排分割畫面' : '開啟雙分頁並排分割畫面 (Split View)',
      desc: '在同一個視窗左右並排同時操作兩個分頁',
      shortcut: 'Alt+Shift+S',
      keywords: 'split view dual 並排 分割 雙畫面',
      icon: 'split',
      featured: true
    },
    { id: 'pip', title: '切換影片子母畫面 (Picture-in-Picture)', desc: '將目前頁面的影片浮動置頂播放', shortcut: 'Alt+P', keywords: 'pip video 子母畫面 浮動影片', featured: true },
    { id: 'translate-page', title: '翻譯目前網頁（Google 翻譯）', desc: '將外語網頁翻譯為繁體中文', keywords: 'translate 翻譯 中文', featured: true },
    { id: 'reopen-closed', title: '重新開啟剛關閉的分頁', desc: `目前可還原 ${closedTabsStack.length} 個分頁`, shortcut: 'Ctrl+Shift+T', keywords: 'reopen undo 重開 還原關閉' },
    { id: 'sleep-background', title: '休眠所有背景分頁（一鍵釋放記憶體）', desc: '保留分頁標題但釋放背景網頁佔用的 RAM', keywords: 'sleep memory ram 休眠 省記憶體 釋放', featured: true },
    { id: 'force-dark', title: activeTab && activeTab.forceDark ? '關閉此頁強制深色模式' : '開啟此頁強制深色模式', desc: '將亮色網頁反轉為護眼深色呈現', keywords: 'dark mode 深色 護眼 夜間' },
    { id: 'screenshot-copy', title: '畫面截圖（複製到剪貼簿）', desc: '擷取目前網頁可視範圍', keywords: 'screenshot capture 截圖 剪貼簿' },
    { id: 'screenshot-save', title: '畫面截圖（儲存 PNG 檔案）', desc: '儲存至下載資料夾', shortcut: 'Ctrl+Shift+S', keywords: 'screenshot save 截圖 存檔' },
    { id: 'export-pdf', title: '將網頁另存為 PDF', desc: '完整匯出背景與排版', shortcut: 'Ctrl+Shift+P', keywords: 'pdf export print 匯出 列印' },
    { id: 'toggle-pin', title: activeTab && activeTab.pinned ? '取消釘選目前分頁' : '釘選目前分頁', desc: '固定於分頁列最左側', keywords: 'pin tab 釘選 固定' },
    { id: 'toggle-mute-all', title: '靜音所有正在播放音訊的分頁', desc: '一鍵安靜所有發聲分頁', keywords: 'mute audio sound 靜音 聲音' },
    { id: 'toggle-bm-bar', title: settings.showBookmarksBar ? '隱藏書籤列' : '顯示書籤列', shortcut: 'Ctrl+Shift+B', keywords: 'bookmarks bar 書籤列' },
    { id: 'toggle-tab-pos', title: settings.tabBarPosition === 'bottom' ? '將分頁列移回視窗頂部' : '將分頁列移至視窗底部', keywords: 'tab bar top bottom 分頁列 置底 置頂' },
    { id: 'open-notes', title: '開啟隨身筆記本（側邊欄）', desc: '記錄靈感與網頁摘錄', keywords: 'notes 筆記 側邊欄' },
    { id: 'open-cookies-editor', title: '編輯目前網站 Cookie（EditThisCookie 模式）', desc: '檢視、新增、修改、鎖定保護、封鎖與 JSON 匯入／匯出', shortcut: 'Ctrl+Shift+E', keywords: 'cookie editthiscookie 編輯 匯出 匯入 保護 封鎖', featured: true },
    { id: 'open-reading', title: '開啟稍後閱讀清單（側邊欄）', keywords: 'reading list 閱讀清單' },
    { id: 'open-bookmarks', title: '開啟書籤管理員', shortcut: 'Ctrl+Shift+O', keywords: 'bookmarks manager 書籤管理' },
    { id: 'open-history', title: '開啟瀏覽紀錄', shortcut: 'Ctrl+H', keywords: 'history 歷史紀錄' },
    { id: 'open-downloads', title: '開啟下載項目管理', shortcut: 'Ctrl+J', keywords: 'downloads 下載管理' },
    { id: 'open-settings', title: '開啟 Portolan 設定', shortcut: 'Ctrl+,', keywords: 'settings preferences 設定' },
    { id: 'devtools', title: '開啟／關閉開發者工具', shortcut: 'F12', keywords: 'devtools inspect 開發者工具 檢查' }
  ];
}

function openCommandPalette(subMode = '') {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const [width] = mainWindow.getContentSize();
  const pw = Math.min(604, Math.max(360, width - 32));
  const folderMap = new Map(store.getFolders().map((f) => [f.id, f.title]));

  showOverlay(
    'palette',
    {
      x: Math.round((width - pw) / 2),
      y: Math.max(46, getTopBarHeight() + 8),
      width: pw,
      height: 452,
      maxHeight: 490
    },
    {
      subMode,
      activeTabId,
      tabs: Array.from(tabs.values()).map((t) => ({
        id: t.id,
        title: t.title || '新分頁',
        url: t.url,
        favicon: t.favicon || '',
        pinned: Boolean(t.pinned),
        isIncognito: Boolean(t.isIncognito),
        isSleeping: Boolean(t.isSleeping),
        isAudible: Boolean(t.isAudible),
        isMuted: Boolean(t.isMuted)
      })),
      closedTabs: [...closedTabsStack]
        .map((ct, idx) => ({ ...ct, stackIndex: idx }))
        .reverse(),
      bookmarks: store
        .getBookmarks()
        .filter((b) => b.type !== 'folder' && b.url)
        .map((b) => ({
          id: b.id,
          title: b.title,
          url: b.url,
          favicon: b.favicon || '',
          folderName: b.parentId && folderMap.has(b.parentId) ? folderMap.get(b.parentId) : ''
        })),
      commands: getBrowserCommandsList()
    },
    true
  );
}

function sleepAllBackgroundTabs() {
  let count = 0;
  for (const tab of tabs.values()) {
    if (tab.id === activeTabId || tab.isSleeping || !tab.view) continue;
    if (splitPair && (tab.id === splitPair.leftId || tab.id === splitPair.rightId)) continue;
    if (tab.isAudible && !tab.isMuted) continue; // 不中斷正在播放音樂的背景分頁
    try {
      tab.view.webContents.close();
    } catch {}
    tab.view = null;
    tab.isSleeping = true;
    tab.isLoading = false;
    tab.isAudible = false;
    count += 1;
  }
  showShellToast(count > 0 ? `已休眠 ${count} 個背景分頁並釋放記憶體` : '目前沒有可休眠的背景分頁');
  sendState();
}

function executeBrowserCommand(cmdId) {
  switch (cmdId) {
    case 'new-tab': createTab('chrome://newtab', true, { focusOmnibox: true }); break;
    case 'new-incognito': createTab('chrome://newtab', true, { incognito: true, focusOmnibox: true }); break;
    case 'split-toggle':
      if (splitPair) closeSplitView();
      else setTimeout(() => openCommandPalette('split'), 20);
      break;
    case 'pip': togglePictureInPictureActiveTab(); break;
    case 'translate-page': translateActiveTab(); break;
    case 'reopen-closed': reopenClosedTab(); break;
    case 'sleep-background': sleepAllBackgroundTabs(); break;
    case 'force-dark': toggleForceDarkActiveTab(); break;
    case 'screenshot-copy': captureActiveTab('copy'); break;
    case 'screenshot-save': captureActiveTab('save'); break;
    case 'export-pdf': exportActiveTabToPdf(); break;
    case 'toggle-pin': if (activeTabId) togglePinTab(activeTabId); break;
    case 'toggle-mute-all': {
      let mutedAny = false;
      for (const t of tabs.values()) {
        if (t.isAudible && !t.isMuted) {
          t.isMuted = true;
          if (t.view && !t.view.webContents.isDestroyed()) t.view.webContents.setAudioMuted(true);
          mutedAny = true;
        }
      }
      showShellToast(mutedAny ? '已將所有播放中的分頁靜音' : '目前沒有發聲中的分頁');
      sendState();
      break;
    }
    case 'toggle-bm-bar': toggleBookmarksBar(); break;
    case 'toggle-tab-pos': {
      const next = store.getSettings().tabBarPosition === 'bottom' ? 'top' : 'bottom';
      store.updateSettings({ tabBarPosition: next });
      applyNativeTheme();
      syncContentViews();
      sendState();
      break;
    }
    case 'open-notes': togglePanel('notes'); break;
    case 'open-cookies-editor': togglePanel('cookies'); break;
    case 'open-reading': togglePanel('reading'); break;
    case 'open-bookmarks': openInternalPage('bookmarks'); break;
    case 'open-history': openInternalPage('history'); break;
    case 'open-downloads': openInternalPage('downloads'); break;
    case 'open-settings': openInternalPage('settings'); break;
    case 'devtools': toggleDevToolsForActiveTab(); break;
  }
}

// ==========================================
// 3. 瀏覽器內建權限提示條（記憶選擇、零重複彈窗）
// ==========================================
function advancePermissionQueue() {
  if (activePermissionPrompt || pendingPermissionQueue.length === 0) return;
  activePermissionPrompt = pendingPermissionQueue.shift();
  updateActiveViewBounds();
  sendState();
}

function resolveActivePermission(decision, remember = true) {
  if (!activePermissionPrompt) return;
  const prompt = activePermissionPrompt;
  activePermissionPrompt = null;

  const allowed = decision === 'allow';
  if (remember && (decision === 'allow' || decision === 'deny')) {
    if (prompt.isIncognito) {
      incognitoPermissions.set(`${prompt.origin}|${prompt.permission}`, decision);
    } else {
      store.setSitePermission(prompt.origin, prompt.permission, decision);
      broadcastInternal({ type: 'permissions' });
    }
  }

  for (const cb of prompt.callbacks) {
    try {
      cb(allowed);
    } catch {}
  }

  advancePermissionQueue();
  updateActiveViewBounds();
  sendState();
}

function setupPermissionHandler(ses, isIncognito = false) {
  const AUTO_ALLOW = new Set(['fullscreen', 'clipboard-sanitized-write', 'mediaKeySystem']);

  const getSavedDecision = (origin, permission) => {
    if (!origin) return null;
    if (isIncognito) {
      return incognitoPermissions.get(`${origin}|${permission}`) || null;
    }
    return store.getSitePermission(origin, permission);
  };

  ses.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    if (AUTO_ALLOW.has(permission)) return true;
    const url = (webContents && webContents.getURL()) || requestingOrigin || '';
    if (isInternalHtmlUrl(url)) return true;
    const origin = getOrigin(requestingOrigin || url);
    const saved = getSavedDecision(origin, permission);
    if (saved === 'allow') return true;
    if (saved === 'deny') return false;
    return false;
  });

  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (AUTO_ALLOW.has(permission)) return callback(true);
    const url = (details && details.requestingUrl) || (webContents && webContents.getURL()) || '';
    if (isInternalHtmlUrl(url)) return callback(true);

    const origin = getOrigin(url);
    if (!origin) return callback(false);

    const saved = getSavedDecision(origin, permission);
    if (saved === 'allow') return callback(true);
    if (saved === 'deny') return callback(false);

    if (!mainWindow || mainWindow.isDestroyed()) return callback(false);

    if (
      activePermissionPrompt &&
      activePermissionPrompt.origin === origin &&
      activePermissionPrompt.permission === permission &&
      activePermissionPrompt.isIncognito === isIncognito
    ) {
      activePermissionPrompt.callbacks.push(callback);
      return;
    }
    const existingQueued = pendingPermissionQueue.find(
      (p) => p.origin === origin && p.permission === permission && p.isIncognito === isIncognito
    );
    if (existingQueued) {
      existingQueued.callbacks.push(callback);
      return;
    }

    pendingPermissionQueue.push({
      id: makeId('perm'),
      origin,
      permission,
      label: PERMISSION_LABELS[permission] || permission,
      isIncognito,
      callbacks: [callback]
    });
    advancePermissionQueue();
  });
}

function attachPrivacyHeaders(ses) {
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = { ...details.requestHeaders };
    if (store.getSettings().doNotTrack) {
      headers.DNT = '1';
      headers['Sec-GPC'] = '1';
    }
    callback({ requestHeaders: headers });
  });
}

// ==========================================
// 3.5 友善內建網頁載入失敗頁 HTML 產生器
// ==========================================
function buildFriendlyErrorHtml(targetUrl, errorCode, errorDesc) {
  const settings = store.getSettings();
  const isLight = resolveEffectiveMode(settings) === 'light';
  const bg = isLight ? '#f8fafc' : '#1b1c1f';
  const card = isLight ? '#ffffff' : '#25262a';
  const text = isLight ? '#1e293b' : '#e8eaed';
  const sub = isLight ? '#64748b' : '#9aa0a6';
  const border = isLight ? '#e2e8f0' : '#3c4043';
  const accent = isLight ? '#0b57d0' : '#a8c7fa';
  const accentInk = isLight ? '#ffffff' : '#062e6f';

  const codeNum = Number(errorCode);
  let heading = '無法連上這個網站';
  let detail = '請檢查網址是否拼寫正確，或確認目前的網路連線狀態。';
  if (codeNum === -105) {
    heading = '找不到此網站的伺服器位址 (DNS)';
    detail = '網域名稱可能拼寫錯誤，或目前無法連線至 DNS 伺服器。';
  } else if (codeNum === -102) {
    heading = '伺服器拒絕了連線請求';
    detail = '若這是本機開發伺服器（如 localhost），請確認服務已啟動。';
  } else if (codeNum === -106) {
    heading = '目前沒有網際網路連線';
    detail = '請檢查 Wi-Fi、網路線或代理伺服器設定後再試一次。';
  } else if (codeNum === -118 || codeNum === -7) {
    heading = '連線逾時，伺服器回應時間過長';
    detail = '目標網站目前可能過於忙碌或暫時無法連線。';
  } else if (codeNum <= -200 && codeNum >= -299) {
    heading = '此連線的安全性憑證無效 (SSL/TLS)';
    detail = '為保護您的資料安全，Portolan 已攔截異常的加密連線。';
  }

  const esc = (s) =>
    String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  const searchUrl = store.getSearchUrl(targetUrl);

  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="UTF-8">
<title>無法開啟頁面</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: "Segoe UI Variable Text", "Segoe UI", system-ui, "Microsoft JhengHei", sans-serif;
    background: ${bg}; color: ${text};
    min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px;
  }
  .box {
    max-width: 540px; width: 100%; background: ${card}; border: 1px solid ${border};
    border-radius: 16px; padding: 32px; box-shadow: 0 12px 32px rgba(0,0,0,0.14);
  }
  .icon { width: 44px; height: 44px; border-radius: 12px; display: flex; align-items: center; justify-content: center;
    background: rgba(242, 139, 130, 0.16); color: #ea4335; margin-bottom: 18px; }
  h1 { font-size: 20px; font-weight: 600; margin-bottom: 10px; line-height: 1.35; }
  p { font-size: 13.5px; color: ${sub}; line-height: 1.6; margin-bottom: 14px; }
  .url-chip {
    font-family: Consolas, monospace; font-size: 12px; padding: 8px 12px; border-radius: 8px;
    background: ${bg}; border: 1px solid ${border}; color: ${sub}; word-break: break-all; margin-bottom: 20px;
  }
  .btns { display: flex; gap: 10px; flex-wrap: wrap; }
  a.btn {
    height: 36px; padding: 0 18px; border-radius: 18px; text-decoration: none;
    display: inline-flex; align-items: center; justify-content: center;
    font-size: 13px; font-weight: 600; border: 1px solid ${border}; color: ${text};
  }
  a.btn.primary { background: ${accent}; border-color: ${accent}; color: ${accentInk}; }
  .code { margin-top: 18px; font-family: Consolas, monospace; font-size: 11.5px; color: ${sub}; opacity: 0.75; }
</style>
</head>
<body>
  <div class="box">
    <div class="icon">
      <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
    </div>
    <h1>${esc(heading)}</h1>
    <p>${esc(detail)}</p>
    <div class="url-chip">${esc(targetUrl)}</div>
    <div class="btns">
      <a class="btn primary" href="${esc(targetUrl)}">重新載入 (Ctrl+R)</a>
      <a class="btn" href="${esc(searchUrl)}">改用搜尋引擎尋找</a>
    </div>
    <div class="code">${esc(errorDesc || 'ERR_FAILED')} (${esc(errorCode)})</div>
  </div>
</body>
</html>`;
}

// ==========================================
// 4. 安全建立視圖（內部系統頁 vs 外部網頁／無痕模式）
// ==========================================
async function applyForceDarkIfNeeded(tab) {
  if (!tab.view || tab.view.webContents.isDestroyed() || tab.isInternal) return;
  const wc = tab.view.webContents;
  if (tab.forceDark) {
    try {
      if (tab._darkCssKey) {
        await wc.removeInsertedCSS(tab._darkCssKey).catch(() => {});
      }
      tab._darkCssKey = await wc.insertCSS(FORCE_DARK_CSS);
    } catch {}
  } else if (tab._darkCssKey) {
    try {
      await wc.removeInsertedCSS(tab._darkCssKey);
    } catch {}
    tab._darkCssKey = null;
  }
}

function buildViewForTab(tab, isInternal) {
  const viewSession = !isInternal && tab.isIncognito ? getIncognitoSession() : session.defaultSession;
  const view = new WebContentsView({
    webPreferences: isInternal
      ? {
          preload: path.join(__dirname, 'internal-preload.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true
        }
      : {
          session: viewSession,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false
        }
  });

  const wc = view.webContents;
  try {
    wc.setVisualZoomLevelLimits(1, 3);
  } catch {}
  if (tab.mobileMode && !isInternal) {
    wc.setUserAgent(MOBILE_USER_AGENT);
  }
  if (tab.isMuted) {
    wc.setAudioMuted(true);
  }
  attachShortcuts(wc);

  // 點擊網頁內容時：自動收起暫態彈出選單；若在並排分割模式則自動切換焦點至該側分頁！
  wc.on('focus', () => {
    if (overlayState.mode && overlayState.mode !== 'find') {
      closeTransientOverlay(false);
    }
    if (splitPair && (tab.id === splitPair.leftId || tab.id === splitPair.rightId) && activeTabId !== tab.id) {
      activeTabId = tab.id;
      sendState();
    }
  });

  // 支援滑鼠側鍵（上一頁／下一頁）在網頁視圖上直接生效
  wc.on('before-mouse-event', (event, mouse) => {
    if (mouse.type === 'mouseDown' && (mouse.button === 'back' || mouse.button === 'forward')) {
      event.preventDefault();
      if (mouse.button === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
      if (mouse.button === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
    }
  });

  wc.setWindowOpenHandler(({ url: popupUrl, disposition, features }) => {
    if (/^(mailto|tel):/i.test(popupUrl)) {
      shell.openExternal(popupUrl).catch(() => {});
      return { action: 'deny' };
    }
    const isPopupFeatures = typeof features === 'string' && /(width|height)\s*=/i.test(features);
    const isAuthPopup = /^https:\/\/(accounts\.google\.com|login\.microsoftonline\.com|appleid\.apple\.com|github\.com\/login\/oauth|challenges\.cloudflare\.com)/i.test(
      popupUrl || ''
    );
    if (disposition === 'new-window' || isPopupFeatures || isAuthPopup) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 540,
          height: 680,
          autoHideMenuBar: true,
          webPreferences: {
            session: viewSession,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false
          }
        }
      };
    }
    const switchToNew = disposition !== 'background-tab';
    createTab(popupUrl, switchToNew, {
      incognito: tab.isIncognito,
      adjacentToTabId: tab.id,
      openerTabId: tab.id,
      groupId: tab.groupId || null
    });
    return { action: 'deny' };
  });

  if (isInternal) {
    wc.on('will-navigate', (event, navUrl) => {
      if (!isInternalHtmlUrl(navUrl)) {
        event.preventDefault();
        navigateTab(tab, navUrl);
      }
    });
  } else {
    wc.on('will-navigate', (event, navUrl) => {
      if (/^(mailto|tel):/i.test(navUrl)) {
        event.preventDefault();
        shell.openExternal(navUrl).catch(() => {});
      }
    });
  }

  wc.on('update-target-url', (_e, hoverUrl) => {
    if (tab.id !== activeTabId || !mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('ui:hover-url', hoverUrl || '');
  });

  wc.on('context-menu', (_e, params) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (
      tab.isInternal &&
      (tab.url === 'chrome://bookmarks' || tab.url === 'chrome://newtab') &&
      !params.isEditable &&
      !params.selectionText
    ) {
      return;
    }
    const template = [];
    if (params.linkURL) {
      template.push(
        {
          label: '在新分頁開啟連結',
          click: () => createTab(params.linkURL, true, { incognito: tab.isIncognito, adjacentToTabId: tab.id, openerTabId: tab.id, groupId: tab.groupId })
        },
        {
          label: '在背景分頁開啟連結',
          click: () => createTab(params.linkURL, false, { incognito: tab.isIncognito, adjacentToTabId: tab.id, openerTabId: tab.id, groupId: tab.groupId })
        },
        {
          label: '在右側並排開啟連結（分割畫面）',
          click: () => openUrlInRightSplit(params.linkURL, tab.id)
        },
        {
          label: '在無痕分頁開啟連結',
          click: () => createTab(params.linkURL, true, { incognito: true })
        },
        { label: '複製連結網址', click: () => clipboard.writeText(params.linkURL) },
        { type: 'separator' }
      );
    }
    if (params.mediaType === 'image' && params.srcURL) {
      template.push(
        { label: '在新分頁開啟圖片', click: () => createTab(params.srcURL, true, { incognito: tab.isIncognito, adjacentToTabId: tab.id, openerTabId: tab.id }) },
        { label: '複製圖片', click: () => wc.copyImageAt(params.x, params.y) },
        { label: '複製圖片位址', click: () => clipboard.writeText(params.srcURL) },
        { label: '另存圖片...', click: () => wc.downloadURL(params.srcURL) },
        { type: 'separator' }
      );
    }
    if (params.mediaType === 'video') {
      template.push(
        { label: '切換子母畫面播放 (PiP)', click: () => togglePictureInPictureOnTab(tab) },
        { type: 'separator' }
      );
    }
    if (params.isEditable) {
      const clipText = (clipboard.readText() || '').trim();
      template.push(
        { role: 'undo', label: '復原' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪下' },
        { role: 'copy', label: '複製' },
        { role: 'paste', label: '貼上' },
        { role: 'pasteAndMatchStyle', label: '貼上為純文字', enabled: Boolean(clipText) },
        { role: 'selectAll', label: '全選' },
        { type: 'separator' }
      );
    } else if (params.selectionText) {
      const sel = params.selectionText.trim();
      const shortSel = `${sel.slice(0, 18)}${sel.length > 18 ? '…' : ''}`;
      template.push({ role: 'copy', label: '複製' });
      if (!params.linkURL && looksLikeDirectUrl(sel)) {
        template.push({
          label: `前往網址「${shortSel}」`,
          click: () => createTab(sel, true, { incognito: tab.isIncognito, adjacentToTabId: tab.id, openerTabId: tab.id })
        });
      }
      template.push(
        {
          label: `搜尋「${shortSel}」`,
          click: () => createTab(store.getSearchUrl(sel), true, { incognito: tab.isIncognito, adjacentToTabId: tab.id, openerTabId: tab.id })
        },
        {
          label: `翻譯選取文字（「${shortSel}」）`,
          click: () => {
            const trUrl = `https://translate.google.com/?sl=auto&tl=zh-TW&text=${encodeURIComponent(sel)}&op=translate`;
            createTab(trUrl, true, { incognito: tab.isIncognito, adjacentToTabId: tab.id, openerTabId: tab.id });
          }
        },
        {
          label: '摘錄選取文字至隨身筆記',
          click: () => {
            store.appendNoteSnippet(sel, tab.title || '', tab.url || '');
            showShellToast('已摘錄選取文字至隨身筆記本');
            sendState();
          }
        },
        { type: 'separator' }
      );
    }

    template.push(
      { label: '上一頁', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
      { label: '下一頁', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
      { label: '重新載入', click: () => reloadTab(tab, false) },
      { type: 'separator' },
      { label: '翻譯此網頁（繁體中文）', enabled: !tab.isInternal && /^https?:\/\//i.test(tab.url || ''), click: () => translateTab(tab) },
      { label: '開啟影片子母畫面 (PiP)', enabled: !tab.isInternal, click: () => togglePictureInPictureOnTab(tab) },
      { label: '加入閱讀清單', enabled: !tab.isInternal, click: () => addTabToReadingList(tab) },
      {
        label: '複製標題與網址 (Markdown)',
        enabled: !tab.isInternal,
        click: () => {
          clipboard.writeText(`[${tab.title || tab.url}](${tab.url})`);
          showShellToast('已複製 Markdown 連結');
        }
      },
      { type: 'separator' },
      { label: '畫面截圖（複製到剪貼簿）', click: () => captureActiveTab('copy') },
      { label: '另存為 PDF...', click: exportActiveTabToPdf },
      { label: '列印...', click: () => wc.print() },
      { type: 'separator' },
      { label: '檢視網頁原始碼', enabled: !tab.isInternal, click: viewSourceOfActiveTab },
      { label: '檢查', click: () => wc.inspectElement(params.x, params.y) }
    );

    Menu.buildFromTemplate(template).popup({ window: mainWindow });
  });

  wc.on('found-in-page', (_e, result) => {
    if (tab.id !== activeTabId) return;
    findState.activeMatch = result.activeMatchOrdinal || 0;
    findState.totalMatches = result.matches || 0;
    if (overlayReady && overlayView && overlayState.mode === 'find') {
      overlayView.webContents.send('overlay:find-update', findState);
    }
    sendState();
  });

  wc.on('enter-html-full-screen', () => {
    if (tab.id !== activeTabId) return;
    isHtmlFullscreen = true;
    updateActiveViewBounds();
  });
  wc.on('leave-html-full-screen', () => {
    isHtmlFullscreen = false;
    updateActiveViewBounds();
  });

  wc.on('media-started-playing', () => {
    if (!tabs.has(tab.id)) return;
    tab.isAudible = true;
    sendState();
  });
  wc.on('media-paused', () => {
    if (!tabs.has(tab.id)) return;
    tab.isAudible = wc.isCurrentlyAudible();
    sendState();
  });

  wc.on('zoom-changed', (_e, zoomDirection) => {
    if (!tabs.has(tab.id)) return;
    stepZoomOnTab(tab, zoomDirection === 'in' ? 1 : -1);
  });

  wc.on('did-start-navigation', (_e, newUrl, isInPlace, isMainFrame) => {
    if (!tabs.has(tab.id)) return;
    if (isMainFrame && !isInPlace && !isErrorPageUrl(newUrl)) {
      const prevOrigin = getOrigin(tab.url);
      const nextOrigin = getOrigin(newUrl);
      if (prevOrigin && nextOrigin && prevOrigin !== nextOrigin) {
        tab.favicon = '';
      }
      tab.blockedCount = 0;
      tab.isAudible = false;
      tab._darkCssKey = null;
      sendState();
    }
  });

  wc.on('page-title-updated', (_e, title) => {
    if (!tabs.has(tab.id)) return;
    if (isErrorPageUrl(wc.getURL())) return;
    tab.title = title;
    if (!tab.isInternal && !tab.isIncognito) {
      store.updateLatestHistoryMeta(tab.url, { title });
    }
    sendState();
  });

  wc.on('page-favicon-updated', (_e, favicons) => {
    if (!tabs.has(tab.id)) return;
    const valid = Array.isArray(favicons) ? favicons.find(isSafeFavicon) : '';
    if (!valid) return;
    tab.favicon = valid;
    if (!tab.isInternal && !tab.isIncognito) {
      store.updateBookmarkFavicon(tab.url, getOrigin(tab.url), valid);
      store.updateLatestHistoryMeta(tab.url, { favicon: valid });
    }
    sendState();
  });

  const handleNavigated = (_e, newUrl) => {
    if (!tabs.has(tab.id)) return;
    if (isErrorPageUrl(newUrl)) {
      try {
        const u = new URL(newUrl);
        const orig = u.searchParams.get('url');
        if (orig) tab.url = orig;
      } catch {}
      tab.title = '無法開啟頁面';
      sendState();
      return;
    }

    const internalRoute = parseInternalRoute(newUrl);
    if (internalRoute) {
      tab.url = `chrome://${internalRoute}`;
      tab.title = INTERNAL_ROUTES[internalRoute];
    } else {
      const urlChanged = tab.url !== newUrl;
      tab.url = newUrl;
      const host = getHostname(newUrl);
      if (host) {
        const savedZoom = store.getHostZoom(host);
        if (Math.abs((wc.getZoomFactor() || 1) - savedZoom) > 0.01) {
          wc.setZoomFactor(savedZoom);
        }
        tab.zoomFactor = savedZoom;
      }
      if (!tab.isIncognito) {
        store.recordVisit({ url: newUrl, title: urlChanged ? '' : tab.title, favicon: tab.favicon });
      }
    }
    if (tab.id === activeTabId) updateActiveViewBounds();
    scheduleSessionSave();
    sendState();
  };

  wc.on('did-navigate', handleNavigated);
  wc.on('did-navigate-in-page', handleNavigated);

  wc.on('did-start-loading', () => {
    if (!tabs.has(tab.id)) return;
    tab.isLoading = true;
    sendState();
  });

  wc.on('dom-ready', () => {
    if (!tabs.has(tab.id) || tab.isInternal) return;
    const { styles, scripts } = adBlocker.getCosmeticPayload(tab.url);
    if (styles) {
      wc.insertCSS(styles).catch(() => {});
    }
    if (Array.isArray(scripts) && scripts.length > 0) {
      for (const scriptBody of scripts.slice(0, 12)) {
        if (typeof scriptBody === 'string' && scriptBody.trim()) {
          wc.executeJavaScript(`try {\n${scriptBody}\n} catch (e) {}`).catch(() => {});
        }
      }
    }
  });

  wc.on('did-finish-load', () => {
    if (!tabs.has(tab.id)) return;
    if (tab.forceDark) applyForceDarkIfNeeded(tab);
  });

  wc.on('did-stop-loading', () => {
    if (!tabs.has(tab.id)) return;
    tab.isLoading = false;
    if (isErrorPageUrl(wc.getURL())) {
      sendState();
      return;
    }
    tab.zoomFactor = Number((wc.getZoomFactor() || 1).toFixed(2));
    const internalRoute = parseInternalRoute(tab.url);
    tab.title = internalRoute ? INTERNAL_ROUTES[internalRoute] : wc.getTitle() || tab.url;
    if (!tab.isInternal && !tab.isIncognito) {
      store.updateLatestHistoryMeta(tab.url, { title: tab.title, favicon: tab.favicon });
    }
    sendState();
  });

  wc.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!tabs.has(tab.id) || !isMainFrame || errorCode === -3) return;
    if (isErrorPageUrl(validatedURL)) return;
    tab.isLoading = false;
    const failedTarget = validatedURL || tab.url || '';
    tab.url = failedTarget;
    tab.title = '無法開啟頁面';
    if (failedTarget && !wc.isDestroyed()) {
      const errUrl = `${ERROR_PAGE_PREFIX}load?url=${encodeURIComponent(failedTarget)}&code=${encodeURIComponent(String(errorCode))}&desc=${encodeURIComponent(errorDescription || '')}`;
      wc.loadURL(errUrl).catch(() => {});
    }
    sendState();
  });

  return view;
}

function wakeTabIfSleeping(tab) {
  if (!tab.isSleeping && tab.view) return;
  const internalInfo = parseInternalRouteInfo(tab.url);
  tab.isInternal = Boolean(internalInfo);
  tab.isSleeping = false;
  tab.isLoading = true;
  tab.view = buildViewForTab(tab, tab.isInternal);
  const loadTarget = internalInfo
    ? `${INTERNAL_HTML_URL}#${internalInfo.route}${internalInfo.query}`
    : tab.url;
  tab.view.webContents.loadURL(loadTarget).catch(() => {});
}

function sleepTab(tabId) {
  const tab = tabs.get(tabId);
  if (!tab || tab.id === activeTabId || tab.isSleeping || !tab.view) return;
  if (splitPair && (tab.id === splitPair.leftId || tab.id === splitPair.rightId)) {
    showShellToast('並排顯示中的分頁無法休眠');
    return;
  }
  try {
    tab.view.webContents.close();
  } catch {}
  tab.view = null;
  tab.isSleeping = true;
  tab.isLoading = false;
  tab.isAudible = false;
  showShellToast(`已休眠分頁「${(tab.title || '分頁').slice(0, 18)}」以釋放記憶體`);
  sendState();
}

function navigateTab(tab, rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (/^(?:chrome|portolan|portable):\/\/extensions\/?$/i.test(trimmed)) {
    activePanel = 'extensions';
    updateActiveViewBounds();
    sendState();
    return;
  }
  if (/^(?:chrome|portolan|portable):\/\/adblock\/?$/i.test(trimmed)) {
    activePanel = 'adblock';
    updateActiveViewBounds();
    sendState();
    return;
  }

  if (tab.isSleeping) {
    wakeTabIfSleeping(tab);
  }

  const normalized = normalizeUrl(trimmed);
  const internalInfo = parseInternalRouteInfo(normalized);
  const needsInternal = Boolean(internalInfo);

  if (tab.isInternal !== needsInternal || !tab.view) {
    const oldView = tab.view;
    tab.isInternal = needsInternal;
    tab.favicon = '';
    tab.blockedCount = 0;
    tab.isAudible = false;
    tab.zoomFactor = 1;
    tab._darkCssKey = null;
    tab.view = buildViewForTab(tab, needsInternal);

    syncContentViews();
    if (oldView) {
      try {
        oldView.webContents.close();
      } catch {}
    }
  }

  tab.url = internalInfo ? `chrome://${internalInfo.route}` : normalized;
  tab.isLoading = true;
  if (internalInfo) {
    tab.title = INTERNAL_ROUTES[internalInfo.route];
    tab.view.webContents
      .loadURL(`${INTERNAL_HTML_URL}#${internalInfo.route}${internalInfo.query}`)
      .catch(() => {});
  } else {
    const host = getHostname(normalized);
    if (host) {
      const savedZoom = store.getHostZoom(host);
      tab.zoomFactor = savedZoom;
      tab.view.webContents.setZoomFactor(savedZoom);
    }
    tab.view.webContents.loadURL(normalized).catch((err) => {
      if (!/ERR_ABORTED/i.test(err.message)) {
        console.error('載入網址失敗:', err.message);
      }
    });
  }
  scheduleSessionSave();
  sendState();
  if (activeTabId === tab.id && !tab.view.webContents.isDestroyed()) {
    if (internalInfo && internalInfo.route === 'newtab') {
      focusOmnibox();
    } else {
      tab.view.webContents.focus();
    }
  }
}

function insertTabAdjacent(newTab, anchorTabId, openerTabId) {
  const entries = Array.from(tabs.entries());
  let anchorIdx = entries.findIndex(([id]) => id === anchorTabId);
  if (anchorIdx < 0) {
    tabs.set(newTab.id, newTab);
    return;
  }
  // 像 Chrome 一樣：若已從同一個 opener 連續開了幾個子分頁，排在該串子分頁緊接後方
  if (openerTabId) {
    while (
      anchorIdx + 1 < entries.length &&
      entries[anchorIdx + 1][1].openerTabId === openerTabId &&
      !entries[anchorIdx + 1][1].pinned
    ) {
      anchorIdx += 1;
    }
  }
  entries.splice(anchorIdx + 1, 0, [newTab.id, newTab]);
  tabs.clear();
  for (const [k, v] of entries) tabs.set(k, v);
}

function createTab(targetUrl, switchTo = true, options = {}) {
  const normalized = normalizeUrl(targetUrl || 'chrome://newtab');
  const internalInfo = parseInternalRouteInfo(normalized);
  const isInternal = Boolean(internalInfo);
  const host = !isInternal ? getHostname(normalized) : '';
  const initialZoom = host ? store.getHostZoom(host) : 1;

  const id = nextTabId++;
  const tab = {
    id,
    view: null,
    isInternal,
    isIncognito: Boolean(options.incognito),
    isSleeping: false,
    title: internalInfo ? INTERNAL_ROUTES[internalInfo.route] : '載入中...',
    url: internalInfo ? `chrome://${internalInfo.route}` : normalized,
    favicon: options.favicon || '',
    isLoading: true,
    blockedCount: 0,
    pinned: Boolean(options.pinned),
    groupId: options.groupId || null,
    openerTabId: options.openerTabId || null,
    isAudible: false,
    isMuted: false,
    forceDark: false,
    mobileMode: false,
    _darkCssKey: null,
    zoomFactor: initialZoom
  };
  tab.view = buildViewForTab(tab, isInternal);
  if (initialZoom !== 1) {
    tab.view.webContents.setZoomFactor(initialZoom);
  }

  const placeAdjacent =
    !tab.pinned &&
    options.adjacentToTabId &&
    tabs.has(options.adjacentToTabId) &&
    store.getSettings().openLinksNextToActive !== false;

  if (placeAdjacent) {
    insertTabAdjacent(tab, options.adjacentToTabId, options.openerTabId);
  } else {
    tabs.set(id, tab);
  }
  if (tab.pinned) normalizeTabOrder();

  const loadTarget = internalInfo
    ? `${INTERNAL_HTML_URL}#${internalInfo.route}${internalInfo.query}`
    : normalized;
  tab.view.webContents.loadURL(loadTarget).catch((err) => {
    if (!/ERR_ABORTED/i.test(err.message)) {
      console.error('載入分頁失敗:', err.message);
    }
  });

  scheduleSessionSave();
  if (switchTo) {
    const shouldFocusOmni =
      options.focusOmnibox !== undefined
        ? Boolean(options.focusOmnibox)
        : Boolean(internalInfo && internalInfo.route === 'newtab');
    switchTab(id, { focusOmnibox: shouldFocusOmni });
  } else {
    sendState();
  }
  return id;
}

function normalizeTabOrder() {
  const pinned = [];
  const normal = [];
  for (const [id, tab] of tabs.entries()) {
    if (tab.pinned) pinned.push([id, tab]);
    else normal.push([id, tab]);
  }
  tabs.clear();
  for (const [id, tab] of [...pinned, ...normal]) {
    tabs.set(id, tab);
  }
}

function pruneEmptyGroups() {
  for (const gid of Array.from(tabGroups.keys())) {
    const hasMembers = Array.from(tabs.values()).some((t) => t.groupId === gid);
    if (!hasMembers) tabGroups.delete(gid);
  }
}

function createGroupWithTab(tabId, colorKey = 'blue', customTitle = '') {
  const tab = tabs.get(tabId);
  if (!tab || tab.pinned) return null;
  const colorMeta = GROUP_COLORS[colorKey] || GROUP_COLORS.blue;
  const gid = makeId('grp');
  tabGroups.set(gid, {
    id: gid,
    title: customTitle.trim() || colorMeta.label,
    color: colorKey,
    hex: colorMeta.hex,
    collapsed: false
  });
  tab.groupId = gid;
  sendState();
  return gid;
}

function openTabGroupEditorPopover(groupId, pos) {
  const grp = tabGroups.get(groupId);
  if (!grp) return;
  const anchorX = pos && typeof pos.x === 'number' ? pos.x - 16 : 80;
  const anchorY = pos && typeof pos.y === 'number' ? pos.y : getTopBarHeight() + 4;
  showOverlay(
    'tab-group-edit',
    { x: anchorX, y: anchorY, width: 324, height: 210, maxHeight: 260 },
    { groupId: grp.id, title: grp.title, color: grp.color, colors: GROUP_COLORS },
    true
  );
}

function assignTabToGroup(tabId, groupId) {
  const tab = tabs.get(tabId);
  if (!tab || tab.pinned) return;
  tab.groupId = groupId && tabGroups.has(groupId) ? groupId : null;
  pruneEmptyGroups();
  sendState();
}

function toggleGroupCollapsed(groupId) {
  const grp = tabGroups.get(groupId);
  if (!grp) return;
  grp.collapsed = !grp.collapsed;
  sendState();
}

function ungroupAll(groupId) {
  for (const tab of tabs.values()) {
    if (tab.groupId === groupId) tab.groupId = null;
  }
  tabGroups.delete(groupId);
  sendState();
}

function closeGroupTabs(groupId) {
  const ids = Array.from(tabs.values()).filter((t) => t.groupId === groupId).map((t) => t.id);
  for (const id of ids) closeTab(id);
  tabGroups.delete(groupId);
  sendState();
}

// ==========================================
// 4.5 雙分頁並排分割畫面 (Split View)
// ==========================================
function enterSplitViewWithTab(rightTabId) {
  if (!activeTabId || !tabs.has(activeTabId) || !tabs.has(rightTabId) || activeTabId === rightTabId) return;
  const leftId = splitPair && (activeTabId === splitPair.leftId || activeTabId === splitPair.rightId)
    ? splitPair.leftId
    : activeTabId;
  if (leftId === rightTabId) return;

  splitPair = {
    leftId,
    rightId,
    ratio: splitPair ? splitPair.ratio : 0.5
  };

  // 將右側並排分頁移動至左側分頁緊鄰位置，使分頁列視覺對應清晰直覺
  const leftTab = tabs.get(leftId);
  const rightTab = tabs.get(rightId);
  if (leftTab && rightTab && Boolean(leftTab.pinned) === Boolean(rightTab.pinned)) {
    reorderTabs(rightId, leftId, true);
  }
  activeTabId = rightId;
  syncContentViews();
  if (rightTab && rightTab.view && !rightTab.view.webContents.isDestroyed()) {
    rightTab.view.webContents.focus();
  }
  showShellToast('已開啟雙分頁並排檢視（拖曳中央分隔線可調整比例）');
  sendState();
}

function openUrlInRightSplit(rawUrl, baseLeftId = null) {
  const leftId = baseLeftId && tabs.has(baseLeftId) ? baseLeftId : activeTabId;
  if (!leftId || !tabs.has(leftId)) return;
  const leftTab = tabs.get(leftId);
  const newId = createTab(rawUrl || 'chrome://newtab', false, {
    incognito: leftTab ? leftTab.isIncognito : false,
    adjacentToTabId: leftId,
    openerTabId: leftId,
    groupId: leftTab ? leftTab.groupId : null
  });
  activeTabId = leftId;
  enterSplitViewWithTab(newId);
}

function swapSplitPanes() {
  if (!splitPair) return;
  const { leftId, rightId, ratio } = splitPair;
  splitPair = { leftId: rightId, rightId: leftId, ratio: Number((1 - ratio).toFixed(3)) };
  const lTab = tabs.get(splitPair.leftId);
  const rTab = tabs.get(splitPair.rightId);
  if (lTab && rTab && Boolean(lTab.pinned) === Boolean(rTab.pinned)) {
    reorderTabs(splitPair.rightId, splitPair.leftId, true);
  }
  syncContentViews();
  sendState();
}

function closeSplitView() {
  if (!splitPair) return;
  splitPair = null;
  syncContentViews();
  showShellToast('已結束並排檢視');
  sendState();
}

function openSplitControlMenu(pos) {
  if (!splitPair) {
    openCommandPalette('split');
    return;
  }
  const otherTabs = Array.from(tabs.values()).filter(
    (t) => t.id !== splitPair.leftId && t.id !== splitPair.rightId
  );
  const template = [
    { label: '雙分頁並排檢視運作中', enabled: false },
    { type: 'separator' },
    { label: '左右畫面對調', click: swapSplitPanes },
    {
      label: '重設為 50% / 50% 等寬',
      click: () => {
        if (splitPair) {
          splitPair.ratio = 0.5;
          syncContentViews();
          sendState();
        }
      }
    },
    {
      label: '更換右側並排分頁...',
      click: () => openCommandPalette('split')
    }
  ];
  if (otherTabs.length > 0) {
    template.push({
      label: '快速切換右側分頁',
      submenu: otherTabs.slice(0, 15).map((t) => ({
        label: (t.title || t.url || '分頁').slice(0, 42),
        click: () => {
          splitPair.rightId = t.id;
          activeTabId = t.id;
          syncContentViews();
          sendState();
        }
      }))
    });
  }
  template.push(
    { type: 'separator' },
    { label: '結束並排分割檢視 (Alt+Shift+S)', click: closeSplitView }
  );
  popupAt(template, pos);
}

function reorderTabs(draggedId, targetId, insertAfter = false) {
  if (!tabs.has(draggedId)) return;
  const dragged = tabs.get(draggedId);
  const entries = Array.from(tabs.entries());
  const fromIdx = entries.findIndex(([id]) => id === draggedId);
  if (fromIdx < 0) return;

  if (!targetId) {
    const [moved] = entries.splice(fromIdx, 1);
    if (dragged.pinned) {
      let lastPinnedIdx = -1;
      entries.forEach(([, t], i) => { if (t.pinned) lastPinnedIdx = i; });
      entries.splice(lastPinnedIdx + 1, 0, moved);
    } else {
      entries.push(moved);
    }
    tabs.clear();
    for (const [id, tab] of entries) tabs.set(id, tab);
    scheduleSessionSave();
    sendState();
    return;
  }

  if (!tabs.has(targetId) || draggedId === targetId) return;
  const target = tabs.get(targetId);
  if (Boolean(dragged.pinned) !== Boolean(target.pinned)) return;

  const [moved] = entries.splice(fromIdx, 1);
  let toIdx = entries.findIndex(([id]) => id === targetId);
  if (toIdx < 0) return;
  if (insertAfter) toIdx += 1;
  entries.splice(toIdx, 0, moved);
  tabs.clear();
  for (const [id, tab] of entries) {
    tabs.set(id, tab);
  }
  scheduleSessionSave();
  sendState();
}

function togglePinTab(tabId) {
  const tab = tabs.get(tabId);
  if (!tab) return;
  tab.pinned = !tab.pinned;
  if (tab.pinned) tab.groupId = null;
  normalizeTabOrder();
  pruneEmptyGroups();
  scheduleSessionSave();
  sendState();
}

function toggleMuteTab(tabId) {
  const tab = tabs.get(tabId);
  if (!tab) return;
  tab.isMuted = !tab.isMuted;
  if (tab.view && !tab.view.webContents.isDestroyed()) {
    tab.view.webContents.setAudioMuted(tab.isMuted);
  }
  sendState();
}

function openInternalPage(route, query = '') {
  const targetUrl = `chrome://${route}`;
  const fullTarget = query ? `${targetUrl}${query.startsWith('?') ? query : '?' + query}` : targetUrl;
  if (route !== 'newtab') {
    for (const tab of tabs.values()) {
      if (tab.url === targetUrl && !tab.isIncognito) {
        switchTab(tab.id);
        if (query && tab.view && !tab.view.webContents.isDestroyed()) {
          tab.view.webContents
            .loadURL(`${INTERNAL_HTML_URL}#${route}${query.startsWith('?') ? query : '?' + query}`)
            .catch(() => {});
        }
        return tab.id;
      }
    }
  }
  return createTab(fullTarget, true);
}

function switchTab(id, opts = {}) {
  if (!mainWindow || mainWindow.isDestroyed() || !tabs.has(id)) return;
  if (isHtmlFullscreen) isHtmlFullscreen = false;

  if (overlayState.mode && overlayState.mode !== 'find') {
    overlayState.mode = null;
  }
  closeExtensionPopup(false);

  if (activeTabId && tabs.has(activeTabId) && activeTabId !== id) {
    const prevTab = tabs.get(activeTabId);
    if (prevTab.view && findState.open && !prevTab.view.webContents.isDestroyed()) {
      try {
        prevTab.view.webContents.stopFindInPage('clearSelection');
      } catch {}
    }
  }

  activeTabId = id;
  const nextTab = tabs.get(id);
  if (nextTab.isSleeping || !nextTab.view) {
    wakeTabIfSleeping(nextTab);
  }
  if (nextTab.groupId && tabGroups.has(nextTab.groupId)) {
    tabGroups.get(nextTab.groupId).collapsed = false;
  }

  syncContentViews();
  mainWindow.webContents.send('ui:hover-url', '');
  scheduleSessionSave();
  sendState();

  if (opts.focusOmnibox) {
    focusOmnibox();
  } else if (findState.open && findState.query) {
    runFindInPage(findState.query, true, false, findState.matchCase);
  } else if (nextTab.view && !nextTab.view.webContents.isDestroyed()) {
    nextTab.view.webContents.focus();
  }
}

function closeTab(id) {
  if (!tabs.has(id)) return;
  const tab = tabs.get(id);
  const allIds = Array.from(tabs.keys());
  const closedIdx = allIds.indexOf(id);

  if (!tab.isIncognito && tab.url && tab.url !== 'chrome://newtab') {
    closedTabsStack.push({
      url: tab.url,
      title: tab.title || tab.url,
      favicon: tab.favicon || '',
      pinned: Boolean(tab.pinned)
    });
    if (closedTabsStack.length > 30) closedTabsStack.shift();
  }

  let splitSurvivorId = null;
  if (splitPair && (splitPair.leftId === id || splitPair.rightId === id)) {
    splitSurvivorId = splitPair.leftId === id ? splitPair.rightId : splitPair.leftId;
    splitPair = null;
  }

  if (tab.view) {
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.contentView.removeChildView(tab.view);
      }
    } catch {}
    try {
      tab.view.webContents.close();
    } catch {}
  }
  tabs.delete(id);
  pruneEmptyGroups();
  if (tab.isIncognito) cleanupIncognitoIfEmpty();

  if (tabs.size === 0) {
    activeTabId = null;
    createTab('chrome://newtab', true, { focusOmnibox: true });
    return;
  }

  if (activeTabId === id) {
    if (isHtmlFullscreen) isHtmlFullscreen = false;
    if (splitSurvivorId && tabs.has(splitSurvivorId)) {
      switchTab(splitSurvivorId);
    } else if (tab.openerTabId && tabs.has(tab.openerTabId)) {
      switchTab(tab.openerTabId);
    } else {
      const remainingIds = Array.from(tabs.keys());
      const nextIdx = Math.min(closedIdx, remainingIds.length - 1);
      switchTab(remainingIds[nextIdx]);
    }
  } else {
    syncContentViews();
    scheduleSessionSave();
    sendState();
  }
}

function reopenClosedTab(specificStackIndex = null) {
  if (closedTabsStack.length === 0) return;
  let entry;
  if (typeof specificStackIndex === 'number' && closedTabsStack[specificStackIndex]) {
    [entry] = closedTabsStack.splice(specificStackIndex, 1);
  } else {
    entry = closedTabsStack.pop();
  }
  if (!entry) return;
  const url = typeof entry === 'string' ? entry : entry.url;
  const pinned = typeof entry === 'object' ? Boolean(entry.pinned) : false;
  if (url) createTab(url, true, { pinned, focusOmnibox: false });
}

// ==========================================
// 5. 進階瀏覽器動作（截圖、PDF、PiP 子母畫面、翻譯、強制深色、行動版 UA）
// ==========================================
async function togglePictureInPictureOnTab(tab) {
  if (!tab || tab.isInternal || !tab.view || tab.view.webContents.isDestroyed()) {
    showShellToast('此頁面不支援影片子母畫面');
    return;
  }
  try {
    const status = await tab.view.webContents.executeJavaScript(
      `(async () => {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
          return 'exited';
        }
        const videos = Array.from(document.querySelectorAll('video')).filter(v => v.readyState >= 1);
        if (videos.length === 0) return 'no-video';
        videos.sort((a, b) => {
          const aPlaying = !a.paused && !a.ended ? 1 : 0;
          const bPlaying = !b.paused && !b.ended ? 1 : 0;
          if (aPlaying !== bPlaying) return bPlaying - aPlaying;
          return (b.videoWidth * b.videoHeight) - (a.videoWidth * a.videoHeight);
        });
        const target = videos[0];
        if (target.hasAttribute('disablepictureinpicture')) {
          target.removeAttribute('disablepictureinpicture');
        }
        await target.requestPictureInPicture();
        return 'entered';
      })()`,
      true
    );
    if (status === 'entered') showShellToast('已開啟影片子母畫面 (PiP)');
    else if (status === 'exited') showShellToast('已退出子母畫面');
    else showShellToast('此頁面目前沒有可播放的影片元素');
  } catch (err) {
    showShellToast('無法啟動子母畫面（請先點擊網頁影片播放後再試）', true);
  }
}

function togglePictureInPictureActiveTab() {
  togglePictureInPictureOnTab(tabs.get(activeTabId));
}

function translateTab(tab) {
  if (!tab || tab.isInternal || !/^https?:\/\//i.test(tab.url || '')) {
    showShellToast('僅支援翻譯一般 HTTP/HTTPS 外部網頁');
    return;
  }
  // 若已在 Google Translate 代理頁則還原原網址
  try {
    const u = new URL(tab.url);
    if (u.hostname.endsWith('translate.goog') || (u.hostname === 'translate.google.com' && u.searchParams.get('u'))) {
      const orig = u.searchParams.get('u');
      if (orig) {
        navigateTab(tab, orig);
        return;
      }
    }
  } catch {}
  const trUrl = `https://translate.google.com/translate?sl=auto&tl=zh-TW&u=${encodeURIComponent(tab.url)}`;
  createTab(trUrl, true, {
    incognito: tab.isIncognito,
    adjacentToTabId: tab.id,
    openerTabId: tab.id,
    groupId: tab.groupId
  });
}

function translateActiveTab() {
  translateTab(tabs.get(activeTabId));
}

async function captureActiveTab(mode = 'copy') {
  const tab = tabs.get(activeTabId);
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  try {
    const image = await tab.view.webContents.capturePage();
    if (mode === 'copy') {
      clipboard.writeImage(image);
      showShellToast('已將目前畫面截圖複製到剪貼簿');
      return;
    }
    const now = new Date();
    const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
    const dir = store.getDownloadDir();
    const savePath = getUniqueSavePath(dir, `Portolan_Screenshot_${stamp}.png`);
    const buf = image.toPNG();
    fs.writeFileSync(savePath, buf);
    store.upsertDownload({
      id: makeId('dl'),
      filename: path.basename(savePath),
      url: tab.url,
      savePath,
      totalBytes: buf.length,
      receivedBytes: buf.length,
      state: 'completed',
      isPaused: false,
      startTime: Date.now()
    });
    broadcastInternal({ type: 'downloads' });
    sendState();
    showShellToast(`已儲存截圖：${path.basename(savePath)}`);
  } catch (err) {
    showShellToast(`截圖失敗：${err.message}`, true);
  }
}

async function exportActiveTabToPdf() {
  const tab = tabs.get(activeTabId);
  if (!tab || !tab.view || tab.view.webContents.isDestroyed() || !mainWindow) return;
  const safeTitle = (tab.title || 'page').replace(/[<>:"/\\|?*]/g, '_').slice(0, 48);
  const res = await dialog.showSaveDialog(mainWindow, {
    title: '將網頁另存為 PDF',
    defaultPath: path.join(store.getDownloadDir(), `${safeTitle}.pdf`),
    filters: [{ name: 'PDF Document', extensions: ['pdf'] }]
  });
  if (res.canceled || !res.filePath) return;
  try {
    const pdfBuf = await tab.view.webContents.printToPDF({ printBackground: true });
    fs.writeFileSync(res.filePath, pdfBuf);
    showShellToast(`已匯出 PDF：${path.basename(res.filePath)}`);
  } catch (err) {
    showShellToast(`匯出 PDF 失敗：${err.message}`, true);
  }
}

async function toggleForceDarkActiveTab() {
  const tab = tabs.get(activeTabId);
  if (!tab || tab.isInternal) {
    showShellToast('內建系統頁已自動同步深淺主題', false);
    return;
  }
  tab.forceDark = !tab.forceDark;
  await applyForceDarkIfNeeded(tab);
  showShellToast(tab.forceDark ? '已開啟此分頁強制深色模式' : '已關閉此分頁強制深色模式');
  sendState();
}

function toggleMobileModeActiveTab() {
  const tab = tabs.get(activeTabId);
  if (!tab || tab.isInternal || !tab.view || tab.view.webContents.isDestroyed()) return;
  tab.mobileMode = !tab.mobileMode;
  const wc = tab.view.webContents;
  if (tab.mobileMode) {
    wc.setUserAgent(MOBILE_USER_AGENT);
  } else {
    wc.setUserAgent(session.defaultSession.getUserAgent());
  }
  reloadTab(tab, false);
  showShellToast(tab.mobileMode ? '已切換為行動版檢視並重新載入' : '已恢復桌面版檢視並重新載入');
  sendState();
}

function addTabToReadingList(tab) {
  if (!tab || !tab.url || tab.url.startsWith('chrome://')) return;
  store.addReadingItem({ title: tab.title || tab.url, url: tab.url, favicon: tab.favicon || '' });
  showShellToast('已加入稍後閱讀清單');
  sendState();
}

function addActiveTabToReadingList() {
  addTabToReadingList(tabs.get(activeTabId));
}

function viewSourceOfActiveTab() {
  const tab = tabs.get(activeTabId);
  if (!tab || !tab.url || tab.url.startsWith('chrome://') || tab.url.startsWith('view-source:')) return;
  createTab(`view-source:${tab.url}`, true, {
    incognito: tab.isIncognito,
    adjacentToTabId: tab.id,
    openerTabId: tab.id
  });
}

function copyActiveUrl() {
  const tab = tabs.get(activeTabId);
  if (!tab || !tab.url) return;
  clipboard.writeText(tab.url);
  showShellToast('已複製目前網址');
}

// ==========================================
// 6. 浮動頁面內搜尋 (Ctrl+F)、書籤即時編輯卡 (Ctrl+D) 與快捷操作
// ==========================================
function openFindBar() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  findState.open = true;
  const [width] = mainWindow.getContentSize();
  const panelWidth = activePanel ? getSidePanelWidth() : 0;
  const fb = computeFindOverlayBounds(width, getTopBarHeight(), panelWidth);
  showOverlay('find', fb, { findState, focusInput: true }, true);
  sendState();
}

function closeFindBar() {
  if (!findState.open) return;
  findState = { open: false, query: '', activeMatch: 0, totalMatches: 0, matchCase: false };
  if (overlayState.mode === 'find') {
    overlayState.mode = null;
  }
  const tab = tabs.get(activeTabId);
  if (tab && tab.view && !tab.view.webContents.isDestroyed()) {
    try {
      tab.view.webContents.stopFindInPage('clearSelection');
    } catch {}
    tab.view.webContents.focus();
  }
  syncContentViews();
  sendState();
}

function runFindInPage(query, forward = true, findNext = false, matchCase = findState.matchCase) {
  const tab = tabs.get(activeTabId);
  findState.query = query || '';
  findState.matchCase = Boolean(matchCase);
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  if (!findState.query) {
    findState.activeMatch = 0;
    findState.totalMatches = 0;
    tab.view.webContents.stopFindInPage('clearSelection');
    if (overlayReady && overlayView && overlayState.mode === 'find') {
      overlayView.webContents.send('overlay:find-update', findState);
    }
    sendState();
    return;
  }
  tab.view.webContents.findInPage(findState.query, {
    forward,
    findNext,
    matchCase: findState.matchCase
  });
}

function openBookmarkEditorPopover({ id = '', itemType = 'bookmark', title = '', url = '', parentId = '', favicon = '', isNew = false, justAdded = false }, pos = null) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const [winW] = mainWindow.getContentSize();
  const cardW = 356;
  const anchorX = pos && typeof pos.x === 'number'
    ? Math.min(winW - cardW - 8, Math.max(8, pos.x - cardW + 44))
    : Math.max(8, winW - (activePanel ? getSidePanelWidth() : 0) - cardW - 90);
  const anchorY = pos && typeof pos.y === 'number'
    ? pos.y
    : (store.getSettings().tabBarPosition === 'bottom' ? 0 : TAB_BAR_HEIGHT) + NAV_BAR_HEIGHT - 2;

  showOverlay(
    'bookmark-edit',
    { x: anchorX, y: anchorY, width: cardW, height: itemType === 'folder' ? 236 : 292, maxHeight: 370 },
    {
      id,
      itemType,
      title,
      url,
      parentId,
      favicon,
      isNew,
      justAdded,
      folders: store.getFolders()
    },
    true
  );
}

// 點擊星號或按 Ctrl+D：未收藏時立即收藏並彈出編輯卡選資料夾；已收藏時彈出編輯卡而非誤刪！
function handleStarBookmarkAction(pos = null) {
  const tab = tabs.get(activeTabId);
  if (!tab || !tab.url || tab.url.startsWith('chrome://')) return;
  const existing = store.getBookmarks().find((b) => b.type !== 'folder' && b.url === tab.url);
  if (existing) {
    openBookmarkEditorPopover(
      {
        id: existing.id,
        itemType: 'bookmark',
        title: existing.title,
        url: existing.url,
        parentId: existing.parentId || '',
        favicon: existing.favicon || tab.favicon || '',
        isNew: false,
        justAdded: false
      },
      pos
    );
    return;
  }
  const created = store.addBookmark({
    title: tab.title || tab.url,
    url: tab.url,
    favicon: tab.favicon || '',
    parentId: ''
  });
  broadcastInternal({ type: 'bookmarks' });
  sendState();
  openBookmarkEditorPopover(
    {
      id: created.id,
      itemType: 'bookmark',
      title: created.title,
      url: created.url,
      parentId: created.parentId || '',
      favicon: created.favicon || '',
      isNew: false,
      justAdded: true
    },
    pos
  );
}

function toggleBookmarkForActiveTab() {
  handleStarBookmarkAction(null);
}

function toggleBookmarksBar() {
  const cur = store.getSettings().showBookmarksBar;
  store.updateSettings({ showBookmarksBar: !cur });
  updateActiveViewBounds();
  sendState();
}

function togglePanel(panelName) {
  closeTransientOverlay(false);
  activePanel = !panelName || activePanel === panelName ? null : panelName;
  updateActiveViewBounds();
  sendState();
}

function focusOmnibox() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (overlayState.mode && overlayState.mode !== 'find' && overlayState.mode !== 'omnibox') {
    closeTransientOverlay(false);
  }
  closeExtensionPopup(false);
  const activeTab = activeTabId ? tabs.get(activeTabId) : null;
  mainWindow.webContents.focus();
  mainWindow.webContents.send('ui:focus-omnibox', {
    url: activeTab ? activeTab.url || '' : ''
  });
}

// ==========================================
// 6.5 Chrome 風格擴充功能浮動彈出小窗 (Extension Action Popup)
// ==========================================
function computeExtPopupBounds(anchor, width, height) {
  const cb = mainWindow.getContentBounds();
  const ax = anchor && typeof anchor.x === 'number' ? anchor.x : cb.width - 72;
  const ay = anchor && typeof anchor.y === 'number' ? anchor.y : getTopBarHeight() + 2;
  const rawX = Math.round(cb.x + ax - width);
  const rawY = Math.round(cb.y + ay);

  const disp = screen.getDisplayMatching({ x: cb.x + Math.round(ax), y: rawY, width: 10, height: 10 });
  const wa = disp && disp.workArea ? disp.workArea : { x: 0, y: 0, width: 1920, height: 1080 };
  const clampedW = Math.min(Math.max(220, Math.round(width)), Math.max(240, wa.width - 16));
  const clampedH = Math.min(Math.max(96, Math.round(height)), Math.max(180, wa.height - 16));
  const clampedX = Math.max(wa.x + 8, Math.min(wa.x + wa.width - clampedW - 8, rawX));
  const clampedY = Math.max(wa.y + 8, Math.min(wa.y + wa.height - clampedH - 8, rawY));
  return { x: clampedX, y: clampedY, width: clampedW, height: clampedH };
}

function closeExtensionPopup(refocusMain = false) {
  if (!extPopupWin) return;
  const closingId = extPopupExtId;
  const win = extPopupWin;
  extPopupWin = null;
  extPopupExtId = '';
  extPopupAnchor = null;
  lastExtPopupClosed = { extId: closingId, time: Date.now() };
  try {
    if (!win.isDestroyed()) win.destroy();
  } catch {}
  if (refocusMain && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.focus();
  }
  sendState();
}

function openExtensionPopup(idOrKey, pos) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const ext = extManager.findByIdOrKey(idOrKey);
  if (!ext) return;
  if (!ext.enabled) {
    showShellToast(`「${ext.name}」目前已暫停，請先開啟開關啟用`);
    return;
  }

  // 點擊同一個擴充圖示時支援開關切換（含 blur 先觸發的防連點重開保護）
  if (extPopupWin && !extPopupWin.isDestroyed() && extPopupExtId === ext.id) {
    closeExtensionPopup(true);
    return;
  }
  if (lastExtPopupClosed.extId === ext.id && Date.now() - lastExtPopupClosed.time < 220) {
    lastExtPopupClosed = { extId: '', time: 0 };
    return;
  }

  closeTransientOverlay(false);
  closeExtensionPopup(false);

  if (!ext.popupUrl) {
    if (ext.optionsUrl) {
      createTab(ext.optionsUrl, true, { adjacentToTabId: activeTabId, openerTabId: activeTabId });
      showShellToast(`已開啟「${ext.name}」選項設定頁`);
    } else {
      showShellToast(`「${ext.name}」無彈出小窗介面，已自動於網頁背景運作（右鍵可管理）`);
    }
    return;
  }

  const isLight = resolveEffectiveMode(store.getSettings()) === 'light';
  const initW = 368;
  const initH = 280;
  extPopupAnchor = pos && typeof pos.x === 'number' ? pos : null;
  const initBounds = computeExtPopupBounds(extPopupAnchor, initW, initH);

  const pop = new BrowserWindow({
    parent: mainWindow,
    x: initBounds.x,
    y: initBounds.y,
    width: initBounds.width,
    height: initBounds.height,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    show: false,
    roundedCorners: true,
    hasShadow: true,
    backgroundColor: isLight ? '#ffffff' : '#202124',
    webPreferences: {
      session: session.defaultSession,
      preload: path.join(__dirname, 'ext-popup-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  extPopupWin = pop;
  extPopupExtId = ext.id;
  sendState();

  let shown = false;
  const revealPopup = () => {
    if (shown || !extPopupWin || extPopupWin !== pop || pop.isDestroyed()) return;
    shown = true;
    pop.show();
    pop.focus();
    sendState();
  };

  pop.once('ready-to-show', revealPopup);
  const fallbackTimer = setTimeout(revealPopup, 220);

  pop.webContents.setWindowOpenHandler(({ url }) => {
    closeExtensionPopup(true);
    if (url) {
      createTab(url, true, { adjacentToTabId: activeTabId, openerTabId: activeTabId });
    }
    return { action: 'deny' };
  });

  pop.webContents.on('will-navigate', (ev, url) => {
    if (url && /^https?:\/\//i.test(url)) {
      ev.preventDefault();
      closeExtensionPopup(true);
      createTab(url, true, { adjacentToTabId: activeTabId, openerTabId: activeTabId });
    }
  });

  pop.webContents.on('before-input-event', (ev, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') {
      ev.preventDefault();
      closeExtensionPopup(true);
    }
  });

  pop.on('blur', () => {
    if (!extPopupWin || extPopupWin !== pop || pop.isDestroyed()) return;
    if (pop.webContents && !pop.webContents.isDestroyed() && pop.webContents.isDevToolsFocused()) return;
    closeExtensionPopup(false);
  });

  pop.on('closed', () => {
    clearTimeout(fallbackTimer);
    if (extPopupWin === pop) {
      extPopupWin = null;
      extPopupExtId = '';
      extPopupAnchor = null;
      sendState();
    }
  });

  pop.loadURL(ext.popupUrl).catch((err) => {
    closeExtensionPopup(true);
    showShellToast(`開啟擴充彈出小窗失敗：${err.message}`, true);
  });
}

function openExtensionContextMenu(idOrKey, pos) {
  const ext = extManager.findByIdOrKey(idOrKey);
  if (!ext) return;
  const keyId = ext.key || ext.id;
  const template = [
    { label: `${ext.name} (v${ext.version})`, enabled: false },
    { type: 'separator' }
  ];
  if (ext.enabled && ext.popupUrl) {
    template.push({
      label: '開啟擴充彈出小窗',
      click: () => openExtensionPopup(keyId, pos)
    });
  }
  if (ext.enabled && ext.optionsUrl) {
    template.push({
      label: '擴充功能選項',
      click: () => createTab(ext.optionsUrl, true, { adjacentToTabId: activeTabId, openerTabId: activeTabId })
    });
  }
  template.push(
    {
      label: '釘選至工具列',
      type: 'checkbox',
      checked: ext.pinned !== false,
      click: () => {
        extManager.setPinned(keyId, ext.pinned === false);
        sendState();
      }
    },
    {
      label: '啟用此擴充功能',
      type: 'checkbox',
      checked: ext.enabled !== false,
      click: async () => {
        if (ext.enabled !== false) closeExtensionPopup(false);
        await extManager.setEnabled(keyId, ext.enabled === false);
        sendState();
      }
    },
    { type: 'separator' },
    {
      label: '管理所有擴充功能',
      click: () => togglePanel('extensions')
    },
    {
      label: '從 Portolan 移除',
      click: () => {
        closeExtensionPopup(false);
        extManager.remove(keyId);
        sendState();
      }
    }
  );
  popupAt(template, pos);
}

function reloadTab(tab, ignoreCache = false) {
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  const wc = tab.view.webContents;
  if (isErrorPageUrl(wc.getURL()) && tab.url) {
    navigateTab(tab, tab.url);
    return;
  }
  if (ignoreCache) wc.reloadIgnoringCache();
  else wc.reload();
}

function reloadOrStopActiveTab() {
  const tab = tabs.get(activeTabId);
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  if (tab.isLoading) tab.view.webContents.stop();
  else reloadTab(tab, false);
}

function reloadActiveTab(ignoreCache = false) {
  reloadTab(tabs.get(activeTabId), ignoreCache);
}

function stepZoomOnTab(tab, direction) {
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  const wc = tab.view.webContents;
  let next = 1;
  if (direction !== 0) {
    const cur = wc.getZoomFactor() || 1;
    let nearestIdx = 0;
    let bestDiff = Infinity;
    ZOOM_LEVELS.forEach((z, idx) => {
      const d = Math.abs(z - cur);
      if (d < bestDiff) {
        bestDiff = d;
        nearestIdx = idx;
      }
    });
    const nextIdx = Math.min(ZOOM_LEVELS.length - 1, Math.max(0, nearestIdx + (direction > 0 ? 1 : -1)));
    next = ZOOM_LEVELS[nextIdx];
  }
  wc.setZoomFactor(next);
  tab.zoomFactor = next;
  const host = getHostname(tab.url);
  if (host) {
    store.setHostZoom(host, next);
  }
  sendState();
}

function adjustZoom(delta) {
  const tab = tabs.get(activeTabId);
  if (!tab) return;
  if (delta === 0) stepZoomOnTab(tab, 0);
  else stepZoomOnTab(tab, delta > 0 ? 1 : -1);
}

function openZoomPopover(pos) {
  const tab = tabs.get(activeTabId);
  if (!tab || !mainWindow || mainWindow.isDestroyed()) return;
  const [winW] = mainWindow.getContentSize();
  const w = 264;
  const x = pos && typeof pos.x === 'number' ? Math.min(winW - w - 8, Math.max(8, pos.x - w + 40)) : winW - 360;
  const y = pos && typeof pos.y === 'number' ? pos.y : getTopBarHeight() - 2;
  showOverlay('zoom', { x, y, width: w, height: 74, maxHeight: 90 }, { zoomFactor: tab.zoomFactor || 1 }, false);
}

function openDownloadsPopover(pos) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (overlayState.mode === 'downloads') {
    closeTransientOverlay(true);
    return;
  }
  const [winW] = mainWindow.getContentSize();
  const w = 386;
  const x = pos && typeof pos.x === 'number' ? Math.min(winW - w - 8, Math.max(8, pos.x - w + 36)) : winW - w - 16;
  const y = pos && typeof pos.y === 'number' ? pos.y : getTopBarHeight() - 2;
  showOverlay(
    'downloads',
    { x, y, width: w, height: 280, maxHeight: 390 },
    { downloads: store.getDownloads().slice(0, 8) },
    true
  );
}

function toggleDevToolsForActiveTab() {
  const tab = tabs.get(activeTabId);
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  const wc = tab.view.webContents;
  if (wc.isDevToolsOpened()) wc.closeDevTools();
  else wc.openDevTools({ mode: 'detach' });
}

function printActiveTab() {
  const tab = tabs.get(activeTabId);
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  tab.view.webContents.print();
}

function cycleTab(offset) {
  const ids = Array.from(tabs.keys());
  if (ids.length <= 1 || !activeTabId) return;
  const idx = ids.indexOf(activeTabId);
  switchTab(ids[(idx + offset + ids.length) % ids.length]);
}

function attachShortcuts(wc) {
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;

    const key = (input.key || '').toLowerCase();
    const mod = input.control || input.meta;

    if (key === 'escape') {
      if (overlayState.mode && overlayState.mode !== 'find') {
        closeTransientOverlay(true);
        event.preventDefault();
        return;
      }
      if (findState.open) {
        closeFindBar();
        event.preventDefault();
        return;
      }
    }
    if (key === 'f3' && !mod && !input.alt) {
      if (!findState.open) openFindBar();
      else if (findState.query) runFindInPage(findState.query, !input.shift, true, findState.matchCase);
      event.preventDefault();
      return;
    }
    if (key === 'f6' && !mod && !input.alt) {
      focusOmnibox();
      event.preventDefault();
      return;
    }
    if (key === 'f11' && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setFullScreen(!mainWindow.isFullScreen());
      event.preventDefault();
      return;
    }
    if (input.alt && !mod && key === 'arrowleft') {
      const tab = tabs.get(activeTabId);
      if (tab && tab.view && tab.view.webContents.navigationHistory.canGoBack()) {
        tab.view.webContents.navigationHistory.goBack();
      }
      event.preventDefault();
      return;
    }
    if (input.alt && !mod && key === 'arrowright') {
      const tab = tabs.get(activeTabId);
      if (tab && tab.view && tab.view.webContents.navigationHistory.canGoForward()) {
        tab.view.webContents.navigationHistory.goForward();
      }
      event.preventDefault();
      return;
    }
    if (input.alt && !mod && input.shift && key === 's') {
      if (splitPair) closeSplitView();
      else openCommandPalette('split');
      event.preventDefault();
      return;
    }
    if (input.alt && !mod && !input.shift && key === 'p') {
      togglePictureInPictureActiveTab();
      event.preventDefault();
      return;
    }
    if (key === 'f5') {
      reloadActiveTab(input.control || input.shift);
      event.preventDefault();
      return;
    }
    if (key === 'f12') {
      toggleDevToolsForActiveTab();
      event.preventDefault();
      return;
    }
    if (input.alt && !mod && key === 'd') {
      focusOmnibox();
      event.preventDefault();
      return;
    }

    if (!mod) return;

    if (key === 'k' && !input.shift) {
      if (overlayState.mode === 'palette') closeTransientOverlay(true);
      else openCommandPalette('');
      event.preventDefault();
    } else if (key === 'a' && input.shift) {
      if (overlayState.mode === 'palette') closeTransientOverlay(true);
      else openCommandPalette('');
      event.preventDefault();
    } else if (key === 't' && !input.shift) {
      createTab('chrome://newtab', true, { focusOmnibox: true });
      event.preventDefault();
    } else if (key === 't' && input.shift) {
      reopenClosedTab();
      event.preventDefault();
    } else if (key === 'n' && input.shift) {
      createTab('chrome://newtab', true, { incognito: true, focusOmnibox: true });
      event.preventDefault();
    } else if (key === 's' && input.shift) {
      captureActiveTab('save');
      event.preventDefault();
    } else if (key === 'p' && input.shift) {
      exportActiveTabToPdf();
      event.preventDefault();
    } else if (key === 'c' && input.shift) {
      copyActiveUrl();
      event.preventDefault();
    } else if (key === 'e' && input.shift) {
      togglePanel('cookies');
      event.preventDefault();
    } else if (key === 'u' && !input.shift) {
      viewSourceOfActiveTab();
      event.preventDefault();
    } else if (key === 'w' && !input.shift) {
      if (activeTabId) closeTab(activeTabId);
      event.preventDefault();
    } else if (key === 'l' && !input.shift) {
      focusOmnibox();
      event.preventDefault();
    } else if (key === 'f' && !input.shift) {
      openFindBar();
      event.preventDefault();
    } else if (key === 'g' && !input.alt) {
      if (findState.open && findState.query) {
        runFindInPage(findState.query, !input.shift, true, findState.matchCase);
      } else {
        openFindBar();
      }
      event.preventDefault();
    } else if (key === 'p' && !input.shift) {
      printActiveTab();
      event.preventDefault();
    } else if (key === 'h' && !input.shift) {
      openInternalPage('history');
      event.preventDefault();
    } else if (key === 'j' && !input.shift) {
      openInternalPage('downloads');
      event.preventDefault();
    } else if (key === 'o' && input.shift) {
      openInternalPage('bookmarks');
      event.preventDefault();
    } else if (key === ',') {
      openInternalPage('settings');
      event.preventDefault();
    } else if (key === 'r') {
      reloadActiveTab(input.shift);
      event.preventDefault();
    } else if (key === 'd' && !input.shift) {
      handleStarBookmarkAction(null);
      event.preventDefault();
    } else if (key === 'b' && input.shift) {
      toggleBookmarksBar();
      event.preventDefault();
    } else if (key === 'i' && input.shift) {
      toggleDevToolsForActiveTab();
      event.preventDefault();
    } else if (key === 'tab') {
      cycleTab(input.shift ? -1 : 1);
      event.preventDefault();
    } else if (key === 'pageup') {
      cycleTab(-1);
      event.preventDefault();
    } else if (key === 'pagedown') {
      cycleTab(1);
      event.preventDefault();
    } else if (/^[1-9]$/.test(key) && !input.shift) {
      const ids = Array.from(tabs.keys());
      const targetIdx = key === '9' ? ids.length - 1 : parseInt(key, 10) - 1;
      if (ids[targetIdx]) switchTab(ids[targetIdx]);
      event.preventDefault();
    } else if (key === '=' || key === '+') {
      adjustZoom(0.1);
      event.preventDefault();
    } else if (key === '-') {
      adjustZoom(-0.1);
      event.preventDefault();
    } else if (key === '0') {
      adjustZoom(0);
      event.preventDefault();
    }
  });
}

// ==========================================
// 7. 原生選單（全純文字，無 Emoji）
// ==========================================
function popupAt(template, pos) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  closeTransientOverlay(false);
  const menu = Menu.buildFromTemplate(template);
  const opts = { window: mainWindow };
  if (pos && typeof pos.x === 'number' && typeof pos.y === 'number') {
    opts.x = Math.round(pos.x);
    opts.y = Math.round(pos.y);
  }
  menu.popup(opts);
}

// 右鍵或長按上一頁／下一頁：彈出此分頁完整導覽歷史堆疊
function openNavHistoryMenu(pos) {
  const tab = tabs.get(activeTabId);
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  const nav = tab.view.webContents.navigationHistory;
  const entries = typeof nav.getAllEntries === 'function' ? nav.getAllEntries() : [];
  const activeIdx = typeof nav.getActiveIndex === 'function' ? nav.getActiveIndex() : -1;
  if (!entries.length) return;

  const items = [];
  const start = Math.max(0, activeIdx - 8);
  const end = Math.min(entries.length - 1, activeIdx + 6);
  for (let i = end; i >= start; i--) {
    const e = entries[i];
    if (!e || isErrorPageUrl(e.url)) continue;
    const route = parseInternalRoute(e.url);
    const label = route ? INTERNAL_ROUTES[route] : (e.title || e.url || '頁面');
    items.push({
      label: label.slice(0, 48),
      type: 'radio',
      checked: i === activeIdx,
      click: () => {
        if (i !== activeIdx && typeof nav.goToIndex === 'function') {
          nav.goToIndex(i);
        }
      }
    });
  }
  if (items.length === 0) return;
  items.push(
    { type: 'separator' },
    { label: '顯示完整瀏覽紀錄 (Ctrl+H)', click: () => openInternalPage('history') }
  );
  popupAt(items, pos);
}

// 右鍵導覽工具列：快速自訂要顯示哪些工具列按鈕
function openToolbarContextMenu(pos) {
  const s = store.getSettings();
  const tb = s.toolbarButtons || {};
  const toggleBtn = (key) => {
    store.updateSettings({ toolbarButtons: { ...tb, [key]: !tb[key] } });
    sendState();
  };
  popupAt(
    [
      { label: '自訂導覽工具列按鈕', enabled: false },
      { type: 'separator' },
      { label: '首頁按鈕', type: 'checkbox', checked: tb.home !== false, click: () => toggleBtn('home') },
      { label: '並排分割檢視按鈕', type: 'checkbox', checked: tb.split !== false, click: () => toggleBtn('split') },
      { label: '子母畫面 (PiP) 按鈕', type: 'checkbox', checked: Boolean(tb.pip), click: () => toggleBtn('pip') },
      { label: 'Cookie 編輯器按鈕', type: 'checkbox', checked: tb.cookies !== false, click: () => toggleBtn('cookies') },
      { label: '畫面截圖按鈕', type: 'checkbox', checked: tb.screenshot !== false, click: () => toggleBtn('screenshot') },
      { label: '網頁強制深色按鈕', type: 'checkbox', checked: tb.darkWeb !== false, click: () => toggleBtn('darkWeb') },
      { label: '統合側邊欄按鈕', type: 'checkbox', checked: tb.sidePanel !== false, click: () => toggleBtn('sidePanel') },
      { label: '擴充功能按鈕', type: 'checkbox', checked: tb.extensions !== false, click: () => toggleBtn('extensions') },
      { label: '下載項目按鈕', type: 'checkbox', checked: tb.downloads !== false, click: () => toggleBtn('downloads') },
      { type: 'separator' },
      { label: '顯示書籤列 (Ctrl+Shift+B)', type: 'checkbox', checked: s.showBookmarksBar, click: toggleBookmarksBar },
      {
        label: '顯示底部狀態列',
        type: 'checkbox',
        checked: s.showStatusBar,
        click: () => {
          store.updateSettings({ showStatusBar: !s.showStatusBar });
          updateActiveViewBounds();
          sendState();
        }
      }
    ],
    pos
  );
}

function openTabSearchMenu() {
  openCommandPalette('');
}

function openSiteInfoMenu(pos) {
  const tab = tabs.get(activeTabId);
  const url = tab ? tab.url : '';
  const origin = getOrigin(url);
  const host = getHostname(url);
  const isInternal = url.startsWith('chrome://');
  const isHttps = url.startsWith('https://');
  const isHttp = url.startsWith('http://');
  const whitelisted = host ? adBlocker.isSiteWhitelisted(host) : false;

  const statusLabel = tab && tab.isIncognito
    ? `無痕隱私分頁 · ${host || '本機'}`
    : isInternal
      ? 'Portolan 內建系統頁面'
      : isHttps
        ? `連線安全 (HTTPS) · ${host}`
        : isHttp
          ? `不安全的連線 (HTTP) · ${host}`
          : '本機 / 特殊頁面';

  const template = [
    { label: statusLabel, enabled: false },
    { type: 'separator' }
  ];

  if (host) {
    const sitePerms = store.getAllPermissions()[origin] || {};
    const permEntries = Object.entries(sitePerms);

    template.push(
      {
        label: `編輯 ${host} 的 Cookie（側邊欄快速編輯）`,
        click: () => togglePanel('cookies')
      },
      {
        label: `檢視 ${host} 的 Cookie 與網站資料`,
        click: () => openInternalPage('cookies', `?q=${encodeURIComponent(host)}`)
      },
      {
        label: whitelisted ? `在此網站恢復廣告攔截 (${host})` : `在此網站暫停廣告攔截 (${host})`,
        click: () => {
          try {
            adBlocker.toggleWhitelistSite(host);
            broadcastInternal({ type: 'adblock', adblock: adBlocker.getState() });
            sendState();
            if (tab) reloadTab(tab, false);
          } catch {}
        }
      }
    );

    if (permEntries.length > 0) {
      template.push({
        label: `已儲存的網站權限 (${permEntries.length})`,
        submenu: [
          ...permEntries.map(([p, decision]) => ({
            label: `${PERMISSION_LABELS[p] || p}：${decision === 'allow' ? '已允許' : '已拒絕'}（點擊重設）`,
            click: () => {
              store.removeSitePermission(origin, p);
              broadcastInternal({ type: 'permissions' });
              showShellToast(`已重設 ${host} 的「${PERMISSION_LABELS[p] || p}」權限`);
            }
          })),
          { type: 'separator' },
          {
            label: '重設此網站所有權限',
            click: () => {
              store.removeSitePermission(origin);
              broadcastInternal({ type: 'permissions' });
              showShellToast(`已重設 ${host} 的所有權限`);
            }
          }
        ]
      });
    }

    template.push(
      { type: 'separator' },
      { label: '翻譯此網頁（繁體中文）', click: () => translateTab(tab) },
      {
        label: tab.forceDark ? '關閉網頁強制深色模式' : '開啟網頁強制深色模式',
        click: toggleForceDarkActiveTab
      },
      {
        label: tab.mobileMode ? '切換回桌面版檢視' : '切換為行動版檢視 (Mobile UA)',
        click: toggleMobileModeActiveTab
      }
    );
  } else {
    template.push({
      label: 'Cookie 與網站資料',
      click: () => openInternalPage('cookies')
    });
  }

  if (tab && tab.zoomFactor && tab.zoomFactor !== 1) {
    template.push({
      label: `重設頁面縮放（目前 ${Math.round(tab.zoomFactor * 100)}%）`,
      click: () => adjustZoom(0)
    });
  }

  template.push(
    { type: 'separator' },
    { label: '管理所有網站權限', click: () => openInternalPage('settings') }
  );

  popupAt(template, pos);
}

function openTabGroupMenu(groupId, pos) {
  const grp = tabGroups.get(groupId);
  if (!grp) return;
  const template = [
    { label: `群組：${grp.title}`, enabled: false },
    {
      label: '重新命名與更換顏色...',
      click: () => setTimeout(() => openTabGroupEditorPopover(groupId, pos), 20)
    },
    { label: grp.collapsed ? '展開群組分頁' : '折疊群組分頁', click: () => toggleGroupCollapsed(groupId) },
    {
      label: '在群組內新增分頁',
      click: () => createTab('chrome://newtab', true, { groupId, focusOmnibox: true })
    },
    { type: 'separator' },
    { label: '解散此群組', click: () => ungroupAll(groupId) },
    { label: '關閉群組內所有分頁', click: () => closeGroupTabs(groupId) }
  ];
  popupAt(template, pos);
}

function openTabContextMenu(tabId, pos) {
  const tab = tabs.get(tabId);
  if (!tab) return;
  const ids = Array.from(tabs.keys());
  const idx = ids.indexOf(tabId);
  const rightIds = ids.slice(idx + 1).filter((oid) => !tabs.get(oid).pinned);

  const groupSubmenu = [];
  if (tabGroups.size > 0) {
    for (const grp of tabGroups.values()) {
      groupSubmenu.push({
        label: `加入「${grp.title}」群組`,
        type: 'radio',
        checked: tab.groupId === grp.id,
        click: () => assignTabToGroup(tabId, grp.id)
      });
    }
    groupSubmenu.push({ type: 'separator' });
  }
  groupSubmenu.push({
    label: '建立新群組並命名...',
    click: () => {
      const gid = createGroupWithTab(tabId, 'blue');
      if (gid) setTimeout(() => openTabGroupEditorPopover(gid, pos), 30);
    }
  });
  for (const [colorKey, meta] of Object.entries(GROUP_COLORS)) {
    groupSubmenu.push({
      label: `快速新群組（${meta.label}）`,
      click: () => createGroupWithTab(tabId, colorKey)
    });
  }
  if (tab.groupId) {
    groupSubmenu.push(
      { type: 'separator' },
      { label: '移出目前群組', click: () => assignTabToGroup(tabId, null) }
    );
  }

  const inThisSplit = Boolean(splitPair && (splitPair.leftId === tabId || splitPair.rightId === tabId));

  const template = [
    {
      label: '在此分頁右側新增分頁',
      click: () => createTab('chrome://newtab', true, { adjacentToTabId: tabId, groupId: tab.groupId, focusOmnibox: true })
    },
    {
      label: inThisSplit ? '結束並排分割畫面' : '將此分頁並排顯示於右側',
      enabled: inThisSplit || tabId !== activeTabId,
      click: () => {
        if (inThisSplit) closeSplitView();
        else enterSplitViewWithTab(tabId);
      }
    },
    { type: 'separator' },
    {
      label: '重新載入分頁',
      click: () => {
        if (tab.isSleeping) switchTab(tabId);
        else reloadTab(tab, false);
      }
    },
    {
      label: '複製分頁',
      click: () => createTab(tab.url, true, { incognito: tab.isIncognito, adjacentToTabId: tabId, openerTabId: tabId, groupId: tab.groupId })
    },
    { label: tab.pinned ? '取消釘選分頁' : '釘選分頁', click: () => togglePinTab(tabId) },
    { label: '分頁群組', enabled: !tab.pinned, submenu: groupSubmenu },
    { label: tab.isMuted ? '取消靜音分頁' : '將分頁靜音', click: () => toggleMuteTab(tabId) },
    {
      label: tab.isSleeping ? '喚醒此分頁' : '休眠此分頁（釋放記憶體）',
      enabled: tab.id !== activeTabId && !inThisSplit,
      click: () => (tab.isSleeping ? switchTab(tabId) : sleepTab(tabId))
    },
    {
      label: '休眠所有其他背景分頁',
      enabled: tabs.size > 1,
      click: sleepAllBackgroundTabs
    },
    { type: 'separator' },
    { label: '關閉分頁', click: () => closeTab(tabId) },
    {
      label: '關閉其他分頁',
      enabled: tabs.size > 1,
      click: () => {
        for (const otherId of Array.from(tabs.keys())) {
          if (otherId !== tabId && !tabs.get(otherId).pinned) closeTab(otherId);
        }
      }
    },
    {
      label: '關閉右側分頁',
      enabled: rightIds.length > 0,
      click: () => {
        for (const oid of rightIds) closeTab(oid);
      }
    },
    { label: '重新開啟已關閉的分頁 (Ctrl+Shift+T)', enabled: closedTabsStack.length > 0, click: () => reopenClosedTab() }
  ];
  popupAt(template, pos);
}

function openAllBookmarksInFolder(folderId, incognito = false) {
  const list = store.getFolderBookmarksRecursive(folderId);
  if (list.length === 0) {
    showShellToast('此書籤群組內尚無書籤');
    return;
  }
  const capped = list.slice(0, 25);
  capped.forEach((bm, i) => {
    createTab(bm.url, i === 0, { incognito });
  });
  showShellToast(`已於${incognito ? '無痕' : '新'}分頁開啟 ${capped.length} 個書籤`);
}

// ==========================================
// 書籤資料夾選單網頁圖示（16x16 NativeImage 快取）
// ==========================================
const faviconMemCache = new Map();

function createSolidFolderIcon() {
  const w = 16;
  const h = 16;
  const buf = Buffer.alloc(w * h * 4, 0);
  const paint = (x, y, r, g, b, a = 255) => {
    if (x < 0 || x >= w || y < 0 || y >= h) return;
    const i = (y * w + x) * 4;
    buf[i] = b;
    buf[i + 1] = g;
    buf[i + 2] = r;
    buf[i + 3] = a;
  };
  for (let y = 3; y <= 13; y++) {
    for (let x = 1; x <= 14; x++) {
      if (y === 3 && x > 6) continue;
      if (y === 4 && x > 7) continue;
      const isEdge = y === 3 || y === 13 || x === 1 || x === 14 || (y === 5 && x >= 7);
      if (isEdge) paint(x, y, 224, 174, 62, 255);
      else paint(x, y, 245, 198, 86, 255);
    }
  }
  return nativeImage.createFromBitmap(buf, { width: w, height: h });
}

function createDefaultGlobeIcon() {
  const w = 16;
  const h = 16;
  const buf = Buffer.alloc(w * h * 4, 0);
  const paint = (x, y, r, g, b, a = 220) => {
    const i = (y * w + x) * 4;
    buf[i] = b; buf[i + 1] = g; buf[i + 2] = r; buf[i + 3] = a;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - 7.5;
      const dy = y - 7.5;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (Math.abs(dist - 5.6) < 0.85 || (dist < 5.6 && (y === 7 || x === 7))) {
        paint(x, y, 150, 160, 175, 230);
      }
    }
  }
  return nativeImage.createFromBitmap(buf, { width: w, height: h });
}

let cachedFolderMenuIcon = null;
let cachedGlobeMenuIcon = null;
function getFolderMenuIcon() {
  if (!cachedFolderMenuIcon) cachedFolderMenuIcon = createSolidFolderIcon();
  return cachedFolderMenuIcon;
}
function getGlobeMenuIcon() {
  if (!cachedGlobeMenuIcon) cachedGlobeMenuIcon = createDefaultGlobeIcon();
  return cachedGlobeMenuIcon;
}

function fetchSmallImageBuffer(urlString, timeoutMs = 600, depth = 0) {
  return new Promise((resolve) => {
    if (!urlString || !/^https?:\/\//i.test(urlString) || depth > 3) return resolve(null);
    const mod = urlString.startsWith('https://') ? https : require('http');
    const req = mod.get(
      urlString,
      { headers: { 'User-Agent': CLEAN_CHROME_UA } },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          try {
            const next = new URL(res.headers.location, urlString).href;
            return resolve(fetchSmallImageBuffer(next, timeoutMs, depth + 1));
          } catch {
            return resolve(null);
          }
        }
        if (res.statusCode !== 200) {
          res.resume();
          return resolve(null);
        }
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size <= 256 * 1024) chunks.push(c);
        });
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', () => resolve(null));
      }
    );
    req.on('error', () => resolve(null));
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      resolve(null);
    });
  });
}

async function resolveBookmarkMenuIcon(item, allowNetworkFetch = true) {
  if (!item || !item.url) return getGlobeMenuIcon();
  const host = getHostname(item.url);
  const cacheKey = host || item.url;
  if (faviconMemCache.has(cacheKey)) {
    return faviconMemCache.get(cacheKey);
  }

  if (item.favicon && /^data:image\/(png|jpe?g|bmp|ico|x-icon)/i.test(item.favicon)) {
    try {
      const img = nativeImage.createFromDataURL(item.favicon);
      if (!img.isEmpty()) {
        const resized = img.resize({ width: 16, height: 16 });
        faviconMemCache.set(cacheKey, resized);
        return resized;
      }
    } catch {}
  }

  const hash = crypto.createHash('md5').update(cacheKey).digest('hex');
  const diskPath = path.join(FAVICON_CACHE_DIR, `${hash}.png`);
  if (fs.existsSync(diskPath)) {
    try {
      const img = nativeImage.createFromPath(diskPath);
      if (!img.isEmpty()) {
        const resized = img.resize({ width: 16, height: 16 });
        faviconMemCache.set(cacheKey, resized);
        return resized;
      }
    } catch {}
  }

  if (!allowNetworkFetch || !host) return getGlobeMenuIcon();

  const candidates = [];
  if (item.favicon && /^https?:\/\//i.test(item.favicon) && !/\.svg(\?|$)/i.test(item.favicon)) {
    candidates.push(item.favicon);
  }
  candidates.push(`https://www.google.com/s2/favicons?sz=32&domain=${encodeURIComponent(host)}`);

  for (const url of candidates) {
    const buf = await fetchSmallImageBuffer(url, 650);
    if (!buf || buf.length < 32) continue;
    try {
      const img = nativeImage.createFromBuffer(buf);
      if (!img.isEmpty()) {
        const resized = img.resize({ width: 16, height: 16 });
        faviconMemCache.set(cacheKey, resized);
        try { fs.writeFileSync(diskPath, resized.toPNG()); } catch {}
        if (!item.favicon) {
          const dataUrl = resized.toDataURL();
          store.updateBookmarkFavicon(item.url, getOrigin(item.url), dataUrl);
        }
        return resized;
      }
    } catch {}
  }

  return getGlobeMenuIcon();
}

async function warmBookmarkFolderFavicons() {
  const bms = store.getBookmarks().filter((b) => b.type !== 'folder' && b.url);
  for (const bm of bms.slice(0, 60)) {
    await resolveBookmarkMenuIcon(bm, true).catch(() => {});
  }
  sendState();
}

async function buildFolderMenuItemsAsync(folderId, depth = 0) {
  const all = store.getBookmarks();
  const children = all.filter((b) => (b.parentId || '') === folderId);
  if (children.length === 0) {
    return [{ label: '（空資料夾）', enabled: false }];
  }
  const results = [];
  for (const item of children) {
    if (item.type === 'folder') {
      const sub = depth < 5
        ? await buildFolderMenuItemsAsync(item.id, depth + 1)
        : [{ label: '（層級過深）', enabled: false }];
      results.push({
        label: item.title,
        icon: getFolderMenuIcon(),
        submenu: sub
      });
    } else {
      const icon = await resolveBookmarkMenuIcon(item, true);
      results.push({
        label: (item.title || item.url).slice(0, 46),
        icon,
        click: (_menuItem, _win, event) => {
          if (event && (event.ctrlKey || event.metaKey || event.shiftKey)) {
            createTab(item.url, Boolean(event.shiftKey), { adjacentToTabId: activeTabId, openerTabId: activeTabId });
          } else {
            const t = tabs.get(activeTabId);
            if (t) navigateTab(t, item.url);
          }
        }
      });
    }
  }
  return results;
}

async function openBookmarkOverflowMenu(overflowIds, pos) {
  if (!Array.isArray(overflowIds) || overflowIds.length === 0) return;
  const all = store.getBookmarks();
  const byId = new Map(all.map((b) => [b.id, b]));
  const items = [];

  for (const id of overflowIds) {
    const item = byId.get(id);
    if (!item) continue;
    if (item.type === 'folder') {
      const subItems = await buildFolderMenuItemsAsync(item.id, 1);
      const links = store.getFolderBookmarksRecursive(item.id);
      subItems.push(
        { type: 'separator' },
        {
          label: `全部在新分頁開啟 (${links.length})`,
          enabled: links.length > 0,
          click: () => openAllBookmarksInFolder(item.id, false)
        },
        {
          label: '重新命名此資料夾...',
          click: () => setTimeout(() => openBookmarkEditorPopover({ id: item.id, itemType: 'folder', title: item.title, parentId: item.parentId || '' }, pos), 20)
        }
      );
      items.push({ label: item.title, icon: getFolderMenuIcon(), submenu: subItems });
    } else {
      const icon = await resolveBookmarkMenuIcon(item, true);
      items.push({
        label: (item.title || item.url).slice(0, 48),
        icon,
        click: (_menuItem, _win, event) => {
          if (event && (event.ctrlKey || event.metaKey || event.shiftKey)) {
            createTab(item.url, Boolean(event.shiftKey), { adjacentToTabId: activeTabId, openerTabId: activeTabId });
          } else {
            const t = tabs.get(activeTabId);
            if (t) navigateTab(t, item.url);
          }
        }
      });
    }
  }

  if (items.length === 0) return;
  items.push(
    { type: 'separator' },
    { label: '開啟書籤管理員', click: () => openInternalPage('bookmarks') }
  );
  popupAt(items, pos);
}

async function openBookmarkFolderMenu(folderId, pos) {
  const folder = store.getBookmarks().find((b) => b.id === folderId && b.type === 'folder');
  if (!folder) return;
  const items = await buildFolderMenuItemsAsync(folderId, 0);
  const allLinks = store.getFolderBookmarksRecursive(folderId);
  const activeTab = tabs.get(activeTabId);
  const canAddCur = Boolean(activeTab && activeTab.url && !activeTab.url.startsWith('chrome://'));

  items.push(
    { type: 'separator' },
    {
      label: `全部在新分頁開啟 (${allLinks.length})`,
      enabled: allLinks.length > 0,
      click: () => openAllBookmarksInFolder(folderId, false)
    },
    {
      label: '將目前分頁加入此資料夾',
      enabled: canAddCur,
      click: () => {
        if (!activeTab) return;
        store.addBookmark({
          title: activeTab.title || activeTab.url,
          url: activeTab.url,
          favicon: activeTab.favicon || '',
          parentId: folderId
        });
        broadcastInternal({ type: 'bookmarks' });
        showShellToast(`已將此頁加入「${folder.title}」`);
        sendState();
      }
    },
    {
      label: '新增書籤至此資料夾...',
      click: () =>
        setTimeout(() => {
          openBookmarkEditorPopover(
            {
              itemType: 'bookmark',
              title: canAddCur ? activeTab.title : '',
              url: canAddCur ? activeTab.url : 'https://',
              parentId: folderId,
              favicon: canAddCur ? activeTab.favicon || '' : '',
              isNew: true
            },
            pos
          );
        }, 20)
    },
    {
      label: '重新命名資料夾...',
      click: () =>
        setTimeout(() => {
          openBookmarkEditorPopover(
            { id: folder.id, itemType: 'folder', title: folder.title, parentId: folder.parentId || '', isNew: false },
            pos
          );
        }, 20)
    }
  );
  popupAt(items, pos);
}

function openBookmarkContextMenu(bookmarkId, pos) {
  const all = store.getBookmarks();
  const item = all.find((b) => b.id === bookmarkId);
  if (!item) return;

  const siblings = all.filter((b) => (b.parentId || '') === (item.parentId || ''));
  const sibIdx = siblings.findIndex((b) => b.id === item.id);
  const folders = store.getFolders();

  const moveSubmenu = [
    {
      label: '書籤列（根目錄）',
      type: 'radio',
      checked: !(item.parentId || ''),
      click: () => {
        try {
          store.moveBookmarkToFolder(item.id, '');
          broadcastInternal({ type: 'bookmarks' });
          showShellToast('已移至書籤列（根目錄）');
          sendState();
        } catch (err) {
          showShellToast(err.message, true);
        }
      }
    }
  ];
  for (const f of folders) {
    if (f.id === item.id) continue;
    moveSubmenu.push({
      label: f.title,
      type: 'radio',
      checked: (item.parentId || '') === f.id,
      click: () => {
        try {
          store.moveBookmarkToFolder(item.id, f.id);
          broadcastInternal({ type: 'bookmarks' });
          showShellToast(`已移至書籤群組「${f.title}」`);
          sendState();
        } catch (err) {
          showShellToast(err.message, true);
        }
      }
    });
  }

  if (item.type === 'folder') {
    const allLinks = store.getFolderBookmarksRecursive(item.id);
    const folderTemplate = [
      {
        label: `全部在新分頁開啟 (${allLinks.length})`,
        enabled: allLinks.length > 0,
        click: () => openAllBookmarksInFolder(item.id, false)
      },
      {
        label: `全部在無痕分頁開啟 (${allLinks.length})`,
        enabled: allLinks.length > 0,
        click: () => openAllBookmarksInFolder(item.id, true)
      },
      { type: 'separator' },
      {
        label: '重新命名資料夾...',
        click: () =>
          setTimeout(() => {
            openBookmarkEditorPopover(
              { id: item.id, itemType: 'folder', title: item.title, parentId: item.parentId || '', isNew: false },
              pos
            );
          }, 20)
      },
      {
        label: '新增書籤至此資料夾...',
        click: () =>
          setTimeout(() => {
            openBookmarkEditorPopover(
              { itemType: 'bookmark', title: '', url: 'https://', parentId: item.id, isNew: true },
              pos
            );
          }, 20)
      },
      {
        label: '新增子資料夾...',
        click: () =>
          setTimeout(() => {
            openBookmarkEditorPopover(
              { itemType: 'folder', title: '', parentId: item.id, isNew: true },
              pos
            );
          }, 20)
      },
      { label: '移動至位置', submenu: moveSubmenu },
      {
        label: '向前移動順序',
        enabled: sibIdx > 0,
        click: () => {
          store.moveBookmark(item.id, -1);
          broadcastInternal({ type: 'bookmarks' });
          sendState();
        }
      },
      {
        label: '向後移動順序',
        enabled: sibIdx < siblings.length - 1,
        click: () => {
          store.moveBookmark(item.id, 1);
          broadcastInternal({ type: 'bookmarks' });
          sendState();
        }
      },
      {
        label: '在書籤管理員檢視',
        click: () => openInternalPage('bookmarks', `?folder=${encodeURIComponent(item.id)}`)
      },
      { type: 'separator' },
      {
        label: '刪除資料夾（含內部項目）',
        click: () => {
          store.deleteBookmark(item.id);
          broadcastInternal({ type: 'bookmarks' });
          showShellToast(`已刪除資料夾「${item.title}」`);
          sendState();
        }
      }
    ];
    popupAt(folderTemplate, pos);
    return;
  }

  const template = [
    { label: '在目前分頁開啟', click: () => { const t = tabs.get(activeTabId); if (t) navigateTab(t, item.url); } },
    { label: '在新分頁開啟', click: () => createTab(item.url, true, { adjacentToTabId: activeTabId, openerTabId: activeTabId }) },
    { label: '在背景分頁開啟', click: () => createTab(item.url, false, { adjacentToTabId: activeTabId, openerTabId: activeTabId }) },
    { label: '在右側並排開啟（分割畫面）', click: () => openUrlInRightSplit(item.url) },
    { label: '在無痕分頁開啟', click: () => createTab(item.url, true, { incognito: true }) },
    { type: 'separator' },
    { label: '編輯書籤...', click: () => setTimeout(() => openBookmarkEditorPopover({ id: item.id, itemType: 'bookmark', title: item.title, url: item.url, parentId: item.parentId || '', favicon: item.favicon || '', isNew: false }, pos), 20) },
    { label: '移動至資料夾', submenu: moveSubmenu },
    { label: '複製網址', click: () => { clipboard.writeText(item.url); showShellToast('已複製書籤網址'); } },
    {
      label: '加入稍後閱讀清單',
      click: () => {
        store.addReadingItem({ title: item.title, url: item.url, favicon: item.favicon || '' });
        showShellToast('已加入稍後閱讀清單');
        sendState();
      }
    },
    {
      label: '向前移動順序',
      enabled: sibIdx > 0,
      click: () => {
        store.moveBookmark(item.id, -1);
        broadcastInternal({ type: 'bookmarks' });
        sendState();
      }
    },
    {
      label: '向後移動順序',
      enabled: sibIdx < siblings.length - 1,
      click: () => {
        store.moveBookmark(item.id, 1);
        broadcastInternal({ type: 'bookmarks' });
        sendState();
      }
    },
    { type: 'separator' },
    {
      label: '刪除書籤',
      click: () => {
        store.deleteBookmark(item.id);
        broadcastInternal({ type: 'bookmarks' });
        showShellToast('已刪除書籤');
        sendState();
      }
    }
  ];
  popupAt(template, pos);
}

function openBookmarksBarEmptyMenu(pos) {
  const activeTab = tabs.get(activeTabId);
  const canBm = Boolean(activeTab && activeTab.url && !activeTab.url.startsWith('chrome://'));
  popupAt(
    [
      { label: '將目前分頁加入書籤...', enabled: canBm, click: () => setTimeout(() => handleStarBookmarkAction(pos), 20) },
      {
        label: '新增書籤...',
        click: () => setTimeout(() => openBookmarkEditorPopover({ itemType: 'bookmark', title: '', url: 'https://', parentId: '', isNew: true }, pos), 20)
      },
      {
        label: '新增書籤資料夾...',
        click: () => setTimeout(() => openBookmarkEditorPopover({ itemType: 'folder', title: '', parentId: '', isNew: true }, pos), 20)
      },
      { type: 'separator' },
      { label: '開啟書籤管理員 (Ctrl+Shift+O)', click: () => openInternalPage('bookmarks') },
      { label: '隱藏書籤列 (Ctrl+Shift+B)', click: toggleBookmarksBar }
    ],
    pos
  );
}

function openBookmarksPageEmptyMenu() {
  popupAt(
    [
      { label: '新增書籤...', click: () => broadcastInternal({ type: 'add-bookmark' }) },
      { label: '新增書籤群組（資料夾）...', click: () => broadcastInternal({ type: 'add-folder' }) },
      { type: 'separator' },
      { label: '匯入 Chrome HTML 書籤...', click: () => broadcastInternal({ type: 'trigger-import-html' }) },
      { label: '匯出 Chrome HTML 書籤...', click: () => broadcastInternal({ type: 'trigger-export-html' }) },
      { type: 'separator' },
      { label: '顯示／隱藏書籤列', click: toggleBookmarksBar }
    ],
    null
  );
}

function openNewTabContextMenu() {
  popupAt(
    [
      { label: '自訂主頁與主題...', click: () => broadcastInternal({ type: 'open-customizer' }) },
      { label: '管理常用捷徑（書籤）', click: () => openInternalPage('bookmarks') },
      { type: 'separator' },
      { label: '開啟快搜指令面板 (Ctrl+K)', click: () => setTimeout(() => openCommandPalette(''), 20) },
      { label: '前往 Chrome 線上應用程式商店', click: () => createTab(CWS_HOME_URL, true) },
      { label: '瀏覽器設定', click: () => openInternalPage('settings') }
    ],
    null
  );
}

function openScreenshotMenu(pos) {
  popupAt(
    [
      { label: '複製畫面截圖到剪貼簿', click: () => captureActiveTab('copy') },
      { label: '儲存畫面截圖 (PNG)', accelerator: 'CmdOrCtrl+Shift+S', click: () => captureActiveTab('save') },
      { type: 'separator' },
      { label: '將網頁另存為 PDF...', accelerator: 'CmdOrCtrl+Shift+P', click: exportActiveTabToPdf }
    ],
    pos
  );
}

function openMainMenu(pos) {
  const activeTab = tabs.get(activeTabId);
  const canBm = activeTab && activeTab.url && !activeTab.url.startsWith('chrome://');
  const isBm = canBm && store.isBookmarked(activeTab.url);
  const settings = store.getSettings();

  const recentClosedSubmenu =
    closedTabsStack.length === 0
      ? [{ label: '尚無最近關閉的分頁', enabled: false }]
      : [
          { label: '還原上一個關閉的分頁', accelerator: 'CmdOrCtrl+Shift+T', click: () => reopenClosedTab() },
          { type: 'separator' },
          ...[...closedTabsStack]
            .map((ct, idx) => ({ ct, idx }))
            .reverse()
            .slice(0, 12)
            .map(({ ct, idx }) => ({
              label: (ct.title || ct.url).slice(0, 44),
              click: () => reopenClosedTab(idx)
            }))
        ];

  const template = [
    { label: '快搜與指令面板...', accelerator: 'CmdOrCtrl+K', click: () => setTimeout(() => openCommandPalette(''), 20) },
    { type: 'separator' },
    { label: '新增分頁', accelerator: 'CmdOrCtrl+T', click: () => createTab('chrome://newtab', true, { focusOmnibox: true }) },
    { label: '新增無痕分頁', accelerator: 'CmdOrCtrl+Shift+N', click: () => createTab('chrome://newtab', true, { incognito: true, focusOmnibox: true }) },
    {
      label: splitPair ? '結束雙分頁並排檢視' : '雙分頁並排分割檢視...',
      accelerator: 'Alt+Shift+S',
      click: () => {
        if (splitPair) closeSplitView();
        else setTimeout(() => openCommandPalette('split'), 20);
      }
    },
    { label: '最近關閉的分頁', submenu: recentClosedSubmenu },
    { type: 'separator' },
    { label: '瀏覽紀錄', accelerator: 'CmdOrCtrl+H', click: () => openInternalPage('history') },
    { label: '下載項目', accelerator: 'CmdOrCtrl+J', click: () => openInternalPage('downloads') },
    {
      label: '書籤與閱讀清單',
      submenu: [
        { label: isBm ? '編輯此頁書籤...' : '將此分頁加入書籤...', accelerator: 'CmdOrCtrl+D', enabled: Boolean(canBm), click: () => setTimeout(() => handleStarBookmarkAction(null), 20) },
        { label: '加入稍後閱讀清單', enabled: Boolean(canBm), click: addActiveTabToReadingList },
        { label: '書籤管理員', accelerator: 'CmdOrCtrl+Shift+O', click: () => openInternalPage('bookmarks') },
        { type: 'separator' },
        { label: '顯示書籤列', type: 'checkbox', checked: settings.showBookmarksBar, accelerator: 'CmdOrCtrl+Shift+B', click: toggleBookmarksBar }
      ]
    },
    {
      label: '側邊工具欄',
      submenu: [
        { label: '閱讀清單', click: () => togglePanel('reading') },
        { label: '隨身筆記本', click: () => togglePanel('notes') },
        { label: '書籤側邊欄', click: () => togglePanel('bookmarks') },
        { label: '瀏覽紀錄側邊欄', click: () => togglePanel('history') },
        { label: '下載側邊欄', click: () => togglePanel('downloads') },
        { type: 'separator' },
        { label: 'Cookie 編輯器 (Ctrl+Shift+E)', click: () => togglePanel('cookies') },
        { label: '擴充功能', click: () => togglePanel('extensions') },
        { label: '廣告與追蹤器攔截', click: () => togglePanel('adblock') }
      ]
    },
    { type: 'separator' },
    { label: '在網頁中尋找...', accelerator: 'CmdOrCtrl+F', click: openFindBar },
    {
      label: '頁面工具',
      submenu: [
        { label: '翻譯此網頁（繁體中文）', enabled: Boolean(canBm), click: translateActiveTab },
        { label: '影片子母畫面 (PiP)', accelerator: 'Alt+P', enabled: Boolean(canBm), click: togglePictureInPictureActiveTab },
        { label: '休眠所有背景分頁（釋放記憶體）', click: sleepAllBackgroundTabs },
        { type: 'separator' },
        { label: '畫面截圖（複製到剪貼簿）', click: () => captureActiveTab('copy') },
        { label: '畫面截圖（儲存 PNG）', accelerator: 'CmdOrCtrl+Shift+S', click: () => captureActiveTab('save') },
        { label: '另存網頁為 PDF...', accelerator: 'CmdOrCtrl+Shift+P', click: exportActiveTabToPdf },
        { label: '複製目前網址', accelerator: 'CmdOrCtrl+Shift+C', click: copyActiveUrl },
        { type: 'separator' },
        {
          label: '網頁強制深色模式',
          type: 'checkbox',
          checked: Boolean(activeTab && activeTab.forceDark),
          enabled: Boolean(canBm),
          click: toggleForceDarkActiveTab
        },
        {
          label: '行動版檢視 (Mobile UA)',
          type: 'checkbox',
          checked: Boolean(activeTab && activeTab.mobileMode),
          enabled: Boolean(canBm),
          click: toggleMobileModeActiveTab
        },
        { type: 'separator' },
        { label: '列印...', accelerator: 'CmdOrCtrl+P', click: printActiveTab },
        { label: '檢視網頁原始碼', accelerator: 'CmdOrCtrl+U', enabled: Boolean(canBm), click: viewSourceOfActiveTab }
      ]
    },
    {
      label: '縮放與檢視',
      submenu: [
        { label: '放大', accelerator: 'CmdOrCtrl+=', click: () => adjustZoom(0.1) },
        { label: '縮小', accelerator: 'CmdOrCtrl+-', click: () => adjustZoom(-0.1) },
        { label: '重設為 100%', accelerator: 'CmdOrCtrl+0', click: () => adjustZoom(0) },
        { type: 'separator' },
        {
          label: '顯示底部狀態列',
          type: 'checkbox',
          checked: settings.showStatusBar,
          click: () => {
            store.updateSettings({ showStatusBar: !settings.showStatusBar });
            updateActiveViewBounds();
            sendState();
          }
        },
        { label: '全螢幕切換', accelerator: 'F11', click: () => mainWindow && mainWindow.setFullScreen(!mainWindow.isFullScreen()) }
      ]
    },
    { type: 'separator' },
    { label: 'Cookie 與網站資料', click: () => openInternalPage('cookies') },
    { label: '開發者工具', accelerator: 'F12', click: toggleDevToolsForActiveTab },
    { label: '設定', accelerator: 'CmdOrCtrl+,', click: () => openInternalPage('settings') },
    { label: '開啟 UserData 攜帶目錄', click: () => shell.openPath(USER_DATA_DIR) },
    { type: 'separator' },
    { label: '離開 Portolan', click: () => app.quit() }
  ];
  popupAt(template, pos);
}

function openProfileMenu(pos) {
  const template = [
    { label: 'Portolan 隔離模式（已啟用）', enabled: false },
    { label: USER_DATA_DIR, enabled: false },
    { type: 'separator' },
    { label: '新增無痕分頁 (Ctrl+Shift+N)', click: () => createTab('chrome://newtab', true, { incognito: true, focusOmnibox: true }) },
    { label: '設定與雲端同步', click: () => openInternalPage('settings') },
    { label: 'Cookie 與網站資料', click: () => openInternalPage('cookies') },
    { label: '書籤管理員', click: () => openInternalPage('bookmarks') },
    { type: 'separator' },
    { label: '開啟 UserData 資料夾', click: () => shell.openPath(USER_DATA_DIR) },
    { label: '開啟下載資料夾', click: () => shell.openPath(store.getDownloadDir()) }
  ];
  popupAt(template, pos);
}

// ==========================================
// 8. 下載攔截與自動浮動回饋
// ==========================================
function getUniqueSavePath(dir, filename) {
  const safeName = (filename || 'download').replace(/[<>:"/\\|?*]/g, '_');
  const parsed = path.parse(safeName);
  let candidate = path.join(dir, safeName);
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${parsed.name} (${counter})${parsed.ext}`);
    counter += 1;
  }
  return candidate;
}

function setupDownloadHandler(ses) {
  ses.on('will-download', (_event, item) => {
    const id = makeId('dl');
    const dir = store.getDownloadDir();
    const savePath = getUniqueSavePath(dir, item.getFilename());
    item.setSavePath(savePath);
    activeDownloads.set(id, item);

    const record = {
      id,
      filename: path.basename(savePath),
      url: item.getURL(),
      savePath,
      totalBytes: item.getTotalBytes(),
      receivedBytes: 0,
      state: 'progressing',
      isPaused: false,
      startTime: Date.now()
    };
    store.upsertDownload(record);
    broadcastInternal({ type: 'downloads' });
    showShellToast(`開始下載：${record.filename}`);
    sendState();

    // 開始下載時若目前未開啟其他彈出層，自動彈出下載進度卡讓使用者一眼掌握進度
    if (!overlayState.mode && mainWindow && !mainWindow.isDestroyed()) {
      openDownloadsPopover(null);
    }

    let lastEmit = 0;
    item.on('updated', (_e, state) => {
      const now = Date.now();
      const updated = {
        id,
        totalBytes: item.getTotalBytes(),
        receivedBytes: item.getReceivedBytes(),
        state: state === 'interrupted' ? 'interrupted' : 'progressing',
        isPaused: item.isPaused()
      };
      if (now - lastEmit > 250 || updated.isPaused) {
        lastEmit = now;
        store.upsertDownload(updated);
        broadcastInternal({ type: 'downloads' });
        sendState();
      }
    });

    item.once('done', (_e, state) => {
      activeDownloads.delete(id);
      store.upsertDownload({
        id,
        totalBytes: item.getTotalBytes() || item.getReceivedBytes(),
        receivedBytes: item.getReceivedBytes(),
        state,
        isPaused: false
      });
      broadcastInternal({ type: 'downloads' });
      if (state === 'completed') {
        showShellToast(`下載完成：${record.filename}（點工具列下載鈕可一鍵開啟）`);
      }
      sendState();
    });
  });
}

// ==========================================
// 9. 建立視窗、浮動 OverlayView 與 IPC 註冊
// ==========================================
function getRestoredWindowBounds() {
  const saved = store.getWindowState();
  if (!saved) return { width: 1320, height: 840, isMaximized: false };

  let x = saved.x;
  let y = saved.y;
  if (typeof x === 'number' && typeof y === 'number') {
    const displays = screen.getAllDisplays();
    const visible = displays.some((d) => {
      const wa = d.workArea;
      return x < wa.x + wa.width - 80 && x + saved.width > wa.x + 80 && y < wa.y + wa.height - 80 && y + saved.height > wa.y + 40;
    });
    if (!visible) {
      x = undefined;
      y = undefined;
    }
  }
  return { x, y, width: saved.width, height: saved.height, isMaximized: saved.isMaximized };
}

function ensureOverlayView() {
  if (overlayView || !mainWindow || mainWindow.isDestroyed()) return;
  overlayView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'overlay-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      transparent: true
    }
  });
  overlayView.setBackgroundColor('#00000000');
  attachShortcuts(overlayView.webContents);
  overlayView.webContents.on('did-finish-load', () => {
    overlayReady = true;
    if (pendingOverlayPayload && overlayState.mode) {
      const { payload, focusOverlay } = pendingOverlayPayload;
      pendingOverlayPayload = null;
      syncContentViews();
      overlayView.webContents.send('overlay:render', payload);
      if (focusOverlay) overlayView.webContents.focus();
    } else {
      syncContentViews();
    }
  });
  overlayView.webContents.loadFile(OVERLAY_HTML_PATH).catch((err) => {
    console.error('載入浮動彈出層失敗:', err.message);
  });
}

function createWindow() {
  const appIcon = fs.existsSync(APP_ICON_PATH)
    ? nativeImage.createFromPath(APP_ICON_PATH)
    : undefined;
  const isMac = process.platform === 'darwin';
  const settings = store.getSettings();
  nativeTheme.themeSource = settings.theme;
  const overlay = getOverlayColors(settings, true);
  const winBounds = getRestoredWindowBounds();

  mainWindow = new BrowserWindow({
    title: 'Portolan',
    width: winBounds.width,
    height: winBounds.height,
    ...(typeof winBounds.x === 'number' && typeof winBounds.y === 'number'
      ? { x: winBounds.x, y: winBounds.y }
      : {}),
    minWidth: 780,
    minHeight: 500,
    icon: appIcon && !appIcon.isEmpty() ? appIcon : undefined,
    autoHideMenuBar: true,
    backgroundColor: overlay.color,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    ...(isMac
      ? { trafficLightPosition: { x: 12, y: 12 } }
      : {
          titleBarOverlay: {
            color: overlay.color,
            symbolColor: overlay.symbolColor,
            height: overlay.height
          }
        }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  if (winBounds.isMaximized) mainWindow.maximize();

  attachShortcuts(mainWindow.webContents);
  // 延遲預熱透明浮動視圖，避免啟動瞬間與主視窗、首個分頁爭搶 CPU / 行程初始化
  mainWindow.webContents.once('did-finish-load', () => {
    setTimeout(() => ensureOverlayView(), 350);
  });

  // Windows 原生滑鼠側鍵與多媒體瀏覽器按鍵支援 (Mouse 4 / Mouse 5 Back & Forward)
  mainWindow.on('app-command', (_e, cmd) => {
    const tab = tabs.get(activeTabId);
    const wc = tab && tab.view && !tab.view.webContents.isDestroyed() ? tab.view.webContents : null;
    if (cmd === 'browser-backward' && wc && wc.navigationHistory.canGoBack()) {
      wc.navigationHistory.goBack();
    } else if (cmd === 'browser-forward' && wc && wc.navigationHistory.canGoForward()) {
      wc.navigationHistory.goForward();
    } else if (cmd === 'browser-refresh') {
      reloadActiveTab(false);
    } else if (cmd === 'browser-stop' && wc) {
      wc.stop();
    } else if (cmd === 'browser-home' && tab) {
      navigateTab(tab, store.getSettings().homeUrl);
    } else if (cmd === 'browser-search') {
      focusOmnibox();
    } else if (cmd === 'browser-favorites') {
      togglePanel('bookmarks');
    }
  });

  mainWindow.webContents.on('context-menu', (_e, params) => {
    if (!params.isEditable) return;
    const clipText = (clipboard.readText() || '').trim();
    const template = [
      { role: 'undo', label: '復原' },
      { role: 'redo', label: '重做' },
      { type: 'separator' },
      { role: 'cut', label: '剪下' },
      { role: 'copy', label: '複製' },
      { role: 'paste', label: '貼上' }
    ];
    if (clipText) {
      const looksUrl = looksLikeDirectUrl(clipText);
      template.push({
        label: looksUrl
          ? `貼上並前往「${clipText.slice(0, 28)}${clipText.length > 28 ? '…' : ''}」`
          : `貼上並搜尋「${clipText.slice(0, 26)}${clipText.length > 26 ? '…' : ''}」`,
        click: () => {
          closeTransientOverlay(false);
          const tab = tabs.get(activeTabId);
          if (tab) navigateTab(tab, clipText);
        }
      });
    }
    template.push({ type: 'separator' }, { role: 'selectAll', label: '全選' });
    Menu.buildFromTemplate(template).popup({ window: mainWindow });
  });

  mainWindow.loadFile('index.html');

  mainWindow.on('resize', () => {
    if (overlayState.mode && overlayState.mode !== 'find' && overlayState.mode !== 'palette') {
      closeTransientOverlay(false);
    }
    closeExtensionPopup(false);
    updateActiveViewBounds();
    scheduleWindowStateSave();
  });
  mainWindow.on('move', () => {
    closeExtensionPopup(false);
    scheduleWindowStateSave();
  });
  mainWindow.on('minimize', () => closeExtensionPopup(false));
  mainWindow.on('maximize', () => {
    updateActiveViewBounds();
    scheduleWindowStateSave();
  });
  mainWindow.on('unmaximize', () => {
    updateActiveViewBounds();
    scheduleWindowStateSave();
  });
  mainWindow.on('enter-full-screen', updateActiveViewBounds);
  mainWindow.on('leave-full-screen', () => {
    isHtmlFullscreen = false;
    updateActiveViewBounds();
  });

  mainWindow.on('focus', () => {
    isWindowFocused = true;
    updateTitleBarOverlay();
    sendState();
  });

  mainWindow.on('blur', () => {
    isWindowFocused = false;
    if (overlayState.mode === 'omnibox') {
      closeTransientOverlay(false);
    }
    updateTitleBarOverlay();
    sendState();
  });

  mainWindow.on('close', () => {
    saveWindowStateNow();
    persistSessionNow();
    store.flushPendingWrites();
  });

  mainWindow.on('closed', () => {
    closeExtensionPopup(false);
    if (overlayView) {
      try {
        if (!overlayView.webContents.isDestroyed()) overlayView.webContents.close();
      } catch {}
      overlayView = null;
      overlayReady = false;
    }
    for (const tab of tabs.values()) {
      if (tab.view) {
        try {
          if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
        } catch {}
      }
    }
    tabs.clear();
    tabGroups.clear();
    splitPair = null;
    activeTabId = null;
    mainWindow = null;
  });
}

function buildCookieUrl(c) {
  const proto = c.secure ? 'https://' : 'http://';
  const host = (c.domain || '').replace(/^\./, '');
  const cookiePath = c.path && c.path.startsWith('/') ? c.path : '/';
  return `${proto}${host}${cookiePath}`;
}

function extractStartupUrlFromArgv(argv) {
  if (!Array.isArray(argv)) return '';
  for (const arg of argv.slice(1)) {
    if (typeof arg === 'string' && /^(https?|file|chrome|portolan):\/\//i.test(arg.trim())) {
      return arg.trim();
    }
  }
  return '';
}

if (gotSingleInstanceLock) {
  app.on('second-instance', (_event, commandLine) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      const urlArg = extractStartupUrlFromArgv(commandLine);
      if (urlArg) createTab(urlArg, true);
    }
  });

  nativeTheme.on('updated', () => {
    const settings = store.getSettings();
    if (settings.theme === 'system') {
      updateTitleBarOverlay();
      broadcastInternal({ type: 'settings', settings });
      sendState();
    }
  });

  app.on('before-quit', () => {
    saveWindowStateNow();
    persistSessionNow();
    store.flushPendingWrites();
  });

  app.whenReady().then(async () => {
    protocol.handle('portolan-asset', (request) => {
      try {
        const url = new URL(request.url);
        if (url.hostname === 'adblock-shim') {
          const shim = adBlocker.getShimResponse(url.pathname);
          const reqOrigin = request.headers.get('origin');
          const headers = {
            'content-type': shim.contentType || 'text/plain; charset=utf-8',
            'access-control-allow-origin': reqOrigin || '*',
            'cache-control': 'no-store'
          };
          if (reqOrigin) {
            headers['access-control-allow-credentials'] = 'true';
          }
          return new Response(shim.body, { status: 200, headers });
        }
        if (url.hostname === 'error') {
          const targetUrl = url.searchParams.get('url') || '';
          const code = url.searchParams.get('code') || '';
          const desc = url.searchParams.get('desc') || '';
          return new Response(buildFriendlyErrorHtml(targetUrl, code, desc), {
            headers: {
              'content-type': 'text/html; charset=utf-8',
              'cache-control': 'no-store'
            }
          });
        }
        if (url.hostname === 'builtin') {
          const fileName = path.basename(decodeURIComponent(url.pathname));
          const filePath = path.join(BUILTIN_WALLPAPERS_DIR, fileName);
          if (fileName && fileName.endsWith('.svg') && fs.existsSync(filePath)) {
            return new Response(fs.readFileSync(filePath), {
              headers: {
                'content-type': 'image/svg+xml; charset=utf-8',
                'cache-control': 'public, max-age=86400'
              }
            });
          }
        }
        if (url.hostname === 'wallpaper') {
          const fileName = path.basename(decodeURIComponent(url.pathname));
          const filePath = path.join(store.wallpapersDir, fileName);
          if (fileName && fs.existsSync(filePath)) {
            const ext = path.extname(fileName).toLowerCase();
            const mimeMap = {
              '.png': 'image/png',
              '.jpg': 'image/jpeg',
              '.jpeg': 'image/jpeg',
              '.webp': 'image/webp',
              '.gif': 'image/gif',
              '.bmp': 'image/bmp',
              '.avif': 'image/avif',
              '.svg': 'image/svg+xml'
            };
            return new Response(fs.readFileSync(filePath), {
              headers: {
                'content-type': mimeMap[ext] || 'application/octet-stream',
                'cache-control': 'no-cache'
              }
            });
          }
        }
      } catch (err) {
        console.error('載入內部資源失敗:', err.message);
      }
      return new Response('Not Found', { status: 404 });
    });

    const defaultSes = session.defaultSession;
    defaultSes.setUserAgent(CLEAN_CHROME_UA);
    attachPrivacyHeaders(defaultSes);
    adBlocker.attach(
      defaultSes,
      (webContentsId) => handleAdBlocked(webContentsId),
      (webContentsId) => getPageInfoForWebContentsId(webContentsId)
    );
    setupDownloadHandler(defaultSes);
    setupPermissionHandler(defaultSes, false);
    cookieManager.attach(defaultSes);
    extManager.attach(defaultSes);
    createWindow();

    // 視窗建立後再非同步載入擴充與背景任務，徹底消除啟動畫面阻塞
    setImmediate(() => {
      extManager.loadAllInstalled()
        .then(() => sendState())
        .catch(() => {});
    });

    setTimeout(() => {
      adBlocker.initEngine(() => {
        broadcastInternal({ type: 'adblock', adblock: adBlocker.getState() });
        sendState();
      });
    }, 2500);
    setTimeout(() => {
      warmBookmarkFolderFavicons().catch(() => {});
    }, 3500);

    updater.onChange((st) => {
      updateActiveViewBounds();
      broadcastInternal({ type: 'updater', state: st });
      sendState();
    });
    setTimeout(() => {
      updater.checkForUpdates(true).catch(() => {});
    }, 6000);

    // 初始化與分頁導覽
    ipcMain.handle('browser:init', () => {
      if (tabs.size === 0) {
        const urlArg = extractStartupUrlFromArgv(process.argv);
        const s = store.getSettings();
        if (urlArg) {
          createTab(urlArg, true, { focusOmnibox: false });
        } else if (s.startupMode === 'restore') {
          const last = store.getLastSession();
          if (last && last.tabs.length > 0) {
            const createdIds = last.tabs.map((t) => createTab(t.url, false, { pinned: t.pinned }));
            switchTab(createdIds[last.activeIndex] || createdIds[0], { focusOmnibox: false });
          } else {
            createTab('chrome://newtab', true, { focusOmnibox: true });
          }
        } else {
          const firstUrl = s.startupMode === 'home' ? s.homeUrl : 'chrome://newtab';
          createTab(firstUrl, true, { focusOmnibox: firstUrl === 'chrome://newtab' });
        }
      } else {
        sendState();
      }
    });

    ipcMain.on('tab:new', (_e, url, opts) => createTab(url || 'chrome://newtab', true, opts || {}));
    ipcMain.on('tab:new-incognito', (_e, url) => createTab(url || 'chrome://newtab', true, { incognito: true, focusOmnibox: !url }));
    ipcMain.on('tab:switch', (_e, id) => switchTab(id));
    ipcMain.on('tab:close', (_e, id) => closeTab(id));
    ipcMain.on('tab:reopen-closed', () => reopenClosedTab());
    ipcMain.on('tab:reorder', (_e, draggedId, targetId, insertAfter) => reorderTabs(draggedId, targetId, Boolean(insertAfter)));
    ipcMain.on('tab:toggle-pin', (_e, id) => togglePinTab(id));
    ipcMain.on('tab:toggle-mute', (_e, id) => toggleMuteTab(id));
    ipcMain.on('tab:toggle-group', (_e, groupId) => toggleGroupCollapsed(groupId));
    ipcMain.on('tab:navigate-id', (_e, tabId, input) => {
      const tab = tabs.get(tabId);
      if (tab) {
        switchTab(tabId);
        navigateTab(tab, input);
      }
    });
    ipcMain.on('page:open-internal', (_e, route, query) => openInternalPage(route, query || ''));

    // 導覽列按鈕（全面支援中鍵／Ctrl+Click 在新分頁開啟）
    ipcMain.on('nav:go', (_e, input, openInNewTab) => {
      closeTransientOverlay(false);
      const tab = tabs.get(activeTabId);
      if (openInNewTab || !tab) {
        createTab(input, true, {
          incognito: tab ? tab.isIncognito : false,
          adjacentToTabId: activeTabId,
          openerTabId: activeTabId
        });
      } else {
        navigateTab(tab, input);
      }
    });
    ipcMain.on('nav:back', (_e, inNewTab) => {
      const tab = tabs.get(activeTabId);
      if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
      const nav = tab.view.webContents.navigationHistory;
      if (!nav.canGoBack()) return;
      if (inNewTab && typeof nav.getAllEntries === 'function') {
        const prev = nav.getAllEntries()[nav.getActiveIndex() - 1];
        if (prev && prev.url) {
          createTab(prev.url, true, { incognito: tab.isIncognito, adjacentToTabId: tab.id, openerTabId: tab.id });
          return;
        }
      }
      nav.goBack();
    });
    ipcMain.on('nav:forward', (_e, inNewTab) => {
      const tab = tabs.get(activeTabId);
      if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
      const nav = tab.view.webContents.navigationHistory;
      if (!nav.canGoForward()) return;
      if (inNewTab && typeof nav.getAllEntries === 'function') {
        const next = nav.getAllEntries()[nav.getActiveIndex() + 1];
        if (next && next.url) {
          createTab(next.url, true, { incognito: tab.isIncognito, adjacentToTabId: tab.id, openerTabId: tab.id });
          return;
        }
      }
      nav.goForward();
    });
    ipcMain.on('nav:reload', (_e, ignoreCache, inNewTab) => {
      const tab = tabs.get(activeTabId);
      if (!tab) return;
      if (inNewTab) {
        createTab(tab.url, true, { incognito: tab.isIncognito, adjacentToTabId: tab.id, openerTabId: tab.id });
        return;
      }
      if (ignoreCache) reloadActiveTab(true);
      else reloadOrStopActiveTab();
    });
    ipcMain.on('nav:home', (_e, inNewTab) => {
      const home = store.getSettings().homeUrl;
      const tab = tabs.get(activeTabId);
      if (inNewTab || !tab) createTab(home, true, { incognito: tab ? tab.isIncognito : false, adjacentToTabId: activeTabId });
      else navigateTab(tab, home);
    });
    ipcMain.on('nav:zoom-reset', () => adjustZoom(0));
    ipcMain.on('nav:zoom-step', (_e, dir) => adjustZoom(dir > 0 ? 0.1 : -0.1));
    ipcMain.on('nav:toggle-dark-web', () => toggleForceDarkActiveTab());
    ipcMain.on('nav:toggle-mobile', () => toggleMobileModeActiveTab());
    ipcMain.on('nav:pip', () => togglePictureInPictureActiveTab());
    ipcMain.on('nav:translate-page', () => translateActiveTab());
    ipcMain.on('nav:screenshot', (_e, mode) => captureActiveTab(mode || 'copy'));
    ipcMain.on('nav:pdf', () => exportActiveTabToPdf());
    ipcMain.on('nav:devtools', toggleDevToolsForActiveTab);

    // 雙分頁並排分割檢視 IPC
    ipcMain.on('split:toolbar-click', (_e, pos) => openSplitControlMenu(pos));
    ipcMain.on('split:set-ratio', (_e, ratio) => {
      if (!splitPair) return;
      const r = Number(ratio);
      if (!Number.isFinite(r)) return;
      splitPair.ratio = Math.min(0.78, Math.max(0.22, r));
      syncContentViews();
      sendState();
    });
    ipcMain.on('split:close', () => closeSplitView());
    ipcMain.on('split:swap', () => swapSplitPanes());

    // Omnibox 與 Overlay 互動 IPC
    ipcMain.on('omnibox:input', (_e, payload) => handleOmniboxInput(payload || {}));
    ipcMain.on('omnibox:move-selection', (_e, delta) => {
      if (overlayState.mode !== 'omnibox' || omniboxSession.items.length === 0) return;
      const len = omniboxSession.items.length;
      omniboxSession.selectedIndex = (omniboxSession.selectedIndex + (delta > 0 ? 1 : -1) + len) % len;
      if (overlayView && !overlayView.webContents.isDestroyed()) {
        overlayView.webContents.send('overlay:omnibox-highlight', omniboxSession.selectedIndex);
      }
      const chosen = omniboxSession.items[omniboxSession.selectedIndex];
      if (chosen && mainWindow && !mainWindow.isDestroyed()) {
        const preview = omniboxSession.selectedIndex === 0 ? omniboxSession.rawQuery : (chosen.value || chosen.url || '');
        mainWindow.webContents.send('ui:omnibox-preview', preview);
      }
    });
    ipcMain.on('omnibox:accept', (_e, { rawText, openInNewTab }) => {
      if (overlayState.mode === 'omnibox' && omniboxSession.items[omniboxSession.selectedIndex]) {
        const item = omniboxSession.items[omniboxSession.selectedIndex];
        if (omniboxSession.selectedIndex > 0 || item.kind === 'calc') {
          executeOmniboxItem(item, Boolean(openInNewTab));
          return;
        }
      }
      closeTransientOverlay(false);
      const val = String(rawText || '').trim();
      if (!val) return;
      const tab = tabs.get(activeTabId);
      if (openInNewTab || !tab) {
        createTab(val, true, { incognito: tab ? tab.isIncognito : false, adjacentToTabId: activeTabId, openerTabId: activeTabId });
      } else {
        navigateTab(tab, val);
      }
    });
    ipcMain.on('omnibox:pick', (_e, { item, openInNewTab }) => {
      executeOmniboxItem(item, Boolean(openInNewTab));
    });
    ipcMain.on('omnibox:delete-history', (_e, historyId) => {
      if (!historyId) return;
      store.deleteHistoryItem(historyId);
      broadcastInternal({ type: 'history' });
      handleOmniboxInput({ text: omniboxSession.rawQuery, rect: omniboxSession.rect, forceOpen: true });
      sendState();
    });
    ipcMain.on('omnibox:close', () => {
      if (overlayState.mode === 'omnibox') closeTransientOverlay(false);
    });

    ipcMain.on('overlay:close', () => closeTransientOverlay(true));
    ipcMain.on('overlay:dismiss-transient', () => closeTransientOverlay(false));
    ipcMain.on('overlay:resize-height', (_e, h) => {
      if (!overlayState.mode || typeof h !== 'number' || h < 40) return;
      if (Math.abs((overlayState.height || 0) - h) > 2) {
        overlayState.height = h;
        syncContentViews();
      }
    });
    ipcMain.on('overlay:open-palette', (_e, subMode) => {
      if (overlayState.mode === 'palette') closeTransientOverlay(true);
      else openCommandPalette(subMode || '');
    });
    ipcMain.on('overlay:open-downloads', (_e, pos) => openDownloadsPopover(pos));
    ipcMain.on('overlay:open-zoom', (_e, pos) => {
      if (overlayState.mode === 'zoom') closeTransientOverlay(true);
      else openZoomPopover(pos);
    });
    ipcMain.on('overlay:open-tab-group-edit', (_e, groupId, pos) => openTabGroupEditorPopover(groupId, pos));
    ipcMain.on('overlay:open-downloads-folder', () => shell.openPath(store.getDownloadDir()));

    ipcMain.on('palette:execute', (_e, { action, openInNewTab }) => {
      closeTransientOverlay(false);
      if (!action) return;
      if (action.type === 'switch-tab' && action.tabId) {
        switchTab(action.tabId);
      } else if (action.type === 'split-with-tab' && action.tabId) {
        enterSplitViewWithTab(action.tabId);
      } else if (action.type === 'split-open-url' && action.query) {
        openUrlInRightSplit(action.query);
      } else if (action.type === 'restore-closed') {
        reopenClosedTab(action.closedIndex);
      } else if (action.type === 'command' && action.commandId) {
        executeBrowserCommand(action.commandId);
      } else if (action.type === 'open-url' && action.url) {
        const tab = tabs.get(activeTabId);
        if (openInNewTab || !tab) createTab(action.url, true, { adjacentToTabId: activeTabId, openerTabId: activeTabId });
        else navigateTab(tab, action.url);
      }
    });
    ipcMain.on('palette:tab-action', (_e, { tabId, subAction }) => {
      if (subAction === 'mute') toggleMuteTab(tabId);
      else if (subAction === 'close') closeTab(tabId);
    });

    ipcMain.handle('overlay:bookmark-save', (_e, payload) => {
      try {
        if (!payload) return { ok: false };
        if (payload.itemType === 'folder') {
          if (!payload.title) return { ok: false, message: '請輸入資料夾名稱' };
          if (payload.id) store.updateBookmark(payload.id, { title: payload.title, parentId: payload.parentId || '' });
          else store.addFolder({ title: payload.title, parentId: payload.parentId || '' });
        } else if (payload.id) {
          store.updateBookmark(payload.id, {
            title: payload.title,
            url: payload.url,
            parentId: payload.parentId || ''
          });
        } else {
          store.addBookmark({
            title: payload.title,
            url: payload.url,
            favicon: payload.favicon || '',
            parentId: payload.parentId || ''
          });
        }
        broadcastInternal({ type: 'bookmarks' });
        showShellToast('已儲存書籤變更');
        sendState();
        return { ok: true };
      } catch (err) {
        showShellToast(err.message, true);
        return { ok: false, message: err.message };
      }
    });
    ipcMain.handle('overlay:bookmark-delete', (_e, id) => {
      if (id) {
        store.deleteBookmark(id);
        broadcastInternal({ type: 'bookmarks' });
        showShellToast('已移除書籤');
        sendState();
      }
      return { ok: true };
    });
    ipcMain.on('overlay:tab-group-save', (_e, { groupId, title, color }) => {
      const grp = tabGroups.get(groupId);
      if (!grp) return;
      const meta = GROUP_COLORS[color] || GROUP_COLORS[grp.color] || GROUP_COLORS.blue;
      grp.color = color in GROUP_COLORS ? color : grp.color;
      grp.hex = meta.hex;
      grp.title = (title || '').trim() || meta.label;
      sendState();
    });
    ipcMain.on('overlay:tab-group-action', (_e, { groupId, action }) => {
      if (action === 'ungroup') ungroupAll(groupId);
      else if (action === 'close-all') closeGroupTabs(groupId);
    });

    // 書籤快捷與面板寬度調整
    ipcMain.on('bookmarks:star-click', (_e, pos) => handleStarBookmarkAction(pos));
    ipcMain.on('bookmarks:toggle', () => handleStarBookmarkAction(null));
    ipcMain.on('bookmarks:toggle-bar', toggleBookmarksBar);
    ipcMain.on('bookmarks:add-quick', (_e, data) => {
      try {
        if (!data || !data.url) return;
        store.addBookmark({ title: data.title || data.url, url: data.url, parentId: data.parentId || '' });
        broadcastInternal({ type: 'bookmarks' });
        showShellToast(data.parentId ? '已將連結加入此書籤群組' : '已將拖曳的連結加入書籤列');
        sendState();
      } catch {}
    });
    ipcMain.on('bookmarks:open-folder-all', (_e, folderId, incognito) => {
      openAllBookmarksInFolder(folderId, Boolean(incognito));
    });
    ipcMain.on('panel:toggle', (_e, panelName) => togglePanel(panelName));
    ipcMain.on('panel:set-width', (_e, width, persist) => {
      const clamped = Math.min(640, Math.max(280, Math.round(Number(width) || 360)));
      if (persist) {
        store.updateSettings({ sidePanelWidth: clamped });
      } else {
        store.settings.sidePanelWidth = clamped;
      }
      syncContentViews();
      if (persist) sendState();
    });

    // 瀏覽器內建權限提示條回應
    ipcMain.on('permission:respond', (_e, decision, remember) => {
      resolveActivePermission(decision, remember !== false);
    });

    // 頁面內搜尋
    ipcMain.on('find:open', openFindBar);
    ipcMain.on('find:query', (_e, q, matchCase) => runFindInPage(q, true, false, matchCase));
    ipcMain.on('find:next', (_e, forward) => {
      if (findState.query) runFindInPage(findState.query, forward !== false, true, findState.matchCase);
    });
    ipcMain.on('find:close', closeFindBar);

    // 原生選單
    ipcMain.on('menu:nav-history', (_e, pos) => openNavHistoryMenu(pos));
    ipcMain.on('menu:toolbar-context', (_e, pos) => openToolbarContextMenu(pos));
    ipcMain.on('menu:tab-search', () => openTabSearchMenu());
    ipcMain.on('menu:site-info', (_e, pos) => openSiteInfoMenu(pos));
    ipcMain.on('menu:tab-context', (_e, tabId, pos) => openTabContextMenu(tabId, pos));
    ipcMain.on('menu:tab-group', (_e, groupId, pos) => openTabGroupMenu(groupId, pos));
    ipcMain.on('menu:bookmark-context', (_e, bmId, pos) => openBookmarkContextMenu(bmId, pos));
    ipcMain.on('menu:bookmark-folder', (_e, folderId, pos) => openBookmarkFolderMenu(folderId, pos));
    ipcMain.on('menu:bookmark-overflow', (_e, overflowIds, pos) => openBookmarkOverflowMenu(overflowIds, pos));
    ipcMain.on('menu:bookmarks-bar-empty', (_e, pos) => openBookmarksBarEmptyMenu(pos));
    ipcMain.on('menu:screenshot', (_e, pos) => openScreenshotMenu(pos));
    ipcMain.on('menu:ext-context', (_e, idOrKey, pos) => openExtensionContextMenu(idOrKey, pos));
    ipcMain.on('menu:main', (_e, pos) => openMainMenu(pos));
    ipcMain.on('menu:profile', (_e, pos) => openProfileMenu(pos));
    ipcMain.on('internal:bookmark-context', (_e, bmId) => openBookmarkContextMenu(bmId, null));
    ipcMain.on('internal:bookmarks-page-context', () => openBookmarksPageEmptyMenu());
    ipcMain.on('internal:newtab-context', () => openNewTabContextMenu());

    // 閱讀清單與筆記 IPC
    ipcMain.on('reading:add-current', addActiveTabToReadingList);
    ipcMain.on('reading:toggle', (_e, id) => {
      store.toggleReadingItemRead(id);
      sendState();
    });
    ipcMain.on('reading:delete', (_e, id) => {
      store.deleteReadingItem(id);
      sendState();
    });
    ipcMain.on('notes:save', (_e, content) => {
      store.saveNotes(content);
    });

    // 內部系統頁導覽、新分頁建議與系統資訊
    ipcMain.on('internal:navigate', (event, url) => {
      const tab = findTabByWebContents(event.sender);
      if (tab) navigateTab(tab, url);
    });
    ipcMain.on('internal:open-new-tab', (event, url, background) => {
      const senderTab = findTabByWebContents(event.sender);
      createTab(url, !background, {
        adjacentToTabId: senderTab ? senderTab.id : activeTabId,
        openerTabId: senderTab ? senderTab.id : activeTabId
      });
    });
    ipcMain.handle('internal:ntp-suggest', async (event, rawQuery) => {
      const q = String(rawQuery || '').trim();
      if (!q) return [];
      const senderTab = findTabByWebContents(event.sender);
      const isIncog = Boolean(senderTab && senderTab.isIncognito);
      const settings = store.getSettings();
      let livePhrases = [];
      if (!isIncog && settings.searchSuggestions !== false && !/^[a-z]+:\/\//i.test(q)) {
        livePhrases = await new Promise((resolve) => {
          fetchSearchAutocomplete(q, settings.searchEngine, (res) => resolve(res || []));
        });
      }
      return buildLocalOmniboxSuggestions(q, livePhrases).items.slice(0, 7);
    });

    ipcMain.handle('system:info', () => ({
      appVersion: app.getVersion(),
      electron: process.versions.electron,
      chromium: process.versions.chrome,
      node: process.versions.node,
      platform: process.platform,
      userDataDir: USER_DATA_DIR
    }));

    // 網站權限管理 IPC
    ipcMain.handle('permissions:list', () => ({
      items: store.getAllPermissions(),
      labels: PERMISSION_LABELS
    }));
    ipcMain.handle('permissions:remove', (_e, origin, permission) => {
      store.removeSitePermission(origin, permission);
      broadcastInternal({ type: 'permissions' });
      return { ok: true };
    });
    ipcMain.handle('permissions:clear-all', () => {
      store.clearAllPermissions();
      broadcastInternal({ type: 'permissions' });
      return { ok: true };
    });

    // 設定、主題與自訂桌布 IPC
    ipcMain.handle('settings:get', () => store.getSettings());
    ipcMain.handle('settings:update', (_e, patch) => {
      const updated = store.updateSettings(patch);
      applyNativeTheme();
      updateActiveViewBounds();
      sendState();
      return updated;
    });
    ipcMain.handle('theme:pick-wallpaper', async () => {
      const res = await dialog.showOpenDialog(mainWindow, {
        title: '選擇新分頁背景圖片',
        properties: ['openFile'],
        filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif'] }]
      });
      if (res.canceled || !res.filePaths[0]) return { canceled: true };
      try {
        const settings = store.saveWallpaper(res.filePaths[0]);
        applyNativeTheme();
        sendState();
        return {
          ok: true,
          canceled: false,
          filename: settings.ntpBgValue,
          url: settings.ntpBgImageUrl,
          settings
        };
      } catch (err) {
        return { ok: false, canceled: false, message: err.message };
      }
    });
    ipcMain.handle('theme:clear-wallpaper', () => {
      const settings = store.clearWallpaper();
      applyNativeTheme();
      sendState();
      return { ok: true, settings };
    });

    ipcMain.handle('settings:pick-download-dir', async () => {
      const res = await dialog.showOpenDialog(mainWindow, {
        title: '選擇預設下載資料夾',
        properties: ['openDirectory']
      });
      if (res.canceled || !res.filePaths[0]) return { canceled: true };
      store.updateSettings({ downloadDir: res.filePaths[0] });
      return { canceled: false, dir: res.filePaths[0] };
    });
    ipcMain.handle('settings:reset-download-dir', () => store.updateSettings({ downloadDir: '' }));
    ipcMain.handle('system:open-path', (_e, target) => shell.openPath(target));

    ipcMain.handle('privacy:clear-data', async (_e, opts = {}) => {
      if (opts.history) {
        store.clearHistory();
        broadcastInternal({ type: 'history' });
      }
      if (opts.cookies) {
        await defaultSes.clearStorageData({
          storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage']
        });
        broadcastInternal({ type: 'cookies' });
      }
      if (opts.cache) await defaultSes.clearCache();
      sendState();
      return { ok: true };
    });

    // Cookie 完整管理與 EditThisCookie 編輯 IPC
    ipcMain.handle('cookies:get-all', () => cookieManager.getAllCookies(defaultSes));
    ipcMain.handle('cookies:get-for-active', async () => {
      const tab = activeTabId ? tabs.get(activeTabId) : null;
      const activeSes = getActiveTabSession();
      const targetUrl = tab ? tab.url || '' : '';
      const cookies = await cookieManager.getCookiesForUrl(activeSes, targetUrl);
      return {
        url: targetUrl,
        host: getHostname(targetUrl),
        isIncognito: Boolean(tab && tab.isIncognito),
        cookies,
        rules: cookieManager.getRules()
      };
    });
    ipcMain.handle('cookies:set', async (_e, { cookie, originalCookie = null, useActiveSession = false }) => {
      try {
        const ses = useActiveSession ? getActiveTabSession() : defaultSes;
        const tab = activeTabId ? tabs.get(activeTabId) : null;
        const fallbackUrl = useActiveSession && tab ? tab.url || '' : '';
        await cookieManager.saveCookie(ses, cookie, originalCookie, fallbackUrl);
        broadcastInternal({ type: 'cookies' });
        showShellToast(`已儲存 Cookie：${cookie.name}`);
        return { ok: true };
      } catch (err) {
        return { ok: false, message: `儲存失敗：${err.message}` };
      }
    });
    ipcMain.handle('cookies:delete-one', async (_e, cookie, opts = {}) => {
      try {
        const ses = opts && opts.useActiveSession ? getActiveTabSession() : defaultSes;
        const res = await cookieManager.deleteCookie(ses, cookie, Boolean(opts && opts.force));
        if (res.ok) broadcastInternal({ type: 'cookies' });
        return res;
      } catch (err) {
        return { ok: false, message: err.message };
      }
    });
    ipcMain.handle('cookies:delete-active-all', async () => {
      const tab = activeTabId ? tabs.get(activeTabId) : null;
      if (!tab || !tab.url) return { ok: false, message: '無有效網址' };
      const res = await cookieManager.deleteAllForUrl(getActiveTabSession(), tab.url);
      broadcastInternal({ type: 'cookies' });
      const msg = res.skippedProtected > 0
        ? `已刪除 ${res.deleted} 個 Cookie（保留 ${res.skippedProtected} 個受保護 Cookie）`
        : `已刪除目前網站的 ${res.deleted} 個 Cookie`;
      showShellToast(msg);
      return { ...res, message: msg };
    });
    ipcMain.handle('cookies:toggle-protect', (_e, cookie) => {
      try {
        const res = cookieManager.toggleProtect(cookie);
        broadcastInternal({ type: 'cookies' });
        showShellToast(res.protected ? `已鎖定保護 Cookie「${cookie.name}」（唯讀防改寫）` : `已解除 Cookie「${cookie.name}」的鎖定保護`);
        return res;
      } catch (err) {
        return { ok: false, message: err.message };
      }
    });
    ipcMain.handle('cookies:unprotect-key', (_e, key) => {
      const ok = cookieManager.removeProtectedByKey(key);
      broadcastInternal({ type: 'cookies' });
      return { ok };
    });
    ipcMain.handle('cookies:block-add', async (_e, rule, useActiveSession = false) => {
      try {
        const ses = useActiveSession ? getActiveTabSession() : defaultSes;
        const res = await cookieManager.addBlockedRule(ses, rule || {});
        broadcastInternal({ type: 'cookies' });
        showShellToast(`已封鎖 Cookie 規則（同步清除 ${res.removedCount} 筆）`);
        return res;
      } catch (err) {
        return { ok: false, message: err.message };
      }
    });
    ipcMain.handle('cookies:block-remove', (_e, id) => {
      cookieManager.removeBlockedRule(id);
      broadcastInternal({ type: 'cookies' });
      return { ok: true };
    });
    ipcMain.handle('cookies:get-rules', () => cookieManager.getRules());
    ipcMain.handle('cookies:export-active-json', async () => {
      const tab = activeTabId ? tabs.get(activeTabId) : null;
      const list = tab && tab.url ? await cookieManager.getCookiesForUrl(getActiveTabSession(), tab.url) : [];
      const json = cookieManager.exportToJson(list);
      clipboard.writeText(json);
      showShellToast(`已複製 ${list.length} 個 Cookie (EditThisCookie JSON) 到剪貼簿`);
      return { ok: true, count: list.length, json };
    });
    ipcMain.handle('cookies:export-file-json', async (_e, { scope = 'active', domain = '' } = {}) => {
      let list = [];
      let defaultName = `cookies_${new Date().toISOString().slice(0, 10)}.json`;
      if (scope === 'active') {
        const tab = activeTabId ? tabs.get(activeTabId) : null;
        list = tab && tab.url ? await cookieManager.getCookiesForUrl(getActiveTabSession(), tab.url) : [];
        const h = tab ? getHostname(tab.url) : '';
        if (h) defaultName = `cookies_${h}_${new Date().toISOString().slice(0, 10)}.json`;
      } else {
        const all = await cookieManager.getAllCookies(defaultSes);
        if (domain) {
          const clean = domain.replace(/^\./, '').toLowerCase();
          list = all.filter((c) => {
            const h = (c.domain || '').replace(/^\./, '').toLowerCase();
            return h === clean || h.endsWith('.' + clean);
          });
          defaultName = `cookies_${clean}_${new Date().toISOString().slice(0, 10)}.json`;
        } else {
          list = all;
        }
      }
      const res = await dialog.showSaveDialog(mainWindow, {
        title: '匯出 EditThisCookie 相容 JSON 檔',
        defaultPath: defaultName,
        filters: [{ name: 'JSON', extensions: ['json'] }]
      });
      if (res.canceled || !res.filePath) return { canceled: true };
      try {
        fs.writeFileSync(res.filePath, cookieManager.exportToJson(list), 'utf-8');
        showShellToast(`已匯出 ${list.length} 個 Cookie 至 ${path.basename(res.filePath)}`);
        return { ok: true, count: list.length, message: `已匯出 ${list.length} 個 Cookie 至 ${path.basename(res.filePath)}` };
      } catch (err) {
        return { ok: false, message: `匯出失敗：${err.message}` };
      }
    });
    ipcMain.handle('cookies:import-json', async (_e, { jsonText, useActiveSession = true }) => {
      try {
        const ses = useActiveSession ? getActiveTabSession() : defaultSes;
        const tab = activeTabId ? tabs.get(activeTabId) : null;
        const fallbackUrl = useActiveSession && tab ? tab.url || '' : '';
        const res = await cookieManager.importFromJson(ses, jsonText, fallbackUrl);
        broadcastInternal({ type: 'cookies' });
        const msg = res.failed > 0
          ? `已匯入 ${res.imported} 個 Cookie（${res.failed} 個略過：${res.errors[0] || ''}）`
          : `成功匯入 ${res.imported} 個 Cookie（重新整理網頁生效）`;
        showShellToast(msg, !res.ok);
        return { ...res, message: msg };
      } catch (err) {
        return { ok: false, message: err.message };
      }
    });
    ipcMain.handle('cookies:import-file-json', async (_e, { useActiveSession = false } = {}) => {
      const pick = await dialog.showOpenDialog(mainWindow, {
        title: '選擇 EditThisCookie / JSON Cookie 檔',
        properties: ['openFile'],
        filters: [{ name: 'JSON', extensions: ['json'] }]
      });
      if (pick.canceled || !pick.filePaths[0]) return { canceled: true };
      try {
        const text = fs.readFileSync(pick.filePaths[0], 'utf-8');
        const ses = useActiveSession ? getActiveTabSession() : defaultSes;
        const tab = activeTabId ? tabs.get(activeTabId) : null;
        const fallbackUrl = useActiveSession && tab ? tab.url || '' : '';
        const res = await cookieManager.importFromJson(ses, text, fallbackUrl);
        broadcastInternal({ type: 'cookies' });
        const msg = res.failed > 0
          ? `已匯入 ${res.imported} 個 Cookie（${res.failed} 個失敗）`
          : `成功從檔案匯入 ${res.imported} 個 Cookie`;
        showShellToast(msg, !res.ok);
        return { ...res, message: msg };
      } catch (err) {
        return { ok: false, message: `匯入失敗：${err.message}` };
      }
    });
    ipcMain.handle('cookies:delete-domain', async (_e, domain) => {
      const all = await defaultSes.cookies.get({});
      const cleanTarget = domain.replace(/^\./, '').toLowerCase();
      let skipped = 0;
      for (const c of all) {
        const host = (c.domain || '').replace(/^\./, '').toLowerCase();
        if (host === cleanTarget || host.endsWith('.' + cleanTarget)) {
          if (cookieManager.isProtected(c)) {
            skipped += 1;
            continue;
          }
          await cookieManager.deleteCookie(defaultSes, c, false);
        }
      }
      return { ok: true, skippedProtected: skipped };
    });
    ipcMain.handle('cookies:clear-all', async () => {
      await defaultSes.clearStorageData({ storages: ['cookies'] });
      return { ok: true };
    });

    // 書籤與書籤群組（資料夾）管理 IPC
    ipcMain.handle('bookmarks:list', () => store.getBookmarks());
    ipcMain.handle('bookmarks:add', (_e, data) => {
      try {
        const item = store.addBookmark(data);
        broadcastInternal({ type: 'bookmarks' });
        sendState();
        return { ok: true, item };
      } catch (err) {
        return { ok: false, message: err.message };
      }
    });
    ipcMain.handle('bookmarks:add-folder', (_e, data) => {
      try {
        const folder = store.addFolder(data);
        broadcastInternal({ type: 'bookmarks' });
        sendState();
        return { ok: true, item: folder };
      } catch (err) {
        return { ok: false, message: err.message };
      }
    });
    ipcMain.handle('bookmarks:reorder', (_e, draggedId, targetId, insertAfter) => {
      const ok = store.reorderBookmark(draggedId, targetId || null, Boolean(insertAfter));
      if (ok) {
        broadcastInternal({ type: 'bookmarks' });
        sendState();
      }
      return { ok };
    });
    ipcMain.handle('bookmarks:move-to-folder', (_e, id, targetFolderId) => {
      try {
        const item = store.moveBookmarkToFolder(id, targetFolderId || '');
        broadcastInternal({ type: 'bookmarks' });
        sendState();
        return { ok: true, item };
      } catch (err) {
        return { ok: false, message: err.message };
      }
    });
    ipcMain.handle('bookmarks:group-into-folder', (_e, draggedId, targetId) => {
      try {
        const res = store.groupBookmarksIntoNewFolder(draggedId, targetId);
        broadcastInternal({ type: 'bookmarks' });
        sendState();
        if (res.created) {
          showShellToast(`已合併至新資料夾「${res.folder.title}」`);
          setTimeout(() => {
            openBookmarkEditorPopover({
              id: res.folder.id,
              itemType: 'folder',
              title: res.folder.title,
              parentId: res.folder.parentId || '',
              isNew: false
            });
          }, 40);
        } else {
          showShellToast(`已移入資料夾「${res.folder.title}」`);
        }
        return { ok: true, ...res };
      } catch (err) {
        showShellToast(err.message, true);
        return { ok: false, message: err.message };
      }
    });
    ipcMain.handle('bookmarks:update', (_e, id, data) => {
      try {
        const item = store.updateBookmark(id, data);
        broadcastInternal({ type: 'bookmarks' });
        sendState();
        return { ok: true, item };
      } catch (err) {
        return { ok: false, message: err.message };
      }
    });
    ipcMain.handle('bookmarks:move', (_e, id, dir) => {
      const ok = store.moveBookmark(id, dir);
      if (ok) {
        broadcastInternal({ type: 'bookmarks' });
        sendState();
      }
      return { ok };
    });
    ipcMain.handle('bookmarks:delete', (_e, id) => {
      const ok = store.deleteBookmark(id);
      if (ok) {
        broadcastInternal({ type: 'bookmarks' });
        sendState();
      }
      return { ok };
    });
    ipcMain.handle('bookmarks:import-html', async () => {
      const res = await dialog.showOpenDialog(mainWindow, {
        title: '匯入 Chrome / 瀏覽器 HTML 書籤檔',
        properties: ['openFile'],
        filters: [{ name: 'HTML Bookmarks', extensions: ['html', 'htm'] }]
      });
      if (res.canceled || !res.filePaths[0]) return { canceled: true };
      try {
        const html = fs.readFileSync(res.filePaths[0], 'utf-8');
        const { imported, foldersImported, skipped } = store.importBookmarksFromHtml(html);
        broadcastInternal({ type: 'bookmarks' });
        sendState();
        return {
          ok: true,
          message: `成功匯入 ${imported} 個書籤、${foldersImported || 0} 個群組（略過重複 ${skipped} 個）`
        };
      } catch (err) {
        return { ok: false, message: `匯入失敗：${err.message}` };
      }
    });
    ipcMain.handle('bookmarks:export-html', async () => {
      const res = await dialog.showSaveDialog(mainWindow, {
        title: '匯出 Chrome 相容 HTML 書籤檔',
        defaultPath: `bookmarks_${new Date().toISOString().slice(0, 10)}.html`,
        filters: [{ name: 'HTML Bookmarks', extensions: ['html'] }]
      });
      if (res.canceled || !res.filePath) return { canceled: true };
      try {
        fs.writeFileSync(res.filePath, store.exportBookmarksToHtml(), 'utf-8');
        return { ok: true, message: `已匯出書籤至 ${path.basename(res.filePath)}` };
      } catch (err) {
        return { ok: false, message: `匯出失敗：${err.message}` };
      }
    });
    ipcMain.handle('bookmarks:import-json', async () => {
      const res = await dialog.showOpenDialog(mainWindow, {
        title: '匯入 JSON 書籤檔',
        properties: ['openFile'],
        filters: [{ name: 'JSON', extensions: ['json'] }]
      });
      if (res.canceled || !res.filePaths[0]) return { canceled: true };
      try {
        const text = fs.readFileSync(res.filePaths[0], 'utf-8');
        const { imported, skipped } = store.importBookmarksFromJson(text);
        broadcastInternal({ type: 'bookmarks' });
        sendState();
        return { ok: true, message: `成功匯入 ${imported} 個書籤（略過重複 ${skipped} 個）` };
      } catch (err) {
        return { ok: false, message: `匯入失敗：${err.message}` };
      }
    });
    ipcMain.handle('bookmarks:export-json', async () => {
      const res = await dialog.showSaveDialog(mainWindow, {
        title: '匯出 JSON 書籤備份',
        defaultPath: `bookmarks_${new Date().toISOString().slice(0, 10)}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }]
      });
      if (res.canceled || !res.filePath) return { canceled: true };
      try {
        fs.writeFileSync(res.filePath, JSON.stringify(store.getBookmarks(), null, 2), 'utf-8');
        return { ok: true, message: `已匯出 JSON 至 ${path.basename(res.filePath)}` };
      } catch (err) {
        return { ok: false, message: `匯出失敗：${err.message}` };
      }
    });

    // 瀏覽紀錄 IPC
    ipcMain.handle('history:list', (_e, query) => store.getHistory(query));
    ipcMain.handle('history:delete', (_e, id) => {
      store.deleteHistoryItem(id);
      sendState();
      return { ok: true };
    });
    ipcMain.handle('history:clear', () => {
      store.clearHistory();
      sendState();
      return { ok: true };
    });

    // 下載項目 IPC
    ipcMain.handle('downloads:list', () => store.getDownloads());
    ipcMain.handle('downloads:clear', () => {
      store.clearFinishedDownloads();
      sendState();
      return { ok: true };
    });
    ipcMain.handle('downloads:action', async (_e, id, action) => {
      const live = activeDownloads.get(id);
      const rec = store.getDownloads().find((d) => d.id === id);

      if (action === 'pause' && live && !live.isPaused()) live.pause();
      if (action === 'resume' && live && live.canResume()) live.resume();
      if (action === 'cancel') {
        if (live) live.cancel();
        else if (rec && rec.state === 'progressing') {
          store.upsertDownload({ id, state: 'cancelled', isPaused: false });
        }
      }
      if (action === 'open') {
        if (!rec || !rec.savePath || !fs.existsSync(rec.savePath)) {
          return { ok: false, message: '檔案已不存在或已被移動' };
        }
        const err = await shell.openPath(rec.savePath);
        if (err) return { ok: false, message: `開啟檔案失敗：${err}` };
      }
      if (action === 'show') {
        if (!rec || !rec.savePath || !fs.existsSync(rec.savePath)) {
          return { ok: false, message: '檔案已不存在或已被移動' };
        }
        shell.showItemInFolder(rec.savePath);
      }
      if (action === 'remove') store.removeDownloadRecord(id);

      broadcastInternal({ type: 'downloads' });
      sendState();
      return { ok: true };
    });

    // 擴充功能 IPC
    ipcMain.handle('ext:import-crx', async () => {
      const res = await dialog.showOpenDialog(mainWindow, {
        title: '選擇 Chrome 擴充功能 (.crx / .zip)',
        properties: ['openFile'],
        filters: [{ name: 'Chrome Extension', extensions: ['crx', 'zip'] }]
      });
      if (res.canceled || !res.filePaths[0]) return { ok: false, canceled: true };
      try {
        const ext = await extManager.installFromCrx(res.filePaths[0]);
        sendState();
        return { ok: true, message: `已載入：${ext.name} (v${ext.version})` };
      } catch (err) {
        return { ok: false, message: `載入失敗：${err.message}` };
      }
    });

    ipcMain.handle('ext:import-folder', async () => {
      const res = await dialog.showOpenDialog(mainWindow, {
        title: '選擇已解壓的 Chrome 擴充功能資料夾（含 manifest.json）',
        properties: ['openDirectory']
      });
      if (res.canceled || !res.filePaths[0]) return { ok: false, canceled: true };
      try {
        const ext = await extManager.installFromFolder(res.filePaths[0]);
        sendState();
        return { ok: true, message: `已載入：${ext.name} (v${ext.version})` };
      } catch (err) {
        return { ok: false, message: `載入失敗：${err.message}` };
      }
    });

    ipcMain.handle('ext:install-cws', async (_e, inputOrId) => {
      try {
        const ext = await extManager.installFromChromeWebStore(inputOrId, process.versions.chrome);
        updateActiveViewBounds();
        sendState();
        showShellToast(`已從 Chrome 商店安裝：${ext.name} (v${ext.version})`);
        return { ok: true, message: `已安裝：${ext.name} (v${ext.version})`, ext };
      } catch (err) {
        showShellToast(`安裝失敗：${err.message}`, true);
        return { ok: false, message: `安裝失敗：${err.message}` };
      }
    });

    ipcMain.on('ext:dismiss-cws', (_e, extId) => {
      if (extId) dismissedCwsIds.add(extId);
      updateActiveViewBounds();
      sendState();
    });

    ipcMain.on('ext:open-store', () => createTab(CWS_HOME_URL, true));
    ipcMain.on('ext:open-popup', (_e, idOrKey, pos) => openExtensionPopup(idOrKey, pos));

    ipcMain.on('ext-popup:get-context', (event) => {
      const toTabSnap = (t, idx) => {
        const wcId = t.view && !t.view.webContents.isDestroyed() ? t.view.webContents.id : t.id;
        return {
          id: wcId,
          index: idx,
          windowId: 1,
          active: t.id === activeTabId,
          highlighted: t.id === activeTabId,
          selected: t.id === activeTabId,
          currentWindow: true,
          pinned: Boolean(t.pinned),
          audible: Boolean(t.isAudible),
          discarded: Boolean(t.isSleeping),
          autoDiscardable: true,
          mutedInfo: { muted: Boolean(t.isMuted), reason: 'user' },
          incognito: Boolean(t.isIncognito),
          status: t.isLoading ? 'loading' : 'complete',
          title: t.title || '',
          url: t.url || '',
          favIconUrl: t.favicon || ''
        };
      };
      const list = Array.from(tabs.values());
      const allTabs = list.map((t, idx) => toTabSnap(t, idx));
      const activeIdx = list.findIndex((t) => t.id === activeTabId);
      const activeSnap = activeIdx >= 0 ? allTabs[activeIdx] : null;
      event.returnValue = { activeTab: activeSnap, allTabs };
    });

    ipcMain.on('ext-popup:resize', (event, size) => {
      if (!extPopupWin || extPopupWin.isDestroyed() || event.sender !== extPopupWin.webContents) return;
      if (!size || typeof size.width !== 'number' || typeof size.height !== 'number') return;
      const cur = extPopupWin.getBounds();
      if (Math.abs(cur.width - size.width) < 3 && Math.abs(cur.height - size.height) < 3) return;
      const next = computeExtPopupBounds(extPopupAnchor, size.width, size.height);
      extPopupWin.setBounds(next);
    });

    ipcMain.handle('ext-popup:tabs-create', (_e, props = {}) => {
      const url = typeof props.url === 'string' && props.url.trim() ? props.url.trim() : 'chrome://newtab';
      const switchTo = props.active !== false;
      if (switchTo) closeExtensionPopup(true);
      const newId = createTab(url, switchTo, { adjacentToTabId: activeTabId, openerTabId: activeTabId });
      const created = tabs.get(newId);
      const wcId = created && created.view && !created.view.webContents.isDestroyed() ? created.view.webContents.id : newId;
      return { id: wcId, url: created ? created.url : url, active: switchTo, windowId: 1 };
    });

    ipcMain.handle('ext-popup:tabs-update', (_e, targetWcId, props = {}) => {
      let targetTab = null;
      for (const t of tabs.values()) {
        const wcId = t.view && !t.view.webContents.isDestroyed() ? t.view.webContents.id : t.id;
        if (wcId === targetWcId || t.id === targetWcId) { targetTab = t; break; }
      }
      if (!targetTab && activeTabId) targetTab = tabs.get(activeTabId);
      if (!targetTab) return null;
      if (typeof props.muted === 'boolean' && targetTab.isMuted !== props.muted) {
        toggleMuteTab(targetTab.id);
      }
      if (typeof props.pinned === 'boolean' && Boolean(targetTab.pinned) !== props.pinned) {
        togglePinTab(targetTab.id);
      }
      if (typeof props.url === 'string' && props.url.trim()) {
        navigateTab(targetTab, props.url.trim());
      }
      if (props.active === true && targetTab.id !== activeTabId) {
        switchTab(targetTab.id);
      }
      const wcId = targetTab.view && !targetTab.view.webContents.isDestroyed() ? targetTab.view.webContents.id : targetTab.id;
      return { id: wcId, url: targetTab.url, title: targetTab.title, active: targetTab.id === activeTabId, windowId: 1 };
    });

    ipcMain.handle('ext-popup:tabs-reload', (_e, targetWcId, props = {}) => {
      let targetTab = null;
      for (const t of tabs.values()) {
        const wcId = t.view && !t.view.webContents.isDestroyed() ? t.view.webContents.id : t.id;
        if (wcId === targetWcId || t.id === targetWcId) { targetTab = t; break; }
      }
      if (!targetTab && activeTabId) targetTab = tabs.get(activeTabId);
      if (targetTab) reloadTab(targetTab, Boolean(props && props.bypassCache));
      return true;
    });

    ipcMain.handle('ext:set-pinned', (_e, idOrKey, pinned) => {
      try {
        const info = extManager.setPinned(idOrKey, Boolean(pinned));
        sendState();
        return { ok: true, ext: info };
      } catch (err) {
        return { ok: false, message: err.message };
      }
    });

    ipcMain.handle('ext:remove', (_e, id) => {
      closeExtensionPopup(false);
      const removed = extManager.remove(id);
      updateActiveViewBounds();
      sendState();
      return { ok: removed };
    });

    ipcMain.handle('ext:set-enabled', async (_e, idOrKey, enabled) => {
      try {
        if (!enabled) closeExtensionPopup(false);
        const info = await extManager.setEnabled(idOrKey, Boolean(enabled));
        updateActiveViewBounds();
        sendState();
        showShellToast(
          info.enabled
            ? `已啟用擴充功能「${info.name}」`
            : `已暫時停用擴充功能「${info.name}」（重整網頁後完全生效）`
        );
        return { ok: true, ext: info };
      } catch (err) {
        showShellToast(`切換擴充狀態失敗：${err.message}`, true);
        return { ok: false, message: err.message };
      }
    });

    // 廣告攔截 IPC
    ipcMain.handle('adblock:get', () => adBlocker.getState());
    ipcMain.on('adblock:toggle', (_e, enabled) => {
      adBlocker.setEnabled(enabled);
      broadcastInternal({ type: 'adblock', adblock: adBlocker.getState() });
      sendState();
    });
    ipcMain.on('adblock:toggle-cosmetic', (_e, enabled) => {
      adBlocker.setCosmeticEnabled(enabled);
      broadcastInternal({ type: 'adblock', adblock: adBlocker.getState() });
      sendState();
    });
    ipcMain.on('adblock:toggle-video-compat', (_e, enabled) => {
      adBlocker.setVideoCompatMode(enabled);
      broadcastInternal({ type: 'adblock', adblock: adBlocker.getState() });
      sendState();
      showShellToast(enabled ? '已開啟影片播放防卡頓相容模式（重整網頁生效）' : '已關閉影片播放相容模式');
    });
    ipcMain.handle('adblock:update-engine', async () => {
      const res = await adBlocker.updateEngine();
      broadcastInternal({ type: 'adblock', adblock: adBlocker.getState() });
      sendState();
      showShellToast(
        res.ok ? '已更新 EasyList + EasyPrivacy 廣告規則庫' : `更新規則失敗：${res.message}`,
        !res.ok
      );
      return res;
    });
    ipcMain.handle('adblock:add-domain', (_e, domain) => {
      try {
        const added = adBlocker.addCustomDomain(domain);
        broadcastInternal({ type: 'adblock', adblock: adBlocker.getState() });
        sendState();
        return { ok: true, message: `已加入黑名單：${added}` };
      } catch (err) {
        return { ok: false, message: err.message };
      }
    });
    ipcMain.on('adblock:remove-domain', (_e, domain) => {
      adBlocker.removeCustomDomain(domain);
      broadcastInternal({ type: 'adblock', adblock: adBlocker.getState() });
      sendState();
    });
    ipcMain.handle('adblock:toggle-whitelist', (_e, host, autoReload = true) => {
      try {
        const res = adBlocker.toggleWhitelistSite(host);
        broadcastInternal({ type: 'adblock', adblock: adBlocker.getState() });
        sendState();
        const activeTab = activeTabId ? tabs.get(activeTabId) : null;
        if (autoReload && activeTab && !activeTab.isInternal && getHostname(activeTab.url)) {
          reloadTab(activeTab, false);
        }
        const msg = res.whitelisted
          ? `已於 ${res.domain} 暫停攔截${autoReload ? '並重新載入' : '（重新載入生效）'}`
          : `已於 ${res.domain} 恢復攔截${autoReload ? '並重新載入' : '（重新載入生效）'}`;
        showShellToast(msg);
        return {
          ok: true,
          ...res,
          message: msg
        };
      } catch (err) {
        return { ok: false, message: err.message };
      }
    });
    ipcMain.on('adblock:remove-whitelist', (_e, domain) => {
      adBlocker.removeWhitelistDomain(domain);
      broadcastInternal({ type: 'adblock', adblock: adBlocker.getState() });
      sendState();
    });
    ipcMain.on('adblock:clear-logs', () => {
      adBlocker.clearLogs();
      sendState();
    });

    // GitHub 自動偵測與熱更新 IPC
    ipcMain.handle('updater:get', () => updater.getState());
    ipcMain.handle('updater:check', () => updater.checkForUpdates(false));
    ipcMain.handle('updater:apply', async () => {
      const res = await updater.downloadAndApplyUpdate(() => {
        saveWindowStateNow();
        persistSessionNow();
        store.flushPendingWrites();
      });
      if (!res.ok && res.openUrl) {
        createTab(res.openUrl, true);
      }
      return res;
    });
    ipcMain.on('updater:dismiss', () => {
      updater.dismissCurrent();
    });

    // GitHub Private Gist 雲端同步 IPC
    function getLiveRegularSessionSnapshot() {
      const regularTabs = Array.from(tabs.values()).filter((t) => !t.isIncognito);
      const activeIndex = Math.max(0, regularTabs.findIndex((t) => t.id === activeTabId));
      return {
        tabs: regularTabs.map((t) => ({ url: t.url || 'chrome://newtab', pinned: Boolean(t.pinned) })),
        activeIndex,
        savedAt: Date.now()
      };
    }

    ipcMain.handle('sync:get', () => gistSync.getPublicState());
    ipcMain.handle('sync:update-config', (_e, patch) => gistSync.updateConfig(patch));
    ipcMain.handle('sync:clear', () => gistSync.clearConfig());
    ipcMain.handle('sync:push', async () => {
      const liveSession = getLiveRegularSessionSnapshot();
      const snapshot = {
        ...store.exportForSync(liveSession),
        adblock: adBlocker.exportConfigForSync()
      };
      const res = await gistSync.pushSnapshot(snapshot);
      if (res.ok) showShellToast('已同步 UserData 至 GitHub Private Gist');
      else showShellToast(`同步上傳失敗：${res.message}`, true);
      return res;
    });
    ipcMain.handle('sync:pull', async (_e, opts = {}) => {
      const res = await gistSync.pullSnapshot();
      if (!res.ok) {
        showShellToast(`從雲端還原失敗：${res.message}`, true);
        return res;
      }
      const syncItems = gistSync.getPublicState().syncItems;
      store.importFromSync(res.data, syncItems);
      if (syncItems.adblock && res.data.adblock) {
        adBlocker.importConfigFromSync(res.data.adblock);
      }
      applyNativeTheme();
      updateActiveViewBounds();
      broadcastInternal({ type: 'bookmarks' });
      broadcastInternal({ type: 'permissions' });
      broadcastInternal({ type: 'adblock', adblock: adBlocker.getState() });

      if (opts.restoreTabs && syncItems.session && res.data.session && Array.isArray(res.data.session.tabs) && res.data.session.tabs.length > 0) {
        const existingUrls = new Set(Array.from(tabs.values()).map((t) => t.url));
        let opened = 0;
        for (const t of res.data.session.tabs.slice(0, 25)) {
          if (t.url && t.url !== 'chrome://newtab' && !existingUrls.has(t.url)) {
            createTab(t.url, false, { pinned: Boolean(t.pinned) });
            existingUrls.add(t.url);
            opened += 1;
          }
        }
        showShellToast(opened > 0 ? `已從 Private Gist 還原設定、書籤並開啟 ${opened} 個同步分頁` : '已從 Private Gist 還原書籤與設定');
      } else {
        showShellToast('已從 Private Gist 還原 UserData');
      }
      sendState();
      return res;
    });

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
