const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('browserAPI', {
  platform: process.platform,
  init: () => ipcRenderer.invoke('browser:init'),
  newTab: (url, opts) => ipcRenderer.send('tab:new', url, opts),
  newIncognitoTab: (url) => ipcRenderer.send('tab:new-incognito', url),
  switchTab: (id) => ipcRenderer.send('tab:switch', id),
  closeTab: (id) => ipcRenderer.send('tab:close', id),
  reorderTab: (draggedId, targetId, insertAfter) => ipcRenderer.send('tab:reorder', draggedId, targetId, insertAfter),
  togglePinTab: (id) => ipcRenderer.send('tab:toggle-pin', id),
  toggleMuteTab: (id) => ipcRenderer.send('tab:toggle-mute', id),
  toggleTabGroup: (groupId) => ipcRenderer.send('tab:toggle-group', groupId),
  navigateTabById: (tabId, url) => ipcRenderer.send('tab:navigate-id', tabId, url),
  openInternalPage: (route, query) => ipcRenderer.send('page:open-internal', route, query),

  go: (url) => ipcRenderer.send('nav:go', url),
  back: () => ipcRenderer.send('nav:back'),
  forward: () => ipcRenderer.send('nav:forward'),
  reload: () => ipcRenderer.send('nav:reload'),
  home: () => ipcRenderer.send('nav:home'),
  resetZoom: () => ipcRenderer.send('nav:zoom-reset'),
  toggleDarkWeb: () => ipcRenderer.send('nav:toggle-dark-web'),
  toggleMobileMode: () => ipcRenderer.send('nav:toggle-mobile'),
  screenshot: (mode) => ipcRenderer.send('nav:screenshot', mode),
  exportPdf: () => ipcRenderer.send('nav:pdf'),
  toggleDevTools: () => ipcRenderer.send('nav:devtools'),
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
  findQuery: (q) => ipcRenderer.send('find:query', q),
  findNext: (forward) => ipcRenderer.send('find:next', forward),
  findClose: () => ipcRenderer.send('find:close'),

  // 原生選單與統一側邊欄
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

  // 閱讀清單、筆記與下載側邊欄操作
  addCurrentToReadingList: () => ipcRenderer.send('reading:add-current'),
  toggleReadingItem: (id) => ipcRenderer.send('reading:toggle', id),
  deleteReadingItem: (id) => ipcRenderer.send('reading:delete', id),
  saveNotes: (content) => ipcRenderer.send('notes:save', content),
  downloadAction: (id, action) => ipcRenderer.invoke('downloads:action', id, action),

  // 擴充功能
  importCrx: () => ipcRenderer.invoke('ext:import-crx'),
  importFolder: () => ipcRenderer.invoke('ext:import-folder'),
  installFromWebStore: (inputOrId) => ipcRenderer.invoke('ext:install-cws', inputOrId),
  dismissWebStoreBar: (extId) => ipcRenderer.send('ext:dismiss-cws', extId),
  openChromeWebStore: () => ipcRenderer.send('ext:open-store'),
  removeExtension: (id) => ipcRenderer.invoke('ext:remove', id),

  // 廣告攔截
  setAdblockEnabled: (enabled) => ipcRenderer.send('adblock:toggle', enabled),
  setAdblockCosmeticEnabled: (enabled) => ipcRenderer.send('adblock:toggle-cosmetic', enabled),
  updateAdblockEngine: () => ipcRenderer.invoke('adblock:update-engine'),
  addAdblockDomain: (domain) => ipcRenderer.invoke('adblock:add-domain', domain),
  removeAdblockDomain: (domain) => ipcRenderer.send('adblock:remove-domain', domain),
  toggleAdblockWhitelist: (host) => ipcRenderer.invoke('adblock:toggle-whitelist', host),
  removeAdblockWhitelist: (domain) => ipcRenderer.send('adblock:remove-whitelist', domain),
  clearAdblockLogs: () => ipcRenderer.send('adblock:clear-logs'),

  // GitHub 自動更新
  applyUpdate: () => ipcRenderer.invoke('updater:apply'),
  dismissUpdate: () => ipcRenderer.send('updater:dismiss'),

  onStateUpdate: (callback) => {
    ipcRenderer.on('browser:state', (_event, state) => callback(state));
  },
  onFocusOmnibox: (callback) => {
    ipcRenderer.on('ui:focus-omnibox', () => callback());
  },
  onFocusFind: (callback) => {
    ipcRenderer.on('ui:focus-find', () => callback());
  },
  onHoverUrl: (callback) => {
    ipcRenderer.on('ui:hover-url', (_event, url) => callback(url));
  },
  onToast: (callback) => {
    ipcRenderer.on('ui:toast', (_event, payload) => callback(payload));
  }
});
