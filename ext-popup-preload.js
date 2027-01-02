const { contextBridge, ipcRenderer, webFrame } = require('electron');

// 提供安全的橋接讓主世界 chrome.tabs 相容層呼叫主程序分頁操作
contextBridge.exposeInMainWorld('__portolanExtBridge', {
  createTab: (props) => ipcRenderer.invoke('ext-popup:tabs-create', props || {}),
  updateTab: (tabId, props) => ipcRenderer.invoke('ext-popup:tabs-update', tabId, props || {}),
  reloadTab: (tabId, props) => ipcRenderer.invoke('ext-popup:tabs-reload', tabId, props || {})
});

try {
  const ctx = ipcRenderer.sendSync('ext-popup:get-context') || { activeTab: null, allTabs: [] };
  const serialized = JSON.stringify(ctx);

  // 於擴充 popup.js 執行前注入 chrome.tabs / chrome.windows 相容補丁（保留原生 chrome.storage / runtime 等完整權限）
  webFrame.executeJavaScript(`
    (() => {
      try {
        if (typeof chrome === 'undefined') return;
        const ctx = ${serialized};
        const bridge = window.__portolanExtBridge;

        if (!chrome.windows) {
          const winObj = { id: 1, focused: true, alwaysOnTop: false, incognito: Boolean(ctx.activeTab && ctx.activeTab.incognito), type: 'normal', state: 'normal' };
          chrome.windows = {
            WINDOW_ID_CURRENT: -2,
            WINDOW_ID_NONE: -1,
            getCurrent: (opts, cb) => {
              const fn = typeof opts === 'function' ? opts : cb;
              if (typeof fn === 'function') fn(winObj);
              return Promise.resolve(winObj);
            },
            getLastFocused: (opts, cb) => {
              const fn = typeof opts === 'function' ? opts : cb;
              if (typeof fn === 'function') fn(winObj);
              return Promise.resolve(winObj);
            }
          };
        }

        if (chrome.tabs) {
          const origQuery = typeof chrome.tabs.query === 'function' ? chrome.tabs.query.bind(chrome.tabs) : null;
          const activeSnap = ctx.activeTab;
          const allSnaps = Array.isArray(ctx.allTabs) ? ctx.allTabs : (activeSnap ? [activeSnap] : []);
          const snapById = new Map(allSnaps.map((t) => [t.id, t]));

          const resolveTabs = (nativeList, queryInfo) => {
            const q = queryInfo && typeof queryInfo === 'object' ? queryInfo : {};
            const nativeMap = new Map((Array.isArray(nativeList) ? nativeList : []).map((t) => [t.id, t]));
            const merged = allSnaps.map((snap) => {
              const nat = nativeMap.get(snap.id) || {};
              return Object.assign({}, nat, snap);
            });

            let out = merged;
            if (q.active === true) {
              out = activeSnap
                ? [Object.assign({}, nativeMap.get(activeSnap.id) || {}, activeSnap, { active: true, highlighted: true, selected: true })]
                : [];
            } else if (q.active === false) {
              out = merged.filter((t) => !t.active);
            }
            if (typeof q.pinned === 'boolean') out = out.filter((t) => Boolean(t.pinned) === q.pinned);
            if (typeof q.audible === 'boolean') out = out.filter((t) => Boolean(t.audible) === q.audible);
            return out;
          };

          chrome.tabs.query = function(queryInfo, callback) {
            if (!origQuery) {
              const res = resolveTabs([], queryInfo);
              if (typeof callback === 'function') { callback(res); return; }
              return Promise.resolve(res);
            }
            if (typeof callback === 'function') {
              return origQuery({}, (list) => callback(resolveTabs(list, queryInfo)));
            }
            return origQuery({}).then((list) => resolveTabs(list, queryInfo));
          };

          if (typeof chrome.tabs.get !== 'function') {
            chrome.tabs.get = function(tabId, cb) {
              const found = snapById.get(tabId) || activeSnap || null;
              if (typeof cb === 'function') { cb(found); return; }
              return Promise.resolve(found);
            };
          }

          if (typeof chrome.tabs.getCurrent !== 'function') {
            chrome.tabs.getCurrent = function(cb) {
              if (typeof cb === 'function') { cb(undefined); return; }
              return Promise.resolve(undefined);
            };
          }

          if (typeof chrome.tabs.create !== 'function') {
            chrome.tabs.create = function(createProperties, cb) {
              const p = bridge ? bridge.createTab(createProperties) : Promise.resolve({ id: Date.now() });
              if (typeof cb === 'function') { p.then(cb); return; }
              return p;
            };
          }

          if (typeof chrome.tabs.update !== 'function') {
            chrome.tabs.update = function(tabId, updateProperties, cb) {
              let id = tabId;
              let props = updateProperties;
              let fn = cb;
              if (typeof tabId === 'object' && tabId !== null) {
                id = activeSnap ? activeSnap.id : null;
                props = tabId;
                fn = updateProperties;
              }
              const p = bridge ? bridge.updateTab(id, props) : Promise.resolve(activeSnap);
              if (typeof fn === 'function') { p.then(fn); return; }
              return p;
            };
          }

          if (typeof chrome.tabs.reload !== 'function') {
            chrome.tabs.reload = function(tabId, reloadProperties, cb) {
              let id = typeof tabId === 'number' ? tabId : (activeSnap ? activeSnap.id : null);
              let props = typeof tabId === 'object' ? tabId : reloadProperties;
              let fn = typeof reloadProperties === 'function' ? reloadProperties : cb;
              const p = bridge ? bridge.reloadTab(id, props) : Promise.resolve();
              if (typeof fn === 'function') { p.then(() => fn()); return; }
              return p;
            };
          }
        }
      } catch (e) {}
    })();
  `);
} catch {}

// 自動量測擴充彈出小窗內容尺寸並回報主程序動態貼合大小
function setupPopupAutoResize() {
  let lastW = 0;
  let lastH = 0;
  let rafId = 0;

  const measureAndReport = () => {
    rafId = 0;
    const docEl = document.documentElement;
    const body = document.body;
    if (!docEl || !body) return;

    const docStyle = window.getComputedStyle(docEl);
    const bodyStyle = window.getComputedStyle(body);
    const marginX = (parseFloat(bodyStyle.marginLeft) || 0) + (parseFloat(bodyStyle.marginRight) || 0);
    const marginY = (parseFloat(bodyStyle.marginTop) || 0) + (parseFloat(bodyStyle.marginBottom) || 0);
    const clipX =
      bodyStyle.overflowX === 'hidden' ||
      bodyStyle.overflowX === 'clip' ||
      docStyle.overflowX === 'hidden' ||
      docStyle.overflowX === 'clip';

    const bodyRect = body.getBoundingClientRect();
    const boxW = Math.ceil(bodyRect.width + marginX);
    let w = boxW;

    // 若 body 本身已有明確不同於視窗的寬度（例如 300px 或 420px），優先尊重其盒模型寬度
    if (Math.abs(boxW - window.innerWidth) > 2 && boxW >= 200) {
      w = clipX ? boxW : Math.min(Math.max(boxW, 520), Math.max(boxW, body.scrollWidth + marginX));
      if (bodyRect.width >= 200 && body.scrollWidth > bodyRect.width * 1.35) {
        // 避免未換行長字串或橫向滑動頁籤撐爆已固定寬度的彈出窗
        w = boxW;
      }
    } else if (!clipX) {
      // 檢查單一根容器（如 React/Svelte #app / #root）是否有明確盒寬
      const children = Array.from(body.children).filter((el) => {
        const tag = el.tagName;
        return tag !== 'SCRIPT' && tag !== 'STYLE' && tag !== 'LINK';
      });
      if (children.length === 1) {
        const cr = children[0].getBoundingClientRect();
        const cw = Math.ceil(cr.width + marginX);
        if (cw >= 200 && Math.abs(cw - window.innerWidth) > 2) {
          w = cw;
        } else if (body.scrollWidth + marginX > window.innerWidth) {
          w = Math.min(540, Math.ceil(body.scrollWidth + marginX));
        }
      } else if (body.scrollWidth + marginX > window.innerWidth) {
        w = Math.min(540, Math.ceil(body.scrollWidth + marginX));
      }
    }

    let h = Math.ceil(Math.max(body.scrollHeight + marginY, body.offsetHeight + marginY, bodyRect.height + marginY));
    if (h < 60) {
      h = Math.ceil(Math.max(docEl.offsetHeight, docEl.scrollHeight));
    }

    const clampedW = Math.min(640, Math.max(240, w || 368));
    const clampedH = Math.min(600, Math.max(100, h || 220));

    if (Math.abs(clampedW - lastW) >= 3 || Math.abs(clampedH - lastH) >= 3) {
      lastW = clampedW;
      lastH = clampedH;
      ipcRenderer.send('ext-popup:resize', { width: clampedW, height: clampedH });
    }
  };

  const scheduleMeasure = () => {
    if (!rafId) rafId = requestAnimationFrame(measureAndReport);
  };

  scheduleMeasure();
  setTimeout(scheduleMeasure, 60);
  setTimeout(scheduleMeasure, 180);
  setTimeout(scheduleMeasure, 450);

  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(scheduleMeasure);
    if (document.documentElement) ro.observe(document.documentElement);
    if (document.body) ro.observe(document.body);
  }
  if (typeof MutationObserver !== 'undefined' && document.documentElement) {
    const mo = new MutationObserver(scheduleMeasure);
    mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
  }
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', setupPopupAutoResize, { once: true });
} else {
  setupPopupAutoResize();
}
