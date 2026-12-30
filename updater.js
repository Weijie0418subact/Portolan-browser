const fs = require('fs');
const path = require('path');
const https = require('https');
const { spawn } = require('child_process');
const AdmZip = require('adm-zip');

const DEFAULT_REPO = 'Weijie0418subact/Portolan-browser';

function parseVersion(ver) {
  const clean = String(ver || '').trim().replace(/^v/i, '').split('-')[0];
  return clean.split('.').map((n) => parseInt(n, 10) || 0);
}

function isNewerVersion(remoteVer, currentVer) {
  const r = parseVersion(remoteVer);
  const c = parseVersion(currentVer);
  const len = Math.max(r.length, c.length, 3);
  for (let i = 0; i < len; i++) {
    const rv = r[i] || 0;
    const cv = c[i] || 0;
    if (rv > cv) return true;
    if (rv < cv) return false;
  }
  return false;
}

class GitHubUpdater {
  constructor({ app, userDataDir, appDir, currentVersion, repo = DEFAULT_REPO }) {
    this.app = app;
    this.userDataDir = userDataDir;
    this.appDir = appDir;
    this.currentVersion = currentVersion || '1.0.0';
    this.repo = repo;
    this.updatesDir = path.join(userDataDir, 'Updates');
    fs.mkdirSync(this.updatesDir, { recursive: true });

    this.state = {
      status: 'idle', // 'idle' | 'checking' | 'available' | 'up-to-date' | 'downloading' | 'applying' | 'error'
      currentVersion: this.currentVersion,
      latestVersion: '',
      releaseName: '',
      releaseNotes: '',
      releaseUrl: '',
      publishedAt: '',
      hotZipAsset: null,
      exeAsset: null,
      progress: 0,
      message: '',
      dismissedVersion: ''
    };
    this._onUpdate = null;
  }

  onChange(cb) {
    this._onUpdate = cb;
  }

  _emit() {
    if (typeof this._onUpdate === 'function') {
      this._onUpdate(this.getState());
    }
  }

  getState() {
    return {
      ...this.state,
      canHotUpdate: this._canHotUpdateAppDir(),
      isPortableExe: Boolean(process.env.PORTABLE_EXECUTABLE_FILE),
      isPackaged: Boolean(this.app && this.app.isPackaged)
    };
  }

  _canHotUpdateAppDir() {
    return Boolean(
      this.app &&
      this.app.isPackaged &&
      !process.env.PORTABLE_EXECUTABLE_FILE &&
      fs.existsSync(path.join(this.appDir, 'main.js'))
    );
  }

  dismissCurrent() {
    if (this.state.latestVersion) {
      this.state.dismissedVersion = this.state.latestVersion;
      this._emit();
    }
  }

  _requestJson(urlString) {
    return new Promise((resolve, reject) => {
      const req = https.get(
        urlString,
        {
          headers: {
            'User-Agent': `Portolan/${this.currentVersion}`,
            Accept: 'application/vnd.github+json'
          }
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf-8');
            if (res.statusCode !== 200) {
              return reject(new Error(`GitHub API 回應 HTTP ${res.statusCode}`));
            }
            try {
              resolve(JSON.parse(text));
            } catch {
              reject(new Error('無法解析 GitHub Release 資料'));
            }
          });
          res.on('error', reject);
        }
      );
      req.on('error', reject);
      req.setTimeout(15000, () => req.destroy(new Error('檢查更新逾時')));
    });
  }

  _downloadFile(urlString, destPath, expectedSize, onProgress, maxRedirects = 6) {
    const partPath = `${destPath}.${Date.now()}.part`;
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch {}
      };
      const follow = (curUrl, depth) => {
        if (depth > maxRedirects) {
          cleanup();
          return reject(new Error('下載重新導向次數過多'));
        }
        const req = https.get(
          curUrl,
          {
            headers: {
              'User-Agent': `Portolan/${this.currentVersion}`,
              Accept: 'application/octet-stream'
            }
          },
          (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
              res.resume();
              return follow(new URL(res.headers.location, curUrl).href, depth + 1);
            }
            if (res.statusCode !== 200) {
              res.resume();
              cleanup();
              return reject(new Error(`下載失敗 HTTP ${res.statusCode}`));
            }
            const headerLen = parseInt(res.headers['content-length'] || '0', 10) || 0;
            const total = headerLen || expectedSize || 0;
            let received = 0;
            const out = fs.createWriteStream(partPath);
            res.on('data', (chunk) => {
              received += chunk.length;
              if (total > 0 && typeof onProgress === 'function') {
                onProgress(Math.min(100, Math.round((received / total) * 100)));
              }
            });
            res.pipe(out);
            out.on('finish', () => {
              out.close(() => {
                // 嚴格校驗下載位元組完整性，絕不讓不完整的檔案覆蓋原程式
                const actualSize = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
                if (actualSize === 0 || (expectedSize > 0 && actualSize !== expectedSize) || (headerLen > 0 && actualSize !== headerLen)) {
                  cleanup();
                  return reject(new Error(`檔案下載不完整（預期 ${expectedSize || headerLen} bytes，實際 ${actualSize} bytes）`));
                }
                try {
                  fs.renameSync(partPath, destPath);
                  resolve({ path: destPath, size: actualSize });
                } catch (err) {
                  cleanup();
                  reject(err);
                }
              });
            });
            out.on('error', (err) => { cleanup(); reject(err); });
            res.on('error', (err) => { cleanup(); reject(err); });
          }
        );
        req.on('error', (err) => { cleanup(); reject(err); });
        req.setTimeout(120000, () => {
          req.destroy(new Error('下載更新檔逾時'));
          cleanup();
        });
      };
      follow(urlString, 0);
    });
  }

  async checkForUpdates(silent = false) {
    this.state.status = 'checking';
    this.state.message = '正在檢查 GitHub 最新版本...';
    this._emit();

    try {
      const rel = await this._requestJson(`https://api.github.com/repos/${this.repo}/releases/latest`);
      const latestVer = String(rel.tag_name || rel.name || '').replace(/^v/i, '');
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      const hotZip = assets.find((a) => /portolan-app-update\.zip$/i.test(a.name || '')) || null;
      const exeAsset = assets.find((a) => /\.exe$/i.test(a.name || '')) || null;

      this.state.latestVersion = latestVer;
      this.state.releaseName = rel.name || `v${latestVer}`;
      this.state.releaseNotes = rel.body || '';
      this.state.releaseUrl = rel.html_url || `https://github.com/${this.repo}/releases`;
      this.state.publishedAt = rel.published_at || '';
      this.state.hotZipAsset = hotZip ? { name: hotZip.name, url: hotZip.browser_download_url, size: hotZip.size } : null;
      this.state.exeAsset = exeAsset ? { name: exeAsset.name, url: exeAsset.browser_download_url, size: exeAsset.size } : null;

      if (latestVer && isNewerVersion(latestVer, this.currentVersion)) {
        this.state.status = 'available';
        this.state.message = `發現新版本 v${latestVer}（目前 v${this.currentVersion}）`;
        if (!silent) this.state.dismissedVersion = '';
      } else {
        this.state.status = 'up-to-date';
        this.state.message = `目前已是最新版本 (v${this.currentVersion})`;
      }
      this._emit();
      return { ok: true, state: this.getState() };
    } catch (err) {
      this.state.status = 'error';
      this.state.message = silent ? '' : `檢查更新失敗：${err.message}`;
      this._emit();
      return { ok: false, message: err.message, state: this.getState() };
    }
  }

  _safeExtractAppZip(zipPath, targetDir) {
    const zip = new AdmZip(zipPath);
    const resolvedTarget = path.resolve(targetDir);
    for (const entry of zip.getEntries()) {
      const dest = path.resolve(resolvedTarget, entry.entryName);
      if (dest !== resolvedTarget && !dest.startsWith(resolvedTarget + path.sep)) {
        throw new Error(`更新包包含不安全路徑：${entry.entryName}`);
      }
    }
    zip.extractAllTo(resolvedTarget, true);
  }

  async downloadAndApplyUpdate(onBeforeExit) {
    if (this.state.status === 'downloading' || this.state.status === 'applying') {
      return { ok: false, message: '更新正在進行中，請稍候' };
    }

    if (!this.state.latestVersion || !isNewerVersion(this.state.latestVersion, this.currentVersion)) {
      const check = await this.checkForUpdates(false);
      if (!check.ok || this.state.status !== 'available') {
        return { ok: false, message: this.state.message || '目前沒有可用的新版本' };
      }
    }

    // 情境 1：未封裝目錄版 (win-unpacked) 且有輕量熱更新包 -> 極速熱更新並重啟
    if (this._canHotUpdateAppDir() && this.state.hotZipAsset) {
      this.state.status = 'downloading';
      this.state.progress = 0;
      this.state.message = `正在下載熱更新套件 (${this.state.hotZipAsset.name})...`;
      this._emit();

      const zipDest = path.join(this.updatesDir, `app_${this.state.latestVersion}.zip`);
      try {
        await this._downloadFile(this.state.hotZipAsset.url, zipDest, this.state.hotZipAsset.size || 0, (pct) => {
          this.state.progress = pct;
          this._emit();
        });
        this.state.status = 'applying';
        this.state.message = '正在套用熱更新並重啟 Portolan...';
        this._emit();

        this._safeExtractAppZip(zipDest, this.appDir);
        try { fs.unlinkSync(zipDest); } catch {}
        if (typeof onBeforeExit === 'function') {
          try { onBeforeExit(); } catch {}
        }

        try { this.app.releaseSingleInstanceLock(); } catch {}
        this.app.relaunch();
        this.app.exit(0);
        return { ok: true, mode: 'hot-zip' };
      } catch (err) {
        this.state.status = 'error';
        this.state.message = `熱更新失敗：${err.message}`;
        this._emit();
        return { ok: false, message: err.message };
      }
    }

    // 情境 2：單一攜帶版 .exe -> 下載新版 .exe，透過隱藏的 VBS + PowerShell 腳本無彈窗替換並重啟
    const portableExePath = process.env.PORTABLE_EXECUTABLE_FILE;
    if (portableExePath && this.state.exeAsset && process.platform === 'win32') {
      this.state.status = 'downloading';
      this.state.progress = 0;
      this.state.message = `正在下載新版執行檔 (${this.state.exeAsset.name})...`;
      this._emit();

      const downloadedExe = path.join(this.updatesDir, this.state.exeAsset.name);
      const expectedExeSize = this.state.exeAsset.size || 0;
      try {
        const dlInfo = await this._downloadFile(this.state.exeAsset.url, downloadedExe, expectedExeSize, (pct) => {
          this.state.progress = pct;
          this._emit();
        });

        // 驗證為有效 Windows PE 執行檔 (MZ) 且大小相符
        const fd = fs.openSync(downloadedExe, 'r');
        const head = Buffer.alloc(2);
        fs.readSync(fd, head, 0, 2, 0);
        fs.closeSync(fd);
        if (head.toString('ascii') !== 'MZ' || dlInfo.size < 10 * 1024 * 1024) {
          try { fs.unlinkSync(downloadedExe); } catch {}
          throw new Error('下載的執行檔格式或大小異常');
        }

        this.state.status = 'applying';
        this.state.message = '下載校驗完成，正在背景替換並重啟新版本...';
        this._emit();

        const targetDir = path.dirname(portableExePath);
        const targetNewExe = path.join(targetDir, this.state.exeAsset.name);
        const vbsPath = path.join(this.updatesDir, 'launch-update.vbs');
        const logPath = path.join(this.updatesDir, 'last-update.log');

        const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;
        const psScript = [
          `$ErrorActionPreference = 'Continue'`,
          `$logFile = ${psQuote(logPath)}`,
          `function Write-Log($m) { Add-Content -LiteralPath $logFile -Value ("[" + (Get-Date -Format 'HH:mm:ss') + "] " + $m) -Encoding UTF8 }`,
          `Set-Content -LiteralPath $logFile -Value ("[" + (Get-Date -Format 'HH:mm:ss') + "] Start update to ${this.state.latestVersion} (expected ${dlInfo.size} bytes)") -Encoding UTF8`,
          `$targetPid = ${process.pid}`,
          `$expectedBytes = ${dlInfo.size}`,
          `$newSrc = ${psQuote(downloadedExe)}`,
          `$newDst = ${psQuote(targetNewExe)}`,
          `$oldExe = ${psQuote(portableExePath)}`,
          `$vbsSelf = ${psQuote(vbsPath)}`,
          `Write-Log "Waiting for PID $targetPid to exit..."`,
          `try { Wait-Process -Id $targetPid -Timeout 12 -ErrorAction SilentlyContinue } catch {}`,
          `Start-Sleep -Milliseconds 900`,
          `$moved = $false`,
          `for ($i = 0; $i -lt 20; $i++) {`,
          `  try {`,
          `    if (Test-Path -LiteralPath $newSrc) {`,
          `      $srcLen = (Get-Item -LiteralPath $newSrc).Length`,
          `      if ($srcLen -ne $expectedBytes) { Write-Log "Size mismatch: $srcLen != $expectedBytes"; break }`,
          `      Copy-Item -LiteralPath $newSrc -Destination $newDst -Force -ErrorAction Stop`,
          `      $dstLen = (Get-Item -LiteralPath $newDst).Length`,
          `      if ($dstLen -eq $expectedBytes) {`,
          `        Remove-Item -LiteralPath $newSrc -Force -ErrorAction SilentlyContinue`,
          `        $moved = $true`,
          `        break`,
          `      }`,
          `    }`,
          `  } catch {`,
          `    Write-Log ("Copy retry " + $i + ": " + $_.Exception.Message)`,
          `    Start-Sleep -Milliseconds 350`,
          `  }`,
          `}`,
          `if ($moved) {`,
          `  Write-Log "Verified new exe at $newDst ($expectedBytes bytes)"`,
          `  if ($oldExe.ToLower() -ne $newDst.ToLower()) {`,
          `    for ($j = 0; $j -lt 12; $j++) {`,
          `      try {`,
          `        if (Test-Path -LiteralPath $oldExe) { Remove-Item -LiteralPath $oldExe -Force -ErrorAction Stop }`,
          `        Write-Log "Removed old exe $oldExe"`,
          `        break`,
          `      } catch {`,
          `        Start-Sleep -Milliseconds 350`,
          `      }`,
          `    }`,
          `  }`,
          `  Write-Log "Launching $newDst"`,
          `  Start-Process -FilePath $newDst`,
          `} else {`,
          `  Write-Log "ERROR: Update aborted safely; original exe kept intact"`,
          `}`,
          `Remove-Item -LiteralPath $vbsSelf -Force -ErrorAction SilentlyContinue`
        ].join('\n');

        // 透過 UTF-16LE Base64 -EncodedCommand 與純 ASCII VBS 啟動，徹底支援中文路徑且在 Windows 11 完全無黑窗
        const encodedCmd = Buffer.from(psScript, 'utf16le').toString('base64');
        const vbsScript = [
          'Set sh = CreateObject("WScript.Shell")',
          `sh.Run "powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -EncodedCommand ${encodedCmd}", 0, False`
        ].join('\r\n');
        fs.writeFileSync(vbsPath, vbsScript, 'ascii');

        if (typeof onBeforeExit === 'function') {
          try { onBeforeExit(); } catch {}
        }

        const child = spawn('wscript.exe', ['//B', '//Nologo', vbsPath], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true
        });
        child.unref();

        // 立即乾淨退出舊程序，釋放單一實例鎖與外殼 exe 鎖定
        setTimeout(() => {
          this.app.exit(0);
        }, 150);

        return { ok: true, mode: 'portable-exe' };
      } catch (err) {
        this.state.status = 'error';
        this.state.message = `下載更新失敗：${err.message}`;
        this._emit();
        return { ok: false, message: err.message };
      }
    }

    // 開發模式或非 Windows：開啟 Release 頁面
    return {
      ok: false,
      openUrl: this.state.releaseUrl,
      message: this.app.isPackaged
        ? '找不到對應平台的可自動套用更新包，請從 GitHub Releases 下載新版。'
        : '開發模式不自動覆寫原始碼，已準備前往 GitHub Releases 頁面。'
    };
  }
}

module.exports = { GitHubUpdater, isNewerVersion };
