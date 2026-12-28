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
    fs.mkdirSync(this.extensionsDir, { recursive: true });
    this.session = null;
    this.loaded = new Map();
  }

  attach(ses) {
    this.session = ses;
  }

  _extApi() {
    if (!this.session) throw new Error('Session 尚未初始化');
    return this.session.extensions || this.session;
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

  _readManifestMeta(manifestDir, extId) {
    try {
      const manifest = JSON.parse(
        fs.readFileSync(path.join(manifestDir, 'manifest.json'), 'utf-8')
      );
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
        if (!rel || typeof rel !== 'string') return '';
        const cleaned = rel.replace(/^\/+/, '');
        return `chrome-extension://${extId}/${cleaned}`;
      };

      const perms = Array.isArray(manifest.permissions) ? manifest.permissions : [];
      const unsupportedApis = perms.filter((p) => typeof p === 'string' && UNSUPPORTED_ELECTRON_PERMS.has(p));

      return {
        description: typeof manifest.description === 'string' && !manifest.description.startsWith('__MSG_')
          ? manifest.description
          : '',
        popupUrl: toExtUrl(popupRel),
        optionsUrl: toExtUrl(optionsRel),
        unsupportedApis
      };
    } catch {
      return { description: '', popupUrl: '', optionsUrl: '', unsupportedApis: [] };
    }
  }

  async _loadFromDirectory(extDir) {
    const manifestDir = this._findManifestDir(extDir);
    if (!manifestDir) {
      throw new Error('資料夾內找不到 manifest.json');
    }

    const ext = await this._extApi().loadExtension(manifestDir, {
      allowFileAccess: true
    });

    const prev = this.loaded.get(ext.id);
    if (prev && path.resolve(prev.path) !== path.resolve(extDir)) {
      this._safeRemoveDir(prev.path);
    }

    const meta = this._readManifestMeta(manifestDir, ext.id);
    const info = {
      id: ext.id,
      cwsId: this._extractCwsIdFromFolder(extDir),
      name: ext.name || path.basename(extDir),
      version: ext.version || '0.0.0',
      description: meta.description,
      popupUrl: meta.popupUrl,
      optionsUrl: meta.optionsUrl,
      unsupportedApis: meta.unsupportedApis,
      path: extDir
    };
    this.loaded.set(ext.id, info);
    return info;
  }

  _extractCwsIdFromFolder(extDir) {
    const base = path.basename(extDir).toLowerCase();
    const m = base.match(/^cws_([a-p]{32})_/);
    return m ? m[1] : '';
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
    for (const info of this.loaded.values()) {
      if (info.id === lower || info.cwsId === lower) return true;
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

  // 直接從 Chrome 線上應用程式商店下載 CRX3 並安裝至攜帶目錄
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
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const fullPath = path.join(this.extensionsDir, entry.name);
      try {
        await this._loadFromDirectory(fullPath);
      } catch (err) {
        console.error(`載入擴充功能失敗 (${entry.name}):`, err.message);
      }
    }
    return this.list();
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

  remove(id) {
    const info = this.loaded.get(id);
    if (!info) return false;

    try {
      this._extApi().removeExtension(id);
    } catch (err) {
      console.error('卸載擴充功能錯誤:', err.message);
    }

    this._safeRemoveDir(info.path);
    this.loaded.delete(id);
    return true;
  }

  list() {
    return Array.from(this.loaded.values());
  }
}

module.exports = ExtensionManager;
