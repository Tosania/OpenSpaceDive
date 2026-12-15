import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserWindow, app, globalShortcut, ipcMain, screen } from "electron";
import { redactSecrets } from "@openspacedive/core";
import { DriverProcess } from "./driver-process.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

let hudWindow: BrowserWindow | null = null;
let driver: DriverProcess | null = null;

function resolveDriverBinary(): string {
  const exe = process.platform === "win32" ? "openspacedive-driver.exe" : "openspacedive-driver";
  const repoRoot = resolve(__dirname, "..", "..", "..");
  const release = join(repoRoot, "driver", "target", "release", exe);
  if (existsSync(release)) return release;
  return join(repoRoot, "driver", "target", "debug", exe);
}

function createHudWindow(): BrowserWindow {
  const display = screen.getPrimaryDisplay();
  const width = 360;
  const height = 160;
  const x = Math.round(display.workArea.x + (display.workArea.width - width) / 2);
  const y = display.workArea.y + 18;

  const win = new BrowserWindow({
    width,
    height,
    x,
    y,
    frame: false,
    transparent: true,
    resizable: false,
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Hide from screen capture where supported (Windows WDA_EXCLUDEFROMCAPTURE;
  // on macOS we will additionally exclude this CGWindowID inside SCContentFilter).
  win.setContentProtection(true);
  win.setAlwaysOnTop(true, "screen-saver");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setIgnoreMouseEvents(true, { forward: true });

  void win.loadFile(join(__dirname, "renderer", "index.html"));
  return win;
}

function startDriver(): void {
  const binaryPath = resolveDriverBinary();
  if (!existsSync(binaryPath)) {
    hudWindow?.webContents.send("osd:status", {
      phase: "missing_driver",
      label: "未找到驱动，请先运行 cargo build --manifest-path driver/Cargo.toml",
    });
    return;
  }

  driver = new DriverProcess({
    binaryPath,
    args: ["--stub"], // Safe default until explicit real-input enablement & hook are wired.
    onEvent: (event) => {
      hudWindow?.webContents.send("osd:driver-event", event);
    },
    onLog: (line) => {
      console.error(`[driver] ${redactSecrets(line)}`);
    },
    onExit: (code) => {
      hudWindow?.webContents.send("osd:status", {
        phase: "driver_exited",
        label: `驱动已退出 (code=${code ?? "signal"})`,
      });
    },
  });

  void driver.hello().then((resp) => {
    if (resp.ok) {
      hudWindow?.webContents.send("osd:status", {
        phase: "idle",
        label: "OpenSpaceDive 待命中（Ctrl+Alt+. 急停）",
        hello: resp.result,
      });
    }
  });
}

app.whenReady().then(() => {
  hudWindow = createHudWindow();

  hudWindow.webContents.once("did-finish-load", () => {
    startDriver();
  });

  // Global emergency stop (Esc is intentionally left untouched for games).
  globalShortcut.register("Control+Alt+.", () => {
    void driver?.emergencyStop("hotkey");
    hudWindow?.webContents.send("osd:status", {
      phase: "stopped",
      label: "已急停并释放所有按键",
    });
  });

  ipcMain.on("osd:set-ignore-mouse", (_ev, ignore: boolean) => {
    hudWindow?.setIgnoreMouseEvents(Boolean(ignore), { forward: true });
  });

  ipcMain.handle("osd:emergency-stop", async () => {
    return driver?.emergencyStop("hud_button");
  });
});

app.on("before-quit", () => {
  globalShortcut.unregisterAll();
  void driver?.shutdown();
});
