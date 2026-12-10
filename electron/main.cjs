// Electron ana süreci: pencere, menüler, dosya diyalogları, proje dosyaları
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, net, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

const DEV_URL = process.env.VITE_DEV_SERVER_URL;
const DIST = path.join(__dirname, '..', 'dist');
let win = null;
let pendingProject = findProjectArg(process.argv);

function findProjectArg(argv) {
  return argv.slice(1).find((a) => /\.dnm$/i.test(a) && !a.startsWith('-')) || null;
}

// Tek kopya: ikinci açılışta (ör. .dnm dosyasına çift tık) var olan pencereye ilet
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    const p = findProjectArg(argv);
    if (p) win.webContents.send('menu', 'open-project-path', p);
  });
}
app.on('open-file', (e, p) => { // macOS
  e.preventDefault();
  if (win) win.webContents.send('menu', 'open-project-path', p); else pendingProject = p;
});

function send(cmd, ...args) { win?.webContents.send('menu', cmd, ...args); }

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'Dosya',
      submenu: [
        { label: 'Proje Aç…', accelerator: 'CmdOrCtrl+O', click: () => send('open-project') },
        { label: 'Projeyi Kaydet', accelerator: 'CmdOrCtrl+S', click: () => send('save-project') },
        { label: 'Farklı Kaydet…', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('save-project-as') },
        { type: 'separator' },
        { label: 'DEM Aç…', accelerator: 'CmdOrCtrl+D', click: () => send('open-dem') },
        { label: 'Ortofoto Aç…', accelerator: 'CmdOrCtrl+Shift+O', click: () => send('open-ortho') },
        { label: 'Demo Verisi', click: () => send('demo') },
        { type: 'separator' },
        { label: 'İçe Aktar (GeoJSON / CSV)…', accelerator: 'CmdOrCtrl+I', click: () => send('import') },
        {
          label: 'Dışa Aktar',
          submenu: [
            { label: 'GeoJSON…', click: () => send('export', 'geojson') },
            { label: 'CSV (koordinatlar)…', click: () => send('export', 'csv') },
            { label: 'DXF (3B)…', accelerator: 'CmdOrCtrl+E', click: () => send('export', 'dxf') },
            { type: 'separator' },
            { label: 'LandXML (yüzeyler + nesneler)…', click: () => send('export', 'landxml') },
            { label: 'Eş yükselti eğrileri (DXF)…', click: () => send('export', 'contours') },
            { label: 'Ölçüm raporu (HTML)…', accelerator: 'CmdOrCtrl+R', click: () => send('export', 'report') },
          ],
        },
        { type: 'separator' },
        isMac ? { role: 'close', label: 'Kapat' } : { role: 'quit', label: 'Çıkış' },
      ],
    },
    {
      label: 'Düzen',
      submenu: [
        { role: 'undo', label: 'Geri Al' }, { role: 'redo', label: 'Yinele' }, { type: 'separator' },
        { role: 'cut', label: 'Kes' }, { role: 'copy', label: 'Kopyala' }, { role: 'paste', label: 'Yapıştır' },
        { role: 'selectAll', label: 'Tümünü Seç' },
      ],
    },
    {
      label: 'Araçlar',
      submenu: [
        { label: 'Gezin / Seç', accelerator: 'V', registerAccelerator: false, click: () => send('tool', 'nav') },
        { label: 'Nokta Oku', accelerator: 'P', registerAccelerator: false, click: () => send('tool', 'point') },
        { label: 'Çoklu Çizgi', accelerator: 'L', registerAccelerator: false, click: () => send('tool', 'polyline') },
        { label: 'Kapalı Alan', accelerator: 'A', registerAccelerator: false, click: () => send('tool', 'polygon') },
      ],
    },
    {
      label: 'Analiz',
      submenu: [
        { label: 'Eş yükselti eğrileri', accelerator: 'C', registerAccelerator: false, click: () => send('contours') },
        { label: 'Köşelere yakala', accelerator: 'S', registerAccelerator: false, click: () => send('snap') },
        { type: 'separator' },
        { label: 'Karşılaştırma DEM\'i ekle…', click: () => send('compare') },
        { label: 'Nesnelerden TIN oluştur', click: () => send('tin') },
        { type: 'separator' },
        { label: 'Harita: yok', click: () => send('map', '') },
        { label: 'Harita: yükseklik', click: () => send('map', 'elev') },
        { label: 'Harita: eğim', click: () => send('map', 'slope') },
      ],
    },
    {
      label: 'Görünüm',
      submenu: [
        { label: 'Tümünü Göster', accelerator: 'F', registerAccelerator: false, click: () => send('fit') },
        { label: 'Üstten Bak', accelerator: 'T', registerAccelerator: false, click: () => send('top') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Tam Ekran' },
        { role: 'resetZoom', label: 'Arayüz Boyutunu Sıfırla' },
        { role: 'zoomIn', label: 'Arayüzü Büyüt' },
        { role: 'zoomOut', label: 'Arayüzü Küçült' },
        { type: 'separator' },
        { role: 'reload', label: 'Yeniden Yükle' },
        { role: 'toggleDevTools', label: 'Geliştirici Araçları' },
      ],
    },
    {
      label: 'Yardım',
      submenu: [
        {
          label: 'Hakkında',
          click: () => dialog.showMessageBox(win, {
            type: 'info', title: 'Hakkında', message: `DNM Arazi 3B ${app.getVersion()}`,
            detail: 'DEM + ortofoto 3B görüntüleme ve ölçüm.\nElectron ' + process.versions.electron,
          }),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1600, height: 1000, minWidth: 900, minHeight: 600,
    backgroundColor: '#12161c', title: 'DNM Arazi 3B', show: false,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.once('ready-to-show', () => { win.maximize(); win.show(); });
  win.loadURL(DEV_URL || 'app://bundle/index.html');
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('app://') && !(DEV_URL && url.startsWith(DEV_URL))) e.preventDefault(); });
  // Kaydedilmemiş değişiklik varken kapatma onayı
  win.webContents.on('will-prevent-unload', (e) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question', buttons: ['Kaydetmeden çık', 'İptal'], defaultId: 1, cancelId: 1,
      title: 'Kaydedilmemiş değişiklikler', message: 'Projede kaydedilmemiş değişiklikler var. Yine de çıkılsın mı?',
    });
    if (choice === 0) e.preventDefault();
  });
  win.webContents.on('did-finish-load', () => {
    if (pendingProject) { send('open-project-path', pendingProject); pendingProject = null; }
  });
  win.on('closed', () => { win = null; });
}

// ---------------------------------------------------------------- IPC
const FILTERS = {
  geojson: [{ name: 'GeoJSON', extensions: ['geojson', 'json'] }],
  csv: [{ name: 'CSV', extensions: ['csv', 'txt'] }],
  dxf: [{ name: 'DXF', extensions: ['dxf'] }],
  dnm: [{ name: 'DNM Projesi', extensions: ['dnm'] }],
  xml: [{ name: 'LandXML', extensions: ['xml'] }],
  html: [{ name: 'HTML raporu', extensions: ['html', 'htm'] }],
};
const extOf = (name) => (path.extname(name).slice(1).toLowerCase() || 'txt');

ipcMain.handle('save-file', async (_e, { name, data, path: target }) => {
  let file = target;
  if (!file) {
    const ext = extOf(name);
    const r = await dialog.showSaveDialog(win, {
      defaultPath: path.join(app.getPath('documents'), name),
      filters: [...(FILTERS[ext] || []), { name: 'Tüm dosyalar', extensions: ['*'] }],
    });
    if (r.canceled || !r.filePath) return null;
    file = r.filePath;
  }
  await fs.writeFile(file, data);
  return file;
});

ipcMain.handle('open-project-dialog', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: FILTERS.dnm });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('read-file', async (_e, file) => {
  const buf = await fs.readFile(file);
  return { name: path.basename(file), data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
});

const exists = async (f) => { try { await fs.access(f); return true; } catch { return false; } };

// Proje kaydet: veri dosyalarının yolları proje dosyasına göre göreli olarak da saklanır
ipcMain.handle('save-project', async (_e, { project, path: target }) => {
  let file = target;
  if (!file) {
    const r = await dialog.showSaveDialog(win, {
      defaultPath: path.join(app.getPath('documents'), 'proje.dnm'), filters: FILTERS.dnm,
    });
    if (r.canceled || !r.filePath) return null;
    file = r.filePath;
  }
  const dir = path.dirname(file);
  const rel = (p) => (p ? path.relative(dir, p) : null);
  if (project.dem?.path) project.dem.rel = rel(project.dem.path);
  if (project.ortho?.paths) project.ortho.rels = project.ortho.paths.map(rel);
  await fs.writeFile(file, JSON.stringify(project, null, 1), 'utf8');
  app.addRecentDocument(file);
  return file;
});

// Proje aç: yolları önce proje klasörüne göre, sonra mutlak olarak çöz
ipcMain.handle('load-project', async (_e, file) => {
  const project = JSON.parse(await fs.readFile(file, 'utf8'));
  const dir = path.dirname(file);
  const resolve = async (abs, rel) => {
    if (rel) { const p = path.resolve(dir, rel); if (await exists(p)) return p; }
    if (abs && (await exists(abs))) return abs;
    return null;
  };
  const missing = [];
  if (project.dem && (project.dem.path || project.dem.rel)) {
    const p = await resolve(project.dem.path, project.dem.rel);
    if (!p) missing.push(project.dem.name || project.dem.path);
    project.dem.path = p;
  }
  if (project.ortho?.paths) {
    const ps = [];
    for (let i = 0; i < project.ortho.paths.length; i++) {
      const p = await resolve(project.ortho.paths[i], project.ortho.rels?.[i]);
      if (p) ps.push(p); else missing.push(project.ortho.paths[i]);
    }
    project.ortho.paths = ps;
  }
  app.addRecentDocument(file);
  return { path: file, project, missing };
});

ipcMain.on('set-title', (_e, title) => win?.setTitle(title));

app.whenReady().then(() => {
  protocol.handle('app', (req) => {
    const u = new URL(req.url);
    const file = path.normalize(path.join(DIST, decodeURIComponent(u.pathname)));
    if (!file.startsWith(DIST)) return new Response('Yasak', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
  buildMenu();
  createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
