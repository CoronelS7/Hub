const { app, BrowserWindow, dialog, desktopCapturer, ipcMain } = require("electron");
const { spawn } = require("node:child_process");
const path = require("node:path");

let serverProcess;
let mainWindow;
let shuttingDown = false;
let localServerPort = 0;

ipcMain.handle("hubb:get-window-sources", async (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error("Solicitação de janelas não autorizada.");
  }
  const senderUrl = new URL(event.senderFrame.url);
  if (senderUrl.protocol !== "http:" || senderUrl.hostname !== "127.0.0.1" || Number(senderUrl.port) !== localServerPort) {
    throw new Error("Solicitação de janelas não autorizada.");
  }
  const sources = await desktopCapturer.getSources({
    types: ["window"],
    thumbnailSize: { width: 320, height: 180 },
    fetchWindowIcons: true
  });
  return sources.map((source) => ({
    id: source.id,
    name: source.name,
    thumbnail: source.thumbnail.isEmpty() ? "" : source.thumbnail.toDataURL()
  }));
});

function stopServer() {
  if (serverProcess && !serverProcess.killed) serverProcess.kill();
  serverProcess = null;
}

function startLocalServer() {
  return new Promise((resolve, reject) => {
    serverProcess = spawn(process.execPath, [path.join(__dirname, "server.js")], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", HUBB_DATA_DIR: app.getPath("userData"), HOST: "127.0.0.1", PORT: "0" },
      stdio: ["ignore", "pipe", "pipe"]
    });

    let output = "";
    const timeout = setTimeout(() => reject(new Error("O servidor local demorou demais para iniciar.")), 15000);
    const inspectOutput = (chunk) => {
      output += chunk.toString();
      const match = output.match(/HUBB_PORT:(\d+)/);
      if (match) {
        clearTimeout(timeout);
        resolve(Number(match[1]));
      }
    };
    serverProcess.stdout.on("data", inspectOutput);
    serverProcess.stderr.on("data", (chunk) => { output += chunk.toString(); });
    serverProcess.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    serverProcess.on("exit", (code) => {
      if (!shuttingDown) {
        clearTimeout(timeout);
        reject(new Error(`O servidor local encerrou antes de iniciar (código ${code}). ${output}`));
      }
    });
  });
}

async function createWindow() {
  try {
    const port = await startLocalServer();
    localServerPort = port;
    mainWindow = new BrowserWindow({
      width: 1440,
      height: 900,
      minWidth: 1100,
      minHeight: 650,
      show: false,
      backgroundColor: "#000000",
      title: "Hubb",
      autoHideMenuBar: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        preload: path.join(__dirname, "electron-preload.js")
      }
    });
    mainWindow.once("ready-to-show", () => {
      mainWindow.maximize();
      mainWindow.show();
    });
    mainWindow.on("closed", () => { mainWindow = null; });
    await mainWindow.loadURL(`http://127.0.0.1:${port}`);
  } catch (error) {
    dialog.showErrorBox("Não foi possível abrir o Hubb", error.message);
    app.quit();
  }
}

app.whenReady().then(createWindow);
app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
app.on("before-quit", () => {
  shuttingDown = true;
  stopServer();
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
