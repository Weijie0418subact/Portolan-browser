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
const FIND_BAR_HEIGHT = 42;
const PERMISSION_BAR_HEIGHT = 46;
const CWS_BAR_HEIGHT = 44;
const UPDATE_BAR_HEIGHT = 44;
const STATUS_BAR_HEIGHT = 26;
const SIDE_PANEL_WIDTH = 360;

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
  cyan: { label: '青瓷藍', hex: '#24c1e0' }
};

const INTERNAL_ROUTES = {
  newtab: '新分頁',
  settings: '設定',
  cookies: 'Cookie 與網站資料',
  bookmarks: '書籤管理員',
  history: '瀏覽紀錄',
  downloads: '下載項目'
};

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
    'chrome-blue': { focus: '#1f2020', blur: '#18191a', toolbar: '#3c3c3c', symFocus: '#e3e3e3', symBlur: '#9aa0a6' },
    slate: { focus: '#16181d', blur: '#111317', toolbar: '#2b2f38', symFocus: '#e3e3e3', symBlur: '#94a3b8' },
    ocean: { focus: '#0f1f26', blur: '#0b171d', toolbar: '#1e3640', symFocus: '#e2f1f5', symBlur: '#8eaeb8' },
    forest: { focus: '#142119', blur: '#0f1913', toolbar: '#24382c', symFocus: '#e2efe7', symBlur: '#8fa99a' },
    rose: { focus: '#26161c', blur: '#1d1115', toolbar: '#3d252e', symFocus: '#f5e4eb', symBlur: '#b594a1' },
    amber: { focus: '#231c13', blur: '#1b150e', toolbar: '#3a2f20', symFocus: '#f5ebd9', symBlur: '#b3a38d' },
    dusk: { focus: '#1b1728', blur: '#14111e', toolbar: '#2f2944', symFocus: '#eae5f8', symBlur: '#9d95b8' },
    nord: { focus: '#222731', blur: '#1b1f27', toolbar: '#353c4a', symFocus: '#eceff4', symBlur: '#9aa5b8' }
  },
  light: {
    'chrome-blue': { focus: '#d3e3fd', blur: '#e7edf6', toolbar: '#ffffff', symFocus: '#1f1f1f', symBlur: '#5f6368' },
    slate: { focus: '#dce3ec', blur: '#eaedf2', toolbar: '#ffffff', symFocus: '#1e293b', symBlur: '#475569' },
    ocean: { focus: '#cdeef5', blur: '#e3f4f8', toolbar: '#ffffff', symFocus: '#0e2c36', symBlur: '#4a6b75' },
    forest: { focus: '#d1f2de', blur: '#e5f6ec', toolbar: '#ffffff', symFocus: '#132a1d', symBlur: '#4b6355' },
    rose: { focus: '#fddde3', blur: '#f8eaed', toolbar: '#ffffff', symFocus: '#331620', symBlur: '#6d4b57' },
    amber: { focus: '#fde9bf', blur: '#f7efe0', toolbar: '#ffffff', symFocus: '#302310', symBlur: '#6d5c45' },
    dusk: { focus: '#e3dcfe', blur: '#eeebfa', toolbar: '#ffffff', symFocus: '#21183a', symBlur: '#5a5073' },
    nord: { focus: '#d5dde9', blur: '#e6ebf2', toolbar: '#f7f9fc', symFocus: '#2e3440', symBlur: '#4c566a' }
  }
};

const store = new PortableStore(USER_DATA_DIR);
const extManager = new ExtensionManager(USER_DATA_DIR);
const adBlocker = new AdBlocker(USER_DATA_DIR);
const gistSync = new GistSyncManager(USER_DATA_DIR);
const updater = new GitHubUpdater({
  app,
  userDataDir: USER_DATA_DIR,
  appDir: __dirname,
  currentVersion: app.getVersion()
});

let mainWindow = null;
let incognitoSession = null;
const incognitoPermissions = new Map(); // `${origin}|${perm}` -> 'allow' | 'deny'

const tabs = new Map();
const tabGroups = new Map(); // id -> { id, title, color, collapsed }
const closedTabsStack = [];
const activeDownloads = new Map();

// 瀏覽器內建權限提示佇列（取代系統彈窗並去重）
const pendingPermissionQueue = [];
let activePermissionPrompt = null; // { id, origin, permission, label, isIncognito, callbacks: [] }

let activeTabId = null;
let activePanel = null; // null | 'extensions' | 'adblock' | 'bookmarks' | 'history' | 'reading' | 'notes' | 'downloads'
let findState = { open: false, query: '', activeMatch: 0, totalMatches: 0 };
const dismissedCwsIds = new Set();
let isWindowFocused = true;
let isHtmlFullscreen = false;
let nextTabId = 1;
let stateThrottleTimer = null;
let sessionSaveTimer = null;
let windowStateTimer = null;

function isInternalHtmlUrl(rawUrl) {
  return String(rawUrl || '').toLowerCase().startsWith(INTERNAL_HTML_URL_LOWER);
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

function getTopBarHeight() {
  if (isHtmlFullscreen) return 0;
  const s = store.getSettings();
  return (
    (s.tabBarPosition !== 'bottom' ? TAB_BAR_HEIGHT : 0) +
    NAV_BAR_HEIGHT +
    (s.showBookmarksBar && s.bookmarksBarPosition !== 'bottom' ? BOOKMARKS_BAR_HEIGHT : 0) +
    (findState.open ? FIND_BAR_HEIGHT : 0) +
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
  return incognitoSession;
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

function updateActiveViewBounds() {
  if (!mainWindow || mainWindow.isDestroyed() || !activeTabId || !tabs.has(activeTabId)) return;
  const activeTab = tabs.get(activeTabId);
  if (!activeTab.view) return;
  const [width, height] = mainWindow.getContentSize();
  const topHeight = getTopBarHeight();
  const bottomHeight = getBottomBarHeight();
  const panelWidth = !isHtmlFullscreen && activePanel ? SIDE_PANEL_WIDTH : 0;

  activeTab.view.setBounds({
    x: 0,
    y: topHeight,
    width: Math.max(0, width - panelWidth),
    height: Math.max(0, height - topHeight - bottomHeight)
  });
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
      mobileMode: Boolean(t.mobileMode)
    })),
    tabGroups: Array.from(tabGroups.values()),
    activeTabId,
    activePanel,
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
    extensionsDir: extManager.extensionsDir,
    adblock: adBlocker.getState(),
    userDataDir: USER_DATA_DIR
  });
}

function scheduleStateUpdate() {
  if (stateThrottleTimer) return;
  stateThrottleTimer = setTimeout(() => {
    stateThrottleTimer = null;
    sendState();
  }, 220);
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

  // 網站透過 navigator.permissions.query() 查詢時也回傳已記住的決定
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

    // 合併同網域＋同權限的併發請求，避免連續跳出多個提示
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
  if (tab.mobileMode && !isInternal) {
    wc.setUserAgent(MOBILE_USER_AGENT);
  }
  if (tab.isMuted) {
    wc.setAudioMuted(true);
  }
  attachShortcuts(wc);

  wc.setWindowOpenHandler(({ url: popupUrl, disposition, features }) => {
    if (/^(mailto|tel):/i.test(popupUrl)) {
      shell.openExternal(popupUrl).catch(() => {});
      return { action: 'deny' };
    }
    // 保留 OAuth 登入與互動式彈窗的 window.opener 連結（例如 Google 登入、GitHub 授權彈窗）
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
    createTab(popupUrl, switchToNew, { incognito: tab.isIncognito });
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
    // 書籤管理頁與新分頁的非編輯區域交由內頁精準右鍵選單處理，避免重複彈出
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
        { label: '在新分頁開啟連結', click: () => createTab(params.linkURL, true, { incognito: tab.isIncognito }) },
        { label: '在背景分頁開啟連結', click: () => createTab(params.linkURL, false, { incognito: tab.isIncognito }) },
        { label: '在無痕分頁開啟連結', click: () => createTab(params.linkURL, true, { incognito: true }) },
        { label: '複製連結網址', click: () => clipboard.writeText(params.linkURL) },
        { type: 'separator' }
      );
    }
    if (params.mediaType === 'image' && params.srcURL) {
      template.push(
        { label: '在新分頁開啟圖片', click: () => createTab(params.srcURL, true, { incognito: tab.isIncognito }) },
        { label: '複製圖片', click: () => wc.copyImageAt(params.x, params.y) },
        { label: '複製圖片位址', click: () => clipboard.writeText(params.srcURL) },
        { label: '另存圖片...', click: () => wc.downloadURL(params.srcURL) },
        { type: 'separator' }
      );
    }
    if (params.isEditable) {
      template.push(
        { role: 'undo', label: '復原' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪下' },
        { role: 'copy', label: '複製' },
        { role: 'paste', label: '貼上' },
        { role: 'selectAll', label: '全選' },
        { type: 'separator' }
      );
    } else if (params.selectionText) {
      template.push(
        { role: 'copy', label: '複製' },
        {
          label: `搜尋「${params.selectionText.slice(0, 18)}${params.selectionText.length > 18 ? '…' : ''}」`,
          click: () => createTab(store.getSearchUrl(params.selectionText), true, { incognito: tab.isIncognito })
        },
        { type: 'separator' }
      );
    }

    template.push(
      { label: '上一頁', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
      { label: '下一頁', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
      { label: '重新載入', click: () => wc.reload() },
      { type: 'separator' },
      { label: '加入閱讀清單', enabled: !tab.isInternal, click: addActiveTabToReadingList },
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
    adjustZoom(zoomDirection === 'in' ? 0.1 : -0.1);
  });

  wc.on('did-start-navigation', (_e, newUrl, isInPlace, isMainFrame) => {
    if (!tabs.has(tab.id)) return;
    if (isMainFrame && !isInPlace) {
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
    const internalRoute = parseInternalRoute(newUrl);
    if (internalRoute) {
      tab.url = `chrome://${internalRoute}`;
      tab.title = INTERNAL_ROUTES[internalRoute];
    } else {
      const urlChanged = tab.url !== newUrl;
      tab.url = newUrl;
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
    const css = adBlocker.getCosmeticCss(tab.url);
    if (css) {
      wc.insertCSS(css).catch(() => {});
    }
  });

  wc.on('did-finish-load', () => {
    if (!tabs.has(tab.id)) return;
    if (tab.forceDark) applyForceDarkIfNeeded(tab);
  });

  wc.on('did-stop-loading', () => {
    if (!tabs.has(tab.id)) return;
    tab.isLoading = false;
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
    tab.isLoading = false;
    if (!tab.title || tab.title === '載入中...') {
      tab.title = validatedURL || tab.url || '載入失敗';
    }
    console.warn(`頁面載入失敗 (${errorCode} ${errorDescription}): ${validatedURL}`);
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
    const wasActive = activeTabId === tab.id;
    if (wasActive && oldView && mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.contentView.removeChildView(oldView);
      } catch {}
    }

    tab.isInternal = needsInternal;
    tab.favicon = '';
    tab.blockedCount = 0;
    tab.isAudible = false;
    tab.zoomFactor = 1;
    tab._darkCssKey = null;
    tab.view = buildViewForTab(tab, needsInternal);

    if (wasActive && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.contentView.addChildView(tab.view);
      updateActiveViewBounds();
    }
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
    tab.view.webContents.loadURL(normalized).catch((err) => {
      if (!/ERR_ABORTED/i.test(err.message)) {
        console.error('載入網址失敗:', err.message);
      }
    });
  }
  if (activeTabId === tab.id && !tab.view.webContents.isDestroyed()) {
    tab.view.webContents.focus();
  }
  scheduleSessionSave();
  sendState();
}

function createTab(targetUrl, switchTo = true, options = {}) {
  const normalized = normalizeUrl(targetUrl || 'chrome://newtab');
  const internalInfo = parseInternalRouteInfo(normalized);
  const isInternal = Boolean(internalInfo);

  const id = nextTabId++;
  const tab = {
    id,
    view: null,
    isInternal,
    isIncognito: Boolean(options.incognito),
    isSleeping: false,
    title: internalInfo ? INTERNAL_ROUTES[internalInfo.route] : '載入中...',
    url: internalInfo ? `chrome://${internalInfo.route}` : normalized,
    favicon: '',
    isLoading: true,
    blockedCount: 0,
    pinned: Boolean(options.pinned),
    groupId: options.groupId || null,
    isAudible: false,
    isMuted: false,
    forceDark: false,
    mobileMode: false,
    _darkCssKey: null,
    zoomFactor: 1
  };
  tab.view = buildViewForTab(tab, isInternal);
  tabs.set(id, tab);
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
    switchTab(id);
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

function createGroupWithTab(tabId, colorKey = 'blue') {
  const tab = tabs.get(tabId);
  if (!tab || tab.pinned) return;
  const colorMeta = GROUP_COLORS[colorKey] || GROUP_COLORS.blue;
  const gid = makeId('grp');
  tabGroups.set(gid, {
    id: gid,
    title: colorMeta.label,
    color: colorKey,
    hex: colorMeta.hex,
    collapsed: false
  });
  tab.groupId = gid;
  sendState();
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

function reorderTabs(draggedId, targetId, insertAfter = false) {
  if (!tabs.has(draggedId)) return;
  const dragged = tabs.get(draggedId);
  const entries = Array.from(tabs.entries());
  const fromIdx = entries.findIndex(([id]) => id === draggedId);
  if (fromIdx < 0) return;

  // 若 targetId 為空，移動至同分區（釘選／一般）最末尾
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

function switchTab(id) {
  if (!mainWindow || mainWindow.isDestroyed() || !tabs.has(id)) return;
  if (isHtmlFullscreen) isHtmlFullscreen = false;

  if (activeTabId && tabs.has(activeTabId)) {
    const prevTab = tabs.get(activeTabId);
    if (prevTab.view) {
      if (findState.open && !prevTab.view.webContents.isDestroyed()) {
        try {
          prevTab.view.webContents.stopFindInPage('clearSelection');
        } catch {}
      }
      try {
        mainWindow.contentView.removeChildView(prevTab.view);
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

  mainWindow.contentView.addChildView(nextTab.view);
  updateActiveViewBounds();
  mainWindow.webContents.send('ui:hover-url', '');

  if (findState.open && findState.query) {
    runFindInPage(findState.query, true, false);
  } else if (!nextTab.view.webContents.isDestroyed()) {
    nextTab.view.webContents.focus();
  }
  scheduleSessionSave();
  sendState();
}

function closeTab(id) {
  if (!tabs.has(id)) return;
  const tab = tabs.get(id);
  const allIds = Array.from(tabs.keys());
  const closedIdx = allIds.indexOf(id);

  if (!tab.isIncognito && tab.url && tab.url !== 'chrome://newtab') {
    closedTabsStack.push(tab.url);
    if (closedTabsStack.length > 25) closedTabsStack.shift();
  }

  if (activeTabId === id && mainWindow && !mainWindow.isDestroyed()) {
    if (isHtmlFullscreen) isHtmlFullscreen = false;
    if (tab.view) {
      try {
        mainWindow.contentView.removeChildView(tab.view);
      } catch {}
    }
  }

  if (tab.view) {
    try {
      tab.view.webContents.close();
    } catch {}
  }
  tabs.delete(id);
  pruneEmptyGroups();
  if (tab.isIncognito) cleanupIncognitoIfEmpty();

  if (tabs.size === 0) {
    activeTabId = null;
    createTab('chrome://newtab', true);
    return;
  }

  if (activeTabId === id) {
    const remainingIds = Array.from(tabs.keys());
    const nextIdx = Math.min(closedIdx, remainingIds.length - 1);
    switchTab(remainingIds[nextIdx]);
  } else {
    scheduleSessionSave();
    sendState();
  }
}

function reopenClosedTab() {
  const url = closedTabsStack.pop();
  if (url) createTab(url, true);
}

// ==========================================
// 5. 進階瀏覽器動作（截圖、PDF、強制深色、行動版 UA、閱讀清單）
// ==========================================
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
  wc.reload();
  showShellToast(tab.mobileMode ? '已切換為行動版檢視並重新載入' : '已恢復桌面版檢視並重新載入');
  sendState();
}

function addActiveTabToReadingList() {
  const tab = tabs.get(activeTabId);
  if (!tab || !tab.url || tab.url.startsWith('chrome://')) return;
  store.addReadingItem({ title: tab.title || tab.url, url: tab.url, favicon: tab.favicon || '' });
  showShellToast('已加入稍後閱讀清單');
  sendState();
}

function viewSourceOfActiveTab() {
  const tab = tabs.get(activeTabId);
  if (!tab || !tab.url || tab.url.startsWith('chrome://') || tab.url.startsWith('view-source:')) return;
  createTab(`view-source:${tab.url}`, true, { incognito: tab.isIncognito });
}

function copyActiveUrl() {
  const tab = tabs.get(activeTabId);
  if (!tab || !tab.url) return;
  clipboard.writeText(tab.url);
  showShellToast('已複製目前網址');
}

// ==========================================
// 6. 頁面內搜尋 (Ctrl+F) 與共用快捷操作
// ==========================================
function openFindBar() {
  findState.open = true;
  updateActiveViewBounds();
  sendState();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.focus();
    mainWindow.webContents.send('ui:focus-find');
  }
}

function closeFindBar() {
  if (!findState.open) return;
  findState = { open: false, query: '', activeMatch: 0, totalMatches: 0 };
  const tab = tabs.get(activeTabId);
  if (tab && tab.view && !tab.view.webContents.isDestroyed()) {
    try {
      tab.view.webContents.stopFindInPage('clearSelection');
    } catch {}
    tab.view.webContents.focus();
  }
  updateActiveViewBounds();
  sendState();
}

function runFindInPage(query, forward = true, findNext = false) {
  const tab = tabs.get(activeTabId);
  findState.query = query || '';
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  if (!findState.query) {
    findState.activeMatch = 0;
    findState.totalMatches = 0;
    tab.view.webContents.stopFindInPage('clearSelection');
    sendState();
    return;
  }
  tab.view.webContents.findInPage(findState.query, { forward, findNext });
}

function toggleBookmarkForActiveTab() {
  const tab = tabs.get(activeTabId);
  if (!tab || !tab.url || tab.url.startsWith('chrome://')) return;
  const added = store.toggleBookmarkByUrl(tab.title || tab.url, tab.url, tab.favicon || '');
  broadcastInternal({ type: 'bookmarks' });
  showShellToast(added ? '已將此分頁加入書籤' : '已從書籤移除此分頁');
  sendState();
}

function toggleBookmarksBar() {
  const cur = store.getSettings().showBookmarksBar;
  store.updateSettings({ showBookmarksBar: !cur });
  updateActiveViewBounds();
  sendState();
}

function togglePanel(panelName) {
  activePanel = !panelName || activePanel === panelName ? null : panelName;
  updateActiveViewBounds();
  sendState();
}

function focusOmnibox() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.focus();
  mainWindow.webContents.send('ui:focus-omnibox');
}

function reloadOrStopActiveTab() {
  const tab = tabs.get(activeTabId);
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  if (tab.isLoading) tab.view.webContents.stop();
  else tab.view.webContents.reload();
}

function reloadActiveTab(ignoreCache = false) {
  const tab = tabs.get(activeTabId);
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  if (ignoreCache) tab.view.webContents.reloadIgnoringCache();
  else tab.view.webContents.reload();
}

function adjustZoom(delta) {
  const tab = tabs.get(activeTabId);
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  const wc = tab.view.webContents;
  const next = delta === 0
    ? 1
    : Math.min(3, Math.max(0.25, Number((wc.getZoomFactor() + delta).toFixed(2))));
  wc.setZoomFactor(next);
  tab.zoomFactor = next;
  sendState();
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

    if (key === 'escape' && findState.open) {
      closeFindBar();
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

    if (key === 't' && !input.shift) {
      createTab('chrome://newtab', true);
      event.preventDefault();
    } else if (key === 't' && input.shift) {
      reopenClosedTab();
      event.preventDefault();
    } else if (key === 'n' && input.shift) {
      createTab('chrome://newtab', true, { incognito: true });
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
      toggleBookmarkForActiveTab();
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
  const menu = Menu.buildFromTemplate(template);
  const opts = { window: mainWindow };
  if (pos && typeof pos.x === 'number' && typeof pos.y === 'number') {
    opts.x = Math.round(pos.x);
    opts.y = Math.round(pos.y);
  }
  menu.popup(opts);
}

function openTabSearchMenu(pos) {
  const items = Array.from(tabs.values()).map((t) => {
    const tags = [
      t.pinned ? '[釘選]' : '',
      t.isIncognito ? '[無痕]' : '',
      t.isSleeping ? '[休眠]' : ''
    ].filter(Boolean).join(' ');
    return {
      label: `${tags ? tags + ' ' : ''}${(t.title || t.url || '新分頁').slice(0, 44)}`,
      type: 'radio',
      checked: t.id === activeTabId,
      click: () => switchTab(t.id)
    };
  });
  items.push(
    { type: 'separator' },
    { label: '新增分頁 (Ctrl+T)', click: () => createTab('chrome://newtab', true) },
    { label: '新增無痕分頁 (Ctrl+Shift+N)', click: () => createTab('chrome://newtab', true, { incognito: true }) },
    { label: '重新開啟已關閉的分頁 (Ctrl+Shift+T)', enabled: closedTabsStack.length > 0, click: reopenClosedTab }
  );
  popupAt(items, pos);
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
            if (tab && tab.view && !tab.view.webContents.isDestroyed()) {
              tab.view.webContents.reload();
            }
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
    { label: grp.collapsed ? '展開群組分頁' : '折疊群組分頁', click: () => toggleGroupCollapsed(groupId) },
    {
      label: '更換群組顏色',
      submenu: Object.entries(GROUP_COLORS).map(([key, meta]) => ({
        label: meta.label,
        type: 'radio',
        checked: grp.color === key,
        click: () => {
          grp.color = key;
          grp.hex = meta.hex;
          grp.title = meta.label;
          sendState();
        }
      }))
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
  for (const [colorKey, meta] of Object.entries(GROUP_COLORS)) {
    groupSubmenu.push({
      label: `建立新群組（${meta.label}）`,
      click: () => createGroupWithTab(tabId, colorKey)
    });
  }
  if (tab.groupId) {
    groupSubmenu.push(
      { type: 'separator' },
      { label: '移出目前群組', click: () => assignTabToGroup(tabId, null) }
    );
  }

  const template = [
    {
      label: '重新載入分頁',
      click: () => {
        if (tab.isSleeping) switchTab(tabId);
        else if (tab.view) tab.view.webContents.reload();
      }
    },
    { label: '複製分頁', click: () => createTab(tab.url, true, { incognito: tab.isIncognito }) },
    { label: tab.pinned ? '取消釘選分頁' : '釘選分頁', click: () => togglePinTab(tabId) },
    { label: '分頁群組', enabled: !tab.pinned, submenu: groupSubmenu },
    { label: tab.isMuted ? '取消靜音分頁' : '將分頁靜音', click: () => toggleMuteTab(tabId) },
    {
      label: tab.isSleeping ? '喚醒此分頁' : '休眠此分頁（釋放記憶體）',
      enabled: tab.id !== activeTabId,
      click: () => (tab.isSleeping ? switchTab(tabId) : sleepTab(tabId))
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
    { label: '重新開啟已關閉的分頁', enabled: closedTabsStack.length > 0, click: reopenClosedTab }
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
  // 16x16 精緻資料夾單色圖示（透過原始 RGBA Buffer 建立，跨平台無相依且立即可用）
  const w = 16;
  const h = 16;
  const buf = Buffer.alloc(w * h * 4, 0);
  const paint = (x, y, r, g, b, a = 255) => {
    if (x < 0 || x >= w || y < 0 || y >= h) return;
    const i = (y * w + x) * 4;
    buf[i] = b;     // BGRA on Windows Electron createFromBitmap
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

  // 1. 優先讀取 data:image/ 內嵌圖示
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

  // 2. 檢查磁碟快取 UserData/FaviconCache/<hash>.png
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

  // 3. 嘗試下載原 favicon 或 Google s2 PNG 圖示並快取至 UserData/FaviconCache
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
        click: () => {
          const t = tabs.get(activeTabId);
          if (t) navigateTab(t, item.url);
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
          label: '在書籤管理員檢視此資料夾',
          click: () => openInternalPage('bookmarks', `?folder=${encodeURIComponent(item.id)}`)
        }
      );
      items.push({ label: item.title, icon: getFolderMenuIcon(), submenu: subItems });
    } else {
      const icon = await resolveBookmarkMenuIcon(item, true);
      items.push({
        label: (item.title || item.url).slice(0, 48),
        icon,
        click: () => {
          const t = tabs.get(activeTabId);
          if (t) navigateTab(t, item.url);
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
  items.push(
    { type: 'separator' },
    {
      label: `全部在新分頁開啟 (${allLinks.length})`,
      enabled: allLinks.length > 0,
      click: () => openAllBookmarksInFolder(folderId, false)
    },
    {
      label: '新增書籤至此資料夾...',
      click: () => openInternalPage('bookmarks', `?folder=${encodeURIComponent(folderId)}&add=bookmark`)
    },
    {
      label: '在書籤管理員檢視此資料夾',
      click: () => openInternalPage('bookmarks', `?folder=${encodeURIComponent(folderId)}`)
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
      {
        label: '開啟此群組內容',
        click: () => openInternalPage('bookmarks', `?folder=${encodeURIComponent(item.id)}`)
      },
      { type: 'separator' },
      {
        label: '新增書籤至此群組...',
        click: () => openInternalPage('bookmarks', `?folder=${encodeURIComponent(item.id)}&add=bookmark`)
      },
      {
        label: '新增子群組（資料夾）...',
        click: () => openInternalPage('bookmarks', `?folder=${encodeURIComponent(item.id)}&add=folder`)
      },
      {
        label: '重新命名群組...',
        click: () => openInternalPage('bookmarks', `?edit=${encodeURIComponent(item.id)}`)
      },
      { label: '移動至群組', submenu: moveSubmenu },
      {
        label: '上移順序',
        enabled: sibIdx > 0,
        click: () => {
          store.moveBookmark(item.id, -1);
          broadcastInternal({ type: 'bookmarks' });
          sendState();
        }
      },
      {
        label: '下移順序',
        enabled: sibIdx < siblings.length - 1,
        click: () => {
          store.moveBookmark(item.id, 1);
          broadcastInternal({ type: 'bookmarks' });
          sendState();
        }
      },
      { type: 'separator' },
      {
        label: '刪除書籤群組（含內部項目）',
        click: () => {
          store.deleteBookmark(item.id);
          broadcastInternal({ type: 'bookmarks' });
          showShellToast(`已刪除書籤群組「${item.title}」`);
          sendState();
        }
      }
    ];
    popupAt(folderTemplate, pos);
    return;
  }

  const template = [
    { label: '在目前分頁開啟', click: () => { const t = tabs.get(activeTabId); if (t) navigateTab(t, item.url); } },
    { label: '在新分頁開啟', click: () => createTab(item.url, true) },
    { label: '在背景分頁開啟', click: () => createTab(item.url, false) },
    { label: '在無痕分頁開啟', click: () => createTab(item.url, true, { incognito: true }) },
    { type: 'separator' },
    { label: '複製網址', click: () => { clipboard.writeText(item.url); showShellToast('已複製書籤網址'); } },
    {
      label: '加入稍後閱讀清單',
      click: () => {
        store.addReadingItem({ title: item.title, url: item.url, favicon: item.favicon || '' });
        showShellToast('已加入稍後閱讀清單');
        sendState();
      }
    },
    { type: 'separator' },
    { label: '編輯書籤...', click: () => openInternalPage('bookmarks', `?edit=${encodeURIComponent(item.id)}`) },
    { label: '移動至書籤群組', submenu: moveSubmenu },
    {
      label: '上移順序',
      enabled: sibIdx > 0,
      click: () => {
        store.moveBookmark(item.id, -1);
        broadcastInternal({ type: 'bookmarks' });
        sendState();
      }
    },
    {
      label: '下移順序',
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
      { label: '將目前分頁加入書籤', enabled: canBm, click: toggleBookmarkForActiveTab },
      { label: '新增書籤群組（資料夾）...', click: () => openInternalPage('bookmarks', '?add=folder') },
      { label: '開啟書籤管理員', click: () => openInternalPage('bookmarks') },
      { type: 'separator' },
      { label: '隱藏書籤列', click: toggleBookmarksBar }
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

  const template = [
    { label: '新增分頁', accelerator: 'CmdOrCtrl+T', click: () => createTab('chrome://newtab', true) },
    { label: '新增無痕分頁', accelerator: 'CmdOrCtrl+Shift+N', click: () => createTab('chrome://newtab', true, { incognito: true }) },
    { label: '重新開啟已關閉的分頁', accelerator: 'CmdOrCtrl+Shift+T', enabled: closedTabsStack.length > 0, click: reopenClosedTab },
    { type: 'separator' },
    { label: '瀏覽紀錄', accelerator: 'CmdOrCtrl+H', click: () => openInternalPage('history') },
    { label: '下載項目', accelerator: 'CmdOrCtrl+J', click: () => openInternalPage('downloads') },
    {
      label: '書籤與閱讀清單',
      submenu: [
        { label: isBm ? '移除此頁書籤' : '將此分頁加入書籤', accelerator: 'CmdOrCtrl+D', enabled: Boolean(canBm), click: toggleBookmarkForActiveTab },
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
        { label: '擴充功能', click: () => togglePanel('extensions') },
        { label: '廣告與追蹤器攔截', click: () => togglePanel('adblock') }
      ]
    },
    { type: 'separator' },
    { label: '在網頁中尋找...', accelerator: 'CmdOrCtrl+F', click: openFindBar },
    {
      label: '頁面工具',
      submenu: [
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
    { label: '新增無痕分頁 (Ctrl+Shift+N)', click: () => createTab('chrome://newtab', true, { incognito: true }) },
    { label: '設定與網站權限', click: () => openInternalPage('settings') },
    { label: 'Cookie 與網站資料', click: () => openInternalPage('cookies') },
    { label: '書籤管理員', click: () => openInternalPage('bookmarks') },
    { type: 'separator' },
    { label: '開啟 UserData 資料夾', click: () => shell.openPath(USER_DATA_DIR) },
    { label: '開啟下載資料夾', click: () => shell.openPath(store.getDownloadDir()) }
  ];
  popupAt(template, pos);
}

// ==========================================
// 8. 下載攔截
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
        showShellToast(`下載完成：${record.filename}`);
      }
      sendState();
    });
  });
}

// ==========================================
// 9. 建立視窗與 IPC 註冊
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
            height: TAB_BAR_HEIGHT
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
      template.push({
        label: `貼上並前往「${clipText.slice(0, 28)}${clipText.length > 28 ? '…' : ''}」`,
        click: () => {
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
    updateActiveViewBounds();
    scheduleWindowStateSave();
  });
  mainWindow.on('move', scheduleWindowStateSave);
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
    updateTitleBarOverlay();
    sendState();
  });

  mainWindow.on('close', () => {
    saveWindowStateNow();
    persistSessionNow();
    store.flushPendingWrites();
  });

  mainWindow.on('closed', () => {
    for (const tab of tabs.values()) {
      if (tab.view) {
        try {
          if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
        } catch {}
      }
    }
    tabs.clear();
    tabGroups.clear();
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
        console.error('載入桌布資源失敗:', err.message);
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
    extManager.attach(defaultSes);
    await extManager.loadAllInstalled();

    createWindow();

    // 背景初始化 EasyList + EasyPrivacy 完整廣告引擎與書籤資料夾網頁圖示快取（不阻塞啟動）
    adBlocker.initEngine(() => {
      broadcastInternal({ type: 'adblock', adblock: adBlocker.getState() });
      sendState();
    });
    setTimeout(() => {
      warmBookmarkFolderFavicons().catch(() => {});
    }, 1500);

    // 監聽 GitHub Release 自動更新狀態並於啟動 5 秒後靜默檢查
    updater.onChange((st) => {
      updateActiveViewBounds();
      broadcastInternal({ type: 'updater', state: st });
      sendState();
    });
    setTimeout(() => {
      updater.checkForUpdates(true).catch(() => {});
    }, 5000);

    // 初始化與分頁導覽
    ipcMain.handle('browser:init', () => {
      if (tabs.size === 0) {
        const urlArg = extractStartupUrlFromArgv(process.argv);
        const s = store.getSettings();
        if (urlArg) {
          createTab(urlArg, true);
        } else if (s.startupMode === 'restore') {
          const last = store.getLastSession();
          if (last && last.tabs.length > 0) {
            const createdIds = last.tabs.map((t) => createTab(t.url, false, { pinned: t.pinned }));
            switchTab(createdIds[last.activeIndex] || createdIds[0]);
          } else {
            createTab('chrome://newtab', true);
          }
        } else {
          const firstUrl = s.startupMode === 'home' ? s.homeUrl : 'chrome://newtab';
          createTab(firstUrl, true);
        }
      } else {
        sendState();
      }
    });

    ipcMain.on('tab:new', (_e, url, opts) => createTab(url || 'chrome://newtab', true, opts || {}));
    ipcMain.on('tab:new-incognito', (_e, url) => createTab(url || 'chrome://newtab', true, { incognito: true }));
    ipcMain.on('tab:switch', (_e, id) => switchTab(id));
    ipcMain.on('tab:close', (_e, id) => closeTab(id));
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

    ipcMain.on('nav:go', (_e, input) => {
      const tab = tabs.get(activeTabId);
      if (tab) navigateTab(tab, input);
    });
    ipcMain.on('nav:back', () => {
      const tab = tabs.get(activeTabId);
      if (tab && tab.view && tab.view.webContents.navigationHistory.canGoBack()) {
        tab.view.webContents.navigationHistory.goBack();
      }
    });
    ipcMain.on('nav:forward', () => {
      const tab = tabs.get(activeTabId);
      if (tab && tab.view && tab.view.webContents.navigationHistory.canGoForward()) {
        tab.view.webContents.navigationHistory.goForward();
      }
    });
    ipcMain.on('nav:reload', () => reloadOrStopActiveTab());
    ipcMain.on('nav:home', () => {
      const tab = tabs.get(activeTabId);
      if (tab) navigateTab(tab, store.getSettings().homeUrl);
    });
    ipcMain.on('nav:zoom-reset', () => adjustZoom(0));
    ipcMain.on('nav:toggle-dark-web', () => toggleForceDarkActiveTab());
    ipcMain.on('nav:toggle-mobile', () => toggleMobileModeActiveTab());
    ipcMain.on('nav:screenshot', (_e, mode) => captureActiveTab(mode || 'copy'));
    ipcMain.on('nav:pdf', () => exportActiveTabToPdf());
    ipcMain.on('nav:devtools', toggleDevToolsForActiveTab);
    ipcMain.on('bookmarks:toggle', toggleBookmarkForActiveTab);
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

    // 瀏覽器內建權限提示條回應
    ipcMain.on('permission:respond', (_e, decision, remember) => {
      resolveActivePermission(decision, remember !== false);
    });

    // 頁面內搜尋
    ipcMain.on('find:query', (_e, q) => runFindInPage(q, true, false));
    ipcMain.on('find:next', (_e, forward) => {
      if (findState.query) runFindInPage(findState.query, forward !== false, true);
    });
    ipcMain.on('find:close', closeFindBar);

    // 原生選單
    ipcMain.on('menu:tab-search', (_e, pos) => openTabSearchMenu(pos));
    ipcMain.on('menu:site-info', (_e, pos) => openSiteInfoMenu(pos));
    ipcMain.on('menu:tab-context', (_e, tabId, pos) => openTabContextMenu(tabId, pos));
    ipcMain.on('menu:tab-group', (_e, groupId, pos) => openTabGroupMenu(groupId, pos));
    ipcMain.on('menu:bookmark-context', (_e, bmId, pos) => openBookmarkContextMenu(bmId, pos));
    ipcMain.on('menu:bookmark-folder', (_e, folderId, pos) => openBookmarkFolderMenu(folderId, pos));
    ipcMain.on('menu:bookmark-overflow', (_e, overflowIds, pos) => openBookmarkOverflowMenu(overflowIds, pos));
    ipcMain.on('menu:bookmarks-bar-empty', (_e, pos) => openBookmarksBarEmptyMenu(pos));
    ipcMain.on('menu:screenshot', (_e, pos) => openScreenshotMenu(pos));
    ipcMain.on('menu:main', (_e, pos) => openMainMenu(pos));
    ipcMain.on('menu:profile', (_e, pos) => openProfileMenu(pos));
    ipcMain.on('internal:bookmark-context', (_e, bmId) => openBookmarkContextMenu(bmId, null));
    ipcMain.on('internal:bookmarks-page-context', () => openBookmarksPageEmptyMenu());
    ipcMain.on('internal:newtab-context', () => openNewTabContextMenu());

    // 閱讀清單與筆記 IPC（側邊欄使用）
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

    // 內部系統頁導覽與系統資訊
    ipcMain.on('internal:navigate', (event, url) => {
      const tab = findTabByWebContents(event.sender);
      if (tab) navigateTab(tab, url);
    });
    ipcMain.on('internal:open-new-tab', (_e, url) => createTab(url, true));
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

    // Cookie 管理 IPC
    ipcMain.handle('cookies:get-all', () => defaultSes.cookies.get({}));
    ipcMain.handle('cookies:delete-one', async (_e, cookie) => {
      await defaultSes.cookies.remove(buildCookieUrl(cookie), cookie.name);
      return { ok: true };
    });
    ipcMain.handle('cookies:delete-domain', async (_e, domain) => {
      const all = await defaultSes.cookies.get({});
      const cleanTarget = domain.replace(/^\./, '').toLowerCase();
      for (const c of all) {
        const host = (c.domain || '').replace(/^\./, '').toLowerCase();
        if (host === cleanTarget || host.endsWith('.' + cleanTarget)) {
          await defaultSes.cookies.remove(buildCookieUrl(c), c.name);
        }
      }
      return { ok: true };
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
        showShellToast(
          res.created
            ? `已建立資料夾「${res.folder.title}」（右鍵可重新命名）`
            : `已移入資料夾「${res.folder.title}」`
        );
        sendState();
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

    ipcMain.handle('ext:remove', (_e, id) => {
      const removed = extManager.remove(id);
      updateActiveViewBounds();
      sendState();
      return { ok: removed };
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

    // GitHub Private Gist 雲端同步 IPC（同步書籤、上次分頁與 UserData）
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

      // 若勾選立即還原分頁，將雲端保存的分頁開啟還原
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
    ipcMain.handle('adblock:toggle-whitelist', (_e, host) => {
      try {
        const res = adBlocker.toggleWhitelistSite(host);
        broadcastInternal({ type: 'adblock', adblock: adBlocker.getState() });
        sendState();
        return {
          ok: true,
          ...res,
          message: res.whitelisted
            ? `已於 ${res.domain} 暫停攔截（重新載入生效）`
            : `已於 ${res.domain} 恢復攔截（重新載入生效）`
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

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
