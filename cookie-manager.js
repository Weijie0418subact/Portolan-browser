const fs = require('fs');
const path = require('path');

function makeRuleId(prefix = 'ck') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function normalizeDomain(raw) {
  return String(raw || '').trim().toLowerCase().replace(/^\.+/, '');
}

function cookieKey(domain, name, cookiePath = '/') {
  return `${normalizeDomain(domain)}|${String(name || '')}|${String(cookiePath || '/')}`;
}

function normalizeSameSite(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'strict') return 'strict';
  if (s === 'lax') return 'lax';
  if (s === 'none' || s === 'no_restriction') return 'no_restriction';
  return 'unspecified';
}

function buildCookieUrl(c, fallbackUrl = '') {
  const rawDomain = String(c.domain || '').trim();
  let host = rawDomain.replace(/^\.+/, '');
  if (!host && fallbackUrl) {
    try {
      host = new URL(fallbackUrl).hostname;
    } catch {}
  }
  if (!host) throw new Error('Cookie 缺少有效的網域 (domain)');

  const sameSite = normalizeSameSite(c.sameSite);
  const name = String(c.name || '');
  const forceSecure =
    Boolean(c.secure) ||
    sameSite === 'no_restriction' ||
    name.startsWith('__Secure-') ||
    name.startsWith('__Host-');
  const proto = forceSecure ? 'https://' : 'http://';
  const cookiePath = name.startsWith('__Host-')
    ? '/'
    : c.path && String(c.path).startsWith('/')
      ? String(c.path)
      : '/';
  return {
    url: `${proto}${host}${cookiePath}`,
    host,
    cookiePath,
    forceSecure,
    sameSite
  };
}

function buildSetDetails(c, fallbackUrl = '') {
  const name = String(c.name ?? '').trim();
  if (!name) throw new Error('Cookie 名稱 (name) 不可為空');

  const { url, host, cookiePath, forceSecure, sameSite } = buildCookieUrl(c, fallbackUrl);
  const isHostPrefix = name.startsWith('__Host-');
  const hostOnly = isHostPrefix ? true : Boolean(c.hostOnly);

  const details = {
    url,
    name,
    value: String(c.value ?? ''),
    path: cookiePath,
    secure: forceSecure,
    httpOnly: Boolean(c.httpOnly),
    sameSite
  };

  // hostOnly 為 true 或 __Host- 前綴時不可傳 domain，讓 Chromium 建立精確主機限定 Cookie
  if (!hostOnly) {
    const rawDomain = String(c.domain || '').trim();
    details.domain = rawDomain || host;
  }

  const isSession = Boolean(c.session);
  if (!isSession && c.expirationDate !== undefined && c.expirationDate !== null && c.expirationDate !== '') {
    const exp = Number(c.expirationDate);
    if (Number.isFinite(exp) && exp > 0) {
      details.expirationDate = exp;
    }
  }

  return details;
}

function toEditThisCookieFormat(c, index = 0) {
  return {
    domain: c.domain || '',
    expirationDate: c.session ? undefined : c.expirationDate,
    hostOnly: Boolean(c.hostOnly),
    httpOnly: Boolean(c.httpOnly),
    name: c.name || '',
    path: c.path || '/',
    sameSite: normalizeSameSite(c.sameSite),
    secure: Boolean(c.secure),
    session: Boolean(c.session),
    storeId: '0',
    value: c.value || '',
    id: index + 1
  };
}

class CookieManager {
  constructor(userDataDir) {
    this.rulesFile = path.join(userDataDir, 'cookie-rules.json');
    this.protectedMap = new Map(); // cookieKey -> saved cookie snapshot
    this.blockedRules = []; // { id, domain, name, value }
    this._internalOps = new Map(); // cookieKey -> active internal op refcount
    this._onChangeCb = null;
    this._loadRules();
  }

  _beginInternal(key) {
    if (!key) return;
    this._internalOps.set(key, (this._internalOps.get(key) || 0) + 1);
  }

  _endInternal(key) {
    if (!key) return;
    queueMicrotask(() => {
      const n = (this._internalOps.get(key) || 1) - 1;
      if (n <= 0) this._internalOps.delete(key);
      else this._internalOps.set(key, n);
    });
  }

  onChange(cb) {
    this._onChangeCb = cb;
  }

  _emitChange() {
    if (typeof this._onChangeCb === 'function') {
      try {
        this._onChangeCb();
      } catch {}
    }
  }

  _loadRules() {
    try {
      if (fs.existsSync(this.rulesFile)) {
        const raw = JSON.parse(fs.readFileSync(this.rulesFile, 'utf-8'));
        if (Array.isArray(raw.protectedCookies)) {
          for (const item of raw.protectedCookies) {
            if (item && item.domain && item.name) {
              const key = cookieKey(item.domain, item.name, item.path || '/');
              this._internalOps.delete(key);
    this.protectedMap.set(key, { ...item, key });
            }
          }
        }
        if (Array.isArray(raw.blockedRules)) {
          this.blockedRules = raw.blockedRules
            .filter((r) => r && (r.domain || r.name || r.value))
            .map((r) => ({
              id: r.id || makeRuleId('blk'),
              domain: normalizeDomain(r.domain),
              name: String(r.name || '').trim(),
              value: String(r.value || '').trim()
            }));
        }
      }
    } catch (err) {
      console.error('讀取 Cookie 保護／封鎖規則失敗:', err.message);
    }
  }

  _saveRules() {
    const tmp = `${this.rulesFile}.tmp`;
    const payload = JSON.stringify(
      {
        protectedCookies: Array.from(this.protectedMap.values()),
        blockedRules: this.blockedRules
      },
      null,
      2
    );
    try {
      fs.writeFileSync(tmp, payload, 'utf-8');
      fs.renameSync(tmp, this.rulesFile);
    } catch {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
      try { fs.writeFileSync(this.rulesFile, payload, 'utf-8'); } catch {}
    }
  }

  _matchesBlockedRule(cookie) {
    if (!cookie || this.blockedRules.length === 0) return false;
    const cDomain = normalizeDomain(cookie.domain);
    const cName = String(cookie.name || '');
    const cValue = String(cookie.value || '');
    return this.blockedRules.some((r) => {
      const domainMatch = !r.domain || cDomain === r.domain || cDomain.endsWith('.' + r.domain);
      const nameMatch = !r.name || cName === r.name;
      const valueMatch = !r.value || cValue.includes(r.value);
      return domainMatch && nameMatch && valueMatch;
    });
  }

  isProtected(cookie) {
    if (!cookie) return false;
    return this.protectedMap.has(cookieKey(cookie.domain, cookie.name, cookie.path || '/'));
  }

  attach(ses) {
    if (!ses || !ses.cookies) return;
    ses.cookies.on('changed', async (_event, cookie, cause, removed) => {
      if (!cookie) return;
      const key = cookieKey(cookie.domain, cookie.name, cookie.path || '/');

      // 1. 若命中封鎖規則且剛被寫入（removed === false），立刻自動移除
      if (!removed && this._matchesBlockedRule(cookie)) {
        this._beginInternal(key);
        try {
          const { url } = buildCookieUrl(cookie);
          await ses.cookies.remove(url, cookie.name);
        } catch {} finally {
          this._endInternal(key);
        }
        return;
      }

      if (this._internalOps.has(key)) return;

      // 2. 若命中唯讀保護鎖定且網站試圖覆寫或刪除，立刻還原受保護快照
      const locked = this.protectedMap.get(key);
      if (locked) {
        const valueChanged = !removed && (cookie.value !== locked.value || Boolean(cookie.httpOnly) !== Boolean(locked.httpOnly));
        if (removed || valueChanged) {
          this._beginInternal(key);
          try {
            const details = buildSetDetails(locked);
            await ses.cookies.set(details);
          } catch {} finally {
            this._endInternal(key);
          }
        }
      }
    });
  }

  async getCookiesForUrl(ses, targetUrl) {
    if (!ses || !ses.cookies || !targetUrl || !/^https?:\/\//i.test(targetUrl)) {
      return [];
    }
    let host = '';
    try {
      host = new URL(targetUrl).hostname.toLowerCase();
    } catch {
      return [];
    }
    // 同時取得精確套用於此 URL 的 Cookie 與同網域其他路徑的 Cookie（去重），與 EditThisCookie 行為一致
    const [byUrl, all] = await Promise.all([
      ses.cookies.get({ url: targetUrl }).catch(() => []),
      ses.cookies.get({}).catch(() => [])
    ]);

    const merged = new Map();
    const addIfMatch = (c) => {
      const k = cookieKey(c.domain, c.name, c.path || '/');
      if (!merged.has(k)) {
        merged.set(k, {
          ...c,
          sameSite: normalizeSameSite(c.sameSite),
          isProtected: this.protectedMap.has(k)
        });
      }
    };

    for (const c of byUrl) addIfMatch(c);
    for (const c of all) {
      const d = normalizeDomain(c.domain);
      if (d && (host === d || host.endsWith('.' + d))) {
        addIfMatch(c);
      }
    }

    return Array.from(merged.values()).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  }

  async getAllCookies(ses) {
    if (!ses || !ses.cookies) return [];
    const all = await ses.cookies.get({});
    return all.map((c) => ({
      ...c,
      sameSite: normalizeSameSite(c.sameSite),
      isProtected: this.isProtected(c)
    }));
  }

  async saveCookie(ses, cookieData, originalCookie = null, fallbackUrl = '') {
    if (!ses || !ses.cookies) throw new Error('Session 尚未就緒');
    const newDetails = buildSetDetails(cookieData, fallbackUrl);
    const newKey = cookieKey(newDetails.domain || new URL(newDetails.url).hostname, newDetails.name, newDetails.path);

    const oldKey = originalCookie
      ? cookieKey(originalCookie.domain, originalCookie.name, originalCookie.path || '/')
      : '';
    const identityChanged = Boolean(originalCookie && oldKey !== newKey);

    this._beginInternal(newKey);
    if (oldKey) this._beginInternal(oldKey);

    try {
      if (identityChanged && originalCookie) {
        const { url: oldUrl } = buildCookieUrl(originalCookie, fallbackUrl);
        await ses.cookies.remove(oldUrl, originalCookie.name).catch(() => {});
      }

      try {
        await ses.cookies.set(newDetails);
      } catch (err) {
        // 若寫入失敗且先前已移除舊 Cookie，還原舊 Cookie 避免資料遺失
        if (identityChanged && originalCookie) {
          try {
            await ses.cookies.set(buildSetDetails(originalCookie, fallbackUrl));
          } catch {}
        }
        throw err;
      }

      // 若原 Cookie 或新 Cookie 在保護清單中，同步更新受保護快照
      const wasProtected = Boolean(oldKey && this.protectedMap.has(oldKey));
      if (wasProtected || this.protectedMap.has(newKey)) {
        if (oldKey && oldKey !== newKey) this.protectedMap.delete(oldKey);
        this.protectedMap.set(newKey, {
          key: newKey,
          domain: newDetails.domain || new URL(newDetails.url).hostname,
          name: newDetails.name,
          value: newDetails.value,
          path: newDetails.path,
          secure: newDetails.secure,
          httpOnly: newDetails.httpOnly,
          sameSite: newDetails.sameSite,
          hostOnly: !newDetails.domain,
          session: !newDetails.expirationDate,
          expirationDate: newDetails.expirationDate
        });
        this._saveRules();
      }
      this._emitChange();
      return { ok: true };
    } finally {
      this._endInternal(newKey);
      if (oldKey) this._endInternal(oldKey);
    }
  }

  async deleteCookie(ses, cookie, force = false) {
    if (!ses || !ses.cookies || !cookie) return { ok: false, message: '無效的 Cookie' };
    const key = cookieKey(cookie.domain, cookie.name, cookie.path || '/');
    if (!force && this.protectedMap.has(key)) {
      return { ok: false, protected: true, message: `Cookie「${cookie.name}」已啟用鎖定保護，請先解除鎖定再刪除` };
    }

    this._beginInternal(key);
    try {
      const { url } = buildCookieUrl(cookie);
      await ses.cookies.remove(url, cookie.name);
      if (force && this.protectedMap.has(key)) {
        this.protectedMap.delete(key);
        this._saveRules();
      }
      this._emitChange();
      return { ok: true };
    } finally {
      this._endInternal(key);
    }
  }

  async deleteAllForUrl(ses, targetUrl) {
    const list = await this.getCookiesForUrl(ses, targetUrl);
    let deleted = 0;
    let skippedProtected = 0;
    for (const c of list) {
      if (c.isProtected) {
        skippedProtected += 1;
        continue;
      }
      const res = await this.deleteCookie(ses, c, false);
      if (res.ok) deleted += 1;
    }
    this._emitChange();
    return { ok: true, deleted, skippedProtected };
  }

  toggleProtect(cookie) {
    if (!cookie || !cookie.name) throw new Error('無效的 Cookie');
    const domain = cookie.domain || '';
    const cookiePath = cookie.path || '/';
    const key = cookieKey(domain, cookie.name, cookiePath);
    if (this.protectedMap.has(key)) {
      this.protectedMap.delete(key);
      this._saveRules();
      this._emitChange();
      return { ok: true, protected: false };
    }
    this._internalOps.delete(key);
    this.protectedMap.set(key, {
      key,
      domain,
      name: cookie.name,
      value: cookie.value || '',
      path: cookiePath,
      secure: Boolean(cookie.secure),
      httpOnly: Boolean(cookie.httpOnly),
      sameSite: normalizeSameSite(cookie.sameSite),
      hostOnly: Boolean(cookie.hostOnly),
      session: Boolean(cookie.session),
      expirationDate: cookie.expirationDate
    });
    this._saveRules();
    this._emitChange();
    return { ok: true, protected: true };
  }

  removeProtectedByKey(key) {
    if (!this.protectedMap.has(key)) return false;
    this.protectedMap.delete(key);
    this._saveRules();
    this._emitChange();
    return true;
  }

  async addBlockedRule(ses, { domain = '', name = '', value = '' }) {
    const cleanDomain = normalizeDomain(domain);
    const cleanName = String(name || '').trim();
    const cleanValue = String(value || '').trim();
    if (!cleanDomain && !cleanName && !cleanValue) {
      throw new Error('請至少指定網域、Cookie 名稱或值條件');
    }
    const dup = this.blockedRules.find(
      (r) => r.domain === cleanDomain && r.name === cleanName && (r.value || '') === cleanValue
    );
    if (!dup) {
      this.blockedRules.unshift({ id: makeRuleId('blk'), domain: cleanDomain, name: cleanName, value: cleanValue });
      this._saveRules();
    }

    // 立即清理目前 Session 中符合此封鎖規則的既有 Cookie
    let removedCount = 0;
    if (ses && ses.cookies) {
      const all = await ses.cookies.get({}).catch(() => []);
      for (const c of all) {
        if (this._matchesBlockedRule(c)) {
          const r = await this.deleteCookie(ses, c, true).catch(() => ({ ok: false }));
          if (r.ok) removedCount += 1;
        }
      }
    }
    this._emitChange();
    return { ok: true, removedCount };
  }

  removeBlockedRule(id) {
    this.blockedRules = this.blockedRules.filter((r) => r.id !== id);
    this._saveRules();
    this._emitChange();
    return { ok: true };
  }

  getRules() {
    return {
      protectedCookies: Array.from(this.protectedMap.values()),
      blockedRules: this.blockedRules
    };
  }

  exportToJson(cookies) {
    const formatted = (Array.isArray(cookies) ? cookies : []).map((c, i) => toEditThisCookieFormat(c, i));
    return JSON.stringify(formatted, null, 2);
  }

  async importFromJson(ses, jsonText, fallbackUrl = '') {
    let parsed;
    try {
      parsed = JSON.parse(String(jsonText || '').trim());
    } catch {
      throw new Error('JSON 格式無效，請貼上 EditThisCookie / Cookie-Editor 相容的 JSON 陣列');
    }
    const list = Array.isArray(parsed) ? parsed : (parsed && typeof parsed === 'object' ? [parsed] : null);
    if (!list || list.length === 0) {
      throw new Error('JSON 內沒有可匯入的 Cookie 項目');
    }

    let imported = 0;
    let failed = 0;
    const errors = [];
    for (const item of list) {
      if (!item || typeof item !== 'object' || !item.name) {
        failed += 1;
        continue;
      }
      try {
        await this.saveCookie(ses, item, null, fallbackUrl);
        imported += 1;
      } catch (err) {
        failed += 1;
        if (errors.length < 5) errors.push(`${item.name}: ${err.message}`);
      }
    }
    return { ok: imported > 0, imported, failed, errors };
  }
}

module.exports = { CookieManager, buildCookieUrl, toEditThisCookieFormat };
