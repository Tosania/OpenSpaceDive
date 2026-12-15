const api = window.openspacedive;
const pill = document.getElementById("pill");
const dot = document.getElementById("dot");
const label = document.getElementById("label");
const micBtn = document.getElementById("mic-btn");
const stopBtn = document.getElementById("stop-btn");

let micStream = null;

pill.addEventListener("mouseenter", () => api.setIgnoreMouse(false));
pill.addEventListener("mouseleave", () => api.setIgnoreMouse(true));

api.onStatus((status) => {
  if (status && status.label) label.textContent = status.label;
  dot.classList.toggle("stopped", status && status.phase === "stopped");
});

api.onDriverEvent((ev) => {
  if (ev && ev.event === "emergency_stop") {
    label.textContent = "已急停并释放所有按键";
    dot.classList.add("stopped");
  }
});

stopBtn.addEventListener("click", () => {
  api.emergencyStop();
});

micBtn.addEventListener("click", async () => {
  if (micStream) {
    micStream.getTracks().forEach((t) => t.stop());
    micStream = null;
    micBtn.textContent = "开麦测试";
    return;
  }
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
        sampleRate: 16000,
      },
    });
    micBtn.textContent = "关麦";
  } catch (err) {
    label.textContent = `麦克风打开失败: ${err.message || err}`;
  }
});
