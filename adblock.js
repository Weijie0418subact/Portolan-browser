const fs = require('fs');
const path = require('path');

const DEFAULT_BLOCKED_DOMAINS = [
  // Google 廣告與分析
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'adservice.google.com',
  'google-analytics.com',
  'googletagmanager.com',
  'googletagservices.com',
  // 社群與行為追蹤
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
  // 常見第三方廣告聯播網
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

class AdBlocker {
  constructor(userDataDir) {
    this.configFile = path.join(userDataDir, 'adblock.json');
    this.enabled = true;
    this.customDomains = [];
    this.whitelistDomains = [];
    this.domainSet = new Set();
    this.whitelistSet = new Set();
    this.totalBlocked = 0;
    this.recentBlocked = []; // 保留最近 30 筆攔截紀錄

    this._loadConfig();
    this._rebuildSets();
  }

  _loadConfig() {
    try {
      if (fs.existsSync(this.configFile)) {
        const data = JSON.parse(fs.readFileSync(this.configFile, 'utf-8'));
        if (typeof data.enabled === 'boolean') this.enabled = data.enabled;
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
        customDomains: this.customDomains,
        whitelistDomains: this.whitelistDomains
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

  isSiteWhitelisted(hostnameOrUrl) {
    const host = this._cleanDomain(hostnameOrUrl);
    return Boolean(host && this._hostMatchesSet(host, this.whitelistSet));
  }

  shouldBlock(urlString, resourceType, pageHost = '') {
    if (!this.enabled) return false;
    // 不攔截主頁面本身，避免手動輸入網址時被擋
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

    if (this._hostMatchesSet(parsed.hostname, this.domainSet)) return true;

    const pathAndQuery = parsed.pathname + parsed.search;
    return BLOCKED_PATH_PATTERNS.some((regex) => regex.test(pathAndQuery));
  }

  attach(ses, onBlocked, getPageHost) {
    ses.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, callback) => {
      let pageHost = '';
      if (typeof getPageHost === 'function' && details.webContentsId) {
        pageHost = getPageHost(details.webContentsId) || '';
      }
      if (!pageHost && details.referrer) {
        try {
          pageHost = new URL(details.referrer).hostname;
        } catch {}
      }

      if (this.shouldBlock(details.url, details.resourceType, pageHost)) {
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

  getState() {
    return {
      enabled: this.enabled,
      totalBlocked: this.totalBlocked,
      builtinCount: DEFAULT_BLOCKED_DOMAINS.length,
      customDomains: this.customDomains,
      whitelistDomains: this.whitelistDomains,
      recentBlocked: this.recentBlocked
    };
  }
}

module.exports = AdBlocker;
