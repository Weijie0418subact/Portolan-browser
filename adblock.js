const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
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

// 影片播放器常見 VAST/VMAP 廣告標籤與 Google IMA SDK 辨識特徵
const IMA_SDK_RE = /imasdk\.googleapis\.com\/js\/sdkloader\/ima3/i;
const VAST_XML_RE = /(\/gampad\/ads|[?&](?:output=(?:xml_)?vast|vmap|vast|ad_tag|iu=)|\/(?:vast|vmap|preroll|midroll)(?:[/?#.]|$))/i;
const VIDEO_STREAM_RE = /\.(m3u8|mpd|ts|m4s|mp4|webm|f4v)(\?|$)/i;

// 輕量標準 Google IMA3 SDK 模擬層：讓 Video.js / JWPlayer / Shaka 等播放器立即收到「無廣告可播」事件並直接播放正片，不再無限轉圈
const BUILTIN_IMA3_SHIM = `(function(){
  var w = window;
  w.google = w.google || {};
  if (w.google.ima && w.google.ima.AdsLoader) return;
  function EvtTarget(){ this._l = {}; }
  EvtTarget.prototype.addEventListener = function(t, fn){ (this._l[t] = this._l[t] || []).push(fn); };
  EvtTarget.prototype.removeEventListener = function(t, fn){ if (!this._l[t]) return; this._l[t] = this._l[t].filter(function(f){ return f !== fn; }); };
  EvtTarget.prototype._emit = function(t, ev){ (this._l[t] || []).slice().forEach(function(fn){ try { fn(ev); } catch(e){} }); };

  function AdError(msg){ this._m = msg || 'No ads'; }
  AdError.prototype.getMessage = function(){ return this._m; };
  AdError.prototype.getErrorCode = function(){ return 1009; };
  AdError.prototype.getVastErrorCode = function(){ return 303; };
  AdError.prototype.getType = function(){ return 'adLoadError'; };

  function AdErrorEvent(err){ this.type = 'adError'; this._err = err || new AdError(); }
  AdErrorEvent.Type = { AD_ERROR: 'adError' };
  AdErrorEvent.prototype.getError = function(){ return this._err; };
  AdErrorEvent.prototype.getUserRequestContext = function(){ return null; };

  function AdEvent(type){ this.type = type; }
  AdEvent.Type = {
    ALL_ADS_COMPLETED: 'allAdsCompleted', CONTENT_PAUSE_REQUESTED: 'contentPauseRequested',
    CONTENT_RESUME_REQUESTED: 'contentResumeRequested', COMPLETE: 'complete',
    LOADED: 'loaded', STARTED: 'started', SKIPPED: 'skipped', CLICK: 'click',
    FIRST_QUARTILE: 'firstQuartile', MIDPOINT: 'midpoint', THIRD_QUARTILE: 'thirdQuartile'
  };
  AdEvent.prototype.getAd = function(){ return null; };
  AdEvent.prototype.getAdData = function(){ return {}; };

  function AdsManager(){ EvtTarget.call(this); }
  AdsManager.prototype = Object.create(EvtTarget.prototype);
  AdsManager.prototype.init = function(){};
  AdsManager.prototype.start = function(){
    var self = this;
    setTimeout(function(){
      self._emit('contentResumeRequested', new AdEvent('contentResumeRequested'));
      self._emit('allAdsCompleted', new AdEvent('allAdsCompleted'));
    }, 0);
  };
  AdsManager.prototype.resize = function(){};
  AdsManager.prototype.destroy = function(){};
  AdsManager.prototype.stop = function(){};
  AdsManager.prototype.pause = function(){};
  AdsManager.prototype.resume = function(){};
  AdsManager.prototype.setVolume = function(){};
  AdsManager.prototype.getVolume = function(){ return 0; };
  AdsManager.prototype.getRemainingTime = function(){ return 0; };
  AdsManager.prototype.getCuePoints = function(){ return []; };

  function AdsManagerLoadedEvent(){ this.type = 'adsManagerLoaded'; }
  AdsManagerLoadedEvent.Type = { ADS_MANAGER_LOADED: 'adsManagerLoaded' };
  AdsManagerLoadedEvent.prototype.getAdsManager = function(){ return new AdsManager(); };
  AdsManagerLoadedEvent.prototype.getUserRequestContext = function(){ return null; };

  function AdsLoader(){ EvtTarget.call(this); }
  AdsLoader.prototype = Object.create(EvtTarget.prototype);
  AdsLoader.prototype.requestAds = function(){
    var self = this;
    setTimeout(function(){
      if ((self._l['adError'] || []).length > 0) {
        self._emit('adError', new AdErrorEvent(new AdError('Ad skipped by Portolan')));
      } else {
        self._emit('adsManagerLoaded', new AdsManagerLoadedEvent());
      }
    }, 10);
  };
  AdsLoader.prototype.contentComplete = function(){};
  AdsLoader.prototype.destroy = function(){};
  AdsLoader.prototype.getSettings = function(){ return w.google.ima.settings; };

  function AdDisplayContainer(){}
  AdDisplayContainer.prototype.initialize = function(){};
  AdDisplayContainer.prototype.destroy = function(){};

  function AdsRequest(){}
  AdsRequest.prototype.setAdWillAutoPlay = function(){};
  AdsRequest.prototype.setAdWillPlayMuted = function(){};

  function AdsRenderingSettings(){}
  function ImaSdkSettings(){}
  ImaSdkSettings.VpaidMode = { DISABLED: 0, ENABLED: 1, INSECURE: 2 };
  ImaSdkSettings.prototype.setLocale = function(){};
  ImaSdkSettings.prototype.setVpaidMode = function(){};
  ImaSdkSettings.prototype.setAutoPlayAdBreaks = function(){};
  ImaSdkSettings.prototype.setDisableCustomPlaybackForIOS10Plus = function(){};
  ImaSdkSettings.prototype.setPlayerType = function(){};
  ImaSdkSettings.prototype.setPlayerVersion = function(){};
  ImaSdkSettings.prototype.setNumRedirects = function(){};
  ImaSdkSettings.prototype.setSessionId = function(){};

  w.google.ima = {
    VERSION: '3.0.0',
    AdDisplayContainer: AdDisplayContainer,
    AdsLoader: AdsLoader,
    AdsRequest: AdsRequest,
    AdsRenderingSettings: AdsRenderingSettings,
    AdError: AdError,
    AdErrorEvent: AdErrorEvent,
    AdEvent: AdEvent,
    AdsManagerLoadedEvent: AdsManagerLoadedEvent,
    ImaSdkSettings: ImaSdkSettings,
    OmidAccessMode: { FULL: 'full', DOMAIN: 'domain', LIMITED: 'limited' },
    UiElements: { AD_ATTRIBUTION: 'adAttribution', COUNTDOWN: 'countdown' },
    ViewMode: { NORMAL: 'normal', FULLSCREEN: 'fullscreen' },
    settings: new ImaSdkSettings()
  };
})();`;

const EMPTY_VAST_XML = '<?xml version="1.0" encoding="UTF-8"?><VAST version="3.0"></VAST>';
const TINY_TRANSPARENT_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

class AdBlocker {
  constructor(userDataDir) {
    this.userDataDir = userDataDir;
    this.configFile = path.join(userDataDir, 'adblock.json');
    this.engineCacheFile = path.join(userDataDir, 'adblock-engine.bin');
    this.enabled = true;
    this.cosmeticEnabled = true;
    this.videoCompatMode = true; // 影片播放防卡頓相容模式（以安全空回應／IMA 模擬回應取代暴力斷線）
    this.customDomains = [];
    this.whitelistDomains = [];
    this.domainSet = new Set();
    this.whitelistSet = new Set();
    this.totalBlocked = 0;
    this.recentBlocked = [];

    this.engine = null;
    this.engineStatus = 'loading';
    this.engineUpdatedAt = 0;
    this.engineError = '';
    this._onStatusChange = null;
    this.dynamicShims = new Map(); // key -> { body: Buffer|string, contentType: string }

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
        if (typeof data.videoCompatMode === 'boolean') this.videoCompatMode = data.videoCompatMode;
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
        videoCompatMode: this.videoCompatMode,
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

  _registerDynamicShim(redirectObj) {
    if (!redirectObj || !redirectObj.contentType) return null;
    const rawBody = typeof redirectObj.body === 'string' ? redirectObj.body : '';
    const ct = String(redirectObj.contentType);
    const isBase64 = /;base64$/i.test(ct);
    const cleanCt = ct.replace(/;base64$/i, '').trim() || 'text/plain';
    const key = crypto.createHash('md5').update(cleanCt + '|' + rawBody).digest('hex').slice(0, 16);
    if (!this.dynamicShims.has(key)) {
      if (this.dynamicShims.size > 120) this.dynamicShims.clear();
      this.dynamicShims.set(key, {
        body: isBase64 ? Buffer.from(rawBody, 'base64') : Buffer.from(rawBody, 'utf-8'),
        contentType: cleanCt
      });
    }
    return `portolan-asset://adblock-shim/dyn-${key}`;
  }

  // 供 main.js 的 portolan-asset://adblock-shim/<name> 協定處理器呼叫
  getShimResponse(shimName) {
    const clean = String(shimName || '').replace(/^\/+/, '');
    if (clean === 'ima3.js') {
      return { body: BUILTIN_IMA3_SHIM, contentType: 'application/javascript; charset=utf-8' };
    }
    if (clean === 'vast.xml') {
      return { body: EMPTY_VAST_XML, contentType: 'application/xml; charset=utf-8' };
    }
    if (clean === 'noop.js') {
      return { body: '/* portolan noop */', contentType: 'application/javascript; charset=utf-8' };
    }
    if (clean === 'noop.json') {
      return { body: '{}', contentType: 'application/json; charset=utf-8' };
    }
    if (clean === 'noop.gif') {
      return { body: TINY_TRANSPARENT_GIF, contentType: 'image/gif' };
    }
    if (clean.startsWith('dyn-')) {
      const entry = this.dynamicShims.get(clean.slice(4));
      if (entry) return entry;
    }
    return { body: '', contentType: 'text/plain; charset=utf-8' };
  }

  // 決定如何處理被攔截請求：對於影片廣告 SDK 與 VAST 標籤改以安全替代回應取代暴力斷線，避免播放器轉圈卡死
  _resolveBlockOutcome(urlString, resourceType, engineRedirect) {
    if (!this.videoCompatMode) {
      return { action: 'cancel' };
    }

    // 1. 優先偵測 Google IMA3 影片廣告 SDK（比空白 noopjs 更完整，能直接通知播放器略過前導廣告並開始播正片）
    if (IMA_SDK_RE.test(urlString)) {
      return { action: 'redirect', redirectURL: 'portolan-asset://adblock-shim/ima3.js' };
    }

    // 2. 若 Ghostery / EasyList / uBlock 規則本身提供了 redirect 替代資源，優先使用
    if (engineRedirect) {
      const shimUrl = this._registerDynamicShim(engineRedirect);
      if (shimUrl) return { action: 'redirect', redirectURL: shimUrl };
    }

    // 3. 影片播放器 VAST / VMAP 廣告 XML 請求 -> 回傳合法空白 VAST 3.0 XML，播放器立即開始播正片
    if ((resourceType === 'xhr' || resourceType === 'other' || resourceType === 'subFrame') && VAST_XML_RE.test(urlString)) {
      return { action: 'redirect', redirectURL: 'portolan-asset://adblock-shim/vast.xml' };
    }

    return { action: 'cancel' };
  }

  evaluateRequest(urlString, resourceType, pageHost = '', pageUrl = '') {
    if (!this.enabled) return { action: 'allow' };
    if (resourceType === 'mainFrame') return { action: 'allow' };
    if (!urlString.startsWith('http://') && !urlString.startsWith('https://')) {
      return { action: 'allow' };
    }

    if (pageHost && this._hostMatchesSet(pageHost, this.whitelistSet)) {
      return { action: 'allow' };
    }

    let parsed;
    try {
      parsed = new URL(urlString);
    } catch {
      return { action: 'allow' };
    }

    if (this._isProtectedRequest(urlString, parsed.hostname)) {
      return { action: 'allow' };
    }

    // 1. 使用者自訂黑名單優先攔截
    if (this.customDomains.length > 0 && this._hostMatchesSet(parsed.hostname, new Set(this.customDomains))) {
      return this._resolveBlockOutcome(urlString, resourceType, null);
    }

    // 2. 影片相容保護：避免誤傷同站或正片串流媒體分片（m3u8 / mpd / ts / m4s）
    if (this.videoCompatMode && resourceType === 'media' && VIDEO_STREAM_RE.test(parsed.pathname)) {
      const reqRoot = this._extractRootDomain(parsed.hostname);
      const pageRoot = pageHost ? this._extractRootDomain(pageHost) : '';
      if (pageRoot && reqRoot === pageRoot) {
        return { action: 'allow' };
      }
    }

    // 3. Ghostery / EasyList / EasyPrivacy / uBlock 完整引擎比對（載入完成後即作為權威規則庫，不再以粗略備援網域誤殺已放行端點）
    if (this.engine) {
      try {
        const mappedType = RESOURCE_TYPE_MAP[resourceType] || 'other';
        const req = Request.fromRawDetails({
          url: urlString,
          sourceUrl: pageUrl || (pageHost ? `https://${pageHost}/` : ''),
          type: mappedType
        });
        const result = this.engine.match(req);
        if (result && result.exception) {
          return { action: 'allow' };
        }
        if (result && result.match) {
          return this._resolveBlockOutcome(urlString, resourceType, result.redirect);
        }
        return { action: 'allow' };
      } catch {}
    }

    // 4. 僅在尚未下載完整引擎時使用輕量離線備援規則
    if (this._hostMatchesSet(parsed.hostname, this.domainSet)) {
      return this._resolveBlockOutcome(urlString, resourceType, null);
    }
    const pathAndQuery = parsed.pathname + parsed.search;
    if (BLOCKED_PATH_PATTERNS.some((regex) => regex.test(pathAndQuery))) {
      return this._resolveBlockOutcome(urlString, resourceType, null);
    }

    return { action: 'allow' };
  }

  shouldBlock(urlString, resourceType, pageHost = '', pageUrl = '') {
    return this.evaluateRequest(urlString, resourceType, pageHost, pageUrl).action !== 'allow';
  }

  // 取得指定網頁的元素隱藏 CSS 與反防廣告偵測 Scriptlets（同步相容舊介面 getCosmeticCss）
  getCosmeticPayload(pageUrl) {
    if (!this.enabled || !this.engine || !pageUrl) return { styles: '', scripts: [] };
    if (!this.cosmeticEnabled && !this.videoCompatMode) return { styles: '', scripts: [] };
    if (!/^https?:\/\//i.test(pageUrl)) return { styles: '', scripts: [] };

    let parsed;
    try {
      parsed = new URL(pageUrl);
    } catch {
      return { styles: '', scripts: [] };
    }
    if (this._isProtectedRequest(pageUrl, parsed.hostname)) return { styles: '', scripts: [] };
    if (this._hostMatchesSet(parsed.hostname, this.whitelistSet)) return { styles: '', scripts: [] };

    try {
      const hostname = parsed.hostname.toLowerCase();
      const domain = this._extractRootDomain(hostname);
      const res = this.engine.getCosmeticsFilters({
        url: pageUrl,
        hostname,
        domain,
        getBaseRules: this.cosmeticEnabled,
        getInjectionRules: this.videoCompatMode,
        getExtendedRules: false,
        getRulesFromDOM: false,
        getRulesFromHostname: true
      });
      return {
        styles: this.cosmeticEnabled && res && res.styles ? res.styles : '',
        scripts: this.videoCompatMode && res && Array.isArray(res.scripts) ? res.scripts : []
      };
    } catch {
      return { styles: '', scripts: [] };
    }
  }

  getCosmeticCss(pageUrl) {
    return this.getCosmeticPayload(pageUrl).styles;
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

      const outcome = this.evaluateRequest(details.url, details.resourceType, pageHost, pageUrl);
      if (outcome.action !== 'allow') {
        this.totalBlocked += 1;

        let host = details.url;
        try {
          host = new URL(details.url).hostname;
        } catch {}

        this.recentBlocked.unshift({
          host,
          url: details.url,
          type: outcome.action === 'redirect' ? `${details.resourceType} (相容替代)` : details.resourceType,
          time: new Date().toLocaleTimeString('zh-TW', { hour12: false })
        });
        if (this.recentBlocked.length > 30) {
          this.recentBlocked.pop();
        }

        if (typeof onBlocked === 'function') {
          onBlocked(details.webContentsId);
        }
        if (outcome.action === 'redirect' && outcome.redirectURL) {
          return callback({ redirectURL: outcome.redirectURL });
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

  setVideoCompatMode(flag) {
    this.videoCompatMode = Boolean(flag);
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
      videoCompatMode: this.videoCompatMode,
      customDomains: this.customDomains,
      whitelistDomains: this.whitelistDomains
    };
  }

  importConfigFromSync(data) {
    if (!data || typeof data !== 'object') return;
    if (typeof data.enabled === 'boolean') this.enabled = data.enabled;
    if (typeof data.cosmeticEnabled === 'boolean') this.cosmeticEnabled = data.cosmeticEnabled;
    if (typeof data.videoCompatMode === 'boolean') this.videoCompatMode = data.videoCompatMode;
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
      videoCompatMode: this.videoCompatMode,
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
