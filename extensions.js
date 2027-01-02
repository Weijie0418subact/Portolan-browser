const fs = require('fs');
const path = require('path');
const https = require('https');
const AdmZip = require('adm-zip');

const CWS_ID_RE = /^[a-p]{32}$/;

// Electron 內建 Chromium 擴充環境未完整實作的 Chrome API 權限清單
const UNSUPPORTED_ELECTRON_PERMS = new Set([
  'contextMenus',
  'notifications',
  'webNavigation',
  'identity',
  'history',
  'bookmarks',
  'offscreen',
  'sidePanel',
  'tabGroups',
  'sessions',
  'topSites',
  'gcm',
  'tts'
]);

class ExtensionManager {
  constructor(userDataDir) {
    this.extensionsDir = path.join(userDataDir, 'Extensions');
    this.stateFile = path.join(userDataDir, 'extensions-state.json');
    fs.mkdirSync(this.extensionsDir, { recursive: true });
    this.session = null;
    this.entries = new Map(); // folderKey (basename) -> extension info { key, id, enabled, pinned, iconDataUrl, ... }
    this.disabledFolders = new Set();
    this.unpinnedFolders = new Set();
    this._loadState();
  }

  attach(ses) {
    this.session = ses;
  }

  _extApi() {
    if (!this.session) throw new Error('Session 尚未初始化');
    return this.session.extensions || this.session;
  }

  _loadState() {
    try {
      if (fs.existsSync(this.stateFile)) {
        const raw = JSON.parse(fs.readFileSync(this.stateFile, 'utf-8'));
        if (Array.isArray(raw.disabledFolders)) {
          this.disabledFolders = new Set(raw.disabledFolders.filter((x) => typeof x === 'string' && x));
        }
        if (Array.isArray(raw.unpinnedFolders)) {
          this.unpinnedFolders = new Set(raw.unpinnedFolders.filter((x) => typeof x === 'string' && x));
        }
      }
    } catch (err) {
      console.error('讀取擴充開關狀態失敗:', err.message);
    }
  }

  _saveState() {
    const tmp = `${this.stateFile}.tmp`;
    const payload = JSON.stringify(
      {
        disabledFolders: Array.from(this.disabledFolders),
        unpinnedFolders: Array.from(this.unpinnedFolders)
      },
      null,
      2
    );
    try {
      fs.writeFileSync(tmp, payload, 'utf-8');
      fs.renameSync(tmp, this.stateFile);
    } catch {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
      try { fs.writeFileSync(this.stateFile, payload, 'utf-8'); } catch {}
    }
  }

  _sanitizeName(raw) {
    return (raw || 'extension')
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(0, 48);
  }

  _safeRemoveDir(targetDir) {
    const resolvedExtRoot = path.resolve(this.extensionsDir);
    const resolvedTarget = path.resolve(targetDir);
    if (
      resolvedTarget !== resolvedExtRoot &&
      resolvedTarget.startsWith(resolvedExtRoot + path.sep)
    ) {
      try {
        fs.rmSync(resolvedTarget, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch (err) {
        console.error(`刪除擴充目錄失敗 (${resolvedTarget}):`, err.message);
      }
    }
  }

  _extractZipBufferFromCrx(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 16) {
      throw new Error('檔案過小，不是有效的 .crx / .zip 擴充檔');
    }

    const magic = buf.subarray(0, 4).toString('ascii');
    if (magic === 'Cr24') {
      const version = buf.readUInt32LE(4);
      if (version === 2) {
        const pubKeyLen = buf.readUInt32LE(8);
        const sigLen = buf.readUInt32LE(12);
        const offset = 16 + pubKeyLen + sigLen;
        if (offset >= buf.length) {
          throw new Error('CRX2 檔頭長度無效，檔案可能已損毀');
        }
        return buf.subarray(offset);
      }
      if (version === 3) {
        const headerSize = buf.readUInt32LE(8);
        const offset = 12 + headerSize;
        if (offset >= buf.length) {
          throw new Error('CRX3 檔頭長度無效，檔案可能已損毀');
        }
        return buf.subarray(offset);
      }
      throw new Error(`不支援的 CRX 版本: ${version}`);
    }

    const zipSig = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
    const zipOffset = buf.indexOf(zipSig);
    if (zipOffset !== -1) {
      return buf.subarray(zipOffset);
    }

    throw new Error('無法辨識的擴充格式（找不到 ZIP 區段）');
  }

  _safeExtractZip(zipBuffer, targetDir) {
    const zip = new AdmZip(zipBuffer);
    const resolvedTarget = path.resolve(targetDir);

    for (const entry of zip.getEntries()) {
      const entryDest = path.resolve(resolvedTarget, entry.entryName);
      if (
        entryDest !== resolvedTarget &&
        !entryDest.startsWith(resolvedTarget + path.sep)
      ) {
        throw new Error(`偵測到不安全的壓縮路徑: ${entry.entryName}`);
      }
    }
    zip.extractAllTo(resolvedTarget, true);
  }

  _findManifestDir(rootDir) {
    if (fs.existsSync(path.join(rootDir, 'manifest.json'))) {
      return rootDir;
    }
    const entries = fs.readdirSync(rootDir, { withFileTypes: true });
    const subDirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.'));
    if (subDirs.length === 1) {
      const nested = path.join(rootDir, subDirs[0].name);
      if (fs.existsSync(path.join(nested, 'manifest.json'))) {
        return nested;
      }
    }
    return null;
  }

  _resolveLocalizedMsg(manifestDir, rawStr, defaultLocale) {
    if (typeof rawStr !== 'string') return '';
    const m = rawStr.match(/^__MSG_([A-Za-z0-9_@]+)__$/);
    if (!m) return rawStr;
    const msgKey = m[1];
    const candidates = ['zh_TW', 'zh_CN', defaultLocale, 'en', 'en_US'].filter(Boolean);
    for (const loc of candidates) {
      const p = path.join(manifestDir, '_locales', loc, 'messages.json');
      if (!fs.existsSync(p)) continue;
      try {
        const dict = JSON.parse(fs.readFileSync(p, 'utf-8'));
        const entry = dict[msgKey] || dict[msgKey.toLowerCase()];
        if (entry && typeof entry.message === 'string' && entry.message.trim()) {
          return entry.message.trim();
        }
      } catch {}
    }
    return '';
  }

  _readIconDataUrl(manifestDir, manifest) {
    try {
      const iconSources = [
        manifest.action && manifest.action.default_icon,
        manifest.browser_action && manifest.browser_action.default_icon,
        manifest.page_action && manifest.page_action.default_icon,
        manifest.icons
      ].filter(Boolean);

      const relCandidates = [];
      const sizePref = ['32', '48', '64', '128', '24', '16'];
      for (const src of iconSources) {
        if (typeof src === 'string' && src.trim()) {
          relCandidates.push(src.trim());
        } else if (src && typeof src === 'object') {
          for (const sz of sizePref) {
            if (typeof src[sz] === 'string' && src[sz].trim()) relCandidates.push(src[sz].trim());
          }
          for (const val of Object.values(src)) {
            if (typeof val === 'string' && val.trim()) relCandidates.push(val.trim());
          }
        }
      }

      const resolvedRoot = path.resolve(manifestDir);
      for (const rel of relCandidates) {
        const cleaned = rel.replace(/^\/+/, '');
        const full = path.resolve(resolvedRoot, cleaned);
        if (full !== resolvedRoot && !full.startsWith(resolvedRoot + path.sep)) continue;
        if (!fs.existsSync(full)) continue;
        const st = fs.statSync(full);
        if (!st.isFile() || st.size <= 0 || st.size > 512 * 1024) continue;
        const ext = path.extname(full).toLowerCase();
        const mime =
          ext === '.svg' ? 'image/svg+xml'
          : ext === '.webp' ? 'image/webp'
          : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg'
          : ext === '.gif' ? 'image/gif'
          : ext === '.ico' ? 'image/x-icon'
          : 'image/png';
        return `data:${mime};base64,${fs.readFileSync(full).toString('base64')}`;
      }
    } catch {}
    return '';
  }

  _readManifestMeta(manifestDir, extId = '') {
    try {
      const manifest = JSON.parse(
        fs.readFileSync(path.join(manifestDir, 'manifest.json'), 'utf-8')
      );
      const defLoc = manifest.default_locale || 'en';
      const popupRel =
        (manifest.action && manifest.action.default_popup) ||
        (manifest.browser_action && manifest.browser_action.default_popup) ||
        (manifest.page_action && manifest.page_action.default_popup) ||
        '';
      const optionsRel =
        manifest.options_page ||
        (manifest.options_ui && manifest.options_ui.page) ||
        '';

      const toExtUrl = (rel) => {
        if (!extId || !rel || typeof rel !== 'string') return '';
        const cleaned = rel.replace(/^\/+/, '');
        return `chrome-extension://${extId}/${cleaned}`;
      };

      const perms = Array.isArray(manifest.permissions) ? manifest.permissions : [];
      const unsupportedApis = perms.filter((p) => typeof p === 'string' && UNSUPPORTED_ELECTRON_PERMS.has(p));
      const resolvedName = this._resolveLocalizedMsg(manifestDir, manifest.name, defLoc);
      const resolvedDesc = this._resolveLocalizedMsg(manifestDir, manifest.description, defLoc);
      const iconDataUrl = this._readIconDataUrl(manifestDir, manifest);

      return {
        name: resolvedName || '',
        version: typeof manifest.version === 'string' ? manifest.version : '0.0.0',
        description: resolvedDesc || '',
        popupRel: typeof popupRel === 'string' ? popupRel : '',
        popupUrl: toExtUrl(popupRel),
        optionsUrl: toExtUrl(optionsRel),
        iconDataUrl,
        unsupportedApis
      };
    } catch {
      return { name: '', version: '0.0.0', description: '', popupRel: '', popupUrl: '', optionsUrl: '', iconDataUrl: '', unsupportedApis: [] };
    }
  }

  _folderKey(extDir) {
    return path.basename(path.resolve(extDir));
  }

  _registerDisabledFromDirectory(extDir) {
    const manifestDir = this._findManifestDir(extDir);
    if (!manifestDir) return null;
    const key = this._folderKey(extDir);
    const meta = this._readManifestMeta(manifestDir, '');
    const info = {
      key,
      id: key, // 未載入時以穩定目錄名識別，啟用後會替換為 Electron runtime ID
      runtimeId: '',
      cwsId: this._extractCwsIdFromFolder(extDir),
      name: meta.name || key,
      version: meta.version || '0.0.0',
      description: meta.description,
      popupUrl: '',
      optionsUrl: '',
      iconDataUrl: meta.iconDataUrl || '',
      unsupportedApis: meta.unsupportedApis,
      enabled: false,
      pinned: !this.unpinnedFolders.has(key),
      path: extDir
    };
    this.entries.set(key, info);
    return info;
  }

  async _loadFromDirectory(extDir) {
    const manifestDir = this._findManifestDir(extDir);
    if (!manifestDir) {
      throw new Error('資料夾內找不到 manifest.json');
    }

    const key = this._folderKey(extDir);
    const ext = await this._extApi().loadExtension(manifestDir, {
      allowFileAccess: true
    });

    // 若同一個 runtimeId 已存在於其他舊資料夾，清理重複舊版本
    for (const [otherKey, otherInfo] of Array.from(this.entries.entries())) {
      if (otherKey !== key && otherInfo.runtimeId && otherInfo.runtimeId === ext.id) {
        this._safeRemoveDir(otherInfo.path);
        this.entries.delete(otherKey);
        this.disabledFolders.delete(otherKey);
      }
    }

    const meta = this._readManifestMeta(manifestDir, ext.id);
    const info = {
      key,
      id: ext.id,
      runtimeId: ext.id,
      cwsId: this._extractCwsIdFromFolder(extDir),
      name: ext.name || meta.name || key,
      version: ext.version || meta.version || '0.0.0',
      description: meta.description,
      popupUrl: meta.popupUrl,
      optionsUrl: meta.optionsUrl,
      iconDataUrl: meta.iconDataUrl || '',
      unsupportedApis: meta.unsupportedApis,
      enabled: true,
      pinned: !this.unpinnedFolders.has(key),
      path: extDir
    };
    this.disabledFolders.delete(key);
    this._saveState();
    this.entries.set(key, info);
    return info;
  }

  _extractCwsIdFromFolder(extDir) {
    const base = path.basename(extDir).toLowerCase();
    const m = base.match(/^cws_([a-p]{32})_/);
    return m ? m[1] : '';
  }

  _findEntryByIdOrKey(idOrKey) {
    if (!idOrKey) return null;
    if (this.entries.has(idOrKey)) return this.entries.get(idOrKey);
    for (const info of this.entries.values()) {
      if (info.id === idOrKey || info.runtimeId === idOrKey || info.key === idOrKey) {
        return info;
      }
    }
    return null;
  }

  findByIdOrKey(idOrKey) {
    return this._findEntryByIdOrKey(idOrKey);
  }

  setPinned(idOrKey, pinned) {
    const info = this._findEntryByIdOrKey(idOrKey);
    if (!info) throw new Error('找不到指定的擴充功能');
    const wantPinned = Boolean(pinned);
    if (wantPinned) this.unpinnedFolders.delete(info.key);
    else this.unpinnedFolders.add(info.key);
    info.pinned = wantPinned;
    this._saveState();
    return info;
  }

  static parseWebStoreExtensionId(input) {
    const raw = String(input || '').trim();
    if (!raw) return '';
    if (CWS_ID_RE.test(raw.toLowerCase())) return raw.toLowerCase();

    try {
      const u = new URL(raw);
      const host = u.hostname.toLowerCase();
      if (host === 'chromewebstore.google.com' || host === 'chrome.google.com') {
        const parts = u.pathname.split('/').filter(Boolean);
        for (let i = parts.length - 1; i >= 0; i--) {
          const seg = parts[i].toLowerCase();
          if (CWS_ID_RE.test(seg)) return seg;
        }
      }
    } catch {}
    return '';
  }

  isInstalledByCwsId(cwsId) {
    if (!cwsId) return false;
    const lower = cwsId.toLowerCase();
    for (const info of this.entries.values()) {
      if (info.id === lower || info.runtimeId === lower || info.cwsId === lower) return true;
    }
    return false;
  }

  _downloadBuffer(urlString, maxRedirects = 6) {
    return new Promise((resolve, reject) => {
      const request = (currentUrl, depth) => {
        if (depth > maxRedirects) {
          return reject(new Error('下載重新導向次數過多'));
        }
        const req = https.get(
          currentUrl,
          {
            headers: {
              'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome || '134.0.0.0'} Safari/537.36`,
              Accept: '*/*'
            }
          },
          (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
              res.resume();
              const nextUrl = new URL(res.headers.location, currentUrl).href;
              return request(nextUrl, depth + 1);
            }
            if (res.statusCode === 204) {
              res.resume();
              return reject(new Error('Chrome 商店找不到此擴充功能或此擴充不支援直接下載'));
            }
            if (res.statusCode !== 200) {
              res.resume();
              return reject(new Error(`Chrome 商店回應 HTTP ${res.statusCode}`));
            }
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => resolve(Buffer.concat(chunks)));
            res.on('error', reject);
          }
        );
        req.on('error', reject);
        req.setTimeout(30000, () => {
          req.destroy(new Error('下載逾時，請檢查網路連線'));
        });
      };
      request(urlString, 0);
    });
  }

  async installFromChromeWebStore(inputOrId, chromeVersion = process.versions.chrome || '134.0.0.0') {
    const extId = ExtensionManager.parseWebStoreExtensionId(inputOrId);
    if (!extId) {
      throw new Error('請貼上有效的 Chrome 線上應用程式商店網址或 32 碼擴充 ID');
    }

    const crxUrl =
      `https://clients2.google.com/service/update2/crx?response=redirect` +
      `&prodversion=${encodeURIComponent(chromeVersion)}` +
      `&acceptformat=crx2,crx3` +
      `&x=id%3D${extId}%26uc`;

    const crxBuf = await this._downloadBuffer(crxUrl);
    const zipBuf = this._extractZipBufferFromCrx(crxBuf);

    const destDir = path.join(this.extensionsDir, `cws_${extId}_${Date.now()}`);
    fs.mkdirSync(destDir, { recursive: true });
    try {
      this._safeExtractZip(zipBuf, destDir);
      const info = await this._loadFromDirectory(destDir);
      info.cwsId = extId;
      return info;
    } catch (err) {
      this._safeRemoveDir(destDir);
      throw err;
    }
  }

  async loadAllInstalled() {
    const entries = fs.readdirSync(this.extensionsDir, { withFileTypes: true });
    const existingKeys = new Set();
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      existingKeys.add(entry.name);
      const fullPath = path.join(this.extensionsDir, entry.name);
      if (this.disabledFolders.has(entry.name)) {
        try {
          this._registerDisabledFromDirectory(fullPath);
        } catch (err) {
          console.error(`讀取已停用擴充資訊失敗 (${entry.name}):`, err.message);
        }
        continue;
      }
      try {
        await this._loadFromDirectory(fullPath);
      } catch (err) {
        console.error(`載入擴充功能失敗 (${entry.name}):`, err.message);
      }
    }

    // 清理已不存在於磁碟的舊停用紀錄
    let cleaned = false;
    for (const k of Array.from(this.disabledFolders)) {
      if (!existingKeys.has(k)) {
        this.disabledFolders.delete(k);
        cleaned = true;
      }
    }
    if (cleaned) this._saveState();

    return this.list();
  }

  async setEnabled(idOrKey, enabled) {
    const info = this._findEntryByIdOrKey(idOrKey);
    if (!info) throw new Error('找不到指定的擴充功能');

    const wantEnabled = Boolean(enabled);
    if (info.enabled === wantEnabled) return info;

    if (!wantEnabled) {
      if (info.runtimeId) {
        try {
          this._extApi().removeExtension(info.runtimeId);
        } catch (err) {
          console.error('暫時停用擴充功能錯誤:', err.message);
        }
      }
      this.disabledFolders.add(info.key);
      this._saveState();
      info.enabled = false;
      info.runtimeId = '';
      info.id = info.key;
      info.popupUrl = '';
      info.optionsUrl = '';
      return info;
    }

    // 重新啟用：立即載入回目前 Electron Session
    return await this._loadFromDirectory(info.path);
  }

  async installFromCrx(archiveFilePath) {
    const extName = path.extname(archiveFilePath).toLowerCase();
    const rawName = this._sanitizeName(path.basename(archiveFilePath, extName));
    const destDir = path.join(this.extensionsDir, `${rawName}_${Date.now()}`);
    fs.mkdirSync(destDir, { recursive: true });

    try {
      const fileBuf = fs.readFileSync(archiveFilePath);
      const zipBuf = this._extractZipBufferFromCrx(fileBuf);
      this._safeExtractZip(zipBuf, destDir);
      return await this._loadFromDirectory(destDir);
    } catch (err) {
      this._safeRemoveDir(destDir);
      throw err;
    }
  }

  async installFromFolder(sourceFolderPath) {
    const manifestDir = this._findManifestDir(sourceFolderPath);
    if (!manifestDir) {
      throw new Error('選擇的資料夾內找不到 manifest.json');
    }

    const resolvedSource = path.resolve(manifestDir);
    const resolvedRoot = path.resolve(this.extensionsDir);
    if (resolvedSource === resolvedRoot || resolvedSource.startsWith(resolvedRoot + path.sep)) {
      return await this._loadFromDirectory(resolvedSource);
    }

    const rawName = this._sanitizeName(path.basename(manifestDir));
    const destDir = path.join(this.extensionsDir, `${rawName}_${Date.now()}`);

    try {
      fs.cpSync(manifestDir, destDir, { recursive: true });
      return await this._loadFromDirectory(destDir);
    } catch (err) {
      this._safeRemoveDir(destDir);
      throw err;
    }
  }

  remove(idOrKey) {
    const info = this._findEntryByIdOrKey(idOrKey);
    if (!info) return false;

    if (info.enabled && info.runtimeId) {
      try {
        this._extApi().removeExtension(info.runtimeId);
      } catch (err) {
        console.error('卸載擴充功能錯誤:', err.message);
      }
    }

    this._safeRemoveDir(info.path);
    this.entries.delete(info.key);
    this.disabledFolders.delete(info.key);
    this.unpinnedFolders.delete(info.key);
    this._saveState();
    return true;
  }

  list() {
    return Array.from(this.entries.values());
  }
}

module.exports = ExtensionManager;
