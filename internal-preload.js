const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('internalAPI', {
  navigate: (url) => ipcRenderer.send('internal:navigate', url),
  openNewTab: (url, background = false) => ipcRenderer.send('internal:open-new-tab', url, Boolean(background)),
  queryNtpSuggestions: (q) => ipcRenderer.invoke('internal:ntp-suggest', q),
  openPanel: (panel) => ipcRenderer.send('panel:toggle', panel),
  openBookmarkContextMenu: (bmId) => ipcRenderer.send('internal:bookmark-context', bmId),
  openBookmarksPageContextMenu: () => ipcRenderer.send('internal:bookmarks-page-context'),
  openNewTabContextMenu: () => ipcRenderer.send('internal:newtab-context'),

  getSystemInfo: () => ipcRenderer.invoke('system:info'),
  getUpdateState: () => ipcRenderer.invoke('updater:get'),
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  applyUpdate: () => ipcRenderer.invoke('updater:apply'),

  getSyncState: () => ipcRenderer.invoke('sync:get'),
  updateSyncConfig: (patch) => ipcRenderer.invoke('sync:update-config', patch),
  clearSyncConfig: () => ipcRenderer.invoke('sync:clear'),
  pushSync: () => ipcRenderer.invoke('sync:push'),
  pullSync: (opts) => ipcRenderer.invoke('sync:pull', opts),

  getSettings: () => ipcRenderer.invoke('settings:get'),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  pickWallpaper: () => ipcRenderer.invoke('theme:pick-wallpaper'),
  clearWallpaper: () => ipcRenderer.invoke('theme:clear-wallpaper'),
  pickDownloadDir: () => ipcRenderer.invoke('settings:pick-download-dir'),
  resetDownloadDir: () => ipcRenderer.invoke('settings:reset-download-dir'),
  openPath: (target) => ipcRenderer.invoke('system:open-path', target),

  getPermissions: () => ipcRenderer.invoke('permissions:list'),
  removePermission: (origin, permission) => ipcRenderer.invoke('permissions:remove', origin, permission),
  clearAllPermissions: () => ipcRenderer.invoke('permissions:clear-all'),

  getAdblockState: () => ipcRenderer.invoke('adblock:get'),
  setAdblockEnabled: (enabled) => ipcRenderer.send('adblock:toggle', enabled),
  clearBrowsingData: (opts) => ipcRenderer.invoke('privacy:clear-data', opts),

  getCookies: () => ipcRenderer.invoke('cookies:get-all'),
  saveCookie: (payload) => ipcRenderer.invoke('cookies:set', payload),
  deleteCookie: (cookie, opts) => ipcRenderer.invoke('cookies:delete-one', cookie, opts),
  deleteDomainCookies: (domain) => ipcRenderer.invoke('cookies:delete-domain', domain),
  clearAllCookies: () => ipcRenderer.invoke('cookies:clear-all'),
  toggleCookieProtect: (cookie) => ipcRenderer.invoke('cookies:toggle-protect', cookie),
  unprotectCookieKey: (key) => ipcRenderer.invoke('cookies:unprotect-key', key),
  addBlockedCookieRule: (rule) => ipcRenderer.invoke('cookies:block-add', rule, false),
  removeBlockedCookieRule: (id) => ipcRenderer.invoke('cookies:block-remove', id),
  getCookieRules: () => ipcRenderer.invoke('cookies:get-rules'),
  exportCookiesFileJson: (opts) => ipcRenderer.invoke('cookies:export-file-json', opts),
  importCookiesJson: (payload) => ipcRenderer.invoke('cookies:import-json', payload),
  importCookiesFileJson: (opts) => ipcRenderer.invoke('cookies:import-file-json', opts),

  getBookmarks: () => ipcRenderer.invoke('bookmarks:list'),
  addBookmark: (data) => ipcRenderer.invoke('bookmarks:add', data),
  addBookmarkFolder: (data) => ipcRenderer.invoke('bookmarks:add-folder', data),
  updateBookmark: (id, data) => ipcRenderer.invoke('bookmarks:update', id, data),
  moveBookmark: (id, dir) => ipcRenderer.invoke('bookmarks:move', id, dir),
  moveBookmarkToFolder: (id, targetFolderId) => ipcRenderer.invoke('bookmarks:move-to-folder', id, targetFolderId),
  groupBookmarksIntoFolder: (draggedId, targetId) => ipcRenderer.invoke('bookmarks:group-into-folder', draggedId, targetId),
  openBookmarkFolderAll: (folderId, incognito) => ipcRenderer.send('bookmarks:open-folder-all', folderId, incognito),
  deleteBookmark: (id) => ipcRenderer.invoke('bookmarks:delete', id),
  importBookmarksHtml: () => ipcRenderer.invoke('bookmarks:import-html'),
  exportBookmarksHtml: () => ipcRenderer.invoke('bookmarks:export-html'),
  importBookmarksJson: () => ipcRenderer.invoke('bookmarks:import-json'),
  exportBookmarksJson: () => ipcRenderer.invoke('bookmarks:export-json'),

  getHistory: (query) => ipcRenderer.invoke('history:list', query),
  deleteHistoryItem: (id) => ipcRenderer.invoke('history:delete', id),
  clearHistory: () => ipcRenderer.invoke('history:clear'),

  getDownloads: () => ipcRenderer.invoke('downloads:list'),
  clearDownloads: () => ipcRenderer.invoke('downloads:clear'),
  downloadAction: (id, action) => ipcRenderer.invoke('downloads:action', id, action),

  onEvent: (callback) => {
    ipcRenderer.on('internal:event', (_event, payload) => callback(payload));
  }
});
