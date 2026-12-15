import { VoiceAudioEngine } from "./audio-engine.js";
import { OverlayCanvas } from "./overlay-canvas.js";

const api = window.openspacedive;
const canvas = new OverlayCanvas(document.getElementById("overlay-canvas"));

const dot = document.getElementById("dot");
const label = document.getElementById("label");
const resumeBtn = document.getElementById("resume-btn");
const askBtn = document.getElementById("ask-btn");
const micBtn = document.getElementById("mic-btn");
const stopBtn = document.getElementById("stop-btn");
const goalForm = document.getElementById("goal-form");
const goalInput = document.getElementById("goal-input");
const goalCancel = document.getElementById("goal-cancel");
const transcriptEl = document.getElementById("transcript");
const sayToast = document.getElementById("say-toast");
const confirmCard = document.getElementById("confirm-card");
const confirmSummary = document.getElementById("confirm-summary");
const confirmReason = document.getElementById("confirm-reason");
const confirmBar = document.getElementById("confirm-bar");
const confirmYes = document.getElementById("confirm-yes");
const confirmNo = document.getElementById("confirm-no");

let hoverCount = 0;
let activeConfirm = null;
let confirmTimer = null;
let sayTimer = null;
let transcriptTimer = null;
let hasQwen = false;
let micEnabled = false;

function updatePointerPassThrough() {
  const interactiveOpen = !goalForm.classList.contains("hidden") || hoverCount > 0;
  api.setIgnoreMouse(!interactiveOpen);
}

for (const el of document.querySelectorAll(".interactive")) {
  el.addEventListener("mouseenter", () => {
    hoverCount++;
    updatePointerPassThrough();
  });
  el.addEventListener("mouseleave", () => {
    hoverCount = Math.max(0, hoverCount - 1);
    updatePointerPassThrough();
  });
}

function showSay(text, isError = false) {
  sayToast.textContent = text;
  sayToast.classList.toggle("error", Boolean(isError));
  sayToast.classList.remove("hidden");
  clearTimeout(sayTimer);
  sayTimer = setTimeout(() => sayToast.classList.add("hidden"), 4500);
}

function openGoalForm() {
  goalForm.classList.remove("hidden");
  api.setIgnoreMouse(false);
  api.setFocusable(true);
  goalInput.value = "";
  goalInput.focus();
}

function closeGoalForm() {
  goalForm.classList.add("hidden");
  api.setFocusable(false);
  updatePointerPassThrough();
}

askBtn.addEventListener("click", openGoalForm);
goalCancel.addEventListener("click", closeGoalForm);

goalForm.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const text = goalInput.value.trim();
  closeGoalForm();
  if (text) {
    await api.submitGoal(text);
  }
});

resumeBtn.addEventListener("click", () => {
  api.resume();
});

stopBtn.addEventListener("click", () => {
  api.emergencyStop();
});

const audio = new VoiceAudioEngine({
  onLevel: (level) => {
    if (!micEnabled) {
      dot.style.transform = "";
      return;
    }
    const scale = 1 + level * 0.7;
    dot.style.transform = `scale(${scale.toFixed(2)})`;
  },
  onVad: (active) => {
    api.sendVoiceVad(active);
  },
  onPcmBase64: (b64) => {
    if (hasQwen) api.sendVoicePcm(b64);
  },
});

micBtn.addEventListener("click", async () => {
  if (micEnabled) {
    micEnabled = false;
    audio.stop();
    await api.voiceConnect(false);
    micBtn.classList.remove("on");
    micBtn.textContent = "开麦";
    return;
  }
  try {
    await audio.start();
    micEnabled = true;
    micBtn.classList.add("on");
    micBtn.textContent = "关麦";
    if (hasQwen) {
      await api.voiceConnect(true);
    } else {
      showSay("麦克风与回声消除已开启（未配 DASHSCOPE_API_KEY，仅本地音量检测）");
    }
  } catch (err) {
    showSay(`麦克风打开失败: ${err.message || err}`, true);
  }
});

function hideConfirm() {
  activeConfirm = null;
  clearInterval(confirmTimer);
  confirmCard.classList.add("hidden");
  updatePointerPassThrough();
}

confirmYes.addEventListener("click", () => {
  if (activeConfirm) {
    const id = activeConfirm.id;
    hideConfirm();
    api.approveConfirmation(id);
  }
});

confirmNo.addEventListener("click", () => {
  if (activeConfirm) {
    const id = activeConfirm.id;
    hideConfirm();
    api.rejectConfirmation(id);
  }
});

api.onMeta((meta) => {
  hasQwen = Boolean(meta && meta.hasQwen);
});

api.onStatus((status) => {
  if (!status) return;
  label.textContent = status.label || "待命中";
  dot.className = `dot ${status.phase || "idle"}`;
  const canResume = status.phase === "yielded" || status.phase === "stopped";
  resumeBtn.classList.toggle("hidden", !canResume);
});

api.onOverlay((cue) => {
  if (cue) canvas.applyCue(cue);
});

api.onConfirmRequired((item) => {
  activeConfirm = item;
  confirmSummary.textContent = `${item.summary}  (epoch #${item.epoch})`;
  confirmReason.textContent = item.reason || "";
  confirmCard.classList.remove("hidden");
  const total = Math.max(1000, item.expiresAtMs - item.createdAtMs);
  clearInterval(confirmTimer);
  const tick = () => {
    if (!activeConfirm) return;
    const rem = Math.max(0, activeConfirm.expiresAtMs - Date.now());
    confirmBar.style.width = `${(rem / total) * 100}%`;
    if (rem <= 0) {
      showSay("确认已超时，已自动取消操作");
      hideConfirm();
    }
  };
  tick();
  confirmTimer = setInterval(tick, 100);
});

api.onConfirmResolved((res) => {
  if (activeConfirm && res && activeConfirm.id === res.id) {
    if (!res.approved && res.reason === "timeout") {
      showSay("确认已超时，已自动取消操作");
    }
    hideConfirm();
  }
});

api.onSay((msg) => {
  if (msg && msg.text) showSay(msg.text, Boolean(msg.error));
});

api.onTranscript((msg) => {
  if (!msg || !msg.text) return;
  transcriptEl.textContent = msg.final ? `你说：${msg.text}` : `听写中：${msg.text}…`;
  transcriptEl.classList.remove("hidden");
  clearTimeout(transcriptTimer);
  transcriptTimer = setTimeout(() => transcriptEl.classList.add("hidden"), msg.final ? 3000 : 8000);
});

api.onTtsAudio((msg) => {
  if (msg && msg.pcm16Base64) {
    void audio.playPcm16Base64(msg.pcm16Base64);
  }
});

api.onTtsDuck((msg) => {
  audio.duck(Boolean(msg && msg.duck));
});

api.onTtsCancel(() => {
  audio.cancelPlayback();
});
