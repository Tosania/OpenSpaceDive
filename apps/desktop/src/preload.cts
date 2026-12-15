import { contextBridge, ipcRenderer } from "electron";

function on(channel: string, cb: (payload: unknown) => void): () => void {
  const handler = (_ev: Electron.IpcRendererEvent, payload: unknown) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld("openspacedive", {
  setIgnoreMouse: (ignore: boolean) => ipcRenderer.send("osd:set-ignore-mouse", ignore),
  setFocusable: (focusable: boolean) => ipcRenderer.send("osd:set-focusable", focusable),
  submitGoal: (goal: string) => ipcRenderer.invoke("osd:submit-goal", goal),
  startAutopilot: (goal?: string) => ipcRenderer.invoke("osd:start-autopilot", goal),
  stopTask: () => ipcRenderer.invoke("osd:stop-task"),
  resume: () => ipcRenderer.invoke("osd:resume"),
  emergencyStop: () => ipcRenderer.invoke("osd:emergency-stop"),
  approveConfirmation: (id: string) => ipcRenderer.send("osd:confirm-approve", id),
  rejectConfirmation: (id: string) => ipcRenderer.send("osd:confirm-reject", id),
  voiceConnect: (enable: boolean) => ipcRenderer.invoke("osd:voice-connect", enable),
  sendVoicePcm: (pcm16Base64: string) => ipcRenderer.send("osd:voice-pcm", pcm16Base64),
  sendVoiceVad: (active: boolean) => ipcRenderer.send("osd:voice-vad", active),
  checkPermissions: () => ipcRenderer.invoke("osd:check-permissions"),
  requestPermission: (kind: string) => ipcRenderer.invoke("osd:request-permission", kind),
  relaunch: () => ipcRenderer.send("osd:relaunch"),
  quit: () => ipcRenderer.send("osd:quit"),

  onMeta: (cb: (payload: unknown) => void) => on("osd:meta", cb),
  onLayout: (cb: (payload: unknown) => void) => on("osd:layout", cb),
  onPermissions: (cb: (payload: unknown) => void) => on("osd:permissions", cb),
  onStatus: (cb: (payload: unknown) => void) => on("osd:status", cb),
  onOverlay: (cb: (payload: unknown) => void) => on("osd:overlay", cb),
  onConfirmRequired: (cb: (payload: unknown) => void) => on("osd:confirm-required", cb),
  onConfirmResolved: (cb: (payload: unknown) => void) => on("osd:confirm-resolved", cb),
  onSay: (cb: (payload: unknown) => void) => on("osd:say", cb),
  onTranscript: (cb: (payload: unknown) => void) => on("osd:transcript", cb),
  onVoiceState: (cb: (payload: unknown) => void) => on("osd:voice-state", cb),
  onTtsAudio: (cb: (payload: unknown) => void) => on("osd:tts-audio", cb),
  onTtsDuck: (cb: (payload: unknown) => void) => on("osd:tts-duck", cb),
  onTtsCancel: (cb: (payload: unknown) => void) => on("osd:tts-cancel", cb),
  onDriverEvent: (cb: (payload: unknown) => void) => on("osd:driver-event", cb),
});
