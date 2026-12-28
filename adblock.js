const fs = require('fs');
const path = require('path');
const { FiltersEngine, Request } = require('@ghostery/adblocker');

const DEFAULT_BLOCKED_DOMAINS = [
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'adservice.google.com',
  'google-analytics.com',
  'googletagmanager.com',
  'googletagservices.com',
  'connect.facebook.net',
  'pixel.facebook.com',
  'analytics.tiktok.com',
  'ads-twitter.com',
  'static.ads-twitter.com',
  'clarity.ms',
  'hotjar.com',
  'mixpanel.com',
  'segment.io',
  'amplitude.com',
  'fullstory.com',
  'scorecardresearch.com',
  'quantserve.com',
  'taboola.com',
  'outbrain.com',
  'criteo.com',
  'criteo.net',
  'amazon-adsystem.com',
  'adnxs.com',
  'pubmatic.com',
  'rubiconproject.com',
  'openx.net',
  'casalemedia.com',
  'adsrvr.org',
  'popads.net',
  'propellerads.com',
  'mgid.com',
  'adroll.com',
  'moatads.com',
  'zedo.com',
  'serving-sys.com',
  'chartbeat.com',
  'newrelic.com',
  'nr-data.net',
  'sentry.io'
];

const BLOCKED_PATH_PATTERNS = [
  /\/pagead\//i,
  /\/ads\/ga-audiences/i,
  /\/adserver\//i,
  /\/adsystem\//i,
  /\/tracking\/pixel/i,
  /\/collect\?v=\d&.*tid=G-/i
];

// 絕不攔截的人機驗證與身分登入網域（避免影響 Cloudflare Turnstile / Google reCAPTCHA / OAuth）
const PROTECTED_HOSTS = [
  'challenges.cloudflare.com',
  'turnstile.cloudflare.com',
  'accounts.google.com',
  'recaptcha.net',
  'hcaptcha.com',
  'js.hcaptcha.com',
  'newassets.hcaptcha.com',
  'apis.google.com',
  'github.com',
  'api.github.com'
];

const RESOURCE_TYPE_MAP = {
  mainFrame: 'main_frame',
  subFrame: 'sub_frame',
  stylesheet: 'stylesheet',
  script: 'script',
  image: 'image',
  font: 'font',
  object: 'object',
  xhr: 'xmlhttprequest',
  ping: 'ping',
  cspReport: 'csp_report',
  media: 'media',
  webSocket: 'websocket',
  other: 'other'
};

class AdBlocker {
  constructor(userDataDir) {
    this.userDataDir = userDataDir;
    this.configFile = path.join(userDataDir, 'adblock.json');
    this.engineCacheFile = path.join(userDataDir, 'adblock-engine.bin');
    this.enabled = true;
    this.cosmeticEnabled = true;
    this.customDomains = [];
    this.whitelistDomains = [];
    this.domainSet = new Set();
    this.whitelistSet = new Set();
    this.totalBlocked = 0;
    this.recentBlocked = [];

    this.engine = null;
    this.engineStatus = 'loading'; // 'loading' | 'ready' | 'fallback' | 'updating'
    this.engineUpdatedAt = 0;
    this.engineError = '';
    this._onStatusChange = null;

    this._loadConfig();
    this._rebuildSets();
    this._loadCachedEngineSync();
  }

  _loadConfig() {
    try {
      if (fs.existsSync(this.configFile)) {
        const data = JSON.parse(fs.readFileSync(this.configFile, 'utf-8'));
        if (typeof data.enabled === 'boolean') this.enabled = data.enabled;
        if (typeof data.cosmeticEnabled === 'boolean') this.cosmeticEnabled = data.cosmeticEnabled;
        if (Array.isArray(data.customDomains)) {
          this.customDomains = Array.from(
            new Set(data.customDomains.map((d) => this._cleanDomain(d)).filter(Boolean))
          );
        }
        if (Array.isArray(data.whitelistDomains)) {
          this.whitelistDomains = Array.from(
            new Set(data.whitelistDomains.map((d) => this._cleanDomain(d)).filter(Boolean))
          );
        }
        if (Number.isFinite(data.engineUpdatedAt)) {
          this.engineUpdatedAt = data.engineUpdatedAt;
        }
        return;
      }
    } catch (err) {
      console.error('讀取廣告攔截設定失敗:', err.message);
    }
    this._saveConfig();
  }

  _saveConfig() {
    const tmp = `${this.configFile}.tmp`;
    const payload = JSON.stringify(
      {
        enabled: this.enabled,
        cosmeticEnabled: this.cosmeticEnabled,
        customDomains: this.customDomains,
        whitelistDomains: this.whitelistDomains,
        engineUpdatedAt: this.engineUpdatedAt
      },
      null,
      2
    );
    try {
      fs.writeFileSync(tmp, payload, 'utf-8');
      fs.renameSync(tmp, this.configFile);
    } catch {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {}
      try {
        fs.writeFileSync(this.configFile, payload, 'utf-8');
      } catch (err) {
        console.error('儲存廣告攔截設定失敗:', err.message);
      }
    }
  }

  _loadCachedEngineSync() {
    try {
      if (fs.existsSync(this.engineCacheFile)) {
        const buf = fs.readFileSync(this.engineCacheFile);
        this.engine = FiltersEngine.deserialize(new Uint8Array(buf));
        this.engineStatus = 'ready';
        if (!this.engineUpdatedAt) {
          this.engineUpdatedAt = fs.statSync(this.engineCacheFile).mtimeMs;
        }
        return true;
      }
    } catch (err) {
      console.warn('讀取廣告引擎快取失敗，將重新下載:', err.message);
      this.engine = null;
    }
    this.engineStatus = 'fallback';
    return false;
  }

  async initEngine(onStatusChange) {
    this._onStatusChange = onStatusChange || this._onStatusChange;
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    const needsFetch = !this.engine || !this.engineUpdatedAt || Date.now() - this.engineUpdatedAt > sevenDaysMs;
    if (needsFetch) {
      await this.updateEngine().catch(() => {});
    }
  }

  async updateEngine() {
    this.engineStatus = 'updating';
    this.engineError = '';
    if (typeof this._onStatusChange === 'function') this._onStatusChange();

    try {
      // 載入 EasyList + EasyPrivacy + Peter Lowe + uBlock + AdGuard 完整預編譯規則庫（含元素隱藏）
      const engine = await FiltersEngine.fromPrebuiltAdsAndTracking(fetch);
      const serialized = engine.serialize();
      const tmpBin = `${this.engineCacheFile}.tmp`;
      fs.writeFileSync(tmpBin, Buffer.from(serialized));
      fs.renameSync(tmpBin, this.engineCacheFile);

      this.engine = engine;
      this.engineUpdatedAt = Date.now();
      this.engineStatus = 'ready';
      this._saveConfig();
      if (typeof this._onStatusChange === 'function') this._onStatusChange();
      return { ok: true, updatedAt: this.engineUpdatedAt };
    } catch (err) {
      this.engineError = err.message || '下載規則失敗';
      this.engineStatus = this.engine ? 'ready' : 'fallback';
      if (typeof this._onStatusChange === 'function') this._onStatusChange();
      return { ok: false, message: this.engineError };
    }
  }

  _cleanDomain(input) {
    let raw = String(input || '').trim().toLowerCase();
    if (!raw) return '';
    try {
      const host = raw.includes('://') ? new URL(raw).hostname : raw.split('/')[0];
      raw = host;
    } catch {
      raw = raw.split('/')[0];
    }
    raw = raw
      .replace(/^\*\./, '')
      .replace(/^www\./, '')
      .replace(/:\d+$/, '')
      .replace(/[^a-z0-9.-]/g, '')
      .replace(/^\.+|\.+$/g, '');
    return raw;
  }

  _isValidDomain(domain) {
    return Boolean(domain && domain.includes('.') && !domain.includes('..') && /^[a-z0-9.-]+$/.test(domain));
  }

  _rebuildSets() {
    this.domainSet = new Set([...DEFAULT_BLOCKED_DOMAINS, ...this.customDomains]);
    this.whitelistSet = new Set(this.whitelistDomains);
  }

  _hostMatchesSet(hostname, targetSet) {
    if (!hostname || targetSet.size === 0) return false;
    const clean = hostname.toLowerCase().replace(/^www\./, '');
    const parts = clean.split('.');
    for (let i = 0; i < parts.length - 1; i++) {
      const candidate = parts.slice(i).join('.');
      if (targetSet.has(candidate)) return true;
    }
    return targetSet.has(clean);
  }

  _isProtectedRequest(urlString, hostname) {
    const h = (hostname || '').toLowerCase();
    for (const p of PROTECTED_HOSTS) {
      if (h === p || h.endsWith('.' + p)) return true;
    }
    if (/\/recaptcha\/|\/turnstile\/|\/cdn-cgi\/challenge-platform/i.test(urlString)) {
      return true;
    }
    return false;
  }

  _extractRootDomain(hostname) {
    const parts = String(hostname || '').toLowerCase().split('.').filter(Boolean);
    if (parts.length <= 2) return parts.join('.');
    const lastTwo = parts.slice(-2).join('.');
    if (/^(com|net|org|edu|gov|idv|co)\.[a-z]{2}$/.test(lastTwo) && parts.length >= 3) {
      return parts.slice(-3).join('.');
    }
    return lastTwo;
  }

  isSiteWhitelisted(hostnameOrUrl) {
    const host = this._cleanDomain(hostnameOrUrl);
    return Boolean(host && this._hostMatchesSet(host, this.whitelistSet));
  }

  shouldBlock(urlString, resourceType, pageHost = '', pageUrl = '') {
    if (!this.enabled) return false;
    if (resourceType === 'mainFrame') return false;
    if (!urlString.startsWith('http://') && !urlString.startsWith('https://')) {
      return false;
    }

    if (pageHost && this._hostMatchesSet(pageHost, this.whitelistSet)) {
      return false;
    }

    let parsed;
    try {
      parsed = new URL(urlString);
    } catch {
      return false;
    }

    if (this._isProtectedRequest(urlString, parsed.hostname)) {
      return false;
    }

    // 1. 自訂黑名單優先攔截
    if (this.customDomains.length > 0 && this._hostMatchesSet(parsed.hostname, new Set(this.customDomains))) {
      return true;
    }

    // 2. Ghostery / EasyList / EasyPrivacy 完整引擎比對
    if (this.engine) {
      try {
        const mappedType = RESOURCE_TYPE_MAP[resourceType] || 'other';
        const req = Request.fromRawDetails({
          url: urlString,
          sourceUrl: pageUrl || (pageHost ? `https://${pageHost}/` : ''),
          type: mappedType
        });
        const result = this.engine.match(req);
        if (result && result.match) return true;
      } catch {}
    }

    // 3. 輕量備援網域與路徑規則
    if (this._hostMatchesSet(parsed.hostname, this.domainSet)) return true;
    const pathAndQuery = parsed.pathname + parsed.search;
    return BLOCKED_PATH_PATTERNS.some((regex) => regex.test(pathAndQuery));
  }

  // 取得指定網頁的元素隱藏 CSS（移除空白廣告框與蓋板）
  getCosmeticCss(pageUrl) {
    if (!this.enabled || !this.cosmeticEnabled || !this.engine || !pageUrl) return '';
    if (!/^https?:\/\//i.test(pageUrl)) return '';
    let parsed;
    try {
      parsed = new URL(pageUrl);
    } catch {
      return '';
    }
    if (this._isProtectedRequest(pageUrl, parsed.hostname)) return '';
    if (this._hostMatchesSet(parsed.hostname, this.whitelistSet)) return '';

    try {
      const hostname = parsed.hostname.toLowerCase();
      const domain = this._extractRootDomain(hostname);
      const res = this.engine.getCosmeticsFilters({
        url: pageUrl,
        hostname,
        domain,
        getBaseRules: true,
        getInjectionRules: false,
        getExtendedRules: false,
        getRulesFromDOM: false,
        getRulesFromHostname: true
      });
      return (res && res.styles) || '';
    } catch {
      return '';
    }
  }

  attach(ses, onBlocked, getPageInfo) {
    ses.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, callback) => {
      let pageHost = '';
      let pageUrl = '';
      if (typeof getPageInfo === 'function' && details.webContentsId) {
        const info = getPageInfo(details.webContentsId);
        if (typeof info === 'string') {
          pageHost = info;
        } else if (info && typeof info === 'object') {
          pageHost = info.host || '';
          pageUrl = info.url || '';
        }
      }
      if (!pageHost && details.referrer) {
        try {
          pageHost = new URL(details.referrer).hostname;
          if (!pageUrl) pageUrl = details.referrer;
        } catch {}
      }

      if (this.shouldBlock(details.url, details.resourceType, pageHost, pageUrl)) {
        this.totalBlocked += 1;

        let host = details.url;
        try {
          host = new URL(details.url).hostname;
        } catch {}

        this.recentBlocked.unshift({
          host,
          url: details.url,
          type: details.resourceType,
          time: new Date().toLocaleTimeString('zh-TW', { hour12: false })
        });
        if (this.recentBlocked.length > 30) {
          this.recentBlocked.pop();
        }

        if (typeof onBlocked === 'function') {
          onBlocked(details.webContentsId);
        }
        return callback({ cancel: true });
      }

      callback({ cancel: false });
    });
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag);
    this._saveConfig();
  }

  setCosmeticEnabled(flag) {
    this.cosmeticEnabled = Boolean(flag);
    this._saveConfig();
  }

  addCustomDomain(input) {
    const domain = this._cleanDomain(input);
    if (!this._isValidDomain(domain)) {
      throw new Error('請輸入有效網域，例如 ads.example.com');
    }
    if (!this.customDomains.includes(domain)) {
      this.customDomains.push(domain);
      this._rebuildSets();
      this._saveConfig();
    }
    return domain;
  }

  removeCustomDomain(domain) {
    this.customDomains = this.customDomains.filter((d) => d !== domain);
    this._rebuildSets();
    this._saveConfig();
  }

  toggleWhitelistSite(input) {
    const domain = this._cleanDomain(input);
    if (!this._isValidDomain(domain)) {
      throw new Error('無效的網站網域');
    }
    if (this.whitelistDomains.includes(domain)) {
      this.whitelistDomains = this.whitelistDomains.filter((d) => d !== domain);
      this._rebuildSets();
      this._saveConfig();
      return { domain, whitelisted: false };
    }
    this.whitelistDomains.push(domain);
    this._rebuildSets();
    this._saveConfig();
    return { domain, whitelisted: true };
  }

  removeWhitelistDomain(domain) {
    this.whitelistDomains = this.whitelistDomains.filter((d) => d !== domain);
    this._rebuildSets();
    this._saveConfig();
  }

  clearLogs() {
    this.recentBlocked = [];
  }

  exportConfigForSync() {
    return {
      enabled: this.enabled,
      cosmeticEnabled: this.cosmeticEnabled,
      customDomains: this.customDomains,
      whitelistDomains: this.whitelistDomains
    };
  }

  importConfigFromSync(data) {
    if (!data || typeof data !== 'object') return;
    if (typeof data.enabled === 'boolean') this.enabled = data.enabled;
    if (typeof data.cosmeticEnabled === 'boolean') this.cosmeticEnabled = data.cosmeticEnabled;
    if (Array.isArray(data.customDomains)) {
      this.customDomains = Array.from(new Set(data.customDomains.map((d) => this._cleanDomain(d)).filter(Boolean)));
    }
    if (Array.isArray(data.whitelistDomains)) {
      this.whitelistDomains = Array.from(new Set(data.whitelistDomains.map((d) => this._cleanDomain(d)).filter(Boolean)));
    }
    this._rebuildSets();
    this._saveConfig();
  }

  getState() {
    return {
      enabled: this.enabled,
      cosmeticEnabled: this.cosmeticEnabled,
      engineStatus: this.engineStatus,
      engineUpdatedAt: this.engineUpdatedAt,
      engineError: this.engineError,
      totalBlocked: this.totalBlocked,
      builtinCount: DEFAULT_BLOCKED_DOMAINS.length,
      customDomains: this.customDomains,
      whitelistDomains: this.whitelistDomains,
      recentBlocked: this.recentBlocked
    };
  }
}

module.exports = AdBlocker;
