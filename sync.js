const fs = require('fs');
const path = require('path');
const os = require('os');
const https = require('https');

const GIST_META_FILENAME = 'portolan-sync-meta.json';
const GIST_DESCRIPTION = 'Portolan Browser Portable UserData Sync (Private)';

class GistSyncManager {
  constructor(userDataDir) {
    this.configFile = path.join(userDataDir, 'sync.json');
    this.config = this._loadConfig();
    this.isSyncing = false;
    this.lastError = '';
  }

  _defaultConfig() {
    return {
      token: '',
      gistId: '',
      autoSync: false,
      lastSyncAt: 0,
      lastSyncAction: '',
      syncItems: {
        bookmarks: true,
        session: true,
        settings: true,
        readingList: true,
        notes: true,
        adblock: true,
        permissions: true
      }
    };
  }

  _loadConfig() {
    const defaults = this._defaultConfig();
    try {
      if (fs.existsSync(this.configFile)) {
        const saved = JSON.parse(fs.readFileSync(this.configFile, 'utf-8'));
        return {
          ...defaults,
          ...saved,
          token: typeof saved.token === 'string' ? saved.token.trim() : '',
          gistId: typeof saved.gistId === 'string' ? saved.gistId.trim() : '',
          autoSync: Boolean(saved.autoSync),
          lastSyncAt: Number(saved.lastSyncAt) || 0,
          syncItems: {
            ...defaults.syncItems,
            ...(saved.syncItems && typeof saved.syncItems === 'object' ? saved.syncItems : {})
          }
        };
      }
    } catch (err) {
      console.error('讀取同步設定失敗:', err.message);
    }
    return defaults;
  }

  _saveConfig() {
    const tmp = `${this.configFile}.tmp`;
    const serialized = JSON.stringify(this.config, null, 2);
    try {
      fs.writeFileSync(tmp, serialized, 'utf-8');
      fs.renameSync(tmp, this.configFile);
    } catch {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
      try { fs.writeFileSync(this.configFile, serialized, 'utf-8'); } catch {}
    }
  }

  getPublicState() {
    return {
      hasToken: Boolean(this.config.token),
      tokenMask: this.config.token ? `${this.config.token.slice(0, 6)}••••${this.config.token.slice(-4)}` : '',
      gistId: this.config.gistId,
      gistUrl: this.config.gistId ? `https://gist.github.com/${this.config.gistId}` : '',
      autoSync: this.config.autoSync,
      lastSyncAt: this.config.lastSyncAt,
      lastSyncAction: this.config.lastSyncAction,
      syncItems: this.config.syncItems,
      isSyncing: this.isSyncing,
      lastError: this.lastError
    };
  }

  updateConfig(patch = {}) {
    if (typeof patch.token === 'string') {
      this.config.token = patch.token.trim();
    }
    if (typeof patch.gistId === 'string') {
      // 允許貼上完整 Gist URL 或純 Gist ID
      const raw = patch.gistId.trim();
      const m = raw.match(/([a-f0-9]{20,40})\/?$/i);
      this.config.gistId = m ? m[1] : raw;
    }
    if (typeof patch.autoSync === 'boolean') {
      this.config.autoSync = patch.autoSync;
    }
    if (patch.syncItems && typeof patch.syncItems === 'object') {
      for (const k of Object.keys(this.config.syncItems)) {
        if (typeof patch.syncItems[k] === 'boolean') {
          this.config.syncItems[k] = patch.syncItems[k];
        }
      }
    }
    this._saveConfig();
    return this.getPublicState();
  }

  clearConfig() {
    this.config = this._defaultConfig();
    this.lastError = '';
    this._saveConfig();
    return this.getPublicState();
  }

  _apiRequest(method, apiPath, bodyObj = null) {
    if (!this.config.token) {
      return Promise.reject(new Error('請先設定具 gist 權限的 GitHub Personal Access Token'));
    }
    const payload = bodyObj ? JSON.stringify(bodyObj) : null;

    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: 'api.github.com',
          path: apiPath,
          method,
          headers: {
            'User-Agent': 'Portolan-Browser-Sync/1.4',
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${this.config.token}`,
            ...(payload
              ? {
                  'Content-Type': 'application/json; charset=utf-8',
                  'Content-Length': Buffer.byteLength(payload)
                }
              : {})
          }
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf-8');
            let parsed = null;
            try { parsed = text ? JSON.parse(text) : null; } catch {}
            if (res.statusCode >= 200 && res.statusCode < 300) {
              return resolve(parsed);
            }
            const errMsg = (parsed && parsed.message) || `GitHub API 錯誤 (HTTP ${res.statusCode})`;
            reject(new Error(errMsg));
          });
          res.on('error', reject);
        }
      );
      req.on('error', reject);
      req.setTimeout(25000, () => req.destroy(new Error('連線 GitHub Gist 逾時')));
      if (payload) req.write(payload);
      req.end();
    });
  }

  // 若尚未填入 Gist ID，自動搜尋帳號底下既有的 Portolan Private Gist
  async _discoverExistingGist() {
    const list = await this._apiRequest('GET', '/gists?per_page=30');
    if (!Array.isArray(list)) return null;
    const found = list.find(
      (g) => g && g.files && Object.prototype.hasOwnProperty.call(g.files, GIST_META_FILENAME)
    );
    return found ? found.id : null;
  }

  async pushSnapshot(snapshot) {
    if (this.isSyncing) throw new Error('正在同步中，請稍候');
    this.isSyncing = true;
    this.lastError = '';

    try {
      const items = this.config.syncItems;
      const now = Date.now();
      const files = {
        [GIST_META_FILENAME]: {
          content: JSON.stringify(
            {
              app: 'Portolan',
              schemaVersion: 1,
              device: os.hostname(),
              updatedAt: now
            },
            null,
            2
          )
        }
      };

      if (items.bookmarks && snapshot.bookmarks) {
        files['bookmarks.json'] = { content: JSON.stringify(snapshot.bookmarks, null, 2) };
      }
      if (items.session && snapshot.session) {
        files['session.json'] = { content: JSON.stringify(snapshot.session, null, 2) };
      }
      if (items.settings && snapshot.settings) {
        const cleanSettings = { ...snapshot.settings };
        delete cleanSettings.downloadDir; // 不覆蓋不同電腦的本機下載路徑
        delete cleanSettings.effectiveDownloadDir;
        delete cleanSettings.defaultDownloadDir;
        delete cleanSettings.searchEngines;
        delete cleanSettings.builtinWallpapers;
        delete cleanSettings.ntpBgImageUrl;
        files['settings.json'] = { content: JSON.stringify(cleanSettings, null, 2) };
      }
      if (items.readingList && snapshot.readingList) {
        files['reading-list.json'] = { content: JSON.stringify(snapshot.readingList, null, 2) };
      }
      if (items.notes && snapshot.notes) {
        files['notes.json'] = { content: JSON.stringify(snapshot.notes, null, 2) };
      }
      if (items.adblock && snapshot.adblock) {
        files['adblock.json'] = { content: JSON.stringify(snapshot.adblock, null, 2) };
      }
      if (items.permissions && snapshot.permissions) {
        files['permissions.json'] = { content: JSON.stringify(snapshot.permissions, null, 2) };
      }

      if (!this.config.gistId) {
        const discovered = await this._discoverExistingGist().catch(() => null);
        if (discovered) this.config.gistId = discovered;
      }

      let gist;
      if (this.config.gistId) {
        gist = await this._apiRequest('PATCH', `/gists/${encodeURIComponent(this.config.gistId)}`, {
          description: GIST_DESCRIPTION,
          files
        });
      } else {
        // 強制建立 Secret / Private Gist (public: false)
        gist = await this._apiRequest('POST', '/gists', {
          description: GIST_DESCRIPTION,
          public: false,
          files
        });
        if (gist && gist.id) {
          this.config.gistId = gist.id;
        }
      }

      this.config.lastSyncAt = now;
      this.config.lastSyncAction = 'push';
      this._saveConfig();
      return {
        ok: true,
        gistId: this.config.gistId,
        gistUrl: `https://gist.github.com/${this.config.gistId}`,
        updatedAt: now,
        state: this.getPublicState()
      };
    } catch (err) {
      this.lastError = err.message;
      return { ok: false, message: err.message, state: this.getPublicState() };
    } finally {
      this.isSyncing = false;
    }
  }

  async pullSnapshot() {
    if (this.isSyncing) throw new Error('正在同步中，請稍候');
    this.isSyncing = true;
    this.lastError = '';

    try {
      if (!this.config.gistId) {
        const discovered = await this._discoverExistingGist();
        if (!discovered) {
          throw new Error('找不到 Portolan 的 Private Gist，請先執行一次「上傳同步」或手動填入 Gist ID');
        }
        this.config.gistId = discovered;
      }

      const gist = await this._apiRequest('GET', `/gists/${encodeURIComponent(this.config.gistId)}`);
      if (!gist || !gist.files) {
        throw new Error('Gist 內容為空或無法存取');
      }

      const readFileJson = (name) => {
        const f = gist.files[name];
        if (!f || typeof f.content !== 'string') return null;
        try { return JSON.parse(f.content); } catch { return null; }
      };

      const data = {
        meta: readFileJson(GIST_META_FILENAME),
        bookmarks: readFileJson('bookmarks.json'),
        session: readFileJson('session.json'),
        settings: readFileJson('settings.json'),
        readingList: readFileJson('reading-list.json'),
        notes: readFileJson('notes.json'),
        adblock: readFileJson('adblock.json'),
        permissions: readFileJson('permissions.json')
      };

      this.config.lastSyncAt = Date.now();
      this.config.lastSyncAction = 'pull';
      this._saveConfig();
      return {
        ok: true,
        data,
        gistId: this.config.gistId,
        state: this.getPublicState()
      };
    } catch (err) {
      this.lastError = err.message;
      return { ok: false, message: err.message, state: this.getPublicState() };
    } finally {
      this.isSyncing = false;
    }
  }
}

module.exports = { GistSyncManager, GIST_META_FILENAME };
