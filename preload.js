const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('browserAPI', {
  platform: process.platform,
  init: () => ipcRenderer.invoke('browser:init'),
  newTab: (url, opts) => ipcRenderer.send('tab:new', url, opts),
  newIncognitoTab: (url) => ipcRenderer.send('tab:new-incognito', url),
  switchTab: (id) => ipcRenderer.send('tab:switch', id),
  closeTab: (id) => ipcRenderer.send('tab:close', id),
  reopenClosedTab: () => ipcRenderer.send('tab:reopen-closed'),
  reorderTab: (draggedId, targetId, insertAfter) => ipcRenderer.send('tab:reorder', draggedId, targetId, insertAfter),
  togglePinTab: (id) => ipcRenderer.send('tab:toggle-pin', id),
  toggleMuteTab: (id) => ipcRenderer.send('tab:toggle-mute', id),
  toggleTabGroup: (groupId) => ipcRenderer.send('tab:toggle-group', groupId),
  openTabGroupEditor: (groupId, pos) => ipcRenderer.send('overlay:open-tab-group-edit', groupId, pos),
  navigateTabById: (tabId, url) => ipcRenderer.send('tab:navigate-id', tabId, url),
  openInternalPage: (route, query) => ipcRenderer.send('page:open-internal', route, query),

  // 導覽與進階工具
  go: (url, openInNewTab = false) => ipcRenderer.send('nav:go', url, Boolean(openInNewTab)),
  back: (inNewTab = false) => ipcRenderer.send('nav:back', Boolean(inNewTab)),
  forward: (inNewTab = false) => ipcRenderer.send('nav:forward', Boolean(inNewTab)),
  reload: (ignoreCache = false, inNewTab = false) => ipcRenderer.send('nav:reload', Boolean(ignoreCache), Boolean(inNewTab)),
  home: (inNewTab = false) => ipcRenderer.send('nav:home', Boolean(inNewTab)),
  resetZoom: () => ipcRenderer.send('nav:zoom-reset'),
  zoomStep: (dir) => ipcRenderer.send('nav:zoom-step', dir),
  openZoomPopover: (pos) => ipcRenderer.send('overlay:open-zoom', pos),
  toggleDarkWeb: () => ipcRenderer.send('nav:toggle-dark-web'),
  toggleMobileMode: () => ipcRenderer.send('nav:toggle-mobile'),
  togglePiP: () => ipcRenderer.send('nav:pip'),
  translatePage: () => ipcRenderer.send('nav:translate-page'),
  screenshot: (mode) => ipcRenderer.send('nav:screenshot', mode),
  exportPdf: () => ipcRenderer.send('nav:pdf'),
  toggleDevTools: () => ipcRenderer.send('nav:devtools'),

  // 雙分頁並排分割檢視 (Split View)
  openSplitButtonAction: (pos) => ipcRenderer.send('split:toolbar-click', pos),
  setSplitRatio: (ratio) => ipcRenderer.send('split:set-ratio', ratio),
  closeSplitView: () => ipcRenderer.send('split:close'),
  swapSplitPanes: () => ipcRenderer.send('split:swap'),

  // Omnibox 自動完成與浮動彈出層 (Overlay)
  omniboxInput: (payload) => ipcRenderer.send('omnibox:input', payload),
  omniboxMoveSelection: (delta) => ipcRenderer.send('omnibox:move-selection', delta),
  omniboxAccept: (rawText, openInNewTab = false) => ipcRenderer.send('omnibox:accept', { rawText, openInNewTab }),
  omniboxClose: () => ipcRenderer.send('omnibox:close'),
  openCommandPalette: (subMode = '') => ipcRenderer.send('overlay:open-palette', subMode),
  openDownloadsPopover: (pos) => ipcRenderer.send('overlay:open-downloads', pos),
  dismissOverlay: () => ipcRenderer.send('overlay:dismiss-transient'),

  // 書籤與資料夾
  starBookmarkClick: (pos) => ipcRenderer.send('bookmarks:star-click', pos),
  toggleBookmark: () => ipcRenderer.send('bookmarks:toggle'),
  toggleBookmarksBar: () => ipcRenderer.send('bookmarks:toggle-bar'),
  addQuickBookmark: (data) => ipcRenderer.send('bookmarks:add-quick', data),
  addBookmarkFolder: (data) => ipcRenderer.invoke('bookmarks:add-folder', data),
  moveBookmarkToFolder: (id, targetFolderId) => ipcRenderer.invoke('bookmarks:move-to-folder', id, targetFolderId),
  reorderBookmark: (draggedId, targetId, insertAfter) => ipcRenderer.invoke('bookmarks:reorder', draggedId, targetId, insertAfter),
  groupBookmarksIntoFolder: (draggedId, targetId) => ipcRenderer.invoke('bookmarks:group-into-folder', draggedId, targetId),
  openBookmarkFolderAll: (folderId, incognito) => ipcRenderer.send('bookmarks:open-folder-all', folderId, incognito),

  // 瀏覽器內建權限提示條回應
  respondPermission: (decision, remember = true) => ipcRenderer.send('permission:respond', decision, remember),

  // 頁面內搜尋
  openFind: () => ipcRenderer.send('find:open'),
  findQuery: (q, matchCase = false) => ipcRenderer.send('find:query', q, Boolean(matchCase)),
  findNext: (forward) => ipcRenderer.send('find:next', forward),
  findClose: () => ipcRenderer.send('find:close'),

  // 原生選單與統一側邊欄
  openNavHistoryMenu: (pos) => ipcRenderer.send('menu:nav-history', pos),
  openToolbarContextMenu: (pos) => ipcRenderer.send('menu:toolbar-context', pos),
  openTabSearchMenu: (pos) => ipcRenderer.send('menu:tab-search', pos),
  openSiteInfoMenu: (pos) => ipcRenderer.send('menu:site-info', pos),
  openTabContextMenu: (tabId, pos) => ipcRenderer.send('menu:tab-context', tabId, pos),
  openTabGroupMenu: (groupId, pos) => ipcRenderer.send('menu:tab-group', groupId, pos),
  openBookmarkContextMenu: (bmId, pos) => ipcRenderer.send('menu:bookmark-context', bmId, pos),
  openBookmarkFolderMenu: (folderId, pos) => ipcRenderer.send('menu:bookmark-folder', folderId, pos),
  openBookmarkOverflowMenu: (overflowIds, pos) => ipcRenderer.send('menu:bookmark-overflow', overflowIds, pos),
  openBookmarksBarEmptyMenu: (pos) => ipcRenderer.send('menu:bookmarks-bar-empty', pos),
  openScreenshotMenu: (pos) => ipcRenderer.send('menu:screenshot', pos),
  openMainMenu: (pos) => ipcRenderer.send('menu:main', pos),
  openProfileMenu: (pos) => ipcRenderer.send('menu:profile', pos),
  togglePanel: (panelName) => ipcRenderer.send('panel:toggle', panelName),
  setSidePanelWidth: (width, persist = false) => ipcRenderer.send('panel:set-width', width, Boolean(persist)),

  // 閱讀清單、筆記、歷史與下載側邊欄操作
  addCurrentToReadingList: () => ipcRenderer.send('reading:add-current'),
  toggleReadingItem: (id) => ipcRenderer.send('reading:toggle', id),
  deleteReadingItem: (id) => ipcRenderer.send('reading:delete', id),
  deleteHistoryItem: (id) => ipcRenderer.invoke('history:delete', id),
  saveNotes: (content) => ipcRenderer.send('notes:save', content),
  downloadAction: (id, action) => ipcRenderer.invoke('downloads:action', id, action),

  // 擴充功能
  importCrx: () => ipcRenderer.invoke('ext:import-crx'),
  importFolder: () => ipcRenderer.invoke('ext:import-folder'),
  installFromWebStore: (inputOrId) => ipcRenderer.invoke('ext:install-cws', inputOrId),
  dismissWebStoreBar: (extId) => ipcRenderer.send('ext:dismiss-cws', extId),
  openChromeWebStore: () => ipcRenderer.send('ext:open-store'),
  setExtensionEnabled: (idOrKey, enabled) => ipcRenderer.invoke('ext:set-enabled', idOrKey, Boolean(enabled)),
  setExtensionPinned: (idOrKey, pinned) => ipcRenderer.invoke('ext:set-pinned', idOrKey, Boolean(pinned)),
  openExtensionPopup: (idOrKey, pos) => ipcRenderer.send('ext:open-popup', idOrKey, pos),
  openExtensionContextMenu: (idOrKey, pos) => ipcRenderer.send('menu:ext-context', idOrKey, pos),
  removeExtension: (id) => ipcRenderer.invoke('ext:remove', id),

  // 廣告攔截
  setAdblockEnabled: (enabled) => ipcRenderer.send('adblock:toggle', enabled),
  setAdblockCosmeticEnabled: (enabled) => ipcRenderer.send('adblock:toggle-cosmetic', enabled),
  setAdblockVideoCompat: (enabled) => ipcRenderer.send('adblock:toggle-video-compat', Boolean(enabled)),
  updateAdblockEngine: () => ipcRenderer.invoke('adblock:update-engine'),
  addAdblockDomain: (domain) => ipcRenderer.invoke('adblock:add-domain', domain),
  removeAdblockDomain: (domain) => ipcRenderer.send('adblock:remove-domain', domain),
  toggleAdblockWhitelist: (host, autoReload = true) => ipcRenderer.invoke('adblock:toggle-whitelist', host, Boolean(autoReload)),
  removeAdblockWhitelist: (domain) => ipcRenderer.send('adblock:remove-whitelist', domain),
  clearAdblockLogs: () => ipcRenderer.send('adblock:clear-logs'),

  // EditThisCookie 風格 Cookie 編輯器
  getActiveCookies: () => ipcRenderer.invoke('cookies:get-for-active'),
  saveCookie: (payload) => ipcRenderer.invoke('cookies:set', payload),
  deleteCookie: (cookie, opts) => ipcRenderer.invoke('cookies:delete-one', cookie, opts),
  deleteActiveCookiesAll: () => ipcRenderer.invoke('cookies:delete-active-all'),
  toggleCookieProtect: (cookie) => ipcRenderer.invoke('cookies:toggle-protect', cookie),
  unprotectCookieKey: (key) => ipcRenderer.invoke('cookies:unprotect-key', key),
  addBlockedCookieRule: (rule, useActiveSession = true) => ipcRenderer.invoke('cookies:block-add', rule, Boolean(useActiveSession)),
  removeBlockedCookieRule: (id) => ipcRenderer.invoke('cookies:block-remove', id),
  exportActiveCookiesJson: () => ipcRenderer.invoke('cookies:export-active-json'),
  exportCookiesFileJson: (opts) => ipcRenderer.invoke('cookies:export-file-json', opts),
  importCookiesJson: (payload) => ipcRenderer.invoke('cookies:import-json', payload),
  importCookiesFileJson: (opts) => ipcRenderer.invoke('cookies:import-file-json', opts),

  // GitHub 自動更新
  applyUpdate: () => ipcRenderer.invoke('updater:apply'),
  dismissUpdate: () => ipcRenderer.send('updater:dismiss'),

  onStateUpdate: (callback) => {
    ipcRenderer.on('browser:state', (_event, state) => callback(state));
  },
  onFocusOmnibox: (callback) => {
    ipcRenderer.on('ui:focus-omnibox', () => callback());
  },
  onOmniboxPreview: (callback) => {
    ipcRenderer.on('ui:omnibox-preview', (_event, text) => callback(text));
  },
  onHoverUrl: (callback) => {
    ipcRenderer.on('ui:hover-url', (_event, url) => callback(url));
  },
  onToast: (callback) => {
    ipcRenderer.on('ui:toast', (_event, payload) => callback(payload));
  }
});
