const fs = require('fs');
const path = require('path');

const SEARCH_ENGINES = {
  google: { name: 'Google', url: 'https://www.google.com/search?q=%s' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=%s' },
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=%s' },
  yahoo: { name: 'Yahoo 奇摩', url: 'https://tw.search.yahoo.com/search?p=%s' }
};

const THEME_MODES = ['system', 'dark', 'light'];
const THEME_PRESETS = ['chrome-blue', 'slate', 'ocean', 'forest', 'rose', 'amber', 'dusk', 'nord'];
const LEGACY_PRESET_MAP = {
  default: 'chrome-blue',
  violet: 'dusk',
  monochrome: 'slate'
};

const NTP_BG_TYPES = ['default', 'solid', 'gradient', 'builtin', 'image'];
const BUILTIN_WALLPAPERS = [
  { id: 'prism-geometry', label: '稜鏡幾何' },
  { id: 'portolan-contours', label: '等高海圖' },
  { id: 'aurora-waves', label: '極光流波' },
  { id: 'solar-eclipse', label: '日蝕星環' },
  { id: 'lowpoly-crystal', label: '晶體切面' },
  { id: 'misty-peaks', label: '晨曦霧嶺' },
  { id: 'bauhaus-grid', label: '建築格線' },
  { id: 'emerald-fold', label: '翡翠折紙' }
];
const BUILTIN_WALLPAPER_IDS = new Set(BUILTIN_WALLPAPERS.map((w) => w.id));
const STARTUP_MODES = ['newtab', 'home', 'restore'];
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const DEFAULT_TOOLBAR_BUTTONS = {
  home: true,
  split: true,
  pip: false,
  cookies: true,
  screenshot: true,
  darkWeb: true,
  sidePanel: true,
  extensions: true,
  downloads: true
};

function normalizeToolbarButtons(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const [k, defVal] of Object.entries(DEFAULT_TOOLBAR_BUTTONS)) {
    out[k] = typeof src[k] === 'boolean' ? src[k] : defVal;
  }
  return out;
}

function normalizeHostZoomLevels(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  let count = 0;
  for (const [host, val] of Object.entries(src)) {
    if (count >= 300) break;
    const z = Number(val);
    if (host && Number.isFinite(z) && z >= 0.25 && z <= 5 && Math.abs(z - 1) > 0.005) {
      out[host.toLowerCase()] = Number(z.toFixed(2));
      count += 1;
    }
  }
  return out;
}

function makeId(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function decodeHtml(str) {
  return String(str || '')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = parseInt(n, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function clampNumber(val, min, max, fallback) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function normalizeThemePreset(raw) {
  if (typeof raw !== 'string') return 'chrome-blue';
  const mapped = LEGACY_PRESET_MAP[raw] || raw;
  return THEME_PRESETS.includes(mapped) ? mapped : 'chrome-blue';
}

function normalizeDimPercent(raw, fallback = 25) {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  const pct = num > 0 && num <= 1 ? num * 100 : num;
  return clampNumber(pct, 0, 70, fallback);
}

function normalizeBookmarkUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^(https?|file|chrome|portolan|portable|about|chrome-extension):\/\//i.test(s)) {
    return s;
  }
  if (/^(localhost|127\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)(:\d+)?([/?#]|$)/i.test(s)) {
    return `http://${s}`;
  }
  return `https://${s}`;
}

class PortableStore {
  constructor(userDataDir) {
    this.userDataDir = userDataDir;
    this.defaultDownloadDir = path.join(userDataDir, 'Downloads');
    this.wallpapersDir = path.join(userDataDir, 'Wallpapers');
    fs.mkdirSync(this.defaultDownloadDir, { recursive: true });
    fs.mkdirSync(this.wallpapersDir, { recursive: true });

    this.settingsFile = path.join(userDataDir, 'settings.json');
    this.bookmarksFile = path.join(userDataDir, 'bookmarks.json');
    this.historyFile = path.join(userDataDir, 'history.json');
    this.downloadsFile = path.join(userDataDir, 'downloads.json');
    this.sessionFile = path.join(userDataDir, 'session.json');
    this.windowStateFile = path.join(userDataDir, 'window-state.json');
    this.permissionsFile = path.join(userDataDir, 'permissions.json');
    this.readingListFile = path.join(userDataDir, 'reading-list.json');
    this.notesFile = path.join(userDataDir, 'notes.json');

    this._historySaveTimer = null;
    this._historyDirty = false;

    this.settings = this._loadSettings();
    this.bookmarks = this._loadBookmarks();
    this.history = this._loadHistory();
    this.downloads = this._loadDownloads();
    this.permissions = this._loadPermissions();
    this.readingList = this._loadReadingList();
    this.notes = this._loadNotes();
  }

  _loadJson(filePath, fallback) {
    try {
      if (fs.existsSync(filePath)) {
        return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      }
    } catch (err) {
      console.error(`讀取 ${path.basename(filePath)} 失敗:`, err.message);
    }
    return fallback;
  }

  _saveJson(filePath, data) {
    const tmpPath = `${filePath}.tmp`;
    const serialized = JSON.stringify(data, null, 2);
    try {
      fs.writeFileSync(tmpPath, serialized, 'utf-8');
      fs.renameSync(tmpPath, filePath);
    } catch {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {}
      try {
        fs.writeFileSync(filePath, serialized, 'utf-8');
      } catch (err2) {
        console.error(`寫入 ${path.basename(filePath)} 失敗:`, err2.message);
      }
    }
  }

  flushPendingWrites() {
    if (this._historySaveTimer) {
      clearTimeout(this._historySaveTimer);
      this._historySaveTimer = null;
    }
    if (this._historyDirty) {
      this._historyDirty = false;
      this._saveJson(this.historyFile, this.history);
    }
  }

  _scheduleHistorySave() {
    this._historyDirty = true;
    if (this._historySaveTimer) return;
    this._historySaveTimer = setTimeout(() => {
      this._historySaveTimer = null;
      if (this._historyDirty) {
        this._historyDirty = false;
        this._saveJson(this.historyFile, this.history);
      }
    }, 800);
  }

  // ==========================================
  // 網站權限記憶 (Permissions: origin -> { permission: 'allow' | 'deny' })
  // ==========================================
  _loadPermissions() {
    const raw = this._loadJson(this.permissionsFile, {});
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  }

  getSitePermission(origin, permission) {
    if (!origin || !permission) return null;
    const entry = this.permissions[origin];
    if (!entry || typeof entry !== 'object') return null;
    const val = entry[permission];
    return val === 'allow' || val === 'deny' ? val : null;
  }

  setSitePermission(origin, permission, decision) {
    if (!origin || !permission) return;
    if (decision !== 'allow' && decision !== 'deny') return;
    if (!this.permissions[origin] || typeof this.permissions[origin] !== 'object') {
      this.permissions[origin] = {};
    }
    this.permissions[origin][permission] = decision;
    this._saveJson(this.permissionsFile, this.permissions);
  }

  removeSitePermission(origin, permission) {
    if (!this.permissions[origin]) return;
    if (permission) {
      delete this.permissions[origin][permission];
      if (Object.keys(this.permissions[origin]).length === 0) {
        delete this.permissions[origin];
      }
    } else {
      delete this.permissions[origin];
    }
    this._saveJson(this.permissionsFile, this.permissions);
  }

  clearAllPermissions() {
    this.permissions = {};
    this._saveJson(this.permissionsFile, this.permissions);
  }

  getAllPermissions() {
    return this.permissions;
  }

  // ==========================================
  // 閱讀清單 (Reading List)
  // ==========================================
  _loadReadingList() {
    const raw = this._loadJson(this.readingListFile, []);
    return Array.isArray(raw) ? raw : [];
  }

  getReadingList() {
    return this.readingList;
  }

  addReadingItem({ title, url, favicon = '' }) {
    const cleanUrl = normalizeBookmarkUrl(url);
    if (!cleanUrl) throw new Error('請輸入有效網址');
    const existing = this.readingList.find((r) => r.url === cleanUrl);
    if (existing) {
      existing.title = (title || existing.title || cleanUrl).trim();
      if (favicon) existing.favicon = favicon;
      existing.read = false;
      existing.addedAt = Date.now();
      this._saveJson(this.readingListFile, this.readingList);
      return existing;
    }
    const item = {
      id: makeId('rl'),
      title: (title || cleanUrl).trim(),
      url: cleanUrl,
      favicon: typeof favicon === 'string' ? favicon : '',
      read: false,
      addedAt: Date.now()
    };
    this.readingList.unshift(item);
    if (this.readingList.length > 300) this.readingList.length = 300;
    this._saveJson(this.readingListFile, this.readingList);
    return item;
  }

  toggleReadingItemRead(id) {
    const item = this.readingList.find((r) => r.id === id);
    if (!item) return false;
    item.read = !item.read;
    this._saveJson(this.readingListFile, this.readingList);
    return true;
  }

  deleteReadingItem(id) {
    this.readingList = this.readingList.filter((r) => r.id !== id);
    this._saveJson(this.readingListFile, this.readingList);
  }

  // ==========================================
  // 隨身筆記 (Browser Notes)
  // ==========================================
  _loadNotes() {
    const raw = this._loadJson(this.notesFile, { content: '', updatedAt: 0 });
    return {
      content: typeof raw.content === 'string' ? raw.content : '',
      updatedAt: Number(raw.updatedAt) || 0
    };
  }

  getNotes() {
    return this.notes;
  }

  saveNotes(content) {
    this.notes = {
      content: typeof content === 'string' ? content.slice(0, 200000) : '',
      updatedAt: Date.now()
    };
    this._saveJson(this.notesFile, this.notes);
    return this.notes;
  }

  appendNoteSnippet(text, sourceTitle = '', sourceUrl = '') {
    const clean = String(text || '').trim();
    if (!clean) return this.notes;
    const stamp = new Date().toLocaleString('zh-TW', { hour12: false });
    const header = sourceUrl ? `[${sourceTitle || sourceUrl}](${sourceUrl}) · ${stamp}` : stamp;
    const block = `> ${clean.replace(/\r?\n/g, '\n> ')}\n— ${header}\n`;
    const cur = this.notes.content || '';
    const sep = cur && !cur.endsWith('\n\n') ? (cur.endsWith('\n') ? '\n' : '\n\n') : '';
    return this.saveNotes(`${cur}${sep}${block}`);
  }

  // ==========================================
  // 視窗位置與上次分頁工作階段 (Window State & Session)
  // ==========================================
  getWindowState() {
    const raw = this._loadJson(this.windowStateFile, null);
    if (!raw || typeof raw !== 'object') return null;
    return {
      x: Number.isFinite(raw.x) ? raw.x : undefined,
      y: Number.isFinite(raw.y) ? raw.y : undefined,
      width: Number.isFinite(raw.width) && raw.width >= 780 ? raw.width : 1320,
      height: Number.isFinite(raw.height) && raw.height >= 500 ? raw.height : 840,
      isMaximized: Boolean(raw.isMaximized)
    };
  }

  saveWindowState(state) {
    if (!state || typeof state !== 'object') return;
    this._saveJson(this.windowStateFile, {
      x: state.x,
      y: state.y,
      width: state.width,
      height: state.height,
      isMaximized: Boolean(state.isMaximized)
    });
  }

  getLastSession() {
    const raw = this._loadJson(this.sessionFile, null);
    if (!raw || !Array.isArray(raw.tabs)) return null;
    const tabs = raw.tabs
      .filter((t) => t && typeof t.url === 'string' && t.url.trim())
      .map((t) => ({ url: t.url.trim(), pinned: Boolean(t.pinned) }));
    if (tabs.length === 0) return null;
    const activeIndex = clampNumber(raw.activeIndex, 0, tabs.length - 1, 0);
    return { tabs, activeIndex };
  }

  saveSession(tabsList, activeIndex = 0) {
    if (!Array.isArray(tabsList) || tabsList.length === 0) return;
    const clean = tabsList
      .filter((t) => t && typeof t.url === 'string' && t.url.trim())
      .slice(0, 50)
      .map((t) => ({ url: t.url.trim(), pinned: Boolean(t.pinned) }));
    if (clean.length === 0) return;
    this._saveJson(this.sessionFile, {
      tabs: clean,
      activeIndex: clampNumber(activeIndex, 0, clean.length - 1, 0),
      savedAt: Date.now()
    });
  }

  // ==========================================
  // 設定 (Settings & Theme)
  // ==========================================
  _defaultSettings() {
    return {
      theme: 'dark', // 'system' | 'dark' | 'light'
      themePreset: 'chrome-blue',
      accentColor: '',
      ntpBgType: 'default', // 'default' | 'solid' | 'gradient' | 'image'
      ntpBgValue: '',
      ntpBgDim: 25, // 0 ~ 70 (%)
      ntpBgBlur: 0, // 0 ~ 16 (px)
      ntpShowShortcuts: true,
      ntpShowClock: true,
      searchEngine: 'google',
      homeUrl: 'https://www.google.com',
      startupMode: 'newtab', // 'newtab' | 'home' | 'restore'
      showBookmarksBar: true,
      tabBarPosition: 'top', // 'top' | 'bottom'
      bookmarksBarPosition: 'top', // 'top' | 'bottom'
      showStatusBar: true,
      sidePanelWidth: 360,
      openLinksNextToActive: true,
      searchSuggestions: true,
      toolbarButtons: { ...DEFAULT_TOOLBAR_BUTTONS },
      hostZoomLevels: {},
      httpsFirst: false,
      doNotTrack: true,
      downloadDir: ''
    };
  }

  _loadSettings() {
    const defaults = this._defaultSettings();
    const saved = this._loadJson(this.settingsFile, null);
    if (!saved || typeof saved !== 'object') {
      this._saveJson(this.settingsFile, defaults);
      return defaults;
    }

    const theme = THEME_MODES.includes(saved.theme) ? saved.theme : 'dark';
    const themePreset = normalizeThemePreset(saved.themePreset);
    const ntpBgType = NTP_BG_TYPES.includes(saved.ntpBgType)
      ? saved.ntpBgType
      : NTP_BG_TYPES.includes(saved.newTabBgType)
        ? saved.newTabBgType
        : 'default';
    const ntpBgValue = typeof saved.ntpBgValue === 'string'
      ? saved.ntpBgValue
      : typeof saved.newTabBgValue === 'string'
        ? saved.newTabBgValue
        : '';

    const normalized = {
      ...defaults,
      theme,
      themePreset,
      accentColor: typeof saved.accentColor === 'string' && HEX_COLOR_RE.test(saved.accentColor) ? saved.accentColor : '',
      ntpBgType,
      ntpBgValue,
      ntpBgDim: normalizeDimPercent(saved.ntpBgDim ?? saved.newTabBgDim, defaults.ntpBgDim),
      ntpBgBlur: clampNumber(saved.ntpBgBlur ?? saved.newTabBgBlur, 0, 16, defaults.ntpBgBlur),
      ntpShowShortcuts: typeof saved.ntpShowShortcuts === 'boolean'
        ? saved.ntpShowShortcuts
        : typeof saved.showShortcuts === 'boolean'
          ? saved.showShortcuts
          : true,
      ntpShowClock: typeof saved.ntpShowClock === 'boolean' ? saved.ntpShowClock : true,
      searchEngine: SEARCH_ENGINES[saved.searchEngine] ? saved.searchEngine : 'google',
      homeUrl: typeof saved.homeUrl === 'string' && saved.homeUrl.trim() ? saved.homeUrl.trim() : defaults.homeUrl,
      startupMode: STARTUP_MODES.includes(saved.startupMode) ? saved.startupMode : 'newtab',
      showBookmarksBar: typeof saved.showBookmarksBar === 'boolean' ? saved.showBookmarksBar : true,
      tabBarPosition: saved.tabBarPosition === 'bottom' ? 'bottom' : 'top',
      bookmarksBarPosition: saved.bookmarksBarPosition === 'bottom' ? 'bottom' : 'top',
      showStatusBar: typeof saved.showStatusBar === 'boolean' ? saved.showStatusBar : true,
      sidePanelWidth: clampNumber(saved.sidePanelWidth, 280, 640, 360),
      openLinksNextToActive: typeof saved.openLinksNextToActive === 'boolean' ? saved.openLinksNextToActive : true,
      searchSuggestions: typeof saved.searchSuggestions === 'boolean' ? saved.searchSuggestions : true,
      toolbarButtons: normalizeToolbarButtons(saved.toolbarButtons),
      hostZoomLevels: normalizeHostZoomLevels(saved.hostZoomLevels),
      httpsFirst: typeof saved.httpsFirst === 'boolean' ? saved.httpsFirst : false,
      doNotTrack: typeof saved.doNotTrack === 'boolean' ? saved.doNotTrack : true,
      downloadDir: typeof saved.downloadDir === 'string' ? saved.downloadDir.trim() : ''
    };

    if (
      saved.themePreset !== normalized.themePreset ||
      saved.ntpShowClock === undefined ||
      saved.showStatusBar === undefined
    ) {
      this._saveJson(this.settingsFile, normalized);
    }
    return normalized;
  }

  _getWallpaperFileName() {
    if (this.settings.ntpBgType !== 'image' || !this.settings.ntpBgValue) return '';
    if (/^data:image\//i.test(this.settings.ntpBgValue)) return '';
    const safeName = path.basename(this.settings.ntpBgValue);
    const fullPath = path.join(this.wallpapersDir, safeName);
    return fs.existsSync(fullPath) ? safeName : '';
  }

  getSettings() {
    const wpName = this._getWallpaperFileName();
    const isDataUrl = this.settings.ntpBgType === 'image' && /^data:image\//i.test(this.settings.ntpBgValue || '');
    const isBuiltin = this.settings.ntpBgType === 'builtin' && BUILTIN_WALLPAPER_IDS.has(this.settings.ntpBgValue);
    const ntpBgImageUrl = isBuiltin
      ? `portolan-asset://builtin/${encodeURIComponent(this.settings.ntpBgValue)}.svg`
      : wpName
        ? `portolan-asset://wallpaper/${encodeURIComponent(wpName)}`
        : isDataUrl
          ? this.settings.ntpBgValue
          : '';

    return {
      ...this.settings,
      ntpBgImageUrl,
      builtinWallpapers: BUILTIN_WALLPAPERS,
      effectiveDownloadDir: this.getDownloadDir(),
      defaultDownloadDir: this.defaultDownloadDir,
      searchEngines: SEARCH_ENGINES
    };
  }

  getDownloadDir() {
    const custom = (this.settings.downloadDir || '').trim();
    if (custom) {
      try {
        fs.mkdirSync(custom, { recursive: true });
        return custom;
      } catch (err) {
        console.warn(`自訂下載目錄不可用 (${custom})，回退至預設攜帶目錄:`, err.message);
      }
    }
    fs.mkdirSync(this.defaultDownloadDir, { recursive: true });
    return this.defaultDownloadDir;
  }

  getSearchUrl(query) {
    const engine = SEARCH_ENGINES[this.settings.searchEngine] || SEARCH_ENGINES.google;
    return engine.url.replace('%s', encodeURIComponent(query));
  }

  updateSettings(patch) {
    if (!patch || typeof patch !== 'object') return this.getSettings();

    if (THEME_MODES.includes(patch.theme)) {
      this.settings.theme = patch.theme;
    } else if (THEME_MODES.includes(patch.themeMode)) {
      this.settings.theme = patch.themeMode;
    }

    if (typeof patch.themePreset === 'string') {
      this.settings.themePreset = normalizeThemePreset(patch.themePreset);
    }

    if (typeof patch.accentColor === 'string') {
      const val = patch.accentColor.trim();
      this.settings.accentColor = HEX_COLOR_RE.test(val) ? val : '';
    }

    const bgType = patch.ntpBgType ?? patch.newTabBgType;
    if (NTP_BG_TYPES.includes(bgType)) {
      this.settings.ntpBgType = bgType;
    }

    const bgValue = patch.ntpBgValue !== undefined ? patch.ntpBgValue : patch.newTabBgValue;
    if (typeof bgValue === 'string') {
      this.settings.ntpBgValue = bgValue.trim();
    }

    const bgDim = patch.ntpBgDim !== undefined ? patch.ntpBgDim : patch.newTabBgDim;
    if (bgDim !== undefined) {
      this.settings.ntpBgDim = normalizeDimPercent(bgDim, this.settings.ntpBgDim);
    }

    const bgBlur = patch.ntpBgBlur !== undefined ? patch.ntpBgBlur : patch.newTabBgBlur;
    if (bgBlur !== undefined) {
      this.settings.ntpBgBlur = clampNumber(bgBlur, 0, 16, this.settings.ntpBgBlur);
    }

    const showShortcuts = patch.ntpShowShortcuts !== undefined ? patch.ntpShowShortcuts : patch.showShortcuts;
    if (typeof showShortcuts === 'boolean') {
      this.settings.ntpShowShortcuts = showShortcuts;
    }

    if (typeof patch.ntpShowClock === 'boolean') {
      this.settings.ntpShowClock = patch.ntpShowClock;
    }

    if (patch.searchEngine && SEARCH_ENGINES[patch.searchEngine]) {
      this.settings.searchEngine = patch.searchEngine;
    }
    if (typeof patch.homeUrl === 'string' && patch.homeUrl.trim()) {
      this.settings.homeUrl = normalizeBookmarkUrl(patch.homeUrl);
    }
    if (STARTUP_MODES.includes(patch.startupMode)) {
      this.settings.startupMode = patch.startupMode;
    }
    if (typeof patch.showBookmarksBar === 'boolean') {
      this.settings.showBookmarksBar = patch.showBookmarksBar;
    }
    if (patch.tabBarPosition === 'top' || patch.tabBarPosition === 'bottom') {
      this.settings.tabBarPosition = patch.tabBarPosition;
    }
    if (patch.bookmarksBarPosition === 'top' || patch.bookmarksBarPosition === 'bottom') {
      this.settings.bookmarksBarPosition = patch.bookmarksBarPosition;
    }
    if (typeof patch.showStatusBar === 'boolean') {
      this.settings.showStatusBar = patch.showStatusBar;
    }
    if (patch.sidePanelWidth !== undefined) {
      this.settings.sidePanelWidth = clampNumber(patch.sidePanelWidth, 280, 640, this.settings.sidePanelWidth || 360);
    }
    if (typeof patch.openLinksNextToActive === 'boolean') {
      this.settings.openLinksNextToActive = patch.openLinksNextToActive;
    }
    if (typeof patch.searchSuggestions === 'boolean') {
      this.settings.searchSuggestions = patch.searchSuggestions;
    }
    if (patch.toolbarButtons && typeof patch.toolbarButtons === 'object') {
      this.settings.toolbarButtons = normalizeToolbarButtons({
        ...this.settings.toolbarButtons,
        ...patch.toolbarButtons
      });
    }
    if (patch.hostZoomLevels && typeof patch.hostZoomLevels === 'object') {
      this.settings.hostZoomLevels = normalizeHostZoomLevels(patch.hostZoomLevels);
    }
    if (typeof patch.httpsFirst === 'boolean') {
      this.settings.httpsFirst = patch.httpsFirst;
    }
    if (typeof patch.doNotTrack === 'boolean') {
      this.settings.doNotTrack = patch.doNotTrack;
    }
    if (typeof patch.downloadDir === 'string') {
      this.settings.downloadDir = patch.downloadDir.trim();
    }

    this._saveJson(this.settingsFile, this.settings);
    return this.getSettings();
  }

  saveWallpaper(sourceFilePath) {
    if (!sourceFilePath || !fs.existsSync(sourceFilePath)) {
      throw new Error('找不到所選圖片檔案');
    }
    const ext = (path.extname(sourceFilePath) || '.png').toLowerCase();
    const allowed = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif'];
    if (!allowed.includes(ext)) {
      throw new Error('不支援的圖片格式');
    }

    fs.mkdirSync(this.wallpapersDir, { recursive: true });
    const fileName = `bg_${Date.now()}${ext}`;
    const destPath = path.join(this.wallpapersDir, fileName);
    fs.copyFileSync(sourceFilePath, destPath);

    try {
      for (const f of fs.readdirSync(this.wallpapersDir)) {
        if (f !== fileName) {
          fs.unlinkSync(path.join(this.wallpapersDir, f));
        }
      }
    } catch {}

    this.settings.ntpBgType = 'image';
    this.settings.ntpBgValue = fileName;
    this._saveJson(this.settingsFile, this.settings);
    return this.getSettings();
  }

  clearWallpaper() {
    try {
      if (fs.existsSync(this.wallpapersDir)) {
        for (const f of fs.readdirSync(this.wallpapersDir)) {
          fs.unlinkSync(path.join(this.wallpapersDir, f));
        }
      }
    } catch {}
    if (this.settings.ntpBgType === 'image') {
      this.settings.ntpBgType = 'default';
      this.settings.ntpBgValue = '';
      this._saveJson(this.settingsFile, this.settings);
    }
    return this.getSettings();
  }

  // ==========================================
  // 書籤與書籤群組 / 資料夾 (Bookmarks & Folders CRUD + Chrome HTML 階層匯入/匯出)
  // ==========================================
  _loadBookmarks() {
    const raw = this._loadJson(this.bookmarksFile, null);
    if (!Array.isArray(raw)) {
      const defaults = [
        { id: makeId('bm'), type: 'bookmark', title: 'Google', url: 'https://www.google.com', favicon: '', parentId: '', createdAt: Date.now() },
        { id: makeId('bm'), type: 'bookmark', title: 'GitHub', url: 'https://github.com', favicon: '', createdAt: Date.now() },
        { id: makeId('bm'), type: 'bookmark', title: 'YouTube', url: 'https://www.youtube.com', favicon: '', createdAt: Date.now() }
      ];
      this._saveJson(this.bookmarksFile, defaults);
      return defaults;
    }
    let migrated = false;
    const list = raw
      .filter((b) => {
        if (!b || typeof b !== 'object') return false;
        if (b.type === 'folder') return typeof b.title === 'string' && b.title.trim();
        return typeof b.url === 'string' && b.url.trim();
      })
      .map((b) => {
        const isFolder = b.type === 'folder';
        if (!b.id || !b.type || b.parentId === undefined) migrated = true;
        if (isFolder) {
          return {
            id: b.id || makeId('fld'),
            type: 'folder',
            title: b.title.trim(),
            parentId: typeof b.parentId === 'string' ? b.parentId : '',
            createdAt: b.createdAt || Date.now()
          };
        }
        return {
          id: b.id || makeId('bm'),
          type: 'bookmark',
          title: (b.title || b.url).trim(),
          url: b.url.trim(),
          favicon: typeof b.favicon === 'string' ? b.favicon : '',
          parentId: typeof b.parentId === 'string' ? b.parentId : '',
          createdAt: b.createdAt || Date.now()
        };
      });

    // 清理指向不存在資料夾的孤兒 parentId
    const folderIds = new Set(list.filter((x) => x.type === 'folder').map((x) => x.id));
    for (const item of list) {
      if (item.parentId && !folderIds.has(item.parentId)) {
        item.parentId = '';
        migrated = true;
      }
    }

    if (migrated) this._saveJson(this.bookmarksFile, list);
    return list;
  }

  getBookmarks() {
    return this.bookmarks;
  }

  getFolders() {
    return this.bookmarks.filter((b) => b.type === 'folder');
  }

  getFolderBookmarksRecursive(folderId) {
    const result = [];
    const visit = (pid) => {
      for (const item of this.bookmarks) {
        if ((item.parentId || '') !== pid) continue;
        if (item.type === 'folder') visit(item.id);
        else if (item.url) result.push(item);
      }
    };
    visit(folderId);
    return result;
  }

  _isDescendantFolder(folderId, possibleDescendantId) {
    if (!folderId || !possibleDescendantId) return false;
    if (folderId === possibleDescendantId) return true;
    let cur = this.bookmarks.find((b) => b.id === possibleDescendantId && b.type === 'folder');
    let guard = 0;
    while (cur && cur.parentId && guard++ < 50) {
      if (cur.parentId === folderId) return true;
      cur = this.bookmarks.find((b) => b.id === cur.parentId && b.type === 'folder');
    }
    return false;
  }

  isBookmarked(url) {
    return this.bookmarks.some((b) => b.type !== 'folder' && b.url === url);
  }

  addFolder({ title, parentId = '' }) {
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) throw new Error('請輸入資料夾（群組）名稱');
    const validParent =
      parentId && this.bookmarks.some((b) => b.id === parentId && b.type === 'folder') ? parentId : '';
    const folder = {
      id: makeId('fld'),
      type: 'folder',
      title: cleanTitle,
      parentId: validParent,
      createdAt: Date.now()
    };
    this.bookmarks.push(folder);
    this._saveJson(this.bookmarksFile, this.bookmarks);
    return folder;
  }

  addBookmark({ title, url, favicon = '', parentId = '' }) {
    const cleanUrl = normalizeBookmarkUrl(url);
    if (!cleanUrl) throw new Error('請輸入有效網址');
    const validParent =
      parentId && this.bookmarks.some((b) => b.id === parentId && b.type === 'folder') ? parentId : '';
    const item = {
      id: makeId('bm'),
      type: 'bookmark',
      title: (title || cleanUrl).trim(),
      url: cleanUrl,
      favicon: typeof favicon === 'string' ? favicon : '',
      parentId: validParent,
      createdAt: Date.now()
    };
    this.bookmarks.push(item);
    this._saveJson(this.bookmarksFile, this.bookmarks);
    return item;
  }

  updateBookmark(id, { title, url, parentId }) {
    const bm = this.bookmarks.find((b) => b.id === id);
    if (!bm) throw new Error('找不到指定項目');
    if (typeof title === 'string' && title.trim()) bm.title = title.trim();
    if (bm.type !== 'folder' && typeof url === 'string' && url.trim()) {
      bm.url = normalizeBookmarkUrl(url);
    }
    if (typeof parentId === 'string') {
      const targetParent =
        parentId && this.bookmarks.some((b) => b.id === parentId && b.type === 'folder') ? parentId : '';
      if (bm.type === 'folder' && targetParent && this._isDescendantFolder(bm.id, targetParent)) {
        throw new Error('無法將資料夾移入自身或子資料夾');
      }
      bm.parentId = targetParent;
    }
    this._saveJson(this.bookmarksFile, this.bookmarks);
    return bm;
  }

  moveBookmarkToFolder(id, targetFolderId = '') {
    return this.updateBookmark(id, { parentId: targetFolderId || '' });
  }

  // 自由拖曳調整書籤／資料夾排列順序（支援插入在目標之前、之後，或移動至同層末尾）
  reorderBookmark(draggedId, targetId, insertAfter = false) {
    if (!draggedId) return false;
    const draggedIdx = this.bookmarks.findIndex((b) => b.id === draggedId);
    if (draggedIdx < 0) return false;
    const dragged = this.bookmarks[draggedIdx];

    // 若未指定 targetId，移至同層最末尾
    if (!targetId) {
      const [moved] = this.bookmarks.splice(draggedIdx, 1);
      this.bookmarks.push(moved);
      this._saveJson(this.bookmarksFile, this.bookmarks);
      return true;
    }

    if (draggedId === targetId) return false;
    const target = this.bookmarks.find((b) => b.id === targetId);
    if (!target) return false;

    const targetParent = target.parentId || '';
    if (dragged.type === 'folder' && targetParent && this._isDescendantFolder(dragged.id, targetParent)) {
      return false;
    }

    const [moved] = this.bookmarks.splice(draggedIdx, 1);
    moved.parentId = targetParent;
    let newTargetIdx = this.bookmarks.findIndex((b) => b.id === targetId);
    if (newTargetIdx < 0) {
      this.bookmarks.push(moved);
    } else {
      if (insertAfter) newTargetIdx += 1;
      this.bookmarks.splice(newTargetIdx, 0, moved);
    }
    this._saveJson(this.bookmarksFile, this.bookmarks);
    return true;
  }

  // 將書籤 A 拖曳至書籤 B 上：自動在 B 的位置建立新資料夾並同時收入 B 與 A
  groupBookmarksIntoNewFolder(draggedId, targetId) {
    if (!draggedId || !targetId || draggedId === targetId) {
      throw new Error('無效的合併項目');
    }
    const dragged = this.bookmarks.find((b) => b.id === draggedId);
    const target = this.bookmarks.find((b) => b.id === targetId);
    if (!dragged || !target) throw new Error('找不到指定書籤');
    if (target.type === 'folder') {
      return { folder: target, item: this.moveBookmarkToFolder(draggedId, target.id), created: false };
    }
    if (dragged.type === 'folder') {
      throw new Error('請將書籤拖曳到另一個書籤或資料夾上');
    }

    const parentId = target.parentId || '';
    const existingNames = new Set(
      this.bookmarks
        .filter((b) => b.type === 'folder' && (b.parentId || '') === parentId)
        .map((b) => b.title)
    );
    let folderName = '新資料夾';
    let num = 2;
    while (existingNames.has(folderName)) {
      folderName = `新資料夾 ${num++}`;
    }

    const folder = {
      id: makeId('fld'),
      type: 'folder',
      title: folderName,
      parentId,
      createdAt: Date.now()
    };

    const targetIdx = this.bookmarks.indexOf(target);
    this.bookmarks.splice(targetIdx, 0, folder);
    target.parentId = folder.id;
    dragged.parentId = folder.id;

    this._saveJson(this.bookmarksFile, this.bookmarks);
    return { folder, created: true };
  }

  moveBookmark(id, direction) {
    const item = this.bookmarks.find((b) => b.id === id);
    if (!item) return false;
    const pid = item.parentId || '';
    const siblingIndices = [];
    this.bookmarks.forEach((b, idx) => {
      if ((b.parentId || '') === pid) siblingIndices.push(idx);
    });
    const posInSiblings = siblingIndices.indexOf(this.bookmarks.indexOf(item));
    const targetPos = posInSiblings + (direction < 0 ? -1 : 1);
    if (targetPos < 0 || targetPos >= siblingIndices.length) return false;

    const fromIdx = siblingIndices[posInSiblings];
    const toIdx = siblingIndices[targetPos];
    const tmp = this.bookmarks[fromIdx];
    this.bookmarks[fromIdx] = this.bookmarks[toIdx];
    this.bookmarks[toIdx] = tmp;
    this._saveJson(this.bookmarksFile, this.bookmarks);
    return true;
  }

  deleteBookmark(id) {
    const target = this.bookmarks.find((b) => b.id === id);
    if (!target) return false;
    const toRemove = new Set([id]);
    if (target.type === 'folder') {
      let added = true;
      while (added) {
        added = false;
        for (const item of this.bookmarks) {
          if (item.parentId && toRemove.has(item.parentId) && !toRemove.has(item.id)) {
            toRemove.add(item.id);
            added = true;
          }
        }
      }
    }
    this.bookmarks = this.bookmarks.filter((b) => !toRemove.has(b.id));
    this._saveJson(this.bookmarksFile, this.bookmarks);
    return true;
  }

  toggleBookmarkByUrl(title, url, favicon = '') {
    const existing = this.bookmarks.find((b) => b.type !== 'folder' && b.url === url);
    if (existing) {
      this.deleteBookmark(existing.id);
      return false;
    }
    this.addBookmark({ title, url, favicon, parentId: '' });
    return true;
  }

  updateBookmarkFavicon(url, origin, favicon) {
    let changed = false;
    for (const bm of this.bookmarks) {
      if (bm.type === 'folder' || !bm.url) continue;
      let bmOrigin = '';
      try {
        bmOrigin = new URL(bm.url).origin;
      } catch {}
      if (bm.url === url || (origin && bmOrigin === origin && !bm.favicon)) {
        if (bm.favicon !== favicon) {
          bm.favicon = favicon;
          changed = true;
        }
      }
    }
    if (changed) this._saveJson(this.bookmarksFile, this.bookmarks);
  }

  importBookmarksFromHtml(htmlText) {
    const existingKeys = new Set(
      this.bookmarks.filter((b) => b.type !== 'folder').map((b) => `${b.parentId || ''}|${b.url}`)
    );
    const tokenRe = /<(\/?)(dl|h3|a)\b([^>]*)>([\s\S]*?)(?=<\/?(?:dl|h3|a|dt|p)\b|$)/gi;
    const folderStack = [''];
    let pendingFolderTitle = null;
    let imported = 0;
    let foldersImported = 0;
    let skipped = 0;

    let match;
    while ((match = tokenRe.exec(htmlText)) !== null) {
      const isClose = match[1] === '/';
      const tag = match[2].toLowerCase();
      const attrs = match[3] || '';
      const inner = match[4] || '';

      if (tag === 'h3' && !isClose) {
        const title = decodeHtml(inner.replace(/<[^>]+>/g, '').trim());
        const isToolbarRoot = /PERSONAL_TOOLBAR_FOLDER\s*=\s*["']true["']/i.test(attrs) || title === '書籤列' || title === 'Bookmarks bar';
        pendingFolderTitle = isToolbarRoot ? '' : (title || '已匯入資料夾');
      } else if (tag === 'dl' && !isClose) {
        if (pendingFolderTitle !== null) {
          if (pendingFolderTitle === '') {
            folderStack.push('');
          } else {
            const parentId = folderStack[folderStack.length - 1] || '';
            let existingFolder = this.bookmarks.find(
              (b) => b.type === 'folder' && (b.parentId || '') === parentId && b.title === pendingFolderTitle
            );
            if (!existingFolder) {
              existingFolder = {
                id: makeId('fld'),
                type: 'folder',
                title: pendingFolderTitle,
                parentId,
                createdAt: Date.now()
              };
              this.bookmarks.push(existingFolder);
              foldersImported += 1;
            }
            folderStack.push(existingFolder.id);
          }
          pendingFolderTitle = null;
        } else {
          folderStack.push(folderStack[folderStack.length - 1] || '');
        }
      } else if (tag === 'dl' && isClose) {
        if (folderStack.length > 1) folderStack.pop();
      } else if (tag === 'a' && !isClose) {
        const rawTitle = decodeHtml(inner.replace(/<[^>]+>/g, '').trim());
        const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
        const iconMatch = attrs.match(/\bicon\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
        const url = decodeHtml((hrefMatch && (hrefMatch[1] || hrefMatch[2])) || '').trim();
        if (!/^(https?|file|chrome|portolan):\/\//i.test(url)) continue;

        const parentId = folderStack[folderStack.length - 1] || '';
        const dedupKey = `${parentId}|${url}`;
        if (existingKeys.has(dedupKey)) {
          skipped += 1;
          continue;
        }
        const rawIcon = (iconMatch && (iconMatch[1] || iconMatch[2])) || '';
        const favicon = /^data:image\//i.test(rawIcon) ? rawIcon : '';
        this.bookmarks.push({
          id: makeId('bm'),
          type: 'bookmark',
          title: rawTitle || url,
          url,
          favicon,
          parentId,
          createdAt: Date.now()
        });
        existingKeys.add(dedupKey);
        imported += 1;
      }
    }

    if (imported > 0 || foldersImported > 0) this._saveJson(this.bookmarksFile, this.bookmarks);
    return { imported, foldersImported, skipped };
  }

  exportBookmarksToHtml() {
    const lines = [
      '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
      '<!-- Exported by Portolan Browser -->',
      '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
      '<TITLE>Bookmarks</TITLE>',
      '<H1>Bookmarks</H1>',
      '<DL><p>',
      '    <DT><H3 PERSONAL_TOOLBAR_FOLDER="true">書籤列</H3>',
      '    <DL><p>'
    ];

    const writeChildren = (parentId, indent) => {
      for (const item of this.bookmarks) {
        if ((item.parentId || '') !== parentId) continue;
        const addDate = Math.floor((item.createdAt || Date.now()) / 1000);
        if (item.type === 'folder') {
          lines.push(`${indent}<DT><H3 ADD_DATE="${addDate}">${escapeHtml(item.title)}</H3>`);
          lines.push(`${indent}<DL><p>`);
          writeChildren(item.id, indent + '    ');
          lines.push(`${indent}</DL><p>`);
        } else {
          const iconAttr = item.favicon && /^data:image\//i.test(item.favicon)
            ? ` ICON="${escapeHtml(item.favicon)}"`
            : '';
          lines.push(
            `${indent}<DT><A HREF="${escapeHtml(item.url)}" ADD_DATE="${addDate}"${iconAttr}>${escapeHtml(item.title)}</A>`
          );
        }
      }
    };

    writeChildren('', '        ');
    lines.push('    </DL><p>', '</DL><p>');
    return lines.join('\n');
  }

  importBookmarksFromJson(jsonText) {
    const parsed = JSON.parse(jsonText);
    if (!Array.isArray(parsed)) throw new Error('JSON 格式錯誤，需為陣列');
    const existingUrls = new Set(this.bookmarks.filter((b) => b.type !== 'folder').map((b) => b.url));
    const idMap = new Map();
    let imported = 0;
    let skipped = 0;

    // 先匯入資料夾並映射 ID
    for (const item of parsed) {
      if (!item || item.type !== 'folder' || typeof item.title !== 'string') continue;
      const newId = makeId('fld');
      if (item.id) idMap.set(item.id, newId);
      this.bookmarks.push({
        id: newId,
        type: 'folder',
        title: item.title.trim() || '未命名資料夾',
        parentId: item.parentId && idMap.has(item.parentId) ? idMap.get(item.parentId) : '',
        createdAt: item.createdAt || Date.now()
      });
      imported += 1;
    }

    for (const item of parsed) {
      if (!item || item.type === 'folder' || typeof item.url !== 'string') continue;
      const url = normalizeBookmarkUrl(item.url);
      if (!/^(https?|file|chrome|portolan):\/\//i.test(url)) continue;
      if (existingUrls.has(url)) {
        skipped += 1;
        continue;
      }
      const mappedParent = item.parentId && idMap.has(item.parentId) ? idMap.get(item.parentId) : '';
      this.bookmarks.push({
        id: makeId('bm'),
        type: 'bookmark',
        title: (item.title || url).trim(),
        url,
        favicon: typeof item.favicon === 'string' ? item.favicon : '',
        parentId: mappedParent,
        createdAt: item.createdAt || Date.now()
      });
      existingUrls.add(url);
      imported += 1;
    }

    if (imported > 0) this._saveJson(this.bookmarksFile, this.bookmarks);
    return { imported, skipped };
  }

  // ==========================================
  // 瀏覽紀錄 (History)
  // ==========================================
  _loadHistory() {
    const raw = this._loadJson(this.historyFile, []);
    return Array.isArray(raw) ? raw : [];
  }

  getHostZoom(host) {
    if (!host) return 1;
    const map = this.settings.hostZoomLevels || {};
    const z = Number(map[String(host).toLowerCase()]);
    return Number.isFinite(z) && z >= 0.25 && z <= 5 ? z : 1;
  }

  setHostZoom(host, zoomFactor) {
    if (!host) return;
    const key = String(host).toLowerCase();
    const map = { ...(this.settings.hostZoomLevels || {}) };
    const z = Number(zoomFactor);
    if (!Number.isFinite(z) || Math.abs(z - 1) <= 0.005) {
      if (map[key] === undefined) return;
      delete map[key];
    } else {
      map[key] = Number(Math.min(5, Math.max(0.25, z)).toFixed(2));
    }
    this.settings.hostZoomLevels = normalizeHostZoomLevels(map);
    this._saveJson(this.settingsFile, this.settings);
  }

  searchLocalSuggestions(query = '', limit = 7) {
    const q = String(query || '').trim().toLowerCase();
    const folderMap = new Map(
      this.bookmarks.filter((b) => b.type === 'folder').map((f) => [f.id, f.title])
    );
    const seenUrls = new Set();
    const scored = [];

    const scoreEntry = (title, url, baseBoost) => {
      const cleanUrl = String(url || '');
      const urlNoProto = cleanUrl.replace(/^https?:\/\/(www\.)?/i, '').toLowerCase();
      const tLower = String(title || '').toLowerCase();
      if (!q) return baseBoost;
      let s = 0;
      if (urlNoProto.startsWith(q)) s = 120;
      else if (tLower.startsWith(q)) s = 105;
      else if (urlNoProto.includes('.' + q) || urlNoProto.includes('/' + q)) s = 88;
      else if (tLower.includes(q)) s = 76;
      else if (urlNoProto.includes(q)) s = 62;
      return s > 0 ? s + baseBoost : 0;
    };

    for (const bm of this.bookmarks) {
      if (bm.type === 'folder' || !bm.url) continue;
      const sc = scoreEntry(bm.title, bm.url, 18);
      if (sc <= 0) continue;
      const normKey = bm.url.replace(/\/$/, '').toLowerCase();
      if (seenUrls.has(normKey)) continue;
      seenUrls.add(normKey);
      scored.push({
        score: sc,
        kind: 'bookmark',
        title: bm.title || bm.url,
        subtitle: bm.url,
        url: bm.url,
        favicon: bm.favicon || '',
        icon: 'star',
        badge: bm.parentId && folderMap.has(bm.parentId) ? `書籤 · ${folderMap.get(bm.parentId)}` : '書籤'
      });
    }

    const maxHistoryScan = Math.min(this.history.length, 400);
    for (let i = 0; i < maxHistoryScan; i++) {
      const h = this.history[i];
      if (!h || !h.url) continue;
      const recencyBoost = Math.max(0, 12 - Math.floor(i / 15));
      const sc = scoreEntry(h.title, h.url, recencyBoost);
      if (sc <= 0) continue;
      const normKey = h.url.replace(/\/$/, '').toLowerCase();
      if (seenUrls.has(normKey)) continue;
      seenUrls.add(normKey);
      scored.push({
        score: sc,
        kind: 'history',
        historyId: h.id,
        title: h.title || h.url,
        subtitle: h.url,
        url: h.url,
        favicon: h.favicon || '',
        icon: 'history',
        badge: ''
      });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit);
  }

  getHistory(query = '', limit = 300) {
    const q = (query || '').trim().toLowerCase();
    const list = q
      ? this.history.filter(
          (h) =>
            (h.title || '').toLowerCase().includes(q) ||
            (h.url || '').toLowerCase().includes(q)
        )
      : this.history;
    return list.slice(0, limit);
  }

  recordVisit({ url, title = '', favicon = '' }) {
    if (!url || !/^https?:\/\//i.test(url)) return;
    const now = Date.now();
    const latest = this.history[0];
    if (latest && latest.url === url && now - latest.visitedAt < 30000) {
      if (title) latest.title = title;
      if (favicon) latest.favicon = favicon;
      latest.visitedAt = now;
    } else {
      this.history.unshift({
        id: makeId('his'),
        url,
        title: title || url,
        favicon,
        visitedAt: now
      });
      if (this.history.length > 2000) {
        this.history.length = 2000;
      }
    }
    this._scheduleHistorySave();
  }

  updateLatestHistoryMeta(url, { title, favicon }) {
    const target = this.history.find((h) => h.url === url);
    if (!target) return;
    let changed = false;
    if (title && target.title !== title) {
      target.title = title;
      changed = true;
    }
    if (favicon && target.favicon !== favicon) {
      target.favicon = favicon;
      changed = true;
    }
    if (changed) this._scheduleHistorySave();
  }

  deleteHistoryItem(id) {
    this.history = this.history.filter((h) => h.id !== id);
    this._historyDirty = false;
    this._saveJson(this.historyFile, this.history);
  }

  clearHistory() {
    this.history = [];
    this._historyDirty = false;
    this._saveJson(this.historyFile, this.history);
  }

  // ==========================================
  // 下載紀錄 (Downloads)
  // ==========================================
  _loadDownloads() {
    const raw = this._loadJson(this.downloadsFile, []);
    if (!Array.isArray(raw)) return [];
    let fixed = false;
    const cleaned = raw.map((d) => {
      if (d && d.state === 'progressing') {
        fixed = true;
        return { ...d, state: 'interrupted', isPaused: false };
      }
      return d;
    });
    if (fixed) this._saveJson(this.downloadsFile, cleaned);
    return cleaned;
  }

  getDownloads() {
    return this.downloads;
  }

  upsertDownload(record) {
    const idx = this.downloads.findIndex((d) => d.id === record.id);
    if (idx >= 0) {
      this.downloads[idx] = { ...this.downloads[idx], ...record };
    } else {
      this.downloads.unshift(record);
      if (this.downloads.length > 200) this.downloads.length = 200;
    }
    this._saveJson(this.downloadsFile, this.downloads);
  }

  removeDownloadRecord(id) {
    this.downloads = this.downloads.filter((d) => d.id !== id);
    this._saveJson(this.downloadsFile, this.downloads);
  }

  clearFinishedDownloads() {
    this.downloads = this.downloads.filter((d) => d.state === 'progressing');
    this._saveJson(this.downloadsFile, this.downloads);
  }

  // ==========================================
  // 雲端同步匯出／匯入 (GitHub Private Gist)
  // ==========================================
  exportForSync(activeSession = null) {
    return {
      bookmarks: this.bookmarks,
      session: activeSession || this.getLastSession(),
      settings: this.settings,
      readingList: this.readingList,
      notes: this.notes,
      permissions: this.permissions
    };
  }

  importFromSync(data, syncItems = {}) {
    if (!data || typeof data !== 'object') return;
    if (syncItems.bookmarks !== false && Array.isArray(data.bookmarks)) {
      this._saveJson(this.bookmarksFile, data.bookmarks);
      this.bookmarks = this._loadBookmarks();
    }
    if (syncItems.session !== false && data.session && Array.isArray(data.session.tabs)) {
      this.saveSession(data.session.tabs, data.session.activeIndex || 0);
    }
    if (syncItems.settings !== false && data.settings && typeof data.settings === 'object') {
      const patch = { ...data.settings };
      delete patch.downloadDir;
      this.updateSettings(patch);
    }
    if (syncItems.readingList !== false && Array.isArray(data.readingList)) {
      this.readingList = data.readingList;
      this._saveJson(this.readingListFile, this.readingList);
    }
    if (syncItems.notes !== false && data.notes && typeof data.notes.content === 'string') {
      this.saveNotes(data.notes.content);
    }
    if (syncItems.permissions !== false && data.permissions && typeof data.permissions === 'object') {
      this.permissions = data.permissions;
      this._saveJson(this.permissionsFile, this.permissions);
    }
  }
}

module.exports = {
  PortableStore,
  SEARCH_ENGINES,
  THEME_PRESETS,
  THEME_MODES,
  BUILTIN_WALLPAPERS,
  makeId
};
