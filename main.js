'use strict';

const { app, BrowserWindow, ipcMain, dialog, safeStorage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { promisify } = require('node:util');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { Client } = require('minecraft-launcher-core');
const { Auth } = require('msmc');
const AdmZip = require('adm-zip');
const { autoUpdater } = require('electron-updater');

const execFileAsync = promisify(execFile);
let mainWindow;
let activeXbox = null;
let activeMinecraft = null;
let currentGameProcess = null;
let launchBusy = false;
let updaterInitialized = false;
let updaterConfigured = false;
let updateDownloaded = false;
let updateCheckPromise = null;

const appDataDir = () => path.join(app.getPath('userData'));
const settingsFile = () => path.join(appDataDir(), 'settings.json');
const sessionFile = () => path.join(appDataDir(), 'session.dat');
const offlineProfileFile = () => path.join(appDataDir(), 'offline-profile.json');

function parseUpdateSource(rawValue) {
  const raw = String(rawValue || '').trim();
  if (!raw) return { provider: 'none', configured: false };

  if (/^https:\/\//i.test(raw)) {
    let parsed;
    try { parsed = new URL(raw); } catch { throw new Error('Неверный HTTPS-адрес сервера обновлений.'); }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      throw new Error('Сервер обновлений должен быть публичным HTTPS-адресом без логина и пароля.');
    }
    const url = parsed.href.endsWith('/') ? parsed.href : `${parsed.href}/`;
    return { provider: 'generic', url, configured: true };
  }

  const match = raw.match(/^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9_.-]{1,100})$/);
  if (!match) {
    throw new Error('Укажи GitHub-репозиторий в формате владелец/репозиторий или HTTPS-ссылку на сервер обновлений.');
  }
  return { provider: 'github', owner: match[1], repo: match[2], releaseType: 'release', configured: true };
}

function readUpdateConfig() {
  const userConfigPath = path.join(appDataDir(), 'update-config.json');
  const bundledConfigPath = app.isPackaged
    ? path.join(process.resourcesPath, 'update-config.json')
    : path.join(__dirname, 'update-config.json');

  let value = null;
  for (const candidate of [userConfigPath, bundledConfigPath]) {
    try {
      value = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`Не удалось прочитать настройки обновлений: ${error.message}`);
    }
  }
  if (!value) return { provider: 'none', configured: false };

  const provider = String(value.provider || '').toLowerCase();
  if (provider === 'github') {
    const owner = String(value.owner || '').trim();
    const repo = String(value.repo || '').trim();
    if (!owner || !repo) return { provider: 'github', owner, repo, configured: false };
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner) || !/^[A-Za-z0-9_.-]{1,100}$/.test(repo)) {
      throw new Error('Некорректные владелец или имя GitHub-репозитория.');
    }
    return { provider: 'github', owner, repo, releaseType: 'release', configured: true };
  }
  if (provider === 'generic') {
    return parseUpdateSource(String(value.url || ''));
  }
  return { provider: 'none', configured: false };
}

function saveUpdateSource(rawValue) {
  const config = parseUpdateSource(rawValue);
  fs.mkdirSync(appDataDir(), { recursive: true });
  const destination = path.join(appDataDir(), 'update-config.json');
  const serializable = config.configured
    ? (config.provider === 'github'
        ? { provider: 'github', owner: config.owner, repo: config.repo, releaseType: 'release' }
        : { provider: 'generic', url: config.url })
    : { provider: 'none' };
  fs.writeFileSync(destination, JSON.stringify(serializable, null, 2), 'utf8');
  updaterConfigured = false;
  const configured = initializeAutoUpdater();
  return {
    configured,
    source: config.provider === 'github' ? `${config.owner}/${config.repo}` : (config.url || ''),
    provider: config.provider
  };
}

function initializeAutoUpdater() {
  if (!updaterInitialized) {
    updaterInitialized = true;
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.allowPrerelease = false;
    autoUpdater.disableWebInstaller = false;

    autoUpdater.on('checking-for-update', () => emit('update-status', 'Проверяю наличие обновлений лаунчера…'));
    autoUpdater.on('update-available', info => {
      updateDownloaded = false;
      emit('update-available', `Найдена новая версия лаунчера ${info.version}. Начинаю загрузку…`, { version: info.version });
    });
    autoUpdater.on('update-not-available', info => {
      emit('update-not-available', `Установлена последняя версия лаунчера (${info.version || app.getVersion()}).`);
    });
    autoUpdater.on('download-progress', progress => {
      const percent = Math.max(0, Math.min(100, Number(progress.percent) || 0));
      emit('update-progress', `Загружаю обновление лаунчера: ${percent.toFixed(0)}%`, {
        percent,
        transferred: progress.transferred || 0,
        total: progress.total || 0,
        bytesPerSecond: progress.bytesPerSecond || 0
      });
    });
    autoUpdater.on('update-downloaded', info => {
      updateDownloaded = true;
      emit('update-downloaded', `Обновление ${info.version} загружено. Нажми «Установить обновление», чтобы перезапустить лаунчер.`, { version: info.version });
    });
    autoUpdater.on('error', error => {
      emit('update-error', `Не удалось обновить лаунчер: ${error?.message || String(error)}`);
    });
  }

  try {
    const config = readUpdateConfig();
    if (!config.configured) {
      updaterConfigured = false;
      emit('update-unconfigured', 'Источник обновлений не задан. Введи публичный GitHub-репозиторий owner/repo в настройках.');
      return false;
    }
    if (config.provider === 'github') {
      autoUpdater.setFeedURL({
        provider: 'github',
        owner: config.owner,
        repo: config.repo,
        releaseType: 'release'
      });
    } else if (config.provider === 'generic') {
      autoUpdater.setFeedURL({ provider: 'generic', url: config.url });
    } else {
      updaterConfigured = false;
      return false;
    }
    updaterConfigured = true;
    return true;
  } catch (error) {
    updaterConfigured = false;
    emit('update-error', error.message || 'Некорректная настройка сервера обновлений.');
    return false;
  }
}

async function checkForLauncherUpdates(force = false) {
  if (!app.isPackaged) {
    const message = 'Проверка обновлений доступна в установленной версии лаунчера, не в режиме run-dev.';
    emit('update-unavailable-mode', message);
    return { checked: false, reason: 'development' };
  }
  if (!force && !readSettings().updates) {
    emit('update-status', 'Автоматическая проверка обновлений отключена в настройках.');
    return { checked: false, reason: 'disabled' };
  }
  if (!initializeAutoUpdater() || !updaterConfigured) {
    return { checked: false, reason: 'not-configured' };
  }
  if (updateCheckPromise) return updateCheckPromise;
  updateCheckPromise = autoUpdater.checkForUpdates()
    .then(result => ({ checked: true, updateInfo: result?.updateInfo || null }))
    .catch(error => {
      emit('update-error', `Проверка обновлений не удалась: ${error.message || error}`);
      return { checked: false, reason: 'error', message: error.message || String(error) };
    })
    .finally(() => { updateCheckPromise = null; });
  return updateCheckPromise;
}

function emit(type, message, extra = {}) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('launcher:event', {
      type,
      message: String(message || ''),
      at: new Date().toISOString(),
      ...extra
    });
  }
}

function defaultSettings() {
  return {
    version: '1.21.11',
    ram: 4,
    resolution: 'По умолчанию',
    java: '',
    gameDir: path.join(app.getPath('appData'), '.sluindlc'),
    clientJarPath: '',
    closeAfter: false,
    updates: true,
    tray: false,
    rememberVersion: true
  };
}

function readSettings() {
  try {
    const saved = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    return { ...defaultSettings(), ...saved };
  } catch {
    return defaultSettings();
  }
}

function writeSettings(value) {
  const current = readSettings();
  const next = { ...current, ...value };
  next.ram = Math.max(2, Math.min(16, Number(next.ram) || 4));
  next.version = String(next.version || '1.21.11');
  next.java = String(next.java || '').trim();
  next.gameDir = String(next.gameDir || defaultSettings().gameDir).trim();
  next.clientJarPath = String(next.clientJarPath || '').trim();
  fs.mkdirSync(appDataDir(), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 790,
    minWidth: 900,
    minHeight: 650,
    backgroundColor: '#0b0d12',
    title: 'SluinDLC Launcher',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
}

async function getMinecraftVersions() {
  const response = await fetch('https://launchermeta.mojang.com/mc/game/version_manifest_v2.json');
  if (!response.ok) throw new Error(`Не удалось получить список Minecraft (${response.status}).`);
  const manifest = await response.json();
  return (manifest.versions || [])
    .filter(v => v.type === 'release')
    .slice(0, 50)
    .map(v => ({ id: v.id, type: v.type, releaseTime: v.releaseTime }));
}

function readSavedRefreshToken() {
  if (!fs.existsSync(sessionFile())) return null;
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Windows не предоставил защищённое хранилище учётных данных. Войди заново после перезапуска.');
  }
  const encoded = fs.readFileSync(sessionFile(), 'utf8').trim();
  if (!encoded) return null;
  return safeStorage.decryptString(Buffer.from(encoded, 'base64'));
}

function makeOfflineUuid(username) {
  // Java UUID.nameUUIDFromBytes(("OfflinePlayer:" + name).getBytes(UTF_8))
  const bytes = crypto.createHash('md5').update(`OfflinePlayer:${username}`, 'utf8').digest();
  bytes[6] = (bytes[6] & 0x0f) | 0x30; // UUID version 3
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // IETF variant
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function createOfflineAccount(username) {
  const uuid = makeOfflineUuid(username);
  return {
    name: username,
    uuid,
    authenticated: true,
    type: 'offline',
    // minecraft-launcher-core authorization structure for a local/offline profile.
    authorization: {
      access_token: '0',
      client_token: crypto.randomUUID(),
      uuid,
      name: username,
      user_properties: '{}',
      meta: { type: 'mojang', demo: false }
    }
  };
}

function saveOfflineProfile(username) {
  fs.mkdirSync(appDataDir(), { recursive: true });
  fs.writeFileSync(offlineProfileFile(), JSON.stringify({ name: username }, null, 2), 'utf8');
}

function clearOfflineProfile() {
  try { fs.rmSync(offlineProfileFile(), { force: true }); } catch { /* ignore */ }
}

function restoreOfflineProfile() {
  try {
    const saved = JSON.parse(fs.readFileSync(offlineProfileFile(), 'utf8'));
    const username = String(saved.name || '').trim();
    if (!/^[A-Za-z0-9_]{3,16}$/.test(username)) return null;
    return { name: username, uuid: makeOfflineUuid(username), authenticated: true, type: 'offline' };
  } catch {
    return null;
  }
}

function saveRefreshToken(refreshToken) {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Не удалось включить безопасное хранение токена Microsoft.');
  }
  fs.mkdirSync(appDataDir(), { recursive: true });
  const encrypted = safeStorage.encryptString(refreshToken);
  fs.writeFileSync(sessionFile(), encrypted.toString('base64'), 'utf8');
}

function clearSavedSession() {
  activeXbox = null;
  activeMinecraft = null;
  try { fs.rmSync(sessionFile(), { force: true }); } catch { /* ignore */ }
}

async function checkMinecraftOwnership(minecraft) {
  const entitlements = await minecraft.entitlements();
  const owned = Array.isArray(entitlements) && entitlements.some(item =>
    ['game_minecraft', 'product_minecraft'].includes(String(item))
  );
  if (!owned) {
    throw new Error('У этого Microsoft-аккаунта не обнаружена лицензия Minecraft Java Edition. Нужен аккаунт с купленной Java Edition или активным правом доступа.');
  }
  if (minecraft.isDemo()) {
    throw new Error('Аккаунт Minecraft работает в демо-режиме. Проверь владение Minecraft Java Edition.');
  }
}

async function finishMicrosoftLogin(xbox) {
  emit('status', 'Проверяю профиль Minecraft…');
  const minecraft = await xbox.getMinecraft();
  await checkMinecraftOwnership(minecraft);
  saveRefreshToken(xbox.msToken.refresh_token);
  clearOfflineProfile();
  activeXbox = xbox;
  activeMinecraft = minecraft;
  return {
    name: minecraft.profile?.name || 'Minecraft Player',
    uuid: minecraft.profile?.id || '',
    authenticated: true,
    type: 'microsoft'
  };
}

async function restoreSession() {
  try {
    const refreshToken = readSavedRefreshToken();
    if (refreshToken) {
      emit('status', 'Восстанавливаю вход Microsoft…');
      const auth = new Auth('select_account');
      const xbox = await auth.refresh(refreshToken);
      const minecraft = await xbox.getMinecraft();
      await checkMinecraftOwnership(minecraft);
      activeXbox = xbox;
      activeMinecraft = minecraft;
      saveRefreshToken(xbox.msToken.refresh_token);
      clearOfflineProfile();
      return {
        name: minecraft.profile?.name || 'Minecraft Player',
        uuid: minecraft.profile?.id || '',
        authenticated: true,
        type: 'microsoft'
      };
    }
  } catch (error) {
    clearSavedSession();
    emit('log', `Сохранённый вход Microsoft не восстановлен: ${error.message}`);
  }
  return restoreOfflineProfile();
}

async function getAuthenticatedMinecraft() {
  if (activeXbox && activeMinecraft) {
    try {
      if (activeMinecraft.validate()) return activeMinecraft;
      await activeXbox.refresh();
      activeMinecraft = await activeXbox.getMinecraft();
      await checkMinecraftOwnership(activeMinecraft);
      saveRefreshToken(activeXbox.msToken.refresh_token);
      return activeMinecraft;
    } catch {
      activeXbox = null;
      activeMinecraft = null;
    }
  }
  const token = readSavedRefreshToken();
  if (!token) throw new Error('Сначала нажми «Войти через Microsoft».');
  const auth = new Auth('select_account');
  activeXbox = await auth.refresh(token);
  activeMinecraft = await activeXbox.getMinecraft();
  await checkMinecraftOwnership(activeMinecraft);
  saveRefreshToken(activeXbox.msToken.refresh_token);
  return activeMinecraft;
}

async function getLaunchIdentity() {
  if (activeXbox && activeMinecraft || fs.existsSync(sessionFile())) {
    const minecraft = await getAuthenticatedMinecraft();
    return {
      name: minecraft.profile?.name || 'Minecraft Player',
      authorization: minecraft.mclc()
    };
  }
  const offline = restoreOfflineProfile();
  if (!offline) {
    throw new Error('Сначала введи игровой ник в поле «Войти по нику» или выполни вход Microsoft.');
  }
  const offlineAccount = createOfflineAccount(offline.name);
  return { name: offlineAccount.name, authorization: offlineAccount.authorization };
}

function javaExecutableForVersionCheck(javaExecutable) {
  const resolved = path.resolve(javaExecutable);
  if (path.basename(resolved).toLowerCase() === 'javaw.exe') {
    const consoleJava = path.join(path.dirname(resolved), 'java.exe');
    if (fs.existsSync(consoleJava)) return consoleJava;
    throw new Error('Для проверки версии выбери java.exe (рядом с javaw.exe).');
  }
  return javaExecutable;
}

function javaExecutableForGame(javaExecutable) {
  if (!javaExecutable || javaExecutable === 'java') return javaExecutable || 'java';
  const resolved = path.resolve(javaExecutable);
  if (path.basename(resolved).toLowerCase() === 'java.exe') {
    const windowedJava = path.join(path.dirname(resolved), 'javaw.exe');
    if (fs.existsSync(windowedJava)) return windowedJava;
  }
  return javaExecutable;
}

async function validateClientJar(jarPath, selectedVersion, javaPath) {
  if (!jarPath || !fs.existsSync(jarPath)) {
    throw new Error('Сначала выбери файл sluindlc-56.0.0.jar в настройках лаунчера.');
  }
  if (path.extname(jarPath).toLowerCase() !== '.jar') {
    throw new Error('Файл клиента должен иметь расширение .jar.');
  }
  let metadata;
  try {
    const zip = new AdmZip(jarPath);
    const entry = zip.getEntry('fabric.mod.json');
    if (!entry) throw new Error('В JAR отсутствует fabric.mod.json.');
    metadata = JSON.parse(entry.getData().toString('utf8'));
  } catch (error) {
    throw new Error(`Не удалось прочитать мод клиента: ${error.message}`);
  }

  const mcDependency = metadata.depends?.minecraft;
  const requiredMatch = typeof mcDependency === 'string' ? mcDependency.match(/(\d+\.\d+\.\d+)/) : null;
  if (requiredMatch && selectedVersion !== requiredMatch[1]) {
    throw new Error(`Эта сборка SluinDLC требует Minecraft ${requiredMatch[1]}. Сейчас выбрана версия ${selectedVersion}.`);
  }

  const javaExecutable = javaExecutableForVersionCheck(javaPath || 'java');
  let javaOutput = '';
  try {
    const result = await execFileAsync(javaExecutable, ['-version'], { timeout: 10000, windowsHide: true });
    javaOutput = `${result.stdout || ''}\n${result.stderr || ''}`;
  } catch (error) {
    javaOutput = `${error.stdout || ''}\n${error.stderr || ''}`;
    if (!javaOutput.trim()) {
      throw new Error('Java не найдена. Установи Java 21 (64-bit) и укажи javaw.exe или java.exe в настройках.');
    }
  }
  const versionMatch = javaOutput.match(/version "?(\d+)(?:\.\d+)?/i);
  const javaMajor = versionMatch ? Number(versionMatch[1]) : 0;
  if (javaMajor < 21) {
    throw new Error(`Для SluinDLC нужна Java 21 или новее. Обнаружена Java ${javaMajor || 'неизвестной версии'}.`);
  }
  return metadata;
}

async function removeFabricPlaceholderJar(jarPath) {
  // Fabric's profile ZIP may contain an empty placeholder JAR. MCLC treats any
  // existing <profileId>.jar as the actual Minecraft client and puts it on the
  // classpath. A fabricated empty/manifest-only JAR therefore prevents Fabric
  // from locating MinecraftGameProvider. Remove only our old placeholder (or a
  // zero-byte/corrupt file); keep a real client JAR so later launches do not
  // download it again.
  if (!fs.existsSync(jarPath)) return;

  let shouldRemove = false;
  try {
    const stat = await fs.promises.stat(jarPath);
    if (stat.size < 22) {
      shouldRemove = true;
    } else {
      const zip = new AdmZip(jarPath);
      const manifest = zip.getEntry('META-INF/MANIFEST.MF');
      if (manifest) {
        const text = manifest.getData().toString('utf8');
        if (text.includes('Created-By: SluinDLC Launcher')) shouldRemove = true;
      }
    }
  } catch {
    // Invalid ZIP/JAR: let MCLC download a fresh Mojang client JAR.
    shouldRemove = true;
  }

  if (shouldRemove) {
    await fs.promises.rm(jarPath, { force: true });
    emit('log', `Удалена старая заглушка Fabric: ${path.basename(jarPath)}. Вместо неё будет загружен настоящий Minecraft client JAR.`);
  }
}

async function installFabricProfile(gameDir, mcVersion) {
  emit('status', `Получаю совместимую версию Fabric для Minecraft ${mcVersion}…`);
  const listUrl = `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mcVersion)}`;
  const listResponse = await fetch(listUrl);
  if (!listResponse.ok) throw new Error(`Fabric не поддерживает Minecraft ${mcVersion} или сервер Fabric недоступен.`);
  const loaders = await listResponse.json();
  const selected = loaders.find(x => x.loader?.stable) || loaders[0];
  if (!selected?.loader?.version) throw new Error(`Не найдена версия Fabric для Minecraft ${mcVersion}.`);

  const loaderVersion = selected.loader.version;
  const baseUrl = `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mcVersion)}/${encodeURIComponent(loaderVersion)}`;
  const profileResponse = await fetch(`${baseUrl}/profile/json`);
  if (!profileResponse.ok) throw new Error('Не удалось получить профиль Fabric.');
  const profile = await profileResponse.json();
  if (!profile.id || !/^[A-Za-z0-9._+-]+$/.test(profile.id)) {
    throw new Error('Fabric вернул некорректный идентификатор профиля.');
  }
  if (profile.inheritsFrom !== mcVersion) {
    throw new Error(`Профиль Fabric не наследует Minecraft ${mcVersion}; запуск остановлен для защиты от повреждённой установки.`);
  }

  const versionDir = path.join(gameDir, 'versions', profile.id);
  const exactJson = path.join(versionDir, `${profile.id}.json`);
  const exactJar = path.join(versionDir, `${profile.id}.jar`);
  await fs.promises.mkdir(versionDir, { recursive: true });

  // Use the official profile JSON endpoint directly. Avoid extracting profile/zip,
  // whose dummy JAR can be zero bytes and later causes ZipException in Fabric Loader.
  await fs.promises.writeFile(exactJson, `${JSON.stringify(profile, null, 2)}\n`, 'utf8');
  await removeFabricPlaceholderJar(exactJar);

  // Verify the profile metadata. Do NOT create a fake JAR here: MCLC uses the
  // profile-named JAR as the Minecraft client artifact and downloads the real
  // Mojang client JAR itself when that path is absent.
  const savedProfile = JSON.parse(await fs.promises.readFile(exactJson, 'utf8'));
  if (savedProfile.id !== profile.id || savedProfile.inheritsFrom !== mcVersion) {
    throw new Error('Профиль Fabric не прошёл проверку после сохранения.');
  }
  if (fs.existsSync(exactJar)) {
    const stat = await fs.promises.stat(exactJar);
    if (stat.size < 1024 * 1024) {
      throw new Error('В папке Fabric остался слишком маленький JAR вместо клиентского Minecraft. Удали профиль Fabric и повтори установку.');
    }
  }

  emit('status', `Fabric ${loaderVersion} подготовлен. Настоящий клиентский JAR Minecraft будет установлен при загрузке версии.`);
  return profile.id;
}

async function installClientMod(jarPath, gameDir, metadata) {
  const modsDir = path.join(gameDir, 'mods');
  await fs.promises.mkdir(modsDir, { recursive: true });
  const id = String(metadata.id || 'sluindlc').replace(/[^a-z0-9._-]/gi, '_');
  const version = String(metadata.version || 'custom').replace(/[^a-z0-9._-]/gi, '_');
  const destination = path.join(modsDir, `${id}-${version}.jar`);
  if (path.resolve(jarPath).toLowerCase() !== path.resolve(destination).toLowerCase()) {
    await fs.promises.copyFile(jarPath, destination);
  }
  emit('status', `Клиент ${metadata.name || 'SluinDLC'} добавлен в папку mods.`);
}

ipcMain.handle('app:startup', async () => {
  const settings = readSettings();
  const account = await restoreSession();
  const updateConfig = readUpdateConfig();
  const updateSource = updateConfig.provider === 'github' && updateConfig.configured
    ? `${updateConfig.owner}/${updateConfig.repo}`
    : (updateConfig.provider === 'generic' && updateConfig.configured ? updateConfig.url : '');
  return { settings, account, launcherVersion: app.getVersion(), packaged: app.isPackaged, updateSource };
});

ipcMain.handle('launcher:update-check', async () => checkForLauncherUpdates(true));
ipcMain.handle('launcher:update-install', async () => {
  if (!updateDownloaded) throw new Error('Обновление ещё не загружено.');
  autoUpdater.quitAndInstall(false, true);
  return { installing: true };
});

ipcMain.handle('launcher:update-source-save', async (_event, source) => {
  const result = saveUpdateSource(source);
  if (result.configured) emit('update-status', `Источник обновлений подключён: ${result.source}`);
  return result;
});

ipcMain.handle('minecraft:versions', async () => getMinecraftVersions());

ipcMain.handle('settings:save', async (_event, settings) => writeSettings(settings || {}));

ipcMain.handle('dialog:client-jar', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Выбери файл клиента SluinDLC',
    properties: ['openFile'],
    filters: [{ name: 'Minecraft мод (JAR)', extensions: ['jar'] }]
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const updated = writeSettings({ clientJarPath: result.filePaths[0] });
  return updated.clientJarPath;
});

ipcMain.handle('dialog:game-dir', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Папка установки Minecraft',
    properties: ['openDirectory', 'createDirectory']
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const updated = writeSettings({ gameDir: result.filePaths[0] });
  return updated.gameDir;
});

ipcMain.handle('dialog:java', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Выбери Java 21 (javaw.exe или java.exe)',
    properties: ['openFile'],
    filters: [{ name: 'Java executable', extensions: ['exe'] }]
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const updated = writeSettings({ java: result.filePaths[0] });
  return updated.java;
});

ipcMain.handle('auth:offline', async (_event, rawName) => {
  const username = String(rawName || '').trim();
  if (!/^[A-Za-z0-9_]{3,16}$/.test(username)) {
    throw new Error('Ник должен содержать от 3 до 16 символов: только английские буквы, цифры и _ .');
  }
  clearSavedSession();
  activeXbox = null;
  activeMinecraft = null;
  saveOfflineProfile(username);
  const account = createOfflineAccount(username);
  const safeAccount = { name: account.name, uuid: account.uuid, authenticated: true, type: 'offline' };
  emit('account', 'Вход по нику выполнен.', safeAccount);
  return safeAccount;
});

ipcMain.handle('auth:login', async () => {
  try {
    emit('status', 'Открываю безопасное окно Microsoft…');
    const auth = new Auth('select_account');
    const xbox = await auth.launch('electron', { width: 520, height: 720, resizable: true });
    const account = await finishMicrosoftLogin(xbox);
    emit('account', 'Вход выполнен.', account);
    return account;
  } catch (error) {
    emit('error', error.message || 'Ошибка входа Microsoft.');
    throw new Error(error.message || 'Не удалось войти через Microsoft.');
  }
});

ipcMain.handle('auth:logout', async () => {
  clearSavedSession();
  clearOfflineProfile();
  emit('account', 'Выход выполнен.', { authenticated: false });
  return true;
});

ipcMain.handle('game:play', async (_event, selectedVersion) => {
  if (launchBusy) throw new Error('Запуск уже выполняется.');
  launchBusy = true;
  try {
    const settings = readSettings();
    const version = String(selectedVersion || settings.version || '1.21.11');
    const identity = await getLaunchIdentity();
    const metadata = await validateClientJar(settings.clientJarPath, version, settings.java);
    await fs.promises.mkdir(settings.gameDir, { recursive: true });
    await installClientMod(settings.clientJarPath, settings.gameDir, metadata);
    const fabricId = await installFabricProfile(settings.gameDir, version);

    emit('status', 'Загружаю Minecraft и библиотеки. При первом запуске это может занять время…');
    const launcher = new Client();
    launcher.on('debug', message => emit('log', message));
    launcher.on('data', message => emit('log', message));
    launcher.on('progress', progress => emit('progress', 'Загрузка файлов…', { progress }));

    const options = {
      authorization: identity.authorization,
      root: settings.gameDir,
      version: { number: version, type: 'release', custom: fabricId },
      memory: { max: `${settings.ram}G`, min: '1G' },
      javaPath: javaExecutableForGame(settings.java || 'java'),
      timeout: 120000
    };
    if (settings.resolution && settings.resolution !== 'По умолчанию') {
      const parts = settings.resolution.match(/(\d+)\s*[×x]\s*(\d+)/i);
      if (parts) options.window = { width: parts[1], height: parts[2], fullscreen: false };
    }

    currentGameProcess = await launcher.launch(options);
    emit('status', 'Minecraft запущен. Приятной игры!', { account: identity.name });
    emit('game-started', 'Игра запущена.');
    currentGameProcess.once('error', error => emit('error', `Ошибка процесса Minecraft: ${error.message}`));
    currentGameProcess.once('close', (code) => {
      currentGameProcess = null;
      emit('game-exit', `Minecraft завершил работу (код ${code}).`, { code });
    });
    if (settings.closeAfter) setTimeout(() => app.quit(), 1800);
    return { started: true };
  } catch (error) {
    emit('error', error.message || 'Не удалось запустить Minecraft.');
    throw new Error(error.message || 'Не удалось запустить Minecraft.');
  } finally {
    launchBusy = false;
  }
});

app.whenReady().then(() => {
  createWindow();
  initializeAutoUpdater();
  setTimeout(() => {
    const settings = readSettings();
    if (settings.updates) checkForLauncherUpdates(false);
  }, 2500);
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
