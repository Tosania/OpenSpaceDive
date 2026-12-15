import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("openspacedive", {
  setIgnoreMouse: (ignore: boolean) => ipcRenderer.send("osd:set-ignore-mouse", ignore),
  emergencyStop: () => ipcRenderer.invoke("osd:emergency-stop"),
  onStatus: (cb: (payload: unknown) => void) => {
    ipcRenderer.on("osd:status", (_ev, payload) => cb(payload));
  },
  onDriverEvent: (cb: (payload: unknown) => void) => {
    ipcRenderer.on("osd:driver-event", (_ev, payload) => cb(payload));
  },
});
