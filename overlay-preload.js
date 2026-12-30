const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlayAPI', {
  close: () => ipcRenderer.send('overlay:close'),
  resizeHeight: (height) => ipcRenderer.send('overlay:resize-height', height),

  // Omnibox 建議點擊與刪除紀錄
  omniboxPick: (item, openInNewTab = false) =>
    ipcRenderer.send('omnibox:pick', { item, openInNewTab }),
  omniboxDeleteHistory: (historyId) =>
    ipcRenderer.send('omnibox:delete-history', historyId),

  // 指令面板與分頁搜尋 (Ctrl+K)
  paletteExecute: (action, openInNewTab = false) =>
    ipcRenderer.send('palette:execute', { action, openInNewTab }),
  paletteTabAction: (tabId, subAction) =>
    ipcRenderer.send('palette:tab-action', { tabId, subAction }),

  // 浮動頁面搜尋 (Ctrl+F)
  findQuery: (query, matchCase) =>
    ipcRenderer.send('find:query', query, Boolean(matchCase)),
  findNext: (forward) => ipcRenderer.send('find:next', forward),
  findClose: () => ipcRenderer.send('find:close'),

  // 書籤／資料夾即時編輯卡 (Ctrl+D)
  saveBookmarkEdit: (payload) => ipcRenderer.invoke('overlay:bookmark-save', payload),
  deleteBookmarkEdit: (id) => ipcRenderer.invoke('overlay:bookmark-delete', id),
  quickCreateFolder: (title, parentId) =>
    ipcRenderer.invoke('bookmarks:add-folder', { title, parentId: parentId || '' }),

  // 分頁群組即時命名與換色
  saveTabGroupEdit: (payload) => ipcRenderer.send('overlay:tab-group-save', payload),
  tabGroupAction: (groupId, action) =>
    ipcRenderer.send('overlay:tab-group-action', { groupId, action }),

  // 下載快速彈出卡
  downloadAction: (id, action) => ipcRenderer.invoke('downloads:action', id, action),
  clearFinishedDownloads: () => ipcRenderer.invoke('downloads:clear'),
  openDownloadsPage: () => ipcRenderer.send('page:open-internal', 'downloads', ''),
  openDownloadsFolder: () => ipcRenderer.send('overlay:open-downloads-folder'),

  // 縮放快速彈出卡
  zoomStep: (dir) => ipcRenderer.send('nav:zoom-step', dir),
  zoomReset: () => ipcRenderer.send('nav:zoom-reset'),

  onRender: (callback) => {
    ipcRenderer.on('overlay:render', (_event, payload) => callback(payload));
  },
  onOmniboxHighlight: (callback) => {
    ipcRenderer.on('overlay:omnibox-highlight', (_event, idx) => callback(idx));
  },
  onFindUpdate: (callback) => {
    ipcRenderer.on('overlay:find-update', (_event, findState) => callback(findState));
  }
});
